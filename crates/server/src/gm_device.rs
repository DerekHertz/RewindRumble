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
//! * `/gm` lists paired GM devices with Revoke. Revoke takes the write side of
//!   [`GmDevices::gate`]; every paired request and every paired `/ws/gm`
//!   frame holds the read side while it runs and re-checks the pairing under
//!   it, so a command that was in flight either finished before the revoke
//!   or never applies. The device's GM sockets are closed at once. Pairings
//!   live in memory: a server restart ends all of them.
//! * Separate credentials: the host-bar cookie (`rr_host`) opens nothing
//!   here, and `rr_gm` opens nothing on the host bar. One phone may hold
//!   both; that is the owner's choice, and the `/gm` pairing panel says a GM
//!   device sees the answers.
//! * For a non-loopback peer, `Origin` must name the `Host` on the redeem POST
//!   and the `/ws/gm` upgrade (and, when a browser sends it, on any GM API
//!   call).

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::Instant;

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

#[derive(Debug, Clone)]
struct Device {
    id: u64,
    token_hash: [u8; 32],
    label: String,
    address: String,
    paired_at: String,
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
    state: Mutex<DeviceState>,
    attempts: RateLimiter,
    /// Read: a paired device's request or `/ws/gm` frame in flight. Write: a revoke.
    gate: Arc<RwLock<()>>,
}

impl GmDevices {
    pub fn new(limits: HostLimits) -> Self {
        let attempts = RateLimiter::new(limits.per_client_attempts, limits.per_client_refill_per_sec);
        Self { limits, state: Mutex::new(DeviceState::default()), attempts, gate: Arc::new(RwLock::new(())) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, DeviceState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A fresh one-time code (replacing any pending one), unless the device list is full.
    pub fn start(&self, now: Instant) -> Result<String, GmPairRefusal> {
        let mut st = self.lock();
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
        let mut st = self.lock();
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
        });
        tracing::info!("GM device pairing: a device at {address} is now a GM remote (#{id})");
        Ok((token, id))
    }

    /// The id of the live pairing `token` belongs to (every device compared, constant time each).
    pub fn verify(&self, token: &str) -> Option<u64> {
        let st = self.lock();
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

    /// Holds off any revoke while device `id` acts; `None` if it is no longer paired.
    pub async fn hold(&self, id: u64) -> Option<OwnedRwLockReadGuard<()>> {
        let guard = self.gate.clone().read_owned().await;
        self.is_paired(id).then_some(guard)
    }

    /// Ends device `id`'s pairing once every request it has in flight is done.
    /// `true` if it was paired. The caller closes its sockets.
    pub async fn revoke(&self, id: u64) -> bool {
        let _w = self.gate.write().await;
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

    pub fn status(&self, now: Instant, online: &HashMap<u64, usize>) -> GmDeviceStatus {
        let st = self.lock();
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

fn access(state: &AppState, ip: Option<IpAddr>, headers: &HeaderMap) -> Access {
    if laptop_peer(ip) {
        return Access::Laptop;
    }
    match cookie_value(headers, GM_DEVICE_COOKIE).and_then(|t| state.gm_devices.verify(t)) {
        Some(id) => Access::Device(id),
        None => Access::Refused,
    }
}

fn unpaired() -> Response {
    no_store(
        ApiError::new(StatusCode::FORBIDDEN, "gm_device_unpaired", "This device isn't paired for the Game Master. Pair it from /gm on the laptop running the game.")
            .into_response(),
    )
}

fn foreign_origin() -> Response {
    tracing::warn!("blocked GM request from a foreign Origin");
    ApiError::forbidden("The Game Master pages only accept requests from pages this server served").into_response()
}

/// `/api/gm/*` and `/ws/gm` (applied inside `gm_guard`): the laptop passes;
/// any other peer needs a live `rr_gm` pairing and, for the socket, an
/// `Origin` equal to `Host`. A paired request runs holding off revokes.
pub async fn require_gm_device(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let ip = peer_of(req.extensions());
    let id = match access(&state, ip, req.headers()) {
        Access::Laptop => return next.run(req).await,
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
        Access::Laptop | Access::Device(_) => next.run(req).await,
        Access::Refused => pair_page(req.method() == Method::HEAD),
    }
}

/// What an unpaired device sees at `/gm`: a code box and nothing of the game.
fn pair_page(head: bool) -> Response {
    let body = if head { String::new() } else { PAIR_PAGE.to_string() };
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
  function pair(code) {
    btn.disabled = true; msg.textContent = "Pairing…";
    fetch("/api/gm-device/pair", { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ code: code, label: label() }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, body: b }; }); })
      .then(function (r) {
        if (r.ok) { msg.textContent = "Paired! Opening the Game Master…"; location.replace(location.pathname + location.search); return; }
        msg.textContent = (r.body && r.body.message) || "That didn't work. Ask the laptop for a new code.";
        btn.disabled = false;
      }, function () { msg.textContent = "Couldn't reach the game. Check the Wi-Fi."; btn.disabled = false; });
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
    state.gm_devices.revoke(id).await;
    crate::lobby::close_gm_device_sockets(&state, id).await;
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
        Ok((token, _)) => {
            let cookie = format!("{GM_DEVICE_COOKIE}={token}; Max-Age={GM_DEVICE_COOKIE_MAX_AGE_SECS}; Path=/; HttpOnly; SameSite=Strict");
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
        GmDevices::new(HostLimits { code_ttl_ms: 60_000, max_wrong_per_code: 3, per_client_attempts: 100.0, per_client_refill_per_sec: 0.0 })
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
        assert!(d.revoke(ia).await);
        assert_eq!(d.verify(&a), None);
        assert_eq!(d.verify(&b), Some(ib));
        assert!(d.hold(ia).await.is_none());
        assert!(d.hold(ib).await.is_some());
        assert!(!d.revoke(ia).await);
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
    async fn a_revoke_waits_for_a_held_request() {
        let d = Arc::new(devices());
        let t0 = Instant::now();
        let (_, id) = d.redeem("x", &d.start(t0).unwrap(), "", "a", t0).unwrap();
        let held = d.hold(id).await.unwrap();
        let d2 = d.clone();
        let revoke = tokio::spawn(async move { d2.revoke(id).await });
        tokio::task::yield_now().await;
        assert!(d.is_paired(id), "revoke must wait for the in-flight command");
        drop(held);
        assert!(revoke.await.unwrap());
        assert!(!d.is_paired(id));
    }
}
