//! DER-84: the host + player remote on one phone. Pairing starts on the
//! laptop, the paired phone works on the home Wi-Fi only, its token reaches
//! the host bar's live-show commands and nothing else. It never receives the
//! GM's cues; DER-123: its host socket (and only that socket) gets the slice
//! it judges with, the open Feud board and Jeopardy response (`show-host-key`).

use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{header, Method, Request, StatusCode};
use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use rewind_rumble_server::host::HostLimits;
use rewind_rumble_server::show::TimerConfig;
use rewind_rumble_server::{gm_app, submit_app, AppState, Config};
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};
use tower::ServiceExt;

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

const LAPTOP: &str = "127.0.0.1:50000";
const PHONE: &str = "192.168.1.50:50000";
/// Headers a request carries when it came through a tunnel or proxy.
const TUNNEL_MARKS: [&[(&str, &str)]; 5] = [
    &[("cf-connecting-ip", "203.0.113.9"), ("cf-ray", "8f00-IAD")],
    &[("cdn-loop", "cloudflare")],
    &[("x-forwarded-for", "192.168.1.50")],
    &[("host", "family.trycloudflare.com")],
    &[("forwarded", "for=127.0.0.1")],
];

struct Server {
    _dir: TempDir,
    state: AppState,
    gm: SocketAddr,
    task: tokio::task::JoinHandle<std::io::Result<()>>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn server_with(host: HostLimits) -> Server {
    server_custom(|c| c.limits.host = host).await
}

async fn server_custom(tweak: impl FnOnce(&mut Config)) -> Server {
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::new(dir.path().join("local"));
    config.timers = TimerConfig { all_in_delay_ms: 600_000, auto_advance_ms: 0, ..TimerConfig::default() };
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    tweak(&mut config);
    let state = AppState::new(config).unwrap();
    let (s, _) = call(&state, laptop(Method::POST, "/api/gm/seed-demo")).await;
    assert_eq!(s, StatusCode::OK);
    let gm = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let submit = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let gm_addr = gm.local_addr().unwrap();
    let task = tokio::spawn(rewind_rumble_server::run(state.clone(), gm, submit));
    Server { _dir: dir, state, gm: gm_addr, task }
}

async fn server() -> Server {
    server_with(HostLimits::default()).await
}

fn request(method: Method, uri: &str, peer: &str, headers: &[(&str, &str)], body: Option<Value>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri);
    if !headers.iter().any(|(k, _)| *k == "host") {
        b = b.header("host", if peer == LAPTOP { "localhost:3001" } else { "192.168.1.10:3001" });
    }
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    let mut req = match body {
        Some(v) => b.header("content-type", "application/json").body(Body::from(v.to_string())).unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    req.extensions_mut().insert(ConnectInfo::<SocketAddr>(peer.parse().unwrap()));
    req
}

fn laptop(method: Method, uri: &str) -> Request<Body> {
    request(method, uri, LAPTOP, &[], None)
}

async fn call_on(router: axum::Router, req: Request<Body>) -> (StatusCode, axum::http::HeaderMap, Value) {
    let res = router.oneshot(req).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, headers, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn call(state: &AppState, req: Request<Body>) -> (StatusCode, Value) {
    let (s, _, v) = call_on(gm_app(state.clone()), req).await;
    (s, v)
}

/// The laptop shows a fresh code.
async fn start_code(state: &AppState) -> String {
    let (s, v) = call(state, laptop(Method::POST, "/api/gm/host-pair")).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(v["pairUrl"].as_str().unwrap().ends_with(&format!("/play#pair={}", v["code"].as_str().unwrap())), "{v}");
    v["code"].as_str().unwrap().to_string()
}

/// A phone on the Wi-Fi redeems `code`; returns the `rr_host` cookie pair.
async fn pair(state: &AppState, code: &str) -> String {
    let (s, h, v) = call_on(gm_app(state.clone()), request(Method::POST, "/api/host/pair", PHONE, &[], Some(json!({"code": code, "label": "Derek's phone"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let cookie = h.get(header::SET_COOKIE).unwrap().to_str().unwrap().to_string();
    assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"), "{cookie}");
    cookie.split(';').next().unwrap().to_string()
}

async fn paired(state: &AppState) -> String {
    let code = start_code(state).await;
    pair(state, &code).await
}

async fn is_host(state: &AppState, cookie: &str, extra: &[(&str, &str)]) -> (StatusCode, Value) {
    let mut h = vec![("cookie", cookie)];
    h.extend_from_slice(extra);
    call(state, request(Method::GET, "/api/host/me", PHONE, &h, None)).await
}

/// `/ws/host` handshake status over real TCP (101 = admitted).
async fn ws_status(addr: SocketAddr, path: &str, headers: &[(&str, &str)]) -> u16 {
    let mut req = format!("ws://{addr}{path}").into_client_request().unwrap();
    for (k, v) in headers {
        req.headers_mut().insert(axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(), v.parse().unwrap());
    }
    match connect_async(req).await {
        Ok((_, res)) => res.status().as_u16(),
        Err(tokio_tungstenite::tungstenite::Error::Http(res)) => res.status().as_u16(),
        Err(e) => panic!("{e}"),
    }
}

struct Client {
    sink: SplitSink<Ws, Message>,
    rx: mpsc::UnboundedReceiver<Value>,
    seen: Vec<Value>,
}

impl Client {
    async fn connect(addr: SocketAddr, path: &str, cookie: Option<&str>) -> Self {
        let mut req = format!("ws://{addr}{path}").into_client_request().unwrap();
        if let Some(c) = cookie {
            req.headers_mut().insert("cookie", c.parse().unwrap());
        }
        let (ws, _) = connect_async(req).await.expect("ws connect");
        let (sink, mut stream) = ws.split();
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Some(Ok(m)) = stream.next().await {
                match m {
                    Message::Text(t) => {
                        let _ = tx.send(serde_json::from_str(t.as_str()).unwrap());
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            let _ = tx.send(json!({"type": "__closed"}));
        });
        Client { sink, rx, seen: vec![] }
    }

    async fn send(&mut self, v: Value) {
        self.sink.send(Message::Text(v.to_string().into())).await.unwrap();
    }

    async fn recv(&mut self) -> Value {
        let v = tokio::time::timeout(Duration::from_secs(5), self.rx.recv()).await.expect("timed out").expect("reader gone");
        self.seen.push(v.clone());
        v
    }

    async fn recv_type(&mut self, ty: &str) -> Value {
        loop {
            let v = self.recv().await;
            if v["type"] == ty {
                return v;
            }
            assert_ne!(v["type"], "__closed", "closed while waiting for {ty}");
        }
    }

    async fn show_where(&mut self, pred: impl Fn(&Value) -> bool) -> Value {
        loop {
            let v = self.recv().await;
            assert_ne!(v["type"], "__closed", "closed while waiting for a show state");
            let show = match v["type"].as_str() {
                Some("show-state") => v["show"].clone(),
                Some("snapshot") => v["room"]["showState"].clone(),
                _ => continue,
            };
            if pred(&show) {
                return show;
            }
        }
    }

    /// Everything already received.
    fn drain(&mut self) -> Vec<Value> {
        while let Ok(v) = self.rx.try_recv() {
            self.seen.push(v);
        }
        self.seen.clone()
    }
}

async fn version(state: &AppState) -> u64 {
    rewind_rumble_server::lobby::snapshot(state).await.show_state.version
}

async fn room_version(state: &AppState) -> u64 {
    rewind_rumble_server::lobby::room_version(state).await
}

/// `member`'s seat occupant in the live room.
async fn occupant(state: &AppState, member: &str) -> u64 {
    rewind_rumble_server::lobby::snapshot(state).await.players.iter().find(|p| p.member_id == member).map(|p| p.occupant).unwrap()
}

// ---------------------------------------------------------------------------
// Access rules
// ---------------------------------------------------------------------------

#[tokio::test]
async fn an_unpaired_phone_gets_no_host_controls() {
    let s = server().await;
    let (st, v) = is_host(&s.state, "rr_host=not-a-token", &[]).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"host": false})));
    assert_eq!(ws_status(s.gm, "/ws/host", &[]).await, 401);
    assert_eq!(ws_status(s.gm, "/ws/host", &[("cookie", "rr_host=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]).await, 401);
    // The room join code is not a host credential.
    let code = s.state.join.code();
    assert_eq!(ws_status(s.gm, &format!("/ws/host?room={code}"), &[]).await, 401);
    // A code nobody started does nothing.
    let (st, _, v) = call_on(gm_app(s.state.clone()), request(Method::POST, "/api/host/pair", PHONE, &[], Some(json!({"code": code})))).await;
    assert_eq!(st, StatusCode::FORBIDDEN, "{v}");
}

#[tokio::test]
async fn only_the_laptop_starts_lists_or_revokes_pairing() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    for method in [Method::GET, Method::POST, Method::DELETE] {
        // A phone on the Wi-Fi, with or without the host token.
        for headers in [vec![], vec![("cookie", cookie.as_str())]] {
            let (st, v) = call(&s.state, request(method.clone(), "/api/gm/host-pair", PHONE, &headers, None)).await;
            assert_eq!(st, StatusCode::FORBIDDEN, "{method} {v}");
        }
        // A tunnel hop on loopback (cloudflared on this computer) is not the laptop either.
        for marks in TUNNEL_MARKS {
            let (st, _) = call(&s.state, request(method.clone(), "/api/gm/host-pair", LAPTOP, marks, None)).await;
            assert_eq!(st, StatusCode::FORBIDDEN, "{method} {marks:?}");
        }
    }
    assert_eq!(is_host(&s.state, &cookie, &[]).await.1, json!({"host": true}), "nothing above revoked it");
    let (st, v) = call(&s.state, laptop(Method::GET, "/api/gm/host-pair")).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["paired"]["label"], "Derek's phone");
    assert_eq!(v["paired"]["address"], "192.168.1.50");
    assert!(!v.to_string().contains(cookie.trim_start_matches("rr_host=")), "status never shows the token: {v}");
}

#[tokio::test]
async fn a_tunnel_marked_request_is_refused_even_with_a_valid_token() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    for marks in TUNNEL_MARKS {
        let (st, _) = is_host(&s.state, &cookie, marks).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{marks:?}");
        let mut h = vec![("cookie", cookie.as_str())];
        h.extend_from_slice(marks);
        assert_eq!(ws_status(s.gm, "/ws/host", &h).await, 403, "{marks:?}");
        // Pairing itself is refused through a tunnel too, with a live code.
        let code = start_code(&s.state).await;
        let (st, _, _) = call_on(gm_app(s.state.clone()), request(Method::POST, "/api/host/pair", PHONE, marks, Some(json!({"code": code})))).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{marks:?}");
    }
    // A public peer address, no headers at all.
    let (st, _) = call(&s.state, request(Method::GET, "/api/host/me", "203.0.113.9:4000", &[("cookie", &cookie)], None)).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // The guest listener (the only tunnel-safe port) has no host routes at all.
    let room = s.state.join.code();
    for path in ["/api/host/me".to_string(), format!("/ws/host?room={room}"), "/api/host/pair".into(), "/api/gm/host-pair".into()] {
        let (st, _, _) = call_on(submit_app(s.state.clone()), request(Method::GET, &path, "127.0.0.1:41000", &[("cookie", &cookie), ("host", "family.trycloudflare.com"), ("cf-connecting-ip", "203.0.113.9")], None)).await;
        assert_eq!(st, StatusCode::NOT_FOUND, "{path}");
    }
}

/// PR #164: another device or port on the Wi-Fi can't drive the host routes
/// from its own page: `/ws/host` and the pairing POST want Origin == Host.
#[tokio::test]
async fn a_foreign_lan_origin_is_refused_on_the_host_socket_and_pairing() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    let own = format!("http://{}", s.gm);
    for foreign in ["http://192.168.1.77:8080", "http://printer.local", "http://127.0.0.1:1", "null"] {
        assert_eq!(ws_status(s.gm, "/ws/host", &[("cookie", &cookie), ("origin", foreign)]).await, 403, "{foreign}");
        let code = start_code(&s.state).await;
        let (st, _, _) = call_on(
            gm_app(s.state.clone()),
            request(Method::POST, "/api/host/pair", PHONE, &[("origin", foreign)], Some(json!({"code": code}))),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{foreign}");
    }
    // The game's own page still works.
    assert_eq!(ws_status(s.gm, "/ws/host", &[("cookie", &cookie), ("origin", &own)]).await, 101);
    let code = start_code(&s.state).await;
    let (st, _, _) = call_on(
        gm_app(s.state.clone()),
        request(Method::POST, "/api/host/pair", PHONE, &[("origin", "http://192.168.1.10:3001")], Some(json!({"code": code}))),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "same origin as the request's Host");
}

/// PR #164: a late START SHOW tap from the phone (the laptop started first)
/// is refused; it never replaces the live run. The laptop's own versioned
/// Start bounces the same way when the phone started first.
#[tokio::test]
async fn a_late_start_never_replaces_a_live_show() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    host.recv_type("snapshot").await;
    let mut gm = Client::connect(s.gm, "/ws/gm", None).await;
    let lobby = version(&s.state).await;
    gm.send(json!({"type": "show-start", "expectVersion": lobby})).await;
    let show = host.show_where(|sh| sh["phase"] == "act1_receipts").await;
    host.send(json!({"type": "show-next", "expectVersion": show["version"]})).await;
    let moved = host.show_where(|sh| sh["step"] != show["step"]).await;
    // The phone's START SHOW tap arrives late, with or without a version.
    for late in [json!({"type": "show-start", "expectVersion": lobby}), json!({"type": "show-start"})] {
        host.send(late.clone()).await;
        let err = host.recv_type("error").await;
        assert!(err["code"] == "wrong_step" || err["code"] == "stale_version", "{late} {err}");
    }
    assert_eq!(version(&s.state).await, moved["version"].as_u64().unwrap(), "the live run is untouched");
    // Back in the lobby the phone starts; the laptop's stale START bounces.
    gm.send(json!({"type": "show-reset-lobby"})).await;
    let lobby = host.show_where(|sh| sh["phase"] == "lobby").await["version"].as_u64().unwrap();
    host.send(json!({"type": "show-start", "expectVersion": lobby})).await;
    let started = host.show_where(|sh| sh["phase"] == "act1_receipts").await;
    gm.send(json!({"type": "show-start", "expectVersion": lobby})).await;
    assert_eq!(gm.recv_type("error").await["code"], "stale_version");
    assert_eq!(version(&s.state).await, started["version"].as_u64().unwrap());
}

#[tokio::test]
async fn revoking_closes_the_host_socket_and_refuses_the_token() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    host.recv_type("snapshot").await;
    let (st, v) = call(&s.state, laptop(Method::GET, "/api/gm/host-pair")).await;
    assert_eq!((st, v["paired"]["online"].clone()), (StatusCode::OK, json!(1)));
    let (st, v) = call(&s.state, laptop(Method::DELETE, "/api/gm/host-pair")).await;
    assert_eq!(st, StatusCode::OK);
    assert!(v.get("paired").is_none(), "{v}");
    let kicked = host.recv_type("kicked").await;
    assert!(kicked["reason"].as_str().unwrap().contains("no longer the host"), "{kicked}");
    assert_eq!(host.recv().await["type"], "__closed");
    assert_eq!(is_host(&s.state, &cookie, &[]).await.1, json!({"host": false}));
    assert_eq!(ws_status(s.gm, "/ws/host", &[("cookie", &cookie)]).await, 401);
}

/// The pairing ends on the server after its session (12 hours by default):
/// an already-open host socket loses its authority on its next command, show
/// or room, and is closed; the token opens nothing again.
#[tokio::test]
async fn an_expired_pairing_closes_open_host_sockets_on_their_next_command() {
    let s = server_custom(|c| c.limits.host_session_ms = 800).await;
    let cookie = paired(&s.state).await;
    let mut show_socket = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    let mut room_socket = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    show_socket.recv_type("snapshot").await;
    let snap = room_socket.recv_type("snapshot").await;
    let room_version = snap["room"]["roomVersion"].as_u64().unwrap();
    let v = version(&s.state).await;
    tokio::time::sleep(Duration::from_millis(1_000)).await;
    show_socket.send(json!({"type": "show-start", "expectVersion": v})).await;
    room_socket.send(json!({"type": "set-qr-snapped", "snapped": true, "expectVersion": room_version})).await;
    for socket in [&mut show_socket, &mut room_socket] {
        let kicked = socket.recv_type("kicked").await;
        assert!(kicked["reason"].as_str().unwrap().contains("no longer the host"), "{kicked}");
        assert_eq!(socket.recv().await["type"], "__closed");
    }
    let room = rewind_rumble_server::lobby::snapshot(&s.state).await;
    assert_eq!(room.show_state.version, v, "the expired phone started the show");
    assert!(!room.qr_snapped, "the expired phone snapped the QR");
    assert_eq!(is_host(&s.state, &cookie, &[]).await.1, json!({"host": false}));
    assert_eq!(ws_status(s.gm, "/ws/host", &[("cookie", &cookie)]).await, 401);
}

#[tokio::test]
async fn pairing_another_phone_retires_the_first() {
    let s = server().await;
    let first = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&first)).await;
    host.recv_type("snapshot").await;
    let second = paired(&s.state).await;
    host.recv_type("kicked").await;
    assert_eq!(is_host(&s.state, &first, &[]).await.1, json!({"host": false}));
    assert_eq!(is_host(&s.state, &second, &[]).await.1, json!({"host": true}));
}

#[tokio::test]
async fn expired_and_reused_codes_are_refused() {
    let s = server_with(HostLimits { code_ttl_ms: 150, ..HostLimits::default() }).await;
    let code = start_code(&s.state).await;
    tokio::time::sleep(Duration::from_millis(250)).await;
    let (st, _, _) = call_on(gm_app(s.state.clone()), request(Method::POST, "/api/host/pair", PHONE, &[], Some(json!({"code": code})))).await;
    assert_eq!(st, StatusCode::FORBIDDEN, "expired");
    let code = start_code(&s.state).await;
    pair(&s.state, &code).await;
    let (st, _, _) = call_on(gm_app(s.state.clone()), request(Method::POST, "/api/host/pair", "192.168.1.51:50000", &[], Some(json!({"code": code})))).await;
    assert_eq!(st, StatusCode::FORBIDDEN, "reused");
}

#[tokio::test]
async fn pairing_attempts_are_rate_limited() {
    let s = server().await;
    let code = start_code(&s.state).await;
    let attempt = |c: &str| request(Method::POST, "/api/host/pair", PHONE, &[], Some(json!({"code": c})));
    // A code dies after five wrong tries from anyone.
    for i in 0..5 {
        let (st, _, _) = call_on(gm_app(s.state.clone()), attempt(&format!("ZZZZZZZ{i}"))).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
    }
    // ... and this phone is now out of attempts: 429 before anything is compared.
    let (st, h, _) = call_on(gm_app(s.state.clone()), attempt(&code)).await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
    assert!(h.contains_key(header::RETRY_AFTER));
    // Another phone with the old (dead) code gets nothing either.
    let (st, _, _) = call_on(gm_app(s.state.clone()), request(Method::POST, "/api/host/pair", "192.168.1.77:1", &[], Some(json!({"code": code})))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn the_token_reaches_live_show_commands_and_nothing_else() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    host.recv_type("snapshot").await;
    // START + NEXT from the host bar run the GM's own path.
    let v0 = version(&s.state).await;
    host.send(json!({"type": "show-start"})).await;
    let show = host.show_where(|sh| sh["phase"] == "act1_receipts").await;
    assert!(show["version"].as_u64().unwrap() > v0);
    host.send(json!({"type": "show-next", "expectVersion": show["version"]})).await;
    let next = host.show_where(|sh| sh["step"] != show["step"]).await;
    // Everything else on the socket is refused and changes nothing.
    let before = version(&s.state).await;
    assert_eq!(before, next["version"].as_u64().unwrap());
    for bad in [
        json!({"type": "show-reset-lobby"}),
        json!({"type": "show-jump-act", "phase": "finale_awards"}),
        json!({"type": "show-bingo-action", "action": "stamp_all"}),
        json!({"type": "show-bingo-action", "action": "select_member", "memberId": "grandpa-hal", "expectVersion": before}),
        json!({"type": "show-set-auto-advance", "enabled": false}),
        json!({"type": "set-paused", "paused": true}),
        json!({"type": "set-tv-muted", "muted": true}),
        json!({"type": "unstick-all"}),
        json!({"type": "kick-player", "memberId": "grandma-rose", "reason": "x"}),
        json!({"type": "join-seat", "memberId": "grandma-rose"}),
        json!({"type": "show-submit-answer", "roundId": "x", "choiceId": "y"}),
    ] {
        host.send(bad.clone()).await;
        let err = host.recv_type("error").await;
        assert_eq!(err["code"], "invalid_message", "{bad}");
    }
    assert_eq!(version(&s.state).await, before);
    let snap = rewind_rumble_server::lobby::snapshot(&s.state).await;
    assert!(!snap.paused && !snap.tv_muted);
    // GM Studio, imports, uploads and invites: the cookie is no credential there
    // from a tunnel, and the laptop-only pairing controls refuse the phone.
    for (method, path) in [(Method::GET, "/api/gm/overview"), (Method::POST, "/api/gm/forms-csv/import"), (Method::GET, "/api/gm/room-code"), (Method::POST, "/api/gm/members")] {
        let (st, _) = call(&s.state, request(method.clone(), path, PHONE, &[("cookie", &cookie), ("cf-connecting-ip", "203.0.113.9")], Some(json!({})))).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{method} {path}");
    }
    let (st, _) = call(&s.state, request(Method::DELETE, "/api/gm/host-pair", PHONE, &[("cookie", &cookie)], None)).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
}

// ---------------------------------------------------------------------------
// Fairness: the host phone never receives the GM's cues; DER-123: its host
// socket gets only the judging key (`show-host-key`), its player socket nothing
// ---------------------------------------------------------------------------

/// The fields a `show-host-key` frame's key may carry (no live answers, tallies, subjects or media).
const HOST_KEY_FIELDS: [&str; 5] = ["version", "phase", "roundId", "feud", "jeopardy"];

/// DER-123: a `show-host-key` frame carries only [`HOST_KEY_FIELDS`].
fn assert_key_shape(f: &Value) {
    let key = f["key"].as_object().unwrap_or_else(|| panic!("a host key: {f}"));
    assert!(key.keys().all(|k| HOST_KEY_FIELDS.contains(&k.as_str())), "the host key carries more than the judging slice: {f}");
    if let Some(j) = key.get("jeopardy") {
        let j = j.as_object().unwrap();
        assert!(j.keys().all(|k| ["category", "row", "value", "answer"].contains(&k.as_str())), "{f}");
    }
}

fn has_key(v: &Value, key: &str) -> bool {
    match v {
        Value::Object(m) => m.contains_key(key) || m.values().any(|x| has_key(x, key)),
        Value::Array(a) => a.iter().any(|x| has_key(x, key)),
        _ => false,
    }
}

#[tokio::test]
async fn a_playing_host_phone_never_receives_the_answer_keys() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    // The host phone plays (a seat on /ws/room) and hosts (/ws/host).
    let mut phone = Client::connect(s.gm, "/ws/room", None).await;
    phone.send(json!({"type": "join-seat", "memberId": "grandma-rose"})).await;
    phone.recv_type("seat-assigned").await;
    let mut other = Client::connect(s.gm, "/ws/room", None).await;
    other.send(json!({"type": "join-seat", "memberId": "grandpa-hal"})).await;
    other.recv_type("seat-assigned").await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    let mut gm = Client::connect(s.gm, "/ws/gm", None).await;
    host.send(json!({"type": "show-start"})).await;
    let show = host.show_where(|sh| sh["phase"] == "act1_receipts").await;
    // Into Act 3 (the laptop's act jumper), then every round in its running order.
    gm.send(json!({"type": "show-jump-act", "phase": "act3_hot_seat"})).await;
    let intro = host.show_where(|sh| sh["phase"] == "act3_hot_seat").await;
    assert!(intro["version"].as_u64() > show["version"].as_u64());
    let cues = loop {
        let v = gm.recv_type("show-host-cues").await;
        if v["cues"]["phase"] == "act3_hot_seat" && v["cues"]["rounds"].is_array() {
            break v["cues"].clone();
        }
    };
    let rounds = cues["rounds"].as_array().unwrap().clone();
    let mut kinds_seen = vec![];
    for r in &rounds {
        let v = version(&s.state).await;
        host.send(json!({"type": "show-jump-round", "roundIndex": r["index"], "expectVersion": v})).await;
        let open = host.show_where(|sh| sh["phase"] == "act3_hot_seat" && sh["roundIndex"] == r["index"] && sh["step"] != "intro").await;
        kinds_seen.push(r["kind"].as_str().unwrap().to_string());
        // The laptop's /gm gets the key for this round ...
        let gm_cues = loop {
            let v = gm.recv_type("show-host-cues").await;
            if v["cues"]["version"] == open["version"] {
                break v["cues"].clone();
            }
        };
        match r["kind"].as_str().unwrap() {
            "family_feud" => assert!(gm_cues["feudBoard"].is_object(), "{gm_cues}"),
            "personal_jeopardy" => assert!(gm_cues["jeopardyBoard"].is_object(), "{gm_cues}"),
            _ => {}
        }
    }
    assert!(kinds_seen.iter().any(|k| k == "family_feud") && kinds_seen.iter().any(|k| k == "personal_jeopardy"), "{kinds_seen:?}");
    // Personal Jeopardy: the host bar opens a square and judges it.
    let v = version(&s.state).await;
    host.send(json!({"type": "show-jeopardy-pick", "category": 0, "row": 0, "expectVersion": v})).await;
    host.show_where(|sh| sh["jeopardy"]["phase"] == "clue").await;
    let v = version(&s.state).await;
    host.send(json!({"type": "show-jeopardy-skip", "expectVersion": v})).await;
    host.show_where(|sh| sh["jeopardy"]["phase"] == "revealed").await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    // ... and the host phone's two sockets never saw the cues (its host socket
    // gets only the DER-123 judging key, checked for shape here).
    let mut frames = host.drain();
    frames.extend(phone.drain());
    assert!(frames.len() > 10);
    for f in &frames {
        assert_ne!(f["type"], "show-host-cues", "{f}");
        if f["type"] == "show-host-key" {
            assert_key_shape(f);
            continue;
        }
        for k in ["feudBoard", "jeopardyBoard", "sentenceBoard", "liveAnswers", "correctChoiceId", "correctChoiceIds", "surveyTally", "subjectSeatId", "subjectName"] {
            assert!(!has_key(f, k), "the host phone received `{k}`: {f}");
        }
    }
    let gm_frames = gm.drain();
    assert!(gm_frames.iter().any(|f| has_key(f, "jeopardyBoard")), "control: the laptop does get the key");
}

/// `bingo.json` with two cards (Rose crushed 4 of 24 goals), so Act 5 plays
/// a Goal Count Guess per card.
fn write_bingo(state: &AppState) {
    let cell = |owner: &str, i: usize| match i {
        12 => json!({"text": "FREE", "completed": false, "freeSpace": true}),
        _ => json!({"text": format!("{owner} goal #{i}"), "completed": owner == "rose" && i.is_multiple_of(6)}),
    };
    let card = |id: &str, owner: &str| json!({"memberId": id, "title": format!("{owner}'s 2026"), "cells": (0..25).map(|i| cell(owner, i)).collect::<Vec<_>>(), "updatedAt": "2026-12-01T18:00:00Z"});
    let bingo = json!({"cards": {"grandma-rose": card("grandma-rose", "rose"), "grandpa-hal": card("grandpa-hal", "hal")}, "media": {}});
    std::fs::write(state.config.data_dir.join("bingo.json"), bingo.to_string()).unwrap();
}

/// Keys only the laptop's cues may carry while an answer is still hidden.
const SECRET_KEYS: [&str; 11] =
    ["feudBoard", "jeopardyBoard", "sentenceBoard", "liveAnswers", "correctChoiceId", "correctChoiceIds", "correctLabel", "actualValue", "surveyTally", "subjectSeatId", "subjectName"];

/// No secret key, and no author on a not-yet-revealed Finish the Sentence ballot.
fn assert_no_secrets(frames: &[Value], what: &str) {
    for f in frames {
        assert_ne!(f["type"], "show-host-cues", "{what}: {f}");
        if f["type"] == "show-host-key" {
            // DER-123: the host socket's judging key holds Feud and Jeopardy only, never a ballot or a count.
            assert_key_shape(f);
            assert!(f["key"].get("feud").is_none() && f["key"].get("jeopardy").is_none(), "{what}: a judging key outside Feud/Jeopardy: {f}");
            continue;
        }
        for k in SECRET_KEYS {
            assert!(!has_key(f, k), "{what} received `{k}`: {f}");
        }
        for show in [&f["show"], &f["room"]["showState"]] {
            if show["sentence"]["stage"] != "revealed" {
                for e in show["sentence"]["entries"].as_array().into_iter().flatten() {
                    assert!(e.get("seatId").is_none() && e.get("name").is_none(), "{what}: an unrevealed ending is signed: {f}");
                }
            }
        }
    }
}

/// PR #164 review: the fairness check through Finish the Sentence voting,
/// an Act 5 Goal Count Guess, and fresh (reconnect) snapshots of both of the
/// phone's sockets: the laptop's GM channel has each key, the phone never
/// does until the public reveal.
#[tokio::test]
async fn the_host_phone_gets_no_keys_in_voting_the_goal_guess_or_a_reconnect() {
    let s = server().await;
    // Keep exercising the host-paced ballot with an explicit GM starter.
    s.state.store.lock().await.sentence_starters.starters.push(rewind_rumble_server::sentence_starters::SentenceStarter {
        id: "test-starter".into(), text: "The dog ran off with ____".into(),
        source: rewind_rumble_server::sentence_starters::StarterSource::Gm,
        approved: true, spice: None, author_member_id: None, updated_at: None,
    });
    write_bingo(&s.state);
    let cookie = paired(&s.state).await;
    let seat = |id: &'static str| async move {
        let mut c = Client::connect(s.gm, "/ws/room", None).await;
        c.send(json!({"type": "join-seat", "memberId": id})).await;
        c.recv_type("seat-assigned").await;
        c
    };
    let mut phone = seat("grandma-rose").await;
    let mut other = seat("grandpa-hal").await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    let mut gm = Client::connect(s.gm, "/ws/gm", None).await;
    host.send(json!({"type": "show-start"})).await;
    host.show_where(|sh| sh["phase"] == "act1_receipts").await;
    gm.send(json!({"type": "show-jump-act", "phase": "act3_hot_seat"})).await;
    host.show_where(|sh| sh["phase"] == "act3_hot_seat").await;
    let rounds = loop {
        let v = gm.recv_type("show-host-cues").await;
        if v["cues"]["phase"] == "act3_hot_seat" && v["cues"]["rounds"].is_array() {
            break v["cues"]["rounds"].as_array().unwrap().clone();
        }
    };
    // Finish the Sentence: both seats write, the host bar opens the vote.
    let at = rounds.iter().find(|r| r["kind"] == "finish_sentence").expect("a Finish the Sentence round")["index"].clone();
    host.send(json!({"type": "show-jump-round", "roundIndex": at, "expectVersion": version(&s.state).await})).await;
    let open = host.show_where(|sh| sh["sentence"]["stage"] == "writing").await;
    let rid = open["prompt"]["roundId"].as_str().or(open["roundId"].as_str()).map(str::to_owned).expect("round id");
    phone.send(json!({"type": "show-sentence-submit", "roundId": rid, "text": "the llama did it"})).await;
    other.send(json!({"type": "show-sentence-submit", "roundId": rid, "text": "grandpa's toupee"})).await;
    host.show_where(|sh| sh["sentence"]["submittedSeatIds"].as_array().is_some_and(|a| a.len() == 2)).await;
    host.send(json!({"type": "show-reveal", "expectVersion": version(&s.state).await})).await;
    let voting = host.show_where(|sh| sh["sentence"]["stage"] == "voting").await;
    let board = loop {
        let v = gm.recv_type("show-host-cues").await;
        if v["cues"]["version"] == voting["version"] {
            break v["cues"]["sentenceBoard"].clone();
        }
    };
    assert!(board["entries"].as_array().is_some_and(|e| e.len() == 2 && e.iter().all(|x| x["seatId"].is_string())), "control: the laptop sees the authors: {board}");
    // Reconnect both of the phone's sockets mid-vote: their opening snapshots carry no keys either.
    let mut phone2 = Client::connect(s.gm, "/ws/room", None).await;
    phone2.send(json!({"type": "join-seat", "memberId": "grandma-rose"})).await;
    phone2.recv_type("seat-assigned").await;
    let mut host2 = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    host2.show_where(|sh| sh["sentence"]["stage"] == "voting").await;
    let mut gm2 = Client::connect(s.gm, "/ws/gm", None).await;
    let fresh = gm2.recv_type("show-host-cues").await;
    assert!(fresh["cues"]["sentenceBoard"].is_object(), "control: a reconnecting laptop gets the key: {fresh}");
    tokio::time::sleep(Duration::from_millis(150)).await;
    for (c, what) in [(&mut host, "the host socket"), (&mut phone, "the player socket"), (&mut host2, "the reconnected host socket"), (&mut phone2, "the reconnected player socket")] {
        let frames = c.drain();
        assert!(!frames.is_empty());
        assert_no_secrets(&frames, what);
    }
    // Act 5: the first Goal Count Guess opens from the host bar.
    gm.send(json!({"type": "show-jump-act", "phase": "act5_wrapped_bingo"})).await;
    let intro = host2.show_where(|sh| sh["phase"] == "act5_wrapped_bingo").await;
    host2.send(json!({"type": "show-next", "expectVersion": intro["version"]})).await;
    let guess = host2.show_where(|sh| sh["step"] == "goal_guess").await;
    let cues = loop {
        let v = gm.recv_type("show-host-cues").await;
        if v["cues"]["version"] == guess["version"] {
            break v["cues"].clone();
        }
    };
    assert!(cues["actualValue"].is_u64() && cues["correctChoiceId"].is_string(), "control: the laptop has the count: {cues}");
    let mut host3 = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    host3.show_where(|sh| sh["step"] == "goal_guess").await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    for (c, what) in [(&mut host2, "the host socket (guess)"), (&mut phone2, "the player socket (guess)"), (&mut host3, "a reconnected host socket (guess)")] {
        let frames = c.drain();
        assert_no_secrets(&frames, what);
    }
    // The public reveal is where the count reaches everyone.
    host2.send(json!({"type": "show-reveal", "expectVersion": guess["version"]})).await;
    let shown = host2.show_where(|sh| sh["step"] == "goal_guess_reveal").await;
    assert!(has_key(&shown, "actualValue") || has_key(&shown, "correctChoiceId"), "the reveal is public: {shown}");
}

/// The `show-host-key` (on `c`) for show `version`, already received or next.
/// (A direct frame can land before the broadcast `show-state` it goes with.)
async fn key_for(c: &mut Client, version: &Value) -> Value {
    if let Some(v) = c.seen.iter().rev().find(|v| v["type"] == "show-host-key" && v["key"]["version"] == *version) {
        return v["key"].clone();
    }
    loop {
        let v = c.recv_type("show-host-key").await;
        if v["key"]["version"] == *version {
            return v["key"].clone();
        }
    }
}

/// The newest GM cues (on `gm`) for show `version`.
async fn cues_for(gm: &mut Client, version: &Value) -> Value {
    loop {
        let v = gm.recv_type("show-host-cues").await;
        if v["cues"]["version"] == *version {
            return v["cues"].clone();
        }
    }
}

/// DER-123: the host judges a spoken answer from the couch. The paired phone's
/// host socket gets the open Feud board (every answer and its points, which are
/// flipped) and the open Jeopardy clue's response, the same key the laptop's
/// cues hold, on every change and on a reconnect. The TV and every player
/// socket (the host's own included) never get it: no `show-host-key` frame, no
/// hidden tile's label, and no unrevealed response anywhere in what they receive.
#[tokio::test]
async fn the_host_socket_gets_the_judging_key_and_no_tv_or_player_socket_does() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    let seat = |id: &'static str| async move {
        let mut c = Client::connect(s.gm, "/ws/room", None).await;
        c.send(json!({"type": "join-seat", "memberId": id})).await;
        c.recv_type("seat-assigned").await;
        c
    };
    // The host's own player socket carries the host cookie too (one phone, one browser).
    let mut phone = {
        let mut c = Client::connect(s.gm, "/ws/room", Some(&cookie)).await;
        c.send(json!({"type": "join-seat", "memberId": "grandma-rose"})).await;
        c.recv_type("seat-assigned").await;
        c
    };
    let mut other = seat("grandpa-hal").await;
    let mut tv = Client::connect(s.gm, "/ws/room", None).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    let mut gm = Client::connect(s.gm, "/ws/gm", None).await;
    host.send(json!({"type": "show-start"})).await;
    host.show_where(|sh| sh["phase"] == "act1_receipts").await;
    gm.send(json!({"type": "show-jump-act", "phase": "act3_hot_seat"})).await;
    host.show_where(|sh| sh["phase"] == "act3_hot_seat").await;
    let rounds = loop {
        let v = gm.recv_type("show-host-cues").await;
        if v["cues"]["phase"] == "act3_hot_seat" && v["cues"]["rounds"].is_array() {
            break v["cues"]["rounds"].as_array().unwrap().clone();
        }
    };
    let index_of = |kind: &str| rounds.iter().find(|r| r["kind"] == kind).unwrap_or_else(|| panic!("a {kind} round"))["index"].clone();
    // What the TV and players got before the Feud board opened is not under test.
    for c in [&mut phone, &mut other, &mut tv] {
        c.drain();
    }
    let seen_before = |c: &mut Client| c.drain().len();
    let (p0, o0, t0) = (seen_before(&mut phone), seen_before(&mut other), seen_before(&mut tv));

    // Family Feud: the host socket's key is the laptop's whole board.
    host.send(json!({"type": "show-jump-round", "roundIndex": index_of("family_feud"), "expectVersion": version(&s.state).await})).await;
    let feud = host.show_where(|sh| sh["feud"].is_object() && sh["step"] != "intro").await;
    let key = key_for(&mut host, &feud["version"]).await;
    let board = cues_for(&mut gm, &feud["version"]).await["feudBoard"].clone();
    assert!(board["answers"].as_array().is_some_and(|a| a.len() >= 3), "control: the laptop has the board: {board}");
    assert_eq!(key["feud"], board, "the host phone gets every answer, its points and what is flipped");
    assert!(key.get("jeopardy").is_none());
    let labels: Vec<String> = board["answers"].as_array().unwrap().iter().map(|a| a["label"].as_str().unwrap().to_string()).collect();
    // Each room socket reached this exact Feud version (the negative checks below cover it).
    for c in [&mut phone, &mut other, &mut tv] {
        c.show_where(|sh| sh["version"] == feud["version"]).await;
    }
    // A reconnecting host socket gets it in its opening frames.
    let mut host2 = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    assert_eq!(key_for(&mut host2, &feud["version"]).await["feud"], board);

    // Personal Jeopardy: the open clue's response, the one the laptop judges against.
    host.send(json!({"type": "show-jump-round", "roundIndex": index_of("personal_jeopardy"), "expectVersion": version(&s.state).await})).await;
    let jp = host.show_where(|sh| sh["jeopardy"]["phase"] == "board").await;
    assert!(key_for(&mut host, &jp["version"]).await.get("jeopardy").is_none(), "no clue open, no response");
    host.send(json!({"type": "show-jeopardy-pick", "category": 0, "row": 0, "expectVersion": jp["version"]})).await;
    let clue = host.show_where(|sh| sh["jeopardy"]["phase"] == "clue").await;
    let key = key_for(&mut host, &clue["version"]).await;
    let gm_clue = cues_for(&mut gm, &clue["version"]).await["jeopardyBoard"]["categories"][0]["clues"][0].clone();
    let answer = gm_clue["answer"].as_str().expect("control: the laptop has the response").to_string();
    assert_eq!(key["jeopardy"], json!({"category": 0, "row": 0, "value": gm_clue["value"], "answer": answer}));
    assert!(key.get("feud").is_none());
    // ... and this exact open clue, with the response still unrevealed.
    for c in [&mut phone, &mut other, &mut tv] {
        let shown = c.show_where(|sh| sh["version"] == clue["version"]).await;
        assert_eq!(shown["jeopardy"]["phase"], "clue");
    }

    // The TV and both players (the host's own player socket included): none of it.
    for (c, from, what) in [(&mut phone, p0, "the host's player socket"), (&mut other, o0, "a player socket"), (&mut tv, t0, "the TV")] {
        let frames = c.drain()[from..].to_vec();
        assert!(!frames.is_empty(), "{what} saw the rounds open");
        assert_no_secrets(&frames, what);
        for f in &frames {
            assert_ne!(f["type"], "show-host-key", "{what}: {f}");
            let text = f.to_string();
            for show in [&f["show"], &f["room"]["showState"]] {
                for t in show["feud"]["tiles"].as_array().into_iter().flatten().filter(|t| t["revealed"] != true) {
                    assert!(t.get("label").is_none() && t.get("points").is_none(), "{what}: a hidden tile is labelled: {f}");
                }
            }
            for l in &labels {
                assert!(!text.contains(&format!("\"{l}\"")), "{what} received the hidden Feud answer {l:?}: {f}");
            }
            assert!(!text.contains(&format!("\"{answer}\"")), "{what} received the unrevealed Jeopardy response {answer:?}: {f}");
        }
    }
    // Every host-socket key frame is the judging slice and nothing more.
    for f in host.drain().iter().chain(host2.drain().iter()).filter(|f| f["type"] == "show-host-key") {
        assert_key_shape(f);
    }
}

/// Opens Act 3 on `gm` and returns the Family Feud round's index on the strip.
async fn act3_feud_index(state: &AppState, gm: &mut Client) -> Value {
    gm.send(json!({"type": "show-start", "expectVersion": version(state).await})).await;
    gm.send(json!({"type": "show-jump-act", "phase": "act3_hot_seat"})).await;
    loop {
        let v = gm.recv_type("show-host-cues").await;
        if v["cues"]["phase"] == "act3_hot_seat" && v["cues"]["rounds"].is_array() {
            let rounds = v["cues"]["rounds"].as_array().unwrap();
            return rounds.iter().find(|r| r["kind"] == "family_feud").expect("a Feud round")["index"].clone();
        }
    }
}

/// Everything `c` receives until its socket closes.
async fn until_closed(c: &mut Client) -> Vec<Value> {
    let mut out = vec![];
    loop {
        let v = c.recv().await;
        if v["type"] == "__closed" {
            return out;
        }
        out.push(v);
    }
}

/// DER-123 review: a host socket whose pairing ran out its session while it
/// sat idle (no command to trip the per-command check) gets no key when the
/// laptop then opens a Feud board: it is told it is no longer the host and closed.
#[tokio::test]
async fn an_idle_host_socket_past_its_session_gets_no_key_when_a_board_opens() {
    let s = server_custom(|c| c.limits.host_session_ms = 2_500).await;
    let cookie = paired(&s.state).await;
    let paired_at = std::time::Instant::now();
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    let mut gm = Client::connect(s.gm, "/ws/gm", None).await;
    let feud = act3_feud_index(&s.state, &mut gm).await;
    host.show_where(|sh| sh["phase"] == "act3_hot_seat").await;
    assert!(host.drain().iter().any(|f| f["type"] == "show-host-key"), "control: the live pairing got its keys");
    assert!(paired_at.elapsed() < Duration::from_millis(2_000), "control: Act 3 opened inside the session");
    tokio::time::sleep(Duration::from_millis(2_700).saturating_sub(paired_at.elapsed())).await;
    gm.send(json!({"type": "show-jump-round", "roundIndex": feud, "expectVersion": version(&s.state).await})).await;
    let frames = until_closed(&mut host).await;
    gm.show_where(|sh| sh["feud"].is_object()).await; // control: the board opened
    assert!(frames.iter().all(|f| f["type"] != "show-host-key"), "an expired socket got a key: {frames:?}");
    let kicked = frames.iter().find(|f| f["type"] == "kicked").expect("told why");
    assert!(kicked["reason"].as_str().unwrap().contains("no longer the host"), "{kicked}");
}

/// DER-123 review: the key is checked against the pairing when it is written,
/// so a socket still open after the laptop revoked or re-paired (here its kick
/// is never queued) gets no key for the board that opens next.
#[tokio::test]
async fn a_revoked_or_replaced_host_socket_gets_no_key() {
    for replace in [false, true] {
        let s = server().await;
        let cookie = paired(&s.state).await;
        let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
        let mut gm = Client::connect(s.gm, "/ws/gm", None).await;
        let feud = act3_feud_index(&s.state, &mut gm).await;
        host.show_where(|sh| sh["phase"] == "act3_hot_seat").await;
        host.drain();
        // The pairing moves on WITHOUT closing the socket (close = false).
        let code = if replace { Some(start_code(&s.state).await) } else { None };
        rewind_rumble_server::lobby::change_host_pairing(&s.state, |h| {
            match &code {
                Some(code) => assert!(h.redeem("192.168.1.51", code, "Other phone", "192.168.1.51", std::time::Instant::now()).is_ok()),
                None => assert!(h.revoke()),
            }
            ((), false)
        })
        .await;
        gm.send(json!({"type": "show-jump-round", "roundIndex": feud, "expectVersion": version(&s.state).await})).await;
        let frames = until_closed(&mut host).await;
        let what = if replace { "replaced" } else { "revoked" };
        gm.show_where(|sh| sh["feud"].is_object()).await; // control: the board opened
        assert!(frames.iter().all(|f| f["type"] != "show-host-key"), "a {what} socket got a key: {frames:?}");
        assert!(frames.iter().any(|f| f["type"] == "kicked"), "a {what} socket is told why: {frames:?}");
    }
}

/// DER-108: the paired host phone runs the room from the couch: the TV's QR
/// snap, the soundboard, the live roster (add a guest, kick a phone) and a new
/// join code, each through the laptop's own code; a socket that is not the
/// host's cannot send them.
#[tokio::test]
async fn the_host_phone_snaps_the_qr_plays_sounds_and_manages_the_roster() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    let mut tv = Client::connect(s.gm, "/ws/room", None).await;
    let mut rose = Client::connect(s.gm, "/ws/room", None).await;
    rose.send(json!({"type": "join-seat", "memberId": "grandma-rose"})).await;
    rose.recv_type("seat-assigned").await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    let opening = host.recv_type("snapshot").await;
    assert!(opening["room"]["joinUrl"].as_str().is_some_and(|u| !u.is_empty()), "the host bar can show the join link: {opening}");

    let v = opening["room"]["roomVersion"].as_u64().unwrap();
    host.send(json!({"type": "set-qr-snapped", "snapped": true, "expectVersion": v})).await;
    assert_eq!(tv.recv_type("qr-snapped").await["snapped"], true);
    assert!(rewind_rumble_server::lobby::snapshot(&s.state).await.qr_snapped);
    assert_eq!(room_version(&s.state).await, v + 1);

    host.send(json!({"type": "play-sfx", "clip": "airhorn"})).await;
    assert_eq!(tv.recv_type("sfx").await["clip"], "airhorn");

    host.send(json!({"type": "add-guest", "name": "Nana Jo", "expectVersion": v + 1})).await;
    let snap = loop {
        let v = tv.recv_type("snapshot").await;
        if v["room"]["players"].as_array().unwrap().iter().any(|p| p["name"] == "Nana Jo") {
            break v;
        }
    };
    let guest = snap["room"]["players"].as_array().unwrap().iter().find(|p| p["name"] == "Nana Jo").unwrap().clone();
    assert_eq!(guest["isGuest"], true);
    host.send(json!({"type": "add-guest", "name": "", "expectVersion": v + 2})).await;
    assert_eq!(host.recv_type("error").await["code"], "invalid_name");

    let rose_seat = occupant(&s.state, "grandma-rose").await;
    host.send(json!({"type": "kick-player", "memberId": "grandma-rose", "occupant": rose_seat, "expectVersion": v + 2})).await;
    rose.recv_type("kicked").await;
    loop {
        let v = tv.recv_type("snapshot").await;
        let rose = v["room"]["players"].as_array().unwrap().iter().find(|p| p["memberId"] == "grandma-rose").cloned();
        if rose.is_none_or(|p| p["connected"] == false) {
            break;
        }
    }

    // A new join code (for phones joining through the tunnel) rotates once, in the
    // same broadcast the laptop's button makes.
    let old = s.state.join.code();
    host.send(json!({"type": "rotate-join-code", "expectVersion": v + 3})).await;
    let rotated = tokio::time::timeout(Duration::from_secs(5), async {
        while s.state.join.code() == old {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    });
    rotated.await.expect("the host phone's new join code lands");

    // A player socket cannot send the host phone's room commands.
    let mut other = Client::connect(s.gm, "/ws/room", None).await;
    other.send(json!({"type": "rotate-join-code", "expectVersion": v + 4})).await;
    assert_eq!(other.recv_type("error").await["code"], "invalid_message");
}

/// Fix round 1: every room change from the host phone or the laptop carries
/// the room version it was tapped against. The laptop and the phone both
/// confirming New Join Code from one room state rotate once (a guest who
/// rejoined with the new code is not dropped again); a double tap of Snap QR
/// or Add Guest lands once; a version-less command is not a command.
#[tokio::test]
async fn two_taps_from_one_room_state_change_the_room_once() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    host.recv_type("snapshot").await;
    let v = room_version(&s.state).await;

    // The laptop's confirm lands first...
    let (st, body) = call(&s.state, request(Method::POST, "/api/gm/room-code/rotate", LAPTOP, &[], Some(json!({"expectVersion": v})))).await;
    assert_eq!(st, StatusCode::OK, "{body}");
    assert_eq!(body["roomVersion"].as_u64(), Some(v + 1));
    let code = s.state.join.code();
    assert_eq!(body["code"], code.as_str());
    // ...a guest rejoins with the new code...
    let epoch = s.state.join.epoch();
    let (guest, _rx, _) = rewind_rumble_server::lobby::connect(&s.state, rewind_rumble_server::lobby::Channel::Room, Some(epoch)).await.expect("admitted with the new code");
    // ...and the phone's confirm, made against the same room, changes nothing.
    host.send(json!({"type": "rotate-join-code", "expectVersion": v})).await;
    assert_eq!(host.recv_type("error").await["code"], "stale_version");
    assert_eq!(s.state.join.code(), code, "a second rotation from the same room state");
    assert!(rewind_rumble_server::lobby::ownership(&s.state).await.conns.iter().any(|(id, _)| *id == guest), "the guest who rejoined was dropped again");
    // The other way round: the phone first, then the laptop's stale confirm.
    host.send(json!({"type": "rotate-join-code", "expectVersion": v + 1})).await;
    let rotated = tokio::time::timeout(Duration::from_secs(5), async {
        while s.state.join.code() == code {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    });
    rotated.await.expect("the phone's rotation lands");
    let code = s.state.join.code();
    let (st, body) = call(&s.state, request(Method::POST, "/api/gm/room-code/rotate", LAPTOP, &[], Some(json!({"expectVersion": v + 1})))).await;
    assert_eq!((st, body["code"].clone()), (StatusCode::CONFLICT, json!("stale_version")), "{body}");
    assert_eq!(s.state.join.code(), code);
    let (st, _) = call(&s.state, laptop(Method::POST, "/api/gm/room-code/rotate")).await;
    assert_eq!(st.as_u16() / 100, 4, "a rotation without a version is refused");
    assert_eq!(s.state.join.code(), code);

    // Snap QR and Add Guest: a double tap lands once.
    let v = room_version(&s.state).await;
    for _ in 0..2 {
        host.send(json!({"type": "set-qr-snapped", "snapped": true, "expectVersion": v})).await;
    }
    assert_eq!(host.recv_type("error").await["code"], "stale_version");
    // The snap moved the room, not the code: the laptop's confirm made against the code it shows (and that
    // code's version, from GET) is refused with a reason that doesn't claim the code changed.
    let (_, shown) = call(&s.state, laptop(Method::GET, "/api/gm/room-code")).await;
    assert_eq!((shown["code"].as_str(), shown["roomVersion"].as_u64()), (Some(code.as_str()), Some(v + 1)));
    let (st, body) = call(&s.state, request(Method::POST, "/api/gm/room-code/rotate", LAPTOP, &[], Some(json!({"expectVersion": v})))).await;
    assert_eq!((st, body["error"].clone()), (StatusCode::CONFLICT, json!("The room changed. Check and try again.")), "{body}");
    assert_eq!(s.state.join.code(), code);
    let v = room_version(&s.state).await;
    for _ in 0..2 {
        host.send(json!({"type": "add-guest", "name": "Nana Jo", "expectVersion": v})).await;
    }
    assert_eq!(host.recv_type("error").await["code"], "stale_version");
    let room = rewind_rumble_server::lobby::snapshot(&s.state).await;
    assert_eq!(room.players.iter().filter(|p| p.name == "Nana Jo").count(), 1, "one guest per tap");

    // No version: refused as not a command.
    for bad in [
        json!({"type": "set-qr-snapped", "snapped": false}),
        json!({"type": "add-guest", "name": "Nana Jo"}),
        json!({"type": "rotate-join-code"}),
        json!({"type": "kick-player", "memberId": "grandma-rose", "expectVersion": room.room_version}),
    ] {
        host.send(bad.clone()).await;
        assert_eq!(host.recv_type("error").await["code"], "invalid_message", "{bad}");
    }
    assert!(rewind_rumble_server::lobby::snapshot(&s.state).await.qr_snapped);
}

/// Fix round 1: a kick names the phone it means (the seat's `occupant`), so a
/// kick tapped before the seat changed hands never removes whoever has it now,
/// on the phone or the laptop.
#[tokio::test]
async fn a_late_kick_never_removes_whoever_took_the_seat_since() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    host.recv_type("snapshot").await;
    let mut gm = Client::connect(s.gm, "/ws/gm", None).await;
    let mut first = Client::connect(s.gm, "/ws/room", None).await;
    first.send(json!({"type": "join-seat", "memberId": "grandma-rose"})).await;
    first.recv_type("seat-assigned").await;
    let meant = occupant(&s.state, "grandma-rose").await;
    // Rose picks up another phone: the seat changes hands.
    let mut second = Client::connect(s.gm, "/ws/room", None).await;
    second.send(json!({"type": "join-seat", "memberId": "grandma-rose"})).await;
    second.recv_type("seat-assigned").await;
    first.recv_type("kicked").await;
    let now_held = occupant(&s.state, "grandma-rose").await;
    assert_ne!(now_held, meant, "a new phone is a new occupant");
    let v = room_version(&s.state).await;
    host.send(json!({"type": "kick-player", "memberId": "grandma-rose", "occupant": meant, "expectVersion": v})).await;
    assert_eq!(host.recv_type("error").await["code"], "stale_version");
    gm.send(json!({"type": "kick-player", "memberId": "grandma-rose", "occupant": meant, "expectVersion": v})).await;
    assert_eq!(gm.recv_type("error").await["code"], "stale_version");
    let room = rewind_rumble_server::lobby::snapshot(&s.state).await;
    assert!(room.players.iter().any(|p| p.member_id == "grandma-rose" && p.connected), "the replacement phone was kicked");
    assert_eq!(room.room_version, v);
    // The kick that names the phone holding the seat lands, once.
    for _ in 0..2 {
        host.send(json!({"type": "kick-player", "memberId": "grandma-rose", "occupant": now_held, "expectVersion": v})).await;
    }
    assert_eq!(second.recv_type("kicked").await["reason"], "Removed by Game Master");
    assert_eq!(host.recv_type("error").await["code"], "stale_version", "the double tap");
}

/// DER-108: the host phone stamps Goal Bingo with the GM's own versioned
/// command (a row at a time, then the rest of the card), never learning
/// which squares are done before they are shown; a stale tap is refused.
#[tokio::test]
async fn the_host_phone_stamps_goal_bingo() {
    let s = server().await;
    write_bingo(&s.state);
    let cookie = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    let mut gm = Client::connect(s.gm, "/ws/gm", None).await;
    host.send(json!({"type": "show-start"})).await;
    host.show_where(|sh| sh["phase"] == "act1_receipts").await;
    gm.send(json!({"type": "show-jump-act", "phase": "act5_wrapped_bingo"})).await;
    let mut show = host.show_where(|sh| sh["phase"] == "act5_wrapped_bingo").await;
    for (cmd, step) in [("show-next", "goal_guess"), ("show-reveal", "goal_guess_reveal"), ("show-next", "bingo_spotlight")] {
        host.send(json!({"type": cmd, "expectVersion": show["version"]})).await;
        show = host.show_where(|sh| sh["step"] == step).await;
    }
    assert!(show["goalWalk"].is_null(), "auto-advance is off in this server, so the GM paces the card");
    let hidden = |sh: &Value| sh["bingoSpotlight"]["cells"].as_array().unwrap().iter().filter(|c| c["state"] == "hidden").count();
    assert_eq!(hidden(&show), 25);

    host.send(json!({"type": "show-bingo-action", "action": "stamp_next", "expectVersion": show["version"]})).await;
    let row = host.show_where(|sh| hidden(sh) < 25).await;
    let shown: Vec<u64> = row["bingoSpotlight"]["cells"].as_array().unwrap().iter().filter(|c| c["state"] != "hidden").map(|c| c["index"].as_u64().unwrap()).collect();
    assert_eq!(shown, [0, 1, 2, 3, 4], "the top row, all at once");
    assert_eq!(row["bingoSpotlight"]["cells"][0]["state"], "done", "from the uploaded card: Rose crushed goal #0");

    // The same tap again is stale: it changes nothing.
    host.send(json!({"type": "show-bingo-action", "action": "stamp_next", "expectVersion": show["version"]})).await;
    assert_eq!(host.recv_type("error").await["code"], "stale_version");
    assert_eq!(version(&s.state).await, row["version"].as_u64().unwrap());

    host.send(json!({"type": "show-bingo-action", "action": "spotlight_cell", "cellIndex": 18, "expectVersion": row["version"]})).await;
    let spot = host.show_where(|sh| sh["bingoSpotlight"]["spotlightCell"] == 18).await;
    host.send(json!({"type": "show-bingo-action", "action": "stamp_all", "expectVersion": spot["version"]})).await;
    let all = host.show_where(|sh| hidden(sh) == 0).await;
    assert_eq!(all["bingoSpotlight"]["revealedLines"], 1, "{all}");
    tokio::time::sleep(Duration::from_millis(100)).await;
    let frames = host.drain();
    assert!(frames.iter().all(|f| f["type"] != "show-host-cues" && !has_key(f, "bingoDoneCells")), "the host phone never learns the done squares early");
}

// ---------------------------------------------------------------------------
// DER-180: room pause, the Act Jumper and the Auto-advance switch
// ---------------------------------------------------------------------------

/// The host phone pauses and resumes the whole room with the laptop's own
/// command, against the pause version it saw (`pauseVersion`): two taps made
/// against one pause state apply once.
#[tokio::test]
async fn the_host_phone_pauses_and_resumes_the_room_once_per_tap() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    let opening = host.recv_type("snapshot").await;
    let p = opening["room"]["pauseVersion"].as_u64().unwrap();
    let v = opening["room"]["roomVersion"].as_u64().unwrap();

    // A double tap: both Pause frames carry the same pause version.
    for _ in 0..2 {
        host.send(json!({"type": "set-paused", "paused": true, "expectVersion": p})).await;
    }
    assert_eq!(host.recv_type("error").await["code"], "stale_version");
    let room = rewind_rumble_server::lobby::snapshot(&s.state).await;
    assert!(room.paused);
    assert_eq!((room.pause_version, room.room_version), (p + 1, v), "one pause, and the room version stays put");

    // A Resume made against the pause state before the pause is stale too.
    host.send(json!({"type": "set-paused", "paused": false, "expectVersion": p})).await;
    assert_eq!(host.recv_type("error").await["code"], "stale_version");
    assert!(rewind_rumble_server::lobby::snapshot(&s.state).await.paused, "the stale resume changed nothing");

    host.send(json!({"type": "set-paused", "paused": false, "expectVersion": p + 1})).await;
    host.show_where(|_| true).await;
    let room = rewind_rumble_server::lobby::snapshot(&s.state).await;
    assert!(!room.paused);
    assert_eq!(room.pause_version, p + 2);

    // A pause without the version it was tapped against is not a command.
    host.send(json!({"type": "set-paused", "paused": true})).await;
    assert_eq!(host.recv_type("error").await["code"], "invalid_message");
    assert!(!rewind_rumble_server::lobby::snapshot(&s.state).await.paused);
}

/// DER-180 review: the phone's Pause has its own version, so it never makes
/// the laptop's pending Add Guest or New Join Code (tapped against the room
/// version before the pause) stale.
#[tokio::test]
async fn a_phone_pause_never_invalidates_a_pending_laptop_add_guest_or_new_join_code() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    let opening = host.recv_type("snapshot").await;
    let p = opening["room"]["pauseVersion"].as_u64().unwrap();
    let mut gm = Client::connect(s.gm, "/ws/gm", None).await;
    gm.recv_type("snapshot").await;
    // The laptop reads the room version, then the phone pauses the room.
    let v = room_version(&s.state).await;
    host.send(json!({"type": "set-paused", "paused": true, "expectVersion": p})).await;
    let paused = tokio::time::timeout(Duration::from_secs(5), async {
        while !rewind_rumble_server::lobby::snapshot(&s.state).await.paused {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    });
    paused.await.expect("the phone's pause lands");
    assert_eq!(room_version(&s.state).await, v, "a pause moved the room version");

    // The laptop's Add Guest, made against the room before the pause, lands.
    gm.send(json!({"type": "add-guest", "name": "Nana Jo", "expectVersion": v})).await;
    let added = tokio::time::timeout(Duration::from_secs(5), async {
        while !rewind_rumble_server::lobby::snapshot(&s.state).await.players.iter().any(|p| p.name == "Nana Jo") {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    });
    added.await.expect("the laptop's Add Guest lands after the phone's pause");

    // Its New Join Code, against the room after the guest (and a resume), rotates too.
    host.send(json!({"type": "set-paused", "paused": false, "expectVersion": p + 1})).await;
    host.show_where(|_| true).await;
    let old = s.state.join.code();
    let (st, body) = call(&s.state, request(Method::POST, "/api/gm/room-code/rotate", LAPTOP, &[], Some(json!({"expectVersion": v + 1})))).await;
    assert_eq!(st, StatusCode::OK, "{body}");
    assert_ne!(s.state.join.code(), old);
}

/// The Act Jumper reaches an act or the Finale only against the show version
/// the phone saw, and never the lobby: that reset stays on the laptop.
#[tokio::test]
async fn the_act_jumper_needs_the_live_version_and_never_resets_to_the_lobby() {
    let s = server().await;
    let cookie = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    host.recv_type("snapshot").await;
    let lobby = version(&s.state).await;
    host.send(json!({"type": "show-start", "expectVersion": lobby})).await;
    let started = host.show_where(|sh| sh["phase"] == "act1_receipts").await;
    let v = started["version"].as_u64().unwrap();

    // A jump tapped against an older show (the lobby) is refused unapplied.
    host.send(json!({"type": "show-jump-act", "phase": "act3_hot_seat", "expectVersion": lobby})).await;
    assert_eq!(host.recv_type("error").await["code"], "stale_version");
    assert_eq!(version(&s.state).await, v);

    // The lobby is never a jump target, whatever the version.
    host.send(json!({"type": "show-jump-act", "phase": "lobby", "expectVersion": v})).await;
    assert_eq!(host.recv_type("error").await["code"], "invalid_message");
    let show = serde_json::to_value(rewind_rumble_server::lobby::snapshot(&s.state).await.show_state).unwrap();
    assert_eq!((show["version"].as_u64(), show["phase"].as_str()), (Some(v), Some("act1_receipts")), "the running show survives");

    // Without a version it is not a command.
    host.send(json!({"type": "show-jump-act", "phase": "act3_hot_seat"})).await;
    assert_eq!(host.recv_type("error").await["code"], "invalid_message");

    host.send(json!({"type": "show-jump-act", "phase": "act3_hot_seat", "expectVersion": v})).await;
    let jumped = host.show_where(|sh| sh["phase"] == "act3_hot_seat").await;
    // The same tap again (a double tap) lands once.
    host.send(json!({"type": "show-jump-act", "phase": "act3_hot_seat", "expectVersion": v})).await;
    assert_eq!(host.recv_type("error").await["code"], "stale_version");
    host.send(json!({"type": "show-jump-act", "phase": "finale_awards", "expectVersion": jumped["version"]})).await;
    host.show_where(|sh| sh["phase"] == "finale_awards").await;
}

/// The host bar's Auto-advance switch: versioned like every show change.
#[tokio::test]
async fn the_host_phone_toggles_auto_advance_against_the_live_version() {
    let s = server_custom(|c| c.timers.auto_advance_ms = 600_000).await;
    let cookie = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    let opening = host.show_where(|_| true).await;
    assert_eq!(opening["autoAdvance"], true, "on by default");
    let v = opening["version"].as_u64().unwrap();

    host.send(json!({"type": "show-set-auto-advance", "enabled": false, "expectVersion": v + 1})).await;
    assert_eq!(host.recv_type("error").await["code"], "stale_version");
    assert!(rewind_rumble_server::lobby::snapshot(&s.state).await.show_state.auto_advance);
    host.send(json!({"type": "show-set-auto-advance", "enabled": false})).await;
    assert_eq!(host.recv_type("error").await["code"], "invalid_message");

    host.send(json!({"type": "show-set-auto-advance", "enabled": false, "expectVersion": v})).await;
    let off = host.show_where(|sh| sh["autoAdvance"] == false).await;
    host.send(json!({"type": "show-set-auto-advance", "enabled": true, "expectVersion": v})).await;
    assert_eq!(host.recv_type("error").await["code"], "stale_version", "a double tap toggles once");
    host.send(json!({"type": "show-set-auto-advance", "enabled": true, "expectVersion": off["version"]})).await;
    host.show_where(|sh| sh["autoAdvance"] == true).await;
}

/// An expired pairing's open sockets lose the new commands too; a revoked
/// phone's token opens nothing.
#[tokio::test]
async fn an_expired_or_revoked_pairing_cannot_pause_jump_or_toggle() {
    let s = server_custom(|c| {
        c.limits.host_session_ms = 800;
        c.timers.auto_advance_ms = 600_000;
    })
    .await;
    let cookie = paired(&s.state).await;
    let mut sockets = Vec::new();
    for _ in 0..3 {
        let mut c = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
        c.recv_type("snapshot").await;
        sockets.push(c);
    }
    let pause_v = rewind_rumble_server::lobby::snapshot(&s.state).await.pause_version;
    let v = version(&s.state).await;
    tokio::time::sleep(Duration::from_millis(1_000)).await;
    let frames = [
        json!({"type": "set-paused", "paused": true, "expectVersion": pause_v}),
        json!({"type": "show-jump-act", "phase": "act2_freeze_frame", "expectVersion": v}),
        json!({"type": "show-set-auto-advance", "enabled": false, "expectVersion": v}),
    ];
    for (socket, frame) in sockets.iter_mut().zip(frames) {
        socket.send(frame.clone()).await;
        let kicked = socket.recv_type("kicked").await;
        assert!(kicked["reason"].as_str().unwrap().contains("no longer the host"), "{frame} {kicked}");
    }
    let room = rewind_rumble_server::lobby::snapshot(&s.state).await;
    assert!(!room.paused, "the expired phone paused the room");
    assert_eq!(room.show_state.version, v, "the expired phone moved the show");
    assert!(room.show_state.auto_advance, "the expired phone switched auto-advance off");

    // A fresh pairing, revoked from the laptop: its socket closes and the token is dead.
    let cookie = paired(&s.state).await;
    let mut host = Client::connect(s.gm, "/ws/host", Some(&cookie)).await;
    host.recv_type("snapshot").await;
    let (st, _) = call(&s.state, laptop(Method::DELETE, "/api/gm/host-pair")).await;
    assert_eq!(st, StatusCode::OK);
    host.recv_type("kicked").await;
    assert_eq!(ws_status(s.gm, "/ws/host", &[("cookie", &cookie)]).await, 401);
    assert!(!rewind_rumble_server::lobby::snapshot(&s.state).await.paused);
}
