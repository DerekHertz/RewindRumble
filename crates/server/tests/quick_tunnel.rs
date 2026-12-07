//! #133 acceptance: the supervised quick tunnel, driven against real
//! listeners with a fake `cloudflared` (`tests/support/fake_cloudflared.rs`)
//! that prints a URL, serves `/quicktunnel` + `/ready`, proxies like the edge
//! (with Cloudflare's headers), stays unready, leaks, or dies on a plan.


#[path = "support/rig.rs"]
mod rig;

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rewind_rumble_server::tunnel::{self, TunnelError, TunnelState, TunnelSupervisor};
use serde_json::Value;

use rig::*;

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
    assert_eq!(tunnel::guard_target(r.gm, r.guest, r.gm.port()), Err(TunnelError::GmPort { target: r.gm.port(), guest: r.guest.port() }));
    let next_port = SocketAddr::new(r.guest.ip(), r.guest.port() + 1);
    assert!(tunnel::guard_target(next_port, r.guest, r.gm.port()).is_err());
    let lan = SocketAddr::new("192.168.1.10".parse().unwrap(), r.guest.port());
    assert!(matches!(tunnel::guard_target(lan, r.guest, r.gm.port()), Err(TunnelError::NotLoopback { .. })));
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
    // A fresh private directory per launch (under the tunnel root, never the
    // root itself), which is its home and working directory.
    let cwd = PathBuf::from(rec["cwd"].as_str().unwrap());
    assert_eq!(cwd.parent(), Some(r.home.as_path()), "{cwd:?}");
    let run_dir = cwd.to_string_lossy().to_string();
    assert_eq!(env["USERPROFILE"], run_dir.as_str());
    assert_eq!(env["HOME"], run_dir.as_str());
    let args = rec["args"].to_string();
    for bad in ["--token", "--cred", "--origincert", "\"run\""] {
        assert!(!args.contains(bad), "{bad} in {args}");
    }
}

/// Round 1 (Codex A + B): neither a reused directory nor a system-wide
/// `/etc/cloudflared/config.yml` may feed ingress rules or credentials to the
/// child: every launch gets a fresh directory with an empty `--config`, and
/// the directory is gone once that launch ends.
#[tokio::test]
async fn each_launch_gets_a_fresh_directory_and_an_empty_config_that_are_removed_after() {
    let r = rig("ok-for-1200,ok").await;
    // A poisoned config where the old fixed home used to be: never read.
    std::fs::write(r.home.join("config.yml"), format!("tunnel: evil\ningress:\n  - service: http://127.0.0.1:{}\n", r.gm.port())).unwrap();
    let sup = r.start();
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let first = r.records()[0].clone();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    while r.records().len() < 2 || r.state.tunnel_status().state != TunnelState::Public {
        assert!(tokio::time::Instant::now() < deadline, "no second launch");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let second = r.records()[1].clone();
    let dirs: Vec<PathBuf> = [&first, &second].iter().map(|rec| PathBuf::from(rec["cwd"].as_str().unwrap())).collect();
    assert_ne!(dirs[0], dirs[1], "a directory is never reused across launches");
    for (rec, dir) in [&first, &second].iter().zip(&dirs) {
        assert_eq!(dir.parent(), Some(r.home.as_path()));
        let args: Vec<String> = rec["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().to_string()).collect();
        let at = args.iter().position(|a| a == "--config").unwrap_or_else(|| panic!("no --config in {args:?}"));
        assert_eq!(Path::new(&args[at + 1]).parent(), Some(dir.as_path()), "{args:?}");
        let config = rec["config"].as_str().expect("the --config file was readable").to_ascii_lowercase();
        for bad in ["ingress", "tunnel:", "credentials", "origincert", "service", "evil"] {
            assert!(!config.contains(bad), "{bad} in the child's config: {config:?}");
        }
    }
    // The first launch's directory went with it.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while dirs[0].exists() {
        assert!(tokio::time::Instant::now() < deadline, "{:?} outlived its launch", dirs[0]);
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    sup.shutdown().await;
    assert!(!dirs[1].exists(), "{:?} outlived shutdown", dirs[1]);
}

/// Round 1 (Codex A + B): a guest listener on the IPv6 wildcard (`[::]` is
/// v6-only on Windows) is tunneled through `[::1]`, not `127.0.0.1`.
#[tokio::test]
async fn an_ipv6_wildcard_guest_listener_is_tunneled_through_ipv6_loopback() {
    let r = rig_with(RigOpts { guest_bind: "[::]:0".parse().unwrap(), ..RigOpts::plan("ok") }).await;
    let sup = r.start();
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let args: Vec<String> = r.records()[0]["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().to_string()).collect();
    let url_at = args.iter().position(|a| a == "--url").unwrap();
    assert_eq!(args[url_at + 1], format!("http://[::1]:{}", r.guest.port()));
    sup.shutdown().await;
}

/// Round 1 (Codex B + Opus): local `/ready` can stay 200 while Cloudflare's
/// edge fails (502/530/1033). The live public URL is health-checked too: the
/// QR goes back to LAN and the tunnel restarts with a new URL.
#[tokio::test]
async fn a_dead_public_edge_drops_the_url_even_while_local_ready_stays_up() {
    let r = rig("edge-down-after-1500,ok").await;
    let sup = r.start();
    let up = r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let first = host_of(&r.records()[0]);
    assert_eq!(up.public_url.as_deref(), Some(first.as_str()));
    let down = r.wait_state(TunnelState::Connecting, Duration::from_secs(10)).await;
    assert!(down.public_url.is_none());
    assert_eq!(r.join_url().await, LAN_JOIN);
    let back = r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    assert_ne!(back.public_url.as_deref(), Some(first.as_str()));
    sup.shutdown().await;
}

/// Round 1 (Codex B): a starting edge answering 503 to the GM probe is not a
/// GM leak; it is retried within the probe budget instead of killing a
/// healthy tunnel.
#[tokio::test]
async fn a_transient_503_on_the_gm_probe_is_retried_not_fatal() {
    let r = rig("gm-503-3").await;
    let sup = r.start();
    let up = r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    assert_eq!(up.launches, 1, "{up:?}");
    assert_eq!(r.records().len(), 1, "the first launch was published, not killed");
    sup.shutdown().await;
}

/// Round 1 (Codex A + B): with no web app (`RR_WEB_DIST` unset) `/play` is a
/// 404, so the public link would be useless: it is never published.
#[tokio::test]
async fn without_the_web_app_the_public_link_is_never_published() {
    let r = rig_with(RigOpts { web: false, ..RigOpts::plan("ok") }).await;
    let sup = r.start();
    r.never_public_until_launches(2, Duration::from_secs(30)).await;
    // Every status the supervisor broadcast, not a poll that a relaunch's
    // "checking the public link" can overwrite between samples.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        let seen = r.statuses.lock().unwrap().clone();
        assert!(seen.iter().all(|s| s.state != TunnelState::Public), "{seen:?}");
        if seen.iter().any(|s| s.detail.as_deref().is_some_and(|d| d.contains("/play"))) {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "no down reason named /play: {seen:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    sup.shutdown().await;
}

/// Round 1 (Codex A + Opus): with `RR_QUICK_TUNNEL=1`, a down tunnel means the
/// Wi-Fi QR (matching the `⚠️ reconnecting` pill), never a conflicting static
/// `RR_PUBLIC_BASE_URL`.
#[tokio::test]
async fn while_the_quick_tunnel_is_down_the_qr_is_lan_not_the_static_public_base() {
    let r = rig_with(RigOpts { public_base: Some("https://rumble.example.com"), ..RigOpts::plan("ok-for-1500,unready") }).await;
    let sup = r.start();
    // Starting: not public yet, so LAN.
    assert_eq!(r.join_url().await, LAN_JOIN);
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let down = r.wait_state(TunnelState::Connecting, Duration::from_secs(10)).await;
    assert!(down.public_url.is_none());
    assert_eq!(r.join_url().await, LAN_JOIN);
    let info = gm_get(&r, "/api/gm/room-code").await;
    assert_eq!(info["tunnel"]["state"], "connecting");
    assert_eq!(info["joinUrl"], LAN_JOIN);
    assert!(info["publicBaseUrl"].is_null(), "{info}");
    sup.shutdown().await;
}

/// Round 1 (Codex A + Opus): no quick tunnel, but `RR_PUBLIC_BASE_URL` set: the
/// QR is public, so the pill must not claim `🏠 Wi-Fi only`.
#[tokio::test]
async fn a_static_public_base_without_a_quick_tunnel_is_reported_as_fixed() {
    let r = rig_with(RigOpts { public_base: Some("https://rumble.example.com"), ..RigOpts::plan("ok") }).await;
    let info = gm_get(&r, "/api/gm/room-code").await;
    assert_eq!(info["tunnel"]["state"], "fixed", "{info}");
    assert_eq!(info["tunnel"]["publicUrl"], "https://rumble.example.com");
    assert_eq!(info["publicBaseUrl"], "https://rumble.example.com");
    assert!(info["joinUrl"].as_str().unwrap().starts_with("https://rumble.example.com/play?room="));
}

/// Round 1 (Codex A): dropping the supervisor clears the URL at once, so no
/// clone of the state hands out a dead hostname.
#[tokio::test]
async fn dropping_the_supervisor_clears_the_public_url_at_once() {
    let r = rig("ok").await;
    let sup = r.start();
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    drop(sup);
    let s = r.state.tunnel_status();
    assert_ne!(s.state, TunnelState::Public, "{s:?}");
    assert!(s.public_url.is_none());
    assert_eq!(r.join_url().await, LAN_JOIN);
}

/// Round 1 (Codex A): the package has two binaries, so `cargo run -p
/// rewind-rumble-server` (and `pnpm dev:server`) needs `default-run`.
#[test]
fn cargo_run_defaults_to_the_server_binary() {
    let manifest = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")).unwrap();
    let table: toml_like::Manifest = toml_like::parse(&manifest);
    assert_eq!(table.default_run.as_deref(), Some("rewind-rumble-server"), "[package] default-run");
}

/// Just enough of a TOML read for `[package] default-run`.
mod toml_like {
    pub struct Manifest {
        pub default_run: Option<String>,
    }
    pub fn parse(src: &str) -> Manifest {
        let mut section = String::new();
        let mut default_run = None;
        for line in src.lines().map(str::trim) {
            if line.starts_with('[') {
                section = line.to_string();
            } else if section == "[package]" {
                if let Some((k, v)) = line.split_once('=') {
                    if k.trim() == "default-run" {
                        default_run = Some(v.trim().trim_matches('"').to_string());
                    }
                }
            }
        }
        Manifest { default_run }
    }
}

#[tokio::test]
async fn gm_overview_exposes_the_live_quick_tunnel_as_the_invite_base() {
    let r = rig("ok").await;
    // Before the tunnel is up: nothing live, links stay on the LAN base.
    let ov = gm_get(&r, "/api/gm/overview").await;
    assert!(ov["liveQuickTunnelUrl"].is_null(), "{ov}");
    let sup = r.start();
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let tunnel_url = r.state.tunnel_status().public_url.unwrap();
    assert!(tunnel::is_quick_tunnel_url(&tunnel_url), "{tunnel_url}");

    // DER-71: GM Studio sees the live URL without any copy-paste.
    let ov = gm_get(&r, "/api/gm/overview").await;
    assert_eq!(ov["liveQuickTunnelUrl"], tunnel_url.as_str());
    assert_eq!(ov["lanSubmitBaseUrl"], "http://192.168.1.10:3002");
    assert!(ov["tunnelSubmitBaseUrl"].is_null());

    // A manually saved trycloudflare.com URL is accepted (no 400) and kept
    // alongside the live one; GM Studio prefers the live URL.
    let client = tunnel::http_client(Duration::from_secs(3));
    let res = client
        .post(format!("http://{}/api/gm/settings", r.gm))
        .header("content-type", "application/json")
        .body(serde_json::json!({ "tunnelSubmitBaseUrl": "https://old-stale.trycloudflare.com" }).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 200);
    let ov: serde_json::Value = serde_json::from_str(&res.text().await.unwrap()).unwrap();
    assert_eq!(ov["tunnelSubmitBaseUrl"], "https://old-stale.trycloudflare.com");
    assert_eq!(ov["liveQuickTunnelUrl"], tunnel_url.as_str());
    sup.shutdown().await;

    // Once the tunnel is gone the live URL is withdrawn.
    let ov = gm_get(&r, "/api/gm/overview").await;
    assert!(ov["liveQuickTunnelUrl"].is_null(), "{ov}");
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
    std::fs::write(home.join("fake-cloudflared.plan"), "ok").unwrap();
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


/// This machine's own non-loopback IPv4 address (the one its default route
/// uses; nothing is sent), or `None` on a machine with no network.
fn host_lan_ip() -> Option<std::net::IpAddr> {
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:9").ok()?;
    let ip = s.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

/// GETs `url` (any host) with a plain client: `(status, body)`.
async fn fetch(url: &str) -> (u16, String) {
    let res = tunnel::http_client(Duration::from_secs(3)).get(url).send().await.unwrap_or_else(|e| panic!("{url}: {e}"));
    let status = res.status().as_u16();
    (status, res.text().await.unwrap())
}

/// Round 2 (Codex A2 + B2): `RR_SUBMIT_BIND` on the host's LAN address (the
/// #135 Wi-Fi fallback) plus `RR_QUICK_TUNNEL=1` must boot and serve BOTH the
/// LAN listener and the quick tunnel: cloudflared is aimed at a loopback
/// companion guest listener (same guest router, never GM), not refused.
#[tokio::test]
async fn a_lan_bound_guest_listener_with_the_quick_tunnel_serves_both_lan_and_the_tunnel() {
    let Some(lan_ip) = host_lan_ip() else {
        eprintln!("no non-loopback IPv4 address on this machine; nothing to bind");
        return;
    };
    let r = rig_with(RigOpts { guest_bind: SocketAddr::new(lan_ip, 0), tunnel_in_run: true, ..RigOpts::plan("ok") }).await;
    let up = r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    assert!(!r.task.is_finished(), "the server must keep serving");
    let code = r.state.join.code();

    // cloudflared targets a loopback guest listener: not the LAN address, not the GM port.
    let args: Vec<String> = r.records()[0]["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().to_string()).collect();
    let target = args[args.iter().position(|a| a == "--url").unwrap() + 1].clone();
    let target_addr: SocketAddr = target.strip_prefix("http://").unwrap().parse().unwrap();
    assert!(target_addr.ip().is_loopback(), "{target}");
    assert_ne!(target_addr.port(), r.gm.port(), "{target}");
    assert!(!args.iter().any(|a| a.contains(&lan_ip.to_string())), "{args:?}");

    // The loopback companion is the guest router, never GM.
    let (st, body) = fetch(&format!("http://{target_addr}/api/health")).await;
    assert_eq!(st, 200);
    assert!(body.contains("\"submit-only\""), "{body}");
    assert_eq!(fetch(&format!("http://{target_addr}/api/gm/overview")).await.0, 404);

    // The Wi-Fi link (the LAN listener) answers.
    let (st, body) = fetch(&format!("http://{}/api/health", r.guest)).await;
    assert_eq!(st, 200);
    assert!(body.contains("\"submit-only\""), "{body}");
    assert_eq!(fetch(&format!("http://{}/play?room={code}", r.guest)).await.0, 200);

    // Fake quick-tunnel traffic (through the fake edge, with Cloudflare's headers) answers.
    let base = up.public_url.unwrap();
    let edge = |path: &str| {
        let host = base.strip_prefix("https://").unwrap();
        let port = host.split('-').find_map(|p| p.strip_prefix('p').and_then(|p| p.split('.').next()).and_then(|p| p.parse::<u16>().ok())).unwrap();
        format!("http://127.0.0.1:{port}{path}")
    };
    let (st, body) = fetch(&edge("/api/health")).await;
    assert_eq!(st, 200);
    assert!(body.contains(&r.state.instance), "{body}");
    assert_eq!(fetch(&edge(&format!("/play?room={code}"))).await.0, 200);
    assert_eq!(fetch(&edge("/api/gm/state")).await.0, 404);
    assert_eq!(r.join_url().await, format!("{base}/play?room={code}"));

    // Shutting down closes the companion with the tunnel.
    r.signal_shutdown();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::net::TcpStream::connect(target_addr).await.is_ok() {
        assert!(tokio::time::Instant::now() < deadline, "the loopback companion outlived shutdown");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Round 2 (Codex B2): a guest listener on an explicit loopback address other
/// than `127.0.0.1` keeps that exact address as the target.
#[cfg(not(target_os = "macos"))]
#[tokio::test]
async fn an_explicit_loopback_guest_listener_keeps_its_exact_address() {
    let r = rig_with(RigOpts { guest_bind: "127.0.0.2:0".parse().unwrap(), ..RigOpts::plan("ok") }).await;
    let sup = r.start();
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let args: Vec<String> = r.records()[0]["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().to_string()).collect();
    let url_at = args.iter().position(|a| a == "--url").unwrap();
    assert_eq!(args[url_at + 1], format!("http://127.0.0.2:{}", r.guest.port()));
    sup.shutdown().await;
}

/// Round 2 (Codex A2): the CLI's Ctrl+C / `SIGTERM` resolves `run_until`'s
/// shutdown future: the server returns cleanly, cloudflared is killed, its
/// `run-*` directory is removed and the QR is back on the Wi-Fi link.
#[tokio::test]
async fn a_shutdown_signal_stops_the_tunnel_child_and_removes_its_run_directory() {
    let r = rig_with(RigOpts { tunnel_in_run: true, ..RigOpts::plan("ok") }).await;
    r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let rec = r.records()[0].clone();
    let pid = rec["pid"].as_u64().unwrap();
    let run_dir = PathBuf::from(rec["cwd"].as_str().unwrap());
    assert!(alive(pid) && run_dir.is_dir());
    r.signal_shutdown();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    while !r.task.is_finished() {
        assert!(tokio::time::Instant::now() < deadline, "run_until never returned after the shutdown signal");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    wait_dead(pid, Duration::from_secs(5)).await;
    assert!(!run_dir.exists(), "{run_dir:?} outlived shutdown");
    assert_eq!(r.state.tunnel_status().state, TunnelState::Off);
    assert_eq!(r.join_url().await, LAN_JOIN);
}

/// Round 2 (Codex A2 + B2): dropping the supervisor on a plain thread (no
/// Tokio runtime) still broadcasts the snapshot, so TV subscribers flip to
/// the Wi-Fi QR at once instead of keeping a dead public link.
#[tokio::test]
async fn dropping_the_supervisor_off_the_runtime_still_broadcasts_the_lan_qr() {
    let r = rig("ok").await;
    let sup = r.start();
    let up = r.wait_state(TunnelState::Public, Duration::from_secs(20)).await;
    let public = format!("{}/play?room={}", up.public_url.unwrap(), r.state.join.code());
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while r.join_urls.lock().unwrap().last() != Some(&public) {
        assert!(tokio::time::Instant::now() < deadline, "the public QR was never broadcast");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    std::thread::spawn(move || drop(sup)).join().unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while r.join_urls.lock().unwrap().last().map(String::as_str) != Some(LAN_JOIN) {
        assert!(tokio::time::Instant::now() < deadline, "no LAN fallback broadcast after the drop: {:?}", r.join_urls.lock().unwrap());
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// Round 2 (Codex A2): `SIGTERM` to the real CLI binary shuts it down cleanly:
/// it exits on its own, cloudflared is gone and no `run-*` directory is left.
#[cfg(unix)]
#[tokio::test]
async fn sigterm_shuts_the_cli_down_cleanly() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("local");
    let home = data.join("tunnel-home");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(home.join("fake-cloudflared.plan"), "ok").unwrap();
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
    assert!(alive(pid));
    assert!(std::process::Command::new("kill").args(["-TERM", &server.id().to_string()]).status().unwrap().success());
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    let status = loop {
        if let Some(s) = server.try_wait().unwrap() {
            break s;
        }
        assert!(std::time::Instant::now() < deadline, "the server ignored SIGTERM");
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    assert!(status.success(), "{status:?}");
    wait_dead(pid, Duration::from_secs(5)).await;
    let runs: Vec<_> = std::fs::read_dir(&home).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("run-")).collect();
    assert!(runs.is_empty(), "left behind: {:?}", runs.iter().map(|e| e.path()).collect::<Vec<_>>());
}
