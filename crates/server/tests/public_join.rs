//! #131 acceptance 4: with a public base URL (`RR_PUBLIC_BASE_URL`, e.g. a
//! Cloudflare quick tunnel to the guest port), the room's `joinUrl` (what the
//! TV QR encodes) is that public URL plus the room code, and never a loopback
//! or private-LAN address. A loopback or LAN "public" base is refused.

use std::path::Path;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use http_body_util::BodyExt;
use rewind_rumble_server::{gm_app, lobby, parse_public_base, AppState, Config};
use serde_json::Value;
use tower::ServiceExt;

async fn state_with(public: Option<&str>) -> (tempfile::TempDir, AppState) {
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::new(dir.path().join("local"));
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    config.lan_app_base_url = "http://192.168.1.10:3001".into();
    config.public_base_url = public.map(|p| parse_public_base(p).expect("a valid public base"));
    (dir, AppState::new(config).unwrap())
}

async fn gm_json(state: &AppState, method: Method, uri: &str) -> Value {
    let res = gm_app(state.clone()).oneshot(Request::builder().method(method).uri(uri).body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK, "{uri}");
    serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap()
}

/// Loopback, `localhost` or an RFC 1918 / link-local / ULA address.
fn looks_local(url: &str) -> bool {
    let host = url.split("://").nth(1).unwrap_or(url).split(['/', '?']).next().unwrap();
    let host = host.rsplit_once(':').map_or(host, |(h, _)| h).trim_matches(['[', ']']);
    host == "localhost"
        || host.ends_with(".localhost")
        || host.parse::<std::net::IpAddr>().is_ok_and(|ip| rewind_rumble_server::security::is_local_ip(ip))
}

#[tokio::test]
async fn join_url_uses_the_public_base_and_the_room_code_never_a_local_address() {
    let (_d, state) = state_with(Some("https://family-party.trycloudflare.com/")).await;
    let code = gm_json(&state, Method::GET, "/api/gm/room-code").await["code"].as_str().unwrap().to_string();
    let snap = lobby::snapshot(&state).await;
    assert_eq!(snap.join_url, format!("https://family-party.trycloudflare.com/play?room={code}"));
    assert!(!looks_local(&snap.join_url), "{}", snap.join_url);
    for bad in ["127.0.0.1", "localhost", "192.168.", "10.", "172.16."] {
        assert!(!snap.join_url.contains(bad), "{bad} in {}", snap.join_url);
    }

    // The GM sees the same URL, and a rotation moves the TV QR to the new code.
    let info = gm_json(&state, Method::GET, "/api/gm/room-code").await;
    assert_eq!(info["joinUrl"], snap.join_url.as_str());
    let body = serde_json::json!({"expectVersion": info["roomVersion"]}).to_string();
    let req = Request::builder().method(Method::POST).uri("/api/gm/room-code/rotate").header("content-type", "application/json").body(Body::from(body)).unwrap();
    let res = gm_app(state.clone()).oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let rotated: Value = serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let new_code = rotated["code"].as_str().unwrap();
    assert_ne!(new_code, code);
    assert_eq!(lobby::snapshot(&state).await.join_url, format!("https://family-party.trycloudflare.com/play?room={new_code}"));
}

#[tokio::test]
async fn without_a_public_base_the_lan_join_url_is_unchanged() {
    let (_d, state) = state_with(None).await;
    assert_eq!(lobby::snapshot(&state).await.join_url, "http://192.168.1.10:3001/play");
}

#[test]
fn a_local_or_malformed_public_base_is_refused() {
    for bad in [
        "http://127.0.0.1:3002",
        "http://localhost:3002",
        "https://192.168.1.20:3002",
        "http://10.11.12.16:3002",
        "http://172.20.0.4",
        "http://[::1]:3002",
        "http://[fd00::1]",
        "http://derek-pc:3002",
        "ftp://family.example.com",
        "family.example.com",
        "https://",
        "https://family.example.com/play?room=x",
        "https://user:pw@family.example.com",
        // Round 1 (#137 review): padded/octal loopback, a bad port, cleartext,
        // CGNAT, unspecified, link-local, and query/fragment leftovers.
        "https://127.000.000.001:3002",
        "https://0177.0.0.1",
        "https://0x7f.1",
        "https://party.example.org:65536",
        // Round 2: port 0 is not a port anyone can connect to.
        "https://family-party.example.org:0",
        "http://family.example.com",
        "http://party.example.org:8080",
        "https://100.64.1.2",
        "https://0.0.0.0",
        "https://169.254.10.20",
        "https://[fe80::1]",
        "https://[::]",
        "https://[::ffff:127.0.0.1]",
        "https://party.example.org?x=1",
        "https://party.example.org#frag",
        "https://party.example.org/sub/",
        "https://localhost.",
        "https://foo.localhost",
    ] {
        assert!(parse_public_base(bad).is_err(), "{bad} must be refused");
    }
    assert_eq!(parse_public_base(" https://Family-Party.trycloudflare.com/ ").unwrap(), "https://family-party.trycloudflare.com");
    assert_eq!(parse_public_base("https://party.example.org").unwrap(), "https://party.example.org");
    assert_eq!(parse_public_base("https://abc.trycloudflare.com").unwrap(), "https://abc.trycloudflare.com");
    assert_eq!(parse_public_base("https://party.example.org:8443/").unwrap(), "https://party.example.org:8443");
    assert_eq!(parse_public_base("https://party.example.org:443").unwrap(), "https://party.example.org");
}
