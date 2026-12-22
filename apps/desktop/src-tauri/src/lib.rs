//! Desktop shell plumbing for Rewind Rumble: binds the two listeners (with a
//! clean fallback when a port is taken), resolves bundled-vs-repo resources and
//! a writable, exclusively locked data dir, then serves `rewind_rumble_server`
//! in-process with graceful shutdown. Kept free of Tauri types so every piece
//! is unit-testable without a window.

use std::cell::RefCell;
use std::fs::File;
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener as StdListener};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use rewind_rumble_server::{gm_app, submit_app, AppState, Config};
use socket2::{Domain, Protocol, Socket, Type};
use tokio::sync::watch;

pub mod app;

pub const DEFAULT_GM_BIND: &str = "0.0.0.0:3001";
pub const DEFAULT_SUBMIT_BIND: &str = "127.0.0.1:3002";

/// Directory (inside Tauri's resource dir) holding the bundled `apps/web/dist`.
pub const WEB_DIST_RESOURCE: &str = "web-dist";
/// Directory (inside Tauri's resource dir) holding the bundled `content/demo`.
pub const DEMO_RESOURCE: &str = "demo";
/// Held with an exclusive OS lock for as long as a server uses the data dir.
pub const DATA_LOCK_FILE: &str = ".rewind-rumble.lock";
/// How long [`EmbeddedServer::stop`] lets in-flight requests finish.
pub const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);
/// After the grace period, how long runtime shutdown may wait on blocking work.
const RUNTIME_KILL_WAIT: Duration = Duration::from_secs(2);

const FALLBACK_ATTEMPTS: usize = 16;

/// Requested vs actually bound address of both listeners.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ListenPorts {
    pub gm_want: SocketAddr,
    pub gm_addr: SocketAddr,
    pub submit_want: SocketAddr,
    pub submit_addr: SocketAddr,
}

/// Both listeners, already bound and non-blocking, ready for Tokio.
#[derive(Debug)]
pub struct BoundListeners {
    pub gm: StdListener,
    pub submit: StdListener,
    pub gm_addr: SocketAddr,
    pub submit_addr: SocketAddr,
    pub gm_want: SocketAddr,
    pub submit_want: SocketAddr,
}

impl BoundListeners {
    pub fn ports(&self) -> ListenPorts {
        ListenPorts {
            gm_want: self.gm_want,
            gm_addr: self.gm_addr,
            submit_want: self.submit_want,
            submit_addr: self.submit_addr,
        }
    }
}

/// Reads `var` as `host:port`, falling back to `default`.
pub fn bind_addr_from_env(var: &str, default: &str) -> Result<SocketAddr, String> {
    let raw = std::env::var(var).unwrap_or_else(|_| default.to_string());
    raw.trim()
        .parse()
        .map_err(|e| format!("{var}={raw:?} is not a valid host:port ({e})"))
}

/// A listening socket nobody else can shadow: `SO_EXCLUSIVEADDRUSE` on Windows
/// (where a later `127.0.0.1:N` bind would otherwise steal loopback traffic
/// from our `0.0.0.0:N`), the usual `SO_REUSEADDR` elsewhere.
fn bind_exclusive(addr: SocketAddr) -> io::Result<StdListener> {
    let sock = Socket::new(Domain::for_address(addr), Type::STREAM, Some(Protocol::TCP))?;
    #[cfg(windows)]
    set_exclusive_addr_use(&sock)?;
    #[cfg(not(windows))]
    sock.set_reuse_address(true)?;
    sock.bind(&addr.into())?;
    sock.listen(1024)?;
    Ok(sock.into())
}

#[cfg(windows)]
fn set_exclusive_addr_use(sock: &Socket) -> io::Result<()> {
    use std::os::windows::io::AsRawSocket;
    use windows_sys::Win32::Networking::WinSock::{setsockopt, SOL_SOCKET, SO_EXCLUSIVEADDRUSE};
    let on: i32 = 1;
    // SAFETY: `sock` owns a live socket handle and `optval` points at an i32 of the stated length.
    let rc = unsafe {
        setsockopt(
            sock.as_raw_socket() as _,
            SOL_SOCKET,
            SO_EXCLUSIVEADDRUSE,
            (&on as *const i32).cast(),
            std::mem::size_of::<i32>() as i32,
        )
    };
    if rc == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

/// The loopback address a wildcard bind also answers on (the WebView's target).
fn loopback_twin(addr: SocketAddr) -> Option<SocketAddr> {
    match addr.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => Some(SocketAddr::new(Ipv4Addr::LOCALHOST.into(), addr.port())),
        IpAddr::V6(ip) if ip.is_unspecified() => Some(SocketAddr::new(Ipv6Addr::LOCALHOST.into(), addr.port())),
        _ => None,
    }
}

fn is_conflict(e: &io::Error) -> bool {
    matches!(e.kind(), io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied)
}

/// Binds `addr`, first proving its loopback twin is free so a wildcard bind
/// never coexists with another process's loopback listener on the same port.
fn bind_checked(addr: SocketAddr) -> io::Result<StdListener> {
    if let Some(lo) = loopback_twin(addr).filter(|a| a.port() != 0) {
        match bind_exclusive(lo) {
            Ok(probe) => drop(probe),
            Err(e) if is_conflict(&e) => return Err(e),
            // No loopback for this family (e.g. IPv6 disabled): nothing to shadow.
            Err(_) => {}
        }
    }
    bind_exclusive(addr)
}

/// An OS-assigned port on `ip`; for wildcards, one whose loopback twin is free too.
fn bind_ephemeral(ip: IpAddr) -> io::Result<StdListener> {
    let any = SocketAddr::new(ip, 0);
    let Some(lo) = loopback_twin(any) else {
        return bind_exclusive(any);
    };
    let mut last = None;
    for _ in 0..FALLBACK_ATTEMPTS {
        let port = match bind_exclusive(lo) {
            Ok(probe) => probe.local_addr()?.port(),
            Err(_) => return bind_exclusive(any),
        };
        match bind_checked(SocketAddr::new(ip, port)) {
            Ok(l) => return Ok(l),
            Err(e) if is_conflict(&e) => last = Some(e),
            Err(e) => return Err(e),
        }
    }
    Err(last.unwrap_or_else(|| io::Error::new(io::ErrorKind::AddrInUse, "no free port")))
}

/// Binds `want`; if that port (or, for a wildcard, its loopback twin) is busy,
/// binds the same IP on a free OS-assigned port.
pub fn bind_with_fallback(want: SocketAddr) -> io::Result<StdListener> {
    if want.port() != 0 {
        match bind_checked(want) {
            Ok(l) => return Ok(l),
            Err(e) if is_conflict(&e) => {
                tracing::warn!("{want} is busy ({e}); falling back to an ephemeral port");
            }
            Err(e) => return Err(e),
        }
    }
    bind_ephemeral(want.ip())
}

/// Binds GM first, then submit, guaranteeing the two never share a port.
pub fn bind_listeners(gm_want: SocketAddr, submit_want: SocketAddr) -> io::Result<BoundListeners> {
    let gm = bind_with_fallback(gm_want)?;
    let gm_addr = gm.local_addr()?;
    let mut submit = if submit_want.port() != 0 && submit_want.port() == gm_addr.port() {
        bind_ephemeral(submit_want.ip())?
    } else {
        bind_with_fallback(submit_want)?
    };
    if submit.local_addr()?.port() == gm_addr.port() {
        submit = bind_ephemeral(submit_want.ip())?;
    }
    let submit_addr = submit.local_addr()?;
    gm.set_nonblocking(true)?;
    submit.set_nonblocking(true)?;
    Ok(BoundListeners {
        gm,
        submit,
        gm_addr,
        submit_addr,
        gm_want,
        submit_want,
    })
}

/// Where the server's static app and demo pack come from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resources {
    pub web_dist: PathBuf,
    pub demo_path: PathBuf,
}

/// The repo root when running from a source checkout (`cargo run`, `tauri dev`).
pub fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn is_web_dist(dir: &Path) -> bool {
    dir.join("index.html").is_file()
}

/// Prefers the bundled copy inside `resource_dir`, then the repo checkout.
/// `RR_WEB_DIST` / `RR_DEMO_PATH` (passed as `*_override`) win over both. A
/// web build without `index.html` is a startup error, never a 404 window.
pub fn resolve_resources(
    resource_dir: Option<&Path>,
    repo_root: &Path,
    web_dist_override: Option<PathBuf>,
    demo_override: Option<PathBuf>,
) -> Result<Resources, String> {
    let web_dist = match web_dist_override {
        Some(dir) if !dir.is_dir() => return Err(format!("RR_WEB_DIST={dir:?} does not exist or is not a folder")),
        Some(dir) if !is_web_dist(&dir) => return Err(format!("RR_WEB_DIST={dir:?} has no index.html")),
        Some(dir) => dir,
        None => resource_dir
            .map(|r| r.join(WEB_DIST_RESOURCE))
            .into_iter()
            .chain(std::iter::once(repo_root.join("apps/web/dist")))
            .find(|d| is_web_dist(d))
            .ok_or("web app build not found (run `pnpm --filter @rewind-rumble/web build`)")?,
    };
    let demo_path = demo_override.unwrap_or_else(|| {
        let bundled = resource_dir.map(|r| r.join(DEMO_RESOURCE).join("family.json"));
        let repo = repo_root.join("content/demo/family.json");
        bundled.filter(|p| p.is_file()).unwrap_or(repo)
    });
    Ok(Resources { web_dist, demo_path })
}

/// `RR_DATA_DIR` if set, else `<app_data_dir>/local`; created if missing so an
/// installed app never writes into its (read-only) bundle.
pub fn resolve_data_dir(env_override: Option<PathBuf>, app_data_dir: Option<&Path>) -> io::Result<PathBuf> {
    let dir = match (env_override, app_data_dir) {
        (Some(d), _) => d,
        (None, Some(base)) => base.join("local"),
        (None, None) => {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "no app data dir available; set RR_DATA_DIR",
            ))
        }
    };
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Exclusive OS lock on `<data_dir>/.rewind-rumble.lock`; released on drop.
#[derive(Debug)]
pub struct DataDirLock {
    _file: File,
}

impl DataDirLock {
    pub fn acquire(data_dir: &Path) -> Result<Self, String> {
        let path = data_dir.join(DATA_LOCK_FILE);
        let file = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&path)
            .map_err(|e| format!("could not open lock file {path:?}: {e}"))?;
        match file.try_lock() {
            Ok(()) => Ok(Self { _file: file }),
            Err(std::fs::TryLockError::WouldBlock) => Err(format!(
                "Another Rewind Rumble instance is already using this data folder ({}). \
                 Close it, or set RR_DATA_DIR to a different folder.",
                data_dir.display()
            )),
            Err(std::fs::TryLockError::Error(e)) => Err(format!("could not lock data folder {data_dir:?}: {e}")),
        }
    }
}

/// `http://<host>:<port>` this machine can load for a listener bound to
/// `addr`: wildcards map to their loopback, IPv6 hosts are bracketed.
pub fn local_base_url(addr: SocketAddr) -> String {
    let host = match addr.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => Ipv4Addr::LOCALHOST.to_string(),
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) if ip.is_unspecified() => format!("[{}]", Ipv6Addr::LOCALHOST),
        IpAddr::V6(ip) => format!("[{ip}]"),
    };
    format!("http://{host}:{}", addr.port())
}

/// This machine's address on the outbound interface for `target`'s family.
/// Connecting a UDP socket sends no packets; it only consults the route table.
fn outbound_ip(bind: SocketAddr, target: SocketAddr) -> Option<IpAddr> {
    let s = std::net::UdpSocket::bind(bind).ok()?;
    s.connect(target).ok()?;
    Some(s.local_addr().ok()?.ip())
}

/// A LAN address other devices can dial without a zone id.
fn is_dialable(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => !v4.is_unspecified() && !v4.is_loopback() && !v4.is_link_local(),
        IpAddr::V6(v6) => !v6.is_unspecified() && !v6.is_loopback() && !v6.is_unicast_link_local(),
    }
}

/// `http://<host>:<port>` other devices use to reach a listener bound to
/// `addr`. A wildcard is resolved within its OWN family (an `[::]` socket is
/// IPv6-only on Windows, so an IPv4 URL would not reach it), falling back to
/// that family's loopback; specific addresses are used as-is.
pub fn desktop_lan_base(addr: SocketAddr) -> String {
    let ip = match addr.ip() {
        IpAddr::V4(v4) if v4.is_unspecified() => {
            outbound_ip(SocketAddr::from(([0, 0, 0, 0], 0)), SocketAddr::from(([192, 168, 0, 1], 9)))
                .filter(is_dialable)
                .unwrap_or(Ipv4Addr::LOCALHOST.into())
        }
        IpAddr::V6(v6) if v6.is_unspecified() => outbound_ip(
            SocketAddr::new(Ipv6Addr::UNSPECIFIED.into(), 0),
            SocketAddr::new(Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1).into(), 9),
        )
        .filter(|ip| ip.is_ipv6() && is_dialable(ip))
        .unwrap_or(Ipv6Addr::LOCALHOST.into()),
        ip => ip,
    };
    // `SocketAddr::new` drops any zone id and brackets IPv6 hosts.
    format!("http://{}", SocketAddr::new(ip, addr.port()))
}

/// Replaces an explicit `:from` port in `url`'s authority with `:to`. `None`
/// when the URL carries no explicit `:from`.
pub fn rewrite_url_port(url: &str, from: u16, to: u16) -> Option<String> {
    let auth_start = url.find("://")? + 3;
    let rest = &url[auth_start..];
    let auth_len = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let auth = &rest[..auth_len];
    let colon = auth.rfind(':')?;
    let port: u16 = auth[colon + 1..].parse().ok()?;
    if port != from {
        return None;
    }
    Some(format!("{}{}:{to}{}", &url[..auth_start], &auth[..colon], &rest[auth_len..]))
}

/// An explicitly configured URL keeps tracking its listener after a port fallback.
fn follow_port(url: &str, want: SocketAddr, got: SocketAddr) -> String {
    if want.port() == 0 || want.port() == got.port() {
        return url.to_string();
    }
    rewrite_url_port(url, want.port(), got.port()).unwrap_or_else(|| url.to_string())
}

/// `(lan_app_base_url, lan_submit_base_url)` from the env overrides and the
/// ACTUAL bound ports. With a loopback-only submit listener next to a LAN-wide
/// GM listener (the desktop default), Wi-Fi invite links use the GM listener,
/// which also serves `/submit` and `/api/submit/*`; the submit port stays
/// loopback-only for an optional tunnel.
pub fn lan_base_urls(ports: ListenPorts, app_env: Option<&str>, submit_env: Option<&str>) -> (String, String) {
    let set = |v: Option<&str>| v.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let app = match set(app_env) {
        Some(u) => follow_port(&u, ports.gm_want, ports.gm_addr),
        None => desktop_lan_base(ports.gm_addr),
    };
    let app = app.trim_end_matches('/').to_string();
    let submit = match set(submit_env) {
        Some(u) => follow_port(&u, ports.submit_want, ports.submit_addr),
        None if ports.submit_addr.ip().is_loopback() && ports.gm_addr.ip().is_unspecified() => app.clone(),
        None => desktop_lan_base(ports.submit_addr),
    };
    let submit = submit.trim_end_matches('/').to_string();
    (app, submit)
}

/// Builds the server config from the ACTUAL bound addresses so the QR join URL
/// and `/submit` links always carry the real ports.
pub fn build_config(ports: ListenPorts, data_dir: PathBuf, res: Resources) -> Config {
    build_config_on(Config::from_env(ports.gm_addr, ports.submit_addr), ports, data_dir, res)
}

/// [`build_config`] on top of `c` (the environment's config).
fn build_config_on(mut c: Config, ports: ListenPorts, data_dir: PathBuf, res: Resources) -> Config {
    c.data_dir = data_dir;
    // #133: `RR_QUICK_TUNNEL`'s run directories follow the app's data dir,
    // never the default `content/local` under the working directory.
    if let Some(q) = &mut c.quick_tunnel {
        q.home = rewind_rumble_server::tunnel::QuickTunnelConfig::home_in(&c.data_dir);
    }
    c.web_dist = Some(res.web_dist);
    c.demo_path = res.demo_path;
    let app_env = std::env::var("RR_LAN_APP_BASE_URL").ok();
    let submit_env = std::env::var("RR_LAN_SUBMIT_BASE_URL").ok();
    (c.lan_app_base_url, c.lan_submit_base_url) = lan_base_urls(ports, app_env.as_deref(), submit_env.as_deref());
    c
}

/// How [`EmbeddedServer::stop`] ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopOutcome {
    /// Both listeners closed and every in-flight request finished.
    Drained,
    /// The grace period ran out; remaining connections were dropped.
    Aborted,
    AlreadyStopped,
}

thread_local! {
    /// The data-dir lock as seen by one server-runtime thread.
    static RUNTIME_THREAD_LOCK: RefCell<Option<Arc<DataDirLock>>> = const { RefCell::new(None) };
}

/// The server's own runtime, its serve task and the data-dir lock. Kept
/// together so the lock can only be released after the runtime is gone.
struct Running {
    rt: tokio::runtime::Runtime,
    task: tokio::task::JoinHandle<io::Result<()>>,
    /// Besides this handle, every live thread of `rt` (async workers and the
    /// blocking pool alike) holds a clone from start to exit.
    lock: Arc<DataDirLock>,
    /// How long runtime shutdown waits on threads stuck in blocking work.
    kill_wait: Duration,
}

impl Running {
    /// Waits up to `grace` for the graceful drain, then shuts the runtime
    /// down. That drops EVERY task on it (Axum's per-connection tasks and
    /// upgraded sockets included, not just the outer serve future), closing
    /// their sockets; only then is our lock handle dropped. A thread that
    /// outlives `kill_wait` (a handler stuck in synchronous code, or a
    /// `spawn_blocking` job such as an upload scrub) still holds its own
    /// clone, so the OS lock stays taken until that thread actually exits and
    /// can no longer touch the data dir. Must run off any async context.
    fn finish(self, grace: Duration) -> StopOutcome {
        let Running {
            rt,
            mut task,
            lock,
            kill_wait,
        } = self;
        let drained = rt.block_on(async { tokio::time::timeout(grace, &mut task).await.is_ok() });
        rt.shutdown_timeout(kill_wait);
        drop(lock);
        if drained {
            StopOutcome::Drained
        } else {
            StopOutcome::Aborted
        }
    }
}

/// A running embedded server on its own Tokio runtime. Dropping it starts a
/// graceful shutdown in the background without waiting; call [`stop`] to wait
/// for the drain.
///
/// [`stop`]: EmbeddedServer::stop
pub struct EmbeddedServer {
    pub gm_addr: SocketAddr,
    pub submit_addr: SocketAddr,
    pub data_dir: PathBuf,
    pub lan_app_base_url: String,
    pub lan_submit_base_url: String,
    shutdown: watch::Sender<bool>,
    running: Option<Running>,
}

impl EmbeddedServer {
    /// Local URL the desktop windows load (loopback for wildcard binds).
    pub fn local_url(&self, path: &str) -> String {
        format!("{}{path}", local_base_url(self.gm_addr))
    }

    pub fn is_running(&self) -> bool {
        self.running.as_ref().is_some_and(|r| !r.task.is_finished())
    }

    /// Stops accepting, drains in-flight requests for up to [`SHUTDOWN_GRACE`],
    /// then terminates whatever is left and releases the ports and the
    /// data-dir lock.
    pub fn stop(&mut self) -> StopOutcome {
        self.stop_within(SHUTDOWN_GRACE)
    }

    /// Like [`stop`](Self::stop) with a custom grace period. On `Aborted`,
    /// every remaining connection has already been severed when this returns.
    pub fn stop_within(&mut self, grace: Duration) -> StopOutcome {
        let Some(running) = self.running.take() else {
            return StopOutcome::AlreadyStopped;
        };
        let _ = self.shutdown.send(true);
        // A plain thread: callers may be inside an async runtime, where
        // blocking on or shutting down a runtime would panic.
        std::thread::spawn(move || running.finish(grace))
            .join()
            .unwrap_or(StopOutcome::Aborted)
    }
}

impl Drop for EmbeddedServer {
    fn drop(&mut self) {
        if let Some(running) = self.running.take() {
            let _ = self.shutdown.send(true);
            std::thread::spawn(move || running.finish(SHUTDOWN_GRACE));
        }
    }
}

async fn serve_until_shutdown(
    gm_router: Router,
    submit_router: Router,
    gm: tokio::net::TcpListener,
    submit: tokio::net::TcpListener,
    tunnel_state: Option<AppState>,
    shutdown: watch::Receiver<bool>,
) -> io::Result<()> {
    // #133: `RR_QUICK_TUNNEL=1` runs the same supervised quick tunnel as the
    // CLI server, aimed at the bound guest listener. Dropped with this future
    // (an aborted stop) it still kills cloudflared.
    let tunnel = match &tunnel_state {
        Some(state) => rewind_rumble_server::start_quick_tunnel(state, gm.local_addr()?, submit.local_addr()?)?,
        None => None,
    };
    // Resolves on `stop()` or when the sender is dropped.
    let signal = |mut rx: watch::Receiver<bool>| async move {
        let _ = rx.wait_for(|stop| *stop).await;
    };
    let gm_srv = axum::serve(gm, gm_router.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(signal(shutdown.clone()));
    let submit_srv = axum::serve(
        submit,
        submit_router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(signal(shutdown));
    let r = tokio::try_join!(async { gm_srv.await }, async { submit_srv.await }).map(|_| ());
    if let Some(tunnel) = tunnel {
        tunnel.shutdown().await;
    }
    if let Err(e) = &r {
        tracing::error!("embedded server stopped: {e}");
    }
    r
}

/// Locks the data dir, opens the store and spawns the server on a dedicated
/// runtime owned by the returned [`EmbeddedServer`], so an aborted stop can
/// tear down every connection before the lock is released. `_rt` is the
/// caller's runtime; nothing is spawned on it (kept for API stability).
/// Listeners are already bound when this returns, so the GM URL is
/// immediately loadable.
pub fn start_embedded_server(
    _rt: &tokio::runtime::Handle,
    listeners: BoundListeners,
    config: Config,
) -> Result<EmbeddedServer, String> {
    let data_dir = config.data_dir.clone();
    let lock = DataDirLock::acquire(&data_dir)?;
    let lan_urls = (config.lan_app_base_url.clone(), config.lan_submit_base_url.clone());
    let state = AppState::new(config).map_err(|e| format!("could not open data dir {data_dir:?}: {e}"))?;
    spawn_server(
        lock,
        data_dir,
        lan_urls,
        listeners,
        gm_app(state.clone()),
        submit_app(state.clone()),
        Some(state),
    )
}

/// Serves `gm_router`/`submit_router` on a dedicated runtime whose every
/// thread pins `lock` for its whole life (see [`Running::finish`]). With
/// `tunnel_state`, its quick tunnel (if enabled) runs on that runtime too.
fn spawn_server(
    lock: DataDirLock,
    data_dir: PathBuf,
    (lan_app_base_url, lan_submit_base_url): (String, String),
    listeners: BoundListeners,
    gm_router: Router,
    submit_router: Router,
    tunnel_state: Option<AppState>,
) -> Result<EmbeddedServer, String> {
    let lock = Arc::new(lock);
    // Weak: the runtime's thread hooks must not themselves keep the lock
    // alive. A thread only ever starts while `Running` holds a strong ref.
    let weak = Arc::downgrade(&lock);
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_name("rr-embedded")
        .on_thread_start(move || {
            let held = weak.upgrade();
            RUNTIME_THREAD_LOCK.with(|slot| *slot.borrow_mut() = held);
        })
        // Explicit, not a TLS destructor: Tokio counts the thread as gone
        // right after this hook, before thread-locals are torn down.
        .on_thread_stop(|| drop(RUNTIME_THREAD_LOCK.with(|slot| slot.borrow_mut().take())))
        .build()
        .map_err(|e| format!("could not start server runtime: {e}"))?;
    let BoundListeners {
        gm,
        submit,
        gm_addr,
        submit_addr,
        ..
    } = listeners;
    let (gm, submit) = {
        let _guard = rt.enter();
        (
            tokio::net::TcpListener::from_std(gm).map_err(|e| e.to_string())?,
            tokio::net::TcpListener::from_std(submit).map_err(|e| e.to_string())?,
        )
    };
    let (shutdown, rx) = watch::channel(false);
    let task = rt.spawn(serve_until_shutdown(gm_router, submit_router, gm, submit, tunnel_state, rx));
    Ok(EmbeddedServer {
        gm_addr,
        submit_addr,
        data_dir,
        lan_app_base_url,
        lan_submit_base_url,
        shutdown,
        running: Some(Running {
            rt,
            task,
            lock,
            kill_wait: RUNTIME_KILL_WAIT,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn loopback(port: u16) -> SocketAddr {
        SocketAddr::from(([127, 0, 0, 1], port))
    }

    fn addr(s: &str) -> SocketAddr {
        s.parse().unwrap()
    }

    #[test]
    fn busy_default_port_falls_back_to_ephemeral() {
        let squatter = StdListener::bind(loopback(0)).unwrap();
        let busy = squatter.local_addr().unwrap();
        let l = bind_with_fallback(busy).unwrap();
        let got = l.local_addr().unwrap();
        assert_ne!(got.port(), busy.port());
        assert_ne!(got.port(), 0);
        assert_eq!(got.ip(), busy.ip());
    }

    #[test]
    fn wildcard_bind_never_shadows_a_foreign_loopback_listener() {
        let squatter = StdListener::bind(loopback(0)).unwrap();
        let busy = squatter.local_addr().unwrap().port();
        let l = bind_with_fallback(SocketAddr::from(([0, 0, 0, 0], busy))).unwrap();
        let got = l.local_addr().unwrap();
        assert!(got.ip().is_unspecified());
        assert_ne!(got.port(), busy, "0.0.0.0:{busy} must not coexist with 127.0.0.1:{busy}");
        assert_ne!(got.port(), 0);

        // The fallback port really is ours on loopback (what the WebView loads).
        let _c = std::net::TcpStream::connect(loopback(got.port())).unwrap();
        let (_, peer) = l.accept().unwrap();
        assert!(peer.ip().is_loopback());

        // Same through bind_listeners with the desktop defaults' shape.
        let b = bind_listeners(SocketAddr::from(([0, 0, 0, 0], busy)), loopback(0)).unwrap();
        assert_ne!(b.gm_addr.port(), busy);
        assert_eq!(b.gm_want.port(), busy);
    }

    #[test]
    fn ipv6_wildcard_checks_ipv6_loopback() {
        let Ok(squatter) = StdListener::bind(addr("[::1]:0")) else {
            eprintln!("IPv6 loopback unavailable; skipping");
            return;
        };
        let busy = squatter.local_addr().unwrap().port();
        let l = bind_with_fallback(SocketAddr::new(Ipv6Addr::UNSPECIFIED.into(), busy)).unwrap();
        assert_ne!(l.local_addr().unwrap().port(), busy);
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn our_wildcard_listener_cannot_be_shadowed_later() {
        let ours = bind_with_fallback(addr("0.0.0.0:0")).unwrap();
        let port = ours.local_addr().unwrap().port();
        // On Windows SO_EXCLUSIVEADDRUSE blocks this; elsewhere the OS already does.
        assert!(StdListener::bind(loopback(port)).is_err());
    }

    #[test]
    fn both_defaults_busy_still_yields_distinct_ports() {
        let gm_squat = StdListener::bind(loopback(0)).unwrap();
        let sub_squat = StdListener::bind(loopback(0)).unwrap();
        let b = bind_listeners(gm_squat.local_addr().unwrap(), sub_squat.local_addr().unwrap()).unwrap();
        assert_ne!(b.gm_addr.port(), gm_squat.local_addr().unwrap().port());
        assert_ne!(b.submit_addr.port(), sub_squat.local_addr().unwrap().port());
        assert_ne!(b.gm_addr.port(), b.submit_addr.port());
    }

    #[test]
    fn submit_requesting_gm_port_is_moved_off_it() {
        let gm_want = {
            let probe = StdListener::bind(loopback(0)).unwrap();
            probe.local_addr().unwrap()
        };
        let b = bind_listeners(gm_want, SocketAddr::from(([127, 0, 0, 1], gm_want.port()))).unwrap();
        assert_ne!(b.gm_addr.port(), b.submit_addr.port());
    }

    #[test]
    fn ephemeral_binds_are_distinct() {
        let b = bind_listeners(loopback(0), loopback(0)).unwrap();
        assert_ne!(b.gm_addr.port(), b.submit_addr.port());
    }

    #[test]
    fn invalid_env_bind_is_a_clear_error() {
        let var = "RR_DESKTOP_TEST_BAD_BIND";
        std::env::set_var(var, "not-an-addr");
        let err = bind_addr_from_env(var, DEFAULT_GM_BIND).unwrap_err();
        assert!(err.contains(var), "{err}");
        std::env::remove_var(var);
        assert_eq!(
            bind_addr_from_env(var, DEFAULT_GM_BIND).unwrap(),
            DEFAULT_GM_BIND.parse::<SocketAddr>().unwrap()
        );
    }

    #[test]
    fn local_base_url_follows_the_bound_ip() {
        assert_eq!(local_base_url(addr("[::1]:0")), "http://[::1]:0");
        assert_eq!(local_base_url(addr("[::]:0")), "http://[::1]:0");
        assert_eq!(local_base_url(addr("0.0.0.0:0")), "http://127.0.0.1:0");
        assert_eq!(local_base_url(addr("127.0.0.1:0")), "http://127.0.0.1:0");
        assert_eq!(local_base_url(addr("[::]:4100")), "http://[::1]:4100");
        assert_eq!(local_base_url(addr("192.168.1.7:3001")), "http://192.168.1.7:3001");
        assert_eq!(local_base_url(addr("[fe80::1]:3001")), "http://[fe80::1]:3001");
    }

    #[test]
    fn rewrite_url_port_only_touches_an_explicit_matching_port() {
        assert_eq!(
            rewrite_url_port("http://192.168.1.5:3001/x?y#z", 3001, 4100).as_deref(),
            Some("http://192.168.1.5:4100/x?y#z")
        );
        assert_eq!(rewrite_url_port("http://[::1]:3002", 3002, 9), Some("http://[::1]:9".into()));
        assert_eq!(rewrite_url_port("http://[::1]", 3002, 9), None);
        assert_eq!(rewrite_url_port("https://rr.example.com", 3002, 9), None);
        assert_eq!(rewrite_url_port("https://rr.example.com:8443/", 3002, 9), None);
        assert_eq!(rewrite_url_port("not a url", 3002, 9), None);
    }

    fn ports(gm_want: &str, gm: &str, sub_want: &str, sub: &str) -> ListenPorts {
        ListenPorts {
            gm_want: addr(gm_want),
            gm_addr: addr(gm),
            submit_want: addr(sub_want),
            submit_addr: addr(sub),
        }
    }

    #[test]
    fn lan_invites_use_the_gm_listener_when_submit_is_loopback_only() {
        let p = ports("0.0.0.0:3001", "0.0.0.0:3001", "127.0.0.1:3002", "127.0.0.1:3002");
        let (app, submit) = lan_base_urls(p, None, None);
        assert_eq!(submit, app);
        assert!(app.ends_with(":3001"), "{app}");
        assert!(!submit.ends_with(":3002"), "{submit}");

        // An explicit app URL is followed too; an explicit submit URL wins.
        let (app, submit) = lan_base_urls(p, Some("http://10.0.0.2:3001/"), None);
        assert_eq!((app.as_str(), submit.as_str()), ("http://10.0.0.2:3001", "http://10.0.0.2:3001"));
        let (_, submit) = lan_base_urls(p, None, Some("https://tunnel.example "));
        assert_eq!(submit, "https://tunnel.example");

        // A LAN-wide submit listener still advertises itself.
        let p = ports("0.0.0.0:3001", "0.0.0.0:3001", "0.0.0.0:3002", "0.0.0.0:3002");
        let (_, submit) = lan_base_urls(p, None, None);
        assert!(submit.ends_with(":3002"), "{submit}");
        // Loopback GM (no LAN at all) keeps submit on its own address.
        let p = ports("127.0.0.1:0", "127.0.0.1:5000", "127.0.0.1:0", "127.0.0.1:5001");
        assert_eq!(lan_base_urls(p, None, None), ("http://127.0.0.1:5000".into(), "http://127.0.0.1:5001".into()));
    }

    #[test]
    fn desktop_lan_base_stays_in_the_bound_family() {
        let v4 = desktop_lan_base(addr("0.0.0.0:3001"));
        let host: SocketAddr = v4.strip_prefix("http://").unwrap().parse().unwrap();
        assert!(host.is_ipv4() && !host.ip().is_unspecified() && host.port() == 3001, "{v4}");

        let v6 = desktop_lan_base(addr("[::]:3001"));
        let host: SocketAddr = v6.strip_prefix("http://").unwrap().parse().unwrap();
        assert!(host.is_ipv6() && !host.ip().is_unspecified() && host.port() == 3001, "{v6}");

        assert_eq!(desktop_lan_base(addr("192.168.1.7:3001")), "http://192.168.1.7:3001");
        assert_eq!(desktop_lan_base(addr("[2001:db8::7]:3001")), "http://[2001:db8::7]:3001");
        assert_eq!(desktop_lan_base(addr("127.0.0.1:5000")), "http://127.0.0.1:5000");
    }

    #[test]
    fn explicit_lan_urls_follow_a_port_fallback() {
        let p = ports("0.0.0.0:3001", "0.0.0.0:51001", "127.0.0.1:3002", "127.0.0.1:51002");
        let (app, submit) = lan_base_urls(p, Some("http://192.168.1.5:3001"), Some("http://192.168.1.5:3002/"));
        assert_eq!(app, "http://192.168.1.5:51001");
        assert_eq!(submit, "http://192.168.1.5:51002");
        // URLs on other ports (e.g. a tunnel) are left alone.
        let (_, submit) = lan_base_urls(p, None, Some("https://tunnel.example:8443"));
        assert_eq!(submit, "https://tunnel.example:8443");
    }

    fn write(p: &Path, body: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, body).unwrap();
    }

    #[test]
    fn bundled_resources_win_over_repo() {
        let res_dir = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        write(&res_dir.path().join("web-dist/index.html"), "bundled");
        write(&res_dir.path().join("demo/family.json"), "{}");
        write(&repo.path().join("apps/web/dist/index.html"), "repo");
        write(&repo.path().join("content/demo/family.json"), "{}");
        let r = resolve_resources(Some(res_dir.path()), repo.path(), None, None).unwrap();
        assert_eq!(r.web_dist, res_dir.path().join("web-dist"));
        assert_eq!(r.demo_path, res_dir.path().join("demo/family.json"));
    }

    #[test]
    fn repo_fallback_when_resource_dir_is_empty_or_missing() {
        let res_dir = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        write(&repo.path().join("apps/web/dist/index.html"), "repo");
        for rd in [Some(res_dir.path()), None] {
            let r = resolve_resources(rd, repo.path(), None, None).unwrap();
            assert_eq!(r.web_dist, repo.path().join("apps/web/dist"));
            assert_eq!(r.demo_path, repo.path().join("content/demo/family.json"));
        }
    }

    #[test]
    fn missing_or_empty_web_dist_is_a_startup_error() {
        let repo = tempfile::tempdir().unwrap();
        let err = resolve_resources(None, repo.path(), None, None).unwrap_err();
        assert!(err.contains("web app build not found"), "{err}");

        let missing = repo.path().join("nope");
        let err = resolve_resources(None, repo.path(), Some(missing), None).unwrap_err();
        assert!(err.contains("RR_WEB_DIST") && err.contains("does not exist"), "{err}");

        let empty = repo.path().join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        let err = resolve_resources(None, repo.path(), Some(empty), None).unwrap_err();
        assert!(err.contains("RR_WEB_DIST") && err.contains("index.html"), "{err}");

        // An explicit, valid override wins over a valid repo build.
        let custom = repo.path().join("custom");
        write(&custom.join("index.html"), "x");
        write(&repo.path().join("apps/web/dist/index.html"), "repo");
        let r = resolve_resources(None, repo.path(), Some(custom.clone()), Some("Y.json".into())).unwrap();
        assert_eq!(r.web_dist, custom);
        assert_eq!(r.demo_path, PathBuf::from("Y.json"));
    }

    #[test]
    fn data_dir_prefers_env_then_app_data_and_creates_it() {
        let base = tempfile::tempdir().unwrap();
        let d = resolve_data_dir(None, Some(base.path())).unwrap();
        assert_eq!(d, base.path().join("local"));
        assert!(d.is_dir());

        let custom = base.path().join("custom/nested");
        let d = resolve_data_dir(Some(custom.clone()), Some(base.path())).unwrap();
        assert_eq!(d, custom);
        assert!(custom.is_dir());

        assert!(resolve_data_dir(None, None).is_err());
    }

    #[test]
    fn real_repo_paths_resolve() {
        let demo = repo_root().join("content/demo/family.json");
        assert!(demo.is_file(), "{demo:?}");
    }

    async fn get(addr: SocketAddr, path: &str) -> (u16, String) {
        get_at(loopback(addr.port()), path).await
    }

    async fn get_at(target: SocketAddr, path: &str) -> (u16, String) {
        let mut s = tokio::net::TcpStream::connect(target).await.unwrap();
        let req = format!("GET {path} HTTP/1.1\r\nHost: {target}\r\nConnection: close\r\n\r\n");
        s.write_all(req.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        s.read_to_end(&mut buf).await.unwrap();
        let text = String::from_utf8_lossy(&buf).into_owned();
        let status = text.split_whitespace().nth(1).unwrap().parse().unwrap();
        (status, text)
    }

    /// A fake web build (`index.html` + optional `extra` files) and a config for it.
    fn test_setup(data_dir: &Path, dist: &Path, extra: &[(&str, Vec<u8>)]) -> (BoundListeners, Config) {
        test_setup_on(data_dir, dist, extra, loopback(0), loopback(0))
    }

    fn test_setup_on(
        data_dir: &Path,
        dist: &Path,
        extra: &[(&str, Vec<u8>)],
        gm: SocketAddr,
        submit: SocketAddr,
    ) -> (BoundListeners, Config) {
        write(&dist.join("index.html"), "<!doctype html><title>RR desktop test</title>");
        for (name, body) in extra {
            std::fs::write(dist.join(name), body).unwrap();
        }
        let res = resolve_resources(
            None,
            Path::new("/nonexistent"),
            Some(dist.to_path_buf()),
            Some(repo_root().join("content/demo/family.json")),
        )
        .unwrap();
        let listeners = bind_listeners(gm, submit).unwrap();
        let config = build_config(listeners.ports(), data_dir.to_path_buf(), res);
        (listeners, config)
    }

    /// #133 round 2 (Opus): with `RR_QUICK_TUNNEL=1` the tunnel's run
    /// directories live under the app's data dir, never under the process's
    /// working directory (`<cwd>\content\local` under Program Files).
    #[test]
    fn the_quick_tunnel_home_sits_under_the_app_data_dir() {
        let tmp = tempfile::tempdir().unwrap();
        let data_dir = resolve_data_dir(None, Some(tmp.path())).unwrap();
        let dist = tmp.path().join("dist");
        write(&dist.join("index.html"), "<!doctype html>");
        let res = resolve_resources(None, Path::new("/nonexistent"), Some(dist), Some(repo_root().join("content/demo/family.json"))).unwrap();
        let listeners = bind_listeners(loopback(0), loopback(0)).unwrap();
        // What `Config::from_env` builds with RR_QUICK_TUNNEL=1 and no RR_DATA_DIR.
        let mut env = Config::new("content/local");
        env.quick_tunnel = Some(rewind_rumble_server::tunnel::QuickTunnelConfig::new("cloudflared", Path::new("content/local").join("tunnel-home")));
        let c = build_config_on(env, listeners.ports(), data_dir.clone(), res);
        assert_eq!(c.data_dir, data_dir);
        let home = &c.quick_tunnel.as_ref().expect("still enabled").home;
        assert!(home.starts_with(&c.data_dir), "{home:?} is not under {:?}", c.data_dir);
        assert_eq!(home, &data_dir.join("tunnel-home"));
    }

    #[test]
    fn embedded_server_boots_serves_spa_and_keeps_ports_isolated() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let data_dir = resolve_data_dir(None, Some(tmp.path())).unwrap();
        let (listeners, config) = test_setup(&data_dir, &tmp.path().join("dist"), &[]);
        let (gm_addr, submit_addr) = (listeners.gm_addr, listeners.submit_addr);
        assert!(config.lan_app_base_url.ends_with(&format!(":{}", gm_addr.port())));
        assert!(config.lan_submit_base_url.ends_with(&format!(":{}", submit_addr.port())));

        let mut server = start_embedded_server(rt.handle(), listeners, config).unwrap();
        assert_eq!(server.data_dir, data_dir);
        assert_eq!(server.local_url("/gm/studio"), format!("http://127.0.0.1:{}/gm/studio", gm_addr.port()));

        rt.block_on(async {
            let (st, body) = get(gm_addr, "/api/health").await;
            assert_eq!(st, 200, "{body}");
            assert!(body.contains("\"gm\""), "{body}");
            let (st, body) = get(submit_addr, "/api/health").await;
            assert_eq!(st, 200, "{body}");
            assert!(body.contains("submit-only"), "{body}");

            // Two-port isolation: GM API is absent from the submit listener.
            for p in ["/api/gm/overview", "/api/gm/state", "/api/gm/health", "/api/room/scrapbook"] {
                let (st, _) = get(submit_addr, p).await;
                assert_eq!(st, 404, "{p} must 404 on submit listener");
            }
            // Room info is mounted for guests, but requires a valid join code.
            let (st, _) = get(submit_addr, "/api/room/info").await;
            assert_eq!(st, 403, "room info must refuse guests without a join code");
            let (st, body) = get(gm_addr, "/api/gm/overview").await;
            assert_eq!(st, 200, "GM overview reachable on GM listener: {body}");

            // SPA: index.html served at / and as the /gm, /gm/studio, /tv fallbacks.
            for p in ["/", "/gm", "/gm/studio", "/tv", "/submit"] {
                let (st, body) = get(gm_addr, p).await;
                assert_eq!(st, 200, "{p}");
                assert!(body.contains("RR desktop test"), "{p}: {body}");
            }
        });
        assert!(server.is_running());
        assert_eq!(server.stop(), StopOutcome::Drained);
        assert!(!server.is_running());
        assert_eq!(server.stop(), StopOutcome::AlreadyStopped);
        StdListener::bind(loopback(gm_addr.port())).expect("GM port released after stop");
        StdListener::bind(loopback(submit_addr.port())).expect("submit port released after stop");
    }

    /// #133 round 1 (Codex A): `RR_QUICK_TUNNEL=1` starts the same supervised
    /// quick tunnel in the desktop app as in the CLI server, and stopping the
    /// app stops it. (A missing cloudflared binary: the pill says reconnecting.)
    #[test]
    fn the_desktop_server_runs_the_quick_tunnel_supervisor_when_enabled() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let data_dir = resolve_data_dir(None, Some(tmp.path())).unwrap();
        let (listeners, mut config) = test_setup(&data_dir, &tmp.path().join("dist"), &[]);
        config.quick_tunnel = Some(rewind_rumble_server::tunnel::QuickTunnelConfig::new(
            tmp.path().join("no-such-cloudflared.exe"),
            data_dir.join("tunnel-home"),
        ));
        let gm_addr = listeners.gm_addr;
        let mut server = start_embedded_server(rt.handle(), listeners, config).unwrap();
        rt.block_on(async {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            loop {
                let (st, body) = get(gm_addr, "/api/gm/room-code").await;
                assert_eq!(st, 200, "{body}");
                if body.contains("could not start") {
                    assert!(body.contains("\"state\":\"connecting\""), "{body}");
                    break;
                }
                assert!(std::time::Instant::now() < deadline, "the quick tunnel never started: {body}");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        });
        assert_eq!(server.stop(), StopOutcome::Drained);
    }

    #[test]
    fn second_instance_on_same_data_dir_fails_until_first_stops() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let data_dir = resolve_data_dir(None, Some(tmp.path())).unwrap();
        let dist = tmp.path().join("dist");

        let (l1, c1) = test_setup(&data_dir, &dist, &[]);
        let mut first = start_embedded_server(rt.handle(), l1, c1).unwrap();
        assert!(data_dir.join(DATA_LOCK_FILE).is_file());

        let (l2, c2) = test_setup(&data_dir, &dist, &[]);
        let err = start_embedded_server(rt.handle(), l2, c2).err().expect("second instance must fail");
        assert!(err.contains("Another Rewind Rumble instance is already using this data folder"), "{err}");
        assert!(first.is_running(), "the first instance is unaffected");

        assert_eq!(first.stop(), StopOutcome::Drained);
        let (l3, c3) = test_setup(&data_dir, &dist, &[]);
        let mut again = start_embedded_server(rt.handle(), l3, c3).expect("lock released after shutdown");
        assert_eq!(again.stop(), StopOutcome::Drained);
    }

    #[test]
    fn stop_drains_an_in_flight_response_instead_of_cutting_it() {
        const BIG: usize = 32 * 1024 * 1024;
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let data_dir = resolve_data_dir(None, Some(tmp.path())).unwrap();
        let (listeners, config) = test_setup(&data_dir, &tmp.path().join("dist"), &[("big.bin", vec![b'r'; BIG])]);
        let gm_port = listeners.gm_addr.port();
        let mut server = start_embedded_server(rt.handle(), listeners, config).unwrap();

        let mut s = std::net::TcpStream::connect(loopback(gm_port)).unwrap();
        write!(s, "GET /big.bin HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").unwrap();
        // Wait until the response is underway.
        let mut buf = vec![0u8; 16 * 1024];
        let mut got = Vec::new();
        while !got.windows(4).any(|w| w == b"\r\n\r\n") {
            let n = s.read(&mut buf).unwrap();
            assert!(n > 0, "connection closed before headers");
            got.extend_from_slice(&buf[..n]);
        }

        // Trigger shutdown while most of the body is still unsent.
        let stopper = std::thread::spawn(move || server.stop());
        std::thread::sleep(Duration::from_millis(200));
        s.read_to_end(&mut got).unwrap();

        let head_end = got.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        let head = String::from_utf8_lossy(&got[..head_end]).to_lowercase();
        assert!(head.starts_with("http/1.1 200"), "{head}");
        assert!(head.contains(&format!("content-length: {BIG}")), "{head}");
        assert_eq!(got.len() - head_end, BIG, "body must arrive complete");
        assert_eq!(stopper.join().unwrap(), StopOutcome::Drained);
    }

    #[test]
    fn ipv6_wildcard_gm_advertises_reachable_ipv6_invites() {
        if StdListener::bind(addr("[::1]:0")).is_err() {
            eprintln!("IPv6 loopback unavailable; skipping");
            return;
        }
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let data_dir = resolve_data_dir(None, Some(tmp.path())).unwrap();
        let (listeners, config) =
            test_setup_on(&data_dir, &tmp.path().join("dist"), &[], addr("[::]:0"), loopback(0));
        let mut server = start_embedded_server(rt.handle(), listeners, config).unwrap();
        for url in [&server.lan_app_base_url, &server.lan_submit_base_url] {
            let host: SocketAddr = url.strip_prefix("http://").unwrap().parse().unwrap();
            assert!(host.is_ipv6(), "{url} must be an IPv6 URL for an [::] listener");
            assert_eq!(host.port(), server.gm_addr.port(), "{url}");
            let (st, body) = rt.block_on(get_at(host, "/api/health"));
            assert_eq!(st, 200, "{url}/api/health: {body}");
        }
        assert_eq!(server.stop(), StopOutcome::Drained);
    }

    #[test]
    fn aborted_stop_severs_connections_before_releasing_the_lock() {
        const BIG: usize = 32 * 1024 * 1024;
        let tmp = tempfile::tempdir().unwrap();
        let data_dir = resolve_data_dir(None, Some(tmp.path())).unwrap();
        let dist = tmp.path().join("dist");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let (listeners, config) = test_setup(&data_dir, &dist, &[("big.bin", vec![b'r'; BIG])]);
        let gm_port = listeners.gm_addr.port();
        let mut server = start_embedded_server(rt.handle(), listeners, config).unwrap();

        let mut s = std::net::TcpStream::connect(loopback(gm_port)).unwrap();
        write!(s, "GET /big.bin HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").unwrap();
        let mut buf = vec![0u8; 64 * 1024];
        let mut got = Vec::new();
        while !got.windows(4).any(|w| w == b"\r\n\r\n") {
            let n = s.read(&mut buf).unwrap();
            assert!(n > 0, "connection closed before headers");
            got.extend_from_slice(&buf[..n]);
        }

        // The client stalls mid-download, so the drain cannot finish in time.
        assert_eq!(server.stop_within(Duration::from_millis(50)), StopOutcome::Aborted);
        assert!(!server.is_running());

        // The lock is free the moment stop returns...
        let lock = DataDirLock::acquire(&data_dir).expect("lock released after an aborted stop");
        // ...and by then the connection is already gone: draining what the
        // kernel buffered must end in EOF/reset, never a stall or a full body.
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        loop {
            match s.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => got.extend_from_slice(&buf[..n]),
                Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {
                    panic!("connection still open after an aborted stop ({} bytes read)", got.len())
                }
                Err(_) => break,
            }
        }
        let head_end = got.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        assert!(got.len() - head_end < BIG, "body must be cut off, got all {BIG} bytes");

        // A new server can now open the same data dir.
        drop(lock);
        let (l2, c2) = test_setup(&data_dir, &dist, &[]);
        let mut again = start_embedded_server(rt.handle(), l2, c2).expect("data dir reusable after abort");
        assert_eq!(again.stop(), StopOutcome::Drained);
    }

    /// A GM request whose handler parks on `release` (inline on the async
    /// worker, or in `spawn_blocking` like the upload scrub) while still
    /// able to touch the data dir, outliving an aborted stop's runtime
    /// shutdown. The data-dir lock must stay held until that work is done.
    fn lock_outlives_work_stalled_past_runtime_shutdown(in_spawn_blocking: bool) {
        use axum::routing::get;
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::{mpsc, Mutex};

        let tmp = tempfile::tempdir().unwrap();
        let data_dir = resolve_data_dir(None, Some(tmp.path())).unwrap();
        let (entered_tx, entered_rx) = mpsc::channel::<()>();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let release_rx = Arc::new(Mutex::new(release_rx));
        let finished = Arc::new(AtomicBool::new(false));
        let finished_flag = finished.clone();
        let wait = move || {
            let _ = release_rx.lock().unwrap().recv();
            finished_flag.store(true, Ordering::SeqCst);
        };
        let stall = move || {
            let (entered, wait) = (entered_tx.clone(), wait.clone());
            async move {
                if in_spawn_blocking {
                    // Signal from inside the blocking-pool closure so the test
                    // only proceeds once that thread has actually entered it.
                    tokio::task::spawn_blocking(move || {
                        entered.send(()).unwrap();
                        wait();
                    })
                    .await
                    .unwrap();
                } else {
                    entered.send(()).unwrap();
                    wait();
                }
                "done"
            }
        };
        let listeners = bind_listeners(loopback(0), loopback(0)).unwrap();
        let gm_port = listeners.gm_addr.port();
        let lock = DataDirLock::acquire(&data_dir).unwrap();
        let mut server = spawn_server(
            lock,
            data_dir.clone(),
            (String::new(), String::new()),
            listeners,
            Router::new().route("/stall", get(stall)),
            Router::new(),
            None,
        )
        .unwrap();
        server.running.as_mut().unwrap().kill_wait = Duration::from_millis(100);

        let mut s = std::net::TcpStream::connect(loopback(gm_port)).unwrap();
        write!(s, "GET /stall HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").unwrap();
        entered_rx.recv_timeout(Duration::from_secs(10)).expect("handler started");

        assert_eq!(server.stop_within(Duration::from_millis(50)), StopOutcome::Aborted);
        assert!(!server.is_running());
        // Runtime shutdown gave up on the stalled thread, which can still
        // write: a replacement instance must not get the data dir yet.
        for _ in 0..2 {
            let err = DataDirLock::acquire(&data_dir).expect_err("lock must stay held while stalled work runs");
            assert!(err.contains("Another Rewind Rumble instance"), "{err}");
            std::thread::sleep(Duration::from_millis(150));
        }

        release_tx.send(()).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let lock = loop {
            match DataDirLock::acquire(&data_dir) {
                Ok(lock) => break lock,
                Err(e) if std::time::Instant::now() >= deadline => panic!("lock never released: {e}"),
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        };
        assert!(finished.load(Ordering::SeqCst), "stalled work must have run to completion before the lock freed");
        drop(lock);
    }

    #[test]
    fn lock_outlives_a_handler_stalled_on_an_async_worker() {
        lock_outlives_work_stalled_past_runtime_shutdown(false);
    }

    #[test]
    fn lock_outlives_a_stalled_spawn_blocking_job() {
        lock_outlives_work_stalled_past_runtime_shutdown(true);
    }
}
