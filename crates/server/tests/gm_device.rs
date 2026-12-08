//! DER-86: with the GM listener on the Wi-Fi (`RR_GM_BIND=0.0.0.0`), other
//! devices need a laptop-started pairing before `/gm`, `/api/gm/*` or `/ws/gm`
//! answer them. The laptop (a loopback peer) needs nothing. The host-bar
//! cookie is not a GM credential, a tunnel is refused whatever cookie rides
//! it, and the open Wi-Fi routes (`/play`, `/tv`, `/ws/room`,
//! `/api/room/info`) stay open.
//!
//! WebSocket tests run over real TCP (always a loopback peer), so the test
//! server rewrites the recorded peer from an `x-test-peer` header the way a
//! phone on the Wi-Fi would arrive. That header is test plumbing only.

use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{ConnectInfo, Request as AxRequest};
use axum::http::{header, Method, Request, StatusCode};
use axum::middleware::Next;
use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use rewind_rumble_server::host::HostLimits;
use rewind_rumble_server::show::TimerConfig;
use rewind_rumble_server::{gm_app, AppState, Config};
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
const TABLET: &str = "192.168.1.51:50000";
const LAN_HOST: &str = "192.168.1.10:3001";
const LAN_ORIGIN: &str = "http://192.168.1.10:3001";
/// What the SPA shell carries (the GM app, the TV, the phone controller).
const SHELL: &str = "<!-- rr-spa-shell -->";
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
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Test plumbing: a request's `x-test-peer` becomes its recorded TCP peer.
async fn fake_peer(mut req: AxRequest, next: Next) -> axum::response::Response {
    if let Some(p) = req.headers_mut().remove("x-test-peer") {
        let addr: SocketAddr = p.to_str().unwrap().parse().unwrap();
        req.extensions_mut().insert(ConnectInfo(addr));
    }
    next.run(req).await
}

async fn server_with(limits: HostLimits) -> Server {
    let dir = tempfile::tempdir().unwrap();
    let dist = dir.path().join("dist");
    std::fs::create_dir_all(dist.join("assets")).unwrap();
    std::fs::write(dist.join("index.html"), format!("<!doctype html><html><body>{SHELL}<div id=root></div></body></html>")).unwrap();
    std::fs::write(dist.join("assets/app.js"), "console.log('app')").unwrap();
    let mut config = Config::new(dir.path().join("local"));
    config.timers = TimerConfig { all_in_delay_ms: 600_000, auto_advance_ms: 0, ..TimerConfig::default() };
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    config.web_dist = Some(dist);
    config.limits.gm_device = limits;
    let state = AppState::new(config).unwrap();
    let (s, _) = call(&state, laptop(Method::POST, "/api/gm/seed-demo")).await;
    assert_eq!(s, StatusCode::OK);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let gm = listener.local_addr().unwrap();
    let app = gm_app(state.clone()).layer(axum::middleware::from_fn(fake_peer));
    let task = tokio::spawn(async move {
        axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await.unwrap();
    });
    Server { _dir: dir, state, gm, task }
}

async fn server() -> Server {
    server_with(HostLimits::default()).await
}

fn request(method: Method, uri: &str, peer: &str, headers: &[(&str, &str)], body: Option<Value>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri);
    if !headers.iter().any(|(k, _)| *k == "host") {
        b = b.header("host", if peer == LAPTOP { "localhost:3001" } else { LAN_HOST });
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

struct Answer {
    status: StatusCode,
    headers: axum::http::HeaderMap,
    text: String,
    json: Value,
}

async fn send(state: &AppState, req: Request<Body>) -> Answer {
    let res = gm_app(state.clone()).oneshot(req).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let text = String::from_utf8_lossy(&bytes).into_owned();
    Answer { status, headers, json: serde_json::from_slice(&bytes).unwrap_or(Value::Null), text }
}

async fn call(state: &AppState, req: Request<Body>) -> (StatusCode, Value) {
    let a = send(state, req).await;
    (a.status, a.json)
}

/// A GET from `peer` carrying `cookie` (if any) plus `extra` headers.
async fn get_as(state: &AppState, path: &str, peer: &str, cookie: Option<&str>, extra: &[(&str, &str)]) -> Answer {
    let mut h: Vec<(&str, &str)> = cookie.map(|c| vec![("cookie", c)]).unwrap_or_default();
    h.extend_from_slice(extra);
    send(state, request(Method::GET, path, peer, &h, None)).await
}

/// The laptop shows a fresh GM device code.
async fn start_code(state: &AppState) -> String {
    let (s, v) = call(state, laptop(Method::POST, "/api/gm/gm-devices")).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let code = v["code"].as_str().unwrap().to_string();
    assert!(v["pairUrl"].as_str().unwrap().ends_with(&format!("/gm#pair={code}")), "{v}");
    code
}

/// `peer` redeems `code` from a page this server served.
async fn redeem(state: &AppState, peer: &str, code: &str) -> Answer {
    send(state, request(Method::POST, "/api/gm-device/pair", peer, &[("origin", LAN_ORIGIN)], Some(json!({"code": code, "label": "Aunt's tablet"})))).await
}

/// A device on the Wi-Fi pairs; returns its `rr_gm` cookie pair.
async fn pair_device(state: &AppState, peer: &str) -> String {
    let code = start_code(state).await;
    let a = redeem(state, peer, &code).await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.text);
    let cookie = a.headers.get(header::SET_COOKIE).unwrap().to_str().unwrap().to_string();
    assert!(cookie.starts_with("rr_gm=") && cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"), "{cookie}");
    assert_eq!(a.headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
    cookie.split(';').next().unwrap().to_string()
}

/// A host-bar pairing (DER-84) for `PHONE`; returns its `rr_host` cookie pair.
async fn pair_host(state: &AppState) -> String {
    let (s, v) = call(state, laptop(Method::POST, "/api/gm/host-pair")).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let a = send(state, request(Method::POST, "/api/host/pair", PHONE, &[], Some(json!({"code": v["code"], "label": "Host"})))).await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.text);
    a.headers.get(header::SET_COOKIE).unwrap().to_str().unwrap().split(';').next().unwrap().to_string()
}

/// A WebSocket handshake's status over real TCP (101 = admitted).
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
}

impl Client {
    async fn connect(addr: SocketAddr, path: &str, headers: &[(&str, &str)]) -> Self {
        let mut req = format!("ws://{addr}{path}").into_client_request().unwrap();
        for (k, v) in headers {
            req.headers_mut().insert(axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(), v.parse().unwrap());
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
        Client { sink, rx }
    }

    async fn send(&mut self, v: Value) {
        let _ = self.sink.send(Message::Text(v.to_string().into())).await;
    }

    async fn recv(&mut self) -> Value {
        tokio::time::timeout(Duration::from_secs(5), self.rx.recv()).await.expect("timed out").expect("reader gone")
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
}

fn lan_ws<'a>(peer: &'a str, cookie: Option<&'a str>) -> Vec<(&'a str, &'a str)> {
    let mut h = vec![("x-test-peer", peer), ("host", LAN_HOST), ("origin", LAN_ORIGIN)];
    if let Some(c) = cookie {
        h.push(("cookie", c));
    }
    h
}

async fn paused(state: &AppState) -> bool {
    rewind_rumble_server::lobby::snapshot(state).await.paused
}

/// What an unpaired Wi-Fi device must see at a GM page: the pairing page,
/// never the app shell or any secret.
fn assert_pair_page(a: &Answer, state_secrets: &[String], what: &str) {
    assert_eq!(a.status, StatusCode::FORBIDDEN, "{what}");
    assert!(a.headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap().starts_with("text/html"), "{what}");
    assert!(a.text.contains("Pair this device") && a.text.contains("data-testid=\"gm-device-code\""), "{what}: {}", a.text);
    assert!(!a.text.contains(SHELL), "{what}: the SPA shell leaked");
    for s in state_secrets {
        assert!(!a.text.contains(s.as_str()), "{what}: leaked {s}");
    }
}

async fn secrets(state: &AppState) -> Vec<String> {
    let mut v = vec![state.join.code()];
    let store = state.store.lock().await;
    v.extend(store.invites.iter().map(|i| i.token.clone()));
    v
}

// ---------------------------------------------------------------------------
// Who gets in
// ---------------------------------------------------------------------------

#[tokio::test]
async fn an_unpaired_wifi_device_gets_no_gm_surface() {
    let s = server().await;
    let secrets = secrets(&s.state).await;
    for path in ["/api/gm/overview", "/api/gm/room-code", "/api/gm/bingo", "/api/gm/settings"] {
        let a = get_as(&s.state, path, PHONE, None, &[]).await;
        assert_eq!(a.status, StatusCode::FORBIDDEN, "{path}: {}", a.text);
        assert_eq!(a.json["code"], "gm_device_unpaired", "{path}");
        for x in &secrets {
            assert!(!a.text.contains(x.as_str()), "{path} leaked {x}");
        }
    }
    let (st, _) = call(&s.state, request(Method::POST, "/api/gm/room-code/rotate", PHONE, &[], None)).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    for page in ["/gm", "/gm/", "/gm/studio", "/GM/studio", "/%67m", "/x/../gm"] {
        assert_pair_page(&get_as(&s.state, page, PHONE, None, &[]).await, &secrets, page);
    }
    assert_eq!(ws_status(s.gm, "/ws/gm", &lan_ws(PHONE, None)).await, 403);
    assert!(!paused(&s.state).await);
}

#[tokio::test]
async fn the_laptop_needs_no_pairing() {
    let s = server().await;
    for path in ["/api/gm/overview", "/api/gm/room-code"] {
        assert_eq!(get_as(&s.state, path, LAPTOP, None, &[]).await.status, StatusCode::OK, "{path}");
    }
    for page in ["/gm", "/gm/studio"] {
        let a = get_as(&s.state, page, LAPTOP, None, &[]).await;
        assert_eq!(a.status, StatusCode::OK, "{page}");
        assert!(a.text.contains(SHELL), "{page}");
    }
    let mut gm = Client::connect(s.gm, "/ws/gm", &[]).await;
    gm.recv_type("show-host-cues").await;
    gm.send(json!({"type": "set-paused", "paused": true})).await;
    gm.recv_type("snapshot").await;
    assert!(paused(&s.state).await);
}

#[tokio::test]
async fn a_paired_device_runs_the_gm() {
    let s = server().await;
    let cookie = pair_device(&s.state, TABLET).await;
    for path in ["/api/gm/overview", "/api/gm/room-code"] {
        let a = get_as(&s.state, path, TABLET, Some(&cookie), &[]).await;
        assert_eq!(a.status, StatusCode::OK, "{path}: {}", a.text);
    }
    assert_eq!(get_as(&s.state, "/api/gm/room-code", TABLET, Some(&cookie), &[]).await.json["code"], s.state.join.code());
    let a = get_as(&s.state, "/gm", TABLET, Some(&cookie), &[]).await;
    assert!(a.status == StatusCode::OK && a.text.contains(SHELL));
    // The cookie is a bearer credential: another Wi-Fi address with it works too.
    assert_eq!(get_as(&s.state, "/api/gm/overview", PHONE, Some(&cookie), &[]).await.status, StatusCode::OK);
    let mut gm = Client::connect(s.gm, "/ws/gm", &lan_ws(TABLET, Some(&cookie))).await;
    gm.recv_type("show-host-cues").await;
    gm.send(json!({"type": "set-paused", "paused": true})).await;
    gm.recv_type("snapshot").await;
    assert!(paused(&s.state).await);
    let (_, v) = call(&s.state, laptop(Method::GET, "/api/gm/gm-devices")).await;
    assert_eq!(v["devices"][0]["label"], "Aunt's tablet");
    assert_eq!(v["devices"][0]["address"], "192.168.1.51");
    assert_eq!(v["devices"][0]["online"], 1);
    assert!(!v.to_string().contains(cookie.trim_start_matches("rr_gm=")), "the token is never listed");
}

#[tokio::test]
async fn the_host_bar_cookie_is_not_a_gm_credential_and_vice_versa() {
    let s = server().await;
    let host = pair_host(&s.state).await;
    let secrets = secrets(&s.state).await;
    for path in ["/api/gm/overview", "/api/gm/room-code"] {
        assert_eq!(get_as(&s.state, path, PHONE, Some(&host), &[]).await.status, StatusCode::FORBIDDEN, "{path}");
    }
    assert_pair_page(&get_as(&s.state, "/gm", PHONE, Some(&host), &[]).await, &secrets, "/gm with rr_host");
    assert_eq!(ws_status(s.gm, "/ws/gm", &lan_ws(PHONE, Some(&host))).await, 403);
    // And a GM device cookie does not make a phone the host.
    let gm = pair_device(&s.state, TABLET).await;
    let a = get_as(&s.state, "/api/host/me", TABLET, Some(&gm), &[]).await;
    assert_eq!(a.json, json!({"host": false}));
    assert_eq!(ws_status(s.gm, "/ws/host", &lan_ws(TABLET, Some(&gm))).await, 401);
    // One phone may hold both (the owner's choice): each opens its own surface.
    let both = format!("{host}; {gm}");
    assert_eq!(get_as(&s.state, "/api/host/me", PHONE, Some(&both), &[]).await.json, json!({"host": true}));
    assert_eq!(get_as(&s.state, "/api/gm/overview", PHONE, Some(&both), &[]).await.status, StatusCode::OK);
}

#[tokio::test]
async fn revoking_a_device_closes_its_gm_socket_and_refuses_its_cookie() {
    let s = server().await;
    let cookie = pair_device(&s.state, TABLET).await;
    let other = pair_device(&s.state, PHONE).await;
    let mut gm = Client::connect(s.gm, "/ws/gm", &lan_ws(TABLET, Some(&cookie))).await;
    gm.recv_type("show-host-cues").await;
    let mut other_gm = Client::connect(s.gm, "/ws/gm", &lan_ws(PHONE, Some(&other))).await;
    other_gm.recv_type("show-host-cues").await;
    let mut laptop_gm = Client::connect(s.gm, "/ws/gm", &[]).await;
    laptop_gm.recv_type("show-host-cues").await;
    let (_, v) = call(&s.state, laptop(Method::GET, "/api/gm/gm-devices")).await;
    let id = v["devices"].as_array().unwrap().iter().find(|d| d["address"] == "192.168.1.51").unwrap()["id"].as_u64().unwrap();

    let (st, v) = call(&s.state, laptop(Method::DELETE, &format!("/api/gm/gm-devices/{id}"))).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["devices"].as_array().unwrap().len(), 1, "{v}");
    let kicked = gm.recv_type("kicked").await;
    assert!(kicked["reason"].as_str().unwrap().contains("no longer paired for the Game Master"), "{kicked}");
    assert_eq!(gm.recv().await["type"], "__closed");
    // Too late: a command from the revoked device changes nothing.
    gm.send(json!({"type": "set-paused", "paused": true})).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!paused(&s.state).await);

    assert_eq!(get_as(&s.state, "/api/gm/overview", TABLET, Some(&cookie), &[]).await.status, StatusCode::FORBIDDEN);
    assert_pair_page(&get_as(&s.state, "/gm", TABLET, Some(&cookie), &[]).await, &[], "/gm after revoke");
    assert_eq!(ws_status(s.gm, "/ws/gm", &lan_ws(TABLET, Some(&cookie))).await, 403);
    // The other paired device and the laptop keep going.
    other_gm.send(json!({"type": "set-paused", "paused": true})).await;
    other_gm.recv_type("snapshot").await;
    assert!(paused(&s.state).await);
    laptop_gm.recv_type("snapshot").await;
}

#[tokio::test]
async fn a_restart_ends_every_pairing() {
    let s = server().await;
    let cookie = pair_device(&s.state, TABLET).await;
    let mut config = Config::new(s._dir.path().join("local"));
    config.web_dist = s.state.config.web_dist.clone();
    let restarted = AppState::new(config).unwrap();
    assert_eq!(get_as(&restarted, "/api/gm/overview", TABLET, Some(&cookie), &[]).await.status, StatusCode::FORBIDDEN);
}

// ---------------------------------------------------------------------------
// The pairing code
// ---------------------------------------------------------------------------

#[tokio::test]
async fn only_the_laptop_starts_lists_or_revokes_gm_pairing() {
    let s = server().await;
    let cookie = pair_device(&s.state, TABLET).await;
    for (m, path) in [(Method::GET, "/api/gm/gm-devices"), (Method::POST, "/api/gm/gm-devices"), (Method::DELETE, "/api/gm/gm-devices"), (Method::DELETE, "/api/gm/gm-devices/1")] {
        // Even the paired device cannot pair more devices or revoke any.
        let a = send(&s.state, request(m.clone(), path, TABLET, &[("cookie", &cookie), ("origin", LAN_ORIGIN)], None)).await;
        assert_eq!(a.status, StatusCode::FORBIDDEN, "{m} {path}");
        assert!(!a.text.contains("\"code\":\"") || a.json["code"] == "forbidden", "{}", a.text);
    }
    assert!(s.state.gm_devices.is_paired(1));
    assert_eq!(call(&s.state, laptop(Method::GET, "/api/gm/gm-devices")).await.0, StatusCode::OK);
}

#[tokio::test]
async fn expired_and_reused_codes_are_refused() {
    let s = server_with(HostLimits { code_ttl_ms: 50, ..HostLimits::default() }).await;
    let code = start_code(&s.state).await;
    tokio::time::sleep(Duration::from_millis(80)).await;
    let a = redeem(&s.state, TABLET, &code).await;
    assert_eq!((a.status, a.json["code"].clone()), (StatusCode::FORBIDDEN, json!("bad_pair_code")));
    assert!(a.headers.get(header::SET_COOKIE).is_none());

    let s = server().await;
    let code = start_code(&s.state).await;
    assert_eq!(redeem(&s.state, TABLET, &code).await.status, StatusCode::OK);
    let a = redeem(&s.state, PHONE, &code).await;
    assert_eq!(a.status, StatusCode::FORBIDDEN, "single use");
    assert!(a.headers.get(header::SET_COOKIE).is_none());
    // A cancelled code is dead too.
    let code = start_code(&s.state).await;
    assert_eq!(call(&s.state, laptop(Method::DELETE, "/api/gm/gm-devices")).await.0, StatusCode::OK);
    assert_eq!(redeem(&s.state, PHONE, &code).await.status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn pairing_attempts_are_limited() {
    // Per client: out of attempts means 429 even for the right code.
    let s = server_with(HostLimits { per_client_attempts: 2.0, per_client_refill_per_sec: 0.0, max_wrong_per_code: 100, ..HostLimits::default() }).await;
    let code = start_code(&s.state).await;
    assert_eq!(redeem(&s.state, PHONE, "ZZZZZZZZ").await.status, StatusCode::FORBIDDEN);
    assert_eq!(redeem(&s.state, PHONE, "ZZZZZZZY").await.status, StatusCode::FORBIDDEN);
    let a = redeem(&s.state, PHONE, &code).await;
    assert_eq!(a.status, StatusCode::TOO_MANY_REQUESTS);
    assert!(a.headers.get(header::RETRY_AFTER).is_some());
    assert_eq!(redeem(&s.state, TABLET, &code).await.status, StatusCode::OK, "another client still pairs");

    // Per code: too many wrong tries from anyone kill it.
    let s = server_with(HostLimits { max_wrong_per_code: 3, ..HostLimits::default() }).await;
    let code = start_code(&s.state).await;
    for (i, peer) in ["192.168.1.60:1", "192.168.1.61:1", "192.168.1.62:1"].into_iter().enumerate() {
        assert_eq!(redeem(&s.state, peer, &format!("ZZZZZZZ{i}")).await.status, StatusCode::FORBIDDEN);
    }
    assert_eq!(redeem(&s.state, TABLET, &code).await.status, StatusCode::FORBIDDEN, "the right code after the cap is dead");
}

#[tokio::test]
async fn the_device_list_is_capped() {
    let s = server().await;
    for i in 0..rewind_rumble_server::gm_device::MAX_GM_DEVICES {
        pair_device(&s.state, &format!("192.168.1.{}:1", 70 + i)).await;
    }
    let (st, v) = call(&s.state, laptop(Method::POST, "/api/gm/gm-devices")).await;
    assert_eq!((st, v["code"].clone()), (StatusCode::CONFLICT, json!("gm_devices_full")));
}

// ---------------------------------------------------------------------------
// Tunnels and foreign pages
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_tunnel_marked_request_is_refused_even_with_a_valid_gm_cookie() {
    let s = server().await;
    let cookie = pair_device(&s.state, TABLET).await;
    for marks in TUNNEL_MARKS {
        for path in ["/api/gm/overview", "/api/gm/room-code", "/gm", "/gm/studio"] {
            for peer in [LAPTOP, TABLET] {
                let a = get_as(&s.state, path, peer, Some(&cookie), marks).await;
                assert_eq!(a.status, StatusCode::FORBIDDEN, "{path} from {peer} {marks:?}");
                assert!(!a.text.contains(SHELL));
            }
        }
        let mut h = vec![("cookie", cookie.as_str()), ("origin", LAN_ORIGIN), ("x-test-peer", TABLET)];
        h.extend_from_slice(marks);
        assert_eq!(ws_status(s.gm, "/ws/gm", &h).await, 403, "{marks:?}");
        // Pairing itself is refused through a tunnel too, with a live code.
        let code = start_code(&s.state).await;
        let mut h = vec![("origin", LAN_ORIGIN)];
        h.extend_from_slice(marks);
        let a = send(&s.state, request(Method::POST, "/api/gm-device/pair", TABLET, &h, Some(json!({"code": code})))).await;
        assert_eq!(a.status, StatusCode::FORBIDDEN, "{marks:?}");
        assert!(a.headers.get(header::SET_COOKIE).is_none());
    }
    // A public peer address, no headers at all.
    assert_eq!(get_as(&s.state, "/api/gm/overview", "203.0.113.9:4000", Some(&cookie), &[]).await.status, StatusCode::FORBIDDEN);
    // The guest listener has no GM device routes at all.
    let guest = rewind_rumble_server::submit_app(s.state.clone());
    for path in ["/api/gm-device/pair", "/api/gm/gm-devices", "/ws/gm"] {
        let res = guest.clone().oneshot(request(Method::GET, path, "127.0.0.1:41000", &[("cookie", &cookie), ("host", "family.trycloudflare.com")], None)).await.unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND, "{path}");
    }
}

#[tokio::test]
async fn a_foreign_origin_is_refused() {
    let s = server().await;
    let code = start_code(&s.state).await;
    for origin in [Some("http://evil.example"), Some("null"), Some("http://192.168.1.10:3002"), None] {
        let h: Vec<(&str, &str)> = origin.map(|o| vec![("origin", o)]).unwrap_or_default();
        let a = send(&s.state, request(Method::POST, "/api/gm-device/pair", TABLET, &h, Some(json!({"code": code})))).await;
        assert_eq!(a.status, StatusCode::FORBIDDEN, "redeem with origin {origin:?}");
        assert!(a.headers.get(header::SET_COOKIE).is_none());
    }
    // The code survived those (refused before it was compared).
    let cookie = pair_device_with(&s.state, TABLET, &code).await;
    for origin in [Some("http://evil.example"), None] {
        let mut h = vec![("x-test-peer", TABLET), ("host", LAN_HOST), ("cookie", cookie.as_str())];
        if let Some(o) = origin {
            h.push(("origin", o));
        }
        assert_eq!(ws_status(s.gm, "/ws/gm", &h).await, 403, "/ws/gm with origin {origin:?}");
    }
    let a = send(&s.state, request(Method::POST, "/api/gm/room-code/rotate", TABLET, &[("cookie", &cookie), ("origin", "http://evil.example")], None)).await;
    assert_eq!(a.status, StatusCode::FORBIDDEN);
    // The laptop is unchanged: no Origin rule beyond the existing LAN check.
    assert_eq!(ws_status(s.gm, "/ws/gm", &[]).await, 101);
}

async fn pair_device_with(state: &AppState, peer: &str, code: &str) -> String {
    let a = redeem(state, peer, code).await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.text);
    a.headers.get(header::SET_COOKIE).unwrap().to_str().unwrap().split(';').next().unwrap().to_string()
}

#[tokio::test]
async fn the_open_wifi_routes_need_no_cookie() {
    let s = server().await;
    for page in ["/play", "/tv", "/"] {
        let a = get_as(&s.state, page, PHONE, None, &[]).await;
        assert!(a.status == StatusCode::OK && a.text.contains(SHELL), "{page}: {}", a.status);
    }
    assert_eq!(get_as(&s.state, "/assets/app.js", PHONE, None, &[]).await.status, StatusCode::OK);
    let info = get_as(&s.state, "/api/room/info", PHONE, None, &[]).await;
    assert_eq!(info.status, StatusCode::OK);
    assert!(info.json["players"].is_array());
    assert_eq!(get_as(&s.state, "/api/host/me", PHONE, None, &[]).await.json, json!({"host": false}));
    let mut room = Client::connect(s.gm, "/ws/room", &lan_ws(PHONE, None)).await;
    room.recv_type("snapshot").await;
}
