//! #131: the guest listener (the old submit-only port, :3002) serves `/play`
//! and the live room behind the room join code (`?room=`), with per-IP and
//! global brute-force limits, and GM routes never answer guest or tunnel
//! traffic. Real TCP listeners on OS-assigned ports, real WebSocket clients.
//!
//! Only HTTP and the public server API are used here, so on a build without
//! the guest listener these tests compile and fail on their assertions.

use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use futures_util::{SinkExt, StreamExt};
use rewind_rumble_server::{gm_app, AppState, Config};
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};
use tower::ServiceExt;

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Server {
    _dir: TempDir,
    gm: SocketAddr,
    guest: SocketAddr,
    task: tokio::task::JoinHandle<std::io::Result<()>>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Real listeners, the fictional demo family seeded, and a tiny built SPA so
/// `/play`, `/gm/studio` and `/tv` have a shell to serve.
async fn server() -> Server {
    server_with(None).await
}

/// [`server`] with `RR_PUBLIC_BASE_URL` set (the TV QR then carries the code).
async fn server_with(public_base: Option<&str>) -> Server {
    let dir = tempfile::tempdir().unwrap();
    let dist = dir.path().join("dist");
    std::fs::create_dir_all(dist.join("assets")).unwrap();
    std::fs::write(dist.join("index.html"), "<!doctype html><div id=\"root\"></div>").unwrap();
    std::fs::write(dist.join("assets/app.js"), "console.log(1)").unwrap();
    let mut config = Config::new(dir.path().join("local"));
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    config.lan_app_base_url = "http://192.168.1.10:3001".into();
    config.web_dist = Some(dist);
    config.public_base_url = public_base.map(|b| rewind_rumble_server::parse_public_base(b).expect("valid public base"));
    let state = AppState::new(config).unwrap();
    let res = gm_app(state.clone())
        .oneshot(Request::builder().method(Method::POST).uri("/api/gm/seed-demo").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let gm = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let guest = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (gm_addr, guest_addr) = (gm.local_addr().unwrap(), guest.local_addr().unwrap());
    let task = tokio::spawn(rewind_rumble_server::run(state, gm, guest));
    Server { _dir: dir, gm: gm_addr, guest: guest_addr, task }
}

/// One raw HTTP/1.1 request: `(status, full response text)`.
async fn raw_req(addr: SocketAddr, method: &str, path: &str, host: Option<&str>, extra_headers: &str) -> (u16, String) {
    let body = if method == "GET" || method == "HEAD" || method == "DELETE" { "" } else { "{}" };
    raw_req_body(addr, method, path, host, extra_headers, body).await
}

async fn raw_req_body(addr: SocketAddr, method: &str, path: &str, host: Option<&str>, extra_headers: &str, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let host = host.map(str::to_string).unwrap_or_else(|| addr.to_string());
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\n{extra_headers}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    s.write_all(req.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).await.unwrap();
    let text = String::from_utf8_lossy(&buf).to_string();
    (text.split_whitespace().nth(1).unwrap().parse().unwrap(), text)
}

async fn get(addr: SocketAddr, path: &str, extra_headers: &str) -> (u16, String) {
    raw_req(addr, "GET", path, None, extra_headers).await
}

fn body_json(text: &str) -> Value {
    let body = text.split_once("\r\n\r\n").map(|(_, b)| b).unwrap_or("");
    serde_json::from_str(body).unwrap_or_else(|e| panic!("not JSON ({e}): {body}"))
}

/// The current room join code, read where only the GM can read it.
async fn room_code(gm: SocketAddr) -> String {
    let (status, text) = get(gm, "/api/gm/room-code", "").await;
    assert_eq!(status, 200, "GM reads the room join code: {text}");
    let code = body_json(&text)["code"].as_str().expect("code").to_string();
    assert_eq!(code.len(), 8, "8 Crockford base32 chars = 40 bits: {code}");
    code
}

/// The room code, or a well-formed stand-in when the GM route is missing, so
/// a build without the guest listener fails on the route checks themselves.
async fn room_code_or_placeholder(gm: SocketAddr) -> String {
    let (status, text) = get(gm, "/api/gm/room-code", "").await;
    if status != 200 {
        return "ABCDEFGH".into();
    }
    body_json(&text)["code"].as_str().expect("code").to_string()
}

/// A code with the right shape that is not the room's.
fn wrong_code(code: &str) -> String {
    let wrong = if code.starts_with('Z') { "Y" } else { "Z" };
    format!("{wrong}{}", &code[1..])
}

const UPGRADE: &str = "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";

async fn ws_try(addr: SocketAddr, path: &str, headers: &[(&str, &str)]) -> Result<Ws, u16> {
    let mut req = format!("ws://{addr}{path}").into_client_request().unwrap();
    for (k, v) in headers {
        req.headers_mut().insert(axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(), v.parse().unwrap());
    }
    match connect_async(req).await {
        Ok((mut ws, _)) => {
            let first = recv(&mut ws).await;
            assert_eq!(first["type"], "snapshot", "{first}");
            Ok(ws)
        }
        Err(tokio_tungstenite::tungstenite::Error::Http(resp)) => Err(resp.status().as_u16()),
        Err(e) => panic!("unexpected handshake error on {path}: {e}"),
    }
}

async fn ws_status(addr: SocketAddr, path: &str, headers: &[(&str, &str)]) -> u16 {
    match ws_try(addr, path, headers).await {
        Ok(_) => 101,
        Err(s) => s,
    }
}

async fn send(ws: &mut Ws, v: Value) {
    ws.send(Message::Text(v.to_string().into())).await.unwrap();
}

async fn recv(ws: &mut Ws) -> Value {
    loop {
        let m = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("timed out waiting for a message")
            .expect("socket closed")
            .expect("socket error");
        if let Message::Text(t) = m {
            return serde_json::from_str(t.as_str()).unwrap();
        }
    }
}

/// Next `seat-assigned` or `error` (the answer to a join), skipping broadcasts.
async fn join_answer(ws: &mut Ws) -> Value {
    loop {
        let v = recv(ws).await;
        if v["type"] == "seat-assigned" || v["type"] == "error" {
            return v;
        }
    }
}

/// Reads until the server closes the socket; returns the messages seen.
async fn drain_until_closed(ws: &mut Ws) -> Vec<Value> {
    let mut seen = Vec::new();
    loop {
        match tokio::time::timeout(Duration::from_secs(5), ws.next()).await.expect("server never closed the socket") {
            Some(Ok(Message::Text(t))) => seen.push(serde_json::from_str(t.as_str()).unwrap()),
            Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return seen,
            Some(Ok(_)) => {}
        }
    }
}

fn connected(room: &Value, id: &str) -> bool {
    room["players"].as_array().unwrap().iter().any(|p| p["memberId"] == id && p["connected"] == true)
}

// ---------------------------------------------------------------------------
// Acceptance 1: /ws/room on the guest listener needs the room join code
// ---------------------------------------------------------------------------

#[tokio::test]
async fn guest_listener_serves_play_and_the_room_only_with_the_join_code() {
    let s = server().await;
    let code = room_code_or_placeholder(s.gm).await;
    let wrong = wrong_code(&code);

    // The live room socket: no code, a wrong code, the right code.
    assert_eq!(ws_status(s.guest, "/ws/room", &[]).await, 403, "/ws/room without a code");
    assert_eq!(ws_status(s.guest, &format!("/ws/room?room={wrong}"), &[]).await, 403, "/ws/room with a wrong code");
    let mut phone = ws_try(s.guest, &format!("/ws/room?room={code}"), &[]).await.expect("/ws/room with the right code opens");
    send(&mut phone, json!({"type": "join-seat", "memberId": "grandma-rose"})).await;
    let a = join_answer(&mut phone).await;
    assert_eq!(a, json!({"type": "seat-assigned", "memberId": "grandma-rose", "name": "Grandma Rose", "isGuest": false}));

    // The join page and the room info follow the same rule.
    assert_eq!(get(s.guest, "/api/room/info", "").await.0, 403);
    assert_eq!(get(s.guest, &format!("/api/room/info?room={wrong}"), "").await.0, 403);
    let (status, text) = get(s.guest, &format!("/api/room/info?room={code}"), "").await;
    assert_eq!(status, 200, "{text}");
    let info = body_json(&text);
    assert!(connected(&info, "grandma-rose"), "{info}");
    assert!(!text.contains("token"), "room info never carries invite tokens: {text}");
    assert_eq!(get(s.guest, "/play", "").await.0, 403, "/play without a code");
    let (status, text) = get(s.guest, &format!("/play?room={code}"), "").await;
    assert_eq!(status, 200, "/play with the code: {text}");
    assert!(text.contains("id=\"root\""), "{text}");
    // The code is a code, not a case-sensitive password: QR readers may lower-case it.
    assert_eq!(get(s.guest, &format!("/play?room={}", code.to_ascii_lowercase()), "").await.0, 200);
    // Round 1 (#137 review): static assets need a room or invite session too.
    assert_eq!(get(s.guest, "/assets/app.js", "").await.0, 403, "bare asset without a session");
    assert_eq!(get(s.guest, &format!("/assets/app.js?room={code}"), "").await.0, 200, "asset with the code");

    // A browser page from the same origin (any tunnel hostname) may connect; a
    // page from another site may not (cross-site WebSocket hijacking).
    let same_origin = format!("http://{}", s.guest);
    assert_eq!(ws_status(s.guest, &format!("/ws/room?room={code}"), &[("origin", &same_origin)]).await, 101);
    assert_eq!(ws_status(s.guest, &format!("/ws/room?room={code}"), &[("origin", "https://evil.example")]).await, 403);

    // The submit portal keeps working on the same listener with its own invite token.
    let token = invite_token(s.gm).await;
    let (status, text) = get(s.guest, &format!("/submit?invite={token}"), "").await;
    assert_eq!(status, 200, "{text}");
    assert!(text.contains("id=\"root\""), "{text}");
    assert_eq!(body_json(&get(s.guest, "/api/health", "").await.1)["mode"], "submit-only");
}

// ---------------------------------------------------------------------------
// Acceptance 2: GM routes reject guest and tunnel traffic
// ---------------------------------------------------------------------------

/// Every GM route (method, path) in `gm::router`, `bingo::router` and the
/// room-code routes, plus the GM socket and GM pages.
fn gm_routes() -> Vec<(&'static str, &'static str)> {
    vec![
        ("GET", "/api/gm/overview"),
        ("POST", "/api/gm/settings"),
        ("POST", "/api/gm/members"),
        ("DELETE", "/api/gm/members/grandma-rose"),
        ("POST", "/api/gm/members/grandma-rose/rotate-token"),
        ("GET", "/api/gm/members/grandma-rose/selfie"),
        ("PATCH", "/api/gm/media/x"),
        ("DELETE", "/api/gm/media/x"),
        ("GET", "/api/gm/media/x/file"),
        ("PATCH", "/api/gm/prompts/x"),
        ("DELETE", "/api/gm/prompts/x"),
        ("POST", "/api/gm/chat-stats/parse"),
        ("POST", "/api/gm/seed-demo"),
        ("PUT", "/api/gm/survey/questions"),
        ("POST", "/api/gm/survey/preset"),
        ("GET", "/api/gm/spice"),
        ("PUT", "/api/gm/spice"),
        ("POST", "/api/gm/forms-csv/preview"),
        ("POST", "/api/gm/forms-csv/import"),
        ("GET", "/api/gm/bingo"),
        ("PUT", "/api/gm/bingo/grandma-rose"),
        ("DELETE", "/api/gm/bingo/grandma-rose"),
        ("POST", "/api/gm/bingo/grandma-rose/cell/0/media"),
        ("GET", "/api/gm/room-code"),
        ("POST", "/api/gm/room-code/rotate"),
        ("GET", "/ws/gm"),
        ("GET", "/gm/studio"),
        ("GET", "/gm"),
        ("GET", "/tv"),
        ("GET", "/"),
    ]
}

#[tokio::test]
async fn gm_routes_reject_guest_and_tunnel_traffic() {
    let s = server().await;
    let code = room_code_or_placeholder(s.gm).await;

    for (method, path) in gm_routes() {
        let upgrade = if path.starts_with("/ws/") { UPGRADE } else { "" };
        // Through the guest listener: never mounted, with or without the
        // room code, with or without tunnel headers.
        let sep = if path.contains('?') { '&' } else { '?' };
        for p in [path.to_string(), format!("{path}{sep}room={code}")] {
            for extra in ["", "cf-connecting-ip: 203.0.113.9\r\ncf-ray: 8f00-IAD\r\n"] {
                let (status, text) = raw_req(s.guest, method, &p, Some("family.trycloudflare.com"), &format!("{upgrade}{extra}")).await;
                assert_eq!(status, 404, "{method} {p} through the guest listener ({extra:?}): {text}");
            }
        }
        // On the GM listener: a tunnel header or a tunnel Host is refused.
        let (status, text) = raw_req(s.gm, method, path, None, &format!("{upgrade}cf-connecting-ip: 203.0.113.9\r\n")).await;
        assert_eq!(status, 403, "{method} {path} on :3001 with cf-connecting-ip: {text}");
        let (status, text) = raw_req(s.gm, method, path, Some("family.trycloudflare.com"), upgrade).await;
        assert_eq!(status, 403, "{method} {path} on :3001 with a trycloudflare Host: {text}");
    }
    assert_eq!(ws_status(s.guest, &format!("/ws/gm?room={code}"), &[]).await, 404);

    // Controls: from this computer the same GM surfaces answer.
    assert_eq!(get(s.gm, "/api/gm/overview", "").await.0, 200);
    assert_eq!(get(s.gm, "/gm/studio", "").await.0, 200);
    assert_eq!(ws_status(s.gm, "/ws/gm", &[]).await, 101);
}

// ---------------------------------------------------------------------------
// Acceptance 3: brute-force limits (per client IP and global)
// ---------------------------------------------------------------------------

/// A tunnelled request: cloudflared connects from loopback and names the
/// phone in `cf-connecting-ip`, which is the only rate-limit key it can give.
fn via_tunnel(ip: &str) -> String {
    format!("cf-connecting-ip: {ip}\r\ncf-ray: 8f00-IAD\r\n")
}

#[tokio::test]
async fn wrong_codes_from_one_ip_lock_that_ip_out_even_with_the_right_code() {
    let s = server().await;
    let code = room_code(s.gm).await;
    let wrong = wrong_code(&code);
    let attacker = via_tunnel("198.51.100.7");

    let mut locked_after = None;
    for n in 1..=50 {
        let (status, text) = get(s.guest, &format!("/api/room/info?room={wrong}"), &attacker).await;
        assert!(!text.contains(&code), "a refusal never echoes the code");
        match status {
            403 => {}
            429 => {
                locked_after = Some(n - 1);
                break;
            }
            other => panic!("wrong code attempt {n} returned {other}: {text}"),
        }
    }
    let n = locked_after.expect("50 wrong codes from one IP were never rate-limited");
    assert!((3..=20).contains(&n), "locked out after {n} wrong codes");

    // Locked out now even with the right code, on every guest room route.
    let (status, text) = get(s.guest, &format!("/api/room/info?room={code}"), &attacker).await;
    assert_eq!(status, 429, "the right code is still refused while backing off: {text}");
    assert!(text.to_ascii_lowercase().contains("retry-after:"), "429 says when to retry: {text}");
    assert_eq!(get(s.guest, &format!("/play?room={code}"), &attacker).await.0, 429);
    assert_eq!(ws_status(s.guest, &format!("/ws/room?room={code}"), &[("cf-connecting-ip", "198.51.100.7")]).await, 429);

    // Another phone behind the same tunnel is not affected.
    assert_eq!(get(s.guest, &format!("/api/room/info?room={code}"), &via_tunnel("198.51.100.8")).await.0, 200);
}

/// Trips the global failure cap: one wrong guess from each of many addresses,
/// so no single IP is ever over its own limit. Returns how many it took.
async fn trip_the_global_cap(s: &Server, wrong: &str) -> u32 {
    for i in 0..1000u32 {
        let ip = format!("10.{}.{}.{}", 200 + i / 65536, (i / 256) % 256, i % 256);
        let (status, text) = get(s.guest, &format!("/ws/room?room={wrong}"), &via_tunnel(&ip)).await;
        match status {
            403 => {}
            429 => return i,
            other => panic!("guess {i} returned {other}: {text}"),
        }
    }
    panic!("1000 wrong codes from 1000 IPs were never rate-limited");
}

#[tokio::test]
async fn a_global_failure_limit_holds_across_many_ips() {
    let s = server().await;
    let code = room_code(s.gm).await;
    let wrong = wrong_code(&code);

    // One IP burns its own limit first: it stays locked out whatever happens next.
    let greedy = via_tunnel("198.51.100.66");
    let mut locked = false;
    for _ in 0..50 {
        if get(s.guest, &format!("/api/room/info?room={wrong}"), &greedy).await.0 == 429 {
            locked = true;
            break;
        }
    }
    assert!(locked, "one IP's own limit trips");

    let i = trip_the_global_cap(&s, &wrong).await;
    assert!(i >= 8, "the global limit tripped after only {i} failures");

    // While it holds, every further WRONG code is refused with 429, from any IP ...
    for ip in ["203.0.113.201", "203.0.113.202", "2001:db8:77::1"] {
        let (status, text) = get(s.guest, &format!("/api/room/info?room={wrong}"), &via_tunnel(ip)).await;
        assert_eq!(status, 429, "a fresh IP's wrong code during the global cap: {text}");
        assert!(!text.contains(&code), "a refusal never echoes the code");
    }
    // ... but a family phone on a clean IP with the exact code still gets in
    // (round 1: the cap must not be a permanent denial of service) ...
    assert_eq!(get(s.guest, &format!("/api/room/info?room={code}"), &via_tunnel("203.0.113.200")).await.0, 200);
    assert_eq!(get(s.guest, &format!("/play?room={code}"), &via_tunnel("203.0.113.203")).await.0, 200);
    assert_eq!(ws_status(s.guest, &format!("/ws/room?room={code}"), &[("cf-connecting-ip", "203.0.113.204")]).await, 101);
    // ... while the IP over its own limit gets 429 even with the right code.
    assert_eq!(get(s.guest, &format!("/api/room/info?room={code}"), &greedy).await.0, 429);
    // The LAN TV on the GM port is unaffected.
    assert_eq!(get(s.gm, "/api/room/info", "").await.0, 200);
}

/// Round 1: a household behind one WAN IP (all phones share one
/// `cf-connecting-ip`) must survive the GM rotating the code: every old-code
/// retry is refused as stale WITHOUT counting as a guess, and the fresh QR
/// works at once (zero 429s).
#[tokio::test]
async fn ten_phones_on_one_wan_ip_survive_a_rotation_and_rescan() {
    let s = server().await;
    let old = room_code(s.gm).await;
    let wan = "198.51.100.50";
    let mut phones = Vec::new();
    for _ in 0..10 {
        phones.push(ws_try(s.guest, &format!("/ws/room?room={old}"), &[("cf-connecting-ip", wan)]).await.expect("phone joins"));
    }
    let new = rotate(s.gm).await;
    for p in &mut phones {
        let seen = drain_until_closed(p).await;
        assert!(seen.iter().any(|m| m["type"] == "kicked"), "{seen:?}");
    }
    // Each phone retries the old link three ways: 30 stale tries from one IP.
    for n in 0..10 {
        let (status, text) = get(s.guest, &format!("/api/room/info?room={old}"), &via_tunnel(wan)).await;
        assert_eq!(status, 403, "phone {n}: stale room info: {text}");
        assert_eq!(body_json(&text)["code"], "code_rotated", "a machine-readable stale reason: {text}");
        assert!(!text.contains(&new), "the refusal never names the new code: {text}");
        assert_eq!(get(s.guest, &format!("/play?room={old}"), &via_tunnel(wan)).await.0, 403, "phone {n}: stale /play");
        assert_eq!(ws_status(s.guest, &format!("/ws/room?room={old}"), &[("cf-connecting-ip", wan)]).await, 403, "phone {n}: stale socket");
    }
    // Everyone scans the fresh QR: all in, no 429.
    for n in 0..10 {
        assert_eq!(get(s.guest, &format!("/play?room={new}"), &via_tunnel(wan)).await.0, 200, "phone {n}: fresh /play");
        assert_eq!(ws_status(s.guest, &format!("/ws/room?room={new}"), &[("cf-connecting-ip", wan)]).await, 101, "phone {n}: fresh socket");
    }
}

/// Round 1: after a server restart (a new code, no memory of the old one) a
/// household of 12 phones on one WAN IP each tries its old link once. That is
/// below the per-IP limit, so the fresh QR still works; a 13th..Nth unknown
/// guess from that IP still locks it out (acceptance 3 stands).
#[tokio::test]
async fn a_restart_does_not_lock_out_a_household_on_one_ip() {
    let s = server().await;
    let code = room_code(s.gm).await;
    let wan = via_tunnel("198.51.100.51");
    // A code from "before the restart": well-formed, never issued by this server.
    let unknown = wrong_code(&code);
    for n in 0..12 {
        let (status, text) = get(s.guest, &format!("/api/room/info?room={unknown}"), &wan).await;
        assert_eq!(status, 403, "phone {n}'s one stale try after a restart: {text}");
    }
    assert_eq!(get(s.guest, &format!("/play?room={code}"), &wan).await.0, 200, "the fresh QR works");
}

// ---------------------------------------------------------------------------
// Round 1 (#137 review): the rotated code never reaches a revoked guest socket
// ---------------------------------------------------------------------------

/// The laptop's New Join Code, tapped against the room as it is now.
async fn rotate_req(gm: SocketAddr) -> (u16, String) {
    let (status, text) = get(gm, "/api/gm/room-code", "").await;
    assert_eq!(status, 200, "{text}");
    let body = json!({"expectVersion": body_json(&text)["roomVersion"]}).to_string();
    raw_req_body(gm, "POST", "/api/gm/room-code/rotate", None, "", &body).await
}

async fn rotate(gm: SocketAddr) -> String {
    let (status, text) = rotate_req(gm).await;
    assert_eq!(status, 200, "{text}");
    body_json(&text)["code"].as_str().unwrap().to_string()
}

/// A guest socket and every text frame it got, including the opening snapshot.
async fn guest_socket(addr: SocketAddr, code: &str) -> (Ws, Vec<String>) {
    let (mut ws, _) = connect_async(format!("ws://{addr}/ws/room?room={code}")).await.expect("guest socket opens");
    let first = match tokio::time::timeout(Duration::from_secs(5), ws.next()).await.unwrap().unwrap().unwrap() {
        Message::Text(t) => t.to_string(),
        other => panic!("{other:?}"),
    };
    (ws, vec![first])
}

/// Every text frame until the server closes the socket.
async fn raw_until_closed(ws: &mut Ws) -> Vec<String> {
    let mut seen = Vec::new();
    loop {
        match tokio::time::timeout(Duration::from_secs(5), ws.next()).await.expect("server never closed the socket") {
            Some(Ok(Message::Text(t))) => seen.push(t.to_string()),
            Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return seen,
            Some(Ok(_)) => {}
        }
    }
}

#[tokio::test]
async fn rotation_never_shows_a_revoked_guest_socket_the_new_code_or_a_join_url() {
    let s = server_with(Some("https://family-party.trycloudflare.com")).await;
    let old = room_code(s.gm).await;
    let mut phones = Vec::new();
    for _ in 0..12 {
        phones.push(guest_socket(s.guest, &old).await);
    }
    // A seated phone too, so the rotation's snapshot has news in it.
    send(&mut phones[0].0, json!({"type": "join-seat", "memberId": "grandma-rose", "deviceKey": "phone-grandma-0123456789abcdef"})).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    let new = rotate(s.gm).await;
    for (i, (ws, opening)) in phones.iter_mut().enumerate() {
        let mut frames = std::mem::take(opening);
        frames.extend(raw_until_closed(ws).await);
        for f in &frames {
            assert!(!f.contains(&new), "phone {i} saw the replacement code: {f}");
            assert!(!f.contains("trycloudflare.com"), "phone {i} saw a join URL: {f}");
            let v: Value = serde_json::from_str(f).unwrap();
            if v["type"] == "snapshot" {
                assert_eq!(v["room"]["joinUrl"], "", "phone {i}: guest snapshots carry no joinUrl");
            }
        }
        // Revoked means revoked: after `kicked`, nothing else is written.
        let kicked = frames.iter().position(|f| f.contains("\"kicked\"")).unwrap_or_else(|| panic!("phone {i} never kicked: {frames:?}"));
        assert_eq!(kicked, frames.len() - 1, "phone {i} got frames after its kick: {frames:?}");
    }
    // The TV and the GM still get the new QR on the GM port.
    let (_, tv) = get(s.gm, "/api/room/info", "").await;
    assert_eq!(body_json(&tv)["joinUrl"], format!("https://family-party.trycloudflare.com/play?room={new}"));
    // Guest room info: no join URL, no code, no LAN address.
    let (status, text) = get(s.guest, &format!("/api/room/info?room={new}"), &via_tunnel("198.51.100.9")).await;
    assert_eq!(status, 200, "{text}");
    assert_eq!(body_json(&text)["joinUrl"], "");
    assert!(!text.contains(&new) && !text.contains("trycloudflare") && !text.contains("192.168."), "{text}");
}

#[tokio::test]
async fn guest_room_info_never_carries_the_lan_address() {
    let s = server().await; // no public base: the TV QR is the LAN /play
    let code = room_code(s.gm).await;
    let (status, text) = get(s.guest, &format!("/api/room/info?room={code}"), "").await;
    assert_eq!(status, 200, "{text}");
    assert_eq!(body_json(&text)["joinUrl"], "", "{text}");
    assert!(!text.contains("192.168.1.10") && !text.contains(&code), "{text}");
    let (_, guest_ws) = guest_socket(s.guest, &code).await;
    assert!(!guest_ws[0].contains("192.168.1.10"), "{}", guest_ws[0]);
    // The LAN TV keeps its QR.
    let (_, tv) = get(s.gm, "/api/room/info", "").await;
    assert_eq!(body_json(&tv)["joinUrl"], "http://192.168.1.10:3001/play");
}

// ---------------------------------------------------------------------------
// Round 1 (#137 review): GM listener refuses ANY X-Forwarded-For
// ---------------------------------------------------------------------------

#[tokio::test]
async fn gm_listener_refuses_any_forwarded_for_even_loopback() {
    let s = server().await;
    for value in ["127.0.0.1", "::1", "127.0.0.1, 127.0.0.1"] {
        for (header, path) in [("x-forwarded-for", "/api/gm/overview"), ("x-forwarded-for", "/gm/studio"), ("x-real-ip", "/api/gm/overview")] {
            let (status, text) = get(s.gm, path, &format!("{header}: {value}\r\n")).await;
            assert_eq!(status, 403, "{path} with {header}: {value}: {text}");
        }
        assert_eq!(ws_status(s.gm, "/ws/gm", &[("x-forwarded-for", value)]).await, 403, "/ws/gm with x-forwarded-for: {value}");
    }
    let (status, _) = get(s.gm, "/api/gm/overview", "forwarded: for=127.0.0.1\r\n").await;
    assert_eq!(status, 403, "RFC 7239 for=127.0.0.1");
    // Control: no proxy header, from this computer.
    assert_eq!(get(s.gm, "/api/gm/overview", "").await.0, 200);
    assert_eq!(ws_status(s.gm, "/ws/gm", &[]).await, 101);
}

// ---------------------------------------------------------------------------
// Round 1 (#137 review): guest assets need a room or invite session
// ---------------------------------------------------------------------------

/// Grandma's invite token, read on the GM port.
async fn invite_token(gm: SocketAddr) -> String {
    let (status, text) = get(gm, "/api/gm/overview", "").await;
    assert_eq!(status, 200, "{text}");
    let v = body_json(&text);
    v["invites"].as_array().unwrap().iter().find(|i| i["memberId"] == "grandma-rose" && i["revoked"] == false).expect("invite")["token"]
        .as_str()
        .unwrap()
        .to_string()
}

/// The `name=value` of the response's `Set-Cookie` for `name`.
fn set_cookie(text: &str, name: &str) -> Option<String> {
    let head = text.split_once("\r\n\r\n").map_or(text, |(h, _)| h);
    head.lines()
        .filter_map(|l| l.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case("set-cookie")).map(|(_, v)| v.trim()))
        .find(|v| v.starts_with(&format!("{name}=")))
        .map(|v| v.split(';').next().unwrap().to_string())
}

fn cookie_line(text: &str, name: &str) -> String {
    let head = text.split_once("\r\n\r\n").map_or(text, |(h, _)| h);
    head.lines().find(|l| l.to_ascii_lowercase().starts_with("set-cookie:") && l.contains(&format!("{name}="))).unwrap_or_default().to_string()
}

#[tokio::test]
async fn guest_assets_need_a_room_or_invite_session() {
    let s = server().await;
    let code = room_code(s.gm).await;
    let token = invite_token(s.gm).await;

    // Bare: refused (the play bundle is not public without the code).
    assert_eq!(get(s.guest, "/assets/app.js", "").await.0, 403);
    assert_eq!(get(s.guest, "/assets/app.js", "cookie: rr_play=forged\r\n").await.0, 403);
    assert_eq!(get(s.guest, &format!("/assets/app.js?room={}", wrong_code(&code)), "").await.0, 403);
    assert_eq!(get(s.guest, "/assets/app.js?invite=not-a-token", "").await.0, 403);

    // /play with the code sets an HttpOnly, SameSite=Lax session cookie for the assets.
    let (status, page) = get(s.guest, &format!("/play?room={code}"), "").await;
    assert_eq!(status, 200);
    let play = set_cookie(&page, "rr_play").expect("/play sets the asset session cookie");
    let line = cookie_line(&page, "rr_play").to_ascii_lowercase();
    assert!(line.contains("httponly") && line.contains("samesite=lax") && line.contains("path=/"), "{line}");
    assert!(!play.contains(&code), "the cookie is not the code itself: {play}");
    let (status, js) = get(s.guest, "/assets/app.js", &format!("cookie: {play}\r\n")).await;
    assert_eq!(status, 200, "{js}");
    assert!(js.ends_with("console.log(1)"), "{js}");
    // A refused /play sets nothing.
    assert!(set_cookie(&get(s.guest, "/play", "").await.1, "rr_play").is_none());

    // Through the tunnel (https at the edge) the cookie is also Secure.
    let (_, tunnelled) = get(s.guest, &format!("/play?room={code}"), "cf-connecting-ip: 198.51.100.9\r\nx-forwarded-proto: https\r\n").await;
    assert!(cookie_line(&tunnelled, "rr_play").to_ascii_lowercase().contains("secure"), "{tunnelled}");

    // /submit with a valid invite does the same for the portal.
    let (status, portal) = get(s.guest, &format!("/submit?invite={token}"), "").await;
    assert_eq!(status, 200, "{portal}");
    let sub = set_cookie(&portal, "rr_submit").expect("/submit sets the asset session cookie");
    assert!(!sub.contains(&token), "the cookie is not the invite token itself: {sub}");
    assert_eq!(get(s.guest, "/assets/app.js", &format!("cookie: {sub}\r\n")).await.0, 200);
    assert_eq!(get(s.guest, &format!("/assets/app.js?invite={token}"), "").await.0, 200);
    // A missing or unknown invite gets a small refusal page, not the SPA, and no cookie.
    for p in ["/submit", "/submit?invite=not-a-real-token"] {
        let (status, text) = get(s.guest, p, "").await;
        assert!(status == 403 || status == 400, "{p}: {status}");
        assert!(!text.contains("id=\"root\"") && set_cookie(&text, "rr_submit").is_none(), "{p}: {text}");
    }

    // Rotating the room code retires the old room cookie; the invite cookie is unaffected.
    let new = rotate(s.gm).await;
    assert_eq!(get(s.guest, "/assets/app.js", &format!("cookie: {play}\r\n")).await.0, 403, "old room cookie after rotation");
    assert_eq!(get(s.guest, "/assets/app.js", &format!("cookie: {sub}\r\n")).await.0, 200);
    let (_, fresh) = get(s.guest, &format!("/play?room={new}"), "").await;
    let play2 = set_cookie(&fresh, "rr_play").unwrap();
    assert_eq!(get(s.guest, "/assets/app.js", &format!("cookie: {play2}\r\n")).await.0, 200);
    // Rotating Grandma's invite retires the invite cookie.
    let (status, _) = raw_req(s.gm, "POST", "/api/gm/members/grandma-rose/rotate-token", None, "").await;
    assert_eq!(status, 200);
    assert_eq!(get(s.guest, "/assets/app.js", &format!("cookie: {sub}\r\n")).await.0, 403, "old invite cookie after rotation");
    // The GM port serves its assets as before.
    assert_eq!(get(s.gm, "/assets/app.js", "").await.0, 200);
}

// ---------------------------------------------------------------------------
// Seat takeover: a valid code still cannot steal a connected player's seat
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_guest_phone_cannot_steal_a_connected_seat_but_the_same_phone_can_reconnect() {
    let s = server().await;
    let code = room_code(s.gm).await;
    let path = format!("/ws/room?room={code}");
    let grandma_key = "phone-grandma-0123456789abcdef";
    let cousin_key = "phone-cousin-0123456789abcdef0";

    let mut grandma = ws_try(s.guest, &path, &[]).await.unwrap();
    send(&mut grandma, json!({"type": "join-seat", "memberId": "grandma-rose", "deviceKey": grandma_key})).await;
    assert_eq!(join_answer(&mut grandma).await["type"], "seat-assigned");

    // Another phone with the code: no key, or its own key, cannot take the seat.
    let mut cousin = ws_try(s.guest, &path, &[]).await.unwrap();
    for msg in [
        json!({"type": "join-seat", "memberId": "grandma-rose"}),
        json!({"type": "join-seat", "memberId": "grandma-rose", "deviceKey": cousin_key}),
    ] {
        send(&mut cousin, msg).await;
        let e = join_answer(&mut cousin).await;
        assert_eq!(e["type"], "error", "{e}");
        assert_eq!(e["code"], "seat_taken", "{e}");
    }
    let (_, text) = get(s.guest, &format!("/api/room/info?room={code}"), "").await;
    assert!(connected(&body_json(&text), "grandma-rose"), "Grandma is still seated: {text}");

    // Grandma's own phone reloads (same device key): it reclaims at once and
    // the old tab is told it was superseded (master's reconnect semantics).
    let mut grandma2 = ws_try(s.guest, &path, &[]).await.unwrap();
    send(&mut grandma2, json!({"type": "join-seat", "memberId": "grandma-rose", "deviceKey": grandma_key})).await;
    assert_eq!(join_answer(&mut grandma2).await["type"], "seat-assigned");
    let old = drain_until_closed(&mut grandma).await;
    assert!(old.iter().any(|m| *m == json!({"type": "kicked", "reason": "reclaimed"})), "{old:?}");

    // Once Grandma leaves, the seat is free for whoever picks it.
    send(&mut grandma2, json!({"type": "leave-seat"})).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    send(&mut cousin, json!({"type": "join-seat", "memberId": "grandma-rose", "deviceKey": cousin_key})).await;
    assert_eq!(join_answer(&mut cousin).await["type"], "seat-assigned");

    // The trusted LAN (the GM port) keeps master's rule: the newest claimant wins.
    let mut lan = ws_try(s.gm, "/ws/room", &[]).await.unwrap();
    send(&mut lan, json!({"type": "join-seat", "memberId": "grandma-rose"})).await;
    assert_eq!(join_answer(&mut lan).await["type"], "seat-assigned");
    let old = drain_until_closed(&mut cousin).await;
    assert!(old.iter().any(|m| *m == json!({"type": "kicked", "reason": "reclaimed"})), "{old:?}");
}

#[tokio::test]
async fn rotating_the_code_refuses_the_old_one_and_closes_guest_sockets() {
    let s = server().await;
    let old_code = room_code(s.gm).await;
    let mut phone = ws_try(s.guest, &format!("/ws/room?room={old_code}"), &[]).await.unwrap();
    let mut lan_tv = ws_try(s.gm, "/ws/room", &[]).await.unwrap();

    let (status, text) = rotate_req(s.gm).await;
    assert_eq!(status, 200, "{text}");
    let new_code = body_json(&text)["code"].as_str().unwrap().to_string();
    assert_ne!(new_code, old_code);
    assert_eq!(room_code(s.gm).await, new_code);

    let seen = drain_until_closed(&mut phone).await;
    assert!(seen.iter().any(|m| m["type"] == "kicked"), "the guest socket is told and closed: {seen:?}");
    assert_eq!(get(s.guest, &format!("/api/room/info?room={old_code}"), "").await.0, 403);
    assert_eq!(get(s.guest, &format!("/api/room/info?room={new_code}"), "").await.0, 200);
    // The LAN TV stays connected and still answers.
    send(&mut lan_tv, json!({"type": "ping", "ts": 1.0})).await;
    loop {
        if recv(&mut lan_tv).await["type"] == "pong" {
            break;
        }
    }
}

// ---------------------------------------------------------------------------
// Round 2 (#137 re-check): edge caches and encoded invites
// ---------------------------------------------------------------------------

/// The value of response header `name` (all copies, comma-joined), lowercased.
fn header_value(text: &str, name: &str) -> String {
    let head = text.split_once("\r\n\r\n").map_or(text, |(h, _)| h);
    head.lines()
        .filter_map(|l| l.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case(name)).map(|(_, v)| v.trim().to_ascii_lowercase()))
        .collect::<Vec<_>>()
        .join(", ")
}

/// A CDN in front of the tunnel (Cloudflare caches `.js` by default) must
/// never store a session-gated guest response and replay it to a request
/// without the cookie: every guest-listener page, asset and room API answer
/// is `private, no-store` and varies on `Cookie`.
#[tokio::test]
async fn guest_listener_responses_are_private_no_store_and_vary_on_cookie() {
    let s = server().await;
    let code = room_code(s.gm).await;
    let token = invite_token(s.gm).await;
    let (_, page) = get(s.guest, &format!("/play?room={code}"), "").await;
    let play = set_cookie(&page, "rr_play").unwrap();
    let (_, portal) = get(s.guest, &format!("/submit?invite={token}"), "").await;
    let sub = set_cookie(&portal, "rr_submit").unwrap();
    let cases = [
        ("/assets/app.js".to_string(), format!("cookie: {play}\r\n"), 200),
        ("/assets/app.js".to_string(), format!("cookie: {sub}\r\n"), 200),
        (format!("/assets/app.js?invite={token}"), String::new(), 200),
        (format!("/assets/app.js?room={code}"), String::new(), 200),
        ("/assets/app.js".to_string(), String::new(), 403),
        (format!("/play?room={code}"), String::new(), 200),
        ("/play".to_string(), String::new(), 403),
        (format!("/api/room/info?room={code}"), String::new(), 200),
        (format!("/submit?invite={token}"), String::new(), 200),
        ("/submit".to_string(), String::new(), 400),
    ];
    for (path, headers, want) in cases {
        let (status, text) = get(s.guest, &path, &headers).await;
        assert_eq!(status, want, "{path}: {text}");
        let cache = header_value(&text, "cache-control");
        assert!(cache.contains("private") && cache.contains("no-store"), "{path} ({headers:?}): cache-control {cache:?}");
        assert!(header_value(&text, "vary").split(',').any(|v| v.trim() == "cookie"), "{path} ({headers:?}): no Vary: Cookie");
    }
}

/// A mail client or chat app may percent-encode the invite link; `/submit`
/// and the asset session decode `invite` the same way the portal API does.
#[tokio::test]
async fn a_percent_encoded_invite_opens_the_portal() {
    let s = server().await;
    let token = invite_token(s.gm).await;
    let encoded: String = token.bytes().map(|b| format!("%{b:02X}")).collect();
    let (status, text) = get(s.guest, &format!("/submit?invite={encoded}"), "").await;
    assert_eq!(status, 200, "{text}");
    assert!(set_cookie(&text, "rr_submit").is_some(), "{text}");
    assert_eq!(get(s.guest, &format!("/assets/app.js?invite={encoded}"), "").await.0, 200);
}

/// #132 (PR #137 B2 fold-in): a wrong-method request to the invite portal
/// gets a 405 that is just as private as every other guest answer.
#[tokio::test]
async fn submit_method_refusals_are_private_no_store_and_vary_on_cookie() {
    let s = server().await;
    let token = invite_token(s.gm).await;
    for path in [
        format!("/submit?invite={token}"),
        "/submit".to_string(),
        format!("/submit/x?invite={token}"),
        // Round 1 (Codex B): the bare trailing slash too.
        "/submit/".to_string(),
        format!("/submit/?invite={token}"),
    ] {
        for method in ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"] {
            let (status, text) = raw_req(s.guest, method, &path, None, "").await;
            assert_eq!(status, 405, "{method} {path}: {text}");
            let cache = header_value(&text, "cache-control");
            assert!(cache.contains("private") && cache.contains("no-store"), "{method} {path}: cache-control {cache:?}");
            assert!(header_value(&text, "vary").split(',').any(|v| v.trim() == "cookie"), "{method} {path}: no Vary: Cookie");
        }
    }
    // And `/submit/` serves the portal like `/submit`, privately.
    let (status, text) = raw_req(s.guest, "GET", &format!("/submit/?invite={token}"), None, "").await;
    assert_eq!(status, 200, "GET /submit/: {text}");
    assert!(header_value(&text, "cache-control").contains("no-store"), "GET /submit/: {text}");
}

// ---------------------------------------------------------------------------
// DER-71: a phone on the Quick Tunnel completes the whole /submit portal
// ---------------------------------------------------------------------------

const QUICK_HOST: &str = "family-party.trycloudflare.com";

/// What cloudflared adds to every request it forwards to `127.0.0.1:3002`
/// (plus the `Origin` a phone's browser sends for a same-origin fetch).
fn quick_tunnel_headers(cookie: Option<&str>) -> String {
    let cookie = cookie.map(|c| format!("Cookie: {c}\r\n")).unwrap_or_default();
    format!(
        "Origin: https://{QUICK_HOST}\r\nX-Forwarded-Proto: https\r\nX-Forwarded-Host: {QUICK_HOST}\r\nX-Forwarded-For: 198.51.100.23\r\ncf-connecting-ip: 198.51.100.23\r\ncf-ray: 8f00-IAD\r\n{cookie}"
    )
}

/// One raw HTTP/1.1 request with an arbitrary body through the Quick Tunnel host.
async fn tunnel_req(addr: SocketAddr, method: &str, path: &str, content_type: Option<&str>, body: &[u8], cookie: Option<&str>) -> (u16, String) {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let ctype = content_type.map(|c| format!("Content-Type: {c}\r\n")).unwrap_or_default();
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: {QUICK_HOST}\r\n{}{ctype}Content-Length: {}\r\nConnection: close\r\n\r\n",
        quick_tunnel_headers(cookie),
        body.len()
    );
    s.write_all(head.as_bytes()).await.unwrap();
    s.write_all(body).await.unwrap();
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).await.unwrap();
    let text = String::from_utf8_lossy(&buf).to_string();
    (text.split_whitespace().nth(1).unwrap().parse().unwrap(), text)
}

fn tiny_jpeg() -> Vec<u8> {
    let (w, h) = (8u32, 8u32);
    let pixels: Vec<u8> = (0..w * h).flat_map(|i| [(i * 4) as u8, 120, 200]).collect();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90).encode(&pixels, w, h, image::ExtendedColorType::Rgb8).unwrap();
    jpeg
}

const BOUNDARY: &str = "----rr-der71-boundary";

fn multipart(parts: &[(&str, Option<&str>, &str, &[u8])]) -> Vec<u8> {
    let mut body = Vec::new();
    for (name, filename, ctype, data) in parts {
        body.extend_from_slice(format!("--{BOUNDARY}\r\n").as_bytes());
        let disp = match filename {
            Some(f) => format!("Content-Disposition: form-data; name=\"{name}\"; filename=\"{f}\"\r\n"),
            None => format!("Content-Disposition: form-data; name=\"{name}\"\r\n"),
        };
        body.extend_from_slice(disp.as_bytes());
        body.extend_from_slice(format!("Content-Type: {ctype}\r\n\r\n").as_bytes());
        body.extend_from_slice(data);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{BOUNDARY}--\r\n").as_bytes());
    body
}

#[tokio::test]
async fn a_phone_on_the_quick_tunnel_completes_the_whole_submit_portal() {
    let s = server().await;
    let token = invite_token(s.gm).await;
    let json = Some("application/json");
    let mp = format!("multipart/form-data; boundary={BOUNDARY}");

    // The texted link: https://family-party.trycloudflare.com/submit?invite=<token>
    let (status, page) = tunnel_req(s.guest, "GET", &format!("/submit?invite={token}"), None, b"", None).await;
    assert_eq!(status, 200, "{page}");
    assert!(page.contains("id=\"root\""), "the SPA shell: {page}");
    let line = cookie_line(&page, "rr_submit").to_ascii_lowercase();
    assert!(line.contains("secure") && line.contains("httponly") && line.contains("samesite=lax"), "{line}");
    let cookie = set_cookie(&page, "rr_submit").expect("asset session cookie");
    let c = Some(cookie.as_str());

    // The SPA's bundle and icons, then its health check and session.
    assert_eq!(tunnel_req(s.guest, "GET", "/assets/app.js", None, b"", c).await.0, 200);
    let (status, health) = tunnel_req(s.guest, "GET", "/api/health", None, b"", c).await;
    assert_eq!(status, 200, "{health}");
    assert_eq!(body_json(&health)["mode"], "submit-only");
    let (status, session) = tunnel_req(s.guest, "GET", &format!("/api/submit/{token}/session"), None, b"", c).await;
    assert_eq!(status, 200, "{session}");
    let session = body_json(&session);
    assert_eq!(session["member"]["id"], "grandma-rose");

    // Avatar, selfie upload and read-back.
    let (status, text) = tunnel_req(s.guest, "PUT", &format!("/api/submit/{token}/avatar"), json, br#"{"bodyColor":"lavender","hat":"party"}"#, c).await;
    assert_eq!(status, 200, "{text}");
    let jpeg = tiny_jpeg();
    let (status, text) = tunnel_req(s.guest, "POST", &format!("/api/submit/{token}/avatar/selfie"), Some(&mp), &multipart(&[("file", Some("selfie.jpg"), "image/jpeg", &jpeg)]), c).await;
    assert_eq!(status, 200, "selfie upload: {text}");
    assert_eq!(tunnel_req(s.guest, "GET", &format!("/api/submit/{token}/avatar/selfie"), None, b"", c).await.0, 200);

    // A photo drop with a caption, its file, then deleting it.
    let (status, text) = tunnel_req(
        s.guest,
        "POST",
        &format!("/api/submit/{token}/media"),
        Some(&mp),
        &multipart(&[("caption", None, "text/plain", b"Beach day"), ("file", Some("beach.jpg"), "image/jpeg", &jpeg)]),
        c,
    )
    .await;
    assert_eq!(status, 200, "photo upload: {text}");
    let item = body_json(&text)["id"].as_str().expect("media id").to_string();
    assert_eq!(tunnel_req(s.guest, "GET", &format!("/api/submit/{token}/media/{item}/file"), None, b"", c).await.0, 200);
    let (status, text) = tunnel_req(s.guest, "POST", &format!("/api/submit/{token}/media"), Some(&mp), &multipart(&[("file", Some("keep.jpg"), "image/jpeg", &jpeg)]), c).await;
    assert_eq!(status, 200, "second photo: {text}");
    let (status, text) = tunnel_req(s.guest, "DELETE", &format!("/api/submit/{token}/media/{item}"), None, b"", c).await;
    assert_eq!(status, 200, "delete photo: {text}");

    // A prompt answer and a survey answer (then deleting each).
    let (status, text) = tunnel_req(s.guest, "POST", &format!("/api/submit/{token}/prompts"), json, br#"{"category":"inside-joke","promptText":"","answerText":"the llama"}"#, c).await;
    assert_eq!(status, 200, "prompt: {text}");
    let prompt = body_json(&text)["id"].as_str().expect("prompt id").to_string();
    let q = session["surveyQuestions"].as_array().unwrap().iter().find(|q| q["kind"] != "most-likely" && q["kind"] != "mostLikely" && !q["choices"].as_array().unwrap().is_empty()).expect("a choice question");
    let qid = q["id"].as_str().unwrap();
    let (status, text) = tunnel_req(s.guest, "PUT", &format!("/api/submit/{token}/survey/{qid}"), json, br#"{"selectedChoice":0}"#, c).await;
    assert_eq!(status, 200, "survey answer: {text}");
    assert_eq!(tunnel_req(s.guest, "DELETE", &format!("/api/submit/{token}/prompts/{prompt}"), None, b"", c).await.0, 200);
    assert_eq!(tunnel_req(s.guest, "DELETE", &format!("/api/submit/{token}/survey/{qid}"), None, b"", c).await.0, 200);

    // The GM sees what arrived, on the GM port only.
    let (_, ov) = get(s.gm, "/api/gm/overview", "").await;
    let ov = body_json(&ov);
    let mine = ov["media"].as_array().unwrap().iter().filter(|m| m["memberId"] == "grandma-rose").count();
    assert!(mine >= 1, "{ov}");

    // GM isolation holds for the same tunnel traffic.
    for (method, path) in [("GET", "/api/gm/overview"), ("POST", "/api/gm/settings"), ("GET", "/gm/studio"), ("GET", "/gm")] {
        let body: &[u8] = if method == "POST" { b"{}" } else { b"" };
        let (status, text) = tunnel_req(s.guest, method, path, json, body, c).await;
        assert_eq!(status, 404, "{method} {path} on :3002 through the quick tunnel: {text}");
        let (status, text) = raw_req(s.gm, method, path, Some(QUICK_HOST), &quick_tunnel_headers(None)).await;
        assert_eq!(status, 403, "{method} {path} on :3001 with a trycloudflare Host: {text}");
    }
}
