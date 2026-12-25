//! Phase 3/4 live show over real TCP listeners (OS-assigned ports) and real
//! WebSocket clients: a TV and two phones on `/ws/room`, the GM on `/ws/gm`.
//!
//! Every message a room socket receives is checked for spoilers (no answer
//! key before a reveal step, never a `show-host-cues` frame).

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use rewind_rumble_server::lobby::{advance_clock, ownership, LobbyState};
use rewind_rumble_server::show::{Outcome, TimerConfig};
use rewind_rumble_server::{gm_app, AppState, Config};
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};
use tower::ServiceExt;

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Server {
    _dir: Option<TempDir>,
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

/// Real listeners with the fictional demo family seeded. The D-24 all-in
/// beat is parked far away and the D-29 reveal auto-advance is off, so these
/// host-paced tests reveal and advance only by hand (never racing a slow CI).
async fn server() -> Server {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_path_buf();
    let s = boot(&path, TimerConfig { all_in_delay_ms: 600_000, auto_advance_ms: 0, ..TimerConfig::default() }, true, Some(dir)).await;
    // Keep exercising the host-paced ballot with an explicit GM starter.
    s.state.store.lock().await.sentence_starters.starters.push(rewind_rumble_server::sentence_starters::SentenceStarter {
        id: "test-starter".into(), text: "The dog ran off with ____".into(),
        source: rewind_rumble_server::sentence_starters::StarterSource::Gm,
        approved: true, spice: None, author_member_id: None, updated_at: None,
    });
    // DER-78: Act 5's rounds are Goal Count Guesses, one per Goal Bingo card.
    write_bingo(&s);
    s
}

/// A timer-focused server: DER-79's host-paced Finish the Sentence rounds and
/// the GM-run Family Feud boards are switched off, so every Act 3 round
/// before Personal Jeopardy is a timed poll.
async fn server_with(timers: TimerConfig) -> Server {
    use rewind_rumble_server::feud_boards::{builtin_boards, FeudBoard, FeudBoardBook};
    use rewind_rumble_server::sentence_starters::{builtin_starters, SentenceStarter, SentenceStarterBook};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_path_buf();
    let s = boot(&path, timers, true, Some(dir)).await;
    let off = SentenceStarterBook {
        starters: vec![],
        builtin_overrides: builtin_starters().into_iter().map(|b| SentenceStarter { approved: false, ..b }).collect(),
        ..Default::default()
    };
    s.state.store.lock().await.replace_sentence_starters(off).unwrap();
    let boards_off = FeudBoardBook { boards: vec![], builtin_overrides: builtin_boards().into_iter().map(|b| FeudBoard { approved: false, ..b }).collect(), ..Default::default() };
    s.state.store.lock().await.replace_feud_boards(boards_off).unwrap();
    write_bingo(&s);
    s
}

/// A server on the data dir under `root` (seeding the demo family when
/// `seed`); booting it again on the same `root` is a server restart.
async fn boot(root: &Path, timers: TimerConfig, seed: bool, dir: Option<TempDir>) -> Server {
    let mut config = Config::new(root.join("local"));
    config.timers = timers;
    config.demo_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/demo/family.json");
    let state = AppState::new(config).unwrap();
    if seed {
        let res = gm_app(state.clone())
            .oneshot(Request::builder().method(Method::POST).uri("/api/gm/seed-demo").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }
    let gm = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let submit = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (gm_addr, submit_addr) = (gm.local_addr().unwrap(), submit.local_addr().unwrap());
    let task = tokio::spawn(rewind_rumble_server::run(state.clone(), gm, submit));
    Server { _dir: dir, state, gm: gm_addr, submit: submit_addr, task }
}

/// Grandpa Hal confesses a quote through his own invite link, so Act 1 gets a
/// round with a single right answer.
async fn add_prompt(s: &Server, member: &str) {
    let token = s.state.store.lock().await.invites.iter().find(|i| i.member_id == member).unwrap().token.clone();
    let body = json!({"category": "quote", "promptText": "Famous last words?", "answerText": "I can totally fix the wifi"});
    let res = gm_app(s.state.clone())
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/submit/{token}/prompts"))
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(res.status().is_success(), "{}", res.status());
}

/// `bingo.json` exactly as GM Studio's bingo editor (PR #15) persists it: a
/// map of member id -> card, 25 cells each, `freeSpace` only when set, plus
/// the proof-photo `media` map. Rose crushed 0, 6, 18 and 24; 12 is FREE.
fn write_bingo(s: &Server) {
    let cell = |owner: &str, i: usize| {
        let mut c = json!({"text": format!("{owner} goal #{i}"), "completed": owner == "rose" && i.is_multiple_of(6) && i != 12});
        if i == 12 {
            c = json!({"text": "FREE", "completed": false, "freeSpace": true});
        }
        if owner == "rose" && i == 6 {
            c["progressNote"] = json!("did it twice");
            c["revisedFrom"] = json!("Run a 10k");
            c["mediaId"] = json!("4f1c2e1a-proof");
            c["highlight"] = json!(true);
        }
        c
    };
    let card = |id: &str, owner: &str, title: &str| {
        json!({"memberId": id, "title": title, "cells": (0..25).map(|i| cell(owner, i)).collect::<Vec<_>>(), "updatedAt": "2026-12-01T18:00:00Z"})
    };
    let bingo = json!({
        "cards": {
            "grandma-rose": card("grandma-rose", "rose", "Rose's 2026 Bingo"),
            "grandpa-hal": card("grandpa-hal", "hal", "Hal's 2026 Bingo"),
        },
        "media": {
            "4f1c2e1a-proof": {"id": "4f1c2e1a-proof", "memberId": "grandma-rose", "fileName": "4f1c2e1a.jpg", "mimeType": "image/jpeg", "sizeBytes": 1234, "exifStripped": true, "createdAt": "2026-12-01T18:00:00Z"}
        }
    });
    std::fs::write(s.state.config.data_dir.join("bingo.json"), bingo.to_string()).unwrap();
}

async fn raw(addr: SocketAddr, path: &str) -> (u16, String) {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let req = format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
    s.write_all(req.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).await.unwrap();
    let text = String::from_utf8_lossy(&buf).to_string();
    (text.split_whitespace().nth(1).unwrap().parse().unwrap(), text)
}

async fn room_info(addr: SocketAddr) -> Value {
    let (code, text) = raw(addr, "/api/room/info").await;
    assert_eq!(code, 200, "{text}");
    serde_json::from_str(text.split_once("\r\n\r\n").unwrap().1).unwrap()
}

fn has_key(v: &Value, key: &str) -> bool {
    match v {
        Value::Object(m) => m.contains_key(key) || m.values().any(|x| has_key(x, key)),
        Value::Array(a) => a.iter().any(|x| has_key(x, key)),
        _ => false,
    }
}

const ANSWER_KEYS: [&str; 7] = ["revealData", "correctChoiceId", "actualValue", "correctSide", "surveyTally", "liveAnswers", "seatPicks"];

/// Spoiler safety for anything a `/ws/room` socket (or `/api/room/info`) sees.
fn assert_public(v: &Value) {
    assert_ne!(v["type"], "show-host-cues", "host cues reached a room socket: {v}");
    let show = match v["type"].as_str() {
        Some("show-state") => &v["show"],
        Some("snapshot") => &v["room"]["showState"],
        _ if v.get("showState").is_some() => &v["showState"],
        _ => return,
    };
    assert!(!has_key(show, "liveAnswers"), "{show}");
    // D-26: live picks only on an open Hot Seat vote; Act 4 never spoon-feeds targets.
    if show.get("livePicks").is_some() {
        assert!(show["phase"] == "act3_hot_seat" && show["step"] == "vote", "livePicks leaked outside an open Hot Seat vote: {show}");
    }
    assert!(!has_key(show, "onTarget") && !has_key(show, "target"), "{show}");
    let reveal = matches!(show["step"].as_str(), Some("reveal" | "unfrozen_reveal" | "goal_guess_reveal"));
    if !reveal {
        for k in ANSWER_KEYS {
            assert!(!has_key(show, k), "pre-reveal public show state leaked `{k}`: {show}");
        }
        // DER-79: nobody's Finish the Sentence ending is signed before the reveal.
        for k in ["seatId", "name", "votes", "crowned"] {
            assert!(!has_key(&show["sentence"]["entries"], k), "an open ballot leaked `{k}`: {show}");
        }
    }
}

/// A WebSocket whose frames are read continuously by a background task (so
/// the server never blocks writing to it), checked on the way out.
struct Client {
    sink: SplitSink<Ws, Message>,
    rx: mpsc::UnboundedReceiver<Value>,
    public: bool,
    /// GM only: host cues skipped while waiting for something else.
    cues: Vec<Value>,
    /// The snapshot the server sent on connect.
    opening: Value,
    /// Frames already received (and checked) but skipped by a helper that
    /// waited for something else (`seated`); `recv` hands them out first.
    pending: VecDeque<Value>,
    /// Every frame this socket received after the opening snapshot, in order.
    seen: Vec<Value>,
}

impl Client {
    async fn connect(addr: SocketAddr, path: &str) -> Self {
        let (ws, _) = connect_async(format!("ws://{addr}{path}")).await.expect("ws connect");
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
        let mut c = Client { sink, rx, public: path == "/ws/room", cues: vec![], opening: Value::Null, pending: VecDeque::new(), seen: vec![] };
        c.opening = c.recv().await;
        assert_eq!(c.opening["type"], "snapshot");
        c
    }

    async fn send(&mut self, v: Value) {
        self.sink.send(Message::Text(v.to_string().into())).await.unwrap();
    }

    async fn recv(&mut self) -> Value {
        if let Some(v) = self.pending.pop_front() {
            return v;
        }
        let v = tokio::time::timeout(Duration::from_secs(5), self.rx.recv())
            .await
            .expect("timed out waiting for a message")
            .expect("reader gone");
        if self.public {
            assert_public(&v);
        }
        self.seen.push(v.clone());
        v
    }

    async fn recv_type(&mut self, ty: &str) -> Value {
        loop {
            let v = self.recv().await;
            if v["type"] == ty {
                return v;
            }
            if v["type"] == "show-host-cues" {
                self.cues.push(v["cues"].clone());
            }
            assert_ne!(v["type"], "__closed", "socket closed while waiting for {ty}");
        }
    }

    /// The GM's host cues for `round_id` (from the stash or the socket).
    async fn cues_for(&mut self, round_id: &str) -> Value {
        if let Some(i) = self.cues.iter().position(|c| c["roundId"] == round_id) {
            return self.cues.remove(i);
        }
        loop {
            let c = self.recv().await;
            if c["type"] == "show-host-cues" && c["cues"]["roundId"] == round_id {
                return c["cues"].clone();
            }
        }
    }

    /// Next `show-state` whose show satisfies `pred`.
    async fn show_where(&mut self, pred: impl Fn(&Value) -> bool) -> Value {
        loop {
            let v = self.recv_type("show-state").await;
            if pred(&v["show"]) {
                return v["show"].clone();
            }
        }
    }

    /// Checks (and discards) everything already received.
    fn drain(&mut self) -> Vec<Value> {
        let mut out: Vec<Value> = self.pending.drain(..).collect();
        while let Ok(v) = self.rx.try_recv() {
            if self.public {
                assert_public(&v);
            }
            self.seen.push(v.clone());
            out.push(v);
        }
        out
    }
}

/// A phone seated as `member`. The direct `seat-assigned` and the room-wide
/// frames the join triggers travel on different queues, so a `show-state`
/// can land first: anything received before `seat-assigned` is kept for the
/// test (`pending`), never dropped (PR #61 re-check P2: Hal's hand-off frame
/// came first, was discarded, and the frozen manual clock never re-sent it).
async fn seated(addr: SocketAddr, member: &str) -> Client {
    let mut c = Client::connect(addr, "/ws/room").await;
    join_seat(&mut c, member).await;
    c
}

async fn join_seat(c: &mut Client, member: &str) {
    c.send(json!({"type": "join-seat", "memberId": member})).await;
    let mut early = VecDeque::new();
    loop {
        let v = c.recv().await;
        if v["type"] == "seat-assigned" {
            assert_eq!(v["memberId"], member);
            break;
        }
        assert_ne!(v["type"], "__closed", "socket closed while joining {member}");
        early.push_back(v);
    }
    early.append(&mut c.pending);
    c.pending = early;
}

fn answer_for(show: &Value, pick: usize) -> Value {
    let p = &show["prompt"];
    let round_id = p["roundId"].clone();
    let choices = p["choices"].as_array().unwrap();
    json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": choices[pick % choices.len()]["id"]})
}

// ---------------------------------------------------------------------------

#[tokio::test]
async fn gm_drives_the_full_show_arc_with_live_phones() {
    let s = server().await;
    add_prompt(&s, "grandpa-hal").await;
    write_bingo(&s);
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    tv.send(json!({"type": "hello", "role": "tv"})).await;
    let mut p1 = seated(s.gm, "grandma-rose").await;
    let mut p2 = seated(s.gm, "grandpa-hal").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let cues = gm.recv_type("show-host-cues").await;
    assert_eq!((cues["cues"]["phase"].as_str(), cues["cues"]["step"].as_str()), (Some("lobby"), Some("idle")));

    let info = room_info(s.gm).await;
    assert_eq!(info["showState"]["phase"], "lobby");
    assert_eq!(info["phase"], "lobby");

    gm.send(json!({"type": "show-start"})).await;
    let mut show = tv.show_where(|s| s["phase"] == "act1_receipts").await;
    assert_eq!(show["step"], "intro");
    // Phase 2 clients still see the coarse phase in the lobby snapshot.
    let snap = tv.recv_type("snapshot").await;
    assert_eq!(snap["room"]["phase"], "act-1-receipts");
    assert_eq!(snap["room"]["showState"]["phase"], "act1_receipts");

    let mut phases = vec!["act1_receipts".to_string()];
    let mut steps = std::collections::BTreeSet::new();
    let (mut d18_done, mut act1_checked, mut goal_guess_checked, mut bingo_checked, mut coop_checked) = (false, false, false, false, false);
    let (mut feud_checked, mut jeopardy_checked, mut sentence_checked) = (false, false, false);
    let hosted = |s: &serde_json::Value| matches!(s["prompt"]["kind"].as_str(), Some("family_feud" | "personal_jeopardy" | "finish_sentence" | "freeze_frame"));
    for _ in 0..300 {
        let phase = show["phase"].as_str().unwrap().to_string();
        let step = show["step"].as_str().unwrap().to_string();
        steps.insert(step.clone());
        if phase == "lobby" {
            break;
        }
        match step.as_str() {
            "prompt" | "frozen" | "vote" | "goal_guess" => {
                let round_id = show["prompt"]["roundId"].as_str().unwrap().to_string();
                let cues = gm.cues_for(&round_id).await;
                // D-18: the live stage keeps working mid-act.
                if !d18_done {
                    p1.send(json!({"type": "move", "x": 0.5, "y": -0.25})).await;
                    let m = tv.recv_type("player-move").await;
                    assert_eq!((m["memberId"].as_str(), m["x"].as_f64()), (Some("grandma-rose"), Some(0.5)));
                    p1.send(json!({"type": "jump"})).await;
                    assert_eq!(tv.recv_type("player-jump").await["memberId"], "grandma-rose");
                    let tomato = json!({"type": "emote", "kind": "tomato"});
                    p1.send(tomato.clone()).await;
                    let lob = tv.recv_type("player-emote").await;
                    assert_eq!(lob["kind"], "tomato");
                    assert_eq!(lob["cooldownMs"], 2000);
                    p1.send(tomato).await;
                    let rejected = p1.recv_type("cooldown-rejected").await;
                    assert_eq!(rejected["kind"], "tomato");
                    assert!((1..=2000).contains(&rejected["remainingMs"].as_u64().unwrap()));
                    p2.send(json!({"type": "emote", "kind": "toot"})).await;
                    assert_eq!(tv.recv_type("player-emote").await["kind"], "toot");
                    p2.send(json!({"type": "swap-hat", "hat": "crown"})).await;
                    assert_eq!(tv.recv_type("player-hat").await["hat"], "crown");
                    let rv = room_info(s.gm).await["roomVersion"].clone();
                    gm.send(json!({"type": "set-qr-snapped", "snapped": true, "expectVersion": rv})).await;
                    assert_eq!(tv.recv_type("qr-snapped").await["snapped"], true);
                    d18_done = true;
                }
                if show["prompt"]["kind"] == "family_feud" {
                    // DER-76: a host-paced board. Hal buzzes in; GM Next banks it.
                    assert!(show["roundTimer"].is_null() && show["livePicks"].is_null(), "{show}");
                    assert_eq!(show["feud"]["stage"], "faceoff");
                    assert!(cues["feudBoard"]["answers"].as_array().is_some_and(|a| a.len() >= 3), "{cues}");
                    p2.send(json!({"type": "show-feud-buzz", "roundId": round_id})).await;
                    show = tv.show_where(|s| s["feud"]["stage"] == "playing").await;
                    assert_eq!(show["feud"]["buzzedSeatId"], "grandpa-hal");
                    feud_checked = true;
                } else if show["prompt"]["kind"] == "personal_jeopardy" {
                    // Both phones can buzz. A miss immediately reopens the same clue.
                    assert!(show["roundTimer"].is_null() && show["livePicks"].is_null(), "{show}");
                    assert_eq!(show["jeopardy"]["phase"], "board");
                    let key = &cues["jeopardyBoard"]["categories"];
                    assert!(key.as_array().is_some_and(|c| c.len() >= 3), "{cues}");
                    let answer = key[0]["clues"][0]["answer"].as_str().unwrap().to_string();
                    gm.send(json!({"type": "show-jeopardy-pick", "category": 0, "row": 0})).await;
                    show = tv.show_where(|s| s["jeopardy"]["phase"] == "clue").await;
                    assert!(show["jeopardy"]["revealedAnswer"].is_null(), "the answer stays off the TV: {show}");
                    let j = &show["jeopardy"];
                    let buzz = json!({"type": "show-jeopardy-buzz", "roundId": round_id, "clueSeq": j["active"]["clueSeq"]});
                    let value = j["active"]["value"].as_i64().unwrap();
                    p1.send(buzz.clone()).await;
                    show = tv.show_where(|s| s["jeopardy"]["phase"] == "answering").await;
                    assert_eq!(show["jeopardy"]["buzzedSeatId"], "grandma-rose");
                    gm.send(json!({"type": "show-jeopardy-judge", "correct": false})).await;
                    show = tv.show_where(|s| s["jeopardy"]["phase"] == "clue").await;
                    assert_eq!(show["jeopardy"]["triedSeatIds"], json!(["grandma-rose"]));
                    assert_eq!(show["jeopardy"]["playerScores"]["grandma-rose"], -value);
                    p2.send(buzz).await;
                    show = tv.show_where(|s| s["jeopardy"]["phase"] == "answering").await;
                    assert_eq!(show["jeopardy"]["buzzedSeatId"], "grandpa-hal");
                    gm.send(json!({"type": "show-jeopardy-judge", "correct": true})).await;
                    show = tv.show_where(|s| s["jeopardy"]["phase"] == "revealed").await;
                    assert_eq!(show["jeopardy"]["revealedAnswer"], answer.as_str());
                    assert_eq!(show["jeopardy"]["playerScores"], json!({"grandma-rose": -value, "grandpa-hal": value}));
                    assert_eq!(show["jeopardy"]["pickingSeatId"], "grandpa-hal");
                    jeopardy_checked = true;
                } else if show["sentence"].is_object() {
                    // DER-79: both phones write, the GM opens the vote, each votes for the other.
                    assert!(show["roundTimer"].is_null() && show["livePicks"].is_null(), "{show}");
                    assert_eq!(show["sentence"]["stage"], "writing");
                    p1.send(json!({"type": "show-sentence-submit", "roundId": round_id, "text": "Rose's ending"})).await;
                    p2.send(json!({"type": "show-sentence-submit", "roundId": round_id, "text": "Hal's ending"})).await;
                    assert_eq!(p1.recv_type("show-answer-accepted").await["answer"]["text"], "Rose's ending");
                    p2.recv_type("show-answer-accepted").await;
                    show = tv.show_where(|s| s["sentence"]["submittedSeatIds"].as_array().is_some_and(|a| a.len() == 2)).await;
                    assert_eq!(show["sentence"]["entries"], json!([]), "nothing on the TV while writing");
                    gm.send(json!({"type": "show-next", "expectVersion": show["version"]})).await;
                    show = tv.show_where(|s| s["sentence"]["stage"] == "voting").await;
                    let entries = show["sentence"]["entries"].as_array().unwrap().clone();
                    assert_eq!(entries.len(), 2);
                    for (phone, mine_text) in [(&mut p1, "Rose's ending"), (&mut p2, "Hal's ending")] {
                        let mine = phone.recv_type("show-sentence-mine").await;
                        let own = entries.iter().find(|e| e["id"] == mine["entryId"]).unwrap();
                        assert_eq!(own["text"], mine_text, "only the writer hears which ending is theirs");
                        phone.send(json!({"type": "show-sentence-vote", "roundId": round_id, "entryId": mine["entryId"]})).await;
                        assert_eq!(phone.recv_type("error").await["code"], "self_vote");
                        let other = entries.iter().find(|e| e["id"] != mine["entryId"]).unwrap();
                        phone.send(json!({"type": "show-sentence-vote", "roundId": round_id, "entryId": other["id"]})).await;
                        phone.recv_type("show-answer-accepted").await;
                    }
                    show = tv.show_where(|s| s["sentence"]["votedSeatIds"].as_array().is_some_and(|a| a.len() == 2)).await;
                    sentence_checked |= show["prompt"]["kind"] == "finish_sentence";
                } else if cues["correctChoiceId"].is_string() && phase == "act1_receipts" {
                    // Grandpa knows his own quote; Grandma guesses wrong.
                    let right = cues["correctChoiceId"].clone();
                    let wrong = show["prompt"]["choices"].as_array().unwrap().iter().find(|c| c["id"] != right).unwrap()["id"].clone();
                    p2.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": right})).await;
                    p1.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": wrong})).await;
                    act1_checked = true;
                } else if step == "goal_guess" && show["prompt"]["cardOwnerSeatId"] == "grandma-rose" {
                    // PR #160: Rose's own card: she sits out (refused), Hal guesses.
                    p1.send(answer_for(&show, 0)).await;
                    assert_eq!(p1.recv_type("error").await["code"], "author_locked");
                    p2.send(answer_for(&show, 1)).await;
                } else if step == "goal_guess" {
                    assert_eq!(show["prompt"]["cardOwnerSeatId"], "grandpa-hal");
                    p1.send(answer_for(&show, 0)).await;
                    p2.send(answer_for(&show, 1)).await;
                    assert_eq!(p2.recv_type("error").await["code"], "author_locked");
                } else {
                    p1.send(answer_for(&show, 0)).await;
                    p2.send(answer_for(&show, 1)).await;
                }
                if hosted(&show) {
                    // Buzzes are not answers.
                } else if step == "goal_guess" {
                    // DER-78: one guess per Goal Bingo card; the GM sees the real count first.
                    assert_eq!(show["prompt"]["kind"], "goal_guess");
                    assert!(show["prompt"]["title"].as_str().is_some_and(|t| t.starts_with("How many 2026 goals did ")), "{show}");
                    assert_eq!(show["prompt"]["choices"].as_array().map(Vec::len), Some(4));
                    assert!(cues["actualValue"].is_u64() && cues["correctChoiceId"].is_string(), "GM sees the answer: {cues}");
                    goal_guess_checked = true;
                }
                if step == "goal_guess" {
                    let guesser = if show["prompt"]["cardOwnerSeatId"] == "grandma-rose" { &mut p2 } else { &mut p1 };
                    assert_eq!(guesser.recv_type("show-answer-accepted").await["roundId"], round_id.as_str());
                    show = tv.show_where(|s| s["answeredSeatIds"].as_array().is_some_and(|a| a.len() == 1)).await;
                } else if !hosted(&show) {
                    assert_eq!(p1.recv_type("show-answer-accepted").await["roundId"], round_id.as_str());
                    p2.recv_type("show-answer-accepted").await;
                    show = tv.show_where(|s| s["answeredSeatIds"].as_array().is_some_and(|a| a.len() == 2)).await;
                    assert_eq!(show["answeredSeatIds"], json!(["grandma-rose", "grandpa-hal"]));
                }
            }
            "reveal" | "unfrozen_reveal" | "goal_guess_reveal" => {
                assert!(show["revealData"].is_object(), "{show}");
            }
            "stage1_switchboard" => {
                // #112: every screen gets this same public frame (phones were drained above).
                let q = &show["coopState"]["orders"][0];
                assert!(q["members"].as_array().is_some_and(|m| m.iter().any(|x| x["seatId"] == "grandma-rose")), "{show}");
                p1.send(json!({"type": "show-coop-input", "stage": "switchboard", "controlId": q["id"], "value": true, "missionVisit": show["coopState"]["missionVisit"], "attempt": q["attempt"]})).await;
                tokio::time::sleep(Duration::from_millis(100)).await;
                assert_eq!(show["step"], "stage1_switchboard", "players never advance the show");
                coop_checked = true;
            }
            "stage2_vault_launch" => {
                for _ in 0..3 {
                    p1.send(json!({"type": "show-coop-input", "stage": "vault", "controlId": "mash", "value": true})).await;
                }
                tv.show_where(|s| s["coopState"]["vaultCharge"] == 3).await;
                gm.send(json!({"type": "show-force-launch"})).await;
                show = tv.show_where(|s| s["step"] == "launched").await;
                assert_eq!(show["coopState"]["launchForced"], true);
                continue;
            }
            "bingo_spotlight" if !bingo_checked => {
                // The saved GM Studio card loaded: Rose's, 25 cells, FREE center.
                let spot = &show["bingoSpotlight"];
                assert_eq!((spot["memberId"].as_str(), spot["totalMembers"].as_u64()), (Some("grandma-rose"), Some(2)), "{spot}");
                assert_eq!(spot["cells"].as_array().unwrap().len(), 25);
                assert_eq!(spot["cells"][12]["freeSpace"], true);
                assert!(show["bingoSpotlight"]["cells"].as_array().unwrap().iter().all(|c| c["state"] == "hidden"));
                let cues = rewind_rumble_server::lobby::host_cues(&s.state).await;
                assert_eq!(cues.bingo_done_cells, vec![0, 6, 18, 24], "FREE is not a crushed goal");
                gm.send(json!({"type": "show-bingo-action", "action": "stamp_all", "expectVersion": show["version"]})).await;
                show = tv.show_where(|s| s["bingoSpotlight"]["revealedLines"] == 1).await;
                p2.send(json!({"type": "show-react", "reaction": "crushed_it"})).await;
                let r = tv.recv_type("show-reaction").await;
                assert_eq!((r["memberId"].as_str(), r["targetMemberId"].as_str()), (Some("grandpa-hal"), Some("grandma-rose")));
                bingo_checked = true;
            }
            _ => {}
        }
        let version = show["version"].as_u64().unwrap();
        gm.send(json!({"type": "show-next", "expectVersion": version})).await;
        // A double-click with the same expectVersion is ignored.
        gm.send(json!({"type": "show-next", "expectVersion": version})).await;
        assert_eq!(gm.recv_type("error").await["code"], "stale_version");
        show = tv.show_where(|s| s["version"].as_u64() > Some(version)).await;
        assert_eq!(show["version"].as_u64(), Some(version + 1), "advanced exactly once");
        let p = show["phase"].as_str().unwrap().to_string();
        if phases.last() != Some(&p) {
            phases.push(p);
        }
        if show["phase"] == "act1_receipts" && show["step"] == "reveal" {
            assert_eq!(show["revealData"]["winnerSeatIds"], json!(["grandpa-hal"]));
            assert_eq!(show["scores"]["grandpa-hal"], 1100);
        }
        if show["phase"] == "finale_awards" {
            let awards = show["awards"].as_array().unwrap();
            let crusher = awards.iter().find(|a| a["id"] == "bingo_crusher").unwrap();
            assert_eq!((crusher["winners"][0]["seatId"].as_str(), crusher["winners"][0]["value"].as_i64()), (Some("grandma-rose"), Some(4)));
            assert!(awards.iter().any(|a| a["id"] == "champion"), "{show}");
            assert!(awards.iter().any(|a| a["id"] == "toot_monarch" && a["winners"][0]["seatId"] == "grandpa-hal"));
            assert!(show["personalAwards"]["grandma-rose"]["title"].is_string());
            assert!(show["personalAwards"]["grandpa-hal"]["title"].is_string());
        }
        p1.drain();
        p2.drain();
        // (GM frames stay queued: the next round's cues are read by round id.)
    }
    assert_eq!(
        phases,
        ["act1_receipts", "act2_freeze_frame", "act4_save_2026", "act3_hot_seat", "act5_wrapped_bingo", "finale_awards", "lobby"]
    );
    for st in ["intro", "prompt", "reveal", "frozen", "unfrozen_reveal", "vote", "stage1_switchboard", "stage2_vault_launch", "launched", "goal_guess", "goal_guess_reveal", "bingo_spotlight", "podium", "idle"] {
        assert!(steps.contains(st), "never saw step {st}: {steps:?}");
    }
    assert!(act1_checked && goal_guess_checked && bingo_checked && coop_checked && feud_checked && jeopardy_checked && sentence_checked);
    let snap = tv.recv_type("snapshot").await;
    assert_eq!(snap["room"]["phase"], "lobby");
    assert_eq!(snap["room"]["players"].as_array().unwrap().len(), 2, "seats survive the show");
    assert_public(&room_info(s.gm).await);
    tv.drain();
    p1.drain();
    p2.drain();
}

#[tokio::test]
async fn room_sockets_cannot_drive_the_show() {
    let s = server().await;
    let mut p1 = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    gm.send(json!({"type": "show-jump-act", "phase": "act3_hot_seat"})).await;
    let before = p1.show_where(|s| s["phase"] == "act3_hot_seat").await;
    for evil in [
        json!({"type": "show-reveal"}),
        json!({"type": "show-next"}),
        json!({"type": "show-skip"}),
        json!({"type": "show-start"}),
        json!({"type": "show-jump-act", "phase": "finale_awards"}),
        json!({"type": "show-force-launch"}),
        json!({"type": "show-unfreeze"}),
        json!({"type": "show-reset-lobby"}),
        json!({"type": "show-bingo-action", "action": "stamp_all", "expectVersion": before["version"]}),
        json!({"type": "show-timer-pause", "paused": true}),
        json!({"type": "show-timer-extend", "addMs": 15000}),
        json!({"type": "set-phase", "phase": "finale-awards"}),
    ] {
        p1.send(evil.clone()).await;
        let e = p1.recv_type("error").await;
        assert_eq!(e["code"], "invalid_message", "{evil}");
    }
    // Answers before the round opens are refused and change nothing.
    p1.send(json!({"type": "show-submit-answer", "roundId": "r1-a3-0", "choiceId": "c0"})).await;
    assert_eq!(p1.recv_type("error").await["code"], "stale_round");
    // An unseated socket cannot answer at all.
    let mut lurker = Client::connect(s.gm, "/ws/room").await;
    lurker.send(json!({"type": "show-react", "reaction": "applause"})).await;
    assert_eq!(lurker.recv_type("error").await["code"], "not_seated");
    let after = room_info(s.gm).await["showState"].clone();
    assert_eq!(after, before, "room sockets changed the show");
    // GM is still in charge.
    gm.send(json!({"type": "show-reveal"})).await; // nothing open: a no-op
    gm.send(json!({"type": "show-next"})).await;
    let open = p1.show_where(|s| s["step"] == "vote").await;
    assert_eq!(open["version"].as_u64(), Some(before["version"].as_u64().unwrap() + 1));
    // The tunnel-exposed guest port never mounts /ws/gm, and its room surface
    // needs the join code (#131, tests/guest.rs): 403 without one.
    for (path, want) in [("/ws/room", 403), ("/ws/gm", 404), ("/api/room/info", 403)] {
        assert_eq!(raw(s.submit, path).await.0, want, "{path}");
    }
    p1.drain();
}

#[tokio::test]
async fn reclaiming_a_seat_mid_round_keeps_the_answer_and_score() {
    let s = server().await;
    let mut old = seated(s.gm, "grandpa-hal").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    gm.send(json!({"type": "show-jump-act", "phase": "act5_wrapped_bingo"})).await;
    old.show_where(|s| s["phase"] == "act5_wrapped_bingo").await;
    gm.send(json!({"type": "show-next"})).await;
    let show = old.show_where(|s| s["step"] == "goal_guess").await;
    let round_id = show["prompt"]["roundId"].as_str().unwrap().to_string();
    let cues = gm.cues_for(&round_id).await;
    let right = cues["correctChoiceId"].clone();
    old.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": right})).await;
    old.recv_type("show-answer-accepted").await;

    // Grandpa's phone reloads: a new socket reclaims the seat, the old one is closed.
    let mut new = seated(s.gm, "grandpa-hal").await;
    assert_eq!(old.recv_type("kicked").await["reason"], "reclaimed");
    old.recv_type("__closed").await;
    let info = room_info(s.gm).await;
    assert_eq!(info["showState"]["answeredSeatIds"], json!(["grandpa-hal"]), "answer survives the reclaim");
    assert!(info["players"][0]["connected"] == true);
    // The old socket's close never unseats or erases anything; re-sending the same answer is a no-op.
    new.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": right})).await;
    assert_eq!(new.recv_type("show-answer-accepted").await["answer"]["choiceId"], right);
    gm.send(json!({"type": "show-reveal"})).await;
    let revealed = new.show_where(|s| s["step"] == "goal_guess_reveal").await;
    let score = revealed["scores"]["grandpa-hal"].as_i64().unwrap();
    assert_eq!(score, 600, "500 + fastest bonus");
    // After the reveal, answers are closed; another reclaim keeps the score.
    new.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": "c3"})).await;
    assert_eq!(new.recv_type("error").await["code"], "answers_closed");
    let _newer = seated(s.gm, "grandpa-hal").await;
    assert_eq!(new.recv_type("kicked").await["reason"], "reclaimed");
    let info = room_info(s.gm).await;
    assert_eq!(info["showState"]["scores"]["grandpa-hal"].as_i64(), Some(score));
    gm.send(json!({"type": "show-reset-lobby"})).await;
    let info = loop {
        let i = room_info(s.gm).await;
        if i["phase"] == "lobby" {
            break i;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    assert_eq!(info["showState"]["phase"], "lobby");
    assert_eq!(info["players"].as_array().unwrap().len(), 1, "reset keeps the seats");
}

#[tokio::test]
async fn legacy_set_phase_drives_the_show_and_bad_frames_are_refused() {
    let s = server().await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    gm.send(json!({"type": "set-phase", "phase": "act-4-coop"})).await;
    let show = tv.show_where(|s| s["phase"] == "act4_save_2026").await;
    assert_eq!(show["coopState"]["fuelTarget"].as_u64(), Some(100));
    assert_eq!(tv.recv_type("snapshot").await["room"]["phase"], "act-4-coop");
    gm.send(json!({"type": "show-jump-act", "phase": "nonsense"})).await;
    assert_eq!(gm.recv_type("error").await["code"], "invalid_message");
    gm.send(json!({"type": "show-unfreeze"})).await;
    assert_eq!(gm.recv_type("error").await["code"], "wrong_step");
    gm.send(json!({"type": "show-bingo-action", "action": "spotlight_cell", "cellIndex": 99, "expectVersion": show["version"]})).await;
    assert_eq!(gm.recv_type("error").await["code"], "wrong_step");
    gm.send(json!({"type": "set-phase", "phase": "lobby"})).await;
    loop {
        let snap = tv.recv_type("snapshot").await;
        if snap["room"]["phase"] == "lobby" {
            assert_eq!(snap["room"]["showState"]["phase"], "lobby");
            break;
        }
    }
    tv.drain();
}

async fn open_goal_guess(gm: &mut Client, watcher: &mut Client) -> (String, Value) {
    gm.send(json!({"type": "show-jump-act", "phase": "act5_wrapped_bingo"})).await;
    watcher.show_where(|s| s["phase"] == "act5_wrapped_bingo" && s["step"] == "intro").await;
    gm.send(json!({"type": "show-next"})).await;
    let show = watcher.show_where(|s| s["step"] == "goal_guess").await;
    let round_id = show["prompt"]["roundId"].as_str().unwrap().to_string();
    let cues = gm.cues_for(&round_id).await;
    (round_id, cues)
}

/// Frames a superseded socket sent before its close was processed are
/// refused: they can neither re-claim the seat nor answer. The lobby lock is
/// held so both sockets' frames queue on it (tokio's mutex is FIFO): the new
/// phone's join runs first, the old phone's buffered frames after it.
#[tokio::test]
async fn a_superseded_socket_cannot_reclaim_its_seat_or_answer() {
    let s = server().await;
    let mut old = seated(s.gm, "grandpa-hal").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let (round_id, cues) = open_goal_guess(&mut gm, &mut old).await;
    let mut new = Client::connect(s.gm, "/ws/room").await;
    let frozen = s.state.lobby.state.lock().await;
    new.send(json!({"type": "join-seat", "memberId": "grandpa-hal"})).await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    old.send(json!({"type": "join-seat", "memberId": "grandpa-hal"})).await;
    old.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": cues["correctChoiceId"]})).await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    drop(frozen);
    assert_eq!(new.recv_type("seat-assigned").await["memberId"], "grandpa-hal");
    assert_eq!(old.recv_type("kicked").await["reason"], "reclaimed");
    let mut after_old = vec![];
    loop {
        let v = old.recv().await;
        if v["type"] == "__closed" {
            break;
        }
        after_old.push(v);
    }
    assert!(after_old.iter().all(|v| v["type"] != "seat-assigned" && v["type"] != "show-answer-accepted"), "{after_old:?}");
    // The new phone still owns the seat, and the old phone's answer never landed.
    let info = room_info(s.gm).await;
    assert_eq!(info["showState"]["answeredSeatIds"], json!([]), "{info}");
    assert_eq!(info["players"][0]["connected"], true);
    let own = rewind_rumble_server::lobby::ownership(&s.state).await;
    let owner = own.seats.iter().find(|(id, _)| id == "grandpa-hal").and_then(|(_, o)| *o).unwrap();
    assert_eq!(own.conns.iter().filter(|(_, seat)| seat.as_deref() == Some("grandpa-hal")).count(), 1);
    assert!(own.conns.iter().any(|(c, _)| *c == owner));
    new.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": cues["correctChoiceId"]})).await;
    assert_eq!(new.recv_type("show-answer-accepted").await["roundId"], round_id.as_str());
    assert!(new.drain().iter().all(|v| v["type"] != "kicked"), "the new phone was never unseated");
    // A GM kick revokes the same way: the kicked socket's next frame is refused.
    let hal = info["players"][0].clone();
    assert_eq!(hal["memberId"], "grandpa-hal");
    gm.send(json!({"type": "kick-player", "memberId": "grandpa-hal", "occupant": hal["occupant"], "expectVersion": info["roomVersion"]})).await;
    assert_eq!(new.recv_type("kicked").await["reason"], "Removed by Game Master");
    let _ = new.sink.send(Message::Text(json!({"type": "join-seat", "memberId": "grandpa-hal"}).to_string().into())).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    let info = room_info(s.gm).await;
    assert_eq!(info["players"][0]["connected"], false, "a kicked socket cannot take its seat back: {info}");
}

/// Replacing an answer before the reveal tells the room nothing: no
/// `show-state` broadcast (the public `answeredSeatIds` did not change), only
/// the private ack and fresh GM cues.
#[tokio::test]
async fn a_replaced_answer_is_not_broadcast() {
    let s = server().await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut p1 = seated(s.gm, "grandpa-hal").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let (round_id, _) = open_goal_guess(&mut gm, &mut tv).await;
    p1.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": "c0"})).await;
    p1.recv_type("show-answer-accepted").await;
    tv.show_where(|s| s["answeredSeatIds"] == json!(["grandpa-hal"])).await;
    p1.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": "c1"})).await;
    assert_eq!(p1.recv_type("show-answer-accepted").await["answer"]["choiceId"], "c1");
    // The GM sees the change; once it has, any broadcast for it is already queued.
    loop {
        let c = gm.recv_type("show-host-cues").await;
        if c["cues"]["liveAnswers"].as_array().is_some_and(|a| a.iter().any(|x| x["answer"]["choiceId"] == "c1")) {
            break;
        }
    }
    gm.send(json!({"type": "set-paused", "paused": true})).await;
    loop {
        let v = tv.recv().await;
        assert_ne!(v["type"], "show-state", "a replaced answer was broadcast: {v}");
        if v["type"] == "snapshot" && v["room"]["paused"] == true {
            break;
        }
    }
}

/// Departed guests' open-round ballots leave the public list of who answered;
/// each is kept to pay its own seat at the reveal (rule A), so the revealed
/// split counts it too (bars, faces and points agree). Guest churn cannot pile
/// up votes: a guest whose phone taps Switch and rejoins is a new seat that
/// answers from the next round (PR #173). PR #161: a phone that just goes away
/// keeps its seat and ballot for the seat grace first.
#[tokio::test]
async fn departed_guest_ballots_are_pruned() {
    let s = server().await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    // The cousins are in before the round opens (a seat that joins later answers from the next one).
    let mut cousins = vec![];
    for n in 0..3 {
        let mut g = Client::connect(s.gm, "/ws/room").await;
        g.send(json!({"type": "join-guest", "name": format!("Cousin {n}"), "deviceKey": format!("cousin-phone-key-{n:04}")})).await;
        let id = g.recv_type("seat-assigned").await["memberId"].as_str().unwrap().to_string();
        cousins.push((id, g));
    }
    let (round_id, _) = open_goal_guess(&mut gm, &mut tv).await;
    let mut back = None;
    for (n, (id, mut g)) in cousins.into_iter().enumerate() {
        g.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": "c0"})).await;
        g.recv_type("show-answer-accepted").await;
        assert_eq!(room_info(s.gm).await["showState"]["answeredSeatIds"], json!([id]));
        if n % 2 == 0 {
            g.send(json!({"type": "leave-seat"})).await;
        } else {
            let _ = g.sink.close().await; // the phone just goes away
            wait_disconnected(&s, &id).await;
            assert_eq!(room_info(s.gm).await["showState"]["answeredSeatIds"], json!([id]), "kept for the seat grace");
            rewind_rumble_server::lobby::advance_clock(&s.state, u64::try_from(rewind_rumble_server::show::SEAT_GRACE_MS).unwrap()).await;
        }
        for i in 0.. {
            if room_info(s.gm).await["showState"]["answeredSeatIds"] == json!([]) {
                break;
            }
            assert!(i < 200, "the departed guest's ballot was kept");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        if n == 0 {
            // Cousin 0's phone rejoins under the same name and guesses again: refused, under the lock.
            g.send(json!({"type": "join-guest", "name": "Cousin 0", "deviceKey": "cousin-phone-key-0000"})).await;
            let again = g.recv_type("seat-assigned").await["memberId"].clone();
            assert_ne!(again, json!(id));
            assert_eq!(g.recv_type("show-joined-late").await["roundId"], json!(round_id));
            g.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": "c0"})).await;
            let e = g.recv_type("error").await;
            assert_eq!((e["code"].as_str(), e["message"].as_str()), (Some("joined_late"), Some("You're in from the next round")));
            back = Some(g);
        }
    }
    let cues = rewind_rumble_server::lobby::host_cues(&s.state).await;
    assert_eq!(cues.live_answers.len(), 3, "kept to pay their seats: {:?}", cues.live_answers);
    gm.send(json!({"type": "show-reveal"})).await;
    let shown = tv.show_where(|s| s["step"] == "goal_guess_reveal").await;
    let tally: u64 = shown["revealData"]["tally"].as_array().unwrap().iter().map(|t| t["count"].as_u64().unwrap()).sum();
    assert_eq!(tally, 3, "the split counts each ballot it pays, once: {}", shown["revealData"]);
    assert_eq!(shown["revealData"]["seatPicks"].as_object().map(|m| m.len()), Some(3), "{}", shown["revealData"]);
    assert_eq!(shown["revealData"]["points"].as_object().map(|m| m.len()), Some(3), "{}", shown["revealData"]);
    drop(back);
    tv.drain();
}

/// PR #173: one phone, one ballot per round. A phone that leaves a seat
/// holding this round's ballot and takes another seat (the old ballot is kept
/// to pay) answers from the next round. A phone that just arrives, a fresh
/// phone taking a seat over, and the same phone coming back to its own seat
/// (a reload) all play this round.
#[tokio::test]
async fn a_phone_that_left_its_ballot_answers_from_the_next_round() {
    let s = server().await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut hal = Client::connect(s.gm, "/ws/room").await;
    hal.send(json!({"type": "join-seat", "memberId": "grandpa-hal", "deviceKey": "hal-phone-key-0000001"})).await;
    hal.recv_type("seat-assigned").await;
    let mut rose = Client::connect(s.gm, "/ws/room").await;
    rose.send(json!({"type": "join-seat", "memberId": "grandma-rose", "deviceKey": "rose-phone-key-000001"})).await;
    rose.recv_type("seat-assigned").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let show = open_round_in(&mut gm, &mut tv, "act1_receipts").await;
    let rid = show["prompt"]["roundId"].clone();
    let pick = |i: usize| json!({"type": "show-submit-answer", "roundId": rid, "choiceId": choice_id(&show, i)});
    // A guest who arrives after the round opened plays it.
    let mut lou = Client::connect(s.gm, "/ws/room").await;
    lou.send(json!({"type": "join-guest", "name": "Lou", "deviceKey": "lou-phone-key-000001"})).await;
    lou.recv_type("seat-assigned").await;
    submit(&mut lou, pick(0)).await;
    // Hal answers, then reloads: same phone, same seat, same round.
    submit(&mut hal, pick(0)).await;
    let _ = hal.sink.close().await;
    wait_disconnected(&s, "grandpa-hal").await;
    let mut hal = Client::connect(s.gm, "/ws/room").await;
    hal.send(json!({"type": "join-seat", "memberId": "grandpa-hal", "deviceKey": "hal-phone-key-0000001"})).await;
    hal.recv_type("seat-assigned").await;
    submit(&mut hal, pick(1)).await;
    // Rose's phone dies and a fresh phone picks her seat: it plays this round.
    let _ = rose.sink.close().await;
    wait_disconnected(&s, "grandma-rose").await;
    let mut other = Client::connect(s.gm, "/ws/room").await;
    other.send(json!({"type": "join-seat", "memberId": "grandma-rose", "deviceKey": "other-phone-key-00001"})).await;
    other.recv_type("seat-assigned").await;
    submit(&mut other, pick(1)).await;
    // Lou's phone leaves its answered guest seat for a new one: refused, under the lock.
    lou.send(json!({"type": "leave-seat"})).await;
    lou.send(json!({"type": "join-guest", "name": "Lou", "deviceKey": "lou-phone-key-000001"})).await;
    let lou2 = lou.recv_type("seat-assigned").await["memberId"].clone();
    assert_eq!(lou.recv_type("show-joined-late").await["roundId"], rid);
    lou.send(pick(1)).await;
    let e = lou.recv_type("error").await;
    assert_eq!((e["code"].as_str(), e["message"].as_str()), (Some("joined_late"), Some("You're in from the next round")));
    // ... and plays from the next one.
    gm.send(json!({"type": "show-reveal"})).await;
    let shown = tv.show_where(is_reveal).await;
    let picks = shown["revealData"]["seatPicks"].as_object().unwrap();
    assert!(picks.contains_key("grandpa-hal") && picks.contains_key("grandma-rose"), "{}", shown["revealData"]);
    assert!(lou2.as_str().is_some_and(|id| !picks.contains_key(id)), "{}", shown["revealData"]);
    gm.send(json!({"type": "show-next", "expectVersion": shown["version"]})).await;
    let next = tv.show_where(|s| s["step"] == "prompt").await;
    let answer = match choice_id(&next, 0) {
        Value::Null => json!({"type": "show-submit-answer", "roundId": next["prompt"]["roundId"], "text": "Lou again"}),
        c => json!({"type": "show-submit-answer", "roundId": next["prompt"]["roundId"], "choiceId": c}),
    };
    submit(&mut lou, answer).await;
    tv.drain();
}

/// `show-start` always bumps `version` (even into an identical Act 1 intro),
/// so a click queued against the old run is refused; a Force Launch
/// double-click with `expectVersion` skips one stage, not two.
#[tokio::test]
async fn version_is_monotonic_across_restarts_and_force_launch_is_double_click_safe() {
    let s = server().await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    gm.send(json!({"type": "show-start"})).await;
    let first = tv.show_where(|s| s["phase"] == "act1_receipts").await;
    let v1 = first["version"].as_u64().unwrap();
    gm.send(json!({"type": "show-start"})).await;
    let second = tv.show_where(|s| s["version"].as_u64() > Some(v1)).await;
    assert_eq!((second["phase"].as_str(), second["step"].as_str()), (Some("act1_receipts"), Some("intro")));
    gm.send(json!({"type": "show-next", "expectVersion": v1})).await;
    assert_eq!(gm.recv_type("error").await["code"], "stale_version");
    gm.send(json!({"type": "show-reset-lobby"})).await;
    let lobby = tv.show_where(|s| s["phase"] == "lobby").await;
    gm.send(json!({"type": "show-reset-lobby"})).await;
    let again = tv.show_where(|s| s["version"].as_u64() > lobby["version"].as_u64()).await;
    assert_eq!(again["phase"], "lobby");

    gm.send(json!({"type": "show-jump-act", "phase": "act4_save_2026"})).await;
    let intro = tv.show_where(|s| s["phase"] == "act4_save_2026").await;
    gm.send(json!({"type": "show-next", "expectVersion": intro["version"]})).await;
    let board = tv.show_where(|s| s["step"] == "stage1_switchboard").await;
    let v = board["version"].clone();
    gm.send(json!({"type": "show-force-launch", "expectVersion": v})).await;
    gm.send(json!({"type": "show-force-launch", "expectVersion": v})).await;
    assert_eq!(gm.recv_type("error").await["code"], "stale_version");
    let vault = tv.show_where(|s| s["step"] != "stage1_switchboard").await;
    assert_eq!(vault["step"], "stage2_vault_launch", "one tap skipped the switchboard only");
    assert_eq!(room_info(s.gm).await["showState"]["step"], "stage2_vault_launch");
    tv.drain();
}

/// A socket that connects while the GM is mid-flurry never sees state go
/// backwards: every full-state frame's `rev` increases and the show
/// `version` never drops below what the opening snapshot showed.
#[tokio::test]
async fn frames_after_connect_are_never_older_than_the_opening_snapshot() {
    let s = server().await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    gm.send(json!({"type": "show-start"})).await;
    for round in 0..6 {
        for _ in 0..15 {
            gm.send(json!({"type": "show-skip"})).await;
            gm.send(json!({"type": "show-jump-act", "phase": "act1_receipts"})).await;
            gm.send(json!({"type": "show-next"})).await;
        }
        let (ws, _) = connect_async(format!("ws://{}/ws/room", s.gm)).await.unwrap();
        let (_sink, mut stream) = ws.split();
        for _ in 0..15 {
            gm.send(json!({"type": "show-next"})).await;
        }
        gm.send(json!({"type": "set-paused", "paused": round % 2 == 0})).await;
        let (mut last_rev, mut last_version) = (None::<u64>, 0u64);
        loop {
            let Ok(Some(Ok(Message::Text(t)))) = tokio::time::timeout(Duration::from_secs(5), stream.next()).await else { panic!("socket ended") };
            let v: Value = serde_json::from_str(t.as_str()).unwrap();
            let show = match v["type"].as_str() {
                Some("snapshot") => &v["room"]["showState"],
                Some("show-state") => &v["show"],
                _ => continue,
            };
            let rev = v["rev"].as_u64().expect("full-state frames carry rev");
            assert!(last_rev.is_none_or(|l| rev > l), "rev went {last_rev:?} -> {rev}: {v}");
            let version = show["version"].as_u64().unwrap();
            assert!(version >= last_version, "show went back from version {last_version} to {version}");
            (last_rev, last_version) = (Some(rev), version);
            if v["type"] == "snapshot" && v["room"]["paused"] == (round % 2 == 0) && last_rev.is_some() && rev > 0 {
                break;
            }
        }
    }
    gm.drain();
}

// --- D-22 reveal-time `seatPicks` -------------------------------------------

/// Jumps to `phase` and opens its first round; returns the open public show.
async fn open_round_in(gm: &mut Client, watcher: &mut Client, phase: &str) -> Value {
    gm.send(json!({"type": "show-jump-act", "phase": phase})).await;
    let intro = watcher.show_where(|s| s["phase"] == phase && s["step"] == "intro").await;
    gm.send(json!({"type": "show-next", "expectVersion": intro["version"]})).await;
    let show = watcher.show_where(|s| s["version"].as_u64() > intro["version"].as_u64()).await;
    assert_eq!(show["phase"], phase, "{phase} has a round in the demo deck");
    assert!(show["prompt"]["roundId"].is_string(), "{show}");
    show
}

async fn submit(p: &mut Client, v: Value) -> Value {
    p.send(v).await;
    p.recv_type("show-answer-accepted").await
}

fn choice_id(show: &Value, i: usize) -> Value {
    show["prompt"]["choices"][i]["id"].clone()
}

/// Waits for the TV to see `n` answered seats, then checks the open round is private.
async fn assert_open_round_private(s: &Server, tv: &mut Client, n: usize) {
    tv.show_where(|s| s["answeredSeatIds"].as_array().is_some_and(|a| a.len() == n)).await;
    let info = room_info(s.gm).await;
    assert_public(&info);
    assert!(!has_key(&info, "seatPicks"), "open round leaked seatPicks: {info}");
}

/// Choice rounds (Receipts, Hot Seat): every answering seat's FINAL choice is
/// in `seatPicks`; a replaced answer shows only the replacement, an abstainer
/// and a spectator TV are absent, and nothing leaks while the round is open.
#[tokio::test]
async fn reveal_seat_picks_map_final_choices_and_omit_abstainers() {
    let s = server().await;
    add_prompt(&s, "grandpa-hal").await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    tv.send(json!({"type": "hello", "role": "tv"})).await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let mut hal = seated(s.gm, "grandpa-hal").await;
    let mut claire = seated(s.gm, "mom-claire").await; // abstains every round
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    for (phase, reveal_step) in [("act1_receipts", "reveal"), ("act3_hot_seat", "reveal")] {
        let show = open_round_in(&mut gm, &mut tv, phase).await;
        let round_id = show["prompt"]["roundId"].clone();
        let (c0, c1) = (choice_id(&show, 0), choice_id(&show, 1));
        submit(&mut rose, json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": c0})).await;
        submit(&mut hal, json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": c0})).await;
        // Rose changes her mind before the reveal.
        let ack = submit(&mut rose, json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": c1})).await;
        assert_eq!(ack["answer"]["choiceId"], c1);
        assert_open_round_private(&s, &mut tv, 2).await;
        gm.send(json!({"type": "show-reveal"})).await;
        let revealed = tv.show_where(|s| s["step"] == reveal_step && s["prompt"]["roundId"] == round_id).await;
        assert_eq!(
            revealed["revealData"]["seatPicks"],
            json!({
                "grandma-rose": {"kind": "choice", "choiceId": c1},
                "grandpa-hal": {"kind": "choice", "choiceId": c0},
            }),
            "{phase}: final answers only, abstainer and TV omitted"
        );
        assert_eq!(room_info(s.gm).await["showState"]["revealData"]["seatPicks"], revealed["revealData"]["seatPicks"]);
    }
    for p in [&mut rose, &mut hal, &mut claire] {
        p.drain();
    }
}

/// Predictions stay anonymous until the second unfreeze.
#[tokio::test]
async fn predictions_vote_before_unfreezing() {
    let s = server().await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let mut hal = seated(s.gm, "grandpa-hal").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let show = open_round_in(&mut gm, &mut tv, "act2_freeze_frame").await;
    assert_eq!(show["sentence"]["maxChars"], 140);
    assert_eq!(show["prompt"]["choices"], json!([]));
    let round_id = show["prompt"]["roundId"].clone();
    for (phone, text) in [(&mut rose, "the dog ate the remote"), (&mut hal, "a splash")] {
        submit(phone, json!({"type": "show-sentence-submit", "roundId": round_id, "text": text})).await;
    }
    assert_open_round_private(&s, &mut tv, 2).await;
    gm.send(json!({"type": "show-unfreeze"})).await;
    let voting = tv.show_where(|s| s["sentence"]["stage"] == "voting").await;
    assert_eq!(voting["step"], "frozen");
    assert!(!has_key(&voting["sentence"]["entries"], "seatId"));
    let own = rose.recv_type("show-sentence-mine").await;
    submit(&mut hal, json!({"type":"show-sentence-vote","roundId":round_id,"entryId":own["entryId"]})).await;
    gm.send(json!({"type": "show-unfreeze"})).await;
    let revealed = tv.show_where(|s| s["step"] == "unfrozen_reveal").await;
    assert_eq!(revealed["revealData"]["points"]["grandma-rose"], 500);
    assert_eq!(revealed["sentence"]["stage"], "revealed");
    assert!(has_key(&revealed["sentence"]["entries"], "seatId"));
    rose.drain();
    hal.drain();
}

/// A Goal Count Guess reveals picks; a TV that joins after the reveal gets the settled
/// `seatPicks` in its opening snapshot; replaying the round (`#v2`) starts
/// with no picks and reveals only the new visit's answers.
#[tokio::test]
async fn goal_guess_picks_settle_for_late_tvs_and_reset_on_replay() {
    let s = server().await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let mut hal = seated(s.gm, "grandpa-hal").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let mut cousin = Client::connect(s.gm, "/ws/room").await;
    cousin.send(json!({"type": "join-guest", "name": "Cousin"})).await;
    let cousin_id = cousin.recv_type("seat-assigned").await["memberId"].as_str().unwrap().to_string();
    let show = open_round_in(&mut gm, &mut tv, "act5_wrapped_bingo").await;
    assert_eq!(show["step"], "goal_guess");
    let round_id = show["prompt"]["roundId"].as_str().unwrap().to_string();
    // PR #160: the first card is Rose's, so she sits it out; a guest plays instead.
    assert_eq!(show["prompt"]["cardOwnerSeatId"], "grandma-rose");
    rose.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": "c0"})).await;
    assert_eq!(rose.recv_type("error").await["code"], "author_locked");
    submit(&mut cousin, json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": "c0"})).await;
    submit(&mut cousin, json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": "c1"})).await;
    submit(&mut hal, json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": "c0"})).await;
    assert_open_round_private(&s, &mut tv, 2).await;
    gm.send(json!({"type": "show-reveal"})).await;
    let revealed = tv.show_where(|s| s["step"] == "goal_guess_reveal").await;
    let picks = json!({cousin_id.clone(): {"kind": "choice", "choiceId": "c1"}, "grandpa-hal": {"kind": "choice", "choiceId": "c0"}});
    assert_eq!(revealed["revealData"]["seatPicks"], picks);

    // A TV reloading now lands on the settled reveal.
    let late = Client::connect(s.gm, "/ws/room").await;
    let settled = &late.opening["room"]["showState"];
    assert_eq!((settled["step"].as_str(), settled["prompt"]["roundId"].as_str()), (Some("goal_guess_reveal"), Some(round_id.as_str())));
    assert_eq!(settled["revealData"]["seatPicks"], picks);

    // The GM replays the round: a fresh visit with no picks until its own reveal.
    let replay = open_round_in(&mut gm, &mut tv, "act5_wrapped_bingo").await;
    let replay_id = replay["prompt"]["roundId"].as_str().unwrap().to_string();
    assert_eq!(replay_id, format!("{round_id}#v2"));
    assert!(!has_key(&room_info(s.gm).await, "seatPicks"));
    submit(&mut hal, json!({"type": "show-submit-answer", "roundId": replay_id, "choiceId": "c1"})).await;
    assert_open_round_private(&s, &mut tv, 1).await;
    gm.send(json!({"type": "show-reveal"})).await;
    let again = tv.show_where(|s| s["step"] == "goal_guess_reveal" && s["prompt"]["roundId"] == replay_id.as_str()).await;
    assert_eq!(again["revealData"]["seatPicks"], json!({"grandpa-hal": {"kind": "choice", "choiceId": "c1"}}));
    rose.drain();
    hal.drain();
    cousin.drain();
}

// --- D-24 round timer & auto-reveal -------------------------------------------

fn timers(round_ms: u64, all_in_ms: u64) -> TimerConfig {
    // D-29 auto-advance off: these D-24 tests inspect the reveal at leisure.
    TimerConfig { choice_ms: round_ms, text_ms: round_ms, all_in_delay_ms: all_in_ms, auto_advance_ms: 0, ..TimerConfig::default() }
}

fn is_reveal(show: &Value) -> bool {
    matches!(show["step"].as_str(), Some("reveal" | "unfrozen_reveal" | "goal_guess_reveal"))
}

/// Countdowns exist on open quiz rounds only: never on intros, reveals,
/// Act 4 co-op, the Goal Bingo spotlight or the Finale; write-ins get 60s.
#[tokio::test]
async fn round_timer_runs_only_on_open_rounds() {
    let s = server_with(TimerConfig::default()).await;
    add_prompt(&s, "grandpa-hal").await;
    write_bingo(&s);
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    gm.send(json!({"type": "show-start"})).await;
    let mut show = tv.show_where(|s| s["phase"] == "act1_receipts").await;
    let mut seen_open = 0;
    for _ in 0..200 {
        if show["phase"] == "lobby" {
            break;
        }
        // DER-76: a Family Feud board is host-paced, so it never carries a countdown.
        let open = show["sentence"].is_null() && matches!(show["step"].as_str(), Some("prompt" | "frozen" | "vote" | "goal_guess")) && !matches!(show["prompt"]["kind"].as_str(), Some("family_feud" | "personal_jeopardy"));
        let t = &show["roundTimer"];
        if open {
            seen_open += 1;
            let want = if show["prompt"]["allowText"] == true { 60_000 } else { 45_000 };
            assert_eq!(t["totalMs"], want, "{show}");
            assert!(t["remainingMs"].as_u64().unwrap() <= want && t["remainingMs"].as_u64().unwrap() > want - 5_000, "{t}");
            assert_eq!(t["paused"], false);
            assert!(t.get("allIn").is_none());
        } else {
            assert!(t.is_null(), "untimed step {} {} carries a timer: {show}", show["phase"], show["step"]);
        }
        let v = show["version"].as_u64().unwrap();
        gm.send(json!({"type": "show-next", "expectVersion": v})).await;
        show = tv.show_where(|s| s["version"].as_u64() > Some(v)).await;
    }
    assert!(seen_open >= 5, "only {seen_open} open rounds");
    assert_eq!(show["phase"], "lobby");
    // A late joiner reads the live countdown, not the opening value.
    let open = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let info = room_info(s.gm).await["showState"]["roundTimer"].clone();
    let left = info["remainingMs"].as_u64().unwrap();
    assert!(left <= open["roundTimer"]["remainingMs"].as_u64().unwrap() - 250, "late joiner got a stale countdown {info}");
    tv.drain();
}

/// The last connected seat answers -> "Everyone's in!" (`allIn`) -> the
/// server reveals by itself through the `show-reveal` path (one version bump,
/// `seatPicks` filled, the GM never clicked).
#[tokio::test]
async fn all_in_auto_reveals_after_the_beat() {
    let s = server_with(timers(60_000, 150)).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut p1 = seated(s.gm, "grandma-rose").await;
    let mut p2 = seated(s.gm, "grandpa-hal").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    let v = open["version"].as_u64().unwrap();
    submit(&mut p1, json!({"type": "show-submit-answer", "roundId": open["prompt"]["roundId"], "choiceId": choice_id(&open, 0)})).await;
    let one = tv.show_where(|s| s["answeredSeatIds"].as_array().is_some_and(|a| a.len() == 1)).await;
    assert!(one["roundTimer"].get("allIn").is_none(), "one of two answered is not all in");
    submit(&mut p2, json!({"type": "show-submit-answer", "roundId": open["prompt"]["roundId"], "choiceId": choice_id(&open, 1)})).await;
    let beat = tv.show_where(|s| s["roundTimer"]["allIn"] == true).await;
    assert_eq!(beat["version"].as_u64(), Some(v), "the all-in beat is player-driven: no version bump");
    assert_eq!(beat["step"], "vote");
    let revealed = tv.show_where(is_reveal).await;
    assert_eq!(revealed["version"].as_u64(), Some(v + 1));
    assert!(revealed["roundTimer"].is_null());
    let picks = revealed["revealData"]["seatPicks"].as_object().unwrap();
    assert_eq!(picks.len(), 2, "{picks:?}");
    // A GM click queued against the open round is now stale, not a second reveal.
    gm.send(json!({"type": "show-reveal", "expectVersion": v})).await;
    assert_eq!(gm.recv_type("error").await["code"], "stale_version");
    tv.drain();
}

/// The last UNANSWERED player walking away also counts as everyone in.
#[tokio::test]
async fn last_unanswered_disconnect_triggers_all_in() {
    let s = server_with(timers(60_000, 100)).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut p1 = seated(s.gm, "grandma-rose").await;
    let mut p2 = seated(s.gm, "grandpa-hal").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act1_receipts").await;
    submit(&mut p1, json!({"type": "show-submit-answer", "roundId": open["prompt"]["roundId"], "choiceId": choice_id(&open, 0)})).await;
    tv.show_where(|s| s["answeredSeatIds"].as_array().is_some_and(|a| a.len() == 1)).await;
    p2.sink.close().await.unwrap();
    tv.show_where(|s| s["roundTimer"]["allIn"] == true).await;
    let revealed = tv.show_where(is_reveal).await;
    assert_eq!(revealed["revealData"]["seatPicks"].as_object().unwrap().len(), 1);
}

/// Nobody answers: the countdown hits 0 and the round reveals itself.
#[tokio::test]
async fn timer_expiry_auto_reveals() {
    let s = server_with(timers(400, 60_000)).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let _p1 = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act5_wrapped_bingo").await;
    assert_eq!(open["step"], "goal_guess");
    assert_eq!(open["roundTimer"]["totalMs"], 400);
    let revealed = tv.show_where(is_reveal).await;
    assert_eq!(revealed["step"], "goal_guess_reveal");
    assert_eq!(revealed["version"].as_u64(), Some(open["version"].as_u64().unwrap() + 1));
    assert!(revealed["revealData"]["seatPicks"].as_object().unwrap().is_empty());
}

/// Pause freezes the countdown exactly; resume continues from it; +15s adds
/// time (and raises `totalMs`); a stale `expectVersion` changes nothing;
/// pausing blocks the all-in beat until the GM resumes.
#[tokio::test]
async fn gm_pause_resume_and_extend() {
    let s = server_with(timers(30_000, 100)).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut p1 = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    let v = open["version"].as_u64().unwrap();

    // Hold without a version is not a command (it could land on a later step).
    gm.send(json!({"type": "show-timer-pause", "paused": true})).await;
    assert_eq!(gm.recv_type("error").await["code"], "invalid_message");
    assert_eq!(room_info(s.gm).await["showState"]["version"].as_u64(), Some(v), "an unversioned Hold changed the show");

    gm.send(json!({"type": "show-timer-pause", "paused": true, "expectVersion": v})).await;
    let paused = tv.show_where(|s| s["roundTimer"]["paused"] == true).await;
    assert_eq!(paused["version"].as_u64(), Some(v + 1));
    let frozen = paused["roundTimer"]["remainingMs"].as_u64().unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(room_info(s.gm).await["showState"]["roundTimer"]["remainingMs"].as_u64(), Some(frozen), "paused clock moved");
    // A double-tap of Pause (same stale version) is refused.
    gm.send(json!({"type": "show-timer-pause", "paused": true, "expectVersion": v})).await;
    assert_eq!(gm.recv_type("error").await["code"], "stale_version");

    // Answering while paused never starts the beat.
    submit(&mut p1, json!({"type": "show-submit-answer", "roundId": open["prompt"]["roundId"], "choiceId": choice_id(&open, 0)})).await;
    let answered = tv.show_where(|s| s["answeredSeatIds"].as_array().is_some_and(|a| a.len() == 1)).await;
    assert!(answered["roundTimer"].get("allIn").is_none());

    gm.send(json!({"type": "show-timer-extend", "addMs": 15_000, "expectVersion": v + 1})).await;
    let ext = tv.show_where(|s| s["version"].as_u64() == Some(v + 2)).await;
    assert_eq!(ext["roundTimer"]["remainingMs"].as_u64(), Some(frozen + 15_000));
    assert_eq!(ext["roundTimer"]["totalMs"].as_u64(), Some(30_000.max(frozen + 15_000)));
    assert_eq!(ext["roundTimer"]["paused"], true);

    // Resume: everyone already answered -> straight into the beat -> reveal.
    gm.send(json!({"type": "show-timer-pause", "paused": false, "expectVersion": v + 2})).await;
    let resumed = tv.show_where(|s| s["version"].as_u64() == Some(v + 3)).await;
    assert_eq!(resumed["roundTimer"]["paused"], false);
    assert_eq!(resumed["roundTimer"]["allIn"], true);
    let revealed = tv.show_where(is_reveal).await;
    assert_eq!(revealed["version"].as_u64(), Some(v + 4));
    // No countdown to pause any more.
    gm.send(json!({"type": "show-timer-pause", "paused": true, "expectVersion": v + 4})).await;
    assert_eq!(gm.recv_type("error").await["code"], "wrong_step");
    tv.drain();
}

/// A waker armed for an earlier round never reveals a later one: the GM
/// reveals round 1 by hand and opens round 2 just before round 1's deadline.
#[tokio::test]
async fn stale_timers_never_fire() {
    let s = server_with(timers(600, 60_000)).await;
    add_prompt(&s, "grandpa-hal").await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let r1 = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    let opened = std::time::Instant::now();
    let v = r1["version"].as_u64().unwrap();
    tokio::time::sleep(Duration::from_millis(350)).await;
    gm.send(json!({"type": "show-reveal", "expectVersion": v})).await;
    tv.show_where(|s| s["version"].as_u64() == Some(v + 1)).await;
    gm.send(json!({"type": "show-next", "expectVersion": v + 1})).await;
    let r2 = tv.show_where(|s| s["version"].as_u64() == Some(v + 2)).await;
    assert_eq!(r2["step"], "vote");
    assert_eq!(r2["roundTimer"]["totalMs"], 600);
    // Past round 1's deadline, round 2 is still open at the same version.
    tokio::time::sleep(Duration::from_millis(650u64.saturating_sub(opened.elapsed().as_millis() as u64))).await;
    assert!(opened.elapsed() >= Duration::from_millis(600));
    let mid = room_info(s.gm).await["showState"].clone();
    if opened.elapsed() < Duration::from_millis(900) {
        assert_eq!((mid["step"].as_str(), mid["version"].as_u64()), (Some("vote"), Some(v + 2)), "round 1's timer revealed round 2");
    }
    // Round 2's own deadline still fires, exactly once.
    let revealed = tv.show_where(is_reveal).await;
    assert_eq!(revealed["version"].as_u64(), Some(v + 3));
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(room_info(s.gm).await["showState"]["version"].as_u64(), Some(v + 3));
}

/// Swaps in a lobby whose clock only moves through `lobby::advance_clock`.
async fn manual_clock(s: &Server) {
    *s.state.lobby.state.lock().await = LobbyState::with_show_seed(7).with_manual_clock(1_000_000);
}

async fn step_of(s: &Server) -> (String, u64) {
    let show = room_info(s.gm).await["showState"].clone();
    (show["step"].as_str().unwrap().to_owned(), show["version"].as_u64().unwrap())
}

/// Codex #1: 45s round, 15s in, `+15s` (30s -> 45s, the old total): every
/// screen gets the new deadline, and the old one no longer reveals.
#[tokio::test]
async fn extend_broadcasts_the_new_deadline_even_when_it_equals_the_total() {
    let s = server_with(TimerConfig::default()).await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let _rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    let (v, total) = (open["version"].as_u64().unwrap(), open["roundTimer"]["totalMs"].as_u64().unwrap());
    assert_eq!(total, 45_000);
    assert_eq!(advance_clock(&s.state, 15_000).await, Outcome::Unchanged);
    gm.send(json!({"type": "show-timer-extend", "addMs": 15_000, "expectVersion": v})).await;
    let ext = tv.show_where(|s| s["version"].as_u64() == Some(v + 1)).await;
    assert_eq!((ext["roundTimer"]["remainingMs"].as_u64(), ext["roundTimer"]["totalMs"].as_u64()), (Some(45_000), Some(45_000)), "{ext}");
    // The old deadline (30s from now) passes without a reveal...
    assert_eq!(advance_clock(&s.state, 30_000).await, Outcome::Unchanged);
    assert_eq!(step_of(&s).await, ("vote".to_owned(), v + 1));
    // ...the new one reveals.
    assert_eq!(advance_clock(&s.state, 15_000).await, Outcome::Changed);
    assert_eq!(tv.show_where(is_reveal).await["version"].as_u64(), Some(v + 2));
    tv.drain();
}

/// Codex #3 + #4: the last answer with 200ms left still gets the full
/// "ALL IN!" beat; the GM can Pause it (held until Resume) or `+15s` it
/// (beat cancelled, time added).
#[tokio::test]
async fn gm_holds_or_extends_the_all_in_beat() {
    let s = server_with(TimerConfig::default()).await;
    manual_clock(&s).await;
    add_prompt(&s, "grandpa-hal").await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    let v = open["version"].as_u64().unwrap();

    // 200ms left when the last answer lands.
    advance_clock(&s.state, 44_800).await;
    submit(&mut rose, json!({"type": "show-submit-answer", "roundId": open["prompt"]["roundId"], "choiceId": choice_id(&open, 0)})).await;
    let beat = tv.show_where(|s| s["roundTimer"]["allIn"] == true).await;
    assert!(beat["roundTimer"]["remainingMs"].as_u64().unwrap() >= 1_500, "{beat}");
    assert_eq!(advance_clock(&s.state, 200).await, Outcome::Unchanged, "revealed at the old deadline, cutting the beat");
    assert_eq!(step_of(&s).await, ("vote".to_owned(), v));

    // Pause holds the reveal indefinitely; Resume replays the beat.
    gm.send(json!({"type": "show-timer-pause", "paused": true, "expectVersion": v})).await;
    let held = tv.show_where(|s| s["version"].as_u64() == Some(v + 1)).await;
    assert_eq!(held["roundTimer"]["paused"], true);
    assert!(held["roundTimer"].get("allIn").is_none());
    assert_eq!(advance_clock(&s.state, 600_000).await, Outcome::Unchanged);
    assert_eq!(step_of(&s).await, ("vote".to_owned(), v + 1));
    gm.send(json!({"type": "show-timer-pause", "paused": false, "expectVersion": v + 1})).await;
    assert_eq!(tv.show_where(|s| s["version"].as_u64() == Some(v + 2)).await["roundTimer"]["allIn"], true);
    assert_eq!(advance_clock(&s.state, 1_499).await, Outcome::Unchanged);
    assert_eq!(advance_clock(&s.state, 1).await, Outcome::Changed);
    assert_eq!(tv.show_where(is_reveal).await["version"].as_u64(), Some(v + 3));

    // Next round: `+15s` during the beat cancels it and adds the time.
    gm.send(json!({"type": "show-next", "expectVersion": v + 3})).await;
    let r2 = tv.show_where(|s| s["version"].as_u64() == Some(v + 4)).await;
    assert_eq!(r2["step"], "vote");
    submit(&mut rose, json!({"type": "show-submit-answer", "roundId": r2["prompt"]["roundId"], "choiceId": choice_id(&r2, 0)})).await;
    let beat = tv.show_where(|s| s["roundTimer"]["allIn"] == true).await;
    let left = beat["roundTimer"]["remainingMs"].as_u64().unwrap();
    gm.send(json!({"type": "show-timer-extend", "addMs": 15_000, "expectVersion": v + 4})).await;
    let ext = tv.show_where(|s| s["version"].as_u64() == Some(v + 5)).await;
    assert!(ext["roundTimer"].get("allIn").is_none(), "{ext}");
    assert_eq!(ext["roundTimer"]["remainingMs"].as_u64(), Some(left + 15_000));
    assert_eq!(advance_clock(&s.state, 1_500).await, Outcome::Unchanged, "the cancelled beat still revealed");
    assert_eq!(step_of(&s).await, ("vote".to_owned(), v + 5));
    assert_eq!(advance_clock(&s.state, left + 15_000 - 1_500).await, Outcome::Changed);
    assert_eq!(tv.show_where(is_reveal).await["version"].as_u64(), Some(v + 6));
    tv.drain();
}

// --- D-30 / #112: Mission Control sync squads, vault auto-launch, Hot Seat live picks ---

fn list<'a>(show: &'a Value, key: &str) -> &'a [Value] {
    show["coopState"][key].as_array().map_or(&[], Vec::as_slice)
}

/// Opens Act 4 stage 1; returns the TV's first Mission Control frame.
async fn open_mission_control(gm: &mut Client, tv: &mut Client) -> Value {
    gm.send(json!({"type": "show-jump-act", "phase": "act4_save_2026"})).await;
    let intro = tv.show_where(|s| s["phase"] == "act4_save_2026" && s["step"] == "intro").await;
    gm.send(json!({"type": "show-next", "expectVersion": intro["version"]})).await;
    tv.show_where(|s| s["step"] == "stage1_switchboard").await
}

/// PR #61 re-check 3 P2: the same GM clicks after a restart on the same data
/// dir reach the same `version`, but never the same `missionVisit`, so a
/// phone or bot still holding the old visit's `o1` cannot mistake the new one.
#[tokio::test]
async fn d30_mission_visit_never_repeats_across_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let mut seen = Vec::new();
    for boot_no in 0..2 {
        let s = boot(dir.path(), TimerConfig { all_in_delay_ms: 600_000, auto_advance_ms: 0, ..TimerConfig::default() }, boot_no == 0, None).await;
        let mut tv = Client::connect(s.gm, "/ws/room").await;
        let mut gm = Client::connect(s.gm, "/ws/gm").await;
        let board = open_mission_control(&mut gm, &mut tv).await;
        seen.push((board["version"].as_u64().unwrap(), board["coopState"]["missionVisit"].as_u64().unwrap()));
        tv.drain();
        drop((tv, gm, s));
    }
    assert_eq!(seen[0].0, seen[1].0, "the same clicks reach the same version: {seen:?}");
    assert_ne!(seen[0].1, seen[1].1, "missionVisit repeated across the restart: {seen:?}");
}

/// PR #61 re-check 4 P3: a refused squad press's error names the visit the
/// move was made in, so a phone can drop one about a visit that is over even
/// when it lands before the reopened stage's frame; an error about the visit
/// on screen carries that visit, and errors on other commands carry none.
#[tokio::test]
async fn d30_switchboard_errors_name_the_visit_of_the_move() {
    let s = server().await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    open_mission_control(&mut gm, &mut tv).await;
    let first = rose.show_where(|s| s["step"] == "stage1_switchboard").await;
    let old = first["coopState"]["missionVisit"].as_u64().unwrap();
    let squad = list(&first, "orders")[0]["id"].clone();
    // The GM reopens Mission Control: a late move from the first visit.
    let board = open_mission_control(&mut gm, &mut tv).await;
    let now = board["coopState"]["missionVisit"].as_u64().unwrap();
    assert_ne!(old, now);
    rose.send(json!({"type": "show-coop-input", "stage": "switchboard", "controlId": squad, "value": true, "missionVisit": old, "attempt": 1})).await;
    let e = rose.recv_type("error").await;
    assert_eq!((e["code"].as_str(), e["missionVisit"].as_u64()), (Some("stale_round"), Some(old)), "{e}");
    // A bad move in the visit on screen still names that visit.
    rose.send(json!({"type": "show-coop-input", "stage": "switchboard", "controlId": squad, "value": false, "missionVisit": now, "attempt": 1})).await;
    let e = rose.recv_type("error").await;
    assert_eq!((e["code"].as_str(), e["missionVisit"].as_u64()), (Some("invalid_input"), Some(now)), "{e}");
    // Other refusals carry no visit at all.
    rose.send(json!({"type": "show-submit-answer", "roundId": "r1-a1-0", "choiceId": "c0"})).await;
    let e = rose.recv_type("error").await;
    assert!(e.get("missionVisit").is_none(), "{e}");
    rose.drain();
    tv.drain();
}

/// #112: two phones fill the tank only by pressing together. Every screen
/// sees the same squad (no per-phone secrets), each success is one chunk of
/// fuel and a fresh squad after the cheer, and a full tank opens the vault
/// after the beat with no GM click.
#[tokio::test]
async fn d112_two_phones_sync_up_and_fill_the_tank_hands_free() {
    let s = server_with(TimerConfig::default()).await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let ids = ["grandma-rose", "grandpa-hal"];
    let mut phones = [seated(s.gm, ids[0]).await, seated(s.gm, ids[1]).await];
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let mut board = open_mission_control(&mut gm, &mut tv).await;
    let v0 = board["version"].as_u64().unwrap();
    assert_eq!((board["coopState"]["fuel"].as_u64(), board["coopState"]["fuelTarget"].as_u64()), (Some(0), Some(100)));
    let to_fill = board["coopState"]["tasksToFill"].as_u64().unwrap();
    let mut last_id = Value::Null;
    for done in 1..=to_fill {
        let q = list(&board, "orders").iter().find(|q| q["phase"] == "open").cloned().unwrap_or_else(|| panic!("an open squad: {board}"));
        assert_ne!(q["id"], last_id, "a fresh squad after every success");
        let mut who: Vec<_> = q["members"].as_array().unwrap().iter().map(|m| m["seatId"].as_str().unwrap().to_owned()).collect();
        who.sort();
        assert_eq!(who, ["grandma-rose", "grandpa-hal"], "two phones: one squad of both");
        for p in &mut phones {
            let mine = p.show_where(|s| list(s, "orders").iter().any(|x| x["id"] == q["id"])).await;
            assert_eq!(mine["coopState"]["orders"], board["coopState"]["orders"], "phones see what the TV sees");
            p.send(json!({"type": "show-coop-input", "stage": "switchboard", "controlId": q["id"], "value": true, "missionVisit": mine["coopState"]["missionVisit"], "attempt": q["attempt"]})).await;
        }
        let f = tv.show_where(|s| s["coopState"]["tasksDone"].as_u64() == Some(done)).await;
        assert_eq!(f["version"].as_u64(), Some(v0), "player input never moves the show");
        assert_eq!(f["coopState"]["tasksMissed"].as_u64(), Some(0));
        last_id = q["id"].clone();
        board = f;
        if done < to_fill {
            assert_eq!(advance_clock(&s.state, 1_500).await, Outcome::Changed, "the cheer ends");
            board = tv.show_where(|s| list(s, "orders").iter().any(|x| x["phase"] == "open" && x["id"] != last_id)).await;
        }
    }
    let beat = board;
    assert_eq!((beat["coopState"]["tank"].as_str(), beat["coopState"]["advancing"].as_bool()), (Some("full"), Some(true)), "a full tank starts the beat");
    assert_eq!(beat["coopState"]["fuel"].as_u64(), Some(100));
    assert_eq!(advance_clock(&s.state, 1_199).await, Outcome::Unchanged);
    assert_eq!(advance_clock(&s.state, 1).await, Outcome::Changed);
    let vault = tv.show_where(|s| s["step"] == "stage2_vault_launch").await;
    assert_eq!(vault["version"].as_u64(), Some(v0 + 1), "one version-guarded advance");
    assert_eq!(vault["coopState"]["switchboardForced"], false);
    let target = vault["coopState"]["vaultTarget"].as_u64().unwrap();
    for _ in 0..target {
        phones[0].send(json!({"type": "show-coop-input", "stage": "vault", "controlId": "mash", "value": true})).await;
    }
    tv.show_where(|s| s["coopState"]["vaultCharged"] == true && s["coopState"]["advancing"] == true).await;
    assert_eq!(advance_clock(&s.state, 1_200).await, Outcome::Changed);
    let launched = tv.show_where(|s| s["step"] == "launched").await;
    assert_eq!(launched["version"].as_u64(), Some(v0 + 2));
    assert_eq!((launched["coopState"]["launched"].as_bool(), launched["coopState"]["launchForced"].as_bool()), (Some(true), Some(false)));
    tv.drain();
    for p in &mut phones {
        p.drain();
    }
}

/// #112: a phone that joins mid-mission is dealt into the next squad with no
/// clock tick, and a reconnecting GM's cues name the squad on screen.
#[tokio::test]
async fn d112_a_joining_phone_is_dealt_in_and_gm_cues_name_the_squads() {
    let s = server_with(TimerConfig::default()).await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let board = open_mission_control(&mut gm, &mut tv).await;
    let solo = list(&board, "orders")[0].clone();
    assert_eq!(solo["members"].as_array().map(Vec::len), Some(1), "alone: a squad of one: {board}");
    rose.send(json!({"type": "show-coop-input", "stage": "switchboard", "controlId": solo["id"], "value": true, "missionVisit": board["coopState"]["missionVisit"], "attempt": 1})).await;
    tv.show_where(|s| s["coopState"]["tasksDone"].as_u64() == Some(1)).await;
    let mut hal = seated(s.gm, "grandpa-hal").await;
    let both = tv.show_where(|s| s["coopState"]["waitingOn"].as_array().is_some_and(|w| w.iter().any(|x| x["seatId"] == "grandpa-hal"))).await;
    assert_eq!(both["coopState"]["tasksDone"].as_u64(), Some(1));
    assert_eq!(advance_clock(&s.state, 1_500).await, Outcome::Changed, "the cheer ends");
    let next = tv.show_where(|s| list(s, "orders").iter().any(|q| q["phase"] == "open" && q["id"] != solo["id"])).await;
    let q = list(&next, "orders").iter().find(|q| q["phase"] == "open").unwrap().clone();
    assert!(q["members"].as_array().unwrap().iter().any(|m| m["seatId"] == "grandpa-hal"), "Hal is dealt in: {q}");
    let mut gm2 = Client::connect(s.gm, "/ws/gm").await;
    let cues = gm2.recv_type("show-host-cues").await;
    assert!(cues["cues"]["note"].as_str().is_some_and(|n| n.to_ascii_lowercase().contains("pops")), "{cues}");
    tv.drain();
    hal.drain();
    rose.drain();
    gm.drain();
    gm2.drain();
}

/// Fix round 1 (P3): the host kicking a seat that has not played yet
/// releases Mission Control at once: a kick is not a dropped phone, so no
/// 20 s seat grace holds the tank. What the crew already filled stays.
#[tokio::test]
async fn a_kicked_seat_stops_holding_mission_control_at_once() {
    let s = server_with(TimerConfig::default()).await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let board = open_mission_control(&mut gm, &mut tv).await;
    let solo = list(&board, "orders")[0].clone();
    rose.send(json!({"type": "show-coop-input", "stage": "switchboard", "controlId": solo["id"], "value": true, "missionVisit": board["coopState"]["missionVisit"], "attempt": 1})).await;
    tv.show_where(|s| s["coopState"]["tasksDone"].as_u64() == Some(1)).await;
    let mut hal = seated(s.gm, "grandpa-hal").await;
    let waits_on_hal = |s: &Value| s["coopState"]["waitingOn"].as_array().is_some_and(|w| w.iter().any(|x| x["seatId"] == "grandpa-hal"));
    tv.show_where(waits_on_hal).await;
    let info = room_info(s.gm).await;
    let occupant = info["players"].as_array().unwrap().iter().find(|p| p["memberId"] == "grandpa-hal").unwrap()["occupant"].clone();
    gm.send(json!({"type": "kick-player", "memberId": "grandpa-hal", "occupant": occupant, "expectVersion": info["roomVersion"]})).await;
    hal.recv_type("kicked").await;
    // No clock moves: the release comes with the kick, not the seat grace.
    let after = tv.show_where(|s| !waits_on_hal(s)).await;
    assert_eq!(after["coopState"]["tasksDone"].as_u64(), Some(1), "the crew's work stays");
    assert_ne!(after["coopState"]["tank"], "held", "{after}");
    tv.drain();
    rose.drain();
    gm.drain();
}

/// PR #61 re-check P2: `seated` keeps a `show-state` that beats
/// `seat-assigned` (the hand-off test hung when it dropped one). Pinned
/// without relying on the race: in the lobby a join sends no new
/// `show-state`, so a frame received before the seat is the only copy.
#[tokio::test]
async fn seated_keeps_frames_that_arrive_before_seat_assigned() {
    let s = server_with(TimerConfig::default()).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    // Hal's phone is open (not seated yet) when the GM flips auto-advance.
    let mut hal = Client::connect(s.gm, "/ws/room").await;
    gm.send(json!({"type": "show-set-auto-advance", "enabled": false})).await;
    tv.show_where(|s| s["autoAdvance"] == false).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    join_seat(&mut hal, "grandpa-hal").await;
    hal.show_where(|s| s["autoAdvance"] == false).await;
    tv.drain();
    hal.drain();
}

/// PR #61 re-check P2 (#112): Rose has pressed and Hal's socket closes 1ms
/// before their window ends. The drop vacates his seat and settles Mission
/// Control in ONE critical section, so a deadline tick that runs while
/// `disconnect` still waits for the roster (held here via the store lock)
/// finds the squad dissolved, never a miss charged to an empty seat.
#[tokio::test]
async fn d30_a_drop_just_before_the_window_ends_is_never_a_miss_even_if_a_tick_lands_mid_disconnect() {
    let s = server_with(TimerConfig::default()).await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let hal = seated(s.gm, "grandpa-hal").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let board = open_mission_control(&mut gm, &mut tv).await;
    let q = list(&board, "orders")[0].clone();
    assert_eq!(q["members"].as_array().map(Vec::len), Some(2), "{board}");
    rose.send(json!({"type": "show-coop-input", "stage": "switchboard", "controlId": q["id"], "value": true, "missionVisit": board["coopState"]["missionVisit"], "attempt": 1})).await;
    tv.show_where(|s| list(s, "orders").iter().any(|x| x["windowLeftMs"].is_u64())).await;
    let window = q["windowMs"].as_u64().unwrap();
    advance_clock(&s.state, window - 1).await;
    let store = s.state.store.lock().await;
    let mut hal = hal;
    hal.sink.close().await.unwrap();
    drop(hal);
    // Wait until the drop has vacated Hal's seat (it then blocks on the roster).
    let vacated = async {
        loop {
            let own = ownership(&s.state).await;
            if own.seats.iter().any(|(id, conn)| id == "grandpa-hal" && conn.is_none()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(5), vacated).await.expect("Hal's seat was never vacated");
    // The deadline tick runs in the gap.
    advance_clock(&s.state, 2).await;
    drop(store);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let coop = room_info(s.gm).await["showState"]["coopState"].clone();
    assert_eq!(coop["tasksMissed"].as_u64(), Some(0), "a phone that left before the window ended cost a miss: {coop}");
    assert!(list(&json!({"coopState": coop.clone()}), "orders").iter().all(|x| x["id"] != q["id"]), "the broken squad is gone: {coop}");
    tv.drain();
    rose.drain();
    gm.drain();
}

/// Hot Seat: every pick (and change) is broadcast as `livePicks` at once.
#[tokio::test]
async fn hot_seat_picks_are_live_while_the_vote_is_open() {
    let s = server().await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut p1 = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    assert_eq!(open["livePicks"], json!({}));
    let rid = open["prompt"]["roundId"].clone();
    let choices: Vec<String> = open["prompt"]["choices"].as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap().to_string()).collect();
    p1.send(json!({"type": "show-submit-answer", "roundId": rid, "choiceId": choices[0]})).await;
    let live = tv.show_where(|s| s["livePicks"]["grandma-rose"]["choiceId"] == choices[0].as_str()).await;
    assert_eq!(live["livePicks"]["grandma-rose"]["kind"], "choice");
    p1.send(json!({"type": "show-submit-answer", "roundId": rid, "choiceId": choices[1]})).await;
    tv.show_where(|s| s["livePicks"]["grandma-rose"]["choiceId"] == choices[1].as_str()).await;
    gm.send(json!({"type": "show-reveal"})).await;
    let reveal = tv.show_where(|s| s["step"] == "reveal").await;
    assert!(reveal.get("livePicks").is_none());
    p1.drain();
}

// --- D-29: hands-free post-reveal auto-advance --------------------------------

/// Reveals the open Act 3 round by hand; returns the revealed public show.
async fn reveal_by_hand(gm: &mut Client, tv: &mut Client, open: &Value) -> Value {
    gm.send(json!({"type": "show-reveal", "expectVersion": open["version"]})).await;
    tv.show_where(is_reveal).await
}

/// `RR_REVEAL_ADVANCE_MS` after a scored reveal the server runs the very same
/// `show-next` by itself: one version bump, the next round opens.
#[tokio::test]
async fn reveal_auto_advances_after_the_configured_delay() {
    let s = server_with(TimerConfig { auto_advance_ms: 7_000, ..TimerConfig::default() }).await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let _rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    assert_eq!(open["autoAdvance"], true, "on by default");
    assert!(open["advanceTimer"].is_null(), "no advance countdown while answers are open");
    let revealed = reveal_by_hand(&mut gm, &mut tv, &open).await;
    let v = revealed["version"].as_u64().unwrap();
    assert_eq!(revealed["advanceTimer"], json!({"totalMs": 7_000, "remainingMs": 7_000, "paused": false}));
    assert_eq!(advance_clock(&s.state, 6_999).await, Outcome::Unchanged);
    assert_eq!(room_info(s.gm).await["showState"]["advanceTimer"]["remainingMs"], 1, "late joiners read the live countdown");
    assert_eq!(advance_clock(&s.state, 1).await, Outcome::Changed);
    let next = tv.show_where(|s| s["version"].as_u64() == Some(v + 1)).await;
    assert_eq!(next["step"], "vote");
    assert_ne!(next["prompt"]["roundId"], revealed["prompt"]["roundId"]);
    assert!(next["advanceTimer"].is_null() && next["roundTimer"].is_object(), "{next}");
    tv.drain();
}

/// `show-timer-pause` holds the reveal (the family laughs longer); Resume
/// picks up where it left off. The room-wide pause holds it too.
#[tokio::test]
async fn paused_reveal_never_auto_advances() {
    let s = server_with(TimerConfig { auto_advance_ms: 7_000, ..TimerConfig::default() }).await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let _rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act1_receipts").await;
    let revealed = reveal_by_hand(&mut gm, &mut tv, &open).await;
    let v = revealed["version"].as_u64().unwrap();
    advance_clock(&s.state, 2_000).await;
    gm.send(json!({"type": "show-timer-pause", "paused": true, "expectVersion": v})).await;
    let held = tv.show_where(|s| s["version"].as_u64() == Some(v + 1)).await;
    assert_eq!(held["advanceTimer"], json!({"totalMs": 7_000, "remainingMs": 5_000, "paused": true}));
    assert_eq!(advance_clock(&s.state, 600_000).await, Outcome::Unchanged);
    assert_eq!(step_of(&s).await, ("reveal".to_owned(), v + 1));
    gm.send(json!({"type": "show-timer-pause", "paused": false, "expectVersion": v + 1})).await;
    tv.show_where(|s| s["version"].as_u64() == Some(v + 2)).await;
    // Room-wide pause (`set-paused`) holds it as well.
    gm.send(json!({"type": "set-paused", "paused": true})).await;
    assert_eq!(tv.show_where(|s| s["version"].as_u64() == Some(v + 3)).await["advanceTimer"]["paused"], true);
    assert_eq!(advance_clock(&s.state, 600_000).await, Outcome::Unchanged);
    gm.send(json!({"type": "set-paused", "paused": false})).await;
    tv.show_where(|s| s["version"].as_u64() == Some(v + 4)).await;
    assert_eq!(advance_clock(&s.state, 4_999).await, Outcome::Unchanged);
    assert_eq!(advance_clock(&s.state, 1).await, Outcome::Changed);
    assert_ne!(step_of(&s).await.0, "reveal");
    tv.drain();
}

/// A manual Next beats the countdown and the old waker can never skip a
/// second round; the GM's click that lost the race is `stale_version`.
#[tokio::test]
async fn manual_next_cancels_the_auto_advance_without_double_skipping() {
    let s = server_with(TimerConfig { auto_advance_ms: 300, ..TimerConfig::default() }).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let _rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    let revealed = reveal_by_hand(&mut gm, &mut tv, &open).await;
    let v = revealed["version"].as_u64().unwrap();
    gm.send(json!({"type": "show-next", "expectVersion": v})).await;
    let manual = tv.show_where(|s| s["version"].as_u64() == Some(v + 1)).await;
    assert_eq!(manual["step"], "vote");
    // Well past the old deadline: nothing else moved (the round stays open).
    tokio::time::sleep(Duration::from_millis(800)).await;
    let (step, version) = step_of(&s).await;
    assert_eq!((step.as_str(), version), ("vote", v + 1), "the reveal waker double-skipped");
    // Now let the server win: reveal, wait for the auto Next, then a late click is stale.
    gm.send(json!({"type": "show-reveal", "expectVersion": v + 1})).await;
    let r2 = tv.show_where(|s| s["version"].as_u64() == Some(v + 2)).await;
    assert!(is_reveal(&r2));
    let auto = tv.show_where(|s| s["version"].as_u64() == Some(v + 3)).await;
    assert!(!is_reveal(&auto), "{auto}");
    gm.send(json!({"type": "show-next", "expectVersion": v + 2})).await;
    assert_eq!(gm.recv_type("error").await["code"], "stale_version");
    assert_eq!(step_of(&s).await.1, v + 3);
    tv.drain();
}

/// The GM's Auto-advance toggle (on `/ws/gm` only) suppresses the countdown;
/// `/ws/room` can never flip it.
#[tokio::test]
async fn disabling_auto_advance_suppresses_it_and_the_room_cannot_toggle_it() {
    let s = server_with(TimerConfig { auto_advance_ms: 7_000, ..TimerConfig::default() }).await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    rose.send(json!({"type": "show-set-auto-advance", "enabled": false})).await;
    assert_eq!(rose.recv_type("error").await["code"], "invalid_message");
    assert_eq!(room_info(s.gm).await["showState"]["autoAdvance"], true, "a phone flipped the GM toggle");
    let v = open["version"].as_u64().unwrap();
    gm.send(json!({"type": "show-set-auto-advance", "enabled": false})).await;
    let off = tv.show_where(|s| s["version"].as_u64() == Some(v + 1)).await;
    assert_eq!(off["autoAdvance"], false);
    gm.send(json!({"type": "show-reveal", "expectVersion": v + 1})).await;
    let revealed = tv.show_where(is_reveal).await;
    assert!(revealed["advanceTimer"].is_null(), "{revealed}");
    assert_eq!(advance_clock(&s.state, 600_000).await, Outcome::Unchanged);
    assert_eq!(step_of(&s).await, ("reveal".to_owned(), v + 2));
    // Back on mid-reveal: a fresh countdown starts.
    gm.send(json!({"type": "show-set-auto-advance", "enabled": true})).await;
    let on = tv.show_where(|s| s["version"].as_u64() == Some(v + 3)).await;
    assert_eq!(on["advanceTimer"]["remainingMs"], 7_000);
    assert_eq!(advance_clock(&s.state, 7_000).await, Outcome::Changed);
    tv.drain();
    rose.drain();
}

/// `RR_REVEAL_ADVANCE_MS=0` turns it off entirely: `autoAdvance` reads `false`
/// from the very first frame and the GM toggle cannot switch it back on.
#[tokio::test]
async fn zero_reveal_advance_ms_disables_auto_advance() {
    let s = server_with(TimerConfig { auto_advance_ms: 0, ..TimerConfig::default() }).await;
    manual_clock(&s).await;
    assert_eq!(room_info(s.gm).await["showState"]["autoAdvance"], false, "lobby already reports it off");
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let _rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act5_wrapped_bingo").await;
    assert_eq!(open["autoAdvance"], false);
    gm.send(json!({"type": "show-set-auto-advance", "enabled": true})).await;
    let revealed = reveal_by_hand(&mut gm, &mut tv, &open).await;
    assert_eq!(revealed["step"], "goal_guess_reveal");
    assert_eq!(revealed["autoAdvance"], false, "the toggle re-enabled a disabled auto-advance");
    assert_eq!(revealed["version"].as_u64(), open["version"].as_u64().map(|v| v + 1), "the toggle was a no-op");
    assert!(revealed["advanceTimer"].is_null());
    assert_eq!(advance_clock(&s.state, 600_000).await, Outcome::Unchanged);
    tv.drain();
}

/// A GM `show-next` WITHOUT `expectVersion` that was sent at the reveal but
/// lands just after the auto-advance is `stale_version`: the brand-new round
/// stays open. Once the grace window passes, an unversioned Next works again.
#[tokio::test]
async fn delayed_unversioned_next_after_auto_advance_never_reveals_the_new_round() {
    let s = server_with(TimerConfig { auto_advance_ms: 7_000, ..TimerConfig::default() }).await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let _rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    let revealed = reveal_by_hand(&mut gm, &mut tv, &open).await;
    let v = revealed["version"].as_u64().unwrap();
    assert_eq!(advance_clock(&s.state, 7_000).await, Outcome::Changed);
    let fresh = tv.show_where(|s| s["version"].as_u64() == Some(v + 1)).await;
    assert_eq!(fresh["step"], "vote");
    for late in [json!({"type": "show-next"}), json!({"type": "show-skip"}), json!({"type": "show-reveal"})] {
        gm.send(late.clone()).await;
        assert_eq!(gm.recv_type("error").await["code"], "stale_version", "{late}");
    }
    assert_eq!(step_of(&s).await, ("vote".to_owned(), v + 1), "the new round was revealed by a late Next");
    // After the grace window the unversioned contract (Next reveals an open round) still holds.
    advance_clock(&s.state, 3_000).await;
    gm.send(json!({"type": "show-next"})).await;
    let shown = tv.show_where(|s| s["version"].as_u64() == Some(v + 2)).await;
    assert!(is_reveal(&shown), "{shown}");
    tv.drain();
}

/// Codex: a no-op `show-set-auto-advance`, a pause or a `+15s` right after
/// the auto-advance must not clear the guard; only a real step does, so the
/// GM's delayed unversioned Next still cannot reveal the brand-new vote.
#[tokio::test]
async fn non_stepping_gm_commands_keep_the_post_auto_advance_guard() {
    let s = server_with(TimerConfig { auto_advance_ms: 7_000, ..TimerConfig::default() }).await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let _rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    let revealed = reveal_by_hand(&mut gm, &mut tv, &open).await;
    let v = revealed["version"].as_u64().unwrap();
    assert_eq!(advance_clock(&s.state, 7_000).await, Outcome::Changed);
    let fresh = tv.show_where(|s| s["version"].as_u64() == Some(v + 1)).await;
    assert_eq!(fresh["step"], "vote");
    // Already on: a no-op toggle, then the delayed unversioned Next.
    gm.send(json!({"type": "show-set-auto-advance", "enabled": true})).await;
    gm.send(json!({"type": "show-next"})).await;
    assert_eq!(gm.recv_type("error").await["code"], "stale_version");
    assert_eq!(step_of(&s).await, ("vote".to_owned(), v + 1), "the no-op toggle let a late Next reveal the new vote");
    assert_eq!(room_info(s.gm).await["showState"]["prompt"]["roundId"], fresh["prompt"]["roundId"]);
    // `+15s` and pause/resume do not clear it either.
    gm.send(json!({"type": "show-timer-extend", "addMs": 15_000})).await;
    tv.show_where(|s| s["version"].as_u64() == Some(v + 2)).await;
    gm.send(json!({"type": "show-next"})).await;
    assert_eq!(gm.recv_type("error").await["code"], "stale_version");
    assert_eq!(step_of(&s).await, ("vote".to_owned(), v + 2));
    tv.drain();
}

/// PR #116 Codex P2: a guest who voted and then leaves during the reveal (phone closed or
/// `leave-seat`) drops out of `players`, but the reveal still carries their pick, so the reveal
/// itself keeps their name and avatar (`departedSeats`). A TV that is on the reveal when they
/// leave, and a fresh TV that joins after, both draw "Cousin Pat", never "Someone".
#[tokio::test]
async fn a_guest_who_leaves_during_the_reveal_keeps_their_name_and_face_on_it() {
    let s = server().await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    tv.send(json!({"type": "hello", "role": "tv"})).await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    // Pat is in before the round opens (a later seat answers from the next round).
    let mut pat = Client::connect(s.gm, "/ws/room").await;
    pat.send(json!({"type": "join-guest", "name": "Cousin Pat", "bodyColor": "sky", "hat": "crown"})).await;
    let pat_id = pat.recv_type("seat-assigned").await["memberId"].as_str().unwrap().to_string();
    let show = open_round_in(&mut gm, &mut tv, "act3_hot_seat").await;
    let round_id = show["prompt"]["roundId"].clone();
    let avatar = room_info(s.gm).await["players"].as_array().unwrap().iter().find(|p| p["memberId"] == pat_id).unwrap()["avatar"].clone();
    submit(&mut pat, json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": choice_id(&show, 0)})).await;
    submit(&mut rose, json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": choice_id(&show, 1)})).await;
    gm.send(json!({"type": "show-reveal"})).await;
    let revealed = tv.show_where(|s| s["step"] == "reveal" && s["prompt"]["roundId"] == round_id).await;
    assert_eq!(revealed["revealData"]["seatPicks"][&pat_id], json!({"kind": "choice", "choiceId": choice_id(&show, 0)}));
    assert!(!has_key(&revealed["revealData"], "departedSeats"), "nobody has left yet: {revealed}");

    let _ = pat.sink.close().await; // Pat's phone goes away mid-reveal, past the seat grace
    wait_disconnected(&s, &pat_id).await;
    rewind_rumble_server::lobby::advance_clock(&s.state, u64::try_from(rewind_rumble_server::show::SEAT_GRACE_MS).unwrap()).await;
    let snap = loop {
        let v = tv.recv_type("snapshot").await;
        if !v["room"]["players"].as_array().unwrap().iter().any(|p| p["memberId"] == pat_id) {
            break v;
        }
    };
    let rd = &snap["room"]["showState"]["revealData"];
    assert_eq!(rd["seatPicks"][&pat_id], json!({"kind": "choice", "choiceId": choice_id(&show, 0)}), "the reveal keeps Pat's vote");
    let want = json!({ pat_id.clone(): {"name": "Cousin Pat", "avatar": avatar} });
    assert_eq!(rd["departedSeats"], want, "the TV on the reveal still knows who Pat was");
    assert!(rd["departedSeats"].get("grandma-rose").is_none(), "a seated roster player is still in `players`");

    // A TV that (re)loads mid-reveal gets Pat's name and face in its opening snapshot.
    let late = Client::connect(s.gm, "/ws/room").await;
    assert_eq!(late.opening["room"]["showState"]["revealData"]["departedSeats"], want);
    assert_eq!(room_info(s.gm).await["showState"]["revealData"]["departedSeats"], want);

    // The next round's reveal starts clean.
    gm.send(json!({"type": "show-next", "expectVersion": revealed["version"]})).await;
    let next = tv.show_where(|s| s["version"].as_u64() > revealed["version"].as_u64()).await;
    assert!(!has_key(&next, "departedSeats"), "{next}");
    rose.drain();
}

/// Opens Act 3's Finish the Sentence round; returns its round id.
async fn open_sentence(s: &Server, gm: &mut Client, tv: &mut Client) -> Value {
    gm.send(json!({"type": "show-jump-act", "phase": "act3_hot_seat"})).await;
    let intro = tv.show_where(|s| s["phase"] == "act3_hot_seat" && s["step"] == "intro").await;
    let at = rewind_rumble_server::lobby::host_cues(&s.state).await.rounds.iter().position(|r| r.kind == rewind_rumble_server::show::RoundKind::FinishSentence).expect("a Finish the Sentence round");
    gm.send(json!({"type": "show-jump-round", "roundIndex": at, "expectVersion": intro["version"]})).await;
    tv.show_where(|s| s["prompt"]["kind"] == "finish_sentence").await["prompt"]["roundId"].clone()
}

async fn wait_disconnected(s: &Server, member: &str) {
    for i in 0.. {
        let players = room_info(s.gm).await["players"].clone();
        if players.as_array().unwrap().iter().any(|p| p["memberId"] == member && p["connected"] == false) {
            break;
        }
        assert!(i < 200, "{member}'s seat never freed");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// PR #161 round 2 (P2-1) through real sockets: the seat is the player. Rose
/// joins with no device key, writes, reloads (a new socket, still no key)
/// and rewrites; voting, a different phone on her seat changes her vote.
#[tokio::test]
async fn whoever_holds_a_seat_rewrites_its_ending_and_changes_its_vote() {
    let s = server().await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let mut hal = seated(s.gm, "grandpa-hal").await;
    let mut claire = seated(s.gm, "mom-claire").await;
    let round_id = open_sentence(&s, &mut gm, &mut tv).await;
    submit(&mut rose, json!({"type": "show-sentence-submit", "roundId": round_id, "text": "Rose's ending"})).await;
    submit(&mut hal, json!({"type": "show-sentence-submit", "roundId": round_id, "text": "Hal's ending"})).await;
    let _ = rose.sink.close().await; // a reload: the page drops its socket...
    wait_disconnected(&s, "grandma-rose").await;
    let mut rose = seated(s.gm, "grandma-rose").await; // ...and comes back keyless
    let edit = submit(&mut rose, json!({"type": "show-sentence-submit", "roundId": round_id, "text": "Rose's better ending"})).await;
    assert_eq!(edit["answer"]["text"], "Rose's better ending");
    submit(&mut claire, json!({"type": "show-sentence-submit", "roundId": round_id, "text": "Claire's ending"})).await;
    let show = tv.show_where(|s| s["sentence"]["submittedSeatIds"].as_array().is_some_and(|a| a.len() == 3)).await;
    gm.send(json!({"type": "show-next", "expectVersion": show["version"]})).await;
    let show = tv.show_where(|s| s["sentence"]["stage"] == "voting").await;
    let entries = show["sentence"]["entries"].as_array().unwrap().clone();
    assert!(entries.iter().any(|e| e["text"] == "Rose's better ending"));
    let rose_mine = rose.recv_type("show-sentence-mine").await["entryId"].clone();
    let others: Vec<Value> = entries.iter().filter(|e| e["id"] != rose_mine).map(|e| e["id"].clone()).collect();
    submit(&mut rose, json!({"type": "show-sentence-vote", "roundId": round_id, "entryId": others[0]})).await;
    let _ = rose.sink.close().await;
    wait_disconnected(&s, "grandma-rose").await;
    // Another phone takes Rose's seat: it is Rose now.
    let mut other = Client::connect(s.gm, "/ws/room").await;
    other.send(json!({"type": "join-seat", "memberId": "grandma-rose", "deviceKey": "other-phone-key-0002"})).await;
    other.recv_type("seat-assigned").await;
    assert_eq!(other.recv_type("show-sentence-mine").await["entryId"], rose_mine);
    let before = rewind_rumble_server::lobby::host_cues(&s.state).await.sentence_board;
    other.send(json!({"type": "show-sentence-vote", "roundId": round_id, "entryId": rose_mine})).await;
    assert_eq!(other.recv_type("error").await["code"], "self_vote");
    assert_eq!(rewind_rumble_server::lobby::host_cues(&s.state).await.sentence_board, before, "a refused self-vote keeps the old vote");
    submit(&mut other, json!({"type": "show-sentence-vote", "roundId": round_id, "entryId": others[1]})).await;
    let board = rewind_rumble_server::lobby::host_cues(&s.state).await.sentence_board.unwrap();
    let votes = |id: &Value| board.entries.iter().find(|e| e.id.as_deref() == id.as_str()).unwrap().votes;
    assert_eq!((votes(&others[0]), votes(&others[1])), (0, 1), "the seat's one vote moved");
    hal.drain();
    claire.drain();
    tv.drain();
}

/// PR #161 round 2 (P2-2/P2-3): a guest who wrote and blips keeps the seat
/// and the ending for the seat grace and comes back playing, not watching.
/// A guest new to the round in the armed beat spectates, and the beat fires
/// even when only that spectator is left connected.
#[tokio::test]
async fn a_blipped_writer_keeps_their_seat_and_the_beat_never_waits_on_a_spectator() {
    let s = server_with(timers(600_000, 1_000)).await;
    {
        use rewind_rumble_server::sentence_starters::{builtin_starters, SentenceStarter, SentenceStarterBook};
        let on = SentenceStarterBook { starters: builtin_starters().into_iter().take(1).map(|b| SentenceStarter { id: "test-starter".into(), source: rewind_rumble_server::sentence_starters::StarterSource::Gm, approved: true, ..b }).collect(), ..Default::default() };
        s.state.store.lock().await.replace_sentence_starters(on).unwrap();
    }
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let mut rose = seated(s.gm, "grandma-rose").await;
    let mut gus = Client::connect(s.gm, "/ws/room").await;
    gus.send(json!({"type": "join-guest", "name": "Cousin Gus", "deviceKey": "gus-phone-key-000001"})).await;
    let gus_id = gus.recv_type("seat-assigned").await["memberId"].clone();
    let round_id = open_sentence(&s, &mut gm, &mut tv).await;
    submit(&mut gus, json!({"type": "show-sentence-submit", "roundId": round_id, "text": "Gus's ending"})).await;
    let _ = gus.sink.close().await; // Gus's Wi-Fi blips
    wait_disconnected(&s, gus_id.as_str().unwrap()).await;
    submit(&mut rose, json!({"type": "show-sentence-submit", "roundId": round_id, "text": "Rose's ending"})).await;
    let show = tv.show_where(|s| s["sentence"]["allIn"] == true).await;
    assert_eq!(show["sentence"]["submittedSeatIds"].as_array().unwrap().len(), 2, "Gus's ending is kept: {show}");
    // Gus is back two seconds later, inside the grace: the same seat, still playing.
    rewind_rumble_server::lobby::advance_clock(&s.state, 200).await;
    let mut gus = Client::connect(s.gm, "/ws/room").await;
    gus.send(json!({"type": "join-guest", "name": "Cousin Gus", "memberId": gus_id, "deviceKey": "gus-phone-key-000001"})).await;
    assert_eq!(gus.recv_type("seat-assigned").await["memberId"], gus_id, "the same seat back");
    // A new guest arrives in the beat: a spectator.
    let mut pat = Client::connect(s.gm, "/ws/room").await;
    pat.send(json!({"type": "join-guest", "name": "Cousin Pat"})).await;
    let pat_id = pat.recv_type("seat-assigned").await["memberId"].clone();
    let show = tv.show_where(|s| s["sentence"]["spectatorSeatIds"].as_array().is_some_and(|a| a.contains(&pat_id))).await;
    assert_eq!(show["sentence"]["spectatorSeatIds"], json!([pat_id]), "Gus is not a spectator: {show}");
    let edit = submit(&mut gus, json!({"type": "show-sentence-submit", "roundId": round_id, "text": "Gus's edit"})).await;
    assert_eq!(edit["answer"]["text"], "Gus's edit");
    // Everyone but the spectator leaves; the beat still opens the vote on time.
    let _ = gus.sink.close().await;
    let _ = rose.sink.close().await;
    wait_disconnected(&s, "grandma-rose").await;
    rewind_rumble_server::lobby::advance_clock(&s.state, 1_000).await;
    let show = tv.show_where(|s| s["sentence"]["stage"] == "voting").await;
    assert_eq!(show["sentence"]["entries"].as_array().unwrap().len(), 2);
    // Past the grace, Gus's seat is gone for good.
    rewind_rumble_server::lobby::advance_clock(&s.state, u64::try_from(rewind_rumble_server::show::SEAT_GRACE_MS).unwrap()).await;
    let players = room_info(s.gm).await["players"].clone();
    assert!(!players.as_array().unwrap().iter().any(|p| p["memberId"] == gus_id), "{players}");
    pat.drain();
    tv.drain();
}

/// Where a frame names seats: `answeredSeatIds` with anyone in it, or `livePicks`.
fn seat_lists(v: &Value, path: &str, out: &mut Vec<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                let at = format!("{path}/{k}");
                if (k == "answeredSeatIds" && x.as_array().is_some_and(|a| !a.is_empty())) || k == "livePicks" {
                    out.push(at.clone());
                }
                seat_lists(x, &at, out);
            }
        }
        Value::Array(a) => a.iter().enumerate().for_each(|(i, x)| seat_lists(x, &format!("{path}/{i}"), out)),
        _ => {}
    }
}

/// DER-109 review: a survey round someone sits out (here Spot the Minority:
/// Hal alone nominated Rose) must not say who before the reveal. Hal is the
/// only connected name on the ballot and everyone else guesses (guests), so
/// any count that differs between a guesser and a sit-out would name him.
/// PR #173 round 2: Hal's phone gets a decoy lock-in that counts like a guess,
/// and the all-in beat waits for it. Every frame the TV and each phone receive
/// until the reveal is checked: no seat ids for who answered, no live picks,
/// a beat only once all three locked in; Hal alone hears he sits out (and his
/// lock-in), each guesser only its own lock-in.
#[tokio::test]
async fn a_survey_round_never_says_who_sits_out_before_the_reveal() {
    use rewind_rumble_server::model::{SurveyAnswer, SurveyQuestionKind};
    let s = server().await;
    {
        let mut st = s.state.store.lock().await;
        let q = st.survey_questions.iter().find(|q| q.kind == SurveyQuestionKind::MostLikely).expect("a Most Likely").id.clone();
        st.survey_answers = vec![SurveyAnswer {
            question_id: q,
            member_id: "grandpa-hal".into(),
            member_name: "Grandpa Hal".into(),
            selected_choice: None,
            custom_answer: None,
            target_member_id: Some("grandma-rose".into()),
            note: None,
            updated_at: "2026-12-01T00:00:00Z".into(),
        }];
    }
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let mut hal = seated(s.gm, "grandpa-hal").await;
    let mut guests = vec![];
    for name in ["Cousin Pat", "Cousin Gus"] {
        let mut g = Client::connect(s.gm, "/ws/room").await;
        g.send(json!({"type": "join-guest", "name": name})).await;
        let id = g.recv_type("seat-assigned").await["memberId"].as_str().unwrap().to_string();
        guests.push((id, g));
    }
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    gm.send(json!({"type": "show-jump-act", "phase": "act3_hot_seat"})).await;
    let intro = tv.show_where(|s| s["phase"] == "act3_hot_seat" && s["step"] == "intro").await;
    let at = rewind_rumble_server::lobby::host_cues(&s.state)
        .await
        .rounds
        .iter()
        .position(|r| r.kind == rewind_rumble_server::show::RoundKind::MostLikely)
        .expect("Hal's answer makes a unanimous verdict round");
    gm.send(json!({"type": "show-jump-round", "roundIndex": at, "expectVersion": intro["version"]})).await;
    let open = tv.show_where(|s| s["prompt"]["kind"] == "most_likely" && s["step"] == "vote").await;
    let rid = open["prompt"]["roundId"].clone();
    let told = hal.recv_type("show-sitting-out").await;
    assert_eq!((told["roundId"].clone(), told["lockedIn"].clone()), (rid.clone(), json!(false)));
    hal.send(json!({"type": "show-submit-answer", "roundId": rid, "choiceId": choice_id(&open, 0)})).await;
    assert_eq!(hal.recv_type("error").await["code"], "author_locked");
    for (_, g) in &mut guests {
        submit(g, json!({"type": "show-submit-answer", "roundId": rid, "choiceId": choice_id(&open, 0)})).await;
    }
    let two = tv.show_where(|s| s["answeredCount"] == 2).await;
    assert_ne!(two["roundTimer"]["allIn"], json!(true), "the beat waits on Hal's lock-in too: {two}");
    // Hal's decoy: counts like a guess, so all three are in.
    hal.send(json!({"type": "show-sit-out-lock-in", "roundId": rid})).await;
    let mine = loop {
        let v = hal.recv_type("show-sitting-out").await;
        if v["lockedIn"] == true {
            break v;
        }
    };
    assert_eq!(mine["roundId"], rid);
    let beat = tv.show_where(|s| s["roundTimer"]["allIn"] == true).await;
    assert_eq!((beat["answeredSeatIds"].clone(), beat["answeredCount"].clone()), (json!([]), json!(3)));
    gm.send(json!({"type": "show-reveal", "expectVersion": beat["version"]})).await;
    let shown = tv.show_where(is_reveal).await;
    assert!(shown["revealData"]["seatPicks"].get("grandpa-hal").is_none(), "a decoy records no pick: {}", shown["revealData"]);
    assert!(shown["revealData"]["points"].get("grandpa-hal").is_none(), "a decoy scores nothing: {}", shown["revealData"]);
    let mut clients: Vec<(String, &mut Client)> = vec![("tv".into(), &mut tv), ("grandpa-hal".into(), &mut hal)];
    clients.extend(guests.iter_mut().map(|(id, g)| (id.clone(), g)));
    for (who, c) in clients {
        c.drain();
        let before: Vec<&Value> = c.seen.iter().take_while(|v| !(v["type"] == "show-state" && is_reveal(&v["show"]))).collect();
        assert!(before.iter().any(|v| v["type"] == "show-state" && v["show"]["prompt"]["roundId"] == rid), "{who} saw the open round");
        for v in &before {
            let mut leaks = vec![];
            if v["type"] == "show-state" && v["show"]["prompt"]["roundId"] == rid {
                seat_lists(v, "", &mut leaks);
                if v["show"]["roundTimer"]["allIn"] == true {
                    assert_eq!(v["show"]["answeredCount"], 3, "{who}: a beat before every connected seat locked in: {v}");
                }
            }
            assert!(leaks.is_empty(), "{who} was told who answered via {leaks:?}: {v}");
            match v["type"].as_str() {
                Some("show-sitting-out") => assert_eq!(who, "grandpa-hal", "only Hal hears he sits out"),
                Some("show-answer-accepted") => assert!(who != "tv" && who != "grandpa-hal", "{who} got a guess's lock-in: {v}"),
                _ => {}
            }
        }
    }
}

/// PR #173 explorer SH3 report: a guest's seat grace runs out on the same clock jump that walks a Goal Bingo row.
/// The room snapshot for the expired guest goes out first and still shows the row hidden (it was, then); the walk's
/// own frame follows with a newer version and the row stamped, so no screen ends on a stale card.
#[tokio::test]
async fn a_guest_expiring_on_a_goal_walk_beat_never_leaves_the_row_hidden() {
    let s = server_with(TimerConfig { auto_advance_ms: 7_000, ..TimerConfig::default() }).await;
    manual_clock(&s).await;
    let mut tv = Client::connect(s.gm, "/ws/room").await;
    let _rose = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    let open = open_round_in(&mut gm, &mut tv, "act5_wrapped_bingo").await;
    let revealed = reveal_by_hand(&mut gm, &mut tv, &open).await;
    gm.send(json!({"type": "show-next", "expectVersion": revealed["version"]})).await;
    let spot = tv.show_where(|s| s["step"] == "bingo_spotlight").await;
    assert_eq!(spot["goalWalk"]["nextRow"], 0, "the walk is armed: {spot}");
    let mut guest = Client::connect(s.gm, "/ws/room").await;
    guest.send(json!({"type": "join-guest", "name": "Gus"})).await;
    let gus = guest.recv_type("seat-assigned").await["memberId"].as_str().unwrap().to_string();
    let _ = guest.sink.close().await;
    wait_disconnected(&s, &gus).await;
    tv.drain();

    let grace = u64::try_from(rewind_rumble_server::show::SEAT_GRACE_MS).unwrap();
    assert_eq!(advance_clock(&s.state, grace + 41_000).await, Outcome::Changed);
    let walked = tv.show_where(|s| s["version"].as_u64() > spot["version"].as_u64()).await;
    let row0 = |show: &Value| show["bingoSpotlight"]["cells"].as_array().unwrap()[..5].iter().all(|c| c["state"] != "hidden");
    assert!(row0(&walked), "the walk stamped row 0: {walked}");
    let has_gus = |v: &Value| v["room"]["players"].as_array().unwrap().iter().any(|p| p["memberId"] == json!(gus));
    let snapshots: Vec<&Value> = tv.seen.iter().filter(|v| v["type"] == "snapshot").collect();
    let joined = snapshots.iter().position(|v| has_gus(v)).expect("the TV saw Gus join");
    let expired = snapshots[joined..].iter().find(|v| !has_gus(v));
    let expired = expired.expect("the expired guest's room snapshot went out first");
    assert_eq!(expired["room"]["showState"]["version"], spot["version"], "it carries the card as it was before the walk");
    assert!(!row0(&expired["room"]["showState"]));
    // Every frame after the walk's carries the stamped row; the hidden ones came before it, at an older version.
    for v in tv.drain() {
        let show = if v["type"] == "snapshot" { v["room"]["showState"].clone() } else { v["show"].clone() };
        if show["bingoSpotlight"].is_object() {
            assert!(row0(&show), "a frame after the walk shows row 0 hidden again: {v}");
        }
    }
    let now = room_info(s.gm).await;
    assert!(row0(&now["showState"]), "{}", now["showState"]);
    assert!(!now["players"].as_array().unwrap().iter().any(|p| p["memberId"] == json!(gus)), "the guest's grace ran out");
}
