//! Rewind Rumble local server.
//!
//! Two physically separate listeners share one [`AppState`]:
//! * **GM + local app** (`RR_GM_BIND`, default `127.0.0.1:3001`): `/api/health`,
//!   `/api/gm/*`, the live room (`/api/room/info`, `/ws/room`, `/ws/gm`) and the
//!   SPA pages, all guarded against tunnel/proxy traffic, plus `/api/submit/*`.
//!   Never tunnel this port.
//! * **Guest** (`RR_SUBMIT_BIND`, default `127.0.0.1:3002`; health still says
//!   `submit-only`): `/api/health`, `/api/submit/*` and the `/submit` page (invite
//!   token), and `/play`, `/api/room/info` and `/ws/room` behind the
//!   room join code (`?room=`, [`security::JoinGate`]). This is the only port
//!   that may ever be exposed through an HTTPS tunnel; `/api/gm/*`, `/ws/gm` and
//!   every other GM page are simply not mounted here.

pub mod bingo;
pub mod error;
pub mod feud;
pub mod feud_boards;
mod files;
pub mod forms_csv;
mod gm;
pub mod gm_device;
pub mod host;
pub mod jeopardy_board;
pub mod lobby;
pub mod model;
mod pairing;
pub mod security;
pub mod sentence_starters;
pub mod show;
pub mod store;
pub mod strip;
mod submit;
pub mod survey;
pub mod tunnel;
pub mod upload;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{middleware, Json, Router};
use tokio::net::TcpListener;
use tokio::sync::Mutex;
use tower_http::services::{ServeDir, ServeFile};

use crate::error::not_found_handler;
use crate::model::HealthResponse;
use crate::error::ApiError;
use crate::security::{client_key, GuestSessions, JoinGate, JoinLimits, JoinVerdict, RateLimiter};
use crate::store::{Store, StoreError};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const MB: u64 = 1024 * 1024;

#[derive(Debug, Clone)]
pub struct Limits {
    pub max_selfie_bytes: u64,
    pub max_photo_bytes: u64,
    pub max_video_bytes: u64,
    pub max_items_per_member: u32,
    pub max_prompts_per_member: u32,
    pub max_members: u32,
    pub disk_quota_bytes: u64,
    pub max_chat_bytes: u64,
    /// Token bucket per invite for mutating submit requests.
    pub rate_capacity: f64,
    pub rate_refill_per_sec: f64,
    /// Brute-force limits for the room join code on the guest listener.
    pub join: JoinLimits,
    /// DER-84: the host phone's pairing code lifetime and attempt limits.
    pub host: host::HostLimits,
    /// DER-86: GM device pairing (same rules and defaults as the host phone).
    pub gm_device: host::HostLimits,
    /// DER-86: how long one GM device pairing lasts (12 hours, the cookie's
    /// lifetime); the server ends it then too.
    pub gm_device_session_ms: u64,
    /// How long the host phone's pairing lasts (12 hours, the `rr_host`
    /// cookie's lifetime); the server ends it then too, open sockets included.
    pub host_session_ms: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_selfie_bytes: 10 * MB,
            max_photo_bytes: 20 * MB,
            max_video_bytes: 100 * MB,
            max_items_per_member: 15,
            max_prompts_per_member: 40,
            max_members: 60,
            disk_quota_bytes: 2048 * MB,
            max_chat_bytes: 50 * MB,
            rate_capacity: 40.0,
            rate_refill_per_sec: 0.5,
            join: JoinLimits::default(),
            host: host::HostLimits::default(),
            gm_device: host::HostLimits::default(),
            gm_device_session_ms: gm_device::GM_DEVICE_COOKIE_MAX_AGE_SECS * 1000,
            host_session_ms: host::HOST_COOKIE_MAX_AGE_SECS * 1000,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Config {
    /// Private workspace (default `content/local`, env `RR_DATA_DIR`).
    pub data_dir: PathBuf,
    /// Fictional demo family (default `content/demo/family.json`, env `RR_DEMO_PATH`).
    pub demo_path: PathBuf,
    /// Built web app (`apps/web/dist`, env `RR_WEB_DIST`), served only if set.
    pub web_dist: Option<PathBuf>,
    /// Base URL players on the home network use for `/submit` links.
    pub lan_submit_base_url: String,
    /// Base URL of the GM listener as seen from phones on the home network
    /// (`RR_LAN_APP_BASE_URL`); the room's `joinUrl` is `<this>/play`.
    pub lan_app_base_url: String,
    /// Public origin of the GUEST listener (`RR_PUBLIC_BASE_URL`, e.g. a
    /// Cloudflare tunnel to :3002), validated by [`parse_public_base`]. When set,
    /// the room's `joinUrl` (the TV QR) is `<this>/play?room=<code>`.
    pub public_base_url: Option<String>,
    /// The supervised quick tunnel (`RR_QUICK_TUNNEL=1`, optional
    /// `RR_CLOUDFLARED_BIN`). Once self-probed, its URL overrides
    /// `public_base_url` for the TV QR; never for `/submit` invites.
    pub quick_tunnel: Option<tunnel::QuickTunnelConfig>,
    pub limits: Limits,
    /// D-24 round timer (env `RR_ROUND_TIMER_MS`, `RR_ALL_IN_DELAY_MS`) and the
    /// D-26 Act 4 auto-advance beat (`RR_COOP_ADVANCE_DELAY_MS`) and the D-29
    /// post-reveal auto-advance (`RR_REVEAL_ADVANCE_MS`, `0` disables).
    pub timers: show::TimerConfig,
}

impl Config {
    /// Sensible defaults for a data dir (used by tests and as the env baseline).
    pub fn new(data_dir: impl Into<PathBuf>) -> Self {
        Self {
            data_dir: data_dir.into(),
            demo_path: default_demo_path(),
            web_dist: None,
            lan_submit_base_url: "http://127.0.0.1:3002".into(),
            lan_app_base_url: "http://127.0.0.1:3001".into(),
            public_base_url: None,
            quick_tunnel: None,
            limits: Limits::default(),
            timers: show::TimerConfig::default(),
        }
    }

    pub fn from_env(gm_addr: SocketAddr, submit_addr: SocketAddr) -> Self {
        let mut c = Self::new(
            std::env::var_os("RR_DATA_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("content/local")),
        );
        if let Some(p) = std::env::var_os("RR_DEMO_PATH") {
            c.demo_path = PathBuf::from(p);
        }
        c.web_dist = std::env::var_os("RR_WEB_DIST").map(PathBuf::from);
        c.lan_app_base_url = std::env::var("RR_LAN_APP_BASE_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| default_lan_base(gm_addr))
            .trim_end_matches('/')
            .to_string();
        c.lan_submit_base_url = std::env::var("RR_LAN_SUBMIT_BASE_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| default_lan_submit_base(gm_addr, submit_addr, &c.lan_app_base_url))
            .trim_end_matches('/')
            .to_string();
        if let Ok(raw) = std::env::var("RR_PUBLIC_BASE_URL") {
            if !raw.trim().is_empty() {
                match parse_public_base(&raw) {
                    Ok(base) => c.public_base_url = Some(base),
                    Err(e) => tracing::warn!("RR_PUBLIC_BASE_URL ignored: {e}"),
                }
            }
        }
        c.quick_tunnel = tunnel::QuickTunnelConfig::from_env(&c.data_dir);
        if let Some(q) = env_u64("RR_DISK_QUOTA_MB") {
            c.limits.disk_quota_bytes = q * MB;
        }
        if let Some(n) = env_u64("RR_MAX_ITEMS_PER_MEMBER") {
            c.limits.max_items_per_member = n as u32;
        }
        c.timers = show::TimerConfig::with_overrides(env_u64("RR_ROUND_TIMER_MS"), env_u64("RR_ALL_IN_DELAY_MS"));
        if let Some(ms) = env_u64("RR_COOP_ADVANCE_DELAY_MS") {
            c.timers.coop_advance_ms = ms;
        }
        if let Some(ms) = env_u64("RR_REVEAL_ADVANCE_MS") {
            c.timers.auto_advance_ms = ms;
        }
        c
    }
}

/// Validates a public base URL for the guest listener (tightened in
/// #137 round 1): an `https://host[:port]` origin, parsed by the WHATWG URL
/// rules (so `127.000.000.001`, `0177.0.0.1` and `0x7f.1` all normalise to
/// `127.0.0.1`, and a port outside 1..=65535 fails), with no credentials,
/// path, query or fragment, and a host phones off the Wi-Fi can reach: not
/// loopback, unspecified, private (RFC 1918 / ULA), link-local, CGNAT,
/// multicast, documentation, `localhost` or a LAN-only name. Cleartext
/// `http://` is refused: the join code rides in the URL. Returns the origin.
pub fn parse_public_base(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let url = url::Url::parse(raw).map_err(|e| format!("not a URL ({e})"))?;
    if url.scheme() != "https" {
        return Err(format!("scheme {:?} is not https (the join code rides in the URL)", url.scheme()));
    }
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() || url.path() != "/" {
        return Err("must be just an origin (no credentials, path, query or fragment)".into());
    }
    if url.port() == Some(0) {
        return Err("port 0 is not a reachable port".into());
    }
    let reachable = match url.host() {
        Some(url::Host::Domain(d)) => {
            let d = d.trim_end_matches('.');
            !d.is_empty() && !security::is_local_host(d)
        }
        Some(url::Host::Ipv4(v4)) => public_ipv4(v4),
        Some(url::Host::Ipv6(v6)) => v6.to_ipv4_mapped().map_or_else(|| public_ipv6(v6), public_ipv4),
        None => false,
    };
    if !reachable {
        return Err(format!("{} is a loopback, LAN, private or single-label host; phones off the Wi-Fi cannot reach it", url.host_str().unwrap_or("")));
    }
    Ok(url.origin().ascii_serialization())
}

fn public_ipv4(v4: std::net::Ipv4Addr) -> bool {
    let [a, b, ..] = v4.octets();
    let cgnat = a == 100 && (64..128).contains(&b);
    !(v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified() || v4.is_broadcast() || v4.is_multicast() || v4.is_documentation() || cgnat || a == 0)
}

fn public_ipv6(v6: std::net::Ipv6Addr) -> bool {
    let seg0 = v6.segments()[0];
    let ula = (seg0 & 0xfe00) == 0xfc00;
    let link_local = (seg0 & 0xffc0) == 0xfe80;
    let documentation = seg0 == 0x2001 && v6.segments()[1] == 0x0db8;
    !(v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || ula || link_local || documentation)
}

fn env_u64(name: &str) -> Option<u64> {
    std::env::var(name).ok().and_then(|v| v.trim().parse().ok())
}

fn default_demo_path() -> PathBuf {
    let cwd = PathBuf::from("content/demo/family.json");
    if cwd.exists() {
        return cwd;
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json")
}

/// If a listener is on all IPv4 interfaces, advertise this machine's LAN IP;
/// otherwise advertise the bound address as-is. `[::]` counts as "otherwise":
/// an IPv6-only socket (the Windows default) doesn't answer on the IPv4 address.
pub fn default_lan_base(addr: SocketAddr) -> String {
    let port = addr.port();
    if addr.is_ipv4() && addr.ip().is_unspecified() {
        // Connecting a UDP socket sends no packets; it just picks the outbound interface.
        let lan_ip = std::net::UdpSocket::bind("0.0.0.0:0")
            .and_then(|s| s.connect("192.168.0.1:9").map(|_| s))
            .and_then(|s| s.local_addr())
            .map(|a| a.ip());
        if let Ok(ip) = lan_ip {
            if !ip.is_unspecified() {
                return format!("http://{ip}:{port}");
            }
        }
    }
    format!("http://{}", addr)
}

/// The base of the Wi-Fi `/submit` invite links when `RR_LAN_SUBMIT_BASE_URL`
/// is unset. With a loopback-only submit listener next to a LAN-wide GM
/// listener (`pnpm gameday -LanOnly`, the desktop app), phones can't open the
/// submit port, so links use the GM listener, which also serves `/submit` and
/// `/api/submit/*`. Otherwise they use the submit listener itself.
pub fn default_lan_submit_base(gm_addr: SocketAddr, submit_addr: SocketAddr, lan_app_base_url: &str) -> String {
    if submit_addr.ip().is_loopback() && gm_addr.is_ipv4() && gm_addr.ip().is_unspecified() {
        return lan_app_base_url.trim_end_matches('/').to_string();
    }
    default_lan_base(submit_addr)
}

pub struct Inner {
    pub photo_cache: Arc<files::DisplayPhotoCache>,
    pub config: Config,
    pub store: Mutex<Store>,
    pub limiter: RateLimiter,
    pub lobby: lobby::Lobby,
    /// The room join code and its brute-force gate.
    pub join: JoinGate,
    /// Signs the guest listener's asset session cookies.
    pub guest_sessions: GuestSessions,
    /// DER-84: the laptop-paired host phone (in memory: a restart unpairs it).
    pub host: host::HostPairing,
    /// DER-86: devices on the Wi-Fi paired for the GM pages (in memory: a restart unpairs them).
    pub gm_devices: gm_device::GmDevices,
    /// The quick tunnel's state; its URL is the live public base only
    /// while `public` (self-probed).
    pub tunnel: std::sync::RwLock<tunnel::TunnelStatus>,
    /// Random per boot, served in `/api/health`; the quick
    /// tunnel's self-probe only accepts this server's own value.
    pub instance: String,
}

#[derive(Clone)]
pub struct AppState(pub Arc<Inner>);

impl std::ops::Deref for AppState {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

impl AppState {
    pub fn new(config: Config) -> Result<Self, StoreError> {
        let store = Store::open(&config.data_dir)?;
        let limiter = RateLimiter::new(config.limits.rate_capacity, config.limits.rate_refill_per_sec);
        let join = JoinGate::new(config.limits.join.clone());
        let config_host_limits = config.limits.host.clone();
        let gm_device_limits = config.limits.gm_device.clone();
        let gm_device_session = std::time::Duration::from_millis(config.limits.gm_device_session_ms);
        let host_session = std::time::Duration::from_millis(config.limits.host_session_ms);
        Ok(Self(Arc::new(Inner {
            photo_cache: Arc::default(),
            config,
            store: Mutex::new(store),
            limiter,
            lobby: lobby::Lobby::new(),
            join,
            guest_sessions: GuestSessions::default(),
            host: host::HostPairing::new(config_host_limits, host_session),
            gm_devices: gm_device::GmDevices::new(gm_device_limits, gm_device_session),
            tunnel: std::sync::RwLock::new(tunnel::TunnelStatus::off()),
            instance: uuid::Uuid::new_v4().simple().to_string(),
        })))
    }

    /// The public link's current state, for GM Studio's pill. With no
    /// quick tunnel running or configured, a static `RR_PUBLIC_BASE_URL` is
    /// reported as `fixed` (the QR is public), not `off`.
    pub fn tunnel_status(&self) -> tunnel::TunnelStatus {
        let t = self.tunnel.read().unwrap_or_else(|p| p.into_inner()).clone();
        match (&t.state, &self.config.quick_tunnel, &self.config.public_base_url) {
            (tunnel::TunnelState::Off, None, Some(base)) => tunnel::TunnelStatus {
                state: tunnel::TunnelState::Fixed,
                public_url: Some(base.clone()),
                detail: None,
                launches: t.launches,
            },
            _ => t,
        }
    }

    /// The public base the TV QR uses right now: a self-probed quick tunnel;
    /// else, with no quick tunnel at all, `RR_PUBLIC_BASE_URL`; else none
    /// (LAN). While an enabled quick tunnel is down the QR is the Wi-Fi link,
    /// matching the `⚠️ reconnecting` pill, never a conflicting static base.
    pub fn live_public_base(&self) -> Option<String> {
        let t = self.tunnel_status();
        match t.state {
            tunnel::TunnelState::Public | tunnel::TunnelState::Fixed => t.public_url,
            tunnel::TunnelState::Connecting | tunnel::TunnelState::Off => None,
        }
    }
}

async fn health_gm(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        mode: "gm",
        version: VERSION,
        instance: state.instance.clone(),
    })
}

async fn health_submit(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        mode: "submit-only",
        version: VERSION,
        instance: state.instance.clone(),
    })
}

/// DER-86: why the GM listener must not bind `addr`, if it must not. Only a
/// loopback peer is the laptop (it pairs GM devices and needs no pairing
/// itself), so a bind to one LAN address (`192.168.x.y:3001`) would leave
/// nothing on loopback and lock everyone out of `/gm`. Loopback and wildcard
/// binds are fine (a wildcard bind also answers on `localhost`).
pub fn gm_bind_refusal(addr: SocketAddr) -> Option<String> {
    let ip = addr.ip();
    if ip.is_loopback() || ip.is_unspecified() {
        return None;
    }
    let port = addr.port();
    Some(format!(
        "RR_GM_BIND={addr} would lock the laptop out of /gm: only http://localhost:{port}/gm on this computer can pair GM devices, and a bind to one LAN address leaves nothing listening on localhost. Use RR_GM_BIND=0.0.0.0:{port} (Wi-Fi devices still reach http://<lan-ip>:{port}) or 127.0.0.1:{port}."
    ))
}

/// Router for the GM + local app listener (port 3001).
pub fn gm_app(state: AppState) -> Router {
    let limits = &state.config.limits;
    let gm_api = gm::router(limits)
        .merge(bingo::router(limits))
        // DER-84: pairing controls, also loopback-only (the laptop's own /gm).
        .merge(host::gm_router())
        // DER-86: GM device pairing admin, loopback-only like the above.
        .merge(gm_device::gm_router())
        // DER-86: other Wi-Fi devices need a GM device pairing (after gm_guard).
        .layer(middleware::from_fn_with_state(state.clone(), gm_device::require_gm_device))
        .layer(middleware::from_fn(security::gm_guard));
    let room = lobby::router()
        // DER-86: `/ws/gm` (only) needs a GM device pairing from other Wi-Fi devices.
        .route_layer(middleware::from_fn_with_state(state.clone(), gm_device::gm_socket_pairing))
        .layer(middleware::from_fn(security::gm_guard));
    // DER-84: the paired host phone (`/api/host/*`, `/ws/host`), Wi-Fi only.
    // Never mounted on the guest listener.
    let host_phone = host::phone_router().layer(middleware::from_fn(security::gm_guard));
    let mut app = Router::new()
        .route("/api/health", get(health_gm))
        .nest("/api/gm", gm_api)
        .nest("/api/submit", submit::router(limits))
        .merge(host_phone)
        .merge(gm_device::device_router().layer(middleware::from_fn(security::gm_guard)))
        .route("/api", axum::routing::any(not_found_handler))
        .route("/api/{*rest}", axum::routing::any(not_found_handler))
        .merge(room);
    if let Some(dist) = &state.config.web_dist {
        // GM Studio, /tv, /gm and the rest of the SPA: refused to tunnel and
        // proxy traffic like the API they drive, not just left to fail
        // on their first API call.
        let spa = ServeDir::new(dist).fallback(ServeFile::new(dist.join("index.html")));
        // DER-86: an unpaired Wi-Fi device asking for a GM page gets the pairing page.
        let spa = Router::new().fallback_service(spa).layer(middleware::from_fn_with_state(state.clone(), gm_device::gm_page_gate));
        app = app.fallback_service(spa.layer(middleware::from_fn(security::gm_guard)));
    } else {
        app = app.fallback(not_found_handler);
    }
    app.with_state(state)
}

/// Icon files `index.html` links, served at exact paths on the submit listener.
pub const SUBMIT_ICON_FILES: [&str; 5] = [
    "favicon.ico",
    "favicon-16.png",
    "favicon-32.png",
    "apple-touch-icon.png",
    "icon-512.png",
];

/// What [`guest_code_guard`] admitted a request with: the join code
/// generation it matched. A socket admitted under an older generation is
/// refused at connect (the GM rotated the code in between).
#[derive(Debug, Clone, Copy)]
pub struct GuestAdmission {
    pub epoch: u64,
}

/// Why a guest request was refused (the page and the machine-readable code).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GuestRefusal {
    /// No room code, or a wrong one.
    BadCode,
    /// A code the GM rotated away (not counted as a guess).
    Rotated,
    /// Too many wrong codes.
    Limited(std::time::Duration),
    /// `/submit` without an invite token.
    NoInvite,
    /// `/submit` with an unknown or revoked invite token.
    BadInvite,
    /// `/assets/*` without a room or invite session.
    NoSession,
}

/// A short page a phone can read when its link is wrong, stale or
/// rate-limited (or the JSON error for the APIs).
fn guest_refusal(why: GuestRefusal, html: bool) -> Response {
    let (status, code, title, text) = match why {
        GuestRefusal::BadCode => (StatusCode::FORBIDDEN, "bad_room_code", "Join link out of date", "This join link is missing its room code or is out of date. Scan the QR on the TV again."),
        GuestRefusal::Rotated => (StatusCode::FORBIDDEN, "code_rotated", "Join link out of date", "The Game Master made a new join code. Scan the QR on the TV again."),
        GuestRefusal::Limited(_) => (StatusCode::TOO_MANY_REQUESTS, "rate_limited", "Too many tries", "Too many wrong join codes. Wait a minute, then scan the QR on the TV again."),
        // The /submit pages keep the portal's own friendly words.
        GuestRefusal::NoInvite => (StatusCode::BAD_REQUEST, "missing_invite", "Oops — this link is missing a piece", "Please open the exact link that was texted to you. If you copied it, make sure the whole thing came along."),
        GuestRefusal::BadInvite => (StatusCode::FORBIDDEN, "invalid_invite", "This link doesn't open anymore", "It may have been replaced with a newer one. Ask the person running the game to send you a fresh link."),
        GuestRefusal::NoSession => (StatusCode::FORBIDDEN, "no_guest_session", "Link needed", "Open your join or invite link again."),
    };
    let mut res = if html {
        let page = format!(
            "<!doctype html><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\"><title>{title}</title><body style=\"font:20px system-ui;padding:24px;background:#FFF8EE;color:#1F1D36\"><h1>{title}</h1><p>{text}</p>"
        );
        (status, [(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"))], page).into_response()
    } else {
        ApiError::new(status, code, text).into_response()
    };
    let h = res.headers_mut();
    guest_private(h);
    if let GuestRefusal::Limited(wait) = why {
        let secs = wait.as_secs() + u64::from(wait.subsec_nanos() > 0);
        h.insert(header::RETRY_AFTER, HeaderValue::from(secs.max(1)));
    }
    res
}

/// Every gated guest-listener answer (pages, assets, room API, refusals):
/// the code or invite rides in the URL and the session in a cookie, so no
/// shared cache (a CDN in front of the tunnel) may store it or replay it to
/// a request without that cookie, and no referrer carries the URL away.
fn guest_private(h: &mut axum::http::HeaderMap) {
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    let varies = h.get_all(header::VARY).iter().any(|v| v.to_str().is_ok_and(|v| v.split(',').any(|p| p.trim().eq_ignore_ascii_case("cookie"))));
    if !varies {
        h.append(header::VARY, HeaderValue::from_static("Cookie"));
    }
}

/// [`guest_private`] for a whole route, including axum's own `405` for a
/// wrong method (parity with every other guest answer).
async fn guest_private_response(mut res: Response) -> Response {
    guest_private(res.headers_mut());
    res
}

fn peer_ip(req: &Request) -> Option<std::net::IpAddr> {
    req.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip())
}

/// A query parameter, form-decoded like axum's `Query` (so a percent-encoded
/// invite matches what the portal API sees).
fn query_param(query: Option<&str>, name: &str) -> Option<String> {
    url::form_urlencoded::parse(query?.as_bytes()).find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
}

/// `Set-Cookie` for a guest asset session: HttpOnly, SameSite=Lax, Path=/,
/// and Secure when the phone reached us over the https tunnel.
fn guest_cookie(name: &str, value: &str, secure: bool) -> HeaderValue {
    let secure = if secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!("{name}={value}; Max-Age={}; Path=/; HttpOnly; SameSite=Lax{secure}", security::GUEST_COOKIE_MAX_AGE_SECS))
        .expect("cookie values are base64url and digits")
}

/// Every guest-listener room route (`/play`, `/api/room/info`,
/// `/ws/room`) needs the room join code in `?room=`. Wrong or missing codes
/// count toward the per-client and global limits ([`JoinGate`]); a code the GM
/// rotated away is refused as `code_rotated` without counting; a locked-out
/// client gets 429 before its code is even compared. The code is never logged.
/// An admitted `/play` also gets the `rr_play` asset session cookie.
async fn guest_code_guard(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let peer = peer_ip(&req);
    let client = client_key(peer, req.headers());
    let html = req.uri().path() == "/play";
    let secure = security::via_https_tunnel(peer, req.headers());
    let mut res = match state.join.check(&client, query_param(req.uri().query(), "room").as_deref(), std::time::Instant::now()) {
        JoinVerdict::Admit { epoch } => {
            req.extensions_mut().insert(GuestAdmission { epoch });
            let mut res = next.run(req).await;
            if html && res.status().is_success() {
                let cookie = guest_cookie(security::PLAY_COOKIE, &state.guest_sessions.room_cookie(epoch), secure);
                res.headers_mut().append(header::SET_COOKIE, cookie);
            }
            res
        }
        JoinVerdict::Refuse => guest_refusal(GuestRefusal::BadCode, html),
        JoinVerdict::Stale => guest_refusal(GuestRefusal::Rotated, html),
        JoinVerdict::Limited(wait) => guest_refusal(GuestRefusal::Limited(wait), html),
    };
    guest_private(res.headers_mut());
    res
}

/// `/submit` on the guest listener serves the portal only for
/// an active invite token (and sets the `rr_submit` asset session cookie);
/// a missing or dead token gets the portal's own friendly words as a small
/// page, so the guest listener's assets never load without a credential.
async fn guest_submit_page(State(state): State<AppState>, req: Request) -> Response {
    let peer = peer_ip(&req);
    let secure = security::via_https_tunnel(peer, req.headers());
    let token = query_param(req.uri().query(), "invite").unwrap_or_default().trim().to_string();
    if token.is_empty() {
        return guest_refusal(GuestRefusal::NoInvite, true);
    }
    let member_id = {
        let store = state.store.lock().await;
        security::find_invite(&store.invites, &token).map(|i| i.member_id.clone())
    };
    let Some(member_id) = member_id else {
        return guest_refusal(GuestRefusal::BadInvite, true);
    };
    let Some(dist) = state.config.web_dist.clone() else {
        return not_found_handler().await.into_response();
    };
    let mut res = match tower::ServiceExt::oneshot(ServeFile::new(dist.join("index.html")), req).await {
        Ok(res) => res.map(axum::body::Body::new),
        Err(never) => match never {},
    };
    if res.status().is_success() {
        let cookie = guest_cookie(security::SUBMIT_COOKIE, &state.guest_sessions.invite_cookie(&member_id, &token), secure);
        res.headers_mut().append(header::SET_COOKIE, cookie);
    }
    guest_private(res.headers_mut());
    res
}

/// `/assets/*` on the guest listener needs a session: the
/// `rr_play` cookie of the CURRENT join code generation, the `rr_submit`
/// cookie of an active invite, or the code / invite token itself in the
/// query (a code here counts toward the brute-force limits like anywhere).
async fn guest_asset_guard(state: State<AppState>, req: Request, next: Next) -> Response {
    let mut res = guest_asset_session(state, req, next).await;
    guest_private(res.headers_mut());
    res
}

async fn guest_asset_session(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let headers = req.headers();
    if security::cookie_value(headers, security::PLAY_COOKIE).is_some_and(|v| state.guest_sessions.room_cookie_valid(v, state.join.epoch())) {
        return next.run(req).await;
    }
    if let Some(v) = security::cookie_value(headers, security::SUBMIT_COOKIE) {
        let ok = state.guest_sessions.invite_cookie_valid(v, &state.store.lock().await.invites);
        if ok {
            return next.run(req).await;
        }
    }
    let query = req.uri().query();
    if let Some(token) = query_param(query, "invite") {
        let ok = security::find_invite(&state.store.lock().await.invites, &token).is_some();
        if ok {
            return next.run(req).await;
        }
    }
    if let Some(code) = query_param(query, "room") {
        let client = client_key(peer_ip(&req), req.headers());
        return match state.join.check(&client, Some(&code), std::time::Instant::now()) {
            JoinVerdict::Admit { .. } => next.run(req).await,
            JoinVerdict::Refuse => guest_refusal(GuestRefusal::BadCode, false),
            JoinVerdict::Stale => guest_refusal(GuestRefusal::Rotated, false),
            JoinVerdict::Limited(wait) => guest_refusal(GuestRefusal::Limited(wait), false),
        };
    }
    guest_refusal(GuestRefusal::NoSession, false)
}

/// Router for the guest listener (port 3002): the submit portal (invite
/// token) and, behind the room join code, `/play` + the live room for phones.
/// `/api/gm/*`, `/ws/gm` and every other page are intentionally absent (404).
pub fn submit_app(state: AppState) -> Router {
    let room = lobby::guest_router().route_layer(middleware::from_fn_with_state(state.clone(), guest_code_guard));
    let mut app = Router::new()
        .route("/api/health", get(health_submit))
        .nest("/api/submit", submit::router(&state.config.limits))
        .merge(room);
    if let Some(dist) = &state.config.web_dist {
        let index = ServeFile::new(dist.join("index.html"));
        let play = Router::new()
            .route_service("/play", index.clone())
            .route_layer(middleware::from_fn_with_state(state.clone(), guest_code_guard));
        let assets = Router::new()
            .nest_service("/assets", ServeDir::new(dist.join("assets")))
            .layer(middleware::from_fn_with_state(state.clone(), guest_asset_guard));
        app = app
            .merge(play)
            .route("/submit", get(guest_submit_page).layer(middleware::map_response(guest_private_response)))
            .route("/submit/{*rest}", get(guest_submit_page).layer(middleware::map_response(guest_private_response)))
            // The catch-all never matches an empty tail: without this, `/submit/`
            // fell through to a public 404 for every method.
            .route("/submit/", get(guest_submit_page).layer(middleware::map_response(guest_private_response)))
            .merge(assets);
        // The /submit page links these icons. Exact-path, read-only routes:
        // nothing else under the dist root is exposed on this listener.
        for name in SUBMIT_ICON_FILES {
            app = app.route_service(&format!("/{name}"), ServeFile::new(dist.join(name)));
        }
    }
    app.fallback(not_found_handler).with_state(state)
}

/// Starts the supervised quick tunnel when `RR_QUICK_TUNNEL` is on
/// (`state.config.quick_tunnel`), aimed at the bound guest listener. Shared
/// by the CLI server ([`run`]) and the desktop app. Needs a Tokio runtime;
/// keep the supervisor alive for as long as the listeners serve, then
/// `shutdown().await` it (dropping it also kills cloudflared).
pub fn start_quick_tunnel(state: &AppState, gm: SocketAddr, guest: SocketAddr) -> std::io::Result<Option<tunnel::TunnelSupervisor>> {
    start_quick_tunnel_with(state, gm, guest, tunnel::Prober::https())
}

/// [`start_quick_tunnel`] with the self-probe's HTTP client injected (tests
/// route the fake `trycloudflare.com` host to a local fake edge).
///
/// A guest listener bound to one LAN address only (`RR_SUBMIT_BIND=192.168.x.y`,
/// the #135 Wi-Fi fallback) can't be reached through loopback, so it gets a
/// companion: a second listener on `127.0.0.1:<ephemeral>` serving the SAME
/// guest router ([`submit_app`], never the GM one), and cloudflared targets
/// that. The Wi-Fi link and the quick tunnel then work side by side; the
/// companion closes with the tunnel.
pub fn start_quick_tunnel_with(state: &AppState, gm: SocketAddr, guest: SocketAddr, prober: tunnel::Prober) -> std::io::Result<Option<tunnel::TunnelSupervisor>> {
    let Some(cfg) = state.config.quick_tunnel.clone() else {
        return Ok(None);
    };
    let (target, companion) = match tunnel::loopback_target(guest) {
        Ok(_) => (guest, None),
        Err(_) => {
            let lo = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
            lo.set_nonblocking(true)?;
            let lo = TcpListener::from_std(lo)?;
            let addr = lo.local_addr()?;
            let app = submit_app(state.clone()).into_make_service_with_connect_info::<SocketAddr>();
            let serve = tokio::spawn(async move {
                if let Err(e) = axum::serve(lo, app).await {
                    tracing::warn!("quick tunnel loopback guest listener stopped: {e}");
                }
            });
            (addr, Some(serve.abort_handle()))
        }
    };
    let sup = match tunnel::TunnelSupervisor::start(state.clone(), cfg, target, gm.port(), prober) {
        Ok(sup) => sup,
        Err(e) => {
            if let Some(serve) = companion {
                serve.abort();
            }
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, e.to_string()));
        }
    };
    match companion {
        Some(serve) => {
            tracing::info!("Quick tunnel           → starting via loopback guest listener {target} (the guest listener {guest} is LAN-only; GM port {} is never tunneled)", gm.port());
            Ok(Some(sup.with_companion(serve)))
        }
        None => {
            tracing::info!("Quick tunnel           → starting (guest port {} only; GM port {} is never tunneled)", guest.port(), gm.port());
            Ok(Some(sup))
        }
    }
}

/// How long a signalled shutdown waits for in-flight requests and open
/// sockets (the TV and phones hold websockets) before it stops anyway.
pub const SHUTDOWN_GRACE: std::time::Duration = std::time::Duration::from_secs(5);

/// Serves both apps until one listener fails. With `quick_tunnel` set, the
/// supervised quick tunnel targets the bound guest listener and is
/// killed when this returns (or the future is dropped).
pub async fn run(state: AppState, gm: TcpListener, submit: TcpListener) -> std::io::Result<()> {
    run_until(state, gm, submit, tunnel::Prober::https(), std::future::pending()).await
}

/// [`run`] until `shutdown` resolves (the CLI: Ctrl+C or `SIGTERM`), then
/// stops the quick tunnel first (cloudflared killed, its run directory
/// removed, the QR back on the Wi-Fi link) and drains both listeners for at
/// most [`SHUTDOWN_GRACE`].
pub async fn run_until(
    state: AppState,
    gm: TcpListener,
    submit: TcpListener,
    prober: tunnel::Prober,
    shutdown: impl std::future::Future<Output = ()>,
) -> std::io::Result<()> {
    let mut tunnel = start_quick_tunnel_with(&state, gm.local_addr()?, submit.local_addr()?, prober)?;
    let (drain_tx, drain_rx) = tokio::sync::watch::channel(false);
    let drain = |mut rx: tokio::sync::watch::Receiver<bool>| async move {
        let _ = rx.wait_for(|go| *go).await;
    };
    let gm_srv = axum::serve(
        gm,
        gm_app(state.clone()).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(drain(drain_rx.clone()));
    let submit_srv = axum::serve(
        submit,
        submit_app(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(drain(drain_rx));
    let serve = async { tokio::try_join!(async { gm_srv.await }, async { submit_srv.await }).map(|_| ()) };
    tokio::pin!(serve, shutdown);
    let result = tokio::select! {
        r = &mut serve => r,
        () = &mut shutdown => {
            // The public link goes first, then the listeners drain.
            if let Some(t) = tunnel.take() {
                t.shutdown().await;
            }
            let _ = drain_tx.send(true);
            tokio::time::timeout(SHUTDOWN_GRACE, &mut serve).await.unwrap_or(Ok(()))
        }
    };
    if let Some(t) = tunnel {
        t.shutdown().await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(s: &str) -> SocketAddr {
        s.parse().unwrap()
    }

    #[test]
    fn lan_submit_base_uses_the_gm_listener_when_only_it_is_on_the_wifi() {
        let (gm, submit) = (addr("0.0.0.0:3001"), addr("127.0.0.1:3002"));
        for app in ["http://10.11.12.9:3001", "http://10.11.12.9:3001/"] {
            assert_eq!(default_lan_submit_base(gm, submit, app), "http://10.11.12.9:3001", "{app}");
        }
    }

    #[test]
    fn lan_submit_base_keeps_the_submit_listener_otherwise() {
        let submit = addr("127.0.0.1:3002");
        assert_eq!(default_lan_submit_base(addr("127.0.0.1:3001"), submit, "http://127.0.0.1:3001"), "http://127.0.0.1:3002");
        let open = addr("0.0.0.0:3002");
        let base = default_lan_submit_base(addr("0.0.0.0:3001"), open, "http://10.11.12.9:3001");
        assert_eq!(base, default_lan_base(open));
        assert!(base.ends_with(":3002"), "{base}");
    }

    #[test]
    fn an_ipv6_wildcard_bind_never_advertises_an_ipv4_address() {
        let gm = addr("[::]:3001");
        assert_eq!(default_lan_base(gm), "http://[::]:3001");
        assert_eq!(default_lan_submit_base(gm, addr("[::1]:3002"), "http://10.11.12.9:3001"), "http://[::1]:3002");
    }

    /// Puts the two variables back when the test ends, pass or fail.
    struct RestoreEnv(Vec<(&'static str, Option<std::ffi::OsString>)>);
    impl Drop for RestoreEnv {
        fn drop(&mut self) {
            for (k, v) in &self.0 {
                match v {
                    Some(v) => std::env::set_var(k, v),
                    None => std::env::remove_var(k),
                }
            }
        }
    }

    /// The only test that sets these variables or calls `from_env`, so it can't
    /// race another one: keep every env case in here.
    #[test]
    fn from_env_prefers_the_explicit_submit_base_then_the_app_base() {
        const SUBMIT: &str = "RR_LAN_SUBMIT_BASE_URL";
        const APP: &str = "RR_LAN_APP_BASE_URL";
        let _restore = RestoreEnv([SUBMIT, APP].map(|k| (k, std::env::var_os(k))).to_vec());
        let lan_only = || Config::from_env(addr("0.0.0.0:3001"), addr("127.0.0.1:3002"));

        std::env::set_var(APP, "http://10.11.12.9:3001/");
        std::env::set_var(SUBMIT, "http://10.11.12.9:4002/");
        let c = lan_only();
        assert_eq!((c.lan_app_base_url.as_str(), c.lan_submit_base_url.as_str()), ("http://10.11.12.9:3001", "http://10.11.12.9:4002"));

        std::env::remove_var(SUBMIT);
        assert_eq!(lan_only().lan_submit_base_url, "http://10.11.12.9:3001", "falls back to the configured app base");
        std::env::set_var(SUBMIT, "  ");
        assert_eq!(lan_only().lan_submit_base_url, "http://10.11.12.9:3001", "blank counts as unset");

        std::env::remove_var(SUBMIT);
        std::env::remove_var(APP);
        let c = lan_only();
        assert_eq!(c.lan_submit_base_url, c.lan_app_base_url);
        let c = Config::from_env(addr("127.0.0.1:3001"), addr("127.0.0.1:3002"));
        assert_eq!(c.lan_submit_base_url, "http://127.0.0.1:3002");
    }
}
