//! Shared rig for the #133 quick-tunnel tests: real GM + guest listeners and
//! the fake `cloudflared` (`fake_cloudflared.rs`). Included with `#[path]`.
#![allow(dead_code, unused_imports)]

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rewind_rumble_server::lobby::{self, RoomServerMessage};
use rewind_rumble_server::tunnel::{self, Prober, QuickTunnelConfig, TunnelError, TunnelState, TunnelSupervisor, TunnelTimings};
use rewind_rumble_server::{run_until, AppState, Config};
use serde_json::Value;
use tempfile::TempDir;
use tokio::net::TcpListener;

pub const LAN_JOIN: &str = "http://192.168.1.10:3001/play";
pub const FAKE: &str = env!("CARGO_BIN_EXE_fake-cloudflared");

pub struct Rig {
    pub _dir: TempDir,
    pub state: AppState,
    pub gm: SocketAddr,
    pub guest: SocketAddr,
    pub home: PathBuf,
    pub task: tokio::task::JoinHandle<std::io::Result<()>>,
    pub join_urls: Arc<Mutex<Vec<String>>>,
    /// The tunnel status at every broadcast snapshot. The supervisor sets the
    /// status, then broadcasts, then waits (backoff or the next step), so no
    /// down reason is missed the way a polling loop can miss one.
    pub statuses: Arc<Mutex<Vec<tunnel::TunnelStatus>>>,
    /// Resolves `run_until`'s shutdown future (the CLI's Ctrl+C / `SIGTERM`).
    pub stop: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Rig {
    pub fn config(&self) -> QuickTunnelConfig {
        test_tunnel_config(&self.home)
    }

    /// Signals `run_until` to shut down (as Ctrl+C / `SIGTERM` does in the CLI).
    pub fn signal_shutdown(&self) {
        if let Some(tx) = self.stop.lock().unwrap().take() {
            let _ = tx.send(());
        }
    }

    pub fn start(&self) -> TunnelSupervisor {
        TunnelSupervisor::start(self.state.clone(), self.config(), self.guest, self.gm.port(), fake_edge()).expect("the guest port passes the guard")
    }

    /// Every launch's record, in launch order. The fake renames each record
    /// into place from a `.tmp` file (never matched here), so only whole
    /// records are ever read.
    pub fn records(&self) -> Vec<Value> {
        (0..)
            .map(|n| self.home.join(format!("fake-cloudflared-{n}.json")))
            .take_while(|p| p.exists())
            .map(|p| serde_json::from_slice(&std::fs::read(p).unwrap()).unwrap())
            .collect()
    }

    pub async fn join_url(&self) -> String {
        lobby::snapshot(&self.state).await.join_url
    }

    /// Polls until `launches` fake launches are recorded, asserting at every
    /// step that the tunnel was never published and the QR stayed on LAN.
    pub async fn never_public_until_launches(&self, launches: usize, within: Duration) -> tunnel::TunnelStatus {
        let deadline = tokio::time::Instant::now() + within;
        loop {
            let s = self.state.tunnel_status();
            assert_eq!(s.state, TunnelState::Connecting, "{s:?}");
            assert_eq!(self.join_url().await, LAN_JOIN);
            if self.records().len() >= launches {
                return s;
            }
            assert!(tokio::time::Instant::now() < deadline, "only {} launches; last {s:?}", self.records().len());
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    pub async fn wait_state(&self, want: TunnelState, within: Duration) -> tunnel::TunnelStatus {
        let deadline = tokio::time::Instant::now() + within;
        loop {
            let s = self.state.tunnel_status();
            if s.state == want {
                return s;
            }
            assert!(tokio::time::Instant::now() < deadline, "tunnel never reached {want:?}; last {s:?}");
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }
}

pub struct RigOpts {
    pub plan: &'static str,
    /// Serve a tiny SPA, so `/play` answers 200.
    pub web: bool,
    /// `RR_PUBLIC_BASE_URL`.
    pub public_base: Option<&'static str>,
    pub guest_bind: SocketAddr,
    /// `RR_QUICK_TUNNEL=1` in the config: `run_until` itself starts the tunnel
    /// (as the CLI does) instead of the test calling [`Rig::start`].
    pub tunnel_in_run: bool,
}

impl RigOpts {
    pub fn plan(plan: &'static str) -> Self {
        Self { plan, web: true, public_base: None, guest_bind: "127.0.0.1:0".parse().unwrap(), tunnel_in_run: false }
    }
}

pub fn test_tunnel_config(home: &Path) -> QuickTunnelConfig {
    QuickTunnelConfig {
        bin: FAKE.into(),
        home: home.to_path_buf(),
        timings: TunnelTimings {
            discover: Duration::from_secs(5),
            ready: Duration::from_millis(1500),
            probe: Duration::from_secs(5),
            probe_every: Duration::from_millis(100),
            watch_every: Duration::from_millis(100),
            backoff_min: Duration::from_millis(100),
            backoff_max: Duration::from_millis(400),
        },
    }
}

pub async fn rig(plan: &'static str) -> Rig {
    rig_with(RigOpts::plan(plan)).await
}

/// Real GM + guest listeners, the demo family, a tiny SPA (so `/play` is
/// part of the self-probe), and a recorder of every broadcast `joinUrl`.
pub async fn rig_with(opts: RigOpts) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::new(dir.path().join("local"));
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    config.lan_app_base_url = "http://192.168.1.10:3001".into();
    config.lan_submit_base_url = "http://192.168.1.10:3002".into();
    config.public_base_url = opts.public_base.map(str::to_string);
    if opts.web {
        let dist = dir.path().join("dist");
        std::fs::create_dir_all(dist.join("assets")).unwrap();
        std::fs::write(dist.join("index.html"), "<!doctype html><div id=\"root\"></div>").unwrap();
        config.web_dist = Some(dist);
    }
    let home = dir.path().join("tunnel-home");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(home.join("fake-cloudflared.plan"), opts.plan).unwrap();
    if opts.tunnel_in_run {
        config.quick_tunnel = Some(test_tunnel_config(&home));
    }
    let state = AppState::new(config).unwrap();
    let gm_l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let guest_l = TcpListener::bind(opts.guest_bind).await.unwrap();
    let (gm, guest) = (gm_l.local_addr().unwrap(), guest_l.local_addr().unwrap());
    let join_urls = Arc::new(Mutex::new(Vec::new()));
    let mut rx = state.lobby.tx.subscribe();
    let seen = join_urls.clone();
    let statuses = Arc::new(Mutex::new(Vec::new()));
    let (seen_status, status_state) = (statuses.clone(), state.clone());
    tokio::spawn(async move {
        while let Ok(msg) = rx.recv().await {
            if let RoomServerMessage::Snapshot { room, .. } = msg {
                seen_status.lock().unwrap().push(status_state.tunnel_status());
                let mut v = seen.lock().unwrap();
                if v.last() != Some(&room.join_url) {
                    v.push(room.join_url.clone());
                }
            }
        }
    });
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let shutdown = async move {
        let _ = stop_rx.await;
    };
    let task = tokio::spawn(run_until(state.clone(), gm_l, guest_l, fake_edge(), shutdown));
    Rig { _dir: dir, state, gm, guest, home, task, join_urls, statuses, stop: Mutex::new(Some(stop_tx)) }
}

/// Routes `https://rr-fake-<n>-p<P>.trycloudflare.com/<path>` to the fake's
/// local edge proxy on port `P`, which forwards to the guest listener with
/// Cloudflare's headers: the probe really crosses the "tunnel".
pub fn fake_edge() -> Prober {
    Prober::rerouted(tunnel::http_client(Duration::from_secs(3)), |url| {
        let rest = url.strip_prefix("https://")?;
        let (host, path) = rest.split_once('/').map_or((rest, ""), |(h, p)| (h, p));
        let port = host.split('-').find_map(|part| part.strip_prefix('p').and_then(|p| p.split('.').next()).and_then(|p| p.parse::<u16>().ok()))?;
        Some(format!("http://127.0.0.1:{port}/{path}"))
    })
}

pub fn host_of(record: &Value) -> String {
    format!("https://{}", record["host"].as_str().unwrap())
}

/// Is a process with this pid still running?
pub fn alive(pid: u64) -> bool {
    #[cfg(windows)]
    {
        let out = std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]).output().unwrap();
        String::from_utf8_lossy(&out.stdout).contains(&format!("\"{pid}\""))
    }
    #[cfg(not(windows))]
    {
        Path::new(&format!("/proc/{pid}")).exists() || std::process::Command::new("kill").args(["-0", &pid.to_string()]).status().is_ok_and(|s| s.success())
    }
}

pub async fn wait_dead(pid: u64, within: Duration) {
    let deadline = tokio::time::Instant::now() + within;
    while alive(pid) {
        assert!(tokio::time::Instant::now() < deadline, "fake cloudflared pid {pid} is still running (orphan)");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

pub async fn metrics_closed(record: &Value) -> bool {
    tokio::net::TcpStream::connect(record["metrics"].as_str().unwrap()).await.is_err()
}

pub async fn gm_get(r: &Rig, path: &str) -> Value {
    let res = tunnel::http_client(Duration::from_secs(3)).get(format!("http://{}{path}", r.gm)).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 200, "{path}");
    serde_json::from_str(&res.text().await.unwrap()).unwrap()
}
