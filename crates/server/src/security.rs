//! Security primitives: GM tunnel guard, invite tokens (constant-time lookup)
//! and per-token rate limiting.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::Mutex;
use std::time::Instant;

use axum::extract::{ConnectInfo, Request};
use axum::http::{header, HeaderMap, HeaderValue};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::Engine;
use rand::RngCore;
use subtle::ConstantTimeEq;

use crate::error::ApiError;
use crate::model::InviteRecord;

// ---------------------------------------------------------------------------
// Invite tokens
// ---------------------------------------------------------------------------

/// 256 bits from the OS CSPRNG, base64url without padding (43 chars).
pub fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// Finds the non-revoked invite for `token`, comparing against *every* invite in
/// constant time so response timing doesn't reveal partial matches.
pub fn find_invite<'a>(invites: &'a [InviteRecord], token: &str) -> Option<&'a InviteRecord> {
    if token.is_empty() || token.len() > 128 {
        return None;
    }
    let mut found = None;
    for inv in invites {
        let eq: bool = inv.token.as_bytes().ct_eq(token.as_bytes()).into();
        if eq && !inv.revoked {
            found = Some(inv);
        }
    }
    found
}

// ---------------------------------------------------------------------------
// Rate limiting (token bucket per member)
// ---------------------------------------------------------------------------

#[derive(Debug)]
struct Bucket {
    tokens: f64,
    last: Instant,
}

#[derive(Debug)]
pub struct RateLimiter {
    capacity: f64,
    refill_per_sec: f64,
    buckets: Mutex<HashMap<String, Bucket>>,
}

impl RateLimiter {
    pub fn new(capacity: f64, refill_per_sec: f64) -> Self {
        Self {
            capacity,
            refill_per_sec,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    /// Takes one token for `key`; `false` means the caller is over the limit.
    pub fn try_acquire(&self, key: &str) -> bool {
        let now = Instant::now();
        let mut buckets = self.buckets.lock().unwrap_or_else(|e| e.into_inner());
        let b = buckets.entry(key.to_string()).or_insert(Bucket {
            tokens: self.capacity,
            last: now,
        });
        let elapsed = now.duration_since(b.last).as_secs_f64();
        b.tokens = (b.tokens + elapsed * self.refill_per_sec).min(self.capacity);
        b.last = now;
        if b.tokens >= 1.0 {
            b.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

// ---------------------------------------------------------------------------
// GM guard: refuse anything that looks like it came through a tunnel/proxy
// ---------------------------------------------------------------------------

/// Headers only ever added by CDNs / tunnels / reverse proxies.
const TUNNEL_HEADERS: &[&str] = &[
    "cf-connecting-ip",
    "cf-connecting-ipv6",
    "cf-ray",
    "cf-visitor",
    "cf-ipcountry",
    "cf-warp-tag-id",
    "cdn-loop",
    "true-client-ip",
    "fly-client-ip",
    "x-vercel-forwarded-for",
    "ngrok-trace-id",
    "tailscale-funnel-request",
    "tailscale-user-login",
];

fn is_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback()),
    }
}

/// Loopback or private-LAN address (RFC 1918, link-local, IPv6 ULA/link-local).
pub fn is_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_local_ip(IpAddr::V4(v4));
            }
            let seg0 = v6.segments()[0];
            v6.is_loopback() || (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80
        }
    }
}

/// Strips an optional `:port` (and IPv6 brackets) from a Host-style value.
fn host_without_port(value: &str) -> &str {
    let v = value.trim();
    if let Some(rest) = v.strip_prefix('[') {
        return rest.split(']').next().unwrap_or(rest);
    }
    match v.rsplit_once(':') {
        // Only treat as port if there's exactly one colon (not a bare IPv6).
        Some((h, port)) if !h.contains(':') && port.bytes().all(|b| b.is_ascii_digit()) => h,
        _ => v,
    }
}

/// `localhost`, loopback/LAN IPs, single-label hostnames and LAN-only suffixes.
pub fn is_local_host(value: &str) -> bool {
    let host = host_without_port(value).trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        return is_local_ip(ip);
    }
    if host == "localhost" || host.ends_with(".localhost") {
        return true;
    }
    if !host.contains('.') {
        // e.g. `derek-pc` on the home network
        return host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    }
    [".local", ".lan", ".home.arpa", ".internal"]
        .iter()
        .any(|s| host.ends_with(s))
}

fn header_values<'a>(headers: &'a HeaderMap, name: &str) -> impl Iterator<Item = &'a str> {
    headers
        .get_all(name)
        .iter()
        .map(|v| v.to_str().unwrap_or("\u{0}invalid"))
}

/// Returns why a request must be refused on `/api/gm/*`, or `None` if it's local.
pub fn external_request_reason(headers: &HeaderMap, peer: Option<IpAddr>) -> Option<String> {
    if let Some(ip) = peer {
        if !is_local_ip(ip) {
            return Some(format!("non-local peer address {ip}"));
        }
    }
    for h in TUNNEL_HEADERS {
        if headers.contains_key(*h) {
            return Some(format!("tunnel/proxy header `{h}` present"));
        }
    }
    for name in ["x-forwarded-for", "x-real-ip", "x-client-ip"] {
        for value in header_values(headers, name) {
            for part in value.split(',') {
                let part = part.trim();
                let ip = host_without_port(part).parse::<IpAddr>();
                if !ip.is_ok_and(is_loopback_ip) {
                    return Some(format!("`{name}` from non-loopback address"));
                }
            }
        }
    }
    for value in header_values(headers, "forwarded") {
        for element in value.split([',', ';']) {
            if let Some((k, v)) = element.trim().split_once('=') {
                let v = v.trim().trim_matches('"');
                match k.trim().to_ascii_lowercase().as_str() {
                    "for" if !host_without_port(v).parse::<IpAddr>().is_ok_and(is_loopback_ip) => {
                        return Some("`forwarded: for=` from non-loopback address".into());
                    }
                    "host" if !is_local_host(v) => {
                        return Some("`forwarded: host=` is not local".into());
                    }
                    _ => {}
                }
            }
        }
    }
    for name in ["x-forwarded-host", "x-original-host"] {
        for value in header_values(headers, name) {
            if value.split(',').any(|h| !is_local_host(h)) {
                return Some(format!("`{name}` is not localhost/LAN"));
            }
        }
    }
    if let Some(host) = headers.get(header::HOST) {
        if !host.to_str().is_ok_and(is_local_host) {
            return Some("Host header is not localhost/LAN".into());
        }
    }
    None
}

/// Axum middleware protecting every `/api/gm/*` route.
pub async fn gm_guard(req: Request, next: Next) -> Response {
    let peer = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0.ip());
    if let Some(reason) = external_request_reason(req.headers(), peer) {
        tracing::warn!("blocked GM request: {reason}");
        return ApiError::forbidden("GM Studio is only available from this computer or your home network")
            .into_response();
    }
    next.run(req).await
}

/// Hardening headers for token-scoped submit responses (tokens live in URLs).
pub async fn submit_headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert("x-robots-tag", HeaderValue::from_static("noindex, nofollow"));
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hm(pairs: &[(&str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.append(
                axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(),
                HeaderValue::from_str(v).unwrap(),
            );
        }
        h
    }

    #[test]
    fn tokens_are_256_bit_url_safe_and_unique() {
        let a = generate_token();
        let b = generate_token();
        assert_eq!(a.len(), 43);
        assert_ne!(a, b);
        assert!(a.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'));
    }

    #[test]
    fn find_invite_skips_revoked_and_mismatched() {
        let mk = |t: &str, revoked| InviteRecord {
            member_id: t.into(),
            member_name: t.into(),
            token: t.into(),
            created_at: String::new(),
            last_submitted_at: None,
            submission_count: 0,
            revoked,
        };
        let invites = vec![mk("aaaa", false), mk("bbbb", true)];
        assert_eq!(find_invite(&invites, "aaaa").unwrap().member_id, "aaaa");
        assert!(find_invite(&invites, "bbbb").is_none());
        assert!(find_invite(&invites, "aaa").is_none());
        assert!(find_invite(&invites, "").is_none());
    }

    #[test]
    fn rate_limiter_enforces_capacity() {
        let rl = RateLimiter::new(2.0, 0.0);
        assert!(rl.try_acquire("a"));
        assert!(rl.try_acquire("a"));
        assert!(!rl.try_acquire("a"));
        assert!(rl.try_acquire("b"));
    }

    #[test]
    fn local_requests_pass() {
        let local: IpAddr = "127.0.0.1".parse().unwrap();
        assert!(external_request_reason(&hm(&[("host", "localhost:3001")]), Some(local)).is_none());
        assert!(external_request_reason(&hm(&[("host", "127.0.0.1:5173")]), None).is_none());
        assert!(external_request_reason(&hm(&[("host", "[::1]:3001")]), None).is_none());
        assert!(external_request_reason(&hm(&[("host", "192.168.1.20:3001")]), None).is_none());
        assert!(external_request_reason(&hm(&[("host", "derek-pc:3001")]), None).is_none());
        assert!(external_request_reason(&hm(&[("x-forwarded-for", "127.0.0.1")]), None).is_none());
        assert!(external_request_reason(&hm(&[("x-forwarded-host", "localhost:5173")]), None).is_none());
        assert!(external_request_reason(&hm(&[]), Some("192.168.0.9".parse().unwrap())).is_none());
    }

    #[test]
    fn tunnel_requests_are_refused() {
        let cases: &[&[(&str, &str)]] = &[
            &[("cf-connecting-ip", "203.0.113.9")],
            &[("x-forwarded-for", "203.0.113.9")],
            &[("x-forwarded-for", "127.0.0.1, 203.0.113.9")],
            &[("x-forwarded-for", "192.168.1.5")],
            &[("x-forwarded-host", "abc.trycloudflare.com")],
            &[("forwarded", "for=203.0.113.9;host=abc.example.com")],
            &[("host", "my-family.trycloudflare.com")],
            &[("host", "pc.tail1234.ts.net")],
            &[("tailscale-funnel-request", "?1")],
        ];
        for c in cases {
            assert!(external_request_reason(&hm(c), None).is_some(), "{c:?}");
        }
        assert!(external_request_reason(&hm(&[]), Some("8.8.8.8".parse().unwrap())).is_some());
    }
}
