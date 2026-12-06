//! Rewind Rumble local server.
//!
//! Two physically separate listeners share one [`AppState`]:
//! * **GM + local app** (`RR_GM_BIND`, default `127.0.0.1:3001`): `/api/health`,
//!   `/api/gm/*`, the live room (`/api/room/info`, `/ws/room`, `/ws/gm`) and the
//!   SPA pages, all guarded against tunnel/proxy traffic, plus `/api/submit/*`.
//!   Never tunnel this port.
//! * **Guest** (`RR_SUBMIT_BIND`, default `127.0.0.1:3002`; health still says
//!   `submit-only`): `/api/health`, `/api/submit/*` and the `/submit` page (invite
//!   token), and, since #131, `/play`, `/api/room/info` and `/ws/room` behind the
//!   room join code (`?room=`, [`security::JoinGate`]). This is the only port
//!   that may ever be exposed through an HTTPS tunnel; `/api/gm/*`, `/ws/gm` and
//!   every other GM page are simply not mounted here.

pub mod bingo;
pub mod error;
pub mod feud;
mod files;
pub mod forms_csv;
mod gm;
pub mod lobby;
pub mod model;
pub mod security;
pub mod show;
pub mod store;
pub mod strip;
mod submit;
pub mod survey;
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
use crate::security::{client_key, JoinGate, JoinLimits, JoinVerdict, RateLimiter};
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
    /// #131: brute-force limits for the room join code on the guest listener.
    pub join: JoinLimits,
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
    /// #131: public origin of the GUEST listener (`RR_PUBLIC_BASE_URL`, e.g. a
    /// Cloudflare tunnel to :3002), validated by [`parse_public_base`]. When set,
    /// the room's `joinUrl` (the TV QR) is `<this>/play?room=<code>`.
    pub public_base_url: Option<String>,
    pub limits: Limits,
    /// D-24 round timer (env `RR_ROUND_TIMER_MS`, `RR_ALL_IN_DELAY_MS`) and the
    /// D-26 Act 4 auto-advance beat (`RR_COOP_ADVANCE_DELAY_MS`), the D-30 order
    /// length (`RR_COOP_ORDER_MS`) and the D-29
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
        c.lan_submit_base_url = std::env::var("RR_LAN_SUBMIT_BASE_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| default_lan_base(submit_addr))
            .trim_end_matches('/')
            .to_string();
        c.lan_app_base_url = std::env::var("RR_LAN_APP_BASE_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| default_lan_base(gm_addr))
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
        // D-30: Act 4 shouted-order length (tests shorten it).
        if let Some(ms) = env_u64("RR_COOP_ORDER_MS").filter(|ms| *ms > 0) {
            c.timers.coop_order_ms = ms;
        }
        if let Some(ms) = env_u64("RR_REVEAL_ADVANCE_MS") {
            c.timers.auto_advance_ms = ms;
        }
        c
    }
}

/// Validates a public base URL for the guest listener: `http(s)://host[:port]`
/// with no path, query, fragment or credentials, and a host that is not
/// loopback, `localhost`, a private/link-local IP or a LAN-only name. Returns
/// the canonical form (lower-case, no trailing slash).
pub fn parse_public_base(raw: &str) -> Result<String, String> {
    let raw = raw.trim().trim_end_matches('/');
    let (scheme, rest) = raw.split_once("://").ok_or_else(|| "must start with https:// or http://".to_string())?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "https" && scheme != "http" {
        return Err(format!("scheme {scheme:?} is not http or https"));
    }
    if rest.is_empty() || rest.contains(['/', '?', '#', '@', '\\']) || rest.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("must be just an origin (no path, query, fragment or credentials)".into());
    }
    let host = rest.to_ascii_lowercase();
    if security::is_local_host(&host) {
        return Err(format!("{host} is a loopback, LAN or single-label host; phones off the Wi-Fi cannot reach it"));
    }
    Ok(format!("{scheme}://{host}"))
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

/// If a listener is on all interfaces, advertise this machine's LAN IP;
/// otherwise advertise the bound address as-is.
pub fn default_lan_base(addr: SocketAddr) -> String {
    let port = addr.port();
    if addr.ip().is_unspecified() {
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

pub struct Inner {
    pub config: Config,
    pub store: Mutex<Store>,
    pub limiter: RateLimiter,
    pub lobby: lobby::Lobby,
    /// #131: the room join code and its brute-force gate.
    pub join: JoinGate,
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
        Ok(Self(Arc::new(Inner {
            config,
            store: Mutex::new(store),
            limiter,
            lobby: lobby::Lobby::new(),
            join,
        })))
    }
}

async fn health_gm() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        mode: "gm",
        version: VERSION,
    })
}

async fn health_submit() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        mode: "submit-only",
        version: VERSION,
    })
}

/// Router for the GM + local app listener (port 3001).
pub fn gm_app(state: AppState) -> Router {
    let limits = &state.config.limits;
    let gm_api = gm::router(limits)
        .merge(bingo::router(limits))
        .layer(middleware::from_fn(security::gm_guard));
    let room = lobby::router().layer(middleware::from_fn(security::gm_guard));
    let mut app = Router::new()
        .route("/api/health", get(health_gm))
        .nest("/api/gm", gm_api)
        .nest("/api/submit", submit::router(limits))
        .route("/api", axum::routing::any(not_found_handler))
        .route("/api/{*rest}", axum::routing::any(not_found_handler))
        .merge(room);
    if let Some(dist) = &state.config.web_dist {
        // GM Studio, /tv, /gm and the rest of the SPA: refused to tunnel and
        // proxy traffic like the API they drive (#131), not just left to fail
        // on their first API call.
        let spa = ServeDir::new(dist).fallback(ServeFile::new(dist.join("index.html")));
        app = app.fallback_service(Router::new().fallback_service(spa).layer(middleware::from_fn(security::gm_guard)));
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

/// The `room` query parameter, if any (the code alphabet needs no decoding).
fn room_param(query: Option<&str>) -> Option<&str> {
    query?.split('&').find_map(|kv| kv.split_once('=').filter(|(k, _)| *k == "room").map(|(_, v)| v))
}

/// A short page a phone can read when its join link is wrong or rate-limited.
fn guest_refusal(status: StatusCode, html: bool, retry: Option<std::time::Duration>) -> Response {
    let (title, text) = if status == StatusCode::TOO_MANY_REQUESTS {
        ("Too many tries", "Too many wrong join codes. Wait a minute, then scan the QR on the TV again.")
    } else {
        ("Join link out of date", "This join link is missing its room code or is out of date. Scan the QR on the TV again.")
    };
    let mut res = if html {
        let page = format!(
            "<!doctype html><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\"><title>{title}</title><body style=\"font:20px system-ui;padding:24px;background:#FFF8EE;color:#1F1D36\"><h1>{title}</h1><p>{text}</p>"
        );
        (status, [(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"))], page).into_response()
    } else {
        let code = if status == StatusCode::TOO_MANY_REQUESTS { "rate_limited" } else { "bad_room_code" };
        ApiError::new(status, code, text).into_response()
    };
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    if let Some(wait) = retry {
        let secs = wait.as_secs() + u64::from(wait.subsec_nanos() > 0);
        h.insert(header::RETRY_AFTER, HeaderValue::from(secs.max(1)));
    }
    res
}

/// #131: every guest-listener room route (`/play`, `/api/room/info`,
/// `/ws/room`) needs the room join code in `?room=`. Wrong or missing codes
/// count toward the per-client and global limits ([`JoinGate`]); a locked-out
/// client gets 429 before its code is even compared. The code is never logged.
async fn guest_code_guard(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let peer = req.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip());
    let client = client_key(peer, req.headers());
    let html = req.uri().path() == "/play";
    let mut res = match state.join.check(&client, room_param(req.uri().query()), std::time::Instant::now()) {
        JoinVerdict::Admit { epoch } => {
            req.extensions_mut().insert(GuestAdmission { epoch });
            next.run(req).await
        }
        JoinVerdict::Refuse => guest_refusal(StatusCode::FORBIDDEN, html, None),
        JoinVerdict::Limited(wait) => guest_refusal(StatusCode::TOO_MANY_REQUESTS, html, Some(wait)),
    };
    // The code rides in the URL: keep it out of caches and referrers.
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    res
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
        app = app
            .merge(play)
            .route_service("/submit", index.clone())
            .route_service("/submit/{*rest}", index)
            .nest_service("/assets", ServeDir::new(dist.join("assets")));
        // The /submit page links these icons. Exact-path, read-only routes:
        // nothing else under the dist root is exposed on this listener.
        for name in SUBMIT_ICON_FILES {
            app = app.route_service(&format!("/{name}"), ServeFile::new(dist.join(name)));
        }
    }
    app.fallback(not_found_handler).with_state(state)
}

/// Serves both apps until one listener fails.
pub async fn run(state: AppState, gm: TcpListener, submit: TcpListener) -> std::io::Result<()> {
    let gm_srv = axum::serve(
        gm,
        gm_app(state.clone()).into_make_service_with_connect_info::<SocketAddr>(),
    );
    let submit_srv = axum::serve(
        submit,
        submit_app(state).into_make_service_with_connect_info::<SocketAddr>(),
    );
    tokio::try_join!(
        async { gm_srv.await },
        async { submit_srv.await }
    )?;
    Ok(())
}
