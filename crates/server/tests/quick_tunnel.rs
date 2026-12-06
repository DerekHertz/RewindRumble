//! #133 acceptance: the supervised quick tunnel, driven against real
//! listeners with a fake `cloudflared` (`tests/support/fake_cloudflared.rs`)
//! that prints a URL, serves `/quicktunnel` + `/ready`, proxies like the edge
//! (with Cloudflare's headers), stays unready, leaks, or dies on a plan.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rewind_rumble_server::lobby::{self, RoomServerMessage};
use rewind_rumble_server::tunnel::{self, Prober, QuickTunnelConfig, TunnelError, TunnelState, TunnelSupervisor, TunnelTimings};
use rewind_rumble_server::{run, AppState, Config};
use serde_json::Value;
use tempfile::TempDir;
use tokio::net::TcpListener;

const LAN_JOIN: &str = "http://192.168.1.10:3001/play";
const FAKE: &str = env!("CARGO_BIN_EXE_fake-cloudflared");

struct Rig {
    _dir: TempDir,
    state: AppState,
    gm: SocketAddr,
    guest: SocketAddr,
    home: PathBuf,
    task: tokio::task::JoinHandle<std::io::Result<()>>,
    join_urls: Arc<Mutex<Vec<String>>>,
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Rig {
    fn config(&self) -> QuickTunnelConfig {
        QuickTunnelConfig {
            bin: FAKE.into(),
            home: self.home.clone(),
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

    fn start(&self) -> TunnelSupervisor {
        TunnelSupervisor::start(self.state.clone(), self.config(), self.guest, self.gm.port(), fake_edge()).expect("the guest port passes the guard")
    }

    fn records(&self) -> Vec<Value> {
        (0..)
            .map(|n| self.home.join(format!("fake-cloudflared-{n}.json")))
            .take_while(|p| p.exists())
            .map(|p| serde_json::from_slice(&std::fs::read(p).unwrap()).unwrap())
            .collect()
    }

    async fn join_url(&self) -> String {
        lobby::snapshot(&self.state).await.join_url
    }

    /// Polls until `launches` fake launches are recorded, asserting at every
    /// step that the tunnel was never published and the QR stayed on LAN.
    async fn never_public_until_launches(&self, launches: usize, within: Duration) -> tunnel::TunnelStatus {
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

    async fn wait_state(&self, want: TunnelState, within: Duration) -> tunnel::TunnelStatus {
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

/// Real GM + guest listeners, the demo family, a tiny SPA (so `/play` is
/// part of the self-probe), and a recorder of every broadcast `joinUrl`.
async fn rig(plan: &str) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let dist = dir.path().join("dist");
    std::fs::create_dir_all(dist.join("assets")).unwrap();
    std::fs::write(dist.join("index.html"), "<!doctype html><div id=\"root\"></div>").unwrap();
    let mut config = Config::new(dir.path().join("local"));
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    config.lan_app_base_url = "http://192.168.1.10:3001".into();
    config.lan_submit_base_url = "http://192.168.1.10:3002".into();
    config.web_dist = Some(dist);
    let home = dir.path().join("tunnel-home");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(home.join("fake-cloudflared.plan"), plan).unwrap();
    let state = AppState::new(config).unwrap();
    let gm_l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let guest_l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (gm, guest) = (gm_l.local_addr().unwrap(), guest_l.local_addr().unwrap());
    let join_urls = Arc::new(Mutex::new(Vec::new()));
    let mut rx = state.lobby.tx.subscribe();
    let seen = join_urls.clone();
    tokio::spawn(async move {
        while let Ok(msg) = rx.recv().await {
            if let RoomServerMessage::Snapshot { room, .. } = msg {
                let mut v = seen.lock().unwrap();
                if v.last() != Some(&room.join_url) {
                    v.push(room.join_url.clone());
                }
            }
        }
    });
    let task = tokio::spawn(run(state.clone(), gm_l, guest_l));
    Rig { _dir: dir, state, gm, guest, home, task, join_urls }
}

/// Routes `https://rr-fake-<n>-p<P>.trycloudflare.com/<path>` to the fake's
/// local edge proxy on port `P`, which forwards to the guest listener with
/// Cloudflare's headers: the probe really crosses the "tunnel".
fn fake_edge() -> Prober {
    let client = tunnel::http_client(Duration::from_secs(3));
    Prober::new(move |url| {
        let client = client.clone();
        Box::pin(async move {
            let rest = url.strip_prefix("https://").ok_or("not https")?;
            let (host, path) = rest.split_once('/').map_or((rest, ""), |(h, p)| (h, p));
            let port = host.split('-').find_map(|part| part.strip_prefix('p').and_then(|p| p.split('.').next()).and_then(|p| p.parse::<u16>().ok())).ok_or("not a fake host")?;
            let res = client.get(format!("http://127.0.0.1:{port}/{path}")).send().await.map_err(|e| e.to_string())?;
            let status = res.status().as_u16();
            Ok((status, res.text().await.unwrap_or_default()))
        })
    })
}

fn host_of(record: &Value) -> String {
    format!("https://{}", record["host"].as_str().unwrap())
}

/// Is a process with this pid still running?
fn alive(pid: u64) -> bool {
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

async fn wait_dead(pid: u64, within: Duration) {
    let deadline = tokio::time::Instant::now() + within;
    while alive(pid) {
        assert!(tokio::time::Instant::now() < deadline, "fake cloudflared pid {pid} is still running (orphan)");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn metrics_closed(record: &Value) -> bool {
    tokio::net::TcpStream::connect(record["metrics"].as_str().unwrap()).await.is_err()
}

#[tokio::test]
async fn off_by_default_the_pill_is_wifi_only_and_the_qr_is_lan() {
    let r = rig("ok").await;
    assert_eq!(r.state.tunnel_status().state, TunnelState::Off);
    assert_eq!(r.join_url().await, LAN_JOIN);
    assert!(r.records().is_empty(), "nothing is spawned without RR_QUICK_TUNNEL");
}

#[tokio::test]
async fn the_gm_port_is_refused_before_anything_is_spawned() {
    let r = rig("ok").await;
    // Pointed at the GM listener: refused, nothing launched, pill stays off.
    let gm_as_target = TunnelSupervisor::start(r.state.clone(), r.config(), r.gm, r.gm.port(), fake_edge());
    assert!(matches!(gm_as_target, Err(TunnelError::SharedPort(p)) if p == r.gm.port()));
    assert_eq!(tunnel::guard_target(r.gm.port(), r.guest.port(), r.gm.port()), Err(TunnelError::GmPort { target: r.gm.port(), guest: r.guest.port() }));
    assert!(tunnel::guard_target(r.guest.port() + 1, r.guest.port(), r.gm.port()).is_err());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(r.records().is_empty(), "cloudflared must never be launched for the GM port");
    assert_eq!(r.state.tunnel_status().state, TunnelState::Off);

    // The real launch targets the guest port only; the GM port appears nowhere.
    let sup = r.start();
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let args: Vec<String> = r.records()[0]["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().to_string()).collect();
    let url_at = args.iter().position(|a| a == "--url").unwrap();
    assert_eq!(args[url_at + 1], format!("http://127.0.0.1:{}", r.guest.port()));
    assert!(!args.iter().any(|a| a.contains(&format!(":{}", r.gm.port()))), "{args:?}");
    sup.shutdown().await;
}

#[tokio::test]
async fn qr_flips_to_the_public_url_only_after_the_self_probe_then_back_to_lan_when_the_tunnel_drops_and_to_the_new_url_after_restart() {
    // Launch 0 lives 1.5 s, then dies; launch 1 comes back with a new URL.
    let r = rig("ok-for-1500,ok").await;
    let sup = r.start();

    let up = r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let first = host_of(&r.records()[0]);
    assert_eq!(up.public_url.as_deref(), Some(first.as_str()));
    let code = r.state.join.code();
    assert_eq!(r.join_url().await, format!("{first}/play?room={code}"));

    // The tunnel drops: pill -> reconnecting, QR -> LAN at once.
    let down = r.wait_state(TunnelState::Connecting, Duration::from_secs(5)).await;
    assert!(down.public_url.is_none());
    assert_eq!(r.join_url().await, LAN_JOIN);

    // Restarted with a NEW URL: published again after its own self-probe.
    let back = r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let second = host_of(&r.records()[1]);
    assert_ne!(first, second);
    assert_eq!(back.public_url.as_deref(), Some(second.as_str()));
    assert_eq!(r.join_url().await, format!("{second}/play?room={code}"));
    assert!(back.launches >= 2);

    // The TV saw exactly that sequence of QR targets, as broadcast snapshots.
    tokio::time::sleep(Duration::from_millis(100)).await;
    let seen = r.join_urls.lock().unwrap().clone();
    let firsts: Vec<&str> = seen.iter().map(String::as_str).collect();
    let pub1 = format!("{first}/play?room={code}");
    let pub2 = format!("{second}/play?room={code}");
    let i1 = firsts.iter().position(|u| *u == pub1).expect("first public URL broadcast");
    let lan_after = firsts[i1..].iter().position(|u| *u == LAN_JOIN).expect("LAN fallback broadcast") + i1;
    assert!(firsts[lan_after..].contains(&pub2.as_str()), "{seen:?}");
    assert!(!firsts[..i1].iter().any(|u| u.contains("trycloudflare")), "no tunnel URL before its probe: {seen:?}");

    // GM Studio sees the same state.
    let info: Value = gm_get(&r, "/api/gm/room-code").await;
    assert_eq!(info["tunnel"]["state"], "public");
    assert_eq!(info["publicBaseUrl"], second.as_str());
    assert_eq!(info["joinUrl"], pub2.as_str());
    sup.shutdown().await;
    assert_eq!(r.state.tunnel_status().state, TunnelState::Off);
    assert_eq!(r.join_url().await, LAN_JOIN);
}

#[tokio::test]
async fn an_unready_tunnel_is_never_published_and_is_restarted() {
    let r = rig("unready").await;
    let sup = r.start();
    // Never ready within 1.5 s: killed and restarted, never published.
    let s = r.never_public_until_launches(3, Duration::from_secs(20)).await;
    assert!(s.launches >= 2, "{s:?}");
    sup.shutdown().await;
    for rec in r.records() {
        wait_dead(rec["pid"].as_u64().unwrap(), Duration::from_secs(5)).await;
    }
}

#[tokio::test]
async fn a_crashing_tunnel_restarts_with_bounded_backoff_and_stays_on_lan() {
    let r = rig("die").await;
    let sup = r.start();
    r.never_public_until_launches(1, Duration::from_secs(20)).await;
    let t0 = tokio::time::Instant::now();
    r.never_public_until_launches(5, Duration::from_secs(20)).await;
    // Four restarts wait at least 0.1 + 0.2 + 0.4 + 0.4 s (capped): backoff, not a hot loop.
    assert!(t0.elapsed() >= Duration::from_millis(1100), "{:?}", t0.elapsed());
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while !r.state.tunnel_status().detail.as_deref().is_some_and(|d| d.contains("exited")) {
        assert!(tokio::time::Instant::now() < deadline, "{:?}", r.state.tunnel_status());
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    sup.shutdown().await;
}

#[tokio::test]
async fn the_url_is_found_in_the_log_when_metrics_has_no_quicktunnel() {
    let r = rig("stderr").await;
    let sup = r.start();
    let s = r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    assert_eq!(s.public_url.unwrap(), host_of(&r.records()[0]));
    sup.shutdown().await;
}

#[tokio::test]
async fn a_tunnel_that_reaches_the_gm_api_fails_the_self_probe_and_is_never_published() {
    // The "edge" answers 200 to everything, as a GM-port mix-up would.
    let r = rig("leaky").await;
    let sup = r.start();
    r.never_public_until_launches(3, Duration::from_secs(20)).await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while !r.state.tunnel_status().detail.as_deref().is_some_and(|d| d.contains("/api/gm/")) {
        assert!(tokio::time::Instant::now() < deadline, "{:?}", r.state.tunnel_status());
        assert_ne!(r.state.tunnel_status().state, TunnelState::Public);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(r.join_urls.lock().unwrap().iter().all(|u| !u.contains("trycloudflare")));
    sup.shutdown().await;
}

#[tokio::test]
async fn shutdown_and_drop_kill_the_cloudflared_child() {
    let r = rig("ok").await;
    let sup = r.start();
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let rec = r.records()[0].clone();
    let pid = rec["pid"].as_u64().unwrap();
    assert!(alive(pid));
    sup.shutdown().await;
    wait_dead(pid, Duration::from_secs(5)).await;
    assert!(metrics_closed(&rec).await);

    // Dropping the supervisor (e.g. the server future is dropped) kills too.
    let sup = r.start();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while r.records().len() < 2 || r.state.tunnel_status().state != TunnelState::Public {
        assert!(tokio::time::Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let pid = r.records()[1]["pid"].as_u64().unwrap();
    drop(sup);
    wait_dead(pid, Duration::from_secs(5)).await;
}

#[tokio::test]
async fn the_child_gets_no_cloudflare_credentials_and_a_private_home() {
    std::env::set_var("TUNNEL_TOKEN", "eyJhIjoiZmFrZS1hY2NvdW50LXRva2VuIn0");
    std::env::set_var("TUNNEL_ORIGIN_CERT", "C:/Users/someone/.cloudflared/cert.pem");
    let r = rig("ok").await;
    let sup = r.start();
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let rec = r.records()[0].clone();
    sup.shutdown().await;
    let env = rec["env"].as_object().unwrap();
    for key in env.keys() {
        let k = key.to_ascii_uppercase();
        assert!(!k.starts_with("TUNNEL_") && !k.starts_with("CLOUDFLARE") && !k.starts_with("CF_"), "{key} leaked to cloudflared");
    }
    let home = r.home.to_string_lossy().to_string();
    assert_eq!(env["USERPROFILE"], home.as_str());
    assert_eq!(env["HOME"], home.as_str());
    assert_eq!(Path::new(rec["cwd"].as_str().unwrap()), r.home.as_path());
    let args = rec["args"].to_string();
    for bad in ["--token", "--cred", "--origincert", "\"run\"", "--config"] {
        assert!(!args.contains(bad), "{bad} in {args}");
    }
}

#[tokio::test]
async fn invite_links_never_use_a_quick_tunnel_url() {
    let r = rig("ok").await;
    let sup = r.start();
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let tunnel_url = r.state.tunnel_status().public_url.unwrap();

    // The GM cannot save the live quick-tunnel URL as the invite base.
    let client = tunnel::http_client(Duration::from_secs(3));
    let res = client
        .post(format!("http://{}/api/gm/settings", r.gm))
        .header("content-type", "application/json")
        .body(serde_json::json!({ "tunnelSubmitBaseUrl": tunnel_url }).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 400);
    assert!(res.text().await.unwrap().contains("quick_tunnel_invite"));

    // The invite bases GM Studio builds links from stay LAN while the tunnel is live.
    let ov = gm_get(&r, "/api/gm/overview").await;
    assert_eq!(ov["lanSubmitBaseUrl"], "http://192.168.1.10:3002");
    assert!(ov["tunnelSubmitBaseUrl"].is_null());
    assert!(!ov.to_string().contains("trycloudflare"), "{ov}");
    sup.shutdown().await;
}

/// The real server binary with `RR_QUICK_TUNNEL=1`, hard-killed (no drop,
/// no shutdown): the kill-on-close job object still takes cloudflared down.
#[cfg(windows)]
#[tokio::test]
async fn a_hard_killed_server_leaves_no_orphan_cloudflared() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("local");
    let home = data.join("tunnel-home");
    std::fs::create_dir_all(&home).unwrap();
    let free = || std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    let (gm, guest) = (free(), free());
    let mut server = std::process::Command::new(env!("CARGO_BIN_EXE_rewind-rumble-server"))
        .env("RR_QUICK_TUNNEL", "1")
        .env("RR_CLOUDFLARED_BIN", FAKE)
        .env("RR_DATA_DIR", &data)
        .env("RR_GM_BIND", gm.to_string())
        .env("RR_SUBMIT_BIND", guest.to_string())
        .env("RR_DEMO_PATH", Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json"))
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let record = home.join("fake-cloudflared-0.json");
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    while !record.exists() {
        assert!(std::time::Instant::now() < deadline, "the server never launched cloudflared");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    let rec: Value = serde_json::from_slice(&std::fs::read(&record).unwrap()).unwrap();
    let pid = rec["pid"].as_u64().unwrap();
    let args = rec["args"].to_string();
    assert!(args.contains(&format!("http://127.0.0.1:{}", guest.port())) && !args.contains(&format!(":{}\"", gm.port())), "{args}");
    assert!(alive(pid));
    server.kill().unwrap(); // TerminateProcess: no destructors run.
    server.wait().unwrap();
    wait_dead(pid, Duration::from_secs(5)).await;
}

async fn gm_get(r: &Rig, path: &str) -> Value {
    let res = tunnel::http_client(Duration::from_secs(3)).get(format!("http://{}{path}", r.gm)).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 200, "{path}");
    serde_json::from_str(&res.text().await.unwrap()).unwrap()
}
