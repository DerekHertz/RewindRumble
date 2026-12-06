//! #133: the opt-in supervised Cloudflare quick tunnel (`trycloudflare`).
//!
//! With `RR_QUICK_TUNNEL=1` the server spawns
//! `cloudflared tunnel --no-autoupdate --metrics 127.0.0.1:<ephemeral> --url http://127.0.0.1:<guest port>`
//! and supervises it:
//!
//! 1. **Port guard.** [`guard_target`] refuses, before anything is spawned, a
//!    target that is the GM port or anything but the bound guest listener.
//! 2. **Discovery.** The `https://<name>.trycloudflare.com` URL comes from the
//!    metrics `/quicktunnel` endpoint, falling back to cloudflared's log; then
//!    `/ready` must answer 200.
//! 3. **Self-probe.** Through the public URL, `/api/health` must be the guest
//!    listener (`submit-only`), `/play?room=<code>` must answer 200 (when the
//!    SPA is served), and `/api/gm/state` + `/api/gm/overview` must be 404.
//!    Only then is the URL published as the live public base: the TV QR and
//!    `/play` links flip to it (one lobby snapshot broadcast).
//! 4. **Supervision.** A dead child or a lost `/ready` flips the QR back to
//!    the LAN URL at once, then the tunnel restarts with capped exponential
//!    backoff; a new URL after a restart is published the same way.
//! 5. **Shutdown.** The child is killed on [`TunnelSupervisor::shutdown`] and
//!    on drop (`kill_on_drop`), and on Windows it sits in a kill-on-close job
//!    object, so even a hard-killed server leaves no orphan.
//!
//! **Zero credentials.** Quick tunnels only: the child gets a cleared
//! environment (no `TUNNEL_*` token / origin cert variables) and a private,
//! empty home + working directory, so it never reads `%USERPROFILE%\.cloudflared`
//! (a `config.yml` or `cert.pem` there would turn it into a named tunnel).
//!
//! Quick-tunnel URLs are never used for `/submit` invite links (see
//! [`is_quick_tunnel_url`]); permanent named-tunnel invites are #134.

use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStatus {
    pub state: TunnelState,
    /// The live public base (`https://<name>.trycloudflare.com`), only while `public`.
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
    /// Private empty home + working directory for the child (`<data>/tunnel-home`).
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
    /// How often a published tunnel's child and `/ready` are checked.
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
    pub fn from_env(data_dir: &std::path::Path) -> Option<Self> {
        let on = std::env::var("RR_QUICK_TUNNEL").ok().is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "on" | "yes"));
        if !on {
            return None;
        }
        let bin = std::env::var_os("RR_CLOUDFLARED_BIN").filter(|b| !b.is_empty()).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("cloudflared"));
        Some(Self::new(bin, data_dir.join("tunnel-home")))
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
}

/// The hard port guard: the tunnel may only ever point at the bound guest
/// listener, never at the GM port. Checked before any process is spawned.
pub fn guard_target(target_port: u16, guest_port: u16, gm_port: u16) -> Result<(), TunnelError> {
    if guest_port == gm_port {
        return Err(TunnelError::SharedPort(gm_port));
    }
    if target_port == gm_port {
        return Err(TunnelError::GmPort { target: target_port, guest: guest_port });
    }
    if target_port != guest_port || target_port == 0 {
        return Err(TunnelError::NotGuestPort { target: target_port, guest: guest_port });
    }
    Ok(())
}

/// `<name>.trycloudflare.com` (one label, lowercase letters, digits, `-`).
pub fn is_quick_tunnel_host(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    host.strip_suffix(".trycloudflare.com")
        .is_some_and(|label| !label.is_empty() && label.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
        || host == "trycloudflare.com"
}

/// A URL (or bare host) on `trycloudflare.com`: never an invite base.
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

/// One HTTP GET for the self-probe: `(status, body)`.
pub type ProbeFuture = Pin<Box<dyn Future<Output = Result<(u16, String), String>> + Send>>;

/// How the supervisor reaches the public URL. Production: real HTTPS
/// ([`Prober::https`]); tests map the fake `trycloudflare.com` host to the
/// fake cloudflared's local edge proxy.
#[derive(Clone)]
pub struct Prober(Arc<dyn Fn(String) -> ProbeFuture + Send + Sync>);

impl Prober {
    pub fn new(f: impl Fn(String) -> ProbeFuture + Send + Sync + 'static) -> Self {
        Self(Arc::new(f))
    }

    /// GETs over HTTPS (rustls, OS roots), no redirects, no proxy.
    pub fn https() -> Self {
        let client = http_client(Duration::from_secs(10));
        Self::new(move |url| {
            let client = client.clone();
            Box::pin(async move { get(&client, &url).await })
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
    let body = res.text().await.unwrap_or_default();
    Ok((status, body))
}

/// The self-probe: the public URL must reach the GUEST listener (health
/// `submit-only`, `/play` with the room code when the SPA is served) and
/// must not reach the GM API (`/api/gm/*` is 404). Returns why it failed.
pub async fn self_probe(prober: &Prober, base: &str, room_code: &str, serves_play: bool) -> Result<(), String> {
    let (status, body) = prober.get(format!("{base}/api/health")).await?;
    let mode = serde_json::from_str::<serde_json::Value>(&body).ok().and_then(|v| v.get("mode").and_then(|m| m.as_str()).map(str::to_string));
    if status != 200 || mode.as_deref() != Some("submit-only") {
        return Err(format!("public /api/health answered {status} mode {mode:?}, not the guest listener"));
    }
    for path in ["/api/gm/state", "/api/gm/overview"] {
        let (status, _) = prober.get(format!("{base}{path}")).await?;
        if status != 404 {
            return Err(format!("DANGER: public {path} answered {status}, not 404"));
        }
    }
    if serves_play {
        let (status, _) = prober.get(format!("{base}/play?room={room_code}")).await?;
        if status != 200 {
            return Err(format!("public /play answered {status}, not 200"));
        }
    }
    Ok(())
}

/// The supervised quick tunnel. Dropping it (or [`Self::shutdown`]) stops the
/// loop and kills the cloudflared child.
pub struct TunnelSupervisor {
    stop: watch::Sender<bool>,
    task: Option<JoinHandle<()>>,
}

impl TunnelSupervisor {
    /// Checks the port guard, then starts supervising. `guest` is the bound
    /// guest listener address, `gm_port` the bound GM listener port.
    pub fn start(state: AppState, config: QuickTunnelConfig, guest: SocketAddr, gm_port: u16, prober: Prober) -> Result<Self, TunnelError> {
        guard_target(guest.port(), guest.port(), gm_port)?;
        let (stop, stop_rx) = watch::channel(false);
        set_status(&state, TunnelStatus::connecting("starting the public link", 0));
        let task = tokio::spawn(supervise(state, config, guest, gm_port, prober, stop_rx));
        Ok(Self { stop, task: Some(task) })
    }

    /// Stops the loop, kills the child and waits for it to exit.
    pub async fn shutdown(mut self) {
        let _ = self.stop.send(true);
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}

impl Drop for TunnelSupervisor {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
        if let Some(task) = self.task.take() {
            // Dropping the task's future drops the Child: kill_on_drop.
            task.abort();
        }
    }
}

/// The URL cloudflared should forward to: the guest listener's own address
/// (loopback when it is bound to all interfaces). The port passed the guard.
fn target_url(guest: SocketAddr) -> String {
    let ip = if guest.ip().is_unspecified() { IpAddr::V4(Ipv4Addr::LOCALHOST) } else { guest.ip() };
    format!("http://{}", SocketAddr::new(ip, guest.port()))
}

fn free_local_port() -> std::io::Result<u16> {
    Ok(std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?.port())
}

/// Variables the child keeps (everything else, including any `TUNNEL_*`
/// token or origin-cert setting, is cleared).
const KEEP_ENV: &[&str] = &["PATH", "SystemRoot", "SYSTEMROOT", "windir", "TEMP", "TMP", "PATHEXT", "LANG"];

struct Running {
    child: Child,
    metrics: SocketAddr,
    log_url: watch::Receiver<Option<String>>,
}

/// Spawns cloudflared at the guest listener. The guard runs again here, so
/// no code path reaches `Command::spawn` with the GM port.
fn spawn(config: &QuickTunnelConfig, guest: SocketAddr, gm_port: u16) -> Result<Running, String> {
    guard_target(guest.port(), guest.port(), gm_port).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&config.home).map_err(|e| format!("tunnel home {:?}: {e}", config.home))?;
    let metrics = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), free_local_port().map_err(|e| e.to_string())?);
    let mut cmd = Command::new(&config.bin);
    cmd.arg("tunnel")
        .arg("--no-autoupdate")
        .arg("--metrics")
        .arg(metrics.to_string())
        .arg("--url")
        .arg(target_url(guest))
        .env_clear()
        .current_dir(&config.home)
        .env("HOME", &config.home)
        .env("USERPROFILE", &config.home)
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
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                tracing::trace!(target: "cloudflared", "{line}");
                if url_tx.borrow().is_none() {
                    if let Some(url) = find_quick_tunnel_url(&line) {
                        let _ = url_tx.send(Some(url));
                    }
                }
            }
        });
    }
    Ok(Running { child, metrics, log_url })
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

async fn probe_until(state: &AppState, run: &mut Running, prober: &Prober, base: &str, t: &TunnelTimings, stop: &watch::Receiver<bool>) -> Result<(), String> {
    let deadline = Instant::now() + t.probe;
    let serves_play = state.config.web_dist.is_some();
    loop {
        if *stop.borrow() {
            return Err("stopping".into());
        }
        if let Some(why) = exited(&mut run.child) {
            return Err(why);
        }
        let last = match timeout(t.probe.max(Duration::from_secs(1)), self_probe(prober, base, &state.join.code(), serves_play)).await {
            Ok(r) => r,
            Err(_) => Err("self-probe timed out".into()),
        };
        match last {
            Ok(()) => return Ok(()),
            // A guest/GM mix-up is never retried into a publish.
            Err(e) if e.starts_with("DANGER") => return Err(e),
            Err(e) if Instant::now() >= deadline => return Err(e),
            Err(_) => sleep(t.probe_every).await,
        }
    }
}

/// While published: returns why the link went down (child exit, or `/ready`
/// failing twice in a row), or `None` when asked to stop.
async fn watch_live(run: &mut Running, client: &reqwest::Client, every: Duration, stop: &mut watch::Receiver<bool>) -> Option<String> {
    let mut misses = 0;
    loop {
        tokio::select! {
            _ = stop.changed() => return None,
            status = run.child.wait() => return Some(match status {
                Ok(s) => format!("cloudflared exited ({s})"),
                Err(e) => format!("cloudflared lost ({e})"),
            }),
            _ = sleep(every) => {
                if ready_now(run, client).await {
                    misses = 0;
                } else {
                    misses += 1;
                    if misses >= 2 {
                        return Some("cloudflared lost its connection to Cloudflare".into());
                    }
                }
            }
        }
        if *stop.borrow() {
            return None;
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
        let down = match spawn(&config, guest, gm_port) {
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
                        set_status(&state, TunnelStatus { state: TunnelState::Public, public_url: Some(base), detail: None, launches });
                        republish(&state).await;
                        backoff = t.backoff_min;
                        watch_live(&mut run, &client, t.watch_every, &mut stop).await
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

    #[test]
    fn the_guard_refuses_the_gm_port_and_anything_but_the_guest_port() {
        assert_eq!(guard_target(3001, 3002, 3001), Err(TunnelError::GmPort { target: 3001, guest: 3002 }));
        assert_eq!(guard_target(8080, 3002, 3001), Err(TunnelError::NotGuestPort { target: 8080, guest: 3002 }));
        assert_eq!(guard_target(0, 0, 3001), Err(TunnelError::NotGuestPort { target: 0, guest: 0 }));
        assert_eq!(guard_target(3001, 3001, 3001), Err(TunnelError::SharedPort(3001)));
        assert_eq!(guard_target(3002, 3002, 3001), Ok(()));
    }

    #[test]
    fn the_target_is_the_guest_listener_on_loopback() {
        assert_eq!(target_url("0.0.0.0:3002".parse().unwrap()), "http://127.0.0.1:3002");
        assert_eq!(target_url("127.0.0.1:3002".parse().unwrap()), "http://127.0.0.1:3002");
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
