//! Live-room tests on real TCP listeners (OS-assigned ports) with real
//! WebSocket clients: port isolation, the tunnel guard, seat claim/reclaim,
//! guests, clamping, cooldowns and GM-only commands.

use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use futures_util::{SinkExt, StreamExt};
use rewind_rumble_server::lobby::{self, Channel, Listener, Outbound, RoomClientMessage, RoomServerMessage, MAX_GUESTS};
use rewind_rumble_server::model::StoredFile;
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
    state: AppState,
    gm: SocketAddr,
    submit: SocketAddr,
    task: tokio::task::JoinHandle<std::io::Result<()>>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Real listeners with the fictional demo family seeded.
async fn server() -> Server {
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::new(dir.path().join("local"));
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    config.lan_app_base_url = "http://192.168.1.10:3001".into();
    let state = AppState::new(config).unwrap();
    let res = gm_app(state.clone())
        .oneshot(Request::builder().method(Method::POST).uri("/api/gm/seed-demo").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let gm = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let submit = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (gm_addr, submit_addr) = (gm.local_addr().unwrap(), submit.local_addr().unwrap());
    let task = tokio::spawn(rewind_rumble_server::run(state.clone(), gm, submit));
    Server { _dir: dir, state, gm: gm_addr, submit: submit_addr, task }
}

async fn raw(addr: SocketAddr, path: &str, extra_headers: &str) -> (u16, String) {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let req = format!(
        "GET {path} HTTP/1.1\r\nHost: {addr}\r\n{extra_headers}Connection: close\r\n\r\n"
    );
    s.write_all(req.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).await.unwrap();
    let text = String::from_utf8_lossy(&buf).to_string();
    (text.split_whitespace().nth(1).unwrap().parse().unwrap(), text)
}

fn body_json(text: &str) -> Value {
    let body = text.split_once("\r\n\r\n").map(|(_, b)| b).unwrap_or("");
    serde_json::from_str(body).unwrap_or_else(|e| panic!("not JSON ({e}): {body}"))
}

async fn room_info(addr: SocketAddr) -> Value {
    let (code, text) = raw(addr, "/api/room/info", "").await;
    assert_eq!(code, 200, "{text}");
    body_json(&text)
}

/// The room's `roomVersion` now (what a GM tap is made against).
async fn room_version(addr: SocketAddr) -> u64 {
    room_info(addr).await["roomVersion"].as_u64().expect("roomVersion")
}

const UPGRADE: &str = "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";

async fn ws(addr: SocketAddr, path: &str) -> Ws {
    let (mut ws, _) = connect_async(format!("ws://{addr}{path}")).await.expect("ws connect");
    let first = recv(&mut ws).await;
    assert_eq!(first["type"], "snapshot", "{first}");
    ws
}

/// HTTP status of a refused WebSocket handshake.
async fn ws_refused(addr: SocketAddr, path: &str, headers: &[(&str, &str)]) -> u16 {
    let mut req = format!("ws://{addr}{path}").into_client_request().unwrap();
    for (k, v) in headers {
        req.headers_mut().insert(
            axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(),
            v.parse().unwrap(),
        );
    }
    match connect_async(req).await {
        Ok(_) => panic!("{path} with {headers:?} was upgraded"),
        Err(tokio_tungstenite::tungstenite::Error::Http(resp)) => resp.status().as_u16(),
        Err(e) => panic!("unexpected handshake error: {e}"),
    }
}

async fn send(ws: &mut Ws, v: Value) {
    ws.send(Message::Text(v.to_string().into())).await.unwrap();
}

async fn send_text(ws: &mut Ws, t: &str) {
    ws.send(Message::Text(t.to_string().into())).await.unwrap();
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

/// Next message whose `type` is `ty`, skipping others.
async fn recv_type(ws: &mut Ws, ty: &str) -> Value {
    loop {
        let v = recv(ws).await;
        if v["type"] == ty {
            return v;
        }
    }
}

/// Next message that is not a `snapshot`.
async fn recv_event(ws: &mut Ws) -> Value {
    loop {
        let v = recv(ws).await;
        if v["type"] != "snapshot" {
            return v;
        }
    }
}

/// Next snapshot satisfying `pred`.
async fn snapshot_where(ws: &mut Ws, pred: impl Fn(&Value) -> bool) -> Value {
    loop {
        let v = recv_type(ws, "snapshot").await;
        if pred(&v["room"]) {
            return v["room"].clone();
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

fn player<'a>(room: &'a Value, id: &str) -> Option<&'a Value> {
    room["players"].as_array().unwrap().iter().find(|p| p["memberId"] == id)
}

fn connected(room: &Value, id: &str) -> bool {
    player(room, id).is_some_and(|p| p["connected"] == true)
}

// ---------------------------------------------------------------------------
// Isolation
// ---------------------------------------------------------------------------

#[tokio::test]
async fn room_routes_are_guarded_on_the_gm_port_and_need_a_code_on_the_guest_port() {
    let s = server().await;

    let info = room_info(s.gm).await;
    assert_eq!(info["joinUrl"], "http://192.168.1.10:3001/play");
    assert_eq!(info["eventTitle"], "The Demo Family 2026 Wrapped");
    assert_eq!(info["phase"], "lobby");
    assert_eq!(info["qrSnapped"], false);
    assert_eq!(info["rosterChoices"].as_array().unwrap().len(), 8);
    assert_eq!(info["rosterChoices"][0]["memberId"], "grandma-rose");
    assert_eq!(info["rosterChoices"][0]["avatar"]["hat"], "crown");
    assert_eq!(info["players"].as_array().unwrap().len(), 0);
    let (_, text) = raw(s.gm, "/api/room/info", "").await;
    assert!(!text.contains("token"), "room info must never carry invite tokens: {text}");

    for path in ["/api/room/info", "/ws/room", "/ws/gm"] {
        // #131: the guest (submit) port mounts the phone surface behind the
        // room join code (403 without one, tests/guest.rs); /ws/gm never (404).
        let expected = if path == "/ws/gm" { 404 } else { 403 };
        let (code, text) = raw(s.submit, path, "").await;
        assert_eq!(code, expected, "{path} on the submit port without a room code: {text}");
        let (code, _) = raw(s.submit, path, UPGRADE).await;
        assert_eq!(code, expected, "{path} upgrade on the submit port without a room code");
        for bad in [
            "cf-connecting-ip: 203.0.113.7\r\n",
            "x-forwarded-for: 203.0.113.7\r\n",
            "tailscale-funnel-request: ?1\r\n",
            "x-forwarded-host: family.trycloudflare.com\r\n",
        ] {
            let (code, text) = raw(s.gm, path, &format!("{UPGRADE}{bad}")).await;
            assert_eq!(code, 403, "{path} with {bad:?}: {text}");
        }
        // Public Host header (DNS rebinding / tunnel without proxy headers).
        let mut st = TcpStream::connect(s.gm).await.unwrap();
        st.write_all(format!("GET {path} HTTP/1.1\r\nHost: family.trycloudflare.com\r\n{UPGRADE}\r\n").as_bytes()).await.unwrap();
        let mut buf = vec![0u8; 64];
        let n = st.read(&mut buf).await.unwrap();
        assert!(String::from_utf8_lossy(&buf[..n]).starts_with("HTTP/1.1 403"), "{path} public Host");
    }
    for path in ["/ws/room", "/ws/gm"] {
        assert_eq!(ws_refused(s.gm, path, &[("cf-connecting-ip", "203.0.113.7")]).await, 403);
        assert_eq!(ws_refused(s.gm, path, &[("x-forwarded-for", "203.0.113.7")]).await, 403);
        // Cross-site WebSocket hijacking from a page on the internet.
        assert_eq!(ws_refused(s.gm, path, &[("origin", "https://evil.example")]).await, 403);
        assert_eq!(ws_refused(s.submit, path, &[]).await, if path == "/ws/gm" { 404 } else { 403 });
    }
    // A page served from the LAN may connect.
    let mut req = format!("ws://{}/ws/room", s.gm).into_client_request().unwrap();
    req.headers_mut().insert("origin", "http://192.168.1.10:3001".parse().unwrap());
    assert!(connect_async(req).await.is_ok());
}

#[tokio::test]
async fn snapshot_selfie_urls_use_the_room_route() {
    let s = server().await;
    {
        let mut store = s.state.store.lock().await;
        let dir = store.member_dir("grandma-rose");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("selfie.png"), b"\x89PNG\r\n\x1a\nfake").unwrap();
        store.member_mut("grandma-rose").unwrap().selfie = Some(StoredFile {
            file_name: "selfie.png".into(),
            mime_type: "image/png".into(),
            size_bytes: 12,
            exif_stripped: true,
            updated_at: "2026-12-01T00:00:00.000Z".into(),
        });
    }
    let info = room_info(s.gm).await;
    let url = info["rosterChoices"][0]["avatar"]["selfieUrl"].as_str().unwrap().to_string();
    // DER-86: the room's own selfie route (GM listener, no pairing needed on the Wi-Fi).
    assert!(url.starts_with("/api/room/selfie/grandma-rose?v="), "{url}");
    assert_eq!(raw(s.gm, &url, "").await.0, 200, "LAN/local TV can load the selfie");
    assert_eq!(raw(s.gm, &url, "cf-connecting-ip: 203.0.113.7\r\n").await.0, 403);
    assert_eq!(raw(s.submit, &url, "").await.0, 404, "never served on the submit port");
}

// ---------------------------------------------------------------------------
// Room flow
// ---------------------------------------------------------------------------

#[tokio::test]
async fn full_room_flow_over_real_websockets() {
    let s = server().await;
    let mut tv = ws(s.gm, "/ws/room").await;
    send(&mut tv, json!({"type": "hello", "role": "tv"})).await;
    assert_eq!(recv(&mut tv).await["type"], "snapshot");
    send(&mut tv, json!({"type": "ping", "ts": 42.5})).await;
    assert_eq!(recv_type(&mut tv, "pong").await["ts"], 42.5);

    // Player 1 claims Grandma's roster seat.
    let mut p1 = ws(s.gm, "/ws/room").await;
    send(&mut p1, json!({"type": "join-seat", "memberId": "nobody"})).await;
    assert_eq!(recv_type(&mut p1, "error").await["code"], "unknown_member");
    send(&mut p1, json!({"type": "join-seat", "memberId": "grandma-rose"})).await;
    let a = recv_type(&mut p1, "seat-assigned").await;
    assert_eq!(a, json!({"type": "seat-assigned", "memberId": "grandma-rose", "name": "Grandma Rose", "isGuest": false}));
    let room = snapshot_where(&mut tv, |r| connected(r, "grandma-rose")).await;
    let g = player(&room, "grandma-rose").unwrap();
    assert_eq!(g["avatar"]["hat"], "crown", "saved avatar is preserved");
    assert_eq!(g["avatar"]["bodyColor"], "sunbeam");
    assert!(g["connectedAt"].is_string());
    assert_eq!(room["rosterChoices"][0]["connected"], true);

    // Player 2 joins as a guest (name trimmed, default look).
    let mut p2 = ws(s.gm, "/ws/room").await;
    send(&mut p2, json!({"type": "join-guest", "name": " "})).await;
    assert_eq!(recv_type(&mut p2, "error").await["code"], "invalid_name");
    send(&mut p2, json!({"type": "join-guest", "name": "x".repeat(25)})).await;
    assert_eq!(recv_type(&mut p2, "error").await["code"], "invalid_name");
    send(&mut p2, json!({"type": "join-guest", "name": "  Zed  ", "bodyColor": "mint"})).await;
    let a = recv_type(&mut p2, "seat-assigned").await;
    assert_eq!(a["name"], "Zed");
    assert_eq!(a["isGuest"], true);
    let guest_id = a["memberId"].as_str().unwrap().to_string();
    assert!(guest_id.starts_with("guest-"), "{guest_id}");
    let room = snapshot_where(&mut tv, |r| connected(r, &guest_id)).await;
    let gp = player(&room, &guest_id).unwrap();
    assert_eq!(gp["avatar"]["bodyColor"], "mint");
    assert_eq!(gp["avatar"]["hat"], "party");
    assert_eq!(gp["avatar"]["selfieUrl"], Value::Null);

    // Grandma refreshes Safari: a second socket reclaims her seat.
    let mut p1b = ws(s.gm, "/ws/room").await;
    send(&mut p1b, json!({"type": "join-seat", "memberId": "grandma-rose"})).await;
    assert_eq!(recv_type(&mut p1b, "seat-assigned").await["memberId"], "grandma-rose");
    let old = drain_until_closed(&mut p1).await;
    assert!(
        old.iter().any(|m| *m == json!({"type": "kicked", "reason": "reclaimed"})),
        "old socket was told it was superseded: {old:?}"
    );
    drop(p1);
    // The old socket going away must not unseat the new one.
    tokio::time::sleep(Duration::from_millis(150)).await;
    let info = room_info(s.gm).await;
    assert!(connected(&info, "grandma-rose"), "{info}");
    let own = lobby::ownership(&s.state).await;
    let owners: Vec<_> = own.conns.iter().filter(|(_, seat)| seat.as_deref() == Some("grandma-rose")).collect();
    assert_eq!(owners.len(), 1, "exactly one live socket owns the seat: {own:?}");

    // Movement: clamped, non-finite / malformed ignored.
    send(&mut p1b, json!({"type": "move", "x": 5, "y": -9})).await;
    let m = recv_type(&mut tv, "player-move").await;
    assert_eq!(m, json!({"type": "player-move", "memberId": "grandma-rose", "x": 1.0, "y": -1.0}));
    send(&mut p1b, json!({"type": "move", "x": null, "y": 0})).await;
    assert_eq!(recv_type(&mut p1b, "error").await["code"], "invalid_message");
    send_text(&mut p1b, r#"{"type":"move","x":NaN,"y":0}"#).await;
    assert_eq!(recv_type(&mut p1b, "error").await["code"], "invalid_message");
    send_text(&mut p1b, r#"{"type":"move","x":1e400,"y":0}"#).await;
    send(&mut p1b, json!({"type": "move", "x": 0.25, "y": 0.5})).await;
    let m = recv_type(&mut tv, "player-move").await;
    assert_eq!((m["x"].as_f64(), m["y"].as_f64()), (Some(0.25), Some(0.5)), "bad moves were never broadcast: {m}");
    send(&mut p1b, json!({"type": "jump"})).await;
    assert_eq!(recv_type(&mut tv, "player-jump").await["memberId"], "grandma-rose");

    // Unseated sockets can't emote or move.
    send(&mut tv, json!({"type": "emote", "kind": "honk"})).await;
    assert_eq!(recv_type(&mut tv, "error").await["code"], "not_seated");

    // Toot cooldown: once OK, then rejected only to the caller.
    send(&mut p1b, json!({"type": "emote", "kind": "toot"})).await;
    let e = recv_type(&mut tv, "player-emote").await;
    assert_eq!(e, json!({"type": "player-emote", "memberId": "grandma-rose", "name": "Grandma Rose", "kind": "toot", "cooldownMs": 3000}));
    assert_eq!(recv_type(&mut p1b, "player-emote").await["kind"], "toot");
    send(&mut p1b, json!({"type": "emote", "kind": "toot"})).await;
    let r = recv_event(&mut p1b).await;
    assert_eq!(r["type"], "cooldown-rejected", "{r}");
    assert_eq!(r["kind"], "toot");
    let rem = r["remainingMs"].as_u64().unwrap();
    assert!((1..=3000).contains(&rem), "{rem}");
    send(&mut p1b, json!({"type": "emote", "kind": "honk"})).await;
    let next = recv_event(&mut tv).await;
    assert_eq!((next["type"].as_str(), next["kind"].as_str()), (Some("player-emote"), Some("honk")), "TV never sees the rejection: {next}");
    let info = room_info(s.gm).await;
    assert!(player(&info, "grandma-rose").unwrap()["tootCooldownUntilMs"].as_i64().unwrap() > 0);

    // Hat swap.
    send(&mut p1b, json!({"type": "swap-hat", "hat": "cone"})).await;
    assert_eq!(recv_type(&mut tv, "player-hat").await, json!({"type": "player-hat", "memberId": "grandma-rose", "hat": "cone"}));
    let info = room_info(s.gm).await;
    assert_eq!(player(&info, "grandma-rose").unwrap()["avatar"]["hat"], "cone");
    assert_eq!(info["rosterChoices"][0]["avatar"]["hat"], "cone");
    assert_eq!(s.state.store.lock().await.member("grandma-rose").unwrap().hat, rewind_rumble_server::model::ToyHatId::Crown, "live hat swap is not persisted");

    // Players can never run GM commands on /ws/room.
    for cmd in [
        json!({"type": "set-qr-snapped", "snapped": true}),
        json!({"type": "play-sfx", "clip": "airhorn"}),
        json!({"type": "set-phase", "phase": "finale-awards"}),
        json!({"type": "set-paused", "paused": true}),
        json!({"type": "set-tv-muted", "muted": true}),
        json!({"type": "unstick-all"}),
        json!({"type": "kick-player", "memberId": "grandma-rose"}),
        json!({"type": "add-guest", "name": "Mallory"}),
    ] {
        send(&mut p2, cmd.clone()).await;
        let e = recv_type(&mut p2, "error").await;
        assert_eq!(e["code"], "invalid_message", "{cmd}");
    }
    send_text(&mut p2, "not json").await;
    assert_eq!(recv_type(&mut p2, "error").await["code"], "invalid_message");
    let info = room_info(s.gm).await;
    assert_eq!(info["qrSnapped"], false);
    assert_eq!(info["phase"], "lobby");
    assert_eq!(info["paused"], false);
    assert_eq!(info["tvMuted"], false);
    assert_eq!(info["players"].as_array().unwrap().len(), 2, "{info}");
    assert!(connected(&info, "grandma-rose"));

    // GM remote on /ws/gm.
    let mut gm = ws(s.gm, "/ws/gm").await;
    send(&mut gm, json!({"type": "join-seat", "memberId": "grandpa-hal"})).await;
    assert_eq!(recv_type(&mut gm, "error").await["code"], "invalid_message", "room messages are not GM messages");
    let v = room_version(s.gm).await;
    send(&mut gm, json!({"type": "set-qr-snapped", "snapped": true, "expectVersion": v})).await;
    for sock in [&mut tv, &mut p2, &mut gm] {
        assert_eq!(recv_type(sock, "qr-snapped").await, json!({"type": "qr-snapped", "snapped": true, "yeet": true}));
    }
    snapshot_where(&mut tv, |r| r["qrSnapped"] == true && r["roomVersion"] == v + 1).await;
    send(&mut gm, json!({"type": "set-qr-snapped", "snapped": true, "expectVersion": v + 1})).await;
    assert_eq!(recv_type(&mut tv, "qr-snapped").await["yeet"], false, "already snapped: no second yeet");
    send(&mut gm, json!({"type": "set-qr-snapped", "snapped": false, "expectVersion": room_version(s.gm).await})).await;
    assert_eq!(recv_type(&mut tv, "qr-snapped").await, json!({"type": "qr-snapped", "snapped": false, "yeet": false}));

    send(&mut gm, json!({"type": "play-sfx", "clip": "rimshot"})).await;
    assert_eq!(recv_type(&mut tv, "sfx").await, json!({"type": "sfx", "clip": "rimshot"}));
    assert_eq!(recv_type(&mut p1b, "sfx").await["clip"], "rimshot");
    send(&mut gm, json!({"type": "unstick-all"})).await;
    assert_eq!(recv_type(&mut tv, "unstick-all").await, json!({"type": "unstick-all"}));
    send(&mut gm, json!({"type": "set-phase", "phase": "act-2-freeze-frame"})).await;
    snapshot_where(&mut tv, |r| r["phase"] == "act-2-freeze-frame").await;
    send(&mut gm, json!({"type": "set-tv-muted", "muted": true})).await;
    snapshot_where(&mut tv, |r| r["tvMuted"] == true).await;
    send(&mut gm, json!({"type": "set-paused", "paused": true})).await;
    snapshot_where(&mut tv, |r| r["paused"] == true).await;

    // Kick the guest.
    let info = room_info(s.gm).await;
    let occupant = player(&info, &guest_id).unwrap()["occupant"].clone();
    send(&mut gm, json!({"type": "kick-player", "memberId": guest_id, "occupant": occupant, "expectVersion": info["roomVersion"]})).await;
    let seen = drain_until_closed(&mut p2).await;
    assert!(seen.iter().any(|m| *m == json!({"type": "kicked", "reason": "Removed by Game Master"})), "{seen:?}");
    let room = snapshot_where(&mut tv, |r| player(r, &guest_id).is_none()).await;
    assert!(connected(&room, "grandma-rose"));
    send(&mut gm, json!({"type": "kick-player", "memberId": guest_id, "occupant": occupant, "expectVersion": room_version(s.gm).await})).await;
    assert_eq!(recv_type(&mut gm, "error").await["code"], "not_found");

    // GM adds a phoneless guest; kicking a roster member marks them disconnected.
    send(&mut gm, json!({"type": "add-guest", "name": "Uncle Bob", "expectVersion": room_version(s.gm).await})).await;
    let room = snapshot_where(&mut tv, |r| r["players"].as_array().unwrap().iter().any(|p| p["name"] == "Uncle Bob")).await;
    let bob = room["players"].as_array().unwrap().iter().find(|p| p["name"] == "Uncle Bob").unwrap();
    assert_eq!(bob["isGuest"], true);
    assert_eq!(bob["connected"], false);
    let info = room_info(s.gm).await;
    let rose = player(&info, "grandma-rose").unwrap()["occupant"].clone();
    send(&mut gm, json!({"type": "kick-player", "memberId": "grandma-rose", "occupant": rose, "expectVersion": info["roomVersion"]})).await;
    let seen = drain_until_closed(&mut p1b).await;
    assert!(seen.iter().any(|m| m["type"] == "kicked"), "{seen:?}");
    let room = snapshot_where(&mut tv, |r| player(r, "grandma-rose").is_some_and(|p| p["connected"] == false)).await;
    assert_eq!(player(&room, "grandma-rose").unwrap()["connectedAt"], Value::Null);
}

#[tokio::test]
async fn closing_a_seated_socket_disconnects_and_guests_are_removed() {
    let s = server().await;
    *s.state.lobby.state.lock().await = lobby::LobbyState::default().with_manual_clock(1_000_000);
    let mut tv = ws(s.gm, "/ws/room").await;
    let mut p = ws(s.gm, "/ws/room").await;
    send(&mut p, json!({"type": "join-seat", "memberId": "dad-dave"})).await;
    recv_type(&mut p, "seat-assigned").await;
    let mut g = ws(s.gm, "/ws/room").await;
    send(&mut g, json!({"type": "join-guest", "name": "Zed"})).await;
    let gid = recv_type(&mut g, "seat-assigned").await["memberId"].as_str().unwrap().to_string();
    snapshot_where(&mut tv, |r| connected(r, "dad-dave") && connected(r, &gid)).await;

    p.close(None).await.unwrap();
    snapshot_where(&mut tv, |r| player(r, "dad-dave").is_some_and(|p| p["connected"] == false)).await;
    g.close(None).await.unwrap();
    // PR #161: a dropped guest keeps its seat through the seat grace, then is removed.
    snapshot_where(&mut tv, |r| player(r, &gid).is_some_and(|p| p["connected"] == false)).await;
    lobby::advance_clock(&s.state, u64::try_from(rewind_rumble_server::show::SEAT_GRACE_MS).unwrap()).await;
    snapshot_where(&mut tv, |r| player(r, &gid).is_none()).await;

    // Leaving a guest seat to claim a roster seat drops the guest.
    let mut q = ws(s.gm, "/ws/room").await;
    send(&mut q, json!({"type": "join-guest", "name": "Temp"})).await;
    let tid = recv_type(&mut q, "seat-assigned").await["memberId"].as_str().unwrap().to_string();
    send(&mut q, json!({"type": "join-seat", "memberId": "cousin-zoe"})).await;
    recv_type(&mut q, "seat-assigned").await;
    let room = snapshot_where(&mut tv, |r| connected(r, "cousin-zoe")).await;
    assert!(player(&room, &tid).is_none());
    send(&mut q, json!({"type": "leave-seat"})).await;
    snapshot_where(&mut tv, |r| player(r, "cousin-zoe").is_some_and(|p| p["connected"] == false)).await;
}

#[tokio::test]
async fn racing_reclaims_and_disconnects_leave_one_owner() {
    let s = server().await;
    for round in 0..5 {
        let mut socks = Vec::new();
        for _ in 0..6 {
            socks.push(ws(s.gm, "/ws/room").await);
        }
        let mut joins = Vec::new();
        for mut w in socks {
            joins.push(tokio::spawn(async move {
                send(&mut w, json!({"type": "join-seat", "memberId": "aunt-maya"})).await;
                w
            }));
        }
        let mut socks = Vec::new();
        for j in joins {
            socks.push(j.await.unwrap());
        }
        // Close half the sockets while their reclaims are still racing.
        let mut keep = Vec::new();
        for (i, mut w) in socks.into_iter().enumerate() {
            if i % 2 == 0 {
                let _ = w.close(None).await;
            } else {
                keep.push(w);
            }
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
        let own = lobby::ownership(&s.state).await;
        let seat_owner = own.seats.iter().find(|(id, _)| id == "aunt-maya").and_then(|(_, o)| *o);
        let claimants: Vec<u64> = own.conns.iter().filter(|(_, seat)| seat.as_deref() == Some("aunt-maya")).map(|(c, _)| *c).collect();
        assert!(claimants.len() <= 1, "round {round}: duplicate owners {own:?}");
        assert_eq!(seat_owner, claimants.first().copied(), "round {round}: seat and conn disagree {own:?}");
        drop(keep);
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

// ---------------------------------------------------------------------------
// Engine-level checks (no sockets)
// ---------------------------------------------------------------------------

fn drain(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Outbound>) -> Vec<RoomServerMessage> {
    let mut out = Vec::new();
    while let Ok(o) = rx.try_recv() {
        if let Outbound::Msg(m) = o {
            out.push(m);
        }
    }
    out
}

#[tokio::test]
async fn guest_cap_is_enforced() {
    let s = server().await;
    *s.state.lobby.state.lock().await = lobby::LobbyState::default().with_manual_clock(1_000_000);
    let mut conns = Vec::new();
    for i in 0..MAX_GUESTS {
        let (id, mut rx) = lobby::register(&s.state, Channel::Room).await;
        lobby::room_message(&s.state, id, RoomClientMessage::JoinGuest { name: format!("G{i}"), body_color: None, hat: None, member_id: None, device_key: None }).await;
        assert!(drain(&mut rx).iter().any(|m| matches!(m, RoomServerMessage::SeatAssigned { .. })), "guest {i}");
        conns.push((id, rx));
    }
    let (id, mut rx) = lobby::register(&s.state, Channel::Room).await;
    lobby::room_message(&s.state, id, RoomClientMessage::JoinGuest { name: "One too many".into(), body_color: None, hat: None, member_id: None, device_key: None }).await;
    assert!(drain(&mut rx).iter().any(|m| matches!(m, RoomServerMessage::Error { code, .. } if code == "guest_limit")));
    assert_eq!(lobby::snapshot(&s.state).await.players.len(), MAX_GUESTS);
    // A disconnected guest keeps its seat for the grace (PR #161), then frees a slot.
    lobby::disconnect(&s.state, conns[0].0).await;
    assert_eq!(lobby::snapshot(&s.state).await.players.len(), MAX_GUESTS);
    lobby::advance_clock(&s.state, u64::try_from(rewind_rumble_server::show::SEAT_GRACE_MS).unwrap()).await;
    lobby::room_message(&s.state, id, RoomClientMessage::JoinGuest { name: "Now fits".into(), body_color: None, hat: None, member_id: None, device_key: None }).await;
    assert!(drain(&mut rx).iter().any(|m| matches!(m, RoomServerMessage::SeatAssigned { .. })));
}

/// PR #162: a held seat (a phone that dropped, still inside the seat grace)
/// never keeps a new guest out of a full room. The seat dropped longest makes
/// room; one dropped later stays held for its phone.
#[tokio::test]
async fn a_held_guest_seat_never_blocks_a_new_guest_at_the_cap() {
    let s = server().await;
    *s.state.lobby.state.lock().await = lobby::LobbyState::default().with_manual_clock(1_000_000);
    let mut seats = Vec::new();
    for i in 0..MAX_GUESTS {
        let (id, mut rx) = lobby::register(&s.state, Channel::Room).await;
        lobby::room_message(&s.state, id, RoomClientMessage::JoinGuest { name: format!("G{i}"), body_color: None, hat: None, member_id: None, device_key: None }).await;
        let member = drain(&mut rx).into_iter().find_map(|m| match m {
            RoomServerMessage::SeatAssigned { member_id, .. } => Some(member_id),
            _ => None,
        });
        seats.push((id, member.expect("seated")));
    }
    let ids = |snap: &lobby::LobbySnapshot| snap.players.iter().map(|p| p.member_id.clone()).collect::<Vec<_>>();
    // Two phones drop, a second apart; both seats are held.
    lobby::disconnect(&s.state, seats[3].0).await;
    lobby::advance_clock(&s.state, 1_000).await;
    lobby::disconnect(&s.state, seats[7].0).await;
    assert_eq!(lobby::snapshot(&s.state).await.players.len(), MAX_GUESTS);
    // A new guest walks in right away: the seat dropped first makes room.
    let (id, mut rx) = lobby::register(&s.state, Channel::Room).await;
    lobby::room_message(&s.state, id, RoomClientMessage::JoinGuest { name: "Late Lou".into(), body_color: None, hat: None, member_id: None, device_key: None }).await;
    assert!(drain(&mut rx).iter().any(|m| matches!(m, RoomServerMessage::SeatAssigned { .. })), "a held seat kept Lou out");
    let snap = lobby::snapshot(&s.state).await;
    assert_eq!(snap.players.len(), MAX_GUESTS, "the cap still bounds seats");
    assert!(!ids(&snap).contains(&seats[3].1), "the seat dropped longest made room");
    assert!(ids(&snap).contains(&seats[7].1), "the later drop stays held for its phone");
    // Another newcomer takes the other held seat; then the room is truly full.
    let (id2, mut rx2) = lobby::register(&s.state, Channel::Room).await;
    lobby::room_message(&s.state, id2, RoomClientMessage::JoinGuest { name: "Late Lia".into(), body_color: None, hat: None, member_id: None, device_key: None }).await;
    assert!(drain(&mut rx2).iter().any(|m| matches!(m, RoomServerMessage::SeatAssigned { .. })));
    assert!(!ids(&lobby::snapshot(&s.state).await).contains(&seats[7].1));
    let (id3, mut rx3) = lobby::register(&s.state, Channel::Room).await;
    lobby::room_message(&s.state, id3, RoomClientMessage::JoinGuest { name: "One too many".into(), body_color: None, hat: None, member_id: None, device_key: None }).await;
    assert!(drain(&mut rx3).iter().any(|m| matches!(m, RoomServerMessage::Error { code, .. } if code == "guest_limit")), "every seat is live: the cap holds");
}

/// PR #161 round 3: a guest's first join carries its device key, so a reconnect
/// from the same phone while the server still holds the old socket reclaims the
/// seat (kicking the stale socket) instead of piling up new guest seats, and a
/// different phone still cannot take it.
#[tokio::test]
async fn a_guest_reconnect_with_its_key_reclaims_the_held_seat() {
    let s = server().await;
    *s.state.lobby.state.lock().await = lobby::LobbyState::default().with_manual_clock(1_000_000);
    let key = "gus-phone-key-0123456789".to_string();
    let join = |member_id: Option<String>, device_key: &str| RoomClientMessage::JoinGuest {
        name: "Gus".into(),
        body_color: None,
        hat: None,
        member_id,
        device_key: Some(device_key.to_string()),
    };
    let seat_of = |msgs: &[RoomServerMessage]| {
        msgs.iter().find_map(|m| match m {
            RoomServerMessage::SeatAssigned { member_id, .. } => Some(member_id.clone()),
            _ => None,
        })
    };
    let (first, mut rx) = lobby::register_on(&s.state, Channel::Room, Listener::Guest).await;
    lobby::room_message(&s.state, first, join(None, &key)).await;
    let gus = seat_of(&drain(&mut rx)).expect("first join seats Gus");
    let mut held = first;
    // Phone blips five times; each time the server still holds the old socket.
    for i in 0..5 {
        let (conn, mut rx2) = lobby::register_on(&s.state, Channel::Room, Listener::Guest).await;
        lobby::room_message(&s.state, conn, join(Some(gus.clone()), &key)).await;
        assert_eq!(seat_of(&drain(&mut rx2)).as_deref(), Some(gus.as_str()), "reconnect {i} gets the same seat");
        let own = lobby::ownership(&s.state).await;
        assert_eq!(own.seats.iter().find(|(id, _)| *id == gus).and_then(|(_, o)| *o), Some(conn), "reconnect {i} owns it");
        assert!(own.conns.iter().all(|(c, seat)| *c != held || seat.is_none()), "stale socket {held} released");
        assert_eq!(lobby::snapshot(&s.state).await.players.len(), 1, "no duplicate seat after reconnect {i}");
        held = conn;
    }
    // A different phone naming Gus's held seat is refused and gets no seat of his.
    let (other, mut rx3) = lobby::register_on(&s.state, Channel::Room, Listener::Guest).await;
    lobby::room_message(&s.state, other, join(Some(gus.clone()), "someone-else-key-0123456")).await;
    let msgs = drain(&mut rx3);
    assert_ne!(seat_of(&msgs).as_deref(), Some(gus.as_str()), "{msgs:?}");
    let own = lobby::ownership(&s.state).await;
    assert_eq!(own.seats.iter().find(|(id, _)| *id == gus).and_then(|(_, o)| *o), Some(held), "Gus keeps his seat");
}

#[tokio::test]
async fn room_connections_cannot_drive_gm_commands_even_via_the_engine() {
    let s = server().await;
    let (id, mut rx) = lobby::register(&s.state, Channel::Room).await;
    lobby::gm_message(&s.state, id, lobby::GmClientMessage::SetQrSnapped { snapped: true, expect_version: 0 }).await;
    assert!(drain(&mut rx).iter().any(|m| matches!(m, RoomServerMessage::Error { code, .. } if code == "invalid_message")));
    assert!(!lobby::snapshot(&s.state).await.qr_snapped);
}

/// #137 round 2: a guest writer that lags while the GM rotates the join code
/// resyncs only after the rotation has revoked it. It must get no fresh
/// snapshot, only the kick and close queued by the rotation; a LAN socket
/// lagging at the same moment still resyncs.
#[tokio::test]
async fn a_lag_resync_after_a_rotation_gives_the_revoked_guest_only_its_kick_and_close() {
    let s = server().await;
    let (guest, mut guest_rx, _) = lobby::connect(&s.state, Channel::Room, Some(s.state.join.epoch())).await.expect("admitted with the live code");
    let (lan, _lan_rx, _) = lobby::connect(&s.state, Channel::Room, None).await.expect("LAN socket");
    lobby::rotate_join_code(&s.state).await;
    assert!(lobby::lag_resync(&s.state, guest).await.is_none(), "a revoked guest socket got a lag-recovery snapshot");
    let mut queued = Vec::new();
    while let Ok(o) = guest_rx.try_recv() {
        queued.push(o);
    }
    assert!(
        matches!(queued.as_slice(), [Outbound::Msg(RoomServerMessage::Kicked { reason }), Outbound::Close] if reason == lobby::KICK_REASON_CODE_ROTATED),
        "{queued:?}"
    );
    assert!(matches!(lobby::lag_resync(&s.state, lan).await, Some(RoomServerMessage::Snapshot { .. })));
}

// ---------------------------------------------------------------------------
// #132: heartbeat ping / pong
// ---------------------------------------------------------------------------

/// Every frame that arrives within `ms`, in order.
async fn frames_within(ws: &mut Ws, ms: u64) -> Vec<Value> {
    let mut seen = Vec::new();
    let end = tokio::time::Instant::now() + Duration::from_millis(ms);
    while let Ok(Some(Ok(m))) = tokio::time::timeout_at(end, ws.next()).await {
        if let Message::Text(t) = m {
            seen.push(serde_json::from_str(t.as_str()).unwrap());
        }
    }
    seen
}

/// The phone heartbeat is answered on its own socket only: no room revision
/// is spent, nobody else hears about it, and the snapshot is unchanged.
#[tokio::test]
async fn a_ping_is_answered_with_a_pong_and_touches_no_room_state() {
    let s = server().await;
    let mut phone = ws(s.gm, "/ws/room").await;
    let mut tv = ws(s.gm, "/ws/room").await;
    send(&mut phone, json!({"type": "hello", "role": "player"})).await;
    let before = recv_type(&mut phone, "snapshot").await;
    let info_before = raw(s.gm, "/api/room/info", "").await.1;

    send(&mut phone, json!({"type": "ping", "ts": 1234.5})).await;
    assert_eq!(recv(&mut phone).await, json!({"type": "pong", "ts": 1234.5}));
    assert!(frames_within(&mut tv, 300).await.is_empty(), "a ping is never broadcast");

    // `hello` bumps the revision exactly once, so the ping spent none.
    send(&mut phone, json!({"type": "hello", "role": "player"})).await;
    let after = recv_type(&mut phone, "snapshot").await;
    assert_eq!(after["rev"].as_u64().unwrap(), before["rev"].as_u64().unwrap() + 1, "{before} -> {after}");
    assert_eq!(after["room"], before["room"]);
    assert_eq!(raw(s.gm, "/api/room/info", "").await.1.split_once("\r\n\r\n").unwrap().1, info_before.split_once("\r\n\r\n").unwrap().1);
}

/// A flood of pings on one socket is answered only up to a small burst, the
/// rest are dropped without taking the room lock, and the socket keeps working.
#[tokio::test]
async fn a_ping_flood_is_rate_limited_per_connection() {
    let s = server().await;
    let mut flood = ws(s.gm, "/ws/room").await;
    let mut other = ws(s.gm, "/ws/room").await;
    for i in 0..60 {
        send(&mut flood, json!({"type": "ping", "ts": i})).await;
    }
    send(&mut flood, json!({"type": "hello", "role": "player"})).await;
    let mut pongs = 0;
    loop {
        let m = recv(&mut flood).await;
        match m["type"].as_str() {
            Some("pong") => pongs += 1,
            Some("snapshot") => break,
            _ => {}
        }
    }
    assert!((1..=5).contains(&pongs), "answered {pongs} of 60 pings");

    // Another socket's budget is its own.
    send(&mut other, json!({"type": "ping", "ts": 7.5})).await;
    assert_eq!(recv_type(&mut other, "pong").await["ts"], 7.5);

    // The flooding socket is still open and gets pongs again once its budget refills.
    tokio::time::sleep(Duration::from_millis(2_100)).await;
    send(&mut flood, json!({"type": "ping", "ts": 99.5})).await;
    assert_eq!(recv_type(&mut flood, "pong").await["ts"], 99.5);
}

/// PR #164 round 3: a Gold guest wins a Personal Jeopardy clue, their phone
/// drops, and a new guest arriving at the 20-guest cap releases the held seat
/// and is dealt onto Gold. Ending the board pays the guest who won the clue
/// (a departed guest keeps their points) and nothing to the newcomer.
#[tokio::test]
async fn a_seat_released_at_the_cap_never_hands_its_board_points_to_the_newcomer() {
    let s = server().await;
    *s.state.lobby.state.lock().await = lobby::LobbyState::default().with_manual_clock(1_000_000);
    let send = |id: u64, channel: Channel, v: Value| {
        let state = s.state.clone();
        async move { lobby::handle_text(&state, id, channel, &v.to_string()).await }
    };
    let show = || {
        let state = s.state.clone();
        async move { serde_json::to_value(lobby::show_state_for(&state, 0).await).unwrap() }
    };
    let mut guests: Vec<(u64, String, tokio::sync::mpsc::UnboundedReceiver<Outbound>)> = Vec::new();
    for i in 0..MAX_GUESTS {
        let (id, mut rx) = lobby::register(&s.state, Channel::Room).await;
        lobby::room_message(&s.state, id, RoomClientMessage::JoinGuest { name: format!("G{i}"), body_color: None, hat: None, member_id: None, device_key: None }).await;
        let member = drain(&mut rx).into_iter().find_map(|m| match m {
            RoomServerMessage::SeatAssigned { member_id, .. } => Some(member_id),
            _ => None,
        });
        guests.push((id, member.expect("seated"), rx));
    }
    let (gm, _gm_rx) = lobby::register(&s.state, Channel::Gm).await;
    send(gm, Channel::Gm, json!({"type": "show-start"})).await;
    send(gm, Channel::Gm, json!({"type": "show-jump-act", "phase": "act3_hot_seat"})).await;
    let cues = serde_json::to_value(lobby::host_cues(&s.state).await).unwrap();
    let at = cues["rounds"].as_array().unwrap().iter().position(|r| r["kind"] == "personal_jeopardy").expect("a Jeopardy board");
    send(gm, Channel::Gm, json!({"type": "show-jump-round", "roundIndex": at})).await;
    send(gm, Channel::Gm, json!({"type": "show-jeopardy-pick", "category": 0, "row": 0})).await;
    let st = show().await;
    let j = &st["jeopardy"];
    assert_eq!(j["phase"], "clue", "{st}");
    let rep = j["faceoffGoldSeatId"].as_str().expect("a Gold rep").to_string();
    let value = j["active"]["value"].as_i64().unwrap();
    let gold: Vec<String> = j["teams"]["gold"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    let rep_conn = guests.iter().find(|g| g.1 == rep).unwrap().0;
    send(rep_conn, Channel::Room, json!({"type": "show-jeopardy-buzz", "roundId": st["prompt"]["roundId"], "clueSeq": j["active"]["clueSeq"]})).await;
    send(gm, Channel::Gm, json!({"type": "show-jeopardy-judge", "correct": true})).await;
    send(gm, Channel::Gm, json!({"type": "show-jeopardy-back"})).await;
    assert_eq!(show().await["jeopardy"]["teamScores"]["gold"], value);
    // The rep's phone drops (the seat is held), then a newcomer at the cap releases it.
    lobby::disconnect(&s.state, rep_conn).await;
    let (late, mut late_rx) = lobby::register(&s.state, Channel::Room).await;
    lobby::room_message(&s.state, late, RoomClientMessage::JoinGuest { name: "Late Lou".into(), body_color: None, hat: None, member_id: None, device_key: None }).await;
    let lou = drain(&mut late_rx).into_iter().find_map(|m| match m {
        RoomServerMessage::SeatAssigned { member_id, .. } => Some(member_id),
        _ => None,
    });
    let lou = lou.expect("the held seat made room");
    let st = show().await;
    let gold_now: Vec<&str> = st["jeopardy"]["teams"]["gold"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert!(gold_now.contains(&lou.as_str()) && !gold_now.contains(&rep.as_str()), "Lou took the rep's place on Gold: {gold_now:?}");
    send(gm, Channel::Gm, json!({"type": "show-next"})).await;
    let st = show().await;
    let points = &st["revealData"]["points"];
    for g in &gold {
        assert_eq!(points[g.as_str()], value, "{g} was on Gold when the clue was won: {points}");
    }
    assert!(points[lou.as_str()].is_null(), "the newcomer earned nothing: {points}");
    assert_eq!(st["scores"][rep.as_str()], value, "the departed rep keeps the points");
    assert!(st["revealData"]["departedSeats"][rep.as_str()]["name"].is_string(), "the TV can still draw the departed rep: {st}");
}
