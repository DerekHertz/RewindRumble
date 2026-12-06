//! Security primitives: GM tunnel guard, invite tokens (constant-time lookup),
//! per-token rate limiting, and the room join code with its brute-force gate
//! (#131: the guest listener's `/play` and live room).

use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};

use axum::extract::{ConnectInfo, Request};
use axum::http::{header, HeaderMap, HeaderValue};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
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
// Room join code (#131)
// ---------------------------------------------------------------------------

/// Crockford base32: no I, L, O or U, so a code read off a TV is unambiguous.
const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/// 8 Crockford chars = 40 bits from the OS CSPRNG.
pub const JOIN_CODE_LEN: usize = 8;

/// A fresh room join code: 40 bits, 8 Crockford base32 characters.
///
/// Why 40 bits is enough: a guess is an online request, and [`JoinGate`]
/// allows each client (an IPv4 address or an IPv6 /64) `per_ip_failures`
/// (15) wrong guesses before a doubling lockout (30 s .. 15 min). While the
/// global cap holds (60 wrong codes a minute from everyone), every further
/// wrong code is answered 429 at once. With 15 guesses per client the chance
/// one client hits the code before its first lockout is 15 / 2^40, about
/// 1.4e-11; an attacker needs ~7e10 client addresses for an even chance, and
/// the GM can rotate the code (or restart) at any time. A short code also
/// keeps the TV QR coarse enough to scan from the sofa.
pub fn generate_join_code() -> String {
    let mut bytes = [0u8; 5];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let bits = bytes.iter().fold(0u64, |acc, b| (acc << 8) | u64::from(*b));
    (0..JOIN_CODE_LEN).rev().map(|i| CROCKFORD[((bits >> (i * 5)) & 31) as usize] as char).collect()
}

/// Canonical form of an offered code: upper-case, with Crockford's look-alike
/// letters folded (O→0, I/L→1). `None` if it cannot be a code at all.
pub fn normalize_join_code(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.len() != JOIN_CODE_LEN {
        return None;
    }
    raw.chars()
        .map(|c| match c.to_ascii_uppercase() {
            'O' => Some('0'),
            'I' | 'L' => Some('1'),
            c if CROCKFORD.contains(&(c as u8)) && c.is_ascii() => Some(c),
            _ => None,
        })
        .collect()
}

/// Tunable brute-force limits for the room join code.
#[derive(Debug, Clone)]
pub struct JoinLimits {
    /// Wrong codes from one client before it is locked out.
    pub per_ip_failures: u32,
    /// First lockout; each further lockout of the same client doubles it.
    pub backoff_ms: u64,
    pub max_backoff_ms: u64,
    /// A client's failures and lockout count are forgotten after this long quiet.
    pub forget_after_ms: u64,
    /// Wrong codes from everyone together within `global_window_ms` before
    /// every further WRONG code answers 429 until the window slides. The
    /// exact right code is still admitted (from a client that is not itself
    /// locked out), so many IPs together cannot lock the family out.
    pub global_fail_limit: u32,
    pub global_window_ms: u64,
    /// How many codes the GM rotated away are still recognised as stale (403
    /// `code_rotated`, never counted as a guess), and for how long.
    pub former_codes: usize,
    pub former_code_ttl_ms: u64,
}

impl Default for JoinLimits {
    fn default() -> Self {
        Self {
            // A household behind one WAN IP (10-12 phones) each retrying an
            // old link once after a restart stays under this.
            per_ip_failures: 15,
            backoff_ms: 30_000,
            max_backoff_ms: 15 * 60_000,
            forget_after_ms: 30 * 60_000,
            global_fail_limit: 60,
            global_window_ms: 60_000,
            former_codes: 4,
            former_code_ttl_ms: 10 * 60_000,
        }
    }
}

/// The outcome of one offered code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JoinVerdict {
    /// The right code; `epoch` names the code generation it matched.
    Admit { epoch: u64 },
    /// No code, or the wrong one (counted as a guess).
    Refuse,
    /// A code the GM rotated away recently (#137 round 1): refused, but NOT
    /// counted as a guess, so a household re-scanning after a rotation is
    /// never locked out by its own old links.
    Stale,
    /// Locked out (this client, or everyone while the global limit holds):
    /// the code was NOT compared. Retry after this long.
    Limited(Duration),
}

#[derive(Debug)]
struct ClientRecord {
    failures: u32,
    lockouts: u32,
    locked_until: Option<Instant>,
    last_failure: Instant,
}

#[derive(Debug, Default)]
struct GateState {
    clients: HashMap<String, ClientRecord>,
    /// Times of recent wrong codes from anyone (the global window), at most
    /// `global_fail_limit` of the newest.
    recent: VecDeque<Instant>,
    /// Codes rotated away, newest last, with when they were retired.
    former: VecDeque<(String, Instant)>,
}

/// Most clients tracked at once; older quiet ones are dropped first.
const MAX_TRACKED_CLIENTS: usize = 4096;

/// The room join code plus its brute-force gate. The code itself is never
/// logged: only the client key and counts are.
#[derive(Debug)]
pub struct JoinGate {
    code: RwLock<String>,
    epoch: AtomicU64,
    limits: JoinLimits,
    state: Mutex<GateState>,
}

impl JoinGate {
    pub fn new(limits: JoinLimits) -> Self {
        Self { code: RwLock::new(generate_join_code()), epoch: AtomicU64::new(1), limits, state: Mutex::new(GateState::default()) }
    }

    /// The current code (GM-only surfaces and the join URL).
    pub fn code(&self) -> String {
        self.code.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// The current code generation; bumped by every [`JoinGate::rotate`].
    pub fn epoch(&self) -> u64 {
        self.epoch.load(Ordering::SeqCst)
    }

    /// Replaces the code. Callers that admit sockets compare epochs under the
    /// lobby lock, so a socket admitted with the old code never joins after.
    /// The old code is remembered for a while as stale (see [`JoinVerdict::Stale`]).
    pub fn rotate(&self) -> String {
        self.rotate_at(Instant::now())
    }

    fn rotate_at(&self, now: Instant) -> String {
        let mut code = self.code.write().unwrap_or_else(|e| e.into_inner());
        let mut next = generate_join_code();
        while next == *code {
            next = generate_join_code();
        }
        let old = std::mem::replace(&mut *code, next.clone());
        self.epoch.fetch_add(1, Ordering::SeqCst);
        drop(code);
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if self.limits.former_codes > 0 {
            st.former.push_back((old, now));
            while st.former.len() > self.limits.former_codes {
                st.former.pop_front();
            }
        }
        next
    }

    /// Checks `offered` for `client` at `now`. A locked-out client gets 429
    /// BEFORE the comparison, so it learns nothing, even with the right code.
    /// While the global cap holds, a wrong code is answered 429 at once, but
    /// the exact right code (constant-time compare) is still admitted.
    pub fn check(&self, client: &str, offered: Option<&str>, now: Instant) -> JoinVerdict {
        let lim = &self.limits;
        let window = Duration::from_millis(lim.global_window_ms);
        let forget = Duration::from_millis(lim.forget_after_ms);
        let former_ttl = Duration::from_millis(lim.former_code_ttl_ms);
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        while st.recent.front().is_some_and(|t| now.saturating_duration_since(*t) >= window) {
            st.recent.pop_front();
        }
        while st.former.front().is_some_and(|(_, t)| now.saturating_duration_since(*t) >= former_ttl) {
            st.former.pop_front();
        }
        if let Some(rec) = st.clients.get_mut(client) {
            if now.saturating_duration_since(rec.last_failure) >= forget {
                st.clients.remove(client);
            } else if let Some(until) = rec.locked_until.filter(|u| *u > now) {
                return JoinVerdict::Limited(until - now);
            }
        }
        // Compare with the code read in the same critical section as the epoch.
        let (code, epoch) = {
            let code = self.code.read().unwrap_or_else(|e| e.into_inner());
            (code.clone(), self.epoch())
        };
        let offered = offered.and_then(normalize_join_code);
        let matches = |c: &str| offered.as_deref().is_some_and(|o| bool::from(o.as_bytes().ct_eq(c.as_bytes())));
        if matches(&code) {
            st.clients.remove(client);
            return JoinVerdict::Admit { epoch };
        }
        // Every former code is compared (no early exit on a match).
        let stale = st.former.iter().fold(false, |acc, (c, _)| acc | matches(c));
        if stale {
            return JoinVerdict::Stale;
        }
        // A wrong code. It counts toward this client's limit either way.
        let global_tripped = st.recent.len() >= lim.global_fail_limit.max(1) as usize;
        if global_tripped {
            st.recent.pop_front();
        }
        st.recent.push_back(now);
        if !global_tripped && st.recent.len() == lim.global_fail_limit as usize {
            tracing::warn!("room join code: {} wrong codes within {}s from all clients; answering every further wrong code 429 until the window slides", lim.global_fail_limit, lim.global_window_ms / 1000);
        }
        if st.clients.len() >= MAX_TRACKED_CLIENTS && !st.clients.contains_key(client) {
            st.clients.retain(|_, r| r.locked_until.is_some_and(|u| u > now) || now.saturating_duration_since(r.last_failure) < Duration::from_secs(60));
            if st.clients.len() >= MAX_TRACKED_CLIENTS {
                if let Some(oldest) = st.clients.iter().min_by_key(|(_, r)| r.last_failure).map(|(k, _)| k.clone()) {
                    st.clients.remove(&oldest);
                }
            }
        }
        let rec = st.clients.entry(client.to_string()).or_insert(ClientRecord { failures: 0, lockouts: 0, locked_until: None, last_failure: now });
        rec.failures += 1;
        rec.last_failure = now;
        if rec.failures >= lim.per_ip_failures.max(1) {
            rec.failures = 0;
            rec.lockouts += 1;
            let factor = 1u64 << (rec.lockouts - 1).min(20);
            let backoff = Duration::from_millis(lim.backoff_ms.saturating_mul(factor).min(lim.max_backoff_ms));
            rec.locked_until = Some(now + backoff);
            tracing::warn!("room join code: client {client} locked out for {}s after repeated wrong codes (lockout #{})", backoff.as_secs(), rec.lockouts);
        }
        if global_tripped {
            let oldest = *st.recent.front().expect("non-empty after a push");
            return JoinVerdict::Limited((oldest + window).saturating_duration_since(now).max(Duration::from_secs(1)));
        }
        JoinVerdict::Refuse
    }
}

// ---------------------------------------------------------------------------
// Guest asset sessions (#137 round 1)
// ---------------------------------------------------------------------------

/// Cookie set by `/play?room=<code>`: opens `/assets/*` on the guest listener
/// for the current join code generation only.
pub const PLAY_COOKIE: &str = "rr_play";
/// Cookie set by `/submit?invite=<token>`: opens `/assets/*` for as long as
/// that invite stays active.
pub const SUBMIT_COOKIE: &str = "rr_submit";
/// Guest asset cookies last a party night at most.
pub const GUEST_COOKIE_MAX_AGE_SECS: u64 = 12 * 60 * 60;

fn hmac_sha256(key: &[u8; 32], msg: &[u8]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut block = [0u8; 64];
    block[..32].copy_from_slice(key);
    let ipad: Vec<u8> = block.iter().map(|b| b ^ 0x36).collect();
    let opad: Vec<u8> = block.iter().map(|b| b ^ 0x5c).collect();
    let inner = Sha256::new().chain_update(&ipad).chain_update(msg).finalize();
    let outer = Sha256::new().chain_update(&opad).chain_update(inner.as_slice()).finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(outer.as_slice());
    out
}

/// Signs the guest listener's asset session cookies with a per-process key
/// (a restart retires every cookie, like it retires the join code). A cookie
/// never contains the join code or the invite token, only a MAC over them.
pub struct GuestSessions {
    key: [u8; 32],
}

impl std::fmt::Debug for GuestSessions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("GuestSessions { .. }")
    }
}

impl Default for GuestSessions {
    fn default() -> Self {
        let mut key = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut key);
        Self { key }
    }
}

impl GuestSessions {
    fn mac(&self, msg: &str) -> String {
        URL_SAFE_NO_PAD.encode(hmac_sha256(&self.key, msg.as_bytes()))
    }

    /// The `rr_play` value for join code generation `epoch`.
    pub fn room_cookie(&self, epoch: u64) -> String {
        format!("{epoch}.{}", self.mac(&format!("room:{epoch}")))
    }

    /// `value` is a `rr_play` cookie for the CURRENT generation.
    pub fn room_cookie_valid(&self, value: &str, current_epoch: u64) -> bool {
        let Some((epoch, mac)) = value.split_once('.') else { return false };
        epoch.parse::<u64>().is_ok_and(|e| e == current_epoch) && bool::from(mac.as_bytes().ct_eq(self.mac(&format!("room:{current_epoch}")).as_bytes()))
    }

    /// The `rr_submit` value for `member_id`'s invite `token`.
    pub fn invite_cookie(&self, member_id: &str, token: &str) -> String {
        format!("{}.{}", URL_SAFE_NO_PAD.encode(member_id), self.mac(&format!("invite:{member_id}:{token}")))
    }

    /// `value` is a `rr_submit` cookie for an invite that is still active.
    pub fn invite_cookie_valid(&self, value: &str, invites: &[InviteRecord]) -> bool {
        let Some((member, mac)) = value.split_once('.') else { return false };
        let Some(member_id) = URL_SAFE_NO_PAD.decode(member).ok().and_then(|b| String::from_utf8(b).ok()) else { return false };
        invites
            .iter()
            .filter(|i| !i.revoked && i.member_id == member_id)
            .fold(false, |ok, i| ok | bool::from(mac.as_bytes().ct_eq(self.mac(&format!("invite:{member_id}:{}", i.token)).as_bytes())))
    }
}

/// One cookie's value from a request's `Cookie` headers.
pub fn cookie_value<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v)
}

/// The request reached cloudflared over https (the local tunnel is the only
/// peer whose forwarding headers count), so a cookie may be `Secure`.
pub fn via_https_tunnel(peer: Option<IpAddr>, headers: &HeaderMap) -> bool {
    peer.is_some_and(is_loopback_ip)
        && (headers.get("x-forwarded-proto").and_then(|v| v.to_str().ok()).is_some_and(|v| v.trim().eq_ignore_ascii_case("https"))
            || headers.get("cf-visitor").and_then(|v| v.to_str().ok()).is_some_and(|v| v.contains("\"https\"")))
}

/// The rate-limit key for a guest request. `cf-connecting-ip` is used ONLY
/// when the TCP peer is loopback (the local cloudflared); from any other peer
/// the header is attacker-controlled and ignored. It is a rate-limit key,
/// never a reason to trust anyone. IPv6 clients are keyed by their /64, so one
/// subscriber cannot dodge the limit by cycling addresses.
pub fn client_key(peer: Option<IpAddr>, headers: &HeaderMap) -> String {
    let via_tunnel = peer.filter(|p| is_loopback_ip(*p)).and_then(|_| {
        headers.get("cf-connecting-ip").and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<IpAddr>().ok())
    });
    let key_of = |ip: IpAddr| match ip {
        IpAddr::V6(v6) if v6.to_ipv4_mapped().is_none() => {
            let s = v6.segments();
            format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
        }
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(|v4| v4.to_string()).unwrap_or_default(),
        IpAddr::V4(v4) => v4.to_string(),
    };
    match (via_tunnel, peer) {
        (Some(ip), _) => format!("tunnel:{}", key_of(ip)),
        (None, Some(ip)) => key_of(ip),
        (None, None) => "unknown".into(),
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
    // #137 round 1: a forwarding hop means a proxy carried this request, so
    // it is refused whatever address it names (a loopback hop is still a
    // proxy on this computer relaying someone else, e.g. cloudflared).
    for name in ["x-forwarded-for", "x-real-ip", "x-client-ip"] {
        if headers.contains_key(name) {
            return Some(format!("proxy header `{name}` present"));
        }
    }
    for value in header_values(headers, "forwarded") {
        for element in value.split([',', ';']) {
            if let Some((k, v)) = element.trim().split_once('=') {
                let v = v.trim().trim_matches('"');
                match k.trim().to_ascii_lowercase().as_str() {
                    "for" => {
                        return Some("`forwarded: for=` present".into());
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
            // #137 round 1: any forwarding hop, loopback included.
            &[("x-forwarded-for", "127.0.0.1")],
            &[("x-forwarded-for", "::1")],
            &[("x-real-ip", "127.0.0.1")],
            &[("x-client-ip", "::1")],
            &[("forwarded", "for=127.0.0.1")],
            &[("forwarded", "for=\"[::1]\"")],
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

    #[test]
    fn join_codes_are_40_bit_crockford_and_unique() {
        let codes: std::collections::HashSet<String> = (0..2000).map(|_| generate_join_code()).collect();
        assert_eq!(codes.len(), 2000);
        for c in &codes {
            assert_eq!(c.len(), JOIN_CODE_LEN);
            assert!(c.bytes().all(|b| CROCKFORD.contains(&b)), "{c}");
            assert_eq!(normalize_join_code(c).as_deref(), Some(c.as_str()));
        }
        // Every symbol shows up (the 40 bits are spread across all 8 chars).
        let used: std::collections::HashSet<u8> = codes.iter().flat_map(|c| c.bytes()).collect();
        assert_eq!(used.len(), 32);
    }

    #[test]
    fn offered_codes_are_normalized_or_rejected() {
        assert_eq!(normalize_join_code(" ab0ilo23 ").as_deref(), Some("AB011023"));
        for bad in ["", "ABC", "ABCDEFGHJ", "ABCD-EFG", "ABCDEFGU", "ABCDÉFGH", "ABCD EFG"] {
            assert_eq!(normalize_join_code(bad), None, "{bad:?}");
        }
    }

    fn gate(per_ip: u32, backoff_ms: u64, global: u32) -> JoinGate {
        JoinGate::new(JoinLimits {
            per_ip_failures: per_ip,
            backoff_ms,
            max_backoff_ms: backoff_ms * 4,
            forget_after_ms: 3_600_000,
            global_fail_limit: global,
            global_window_ms: 60_000,
            former_codes: 2,
            former_code_ttl_ms: 600_000,
        })
    }

    #[test]
    fn a_client_is_locked_out_after_n_wrong_codes_until_the_backoff_expires() {
        let g = gate(3, 30_000, 1000);
        let code = g.code();
        let t0 = Instant::now();
        assert!(matches!(g.check("1.2.3.4", Some(&code), t0), JoinVerdict::Admit { .. }));
        for _ in 0..3 {
            assert_eq!(g.check("1.2.3.4", Some("ZZZZZZZZ"), t0), JoinVerdict::Refuse);
        }
        // Locked: even the right code is refused without being compared.
        assert_eq!(g.check("1.2.3.4", Some(&code), t0 + Duration::from_secs(29)), JoinVerdict::Limited(Duration::from_secs(1)));
        assert!(matches!(g.check("5.6.7.8", Some(&code), t0), JoinVerdict::Admit { .. }), "other clients are unaffected");
        // Backoff over: the right code works and clears the record.
        assert!(matches!(g.check("1.2.3.4", Some(&code), t0 + Duration::from_secs(30)), JoinVerdict::Admit { .. }));
        // A second lockout lasts twice as long.
        let t1 = t0 + Duration::from_secs(31);
        for _ in 0..3 {
            g.check("9.9.9.9", None, t1);
        }
        for _ in 0..3 {
            g.check("9.9.9.9", None, t1 + Duration::from_secs(30));
        }
        assert!(matches!(g.check("9.9.9.9", Some(&code), t1 + Duration::from_secs(89)), JoinVerdict::Limited(_)));
        assert!(matches!(g.check("9.9.9.9", Some(&code), t1 + Duration::from_secs(90)), JoinVerdict::Admit { .. }));
    }

    #[test]
    fn the_global_limit_refuses_wrong_codes_but_admits_the_right_one() {
        let g = gate(1000, 1000, 5);
        let code = g.code();
        let t0 = Instant::now();
        for i in 0..5 {
            assert_eq!(g.check(&format!("10.0.0.{i}"), Some("ZZZZZZZZ"), t0), JoinVerdict::Refuse);
        }
        // Tripped: any further wrong code is 429 at once, from anyone ...
        assert!(matches!(g.check("10.9.9.8", Some("ZZZZZZZY"), t0 + Duration::from_secs(1)), JoinVerdict::Limited(_)));
        assert!(matches!(g.check("10.9.9.7", None, t0 + Duration::from_secs(1)), JoinVerdict::Limited(_)));
        // ... but the exact code still gets in (#137 round 1: no permanent DoS).
        assert!(matches!(g.check("10.9.9.9", Some(&code), t0 + Duration::from_secs(2)), JoinVerdict::Admit { .. }));
        // Wrong codes keep it tripped while they keep coming (bounded memory).
        for s in 2..200 {
            assert!(matches!(g.check("10.9.9.6", Some("ZZZZZZZX"), t0 + Duration::from_millis(s * 250)), JoinVerdict::Limited(_)));
        }
        assert!(g.state.lock().unwrap().recent.len() <= 5);
        // A quiet minute later it has slid.
        assert_eq!(g.check("10.9.9.5", Some("ZZZZZZZW"), t0 + Duration::from_secs(200)), JoinVerdict::Refuse);
    }

    #[test]
    fn during_the_global_cap_a_locked_client_stays_locked_even_with_the_code() {
        let g = gate(3, 30_000, 5);
        let code = g.code();
        let t0 = Instant::now();
        for _ in 0..3 {
            g.check("6.6.6.6", Some("ZZZZZZZZ"), t0);
        }
        for i in 0..5 {
            g.check(&format!("10.0.0.{i}"), Some("ZZZZZZZZ"), t0);
        }
        assert!(matches!(g.check("6.6.6.6", Some(&code), t0), JoinVerdict::Limited(_)));
        assert!(matches!(g.check("7.7.7.7", Some(&code), t0), JoinVerdict::Admit { .. }));
    }

    #[test]
    fn rotated_codes_are_stale_not_guesses() {
        let g = gate(3, 30_000, 5);
        let t0 = Instant::now();
        let first = g.code();
        let second = g.rotate_at(t0);
        let third = g.rotate_at(t0);
        // Twenty retries of either old code from one shared IP: refused as
        // stale, never counted (neither per IP nor globally).
        for _ in 0..20 {
            assert_eq!(g.check("wan", Some(&first), t0), JoinVerdict::Stale);
            assert_eq!(g.check("wan", Some(&second.to_ascii_lowercase()), t0), JoinVerdict::Stale);
        }
        assert!(g.state.lock().unwrap().recent.is_empty());
        assert!(matches!(g.check("wan", Some(&third), t0), JoinVerdict::Admit { .. }));
        // Only `former_codes` (2) are remembered ...
        let fourth = g.rotate_at(t0);
        assert_eq!(g.check("x", Some(&first), t0), JoinVerdict::Refuse);
        assert_eq!(g.check("x", Some(&third), t0), JoinVerdict::Stale);
        // ... and only for `former_code_ttl_ms`.
        assert_eq!(g.check("y", Some(&third), t0 + Duration::from_secs(600)), JoinVerdict::Refuse);
        assert!(matches!(g.check("y", Some(&fourth), t0 + Duration::from_secs(600)), JoinVerdict::Admit { .. }));
    }

    #[test]
    fn the_default_per_ip_limit_fits_a_household_after_a_restart() {
        let g = JoinGate::new(JoinLimits::default());
        let t0 = Instant::now();
        for _ in 0..12 {
            assert_eq!(g.check("tunnel:198.51.100.1", Some("ZZZZZZZZ"), t0), JoinVerdict::Refuse);
        }
        assert!(matches!(g.check("tunnel:198.51.100.1", Some(&g.code()), t0), JoinVerdict::Admit { .. }));
        // ... while a guesser is still stopped within 15 tries.
        let locked_after = (1..=20).find(|_| matches!(g.check("9.9.9.9", Some("ZZZZZZZZ"), t0), JoinVerdict::Limited(_)));
        assert_eq!(locked_after, Some(16));
    }

    #[test]
    fn guest_asset_cookies_are_bound_to_the_code_generation_and_the_live_invite() {
        let s = GuestSessions::default();
        let room = s.room_cookie(3);
        assert!(s.room_cookie_valid(&room, 3));
        assert!(!s.room_cookie_valid(&room, 4), "rotation retires it");
        assert!(!s.room_cookie_valid(&s.room_cookie(4).replace("4.", "3."), 3), "an epoch swap breaks the MAC");
        assert!(!GuestSessions::default().room_cookie_valid(&room, 3), "another process's key");
        for junk in ["", "3", "3.", ".x", "x.y"] {
            assert!(!s.room_cookie_valid(junk, 3), "{junk:?}");
        }
        let mk = |member: &str, token: &str, revoked| InviteRecord {
            member_id: member.into(),
            member_name: member.into(),
            token: token.into(),
            created_at: String::new(),
            last_submitted_at: None,
            submission_count: 0,
            revoked,
        };
        let cookie = s.invite_cookie("rose", "tok-1");
        assert!(!cookie.contains("tok-1"));
        assert!(s.invite_cookie_valid(&cookie, &[mk("rose", "tok-1", false)]));
        assert!(!s.invite_cookie_valid(&cookie, &[mk("rose", "tok-1", true)]), "revoked");
        assert!(!s.invite_cookie_valid(&cookie, &[mk("rose", "tok-2", false)]), "rotated token");
        assert!(!s.invite_cookie_valid(&cookie, &[mk("bob", "tok-1", false)]), "other member");
    }

    #[test]
    fn https_tunnel_detection_trusts_only_a_loopback_peer() {
        let lo: IpAddr = "127.0.0.1".parse().unwrap();
        assert!(via_https_tunnel(Some(lo), &hm(&[("x-forwarded-proto", "https")])));
        assert!(via_https_tunnel(Some(lo), &hm(&[("cf-visitor", "{\"scheme\":\"https\"}")])));
        assert!(!via_https_tunnel(Some(lo), &hm(&[("x-forwarded-proto", "http")])));
        assert!(!via_https_tunnel(Some("192.168.1.5".parse().unwrap()), &hm(&[("x-forwarded-proto", "https")])));
        assert_eq!(cookie_value(&hm(&[("cookie", "a=1; rr_play=3.x"), ("cookie", "b=2")]), "rr_play"), Some("3.x"));
        assert_eq!(cookie_value(&hm(&[("cookie", "xrr_play=1")]), "rr_play"), None);
    }

    #[test]
    fn rotation_retires_the_old_code_and_bumps_the_epoch() {
        let g = gate(100, 1000, 100);
        let (old, e0) = (g.code(), g.epoch());
        let new = g.rotate();
        assert_ne!(old, new);
        assert_eq!(g.epoch(), e0 + 1);
        let now = Instant::now();
        // Refused (as stale, #137 round 1), never admitted.
        assert_eq!(g.check("a", Some(&old), now), JoinVerdict::Stale);
        assert_eq!(g.check("a", Some(&new), now), JoinVerdict::Admit { epoch: e0 + 1 });
    }

    #[test]
    fn cf_connecting_ip_is_a_key_only_from_a_loopback_peer() {
        let cf = hm(&[("cf-connecting-ip", "203.0.113.9")]);
        assert_eq!(client_key(Some("127.0.0.1".parse().unwrap()), &cf), "tunnel:203.0.113.9");
        assert_eq!(client_key(Some("::1".parse().unwrap()), &cf), "tunnel:203.0.113.9");
        // A LAN or public peer cannot pick its own key with the header.
        assert_eq!(client_key(Some("192.168.1.50".parse().unwrap()), &cf), "192.168.1.50");
        assert_eq!(client_key(Some("198.51.100.4".parse().unwrap()), &cf), "198.51.100.4");
        assert_eq!(client_key(Some("127.0.0.1".parse().unwrap()), &hm(&[("cf-connecting-ip", "not-an-ip")])), "127.0.0.1");
        assert_eq!(client_key(Some("127.0.0.1".parse().unwrap()), &hm(&[("x-forwarded-for", "203.0.113.9")])), "127.0.0.1");
        // IPv6 clients share one key per /64.
        let a = client_key(Some("127.0.0.1".parse().unwrap()), &hm(&[("cf-connecting-ip", "2001:db8:1:2::5")]));
        let b = client_key(Some("127.0.0.1".parse().unwrap()), &hm(&[("cf-connecting-ip", "2001:db8:1:2:ffff::9")]));
        assert_eq!(a, b);
        assert_eq!(client_key(None, &HeaderMap::new()), "unknown");
    }
}
