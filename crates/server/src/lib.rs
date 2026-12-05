//! Rewind Rumble local server.
//!
//! Two physically separate listeners share one [`AppState`]:
//! * **GM + local app** (`RR_GM_BIND`, default `127.0.0.1:3001`): `/api/health`,
//!   `/api/gm/*` (guarded against tunnel/proxy traffic) and `/api/submit/*`.
//! * **Write-only submissions** (`RR_SUBMIT_BIND`, default `127.0.0.1:3002`):
//!   `/api/health`, `/api/submit/*` and (optionally) the `/submit` page. This is
//!   the only port that may ever be exposed through an HTTPS tunnel; `/api/gm/*`
//!   is simply not mounted here.
//!
//! The Phase 2 live room (`/api/room/info`, `/ws/room`, `/ws/gm`) is mounted
//! only on the GM listener, behind the same guard as `/api/gm/*`.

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

use axum::routing::get;
use axum::{middleware, Json, Router};
use tokio::net::TcpListener;
use tokio::sync::Mutex;
use tower_http::services::{ServeDir, ServeFile};

use crate::error::not_found_handler;
use crate::model::HealthResponse;
use crate::security::RateLimiter;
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
        (c.lan_app_base_url, c.lan_submit_base_url) = lan_base_urls(
            gm_addr,
            submit_addr,
            std::env::var("RR_LAN_APP_BASE_URL").ok().as_deref(),
            std::env::var("RR_LAN_SUBMIT_BASE_URL").ok().as_deref(),
        );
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

/// `(lan_app_base_url, lan_submit_base_url)`: the base URLs phones on the home
/// network use for `/play` and for `/submit?invite=` links. A non-blank env
/// override wins; otherwise each is derived from its listener's bound address.
///
/// A loopback-only submit listener (the default, kept that way so only a
/// tunnel exposes it) is unreachable from any phone, so when the GM listener is
/// on the LAN the Wi-Fi invite links use the GM listener instead: it serves
/// `/submit` and `/api/submit/*` too (#119; the desktop app does the same).
pub fn lan_base_urls(gm_addr: SocketAddr, submit_addr: SocketAddr, app_env: Option<&str>, submit_env: Option<&str>) -> (String, String) {
    let set = |v: Option<&str>| v.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let app = set(app_env).unwrap_or_else(|| default_lan_base(gm_addr));
    let submit = set(submit_env).unwrap_or_else(|| {
        if submit_addr.ip().is_loopback() && !gm_addr.ip().is_loopback() {
            app.clone()
        } else {
            default_lan_base(submit_addr)
        }
    });
    (app.trim_end_matches('/').to_string(), submit.trim_end_matches('/').to_string())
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
        Ok(Self(Arc::new(Inner {
            config,
            store: Mutex::new(store),
            limiter,
            lobby: lobby::Lobby::new(),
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
        let spa = ServeDir::new(dist).fallback(ServeFile::new(dist.join("index.html")));
        app = app.fallback_service(spa);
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

/// Router for the write-only submission listener (port 3002). `/api/gm/*`,
/// `/api/room/*`, `/ws/room` and `/ws/gm` are intentionally absent.
pub fn submit_app(state: AppState) -> Router {
    let mut app = Router::new()
        .route("/api/health", get(health_submit))
        .nest("/api/submit", submit::router(&state.config.limits));
    if let Some(dist) = &state.config.web_dist {
        let index = ServeFile::new(dist.join("index.html"));
        app = app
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

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(s: &str) -> SocketAddr {
        s.parse().unwrap()
    }

    /// #119: the documented setup (GM on the LAN, submit port loopback-only for
    /// the tunnel) must not hand phones a `127.0.0.1` invite link. The GM
    /// listener serves `/submit` and `/api/submit/*`, so Wi-Fi links use it.
    #[test]
    fn wifi_invite_links_never_point_at_a_loopback_only_submit_port() {
        let (app, submit) = lan_base_urls(addr("192.168.1.20:3001"), addr("127.0.0.1:3002"), None, None);
        assert_eq!(app, "http://192.168.1.20:3001");
        assert_eq!(submit, "http://192.168.1.20:3001");

        let (app, submit) = lan_base_urls(addr("0.0.0.0:3001"), addr("127.0.0.1:3002"), None, None);
        assert_eq!(submit, app, "a LAN-wide GM listener carries the Wi-Fi invite links");
        assert!(!submit.contains("127.0.0.1"), "{submit}");
    }

    #[test]
    fn lan_bases_keep_reachable_listeners_and_overrides() {
        // Single-machine setup: everything is loopback, so loopback links are right.
        assert_eq!(
            lan_base_urls(addr("127.0.0.1:3001"), addr("127.0.0.1:3002"), None, None),
            ("http://127.0.0.1:3001".into(), "http://127.0.0.1:3002".into())
        );
        // A submit listener that is itself on the LAN keeps its own port.
        let (_, submit) = lan_base_urls(addr("192.168.1.20:3001"), addr("192.168.1.20:3002"), None, None);
        assert_eq!(submit, "http://192.168.1.20:3002");
        // Explicit overrides win (trailing slash trimmed); blank ones are ignored.
        let (app, submit) = lan_base_urls(
            addr("192.168.1.20:3001"),
            addr("127.0.0.1:3002"),
            Some("http://derek-pc:3001/"),
            Some(" http://derek-pc:3002/ "),
        );
        assert_eq!((app.as_str(), submit.as_str()), ("http://derek-pc:3001", "http://derek-pc:3002"));
        let (_, submit) = lan_base_urls(addr("192.168.1.20:3001"), addr("127.0.0.1:3002"), None, Some("  "));
        assert_eq!(submit, "http://192.168.1.20:3001");
    }
}
