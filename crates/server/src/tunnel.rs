//! #133: the opt-in supervised Cloudflare quick tunnel (`trycloudflare`).
//!
//! With `RR_QUICK_TUNNEL=1` the server spawns
//! `cloudflared tunnel --config <empty> --no-autoupdate --metrics 127.0.0.1:<ephemeral> --url http://<loopback>:<guest port>`
//! and supervises it:
//!
//! 1. **Target guard.** [`guard_target`] refuses, before anything is spawned, a
//!    target that is the GM port, anything but the bound guest listener's
//!    port, or not where loopback reaches that listener ([`loopback_target`]:
//!    its own address when it is loopback, `127.0.0.1` / `[::1]` for the
//!    `0.0.0.0` / `[::]` wildcards). A guest listener bound to one LAN address
//!    only gets a loopback companion serving the same guest router
//!    ([`crate::start_quick_tunnel`]); cloudflared targets that.
//! 2. **Discovery.** The `https://<name>.trycloudflare.com` URL comes from the
//!    metrics `/quicktunnel` endpoint, falling back to cloudflared's log; then
//!    `/ready` must answer 200.
//! 3. **Self-probe.** Through the public URL, `/api/health` must be THIS
//!    server's guest listener (`submit-only` and this boot's `instance`),
//!    `/play?room=<code>` must answer 200 with its whole body (so no web app
//!    means no public link), and `/api/gm/state` + `/api/gm/overview` must be
//!    404 (a 5xx or network error from a starting edge is retried within the
//!    probe budget; any other answer is a GM leak and is never retried).
//!    Only then is the URL published as the live public base: the TV QR and
//!    `/play` links flip to it (one lobby snapshot broadcast).
//! 4. **Supervision.** A dead child, a lost `/ready`, or a public URL whose
//!    `/api/health` stops answering as this server (Cloudflare 502/530/1033)
//!    flips the QR back to the LAN URL at once, then the tunnel restarts with
//!    capped exponential backoff; a new URL is published the same way.
//! 5. **Shutdown.** The child is killed on [`TunnelSupervisor::shutdown`] and
//!    on drop (`kill_on_drop`), and on Windows it sits in a kill-on-close job
//!    object, so even a hard-killed server leaves no orphan.
//!
//! **Zero credentials.** Quick tunnels only: the child gets a cleared
//! environment (no `TUNNEL_*` token / origin cert variables), a fresh private
//! directory per launch as home + working directory (removed when that launch
//! ends), and `--config` pointing at an empty config in it, so neither
//! `%USERPROFILE%\.cloudflared`, `/etc/cloudflared/config.yml` nor a reused
//! directory can add ingress rules or credentials.
//!
//! **Logs.** cloudflared's own log lines are logged (at `trace`) only after
//! [`redact_log_line`] and with the current room code masked.
//!
//! DER-71: while `public`, the quick tunnel's URL is also GM Studio's
//! `/submit` invite base (`liveQuickTunnelUrl` on the overview), so invite
//! links reach phones off the home Wi-Fi; they change when the tunnel restarts.

use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout, Instant};

use crate::AppState;

/// What GM Studio's pill shows. `connecting` covers starting, unready,
/// probing, crashed and restarting: the TV QR is on the LAN URL meanwhile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TunnelState {
    /// No quick tunnel (`🏠 Wi-Fi only`).
    Off,
    /// Enabled, not (or no longer) published (`⚠️ Public link down, reconnecting`).
    Connecting,
    /// Self-probed and published (`🌐 Public (temporary)`).
    Public,
    /// No quick tunnel, but `RR_PUBLIC_BASE_URL` is set: the TV QR uses that
    /// fixed base (`🌐 Public (fixed link)`). Computed, never stored.
    Fixed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStatus {
    pub state: TunnelState,
    /// The live public base: the quick tunnel's URL while `public`, the static
    /// `RR_PUBLIC_BASE_URL` while `fixed`, else none.
    pub public_url: Option<String>,
    /// Why the link is down, for the GM (never contains the join code).
    pub detail: Option<String>,
    /// How many times the tunnel was (re)started.
    pub launches: u32,
}

impl TunnelStatus {
    pub fn off() -> Self {
        Self { state: TunnelState::Off, public_url: None, detail: None, launches: 0 }
    }

    fn connecting(detail: impl Into<String>, launches: u32) -> Self {
        Self { state: TunnelState::Connecting, public_url: None, detail: Some(detail.into()), launches }
    }
}

/// `RR_QUICK_TUNNEL=1`: how to run the quick tunnel.
#[derive(Debug, Clone)]
pub struct QuickTunnelConfig {
    /// `cloudflared` (from `PATH`), or `RR_CLOUDFLARED_BIN`.
    pub bin: PathBuf,
    /// Where each launch gets its fresh private directory (`run-*`, its home,
    /// working directory and empty `--config`), `<data>/tunnel-home`. Left-over
    /// `run-*` directories (a hard-killed server) are swept at start.
    pub home: PathBuf,
    pub timings: TunnelTimings,
}

#[derive(Debug, Clone, Copy)]
pub struct TunnelTimings {
    /// Time for cloudflared to report its URL.
    pub discover: Duration,
    /// Time for `/ready` after the URL is known.
    pub ready: Duration,
    /// Time for the public URL to pass the self-probe (fresh DNS can lag).
    pub probe: Duration,
    /// Pause between probe attempts.
    pub probe_every: Duration,
    /// How often a published tunnel's child, `/ready` and public
    /// `/api/health` are checked.
    pub watch_every: Duration,
    /// Restart backoff: doubles from `backoff_min`, capped at `backoff_max`.
    pub backoff_min: Duration,
    pub backoff_max: Duration,
}

impl Default for TunnelTimings {
    fn default() -> Self {
        Self {
            discover: Duration::from_secs(45),
            ready: Duration::from_secs(45),
            probe: Duration::from_secs(90),
            probe_every: Duration::from_secs(2),
            watch_every: Duration::from_secs(3),
            backoff_min: Duration::from_secs(1),
            backoff_max: Duration::from_secs(30),
        }
    }
}

impl QuickTunnelConfig {
    pub fn new(bin: impl Into<PathBuf>, home: impl Into<PathBuf>) -> Self {
        Self { bin: bin.into(), home: home.into(), timings: TunnelTimings::default() }
    }

    /// `RR_QUICK_TUNNEL=1|true|on|yes` enables it; `RR_CLOUDFLARED_BIN` overrides the binary.
    /// Where a data directory keeps the tunnel's run directories.
    pub fn home_in(data_dir: &Path) -> PathBuf {
        data_dir.join("tunnel-home")
    }

    pub fn from_env(data_dir: &std::path::Path) -> Option<Self> {
        let on = std::env::var("RR_QUICK_TUNNEL").ok().is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "on" | "yes"));
        if !on {
            return None;
        }
        let bin = std::env::var_os("RR_CLOUDFLARED_BIN").filter(|b| !b.is_empty()).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("cloudflared"));
        Some(Self::new(bin, Self::home_in(data_dir)))
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TunnelError {
    #[error("refusing to tunnel port {target}: it is the GM port (only the guest port {guest} may be tunneled)")]
    GmPort { target: u16, guest: u16 },
    #[error("refusing to tunnel port {target}: only the bound guest listener port {guest} may be tunneled")]
    NotGuestPort { target: u16, guest: u16 },
    #[error("the guest listener and the GM listener share port {0}")]
    SharedPort(u16),
    #[error("refusing to tunnel {target}: the target must be the guest listener on loopback ({want})")]
    NotLoopback { target: SocketAddr, want: IpAddr },
    #[error("the guest listener is bound to {0} only, which loopback can't reach: bind it to 127.0.0.1, 0.0.0.0, [::1] or [::] for a quick tunnel")]
    UnreachableGuest(SocketAddr),
}

/// Where loopback reaches the guest listener: a loopback listener at its own
/// exact address (`127.0.0.2` stays `127.0.0.2`), a wildcard one through its
/// family's loopback (`0.0.0.0` -> `127.0.0.1`, `[::]` -> `[::1]`; `[::]` is
/// v6-only on Windows). A listener bound to one specific non-loopback address
/// can't be reached through loopback: refused ([`crate::start_quick_tunnel`]
/// gives such a listener a loopback companion instead).
pub fn loopback_target(guest: SocketAddr) -> Result<SocketAddr, TunnelError> {
    let ip = guest.ip();
    let lo = match ip {
        _ if ip.is_loopback() => ip,
        IpAddr::V4(v4) if v4.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(v6) if v6.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
        _ => return Err(TunnelError::UnreachableGuest(guest)),
    };
    Ok(SocketAddr::new(lo, guest.port()))
}

/// The hard guard: the tunnel may only ever point at the bound guest
/// listener, through loopback of its own family, never at the GM port or a
/// non-loopback host. Checked before any process is spawned.
pub fn guard_target(target: SocketAddr, guest: SocketAddr, gm_port: u16) -> Result<(), TunnelError> {
    if guest.port() == gm_port {
        return Err(TunnelError::SharedPort(gm_port));
    }
    if target.port() == gm_port {
        return Err(TunnelError::GmPort { target: target.port(), guest: guest.port() });
    }
    if target.port() != guest.port() || target.port() == 0 {
        return Err(TunnelError::NotGuestPort { target: target.port(), guest: guest.port() });
    }
    let want = loopback_target(guest)?.ip();
    if target.ip() != want {
        return Err(TunnelError::NotLoopback { target, want });
    }
    Ok(())
}

/// Masks the values of `room`, `invite`, `code` and `token` query parameters
/// (plain or percent-encoded) in a cloudflared log line, so no level of
/// logging ever prints a join code or invite token.
pub fn redact_log_line(line: &str) -> String {
    const KEYS: [&str; 4] = ["room", "invite", "code", "token"];
    let lower = line.to_ascii_lowercase();
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < line.len() {
        let after_sep = (i >= 1 && matches!(bytes[i - 1], b'?' | b'&' | b';')) || (i >= 3 && matches!(&lower.as_bytes()[i - 3..i], b"%3f" | b"%26"));
        if after_sep {
            // `(length of "key=", the key itself was percent-encoded)`.
            let hit = KEYS.iter().find_map(|k| {
                let rest = lower[i..].strip_prefix(k)?;
                if rest.starts_with('=') {
                    Some((k.len() + 1, false))
                } else if rest.starts_with("%3d") {
                    Some((k.len() + 3, true))
                } else {
                    None
                }
            });
            if let Some((n, encoded)) = hit {
                out.push_str(&line[i..i + n]);
                out.push_str("<redacted>");
                i += n;
                // The whole value, percent-escapes included (`%46IXTURE`), up to
                // the next parameter, fragment, whitespace, quote or delimiter. A
                // value inside an encoded URL also ends at an encoded `&` / `#`.
                while i < line.len()
                    && !matches!(bytes[i], b'&' | b'#' | b'"' | b'\'' | b' ' | b'\t' | b'|' | b',' | b'<' | b'>' | b';')
                    && !(encoded && matches!(lower.as_bytes().get(i..i + 3), Some(b"%26" | b"%23")))
                {
                    i += 1;
                }
                continue;
            }
        }
        let ch = line[i..].chars().next().expect("i is on a char boundary");
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// `<name>.trycloudflare.com` (one label, lowercase letters, digits, `-`).
pub fn is_quick_tunnel_host(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    host.strip_suffix(".trycloudflare.com")
        .is_some_and(|label| !label.is_empty() && label.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
        || host == "trycloudflare.com"
}

/// A URL (or bare host) on `trycloudflare.com` (a temporary quick tunnel).
pub fn is_quick_tunnel_url(raw: &str) -> bool {
    let raw = raw.trim();
    let with_scheme = if raw.contains("://") { raw.to_string() } else { format!("https://{raw}") };
    url::Url::parse(&with_scheme).ok().and_then(|u| u.host_str().map(str::to_ascii_lowercase)).is_some_and(|h| {
        let h = h.trim_end_matches('.');
        h == "trycloudflare.com" || h.ends_with(".trycloudflare.com")
    })
}

/// Finds `https://<name>.trycloudflare.com` in a cloudflared log line.
pub fn find_quick_tunnel_url(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    let mut from = 0;
    while let Some(i) = lower[from..].find("https://") {
        let start = from + i + "https://".len();
        let host: String = lower[start..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '.').collect();
        if is_quick_tunnel_host(&host) && host != "trycloudflare.com" {
            return Some(format!("https://{}", host.trim_end_matches('.')));
        }
        from = start;
    }
    None
}

/// One HTTP GET for the self-probe: `(status, body)`. A body that can't be
/// read to the end (a truncated `Content-Length`) is an error.
pub type ProbeFuture = Pin<Box<dyn Future<Output = Result<(u16, String), String>> + Send>>;

/// How the supervisor reaches the public URL. Production: real HTTPS
/// ([`Prober::https`]); tests map the fake `trycloudflare.com` host to the
/// fake cloudflared's local edge proxy ([`Prober::rerouted`]).
#[derive(Clone)]
pub struct Prober(Arc<dyn Fn(String) -> ProbeFuture + Send + Sync>);

impl Prober {
    pub fn new(f: impl Fn(String) -> ProbeFuture + Send + Sync + 'static) -> Self {
        Self(Arc::new(f))
    }

    /// GETs over HTTPS (rustls, OS roots), no redirects, no proxy.
    pub fn https() -> Self {
        Self::rerouted(http_client(Duration::from_secs(10)), Some)
    }

    /// The production GET (whole body or an error) on `client`, at the URL
    /// `route` maps the public URL to (`None`: not routable).
    pub fn rerouted(client: reqwest::Client, route: impl Fn(String) -> Option<String> + Send + Sync + 'static) -> Self {
        let route = Arc::new(route);
        Self::new(move |url| {
            let client = client.clone();
            let to = route(url);
            Box::pin(async move {
                let to = to.ok_or("not a routable URL")?;
                get(&client, &to).await
            })
        })
    }

    fn get(&self, url: String) -> ProbeFuture {
        (self.0)(url)
    }
}

/// A plain client: no redirects, no system proxy, rustls with ring.
pub fn http_client(per_request: Duration) -> reqwest::Client {
    client_builder(per_request).build().expect("a reqwest client with the ring provider")
}

fn client_builder(per_request: Duration) -> reqwest::ClientBuilder {
    // ring (no post-quantum key exchange) keeps the build free of cmake/NASM;
    // fine for a health GET. The first installer wins; later calls are no-ops.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(per_request)
}

async fn get(client: &reqwest::Client, url: &str) -> Result<(u16, String), String> {
    let res = client.get(url).send().await.map_err(|e| e.without_url().to_string())?;
    let status = res.status().as_u16();
    let body = res.text().await.map_err(|e| format!("{status} with an unreadable body ({})", e.without_url()))?;
    Ok((status, body))
}

/// Why a self-probe failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProbeFailure {
    /// The public URL reached the GM side: never retried into a publish.
    Danger(String),
    /// Not (yet) this server's guest listener: DNS, a starting edge, a 5xx,
    /// a network error. Retried within the probe budget.
    Retry(String),
}

impl ProbeFailure {
    fn message(&self) -> &str {
        match self {
            Self::Danger(m) | Self::Retry(m) => m,
        }
    }
}

/// `/api/health` through `base` answers as THIS server's guest listener.
async fn health_is_ours(prober: &Prober, base: &str, instance: &str) -> Result<(), ProbeFailure> {
    let (status, body) = prober.get(format!("{base}/api/health")).await.map_err(|e| ProbeFailure::Retry(format!("public /api/health: {e}")))?;
    let v = serde_json::from_str::<serde_json::Value>(&body).ok();
    let field = |k: &str| v.as_ref().and_then(|v| v.get(k)).and_then(|m| m.as_str()).map(str::to_string);
    let (mode, seen) = (field("mode"), field("instance"));
    if status == 200 && mode.as_deref() == Some("gm") {
        return Err(ProbeFailure::Danger("DANGER: public /api/health answered as the GM listener".into()));
    }
    if status != 200 || mode.as_deref() != Some("submit-only") {
        return Err(ProbeFailure::Retry(format!("public /api/health answered {status} mode {mode:?}, not the guest listener")));
    }
    if seen.as_deref() != Some(instance) {
        return Err(ProbeFailure::Retry("public /api/health answered from another Rewind Rumble server, not this one".into()));
    }
    Ok(())
}

/// The self-probe: the public URL must reach THIS server's guest listener
/// (health `submit-only` with this boot's `instance`, `/play` with the room
/// code read in full) and must not reach the GM API (`/api/gm/*` is 404).
pub async fn self_probe(prober: &Prober, base: &str, room_code: &str, instance: &str) -> Result<(), ProbeFailure> {
    health_is_ours(prober, base, instance).await?;
    for path in ["/api/gm/state", "/api/gm/overview"] {
        match prober.get(format!("{base}{path}")).await {
            Ok((404, _)) => {}
            // A starting or failing edge (502/503/530...), not the origin.
            Ok((status, _)) if status >= 500 => return Err(ProbeFailure::Retry(format!("public {path} answered {status} (edge not ready)"))),
            Ok((status, _)) => return Err(ProbeFailure::Danger(format!("DANGER: public {path} answered {status}, not 404"))),
            Err(e) => return Err(ProbeFailure::Retry(format!("public {path}: {e}"))),
        }
    }
    match prober.get(format!("{base}/play?room={room_code}")).await {
        Ok((200, _)) => Ok(()),
        Ok((status, _)) => Err(ProbeFailure::Retry(format!("public /play answered {status}, not 200 (is the web app built?)"))),
        Err(e) => Err(ProbeFailure::Retry(format!("public /play: {e}"))),
    }
}

/// The supervised quick tunnel. Dropping it (or [`Self::shutdown`]) stops the
/// loop, kills the cloudflared child and clears the public URL at once.
pub struct TunnelSupervisor {
    state: AppState,
    stop: watch::Sender<bool>,
    task: Option<JoinHandle<()>>,
    /// The loopback companion guest listener ([`crate::start_quick_tunnel`]),
    /// when the real one is bound to a LAN address only; closed with the tunnel.
    companion: Option<tokio::task::AbortHandle>,
}

impl TunnelSupervisor {
    /// Checks the target guard, then starts supervising. `guest` is the bound
    /// guest listener address, `gm_port` the bound GM listener port.
    pub fn start(state: AppState, config: QuickTunnelConfig, guest: SocketAddr, gm_port: u16, prober: Prober) -> Result<Self, TunnelError> {
        guard_target(loopback_target(guest)?, guest, gm_port)?;
        sweep_runs(&config.home);
        let (stop, stop_rx) = watch::channel(false);
        set_status(&state, TunnelStatus::connecting("starting the public link", 0));
        let task = tokio::spawn(supervise(state.clone(), config, guest, gm_port, prober, stop_rx));
        Ok(Self { state, stop, task: Some(task), companion: None })
    }

    /// Ties the loopback companion listener's serve task to this tunnel.
    pub(crate) fn with_companion(mut self, serve: tokio::task::AbortHandle) -> Self {
        self.companion = Some(serve);
        self
    }

    /// Stops the loop, kills the child and waits for it to exit.
    pub async fn shutdown(mut self) {
        let _ = self.stop.send(true);
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
        if let Some(companion) = self.companion.take() {
            companion.abort();
        }
    }
}

impl Drop for TunnelSupervisor {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
        if let Some(task) = self.task.take() {
            // Dropping the task's future drops the Child: kill_on_drop.
            task.abort();
            // The URL dies with the child: no clone of the state may hand it out.
            let launches = self.state.tunnel_status().launches;
            set_status(&self.state, TunnelStatus { launches, ..TunnelStatus::off() });
            // And the TV hears it at once, even when dropped off any runtime.
            let state = self.state.clone();
            match tokio::runtime::Handle::try_current() {
                Ok(rt) => {
                    rt.spawn(async move { republish(&state).await });
                }
                Err(_) => {
                    std::thread::spawn(move || match tokio::runtime::Builder::new_current_thread().enable_all().build() {
                        Ok(rt) => rt.block_on(republish(&state)),
                        Err(e) => tracing::warn!("could not broadcast the Wi-Fi QR after the quick tunnel stopped: {e}"),
                    });
                }
            }
        }
        if let Some(companion) = self.companion.take() {
            companion.abort();
        }
    }
}

/// The URL cloudflared forwards to: the guest listener through loopback of
/// its own family. The target passed [`guard_target`].
fn target_url(target: SocketAddr) -> String {
    format!("http://{target}")
}

fn free_local_port() -> std::io::Result<u16> {
    Ok(std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?.port())
}

/// Variables the child keeps (everything else, including any `TUNNEL_*`
/// token or origin-cert setting, is cleared).
const KEEP_ENV: &[&str] = &["PATH", "SystemRoot", "SYSTEMROOT", "windir", "TEMP", "TMP", "PATHEXT", "LANG"];

struct Running {
    // Field order is drop order: the child goes before its directory.
    child: Child,
    metrics: SocketAddr,
    log_url: watch::Receiver<Option<String>>,
    /// This launch's private directory; removed when the launch ends.
    _dir: tempfile::TempDir,
}

/// What a fresh launch's `--config` holds: one harmless setting, so the file
/// is never empty (cloudflared logs an error for an empty one), and no
/// tunnel name, ingress rules or credentials.
const EMPTY_CONFIG: &str = "no-autoupdate: true\n";

/// Removes `run-*` directories a hard-killed server left behind.
fn sweep_runs(root: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for e in entries.flatten() {
        if e.file_name().to_string_lossy().starts_with("run-") && e.path().is_dir() {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

/// Spawns cloudflared at the guest listener. The guard runs again here, so
/// no code path reaches `Command::spawn` with the GM port or a non-loopback
/// target.
fn spawn(state: &AppState, config: &QuickTunnelConfig, guest: SocketAddr, gm_port: u16) -> Result<Running, String> {
    let target = loopback_target(guest).map_err(|e| e.to_string())?;
    guard_target(target, guest, gm_port).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&config.home).map_err(|e| format!("tunnel home {:?}: {e}", config.home))?;
    let dir = tempfile::Builder::new().prefix("run-").tempdir_in(&config.home).map_err(|e| format!("tunnel run directory in {:?}: {e}", config.home))?;
    let config_file = dir.path().join("config.yml");
    std::fs::write(&config_file, EMPTY_CONFIG).map_err(|e| format!("tunnel config {config_file:?}: {e}"))?;
    let metrics = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), free_local_port().map_err(|e| e.to_string())?);
    let mut cmd = Command::new(&config.bin);
    cmd.arg("tunnel")
        .arg("--config")
        .arg(&config_file)
        .arg("--no-autoupdate")
        .arg("--metrics")
        .arg(metrics.to_string())
        .arg("--url")
        .arg(target_url(target))
        .env_clear()
        .current_dir(dir.path())
        .env("HOME", dir.path())
        .env("USERPROFILE", dir.path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for key in KEEP_ENV {
        if let Some(v) = std::env::var_os(key) {
            cmd.env(key, v);
        }
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = cmd.spawn().map_err(|e| format!("could not start {:?}: {e}", config.bin))?;
    job::adopt(&child);
    let (url_tx, log_url) = watch::channel(None);
    if let Some(stderr) = child.stderr.take() {
        // Drains the log for the whole life of the child (a full pipe would
        // stall cloudflared) and remembers the first quick-tunnel URL in it.
        // Lines are logged only redacted, with the live room code masked.
        let state = state.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if tracing::enabled!(target: "cloudflared", tracing::Level::TRACE) {
                    let code = state.join.code();
                    let mut safe = redact_log_line(&line);
                    if !code.is_empty() {
                        safe = safe.replace(code.as_str(), "<room code>");
                    }
                    tracing::trace!(target: "cloudflared", "{safe}");
                }
                if url_tx.borrow().is_none() {
                    if let Some(url) = find_quick_tunnel_url(&line) {
                        let _ = url_tx.send(Some(url));
                    }
                }
            }
        });
    }
    Ok(Running { child, metrics, log_url, _dir: dir })
}

fn exited(child: &mut Child) -> Option<String> {
    match child.try_wait() {
        Ok(Some(status)) => Some(format!("cloudflared exited ({status})")),
        Ok(None) => None,
        Err(e) => Some(format!("cloudflared lost ({e})")),
    }
}

#[derive(serde::Deserialize)]
struct QuickTunnelInfo {
    #[serde(default)]
    hostname: String,
}

/// Waits for the quick-tunnel URL (metrics `/quicktunnel`, else the log).
async fn discover(run: &mut Running, client: &reqwest::Client, within: Duration, stop: &watch::Receiver<bool>) -> Result<String, String> {
    let deadline = Instant::now() + within;
    loop {
        if *stop.borrow() {
            return Err("stopping".into());
        }
        if let Some(why) = exited(&mut run.child) {
            return Err(why);
        }
        if let Some(url) = run.log_url.borrow().clone() {
            return Ok(url);
        }
        if let Ok((200, body)) = get(client, &format!("http://{}/quicktunnel", run.metrics)).await {
            if let Ok(info) = serde_json::from_str::<QuickTunnelInfo>(&body) {
                let host = info.hostname.trim().trim_end_matches('/').trim_start_matches("https://").to_ascii_lowercase();
                if is_quick_tunnel_host(&host) && host != "trycloudflare.com" {
                    return Ok(format!("https://{host}"));
                }
            }
        }
        if Instant::now() >= deadline {
            return Err("cloudflared did not report a quick-tunnel URL".into());
        }
        sleep(Duration::from_millis(150)).await;
    }
}

async fn ready_now(run: &Running, client: &reqwest::Client) -> bool {
    matches!(get(client, &format!("http://{}/ready", run.metrics)).await, Ok((200, _)))
}

async fn wait_ready(run: &mut Running, client: &reqwest::Client, within: Duration, stop: &watch::Receiver<bool>) -> Result<(), String> {
    let deadline = Instant::now() + within;
    loop {
        if *stop.borrow() {
            return Err("stopping".into());
        }
        if let Some(why) = exited(&mut run.child) {
            return Err(why);
        }
        if ready_now(run, client).await {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err("cloudflared never became ready".into());
        }
        sleep(Duration::from_millis(150)).await;
    }
}

/// What is left of the probe budget for the next attempt: exactly that, and
/// nothing once it is spent (no minimum that would overrun the budget).
fn attempt_budget(deadline: Instant, now: Instant) -> Option<Duration> {
    Some(deadline.saturating_duration_since(now)).filter(|left| !left.is_zero())
}

async fn probe_until(state: &AppState, run: &mut Running, prober: &Prober, base: &str, t: &TunnelTimings, stop: &watch::Receiver<bool>) -> Result<(), String> {
    let deadline = Instant::now() + t.probe;
    let mut last = String::from("the self-probe ran out of time");
    loop {
        if *stop.borrow() {
            return Err("stopping".into());
        }
        if let Some(why) = exited(&mut run.child) {
            return Err(why);
        }
        // Each attempt gets only what is left of the budget.
        let Some(left) = attempt_budget(deadline, Instant::now()) else {
            return Err(last);
        };
        let attempt = match timeout(left, self_probe(prober, base, &state.join.code(), &state.instance)).await {
            Ok(r) => r,
            Err(_) => Err(ProbeFailure::Retry("self-probe timed out".into())),
        };
        match attempt {
            Ok(()) => return Ok(()),
            // A guest/GM mix-up is never retried into a publish.
            Err(ProbeFailure::Danger(e)) => return Err(e),
            Err(e) if Instant::now() + t.probe_every >= deadline => return Err(e.message().to_string()),
            Err(e) => {
                last = e.message().to_string();
                sleep(t.probe_every).await;
            }
        }
    }
}

/// While published: returns why the link went down (child exit, `/ready`
/// failing twice in a row, or the public URL's `/api/health` not answering
/// as this server twice in a row), or `None` when asked to stop.
async fn watch_live(state: &AppState, run: &mut Running, client: &reqwest::Client, prober: &Prober, base: &str, every: Duration, stop: &mut watch::Receiver<bool>) -> Option<String> {
    let (mut ready_misses, mut public_misses) = (0, 0);
    loop {
        tokio::select! {
            _ = stop.changed() => return None,
            status = run.child.wait() => return Some(match status {
                Ok(s) => format!("cloudflared exited ({s})"),
                Err(e) => format!("cloudflared lost ({e})"),
            }),
            _ = sleep(every) => {}
        }
        if *stop.borrow() {
            return None;
        }
        let checks = async {
            let ready = ready_now(run, client).await;
            let public = health_is_ours(prober, base, &state.instance).await;
            (ready, public)
        };
        let (ready, public) = tokio::select! {
            _ = stop.changed() => return None,
            r = checks => r,
        };
        ready_misses = if ready { 0 } else { ready_misses + 1 };
        if ready_misses >= 2 {
            return Some("cloudflared lost its connection to Cloudflare".into());
        }
        match public {
            Ok(()) => public_misses = 0,
            Err(ProbeFailure::Danger(e)) => return Some(e),
            Err(ProbeFailure::Retry(e)) => {
                public_misses += 1;
                if public_misses >= 2 {
                    return Some(format!("the public link stopped answering ({e})"));
                }
            }
        }
    }
}

async fn kill(run: &mut Running) {
    let _ = run.child.kill().await;
}

async fn supervise(state: AppState, config: QuickTunnelConfig, guest: SocketAddr, gm_port: u16, prober: Prober, mut stop: watch::Receiver<bool>) {
    let t = config.timings;
    // Local metrics only. Windows takes ~1-2 s to report a refused loopback
    // connect, so a short connect timeout keeps exit/restart detection quick.
    let client = client_builder(Duration::from_secs(2)).connect_timeout(Duration::from_millis(300)).build().expect("a local reqwest client");
    let mut backoff = t.backoff_min;
    let mut launches = 0u32;
    while !*stop.borrow() {
        launches += 1;
        set_status(&state, TunnelStatus::connecting("starting the public link", launches));
        republish(&state).await;
        let down = match spawn(&state, &config, guest, gm_port) {
            Err(e) => e,
            Ok(mut run) => {
                let outcome = async {
                    let base = discover(&mut run, &client, t.discover, &stop).await?;
                    let base = crate::parse_public_base(&base)?;
                    set_status(&state, TunnelStatus::connecting("waiting for Cloudflare", launches));
                    wait_ready(&mut run, &client, t.ready, &stop).await?;
                    set_status(&state, TunnelStatus::connecting("checking the public link", launches));
                    probe_until(&state, &mut run, &prober, &base, &t, &stop).await?;
                    Ok::<_, String>(base)
                }
                .await;
                let why = match outcome {
                    Ok(base) => {
                        tracing::info!("Public join URL        → {base}/play?room=<code shown in GM Studio> (quick tunnel, self-probed)");
                        set_status(&state, TunnelStatus { state: TunnelState::Public, public_url: Some(base.clone()), detail: None, launches });
                        republish(&state).await;
                        backoff = t.backoff_min;
                        let why = watch_live(&state, &mut run, &client, &prober, &base, t.watch_every, &mut stop).await;
                        if let Some(down) = &why {
                            // Off the QR before anything else (the kill can take a moment).
                            set_status(&state, TunnelStatus::connecting(down.clone(), launches));
                            republish(&state).await;
                        }
                        why
                    }
                    Err(e) => Some(e),
                };
                kill(&mut run).await;
                match why {
                    Some(why) => why,
                    None => break,
                }
            }
        };
        if *stop.borrow() {
            break;
        }
        tracing::warn!("quick tunnel down: {down}; restarting in {backoff:?}");
        set_status(&state, TunnelStatus::connecting(down, launches));
        republish(&state).await;
        tokio::select! {
            _ = stop.changed() => {}
            _ = sleep(backoff) => {}
        }
        backoff = (backoff * 2).min(t.backoff_max);
    }
    set_status(&state, TunnelStatus { launches, ..TunnelStatus::off() });
    republish(&state).await;
}

fn set_status(state: &AppState, next: TunnelStatus) {
    *state.tunnel.write().unwrap_or_else(|p| p.into_inner()) = next;
}

/// Pushes a fresh snapshot (and so the current `joinUrl`) to every socket.
async fn republish(state: &AppState) {
    crate::lobby::republish_join_url(state).await;
}

#[cfg(windows)]
mod job {
    use std::sync::OnceLock;

    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    /// One job per server process, never closed by hand: when the server
    /// exits for any reason the OS closes it and kills every child in it.
    fn job() -> Option<usize> {
        static JOB: OnceLock<Option<usize>> = OnceLock::new();
        *JOB.get_or_init(|| unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            (ok != 0).then_some(job as usize)
        })
    }

    pub fn adopt(child: &tokio::process::Child) {
        let (Some(job), Some(handle)) = (job(), child.raw_handle()) else {
            tracing::warn!("cloudflared is not in a kill-on-close job; it may outlive a crashed server");
            return;
        };
        let ok = unsafe { AssignProcessToJobObject(job as _, handle as _) };
        if ok == 0 {
            tracing::warn!("could not put cloudflared in the kill-on-close job: {}", std::io::Error::last_os_error());
        }
    }
}

#[cfg(not(windows))]
mod job {
    pub fn adopt(_child: &tokio::process::Child) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sa(s: &str) -> SocketAddr {
        s.parse().unwrap()
    }

    #[test]
    fn the_guard_refuses_the_gm_port_anything_but_the_guest_port_and_non_loopback_hosts() {
        let guest = sa("127.0.0.1:3002");
        assert_eq!(guard_target(sa("127.0.0.1:3001"), guest, 3001), Err(TunnelError::GmPort { target: 3001, guest: 3002 }));
        assert_eq!(guard_target(sa("127.0.0.1:8080"), guest, 3001), Err(TunnelError::NotGuestPort { target: 8080, guest: 3002 }));
        assert_eq!(guard_target(sa("127.0.0.1:0"), sa("127.0.0.1:0"), 3001), Err(TunnelError::NotGuestPort { target: 0, guest: 0 }));
        assert_eq!(guard_target(sa("127.0.0.1:3001"), sa("127.0.0.1:3001"), 3001), Err(TunnelError::SharedPort(3001)));
        // The guest port, but not on loopback: refused.
        for bad in ["192.168.1.10:3002", "0.0.0.0:3002", "203.0.113.9:3002", "[::1]:3002"] {
            assert!(matches!(guard_target(sa(bad), sa("0.0.0.0:3002"), 3001), Err(TunnelError::NotLoopback { .. })), "{bad}");
        }
        // The wrong loopback family for the listener: refused too.
        assert!(matches!(guard_target(sa("127.0.0.1:3002"), sa("[::]:3002"), 3001), Err(TunnelError::NotLoopback { .. })));
        assert_eq!(guard_target(sa("127.0.0.1:3002"), guest, 3001), Ok(()));
        assert_eq!(guard_target(sa("127.0.0.1:3002"), sa("0.0.0.0:3002"), 3001), Ok(()));
        assert_eq!(guard_target(sa("[::1]:3002"), sa("[::]:3002"), 3001), Ok(()));
        assert_eq!(guard_target(sa("[::1]:3002"), sa("[::1]:3002"), 3001), Ok(()));
    }

    #[test]
    fn the_target_is_the_guest_listener_on_loopback_of_its_own_family() {
        // IPv4 listeners (loopback or all interfaces): 127.0.0.1.
        assert_eq!(loopback_target(sa("0.0.0.0:3002")), Ok(sa("127.0.0.1:3002")));
        assert_eq!(loopback_target(sa("127.0.0.1:3002")), Ok(sa("127.0.0.1:3002")));
        // IPv6 listeners ([::] is v6-only on Windows): [::1].
        assert_eq!(loopback_target(sa("[::]:3002")), Ok(sa("[::1]:3002")));
        assert_eq!(loopback_target(sa("[::1]:3002")), Ok(sa("[::1]:3002")));
        // Bound to one LAN address only: loopback can't reach it, refused.
        assert_eq!(loopback_target(sa("192.168.1.10:3002")), Err(TunnelError::UnreachableGuest(sa("192.168.1.10:3002"))));
        assert!(loopback_target(sa("[fd00::5]:3002")).is_err());
        assert_eq!(target_url(sa("[::1]:3002")), "http://[::1]:3002");
        assert_eq!(target_url(sa("127.0.0.1:3002")), "http://127.0.0.1:3002");
    }

    /// Round 2 (Codex B2): an explicit loopback listener keeps its exact
    /// address; only the wildcards map to their family's loopback.
    #[test]
    fn an_explicit_loopback_listener_keeps_its_exact_address() {
        assert_eq!(loopback_target(sa("127.0.0.2:3002")), Ok(sa("127.0.0.2:3002")));
        assert_eq!(loopback_target(sa("127.9.8.7:3002")), Ok(sa("127.9.8.7:3002")));
        assert_eq!(loopback_target(sa("[::1]:3002")), Ok(sa("[::1]:3002")));
        assert_eq!(loopback_target(sa("0.0.0.0:3002")), Ok(sa("127.0.0.1:3002")));
        assert_eq!(loopback_target(sa("[::]:3002")), Ok(sa("[::1]:3002")));
        assert_eq!(guard_target(sa("127.0.0.2:3002"), sa("127.0.0.2:3002"), 3001), Ok(()));
        assert!(matches!(guard_target(sa("127.0.0.1:3002"), sa("127.0.0.2:3002"), 3001), Err(TunnelError::NotLoopback { .. })));
        assert_eq!(target_url(loopback_target(sa("127.0.0.2:3002")).unwrap()), "http://127.0.0.2:3002");
    }

    /// Round 2 (Codex A2 + B2): an attempt never gets more than what is left
    /// of the probe budget, and none at all once it is spent.
    #[test]
    fn a_probe_attempt_gets_exactly_what_is_left_of_the_budget() {
        let now = Instant::now();
        assert_eq!(attempt_budget(now + Duration::from_millis(10), now), Some(Duration::from_millis(10)));
        assert_eq!(attempt_budget(now + Duration::from_secs(2), now), Some(Duration::from_secs(2)));
        assert_eq!(attempt_budget(now, now), None);
        assert_eq!(attempt_budget(now, now + Duration::from_millis(5)), None);
    }

    #[test]
    fn log_lines_lose_room_codes_and_invite_tokens() {
        let cases = [
            ("GET https://a.trycloudflare.com/play?room=SECRET1 200", "GET https://a.trycloudflare.com/play?room=<redacted> 200"),
            ("path=/submit?invite=SECRET2&x=1", "path=/submit?invite=<redacted>&x=1"),
            ("url=\"/x?a=1&ROOM=SECRET3\"", "url=\"/x?a=1&ROOM=<redacted>\""),
            ("q=/play%3Froom%3DSECRET4%26y", "q=/play%3Froom%3D<redacted>%26y"),
            ("/a?token=SECRET5#frag", "/a?token=<redacted>#frag"),
            ("no query here: room=fine invite=fine", "no query here: room=fine invite=fine"),
            ("ünïcode ?code=SECRET6 ✓", "ünïcode ?code=<redacted> ✓"),
            // Round 2 (Codex B2): percent-encoded values are redacted whole.
            ("/test?token=%53ECRET7", "/test?token=<redacted>"),
            ("GET /play?room=%53ECRET8%20x&y=1 200", "GET /play?room=<redacted>&y=1 200"),
            ("/s?invite=ab%2FSECRET9%3D \"next\"", "/s?invite=<redacted> \"next\""),
            ("q=/play%3Froom%3D%2553ECRET10%26y", "q=/play%3Froom%3D<redacted>%26y"),
        ];
        for (raw, want) in cases {
            let got = redact_log_line(raw);
            assert_eq!(got, want);
            assert!(!got.contains("ECRET"), "{got}");
        }
    }

    /// A prober answering from a table: `(path prefix, status, body)`.
    fn canned(table: Vec<(&'static str, u16, String)>) -> Prober {
        Prober::new(move |url| {
            let path = url.split_once(".com").map_or("", |(_, p)| p).to_string();
            let hit = table.iter().find(|(p, _, _)| path.starts_with(p)).map(|(_, s, b)| (*s, b.clone()));
            Box::pin(async move { hit.ok_or_else(|| format!("no route for {path}")) })
        })
    }

    fn health(instance: &str) -> String {
        format!("{{\"status\":\"ok\",\"mode\":\"submit-only\",\"version\":\"0\",\"instance\":\"{instance}\"}}")
    }

    #[tokio::test]
    async fn the_self_probe_only_accepts_this_servers_own_guest_listener() {
        let base = "https://x.trycloudflare.com";
        let ok = |inst: &str, gm: u16, play: u16| canned(vec![("/api/health", 200, health(inst)), ("/api/gm/", gm, String::new()), ("/play", play, "<!doctype html>".into())]);
        assert_eq!(self_probe(&ok("me", 404, 200), base, "CODE", "me").await, Ok(()));
        // Another Rewind Rumble instance on this machine: not published.
        assert!(matches!(self_probe(&ok("someone-else", 404, 200), base, "CODE", "me").await, Err(ProbeFailure::Retry(m)) if m.contains("another")));
        // No web app (`/play` 404): not published.
        assert!(matches!(self_probe(&ok("me", 404, 404), base, "CODE", "me").await, Err(ProbeFailure::Retry(m)) if m.contains("/play")));
        // A starting edge (503/502/530) on the GM probe: retried, not a leak.
        for edge in [502, 503, 530] {
            assert!(matches!(self_probe(&ok("me", edge, 200), base, "CODE", "me").await, Err(ProbeFailure::Retry(_))), "{edge}");
        }
        // The GM API answering anything but 404 (or 5xx): a leak, never retried.
        for leak in [200, 401, 403] {
            assert!(matches!(self_probe(&ok("me", leak, 200), base, "CODE", "me").await, Err(ProbeFailure::Danger(_))), "{leak}");
        }
        // The GM listener's own health through the public URL: a leak.
        let gm_health = canned(vec![("/api/health", 200, "{\"mode\":\"gm\",\"instance\":\"me\"}".into())]);
        assert!(matches!(self_probe(&gm_health, base, "CODE", "me").await, Err(ProbeFailure::Danger(_))));
    }

    /// One-shot HTTP server on loopback answering every request with `raw`.
    async fn raw_server(raw: &'static str) -> SocketAddr {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            while let Ok((mut c, _)) = l.accept().await {
                let mut buf = [0u8; 2048];
                let _ = c.read(&mut buf).await;
                let _ = c.write_all(raw.as_bytes()).await;
                let _ = c.shutdown().await;
            }
        });
        addr
    }

    #[tokio::test]
    async fn a_truncated_body_fails_the_probe_get() {
        let short = raw_server("HTTP/1.1 200 OK\r\ncontent-length: 1000\r\nconnection: close\r\n\r\n<!doctype html>").await;
        let whole = raw_server("HTTP/1.1 200 OK\r\ncontent-length: 15\r\nconnection: close\r\n\r\n<!doctype html>").await;
        let client = http_client(Duration::from_secs(3));
        assert!(get(&client, &format!("http://{short}/play")).await.is_err(), "a truncated body must not pass");
        assert_eq!(get(&client, &format!("http://{whole}/play")).await, Ok((200, "<!doctype html>".into())));
        // The production prober path too.
        let p = Prober::rerouted(client, move |u| Some(u.replace("https://x.trycloudflare.com", &format!("http://{short}"))));
        assert!(p.get("https://x.trycloudflare.com/play".into()).await.is_err());
    }

    #[test]
    fn quick_tunnel_urls_are_found_in_the_log_and_recognised() {
        let line = "2026-12-05T10:00:00Z INF |  https://brave-otter-sun.trycloudflare.com                                  |";
        assert_eq!(find_quick_tunnel_url(line).as_deref(), Some("https://brave-otter-sun.trycloudflare.com"));
        assert_eq!(find_quick_tunnel_url("INF Requesting new quick Tunnel on trycloudflare.com..."), None);
        assert_eq!(find_quick_tunnel_url("see https://developers.cloudflare.com/x"), None);
        assert_eq!(find_quick_tunnel_url("https://evil.trycloudflare.com.attacker.net"), None);
        for yes in ["https://a-b.trycloudflare.com", "A-B.TRYCLOUDFLARE.COM/", "https://x.trycloudflare.com./submit", "trycloudflare.com"] {
            assert!(is_quick_tunnel_url(yes), "{yes}");
        }
        for no in ["https://rumble.example.com", "https://trycloudflare.com.evil.net", "https://nottrycloudflare.com", "http://192.168.1.10:3002"] {
            assert!(!is_quick_tunnel_url(no), "{no}");
        }
    }
}
