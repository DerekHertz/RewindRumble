//! The laptop-started pairing core shared by the DER-84 host phone
//! ([`crate::host`]) and the DER-86 GM devices ([`crate::gm_device`]).
//!
//! One set of rules for both: a one-time code from [`generate_join_code`]
//! (8 Crockford characters) with a short lifetime, spent by the first right
//! answer, thrown away after too many wrong ones, compared in constant time;
//! the credential it buys is a fresh 256-bit token the server keeps only as
//! a SHA-256 hash; and the pairing controls answer the laptop (a loopback
//! peer with no tunnel or proxy marks) and nobody else.

use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, Instant};

use axum::extract::ConnectInfo;
use axum::http::{header, HeaderMap, HeaderValue};
use axum::response::Response;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::security::{external_request_reason, generate_join_code, normalize_join_code};

/// A code the laptop is showing.
#[derive(Debug)]
pub(crate) struct PendingCode {
    code: String,
    expires: Instant,
    wrong: u32,
}

impl PendingCode {
    /// A fresh code good for `ttl_ms`; the caller keeps it in its slot.
    pub(crate) fn fresh(now: Instant, ttl_ms: u64) -> Self {
        Self { code: generate_join_code(), expires: now + Duration::from_millis(ttl_ms), wrong: 0 }
    }

    pub(crate) fn code(&self) -> &str {
        &self.code
    }
}

/// Spends the code in `slot` if `offered` is it (constant time). An expired
/// code is dropped first; a wrong guess counts against the code, which dies
/// after `max_wrong` of them (from anyone). `true` only for the right, live
/// code, which is then gone (single use).
pub(crate) fn take_code(slot: &mut Option<PendingCode>, offered: &str, now: Instant, max_wrong: u32) -> bool {
    if slot.as_ref().is_some_and(|p| p.expires <= now) {
        *slot = None;
    }
    let Some(pending) = slot.as_mut() else { return false };
    let offered = normalize_join_code(offered);
    let right = offered.as_deref().is_some_and(|o| bool::from(o.as_bytes().ct_eq(pending.code.as_bytes())));
    if right {
        *slot = None;
        return true;
    }
    pending.wrong += 1;
    if pending.wrong >= max_wrong.max(1) {
        *slot = None;
        tracing::warn!("pairing: a code was thrown away after {max_wrong} wrong tries");
    }
    false
}

/// Milliseconds the code in `slot` still works, if any.
pub(crate) fn pending_ms(slot: &Option<PendingCode>, now: Instant) -> Option<u64> {
    slot.as_ref().filter(|p| p.expires > now).map(|p| u64::try_from((p.expires - now).as_millis()).unwrap_or(u64::MAX))
}

/// What the server keeps of a pairing token.
pub(crate) fn token_hash(token: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    out.copy_from_slice(&Sha256::digest(token.as_bytes()));
    out
}

/// Whether `token` hashes to `stored` (constant time; bounded length).
pub(crate) fn token_matches(stored: &[u8; 32], token: &str) -> bool {
    !token.is_empty() && token.len() <= 128 && bool::from(stored.ct_eq(&token_hash(token)))
}

/// A device label for `/gm`: trimmed, no control characters, at most
/// `max_chars`, or `fallback` when nothing is left.
pub(crate) fn clean_label(raw: &str, max_chars: usize, fallback: &str) -> String {
    let s: String = raw.trim().chars().filter(|c| !c.is_control()).take(max_chars).collect();
    if s.trim().is_empty() {
        fallback.into()
    } else {
        s.trim().to_string()
    }
}

pub(crate) fn is_loopback(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback()),
    }
}

/// The TCP peer a request came from, when the listener records it.
pub(crate) fn peer_of(ext: &axum::http::Extensions) -> Option<IpAddr> {
    ext.get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip())
}

/// This computer itself: a loopback peer with no tunnel or proxy marks.
pub(crate) fn is_laptop(peer: Option<IpAddr>, headers: &HeaderMap) -> bool {
    peer.is_some_and(is_loopback) && external_request_reason(headers, peer).is_none()
}

/// `Origin` names exactly the `Host` this request was sent to (a page served
/// by this server). `require` refuses a request with no `Origin` at all.
pub(crate) fn origin_matches_host(headers: &HeaderMap, require: bool) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else { return !require };
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).map(str::to_ascii_lowercase);
    origin.to_str().ok().is_some_and(|o| {
        let rest = o.strip_prefix("http://").or_else(|| o.strip_prefix("https://"));
        rest.is_some_and(|r| !r.is_empty() && !r.contains('/') && Some(r.to_ascii_lowercase()) == host)
    })
}

/// Pairing answers are never cached and never leak a referrer.
pub(crate) fn no_store(mut res: Response) -> Response {
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    res
}

/// The TCP peer as an extractor (tests built with `oneshot` may not set it).
pub(crate) struct ConnectInfoOpt(pub Option<IpAddr>);

impl<S: Send + Sync> axum::extract::FromRequestParts<S> for ConnectInfoOpt {
    type Rejection = std::convert::Infallible;
    async fn from_request_parts(parts: &mut axum::http::request::Parts, _: &S) -> Result<Self, Self::Rejection> {
        Ok(Self(peer_of(&parts.extensions)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hm(pairs: &[(&str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(), HeaderValue::from_str(v).unwrap());
        }
        h
    }

    #[test]
    fn a_code_is_single_use_expires_and_dies_after_wrong_tries() {
        let t0 = Instant::now();
        let mut slot = Some(PendingCode::fresh(t0, 1_000));
        let code = slot.as_ref().unwrap().code().to_ascii_lowercase();
        assert!(!take_code(&mut slot, "ZZZZZZZZ", t0, 3));
        assert!(take_code(&mut slot, &code, t0, 3));
        assert!(!take_code(&mut slot, &code, t0, 3), "spent");

        let mut slot = Some(PendingCode::fresh(t0, 1_000));
        let code = slot.as_ref().unwrap().code().to_string();
        assert!(!take_code(&mut slot, &code, t0 + Duration::from_millis(1_000), 3), "expired");
        assert!(slot.is_none());

        let mut slot = Some(PendingCode::fresh(t0, 1_000));
        let code = slot.as_ref().unwrap().code().to_string();
        for _ in 0..3 {
            assert!(!take_code(&mut slot, "ZZZZZZZZ", t0, 3));
        }
        assert!(!take_code(&mut slot, &code, t0, 3), "dead after the cap");
    }

    #[test]
    fn tokens_match_only_their_hash() {
        let h = token_hash("abc");
        assert!(token_matches(&h, "abc"));
        assert!(!token_matches(&h, "abd"));
        assert!(!token_matches(&h, ""));
        assert!(!token_matches(&token_hash(&"x".repeat(200)), &"x".repeat(200)), "over-long tokens never match");
    }

    #[test]
    fn origin_must_name_the_host() {
        assert!(origin_matches_host(&hm(&[("host", "192.168.1.10:3001"), ("origin", "http://192.168.1.10:3001")]), true));
        assert!(!origin_matches_host(&hm(&[("host", "192.168.1.10:3001"), ("origin", "http://192.168.1.10:3001.evil.example")]), true));
        assert!(!origin_matches_host(&hm(&[("host", "192.168.1.10:3001"), ("origin", "http://evil.example")]), true));
        assert!(!origin_matches_host(&hm(&[("host", "192.168.1.10:3001"), ("origin", "null")]), true));
        assert!(!origin_matches_host(&hm(&[("host", "192.168.1.10:3001")]), true));
        assert!(origin_matches_host(&hm(&[("host", "192.168.1.10:3001")]), false));
    }

    #[test]
    fn labels_are_trimmed_and_bounded() {
        assert_eq!(clean_label("  ", 40, "Phone"), "Phone");
        assert_eq!(clean_label("Derek\u{7}", 40, "Phone"), "Derek");
        assert_eq!(clean_label(&"x".repeat(90), 40, "Phone").chars().count(), 40);
    }
}
