//! #112 Act 4 "Sync Squads" acceptance tests, over real WebSockets and the
//! lobby's manual clock (so every action's server timestamp is exact).
//!
//! The server owns the sync rule: a squad's task succeeds when every member
//! acts within the window (2.5 s Full, 3.5 s Cozy or any member in Simple
//! Mode), measured on the server's clock from the first member's action.

use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use rewind_rumble_server::lobby::{advance_clock, LobbyState};
use rewind_rumble_server::show::TimerConfig;
use rewind_rumble_server::{gm_app, AppState, Config};
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};
use tower::ServiceExt;

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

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

async fn gm_call(state: &AppState, method: Method, uri: &str, body: Option<Value>) {
    let req = Request::builder().method(method).uri(uri).header("content-type", "application/json");
    let res = gm_app(state.clone()).oneshot(req.body(body.map_or_else(Body::empty, |b| Body::from(b.to_string()))).unwrap()).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK, "{uri}");
}

/// The demo family on a manual clock; `spice` picks the tone (Cozy is the demo default).
async fn server(spice: &str) -> Server {
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::new(dir.path().join("local"));
    // The tank beat is long so a test reads the full tank before the vault opens.
    config.timers = TimerConfig { all_in_delay_ms: 600_000, auto_advance_ms: 0, coop_advance_ms: 60_000, ..TimerConfig::default() };
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    let state = AppState::new(config).unwrap();
    gm_call(&state, Method::POST, "/api/gm/seed-demo", None).await;
    gm_call(&state, Method::PUT, "/api/gm/spice", Some(json!({"spice": spice}))).await;
    *state.lobby.state.lock().await = LobbyState::with_show_seed(7).with_manual_clock(1_000_000);
    let gm = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let submit = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let gm_addr = gm.local_addr().unwrap();
    let task = tokio::spawn(rewind_rumble_server::run(state.clone(), gm, submit));
    Server { _dir: dir, state, gm: gm_addr, task }
}

struct Client {
    sink: SplitSink<Ws, Message>,
    rx: mpsc::UnboundedReceiver<Value>,
}

impl Client {
    async fn connect(addr: SocketAddr, path: &str) -> Self {
        let (ws, _) = connect_async(format!("ws://{addr}{path}")).await.expect("ws connect");
        let (sink, mut stream) = ws.split();
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Some(Ok(m)) = stream.next().await {
                if let Message::Text(t) = m {
                    let _ = tx.send(serde_json::from_str(t.as_str()).unwrap());
                }
            }
        });
        Client { sink, rx }
    }
    async fn send(&mut self, v: Value) {
        self.sink.send(Message::Text(v.to_string().into())).await.unwrap();
    }
    async fn recv_type(&mut self, ty: &str) -> Value {
        loop {
            let v = tokio::time::timeout(Duration::from_secs(5), self.rx.recv()).await.expect("timed out").expect("reader gone");
            if v["type"] == ty {
                return v;
            }
        }
    }
    /// Every `error` frame received so far.
    fn errors(&mut self) -> Vec<Value> {
        let mut out = vec![];
        while let Ok(v) = self.rx.try_recv() {
            if v["type"] == "error" {
                out.push(v);
            }
        }
        out
    }
}

async fn seated(addr: SocketAddr, member: &str) -> Client {
    let mut c = Client::connect(addr, "/ws/room").await;
    c.send(json!({"type": "join-seat", "memberId": member})).await;
    let v = c.recv_type("seat-assigned").await;
    assert_eq!(v["memberId"], member);
    c
}

/// The public show right now (what `/api/room/info` serves the TV).
async fn show(s: &Server) -> Value {
    // Let the server finish handling frames already sent.
    tokio::time::sleep(Duration::from_millis(60)).await;
    let res = gm_app(s.state.clone()).oneshot(Request::builder().uri("/api/room/info").body(Body::empty()).unwrap()).await.unwrap();
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice::<Value>(&bytes).unwrap()["showState"].clone()
}

async fn tick(s: &Server, ms: u64) {
    advance_clock(&s.state, ms).await;
}

/// Jumps to Act 4 and opens stage 1 (Sync Squads) with whoever is seated.
async fn open_squads(s: &Server, gm: &mut Client) -> Value {
    gm.send(json!({"type": "show-jump-act", "phase": "act4_save_2026"})).await;
    let intro = show(s).await;
    assert_eq!((intro["phase"].as_str(), intro["step"].as_str()), (Some("act4_save_2026"), Some("intro")), "{intro}");
    gm.send(json!({"type": "show-next", "expectVersion": intro["version"]})).await;
    let board = show(s).await;
    assert_eq!(board["step"], "stage1_switchboard", "{board}");
    board
}

fn coop(show: &Value) -> &Value {
    &show["coopState"]
}

fn squads(show: &Value) -> Vec<Value> {
    coop(show)["orders"].as_array().cloned().unwrap_or_default()
}

fn members(squad: &Value) -> Vec<String> {
    squad["members"].as_array().map(|m| m.iter().map(|x| x["seatId"].as_str().unwrap().to_owned()).collect()).unwrap_or_default()
}

fn n(v: &Value, key: &str) -> u64 {
    coop(v)[key].as_u64().unwrap_or_else(|| panic!("coopState.{key} missing: {}", coop(v)))
}

/// The open squad with `seat` in it.
fn squad_of(show: &Value, seat: &str) -> Option<Value> {
    squads(show).into_iter().find(|q| members(q).iter().any(|m| m == seat))
}

/// `seat`'s phone works its squad's control on the frame `show`.
async fn act(phone: &mut Client, show: &Value, seat: &str) {
    let q = squad_of(show, seat).unwrap_or_else(|| panic!("{seat} is in no squad: {}", coop(show)));
    phone
        .send(json!({
            "type": "show-coop-input",
            "stage": "switchboard",
            "controlId": q["id"],
            "value": true,
            "missionVisit": coop(show)["missionVisit"],
            "attempt": q["attempt"],
        }))
        .await;
    // The server stamps the action when it handles it: let it land before the clock moves.
    tokio::time::sleep(Duration::from_millis(60)).await;
}

struct Room {
    s: Server,
    gm: Client,
    phones: Vec<(String, Client)>,
}

impl Room {
    async fn new(spice: &str, ids: &[&str]) -> Room {
        let s = server(spice).await;
        let gm = Client::connect(s.gm, "/ws/gm").await;
        let mut phones = vec![];
        for id in ids {
            phones.push((id.to_string(), seated(s.gm, id).await));
        }
        Room { s, gm, phones }
    }
    fn phone(&mut self, seat: &str) -> &mut Client {
        &mut self.phones.iter_mut().find(|(id, _)| id == seat).unwrap().1
    }
    /// `seat` acts on the current frame.
    async fn act(&mut self, seat: &str) {
        let now = show(&self.s).await;
        let p = self.phone(seat);
        act(p, &now, seat).await;
    }
    /// Plays the squad holding `seat` to success: every member acts, `gap_ms` apart.
    async fn sync(&mut self, seat: &str, gap_ms: u64) -> Value {
        let now = show(&self.s).await;
        let q = squad_of(&now, seat).expect("a squad");
        assert_eq!(q["phase"], "open", "{q}");
        for (i, m) in members(&q).iter().enumerate() {
            if i > 0 {
                tick(&self.s, gap_ms).await;
            }
            let p = self.phone(m);
            act(p, &now, m).await;
        }
        show(&self.s).await
    }
    fn errors(&mut self) -> Vec<Value> {
        self.phones.iter_mut().flat_map(|(_, c)| c.errors()).collect()
    }
}

/// Acceptance 1a: actions spread over exactly the window succeed; a spread
/// one tick past it is a miss (sputter) that never fills the tank, and the
/// same squad then retries with a fresh attempt.
#[tokio::test]
async fn sync_window_accepts_a_spread_within_it_and_rejects_one_beyond() {
    let mut r = Room::new("unhinged", &["grandma-rose", "grandpa-hal"]).await;
    let board = open_squads(&r.s, &mut r.gm).await;
    let q = squads(&board);
    assert_eq!(q.len(), 1, "two phones make one squad of two: {}", coop(&board));
    assert_eq!(members(&q[0]).len(), 2);
    assert_eq!(q[0]["windowMs"], 2500, "Full (unhinged, no Simple phone) is 2.5 s: {}", q[0]);
    assert!(["lever", "button", "crank", "hold", "pump", "switches", "slider"].contains(&q[0]["control"].as_str().unwrap()), "{}", q[0]);
    assert_eq!((n(&board, "fuel"), n(&board, "tasksDone")), (0, 0));

    // Exactly 2.5 s apart: in sync.
    let after = r.sync("grandma-rose", 2500).await;
    assert_eq!(n(&after, "tasksDone"), 1, "{}", coop(&after));
    assert!(n(&after, "fuel") > 0, "a success adds fuel: {}", coop(&after));
    let mut r = Room::new("unhinged", &["grandma-rose", "grandpa-hal"]).await;
    open_squads(&r.s, &mut r.gm).await;

    // The cheer ends, the squad slot is dealt again.
    tick(&r.s, 2_000).await;
    let next = show(&r.s).await;
    let q = squad_of(&next, "grandma-rose").expect("re-dealt");
    assert_eq!(q["phase"], "open", "{q}");
    let id = q["id"].clone();

    // 2.501 s apart: the second action lands after the window closed.
    r.act("grandma-rose").await;
    tick(&r.s, 2_501).await;
    let miss = show(&r.s).await;
    let q = squad_of(&miss, "grandma-rose").expect("the same squad");
    assert_eq!((q["id"].clone(), q["phase"].as_str()), (id.clone(), Some("sputter")), "a late partner is a miss: {q}");
    assert_eq!(n(&miss, "tasksMissed"), 1);
    r.act("grandpa-hal").await; // too late: during the sputter it counts for nothing
    let still = show(&r.s).await;
    assert_eq!((n(&still, "tasksDone"), n(&still, "fuel")), (0, 0), "a miss never adds or drains fuel: {}", coop(&still));

    // After the sputter the SAME squad retries (attempt 2) and can still win.
    tick(&r.s, 2_000).await;
    let retry = show(&r.s).await;
    let q = squad_of(&retry, "grandma-rose").unwrap();
    assert_eq!((q["id"].clone(), q["phase"].as_str(), q["attempt"].as_u64()), (id, Some("open"), Some(2)), "{q}");
    let won = r.sync("grandma-rose", 100).await;
    assert_eq!(n(&won, "tasksDone"), 1, "{}", coop(&won));
    assert!(r.errors().is_empty());
}

/// Acceptance 1b: the Cozy window (3.5 s) differs from Full (2.5 s), and a
/// phone in Simple Mode gets the Cozy window even in an Unhinged show.
#[tokio::test]
async fn cozy_and_simple_windows_are_longer_than_full() {
    let mut cozy = Room::new("cozy", &["grandma-rose", "grandpa-hal"]).await;
    let board = open_squads(&cozy.s, &mut cozy.gm).await;
    assert_eq!(squads(&board)[0]["windowMs"], 3500, "{}", coop(&board));
    let won = cozy.sync("grandma-rose", 3_400).await;
    assert_eq!(n(&won, "tasksDone"), 1, "3.4 s is in sync in Cozy: {}", coop(&won));

    let mut full = Room::new("unhinged", &["grandma-rose", "grandpa-hal"]).await;
    let board = open_squads(&full.s, &mut full.gm).await;
    assert_eq!(squads(&board)[0]["windowMs"], 2500);
    let missed = full.sync("grandma-rose", 3_400).await;
    assert_eq!((n(&missed, "tasksDone"), n(&missed, "tasksMissed")), (0, 1), "3.4 s is out of sync in Full: {}", coop(&missed));

    // Grandma flips her phone to Simple: her squad gets 3.5 s.
    full.phone("grandma-rose").send(json!({"type": "show-play-mode", "simple": true})).await;
    tokio::time::sleep(Duration::from_millis(60)).await;
    tick(&full.s, 2_000).await;
    let now = show(&full.s).await;
    assert_eq!(squad_of(&now, "grandma-rose").unwrap()["windowMs"], 3500, "{}", coop(&now));
    let won = full.sync("grandma-rose", 3_400).await;
    assert_eq!(n(&won, "tasksDone"), 1, "{}", coop(&won));
}

/// Acceptance 1c: one phone tapping twice (or a duplicated frame) is one
/// member, never two: a squad of two never wins on one phone.
#[tokio::test]
async fn duplicate_taps_from_one_phone_never_count_as_two_members() {
    let mut r = Room::new("unhinged", &["grandma-rose", "grandpa-hal"]).await;
    open_squads(&r.s, &mut r.gm).await;
    for _ in 0..4 {
        r.act("grandma-rose").await;
        tick(&r.s, 200).await;
    }
    let now = show(&r.s).await;
    let q = squad_of(&now, "grandma-rose").unwrap();
    let acted: Vec<_> = q["members"].as_array().unwrap().iter().filter(|m| m["acted"] == true).collect();
    assert_eq!(acted.len(), 1, "one phone is one member: {q}");
    assert_eq!(n(&now, "tasksDone"), 0);
    tick(&r.s, 3_000).await;
    let later = show(&r.s).await;
    assert_eq!((n(&later, "tasksDone"), n(&later, "fuel")), (0, 0), "{}", coop(&later));
}

/// Acceptance 1d: a squad member who drops is swapped out at once (no miss,
/// no penalty), so the room never waits on an empty chair; the dropped phone
/// stops holding the tank after the grace and the rocket still launches.
#[tokio::test]
async fn a_member_who_disconnects_is_replaced_and_the_room_never_soft_locks() {
    let ids = ["grandma-rose", "grandpa-hal", "mom-claire", "dad-dave"];
    let mut r = Room::new("unhinged", &ids).await;
    let board = open_squads(&r.s, &mut r.gm).await;
    let first = &squads(&board)[0];
    let gone = members(first)[0].clone();
    // The leaver's partner already acted: the task must not strand them.
    let partner = members(first)[1].clone();
    r.act(&partner).await;
    let idx = r.phones.iter().position(|(id, _)| *id == gone).unwrap();
    let (_, mut leaver) = r.phones.remove(idx);
    leaver.sink.close().await.unwrap();
    tokio::time::sleep(Duration::from_millis(150)).await;
    let now = show(&r.s).await;
    assert!(squad_of(&now, &gone).is_none(), "{gone} left but is still in a squad: {}", coop(&now));
    assert_eq!(n(&now, "tasksMissed"), 0, "a reassignment is not a miss");
    assert!(!squads(&now).is_empty(), "the room keeps playing: {}", coop(&now));

    // The rest play on; once the grace passes the dropped seat stops blocking and the tank fills.
    let mut guard = 0;
    loop {
        let now = show(&r.s).await;
        if coop(&now)["tank"] == "full" {
            assert!(coop(&now)["advancing"].as_bool().unwrap_or(false), "{}", coop(&now));
            break;
        }
        guard += 1;
        assert!(guard < 60, "soft-locked: {}", coop(&now));
        if let Some(q) = squads(&now).into_iter().find(|q| q["phase"] == "open") {
            let lead = members(&q)[0].clone();
            r.sync(&lead, 100).await;
        }
        tick(&r.s, 2_000).await;
    }
    assert!(r.errors().is_empty());
}

/// Acceptance 1e + 1f: the fuel only ever grows, and only on a success; the
/// tank is HELD at 99% (no launch) until every seat has taken part in a
/// successful task, then goes full.
#[tokio::test]
async fn the_tank_holds_until_everyone_has_played_and_fuel_only_grows_on_success() {
    let ids = ["grandma-rose", "grandpa-hal", "mom-claire", "dad-dave", "aunt-maya"];
    let mut r = Room::new("unhinged", &ids).await;
    let board = open_squads(&r.s, &mut r.gm).await;
    assert_eq!(squads(&board).len(), 1, "five phones: one order: {}", coop(&board));
    let quiet = "aunt-maya";
    let mut fuel = 0;
    let mut held = false;
    for _ in 0..80 {
        let now = show(&r.s).await;
        let c = coop(&now);
        assert!(n(&now, "fuel") >= fuel, "fuel went down: {c}");
        fuel = n(&now, "fuel");
        if c["tank"] == "held" {
            assert_eq!(fuel, 99, "{c}");
            assert!(!c["advancing"].as_bool().unwrap_or(false), "held: no launch beat: {c}");
            let waiting: Vec<Value> = c["waitingOn"].as_array().map(|w| w.iter().map(|x| x["seatId"].clone()).collect()).unwrap_or_default();
            assert!(waiting.contains(&json!(quiet)), "{c}");
            // Maya's partners may still owe a success; the room plays on (held) until only Maya is left.
            if waiting == vec![json!(quiet)] {
                held = true;
                break;
            }
        }
        // Every squad without Maya succeeds; Maya's partner acts alone (a sputter, no fuel).
        for q in squads(&now).into_iter().filter(|q| q["phase"] == "open") {
            let ms = members(&q);
            if ms.iter().any(|m| m == quiet) {
                for partner in ms.iter().filter(|m| *m != quiet) { r.act(partner).await; }
            } else {
                r.sync(&ms[0], 50).await;
            }
        }
        tick(&r.s, 4_000).await;
    }
    assert!(held, "the tank never reached the hold");
    // Maya finally plays: the tank goes full and the launch beat starts.
    for _ in 0..20 {
        let now = show(&r.s).await;
        if coop(&now)["tank"] == "full" {
            assert!(coop(&now)["advancing"].as_bool().unwrap_or(false));
            assert_eq!(n(&now, "fuel"), 100);
            return;
        }
        if let Some(q) = squad_of(&now, quiet).filter(|q| q["phase"] == "open") {
            r.sync(&members(&q)[0], 50).await;
        }
        tick(&r.s, 4_000).await;
    }
    panic!("the tank never filled after Maya played");
}
