//! Desktop shell plumbing for Rewind Rumble: binds the two listeners (with a
//! clean fallback when a port is taken), resolves bundled-vs-repo resources and
//! a writable data dir, then boots `rewind_rumble_server` in-process. Kept free
//! of Tauri types so every piece is unit-testable without a window.

use std::io;
use std::net::{SocketAddr, TcpListener as StdListener};
use std::path::{Path, PathBuf};

use rewind_rumble_server::{default_lan_base, run, AppState, Config};

pub mod app;

pub const DEFAULT_GM_BIND: &str = "0.0.0.0:3001";
pub const DEFAULT_SUBMIT_BIND: &str = "127.0.0.1:3002";

/// Directory (inside Tauri's resource dir) holding the bundled `apps/web/dist`.
pub const WEB_DIST_RESOURCE: &str = "web-dist";
/// Directory (inside Tauri's resource dir) holding the bundled `content/demo`.
pub const DEMO_RESOURCE: &str = "demo";

/// Both listeners, already bound and non-blocking, ready for Tokio.
#[derive(Debug)]
pub struct BoundListeners {
    pub gm: StdListener,
    pub submit: StdListener,
    pub gm_addr: SocketAddr,
    pub submit_addr: SocketAddr,
}

/// Reads `var` as `host:port`, falling back to `default`.
pub fn bind_addr_from_env(var: &str, default: &str) -> Result<SocketAddr, String> {
    let raw = std::env::var(var).unwrap_or_else(|_| default.to_string());
    raw.trim()
        .parse()
        .map_err(|e| format!("{var}={raw:?} is not a valid host:port ({e})"))
}

/// Binds `want`; if that port is busy, binds the same IP on an OS-assigned port.
pub fn bind_with_fallback(want: SocketAddr) -> io::Result<StdListener> {
    match StdListener::bind(want) {
        Ok(l) => Ok(l),
        Err(e) if e.kind() == io::ErrorKind::AddrInUse || e.kind() == io::ErrorKind::PermissionDenied => {
            tracing::warn!("{want} is busy ({e}); falling back to an ephemeral port");
            StdListener::bind(SocketAddr::new(want.ip(), 0))
        }
        Err(e) => Err(e),
    }
}

/// Binds GM first, then submit, guaranteeing the two never share a port.
/// (Windows lets `127.0.0.1:N` coexist with `0.0.0.0:N`, so a bind success is
/// not proof of distinct ports; we check explicitly.)
pub fn bind_listeners(gm_want: SocketAddr, submit_want: SocketAddr) -> io::Result<BoundListeners> {
    let gm = bind_with_fallback(gm_want)?;
    let gm_addr = gm.local_addr()?;
    let mut submit = if submit_want.port() != 0 && submit_want.port() == gm_addr.port() {
        StdListener::bind(SocketAddr::new(submit_want.ip(), 0))?
    } else {
        bind_with_fallback(submit_want)?
    };
    if submit.local_addr()?.port() == gm_addr.port() {
        submit = StdListener::bind(SocketAddr::new(submit_want.ip(), 0))?;
    }
    let submit_addr = submit.local_addr()?;
    gm.set_nonblocking(true)?;
    submit.set_nonblocking(true)?;
    Ok(BoundListeners {
        gm,
        submit,
        gm_addr,
        submit_addr,
    })
}

/// Where the server's static app and demo pack come from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resources {
    pub web_dist: Option<PathBuf>,
    pub demo_path: PathBuf,
}

/// The repo root when running from a source checkout (`cargo run`, `tauri dev`).
pub fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// Prefers the bundled copy inside `resource_dir`, then the repo checkout.
/// `RR_WEB_DIST` / `RR_DEMO_PATH` (passed as `*_override`) win over both.
pub fn resolve_resources(
    resource_dir: Option<&Path>,
    repo_root: &Path,
    web_dist_override: Option<PathBuf>,
    demo_override: Option<PathBuf>,
) -> Resources {
    let web_dist = web_dist_override.or_else(|| {
        let bundled = resource_dir.map(|r| r.join(WEB_DIST_RESOURCE));
        let repo = repo_root.join("apps/web/dist");
        bundled
            .into_iter()
            .chain(std::iter::once(repo))
            .find(|d| d.join("index.html").is_file())
    });
    let demo_path = demo_override.unwrap_or_else(|| {
        let bundled = resource_dir.map(|r| r.join(DEMO_RESOURCE).join("family.json"));
        let repo = repo_root.join("content/demo/family.json");
        bundled.filter(|p| p.is_file()).unwrap_or(repo)
    });
    Resources { web_dist, demo_path }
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

/// Builds the server config from the ACTUAL bound addresses so the QR join URL
/// and `/submit` links always carry the real ports.
pub fn build_config(gm_addr: SocketAddr, submit_addr: SocketAddr, data_dir: PathBuf, res: Resources) -> Config {
    let mut c = Config::from_env(gm_addr, submit_addr);
    c.data_dir = data_dir;
    c.web_dist = res.web_dist;
    c.demo_path = res.demo_path;
    if std::env::var("RR_LAN_APP_BASE_URL").map_or(true, |s| s.trim().is_empty()) {
        c.lan_app_base_url = default_lan_base(gm_addr);
    }
    if std::env::var("RR_LAN_SUBMIT_BASE_URL").map_or(true, |s| s.trim().is_empty()) {
        c.lan_submit_base_url = default_lan_base(submit_addr);
    }
    c
}

/// A running embedded server. Dropping it does not stop it; call [`stop`].
///
/// [`stop`]: EmbeddedServer::stop
pub struct EmbeddedServer {
    pub gm_addr: SocketAddr,
    pub submit_addr: SocketAddr,
    pub data_dir: PathBuf,
    pub lan_app_base_url: String,
    task: tokio::task::JoinHandle<io::Result<()>>,
}

impl EmbeddedServer {
    /// Local URL the desktop windows load (always loopback, even on `0.0.0.0`).
    pub fn local_url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{}", self.gm_addr.port(), path)
    }

    pub fn is_running(&self) -> bool {
        !self.task.is_finished()
    }

    /// Aborts both listeners; the ports are released once the task is dropped.
    pub fn stop(&self) {
        self.task.abort();
    }
}

/// Opens the store and spawns the server on `rt`. Listeners are already bound
/// when this returns, so the GM URL is immediately loadable.
pub fn start_embedded_server(
    rt: &tokio::runtime::Handle,
    listeners: BoundListeners,
    config: Config,
) -> Result<EmbeddedServer, String> {
    let data_dir = config.data_dir.clone();
    let lan_app_base_url = config.lan_app_base_url.clone();
    let state = AppState::new(config).map_err(|e| format!("could not open data dir {data_dir:?}: {e}"))?;
    let BoundListeners {
        gm,
        submit,
        gm_addr,
        submit_addr,
    } = listeners;
    let (gm, submit) = {
        let _guard = rt.enter();
        (
            tokio::net::TcpListener::from_std(gm).map_err(|e| e.to_string())?,
            tokio::net::TcpListener::from_std(submit).map_err(|e| e.to_string())?,
        )
    };
    let task = rt.spawn(async move {
        let r = run(state, gm, submit).await;
        if let Err(e) = &r {
            tracing::error!("embedded server stopped: {e}");
        }
        r
    });
    Ok(EmbeddedServer {
        gm_addr,
        submit_addr,
        data_dir,
        lan_app_base_url,
        task,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn loopback(port: u16) -> SocketAddr {
        SocketAddr::from(([127, 0, 0, 1], port))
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
        // Submit asks for the very port GM just took (on another IP on Windows
        // this could otherwise succeed).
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
        let r = resolve_resources(Some(res_dir.path()), repo.path(), None, None);
        assert_eq!(r.web_dist, Some(res_dir.path().join("web-dist")));
        assert_eq!(r.demo_path, res_dir.path().join("demo/family.json"));
    }

    #[test]
    fn repo_fallback_when_resource_dir_is_empty_or_missing() {
        let res_dir = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        write(&repo.path().join("apps/web/dist/index.html"), "repo");
        for rd in [Some(res_dir.path()), None] {
            let r = resolve_resources(rd, repo.path(), None, None);
            assert_eq!(r.web_dist, Some(repo.path().join("apps/web/dist")));
            assert_eq!(r.demo_path, repo.path().join("content/demo/family.json"));
        }
    }

    #[test]
    fn no_web_build_anywhere_means_none_and_overrides_win() {
        let repo = tempfile::tempdir().unwrap();
        assert_eq!(resolve_resources(None, repo.path(), None, None).web_dist, None);
        let r = resolve_resources(None, repo.path(), Some("X".into()), Some("Y.json".into()));
        assert_eq!(r.web_dist, Some(PathBuf::from("X")));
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
        let r = resolve_resources(None, &repo_root(), None, None);
        assert!(r.demo_path.is_file(), "{:?}", r.demo_path);
    }

    async fn get(addr: SocketAddr, path: &str) -> (u16, String) {
        let mut s = tokio::net::TcpStream::connect(loopback(addr.port())).await.unwrap();
        let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", addr.port());
        s.write_all(req.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        s.read_to_end(&mut buf).await.unwrap();
        let text = String::from_utf8_lossy(&buf).into_owned();
        let status = text.split_whitespace().nth(1).unwrap().parse().unwrap();
        (status, text)
    }

    #[test]
    fn embedded_server_boots_serves_spa_and_keeps_ports_isolated() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let data = tempfile::tempdir().unwrap();
        let fake_root = tempfile::tempdir().unwrap();
        write(
            &fake_root.path().join("apps/web/dist/index.html"),
            "<!doctype html><title>RR desktop test</title>",
        );
        let res = resolve_resources(None, fake_root.path(), None, Some(repo_root().join("content/demo/family.json")));
        let listeners = bind_listeners(loopback(0), loopback(0)).unwrap();
        let (gm_addr, submit_addr) = (listeners.gm_addr, listeners.submit_addr);
        let data_dir = resolve_data_dir(None, Some(data.path())).unwrap();
        let config = build_config(gm_addr, submit_addr, data_dir.clone(), res);
        assert!(config.lan_app_base_url.ends_with(&format!(":{}", gm_addr.port())));
        assert!(config.lan_submit_base_url.ends_with(&format!(":{}", submit_addr.port())));

        let server = start_embedded_server(rt.handle(), listeners, config).unwrap();
        assert_eq!(server.data_dir, data_dir);
        assert_eq!(server.local_url("/gm"), format!("http://127.0.0.1:{}/gm", gm_addr.port()));

        rt.block_on(async {
            let (st, body) = get(gm_addr, "/api/health").await;
            assert_eq!(st, 200, "{body}");
            assert!(body.contains("\"gm\""), "{body}");
            let (st, body) = get(submit_addr, "/api/health").await;
            assert_eq!(st, 200, "{body}");
            assert!(body.contains("submit-only"), "{body}");

            // Two-port isolation: GM API is absent from the submit listener.
            for p in ["/api/gm/overview", "/api/gm/state", "/api/gm/health", "/api/room/info"] {
                let (st, _) = get(submit_addr, p).await;
                assert_eq!(st, 404, "{p} must 404 on submit listener");
            }
            let (st, body) = get(gm_addr, "/api/gm/overview").await;
            assert_eq!(st, 200, "GM overview reachable on GM listener: {body}");

            // SPA: index.html served at / and as the /gm, /tv fallbacks.
            for p in ["/", "/gm", "/tv"] {
                let (st, body) = get(gm_addr, p).await;
                assert_eq!(st, 200, "{p}");
                assert!(body.contains("RR desktop test"), "{p}: {body}");
            }
        });
        assert!(server.is_running());
        server.stop();
        rt.block_on(async { tokio::time::sleep(std::time::Duration::from_millis(50)).await });
        assert!(!server.is_running());
        // Ports are released after stop.
        drop(rt);
        StdListener::bind(gm_addr_loopback(gm_addr)).expect("GM port released after stop");
    }

    fn gm_addr_loopback(a: SocketAddr) -> SocketAddr {
        loopback(a.port())
    }
}
