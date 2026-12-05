//! Rewind Rumble local server.
//!
//! Two physically separate listeners share one [`AppState`]:
//! * **GM + local app** (`RR_GM_BIND`, default `127.0.0.1:3001`): `/api/health`,
//!   `/api/gm/*` (guarded against tunnel/proxy traffic) and `/api/submit/*`.
//! * **Write-only submissions** (`RR_SUBMIT_BIND`, default: the GM listener's
//!   address on port 3002, so `127.0.0.1:3002` unless the GM listener is on the LAN):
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
pub mod net;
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
    /// Base URL players on the home network use for `/submit` links: always the
    /// submit listener, never the GM port. Empty when no phone can reach it.
    pub lan_submit_base_url: String,
    /// Base URL of the GM listener as seen from phones on the home network
    /// (`RR_LAN_APP_BASE_URL`); the room's `joinUrl` is `<this>/play`.
    pub lan_app_base_url: String,
    /// Why a LAN base URL is empty or an override was ignored (startup log).
    pub lan_problems: Vec<String>,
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
            lan_problems: Vec::new(),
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
        c.set_lan_bases(net::lan_bases(
            gm_addr,
            submit_addr,
            std::env::var("RR_LAN_APP_BASE_URL").ok().as_deref(),
            std::env::var("RR_LAN_SUBMIT_BASE_URL").ok().as_deref(),
            &net::HostAddrs::probe(),
        ));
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

    pub fn set_lan_bases(&mut self, bases: net::LanBases) {
        self.lan_app_base_url = bases.app;
        self.lan_submit_base_url = bases.submit;
        self.lan_problems = bases.problems;
    }
}

/// The server's startup log lines. URLs that may come from env overrides are
/// cut down to their origin, so credentials or private paths never hit the log.
pub fn startup_banner(gm_addr: SocketAddr, submit_addr: SocketAddr, config: &Config) -> Vec<String> {
    let mut lines = vec![
        format!("GM Studio + local app  → http://{gm_addr}  (never tunnel this port)"),
        format!("Submission-only API    → http://{submit_addr}  (guest-only; safe to tunnel: scripts/share-submit.mjs)"),
        format!("Live room join URL     → {}/play", net::log_origin(&config.lan_app_base_url)),
        format!("Wi-Fi invite links     → {}/submit?invite=…", net::log_origin(&config.lan_submit_base_url)),
    ];
    lines.extend(config.lan_problems.iter().map(|p| format!("Phones can't reach    → {p}")));
    lines.push(format!("Data directory         → {:?}", config.data_dir));
    lines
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

    /// Codex #123 finding 5: an override with URL credentials and a private path
    /// must reach the log as `scheme://host[:port]` only.
    #[test]
    fn startup_log_shows_only_the_origin_of_override_urls() {
        let mut c = Config::new("content/local");
        c.set_lan_bases(net::lan_bases(
            "0.0.0.0:3001".parse().unwrap(),
            "0.0.0.0:3002".parse().unwrap(),
            Some("http://gm-user:dummy-app-pw@derek-pc:3001/private-app?k=1"),
            Some("https://guest:dummy-submit-pw@family.example:8443/private-path?q=dummy#frag"),
            &net::HostAddrs::default(),
        ));
        let log = startup_banner("0.0.0.0:3001".parse().unwrap(), "0.0.0.0:3002".parse().unwrap(), &c).join("
");
        for secret in ["dummy-app-pw", "gm-user", "private-app", "dummy-submit-pw", "guest:", "private-path", "q=dummy", "frag"] {
            assert!(!log.contains(secret), "{secret:?} leaked into the startup log:
{log}");
        }
        assert!(log.contains("http://derek-pc:3001/play"), "{log}");
        assert!(log.contains("https://family.example:8443/submit?invite=…"), "{log}");
    }
}
