//! DER-86: other devices on the home Wi-Fi need laptop pairing for the GM.
//!
//! With `RR_GM_BIND=0.0.0.0` the GM listener is reachable from every device on
//! the Wi-Fi. Before DER-86 any of them could open `/gm`, `/api/gm/*` and
//! `/ws/gm` (invites, answer keys, full show control), including the playing
//! host's own phone. Now:
//!
//! * The laptop itself (a loopback TCP peer) needs nothing, exactly as before.
//! * Any other peer needs a live GM device pairing: the `rr_gm` cookie
//!   (HttpOnly, SameSite=Strict), a fresh 256-bit token the server keeps only
//!   as a SHA-256 hash and never logs. [`require_gm_device`] guards
//!   `/api/gm/*` and `/ws/gm`; [`gm_page_gate`] answers an unpaired device's
//!   `/gm` or `/gm/*` page with a small "Pair this device" page (code box, no
//!   GM data, no SPA shell). Both run after `gm_guard`, so a request that
//!   came through a tunnel or proxy is refused first, cookie or not.
//! * Pairing reuses the DER-84 rules ([`crate::pairing`]): only the laptop
//!   starts it (`/api/gm/gm-devices`, loopback only), the code is 8 Crockford
//!   characters, lives [`HostLimits::code_ttl_ms`], is spent by one use, dies
//!   after [`HostLimits::max_wrong_per_code`] wrong tries, costs every caller
//!   a token from its own attempt bucket, and is compared in constant time.
//!   The QR carries the code in the URL fragment (`/gm#pair=`), so it never
//!   reaches a server log. The TV never shows it.
//! * `/gm` lists paired GM devices with Revoke. Revoke drops the device from
//!   the list (its next request or frame fails at once) and closes its GM
//!   sockets in one lobby critical section, then waits at most
//!   [`REVOKE_DRAIN`] for its in-flight work. A paired request reads its
//!   whole body *before* it takes the read side of [`GmDevices::gate`] and
//!   re-checks the pairing, so a slow upload never holds a revoke (or other
//!   devices) up. Every `/ws/gm` command, and the room-code rotation, is
//!   re-checked under the lobby lock that applies it (`lobby::admit_gm`), so
//!   none lands after the revoke. A Studio (store) write admitted before the
//!   revoke may still finish after the drain gives up: accepted, it was
//!   admitted while the device was paired. Pairings live in
//!   memory: a server restart ends all of them, and each ends by itself after
//!   [`crate::Limits::gm_device_session_ms`] (12 hours), its slot freed and
//!   its open sockets closed.
//! * Separate credentials: the host-bar cookie (`rr_host`) opens nothing
//!   here, and `rr_gm` opens nothing on the host bar. One phone may hold
//!   both; that is the owner's choice, and the `/gm` pairing panel says a GM
//!   device sees the answers.
//! * For a non-loopback peer, `Origin` must name the `Host` on the redeem POST
//!   and the `/ws/gm` upgrade (and, when a browser sends it, on any GM API
//!   call). The laptop's own non-GET GM API calls and `/ws/gm` upgrade are refused when they come
//!   from a foreign web page (`Sec-Fetch-Site: cross-site`, or an `Origin`
//!   that is not the `Host`); curl and scripts send neither and still work.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Path, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tokio::sync::{OwnedRwLockReadGuard, RwLock};

use crate::error::{ApiError, ApiJson};
use crate::host::HostLimits;
use crate::pairing::{self, is_loopback, no_store, origin_matches_host, peer_of, take_code, token_hash, token_matches, ConnectInfoOpt, PendingCode};
use crate::security::{client_key, cookie_value, external_request_reason, generate_token, RateLimiter};
use crate::AppState;

/// A paired GM device's session cookie (HttpOnly; the page script never sees it).
pub const GM_DEVICE_COOKIE: &str = "rr_gm";
/// The cookie lasts a party night at most (pairings end on restart anyway).
pub const GM_DEVICE_COOKIE_MAX_AGE_SECS: u64 = 12 * 60 * 60;
/// How many devices besides the laptop may be paired at once.
pub const MAX_GM_DEVICES: usize = 4;
/// Longest device label kept for the `/gm` list.
pub const MAX_LABEL_CHARS: usize = 40;
/// How long a revoke waits for the device's in-flight work before it returns anyway.
pub const REVOKE_DRAIN: Duration = Duration::from_secs(2);

#[derive(Debug, Clone)]
struct Device {
    id: u64,
    token_hash: [u8; 32],
    label: String,
    address: String,
    paired_at: String,
    /// The pairing ends by itself here (the cookie's lifetime, enforced on the server).
    expires_at: Instant,
}

#[derive(Debug, Default)]
struct DeviceState {
    pending: Option<PendingCode>,
    devices: Vec<Device>,
    next_id: u64,
    /// Bumped by every pairing and every revoke (the model checker watches it).
    epoch: u64,
}

/// Why a GM device pairing attempt failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GmPairRefusal {
    /// No live code, an expired or used one, or the wrong one.
    BadCode,
    /// This client is out of attempts for now.
    Limited,
    /// [`MAX_GM_DEVICES`] are paired already.
    Full,
}

/// What `/gm` shows about GM device pairing (never a token, never the code).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GmDeviceStatus {
    /// Milliseconds the shown code still works, if one is pending.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_ms: Option<u64>,
    pub devices: Vec<PairedGmDevice>,
    pub max_devices: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedGmDevice {
    pub id: u64,
    pub label: String,
    pub address: String,
    pub paired_at: String,
    /// `/ws/gm` sockets this device has open right now.
    pub online: usize,
}

/// `POST /api/gm/gm-devices`: the code the laptop shows, once.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GmDevicePairStart {
    pub code: String,
    /// `<Wi-Fi app base>/gm#pair=<code>` for the `/gm` QR.
    pub pair_url: String,
    pub expires_in_ms: u64,
}

/// The GM device pairings: one pending code and up to [`MAX_GM_DEVICES`] devices.
#[derive(Debug)]
pub struct GmDevices {
    limits: HostLimits,
    /// How long one pairing lasts.
    session: Duration,
    state: Mutex<DeviceState>,
    attempts: RateLimiter,
    /// Read: a paired device's request or `/ws/gm` frame in flight. Write: a revoke.
    gate: Arc<RwLock<()>>,
}

impl GmDevices {
    pub fn new(limits: HostLimits, session: Duration) -> Self {
        let attempts = RateLimiter::new(limits.per_client_attempts, limits.per_client_refill_per_sec);
        Self { limits, session, state: Mutex::new(DeviceState::default()), attempts, gate: Arc::new(RwLock::new(())) }
    }

    /// How long one pairing lasts.
    pub fn session(&self) -> Duration {
        self.session
    }

    /// The device list with every expired pairing dropped (its slot freed).
    fn lock_at(&self, now: Instant) -> std::sync::MutexGuard<'_, DeviceState> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let before = st.devices.len();
        st.devices.retain(|d| now < d.expires_at);
        if st.devices.len() != before {
            st.epoch += 1;
            tracing::info!("GM device pairing: {} pairing(s) expired", before - st.devices.len());
        }
        st
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, DeviceState> {
        self.lock_at(Instant::now())
    }

    /// A fresh one-time code (replacing any pending one), unless the device list is full.
    pub fn start(&self, now: Instant) -> Result<String, GmPairRefusal> {
        let mut st = self.lock_at(now);
        if st.devices.len() >= MAX_GM_DEVICES {
            return Err(GmPairRefusal::Full);
        }
        let pending = PendingCode::fresh(now, self.limits.code_ttl_ms);
        let code = pending.code().to_string();
        st.pending = Some(pending);
        Ok(code)
    }

    /// Drops the pending code, if any.
    pub fn cancel_code(&self) {
        self.lock().pending = None;
    }

    /// Redeems `offered` for `client`. On success the code is spent and the
    /// new device's token (shown once) and id come back.
    pub fn redeem(&self, client: &str, offered: &str, label: &str, address: &str, now: Instant) -> Result<(String, u64), GmPairRefusal> {
        if !self.attempts.try_acquire(client) {
            tracing::warn!("GM device pairing: client {client} is out of attempts");
            return Err(GmPairRefusal::Limited);
        }
        let mut st = self.lock_at(now);
        if st.devices.len() >= MAX_GM_DEVICES {
            return Err(GmPairRefusal::Full);
        }
        if !take_code(&mut st.pending, offered, now, self.limits.max_wrong_per_code) {
            return Err(GmPairRefusal::BadCode);
        }
        st.epoch += 1;
        st.next_id += 1;
        let id = st.next_id;
        let token = generate_token();
        st.devices.push(Device {
            id,
            token_hash: token_hash(&token),
            label: pairing::clean_label(label, MAX_LABEL_CHARS, "GM device"),
            address: address.to_string(),
            paired_at: chrono::Utc::now().to_rfc3339(),
            expires_at: now + self.session,
        });
        tracing::info!("GM device pairing: a device at {address} is now a GM remote (#{id})");
        Ok((token, id))
    }

    /// The id of the live pairing `token` belongs to (every device compared, constant time each).
    pub fn verify(&self, token: &str) -> Option<u64> {
        self.verify_at(token, Instant::now())
    }

    /// [`Self::verify`] at `now` (an expired pairing matches nothing).
    pub fn verify_at(&self, token: &str, now: Instant) -> Option<u64> {
        let st = self.lock_at(now);
        st.devices.iter().fold(None, |found, d| if token_matches(&d.token_hash, token) { Some(d.id) } else { found })
    }

    /// Whether device `id` is still paired.
    pub fn is_paired(&self, id: u64) -> bool {
        self.lock().devices.iter().any(|d| d.id == id)
    }

    /// Bumps on every pairing and revoke.
    pub fn epoch(&self) -> u64 {
        self.lock().epoch
    }

    /// Holds off a revoke's drain while device `id` acts (never across a
    /// network read); `None` if it is no longer paired.
    pub async fn hold(&self, id: u64) -> Option<OwnedRwLockReadGuard<()>> {
        let guard = self.gate.clone().read_owned().await;
        self.is_paired(id).then_some(guard)
    }

    /// Ends device `id`'s pairing at once: its next request, frame or
    /// [`Self::hold`] fails. `true` if it was paired. The caller closes its
    /// sockets, then [`Self::drain`]s.
    pub fn revoke(&self, id: u64) -> bool {
        let mut st = self.lock();
        let before = st.devices.len();
        st.devices.retain(|d| d.id != id);
        let gone = st.devices.len() != before;
        if gone {
            st.epoch += 1;
            tracing::info!("GM device pairing: device #{id} revoked");
        }
        gone
    }

    /// Waits for the paired work already in flight (holds are short: no
    /// body reads), at most [`REVOKE_DRAIN`].
    pub async fn drain(&self) {
        if tokio::time::timeout(REVOKE_DRAIN, self.gate.write()).await.is_err() {
            tracing::warn!("GM device pairing: in-flight GM work still running after a revoke");
        }
    }

    pub fn status(&self, now: Instant, online: &HashMap<u64, usize>) -> GmDeviceStatus {
        let st = self.lock_at(now);
        GmDeviceStatus {
            pending_ms: pairing::pending_ms(&st.pending, now),
            devices: st
                .devices
                .iter()
                .map(|d| PairedGmDevice {
                    id: d.id,
                    label: d.label.clone(),
                    address: d.address.clone(),
                    paired_at: d.paired_at.clone(),
                    online: online.get(&d.id).copied().unwrap_or(0),
                })
                .collect(),
            max_devices: MAX_GM_DEVICES,
        }
    }
}

/// Set by [`require_gm_device`] on a paired device's request (absent for the laptop).
#[derive(Debug, Clone, Copy)]
pub struct GmDeviceAdmission(pub u64);

/// Who may use the GM surface: the laptop, or a paired device (its id).
enum Access {
    Laptop,
    Device(u64),
    Refused,
}

/// No recorded peer means an in-process caller (tests built with `oneshot`),
/// the same convention `gm_guard` uses; the real listeners always record it.
fn laptop_peer(ip: Option<IpAddr>) -> bool {
    ip.is_none_or(is_loopback)
}

/// Whether this peer may use the GM surface (the laptop or a live pairing).
pub(crate) fn has_gm_access(state: &AppState, ip: Option<IpAddr>, headers: &HeaderMap) -> bool {
    !matches!(access(state, ip, headers), Access::Refused)
}

fn access(state: &AppState, ip: Option<IpAddr>, headers: &HeaderMap) -> Access {
    if laptop_peer(ip) {
        return Access::Laptop;
    }
    match cookie_value(headers, GM_DEVICE_COOKIE).and_then(|t| state.gm_devices.verify(t)) {
        Some(id) => Access::Device(id),
        None => Access::Refused,
    }
}

pub(crate) fn unpaired() -> Response {
    no_store(
        ApiError::new(StatusCode::FORBIDDEN, "gm_device_unpaired", "This device isn't paired for the Game Master. Pair it from /gm on the laptop running the game.")
            .into_response(),
    )
}

/// A laptop request a foreign web page fired: a browser marks it
/// `Sec-Fetch-Site: cross-site`, or names another `Origin` than the `Host`.
/// curl, scripts and the Vite dev proxy (`changeOrigin: false`) pass.
fn cross_site(headers: &HeaderMap) -> bool {
    let site = headers.get("sec-fetch-site").and_then(|v| v.to_str().ok()).map(str::to_ascii_lowercase);
    site.as_deref() == Some("cross-site") || !origin_matches_host(headers, false)
}

/// The largest body any GM API route accepts (each route's own limit still applies).
fn max_gm_body(limits: &crate::Limits) -> usize {
    const SLACK: usize = 1024 * 1024;
    (limits.max_chat_bytes.max(limits.max_photo_bytes) as usize + SLACK).max(crate::forms_csv::MAX_BODY_BYTES)
}

fn foreign_origin() -> Response {
    tracing::warn!("blocked GM request from a foreign Origin");
    ApiError::forbidden("The Game Master pages only accept requests from pages this server served").into_response()
}

/// `/api/gm/*` and `/ws/gm` (applied inside `gm_guard`): the laptop passes
/// (unless a foreign web page fired a non-GET call or opened the socket); any other peer needs a
/// live `rr_gm` pairing and, for the socket, an `Origin` equal to `Host`. A
/// paired request reads its body first, then re-checks the pairing and runs
/// holding off a revoke's drain (never across a network read).
pub async fn require_gm_device(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let ip = peer_of(req.extensions());
    let id = match access(&state, ip, req.headers()) {
        Access::Laptop => {
            // PR #165: the `/ws/gm` upgrade (a GET) is a command channel, so it follows the non-GET rule.
            let reads = matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS) && !req.headers().contains_key(header::UPGRADE);
            if !reads && cross_site(req.headers()) {
                return foreign_origin();
            }
            return next.run(req).await;
        }
        Access::Refused => {
            tracing::warn!("blocked GM request from an unpaired device at {}", ip.map(|i| i.to_string()).unwrap_or_default());
            return unpaired();
        }
        Access::Device(id) => id,
    };
    let socket = req.headers().contains_key(header::UPGRADE);
    if !origin_matches_host(req.headers(), socket) {
        return foreign_origin();
    }
    if !socket {
        let (parts, body) = req.into_parts();
        let bytes = match axum::body::to_bytes(body, max_gm_body(&state.config.limits)).await {
            Ok(b) => b,
            Err(_) => return ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "That upload is too large").into_response(),
        };
        req = Request::from_parts(parts, axum::body::Body::from(bytes));
    }
    let Some(_held) = state.gm_devices.hold(id).await else { return unpaired() };
    req.extensions_mut().insert(GmDeviceAdmission(id));
    next.run(req).await
}

/// The live-room router's [`require_gm_device`], for its `/ws/gm` route only
/// (`/ws/room` and `/api/room/info` stay open on the Wi-Fi).
pub async fn gm_socket_pairing(state: State<AppState>, req: Request, next: Next) -> Response {
    if req.extensions().get::<axum::extract::MatchedPath>().is_some_and(|p| p.as_str() == "/ws/gm") {
        require_gm_device(state, req, next).await
    } else {
        next.run(req).await
    }
}

/// Whether `raw_path` names a GM page however it is spelled: decoded,
/// backslashes as slashes, dot segments resolved and case folded, its first
/// segment starts with `gm` (`/gm`, `/gm/studio`, `/GM/`, `/%67m`, `/x/../gm`).
pub fn is_gm_page(raw_path: &str) -> bool {
    let mut p = raw_path.to_string();
    for _ in 0..3 {
        p = percent_decode(&p);
    }
    let p = p.replace('\\', "/").to_ascii_lowercase();
    let mut segs: Vec<&str> = Vec::new();
    for s in p.split('/') {
        match s {
            "" | "." => {}
            ".." => {
                segs.pop();
            }
            s => segs.push(s),
        }
    }
    segs.first().is_some_and(|s| s.starts_with("gm"))
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The SPA fallback (inside `gm_guard`): a GM page asked for by an unpaired
/// device on the Wi-Fi gets the pairing page instead of the app shell.
pub async fn gm_page_gate(State(state): State<AppState>, req: Request, next: Next) -> Response {
    if !is_gm_page(req.uri().path()) {
        return next.run(req).await;
    }
    match access(&state, peer_of(req.extensions()), req.headers()) {
        Access::Laptop | Access::Device(_) => {
            // PR #165: never cached. A tab whose pairing ended goes to `/gm` and must
            // get the pair page from here; a cached shell would boot the GM again and loop.
            let mut res = next.run(req).await;
            res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            res
        }
        Access::Refused => pair_page(req.method() == Method::HEAD, req.headers()),
    }
}

/// `http://localhost:<the port this request came in on>/gm`: where the
/// laptop itself opens the Game Master (its own LAN address counts as
/// another device).
fn laptop_gm_url(headers: &HeaderMap) -> String {
    let port = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.rsplit_once(':'))
        .map(|(_, p)| p)
        .filter(|p| !p.is_empty() && p.len() <= 5 && p.bytes().all(|b| b.is_ascii_digit()));
    match port {
        Some(p) => format!("http://localhost:{p}/gm"),
        None => "http://localhost/gm".into(),
    }
}

/// What an unpaired device sees at `/gm`: a code box and nothing of the game.
fn pair_page(head: bool, headers: &HeaderMap) -> Response {
    let body = if head { String::new() } else { PAIR_PAGE.replace("{{LAPTOP_GM_URL}}", &laptop_gm_url(headers)) };
    let mut res = (StatusCode::FORBIDDEN, body).into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert("x-robots-tag", HeaderValue::from_static("noindex, nofollow"));
    no_store(res)
}

const PAIR_PAGE: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Pair this device</title>
<style>
:root { color-scheme: light dark; --bg: #fff8ee; --fg: #2a1f3d; --muted: #6b5f80; --accent: #ff6b4a; --card: #ffffff; --line: #e8dccb; }
@media (prefers-color-scheme: dark) { :root { --bg: #1b1426; --fg: #f6efe4; --muted: #b9aecb; --card: #261d35; --line: #3a2f4d; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg); font: 16px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; padding: 16px; }
main { width: 100%; max-width: 420px; background: var(--card); border: 2px solid var(--line); border-radius: 18px; padding: 24px; }
h1 { font-size: 1.5rem; margin: 0 0 8px; }
p { margin: 0 0 12px; color: var(--muted); }
label { display: block; font-weight: 700; margin: 16px 0 6px; }
input { width: 100%; font: 700 1.6rem/1.2 ui-monospace, monospace; letter-spacing: .15em; text-transform: uppercase; padding: 10px 12px; border-radius: 12px; border: 2px solid var(--line); background: var(--bg); color: var(--fg); }
button { margin-top: 14px; width: 100%; font: 800 1.1rem/1 system-ui, sans-serif; padding: 14px; border: 0; border-radius: 12px; background: var(--accent); color: #fff; cursor: pointer; }
button:disabled { opacity: .6; }
#msg { min-height: 1.4em; margin-top: 12px; font-weight: 600; color: var(--fg); }
.note { font-size: .9rem; margin-top: 16px; }
</style>
</head>
<body>
<main data-testid="gm-device-pair-page">
<h1>Pair this device</h1>
<p>This device isn't paired as a Game Master remote yet.</p>
<p>On the laptop running the game, open <strong>/gm</strong> and press <strong>Pair another GM device</strong>. Scan its QR with this device, or type the code here.</p>
<form id="f">
<label for="code">Pairing code</label>
<input id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="16" inputmode="text" data-testid="gm-device-code" required>
<button id="go" type="submit" data-testid="gm-device-pair">Pair this device</button>
</form>
<p id="msg" role="status" data-testid="gm-device-msg"></p>
<p class="note">A Game Master device sees the answers and every invite. Players' own phones should stay on /play.</p>
<p class="note" data-testid="gm-device-laptop-hint">On the laptop itself, open <strong>{{LAPTOP_GM_URL}}</strong>.</p>
</main>
<script>
(function () {
  var input = document.getElementById("code"), btn = document.getElementById("go"), msg = document.getElementById("msg");
  var m = /^#pair=([A-Za-z0-9-]{1,32})$/.exec(location.hash);
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  function label() {
    var ua = navigator.userAgent;
    return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android device" : "GM device";
  }
  function refused(b) {
    var code = b && b.code;
    if (code === "rate_limited") return "Too many tries from this device. Wait 30 seconds, then try again.";
    if (code === "gm_devices_full") return "The laptop has the most GM devices it allows. Revoke one on the laptop's /gm, then ask for a new code.";
    if (code === "bad_pair_code") return "That code didn't work. Ask the laptop for a new one.";
    return (b && (b.error || b.message)) || "That didn't work. Ask the laptop for a new code.";
  }
  function fail(text) { msg.textContent = text; btn.disabled = false; }
  function pair(code) {
    if (typeof fetch !== "function") { fail("This browser can't pair. Open this page in an up-to-date browser."); return; }
    btn.disabled = true; msg.textContent = "Pairing…";
    try {
      fetch("/api/gm-device/pair", { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ code: code, label: label() }) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, body: b }; }); })
        .then(function (r) {
          if (r.ok) { msg.textContent = "Paired! Opening the Game Master…"; location.replace(location.pathname + location.search); return; }
          fail(refused(r.body));
        }, function () { fail("Couldn't reach the game. Check the Wi-Fi."); });
    } catch (e) { fail("Couldn't reach the game. Check the Wi-Fi."); }
  }
  document.getElementById("f").addEventListener("submit", function (e) { e.preventDefault(); var c = input.value.trim(); if (c) pair(c); });
  if (m) { input.value = m[1].toUpperCase(); pair(m[1]); }
})();
</script>
</body>
</html>
"#;

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/// Pairing admin answers this computer only.
async fn laptop_only(req: Request, next: Next) -> Response {
    if !pairing::is_laptop(peer_of(req.extensions()), req.headers()) {
        tracing::warn!("blocked GM device pairing control from a non-loopback peer");
        return ApiError::forbidden("Pair GM devices from /gm on the laptop running the game").into_response();
    }
    next.run(req).await
}

/// The redeem route refuses tunnel and proxy traffic itself too (defense in
/// depth on top of `gm_guard`).
async fn lan_only(req: Request, next: Next) -> Response {
    let ip = peer_of(req.extensions());
    if let Some(reason) = external_request_reason(req.headers(), ip) {
        tracing::warn!("blocked GM device pairing request: {reason}");
        return ApiError::forbidden("GM devices pair only on your home Wi-Fi").into_response();
    }
    next.run(req).await
}

/// `/api/gm/gm-devices` (nested under the guarded GM API by the caller).
pub fn gm_router() -> Router<AppState> {
    Router::new()
        .route("/gm-devices", get(status).post(start).delete(cancel))
        .route("/gm-devices/{id}", delete(revoke))
        .route_layer(axum::middleware::from_fn(laptop_only))
}

/// `/api/gm-device/pair` on the GM listener (wrapped in `gm_guard` by the caller).
pub fn device_router() -> Router<AppState> {
    Router::new().route("/api/gm-device/pair", post(redeem)).route_layer(axum::middleware::from_fn(lan_only))
}

async fn status_now(state: &AppState) -> GmDeviceStatus {
    let online = crate::lobby::gm_device_socket_counts(state).await;
    state.gm_devices.status(Instant::now(), &online)
}

async fn status(State(state): State<AppState>) -> Response {
    no_store(Json(status_now(&state).await).into_response())
}

async fn start(State(state): State<AppState>) -> Response {
    match state.gm_devices.start(Instant::now()) {
        Ok(code) => no_store(
            Json(GmDevicePairStart {
                pair_url: format!("{}/gm#pair={code}", state.config.lan_app_base_url),
                code,
                expires_in_ms: state.config.limits.gm_device.code_ttl_ms,
            })
            .into_response(),
        ),
        Err(_) => full().into_response(),
    }
}

fn full() -> ApiError {
    ApiError::conflict("gm_devices_full", format!("{MAX_GM_DEVICES} GM devices are paired already. Revoke one first."))
}

async fn cancel(State(state): State<AppState>) -> Response {
    state.gm_devices.cancel_code();
    no_store(Json(status_now(&state).await).into_response())
}

async fn revoke(State(state): State<AppState>, Path(id): Path<u64>) -> Response {
    crate::lobby::revoke_gm_device(&state, id).await;
    state.gm_devices.drain().await;
    no_store(Json(status_now(&state).await).into_response())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairBody {
    code: String,
    #[serde(default)]
    label: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Paired {
    paired: bool,
}

async fn redeem(State(state): State<AppState>, ConnectInfoOpt(ip): ConnectInfoOpt, headers: HeaderMap, ApiJson(body): ApiJson<PairBody>) -> Response {
    if !laptop_peer(ip) && !origin_matches_host(&headers, true) {
        return foreign_origin();
    }
    let client = client_key(ip, &headers);
    let address = ip.map(|i| i.to_string()).unwrap_or_else(|| "unknown".into());
    match state.gm_devices.redeem(&client, &body.code, &body.label, &address, Instant::now()) {
        Ok((token, id)) => {
            // The pairing ends by itself: its slot is freed and its open GM sockets close.
            let session = state.gm_devices.session();
            let st = state.clone();
            tokio::spawn(async move {
                tokio::time::sleep(session).await;
                if !st.gm_devices.is_paired(id) {
                    crate::lobby::close_gm_device_sockets(&st, id).await;
                }
            });
            let max_age = session.as_secs().clamp(1, GM_DEVICE_COOKIE_MAX_AGE_SECS);
            let cookie = format!("{GM_DEVICE_COOKIE}={token}; Max-Age={max_age}; Path=/; HttpOnly; SameSite=Strict");
            let mut res = Json(Paired { paired: true }).into_response();
            res.headers_mut().append(header::SET_COOKIE, HeaderValue::from_str(&cookie).expect("token is base64url"));
            no_store(res)
        }
        Err(GmPairRefusal::BadCode) => no_store(
            ApiError::new(StatusCode::FORBIDDEN, "bad_pair_code", "That pairing code didn't work. Ask the laptop for a new one.").into_response(),
        ),
        Err(GmPairRefusal::Full) => no_store(full().into_response()),
        Err(GmPairRefusal::Limited) => {
            let mut res = ApiError::rate_limited().into_response();
            res.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("30"));
            no_store(res)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn devices() -> GmDevices {
        GmDevices::new(HostLimits { code_ttl_ms: 60_000, max_wrong_per_code: 3, per_client_attempts: 100.0, per_client_refill_per_sec: 0.0 }, Duration::from_secs(3600))
    }

    #[test]
    fn gm_pages_are_recognised_however_they_are_spelled() {
        for p in ["/gm", "/gm/", "/gm/studio", "/GM/studio", "/Gm", "/%67m", "/g%6D/studio", "/%2567m", "//gm", "/./gm", "/x/../gm/studio", "/play/../gm", "\\gm", "/gm;x=1"] {
            assert!(is_gm_page(p), "{p}");
        }
        for p in ["/", "/play", "/tv", "/submit", "/assets/index.js", "/favicon.svg", "/3d-kit", "/gm/../tv", "/%"] {
            assert!(!is_gm_page(p), "{p}");
        }
    }

    #[tokio::test]
    async fn devices_pair_verify_and_revoke_independently() {
        let d = devices();
        let t0 = Instant::now();
        let (a, ia) = d.redeem("x", &d.start(t0).unwrap(), "Tablet", "192.168.1.5", t0).unwrap();
        let (b, ib) = d.redeem("y", &d.start(t0).unwrap(), "", "192.168.1.6", t0).unwrap();
        assert_ne!(ia, ib);
        assert_eq!(d.verify(&a), Some(ia));
        assert_eq!(d.verify(&b), Some(ib));
        assert_eq!(d.verify("nope"), None);
        assert!(d.revoke(ia));
        assert_eq!(d.verify(&a), None);
        assert_eq!(d.verify(&b), Some(ib));
        assert!(d.hold(ia).await.is_none());
        assert!(d.hold(ib).await.is_some());
        assert!(!d.revoke(ia));
        let s = d.status(t0, &HashMap::from([(ib, 2)]));
        assert_eq!(s.devices.len(), 1);
        assert_eq!((s.devices[0].label.as_str(), s.devices[0].online), ("GM device", 2));
    }

    #[test]
    fn the_device_list_is_capped() {
        let d = devices();
        let t0 = Instant::now();
        for i in 0..MAX_GM_DEVICES {
            d.redeem(&format!("c{i}"), &d.start(t0).unwrap(), "", "a", t0).unwrap();
        }
        assert_eq!(d.start(t0), Err(GmPairRefusal::Full));
    }

    #[tokio::test]
    async fn a_revoke_ends_the_pairing_at_once_and_drains_held_work() {
        let d = Arc::new(devices());
        let t0 = Instant::now();
        let (_, id) = d.redeem("x", &d.start(t0).unwrap(), "", "a", t0).unwrap();
        let held = d.hold(id).await.unwrap();
        assert!(d.revoke(id), "no waiting for the in-flight command to drop the device");
        assert!(!d.is_paired(id));
        assert!(d.hold(id).await.is_none(), "its next request fails at once");
        let d2 = d.clone();
        let drain = tokio::spawn(async move { d2.drain().await });
        tokio::task::yield_now().await;
        assert!(!drain.is_finished(), "the drain waits for the held command");
        drop(held);
        drain.await.unwrap();
    }

    #[tokio::test]
    async fn a_drain_never_waits_longer_than_its_bound() {
        let d = devices();
        let t0 = Instant::now();
        let (_, id) = d.redeem("x", &d.start(t0).unwrap(), "", "a", t0).unwrap();
        let _stuck = d.hold(id).await.unwrap();
        d.revoke(id);
        let started = Instant::now();
        d.drain().await;
        let waited = started.elapsed();
        assert!(waited >= REVOKE_DRAIN && waited < REVOKE_DRAIN + Duration::from_secs(2), "{waited:?}");
    }

    #[test]
    fn a_pairing_ends_by_itself_and_frees_its_slot() {
        let d = devices();
        let t0 = Instant::now();
        let mut tokens = vec![];
        for i in 0..MAX_GM_DEVICES {
            tokens.push(d.redeem(&format!("c{i}"), &d.start(t0).unwrap(), "", "a", t0).unwrap().0);
        }
        assert_eq!(d.start(t0), Err(GmPairRefusal::Full));
        let late = t0 + d.session();
        assert_eq!(d.verify_at(&tokens[0], late - Duration::from_millis(1)).is_some(), true);
        assert_eq!(d.verify_at(&tokens[0], late), None, "expired on the server, not just in the cookie");
        assert!(d.start(late).is_ok(), "the expired slots are free again");
        assert!(d.status(late, &HashMap::new()).devices.is_empty());
    }

    #[test]
    fn a_gm_bind_to_one_lan_address_is_refused() {
        for ok in ["0.0.0.0:3001", "127.0.0.1:3001", "[::]:3001", "[::1]:3001"] {
            assert_eq!(crate::gm_bind_refusal(ok.parse().unwrap()), None, "{ok}");
        }
        for bad in ["192.168.1.10:3001", "10.0.0.5:4001", "[fe80::1]:3001"] {
            let why = crate::gm_bind_refusal(bad.parse().unwrap()).expect(bad);
            assert!(why.contains("0.0.0.0:") && why.contains("http://localhost:"), "{why}");
        }
    }

    #[test]
    fn the_laptop_hint_names_the_port_the_page_came_in_on() {
        let mut h = HeaderMap::new();
        h.insert(header::HOST, HeaderValue::from_static("192.168.1.10:4001"));
        assert_eq!(laptop_gm_url(&h), "http://localhost:4001/gm");
        h.insert(header::HOST, HeaderValue::from_static("gamepc"));
        assert_eq!(laptop_gm_url(&h), "http://localhost/gm");
        assert!(PAIR_PAGE.contains("{{LAPTOP_GM_URL}}"));
    }
}
