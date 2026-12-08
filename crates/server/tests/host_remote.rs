//! DER-84: the host + player remote on one phone. Pairing starts on the
//! laptop, the paired phone works on the home Wi-Fi only, its token reaches
//! the host bar's live-show commands and nothing else, and it never receives
//! an answer key (the fairness rule: secrets stay on the laptop's `/gm`).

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
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::new(dir.path().join("local"));
    config.timers = TimerConfig { all_in_delay_ms: 600_000, auto_advance_ms: 0, ..TimerConfig::default() };
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    config.limits.host = host;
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
        json!({"type": "show-set-auto-advance", "enabled": false}),
        json!({"type": "kick-player", "memberId": "grandma-rose"}),
        json!({"type": "set-paused", "paused": true}),
        json!({"type": "add-guest", "name": "Mallory"}),
        json!({"type": "join-seat", "memberId": "grandma-rose"}),
        json!({"type": "show-submit-answer", "roundId": "x", "choiceId": "y"}),
    ] {
        host.send(bad.clone()).await;
        let err = host.recv_type("error").await;
        assert_eq!(err["code"], "invalid_message", "{bad}");
    }
    assert_eq!(version(&s.state).await, before);
    let snap = rewind_rumble_server::lobby::snapshot(&s.state).await;
    assert!(!snap.paused);
    assert!(snap.players.iter().all(|p| !p.is_guest));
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
// Fairness: the host phone never receives an answer key
// ---------------------------------------------------------------------------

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
    // ... and the host phone's two sockets never saw one.
    let mut frames = host.drain();
    frames.extend(phone.drain());
    assert!(frames.len() > 10);
    for f in &frames {
        assert_ne!(f["type"], "show-host-cues", "{f}");
        for k in ["feudBoard", "jeopardyBoard", "sentenceBoard", "liveAnswers", "correctChoiceId", "correctChoiceIds", "surveyTally", "subjectSeatId", "subjectName"] {
            assert!(!has_key(f, k), "the host phone received `{k}`: {f}");
        }
    }
    let gm_frames = gm.drain();
    assert!(gm_frames.iter().any(|f| has_key(f, "jeopardyBoard")), "control: the laptop does get the key");
}
