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
    let dir = tempfile::tempdir().unwrap();
    let dist = dir.path().join("dist");
    std::fs::create_dir_all(dist.join("assets")).unwrap();
    std::fs::write(dist.join("index.html"), "<!doctype html><div id=\"root\"></div>").unwrap();
    std::fs::write(dist.join("assets/app.js"), "console.log(1)").unwrap();
    let mut config = Config::new(dir.path().join("local"));
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    config.lan_app_base_url = "http://192.168.1.10:3001".into();
    config.web_dist = Some(dist);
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
    let mut s = TcpStream::connect(addr).await.unwrap();
    let host = host.map(str::to_string).unwrap_or_else(|| addr.to_string());
    let body = if method == "GET" || method == "HEAD" || method == "DELETE" { "" } else { "{}" };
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
    // Static assets stay public (the /submit page needs them too).
    assert_eq!(get(s.guest, "/assets/app.js", "").await.0, 200);

    // A browser page from the same origin (any tunnel hostname) may connect; a
    // page from another site may not (cross-site WebSocket hijacking).
    let same_origin = format!("http://{}", s.guest);
    assert_eq!(ws_status(s.guest, &format!("/ws/room?room={code}"), &[("origin", &same_origin)]).await, 101);
    assert_eq!(ws_status(s.guest, &format!("/ws/room?room={code}"), &[("origin", "https://evil.example")]).await, 403);

    // The submit portal keeps working on the same listener with its own invite token.
    assert_eq!(get(s.guest, "/submit", "").await.0, 200);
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

#[tokio::test]
async fn a_global_failure_limit_holds_across_many_ips() {
    let s = server().await;
    let code = room_code(s.gm).await;
    let wrong = wrong_code(&code);

    // One wrong guess from each of many addresses: no single IP is ever over
    // its own limit, but the room as a whole must stop answering.
    let mut tripped = None;
    for i in 0..1000u32 {
        let ip = format!("10.{}.{}.{}", 200 + i / 65536, (i / 256) % 256, i % 256);
        let (status, text) = get(s.guest, &format!("/ws/room?room={wrong}"), &via_tunnel(&ip)).await;
        match status {
            403 => {}
            429 => {
                tripped = Some(i);
                break;
            }
            other => panic!("guess {i} returned {other}: {text}"),
        }
    }
    let i = tripped.expect("1000 wrong codes from 1000 IPs were never rate-limited");
    assert!(i >= 20, "the global limit tripped after only {i} failures");

    // While it holds, a fresh IP with the right code is refused too.
    assert_eq!(get(s.guest, &format!("/api/room/info?room={code}"), &via_tunnel("203.0.113.200")).await.0, 429);
    // The LAN TV on the GM port is unaffected.
    assert_eq!(get(s.gm, "/api/room/info", "").await.0, 200);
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

    let (status, text) = raw_req(s.gm, "POST", "/api/gm/room-code/rotate", None, "").await;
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
