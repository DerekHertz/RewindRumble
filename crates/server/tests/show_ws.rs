//! Phase 3/4 live show over real TCP listeners (OS-assigned ports) and real
//! WebSocket clients: a TV and two phones on `/ws/room`, the GM on `/ws/gm`.
//!
//! Every message a room socket receives is checked for spoilers (no answer
//! key before a reveal step, never a `show-host-cues` frame).

use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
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

fn write_bingo(s: &Server) {
    let cells: Vec<Value> = (0..25).map(|i| json!({"text": format!("Goal #{i}"), "done": i % 6 == 0})).collect();
    let bingo = json!({"cards": [{"memberId": "grandma-rose", "cells": cells}, {"memberId": "grandpa-hal", "cells": ["Learn to TikTok"]}]});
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

const ANSWER_KEYS: [&str; 6] = ["revealData", "correctChoiceId", "actualValue", "correctSide", "surveyTally", "liveAnswers"];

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
    let reveal = matches!(show["step"].as_str(), Some("reveal" | "unfrozen_reveal" | "over_under_reveal"));
    if !reveal {
        for k in ANSWER_KEYS {
            assert!(!has_key(show, k), "pre-reveal public show state leaked `{k}`: {show}");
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
        let mut c = Client { sink, rx, public: path == "/ws/room", cues: vec![] };
        assert_eq!(c.recv().await["type"], "snapshot");
        c
    }

    async fn send(&mut self, v: Value) {
        self.sink.send(Message::Text(v.to_string().into())).await.unwrap();
    }

    async fn recv(&mut self) -> Value {
        let v = tokio::time::timeout(Duration::from_secs(5), self.rx.recv())
            .await
            .expect("timed out waiting for a message")
            .expect("reader gone");
        if self.public {
            assert_public(&v);
        }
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
        let mut out = Vec::new();
        while let Ok(v) = self.rx.try_recv() {
            if self.public {
                assert_public(&v);
            }
            out.push(v);
        }
        out
    }
}

async fn seated(addr: SocketAddr, member: &str) -> Client {
    let mut c = Client::connect(addr, "/ws/room").await;
    c.send(json!({"type": "join-seat", "memberId": member})).await;
    assert_eq!(c.recv_type("seat-assigned").await["memberId"], member);
    c
}

fn answer_for(show: &Value, pick: usize) -> Value {
    let p = &show["prompt"];
    let round_id = p["roundId"].clone();
    if p["kind"] == "over_under" {
        return json!({"type": "show-submit-answer", "roundId": round_id, "overUnder": if pick == 0 { "over" } else { "under" }});
    }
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
    let (mut d18_done, mut act1_checked, mut over_under_checked, mut bingo_checked, mut coop_checked) = (false, false, false, false, false);
    for _ in 0..300 {
        let phase = show["phase"].as_str().unwrap().to_string();
        let step = show["step"].as_str().unwrap().to_string();
        steps.insert(step.clone());
        if phase == "lobby" {
            break;
        }
        match step.as_str() {
            "prompt" | "frozen" | "vote" | "over_under" => {
                let round_id = show["prompt"]["roundId"].as_str().unwrap().to_string();
                let cues = gm.cues_for(&round_id).await;
                // D-18: the live stage keeps working mid-act.
                if !d18_done {
                    p1.send(json!({"type": "move", "x": 0.5, "y": -0.25})).await;
                    let m = tv.recv_type("player-move").await;
                    assert_eq!((m["memberId"].as_str(), m["x"].as_f64()), (Some("grandma-rose"), Some(0.5)));
                    p1.send(json!({"type": "jump"})).await;
                    assert_eq!(tv.recv_type("player-jump").await["memberId"], "grandma-rose");
                    p2.send(json!({"type": "emote", "kind": "toot"})).await;
                    assert_eq!(tv.recv_type("player-emote").await["kind"], "toot");
                    p2.send(json!({"type": "swap-hat", "hat": "crown"})).await;
                    assert_eq!(tv.recv_type("player-hat").await["hat"], "crown");
                    gm.send(json!({"type": "set-qr-snapped", "snapped": true})).await;
                    assert_eq!(tv.recv_type("qr-snapped").await["snapped"], true);
                    d18_done = true;
                }
                if cues["correctChoiceId"].is_string() && phase == "act1_receipts" {
                    // Grandpa knows his own quote; Grandma guesses wrong.
                    let right = cues["correctChoiceId"].clone();
                    let wrong = show["prompt"]["choices"].as_array().unwrap().iter().find(|c| c["id"] != right).unwrap()["id"].clone();
                    p2.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": right})).await;
                    p1.send(json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": wrong})).await;
                    act1_checked = true;
                } else {
                    p1.send(answer_for(&show, 0)).await;
                    p2.send(answer_for(&show, 1)).await;
                }
                if step == "over_under" {
                    assert!(cues["actualValue"].is_u64(), "GM sees the answer: {cues}");
                    over_under_checked = true;
                }
                assert_eq!(p1.recv_type("show-answer-accepted").await["roundId"], round_id.as_str());
                p2.recv_type("show-answer-accepted").await;
                show = tv.show_where(|s| s["answeredSeatIds"].as_array().is_some_and(|a| a.len() == 2)).await;
                assert_eq!(show["answeredSeatIds"], json!(["grandma-rose", "grandpa-hal"]));
            }
            "reveal" | "unfrozen_reveal" | "over_under_reveal" => {
                assert!(show["revealData"].is_object(), "{show}");
            }
            "stage1_switchboard" => {
                let control = show["coopState"]["controls"].as_array().unwrap().iter().find(|c| c["assignedSeatId"] == "grandma-rose").unwrap().clone();
                p1.send(json!({"type": "show-coop-input", "stage": "switchboard", "controlId": control["id"], "value": control["target"]})).await;
                let id = control["id"].clone();
                show = tv
                    .show_where(|s| s["coopState"]["controls"].as_array().unwrap().iter().any(|c| c["id"] == id && c["onTarget"] == true))
                    .await;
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
                assert!(show["bingoSpotlight"]["cells"].as_array().unwrap().iter().all(|c| c["state"] == "hidden"));
                gm.send(json!({"type": "show-bingo-action", "action": "stamp_all"})).await;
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
        ["act1_receipts", "act2_freeze_frame", "act3_hot_seat", "act4_save_2026", "act5_wrapped_bingo", "finale_awards", "lobby"]
    );
    for st in ["intro", "prompt", "reveal", "frozen", "unfrozen_reveal", "vote", "stage1_switchboard", "stage2_vault_launch", "launched", "over_under", "over_under_reveal", "bingo_spotlight", "podium", "idle"] {
        assert!(steps.contains(st), "never saw step {st}: {steps:?}");
    }
    assert!(act1_checked && over_under_checked && bingo_checked && coop_checked);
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
        json!({"type": "show-bingo-action", "action": "stamp_all"}),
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
    // The tunnel-exposed submit port knows none of this.
    for path in ["/ws/room", "/ws/gm", "/api/room/info"] {
        assert_eq!(raw(s.submit, path).await.0, 404, "{path}");
    }
    p1.drain();
}

#[tokio::test]
async fn reclaiming_a_seat_mid_round_keeps_the_answer_and_score() {
    let s = server().await;
    let mut old = seated(s.gm, "grandma-rose").await;
    let mut gm = Client::connect(s.gm, "/ws/gm").await;
    gm.send(json!({"type": "show-jump-act", "phase": "act5_wrapped_bingo"})).await;
    old.show_where(|s| s["phase"] == "act5_wrapped_bingo").await;
    gm.send(json!({"type": "show-next"})).await;
    let show = old.show_where(|s| s["step"] == "over_under").await;
    let round_id = show["prompt"]["roundId"].as_str().unwrap().to_string();
    let cues = gm.cues_for(&round_id).await;
    let right = cues["correctSide"].clone();
    old.send(json!({"type": "show-submit-answer", "roundId": round_id, "overUnder": right})).await;
    old.recv_type("show-answer-accepted").await;

    // Grandma's phone reloads: a new socket reclaims the seat, the old one is closed.
    let mut new = seated(s.gm, "grandma-rose").await;
    assert_eq!(old.recv_type("kicked").await["reason"], "reclaimed");
    old.recv_type("__closed").await;
    let info = room_info(s.gm).await;
    assert_eq!(info["showState"]["answeredSeatIds"], json!(["grandma-rose"]), "answer survives the reclaim");
    assert!(info["players"][0]["connected"] == true);
    // The old socket's close never unseats or erases anything; re-sending the same answer is a no-op.
    new.send(json!({"type": "show-submit-answer", "roundId": round_id, "overUnder": right})).await;
    assert_eq!(new.recv_type("show-answer-accepted").await["answer"]["side"], right);
    gm.send(json!({"type": "show-reveal"})).await;
    let revealed = new.show_where(|s| s["step"] == "over_under_reveal").await;
    let score = revealed["scores"]["grandma-rose"].as_i64().unwrap();
    assert_eq!(score, 600, "500 + fastest bonus");
    // After the reveal, answers are closed; another reclaim keeps the score.
    new.send(json!({"type": "show-submit-answer", "roundId": round_id, "overUnder": "under"})).await;
    assert_eq!(new.recv_type("error").await["code"], "answers_closed");
    let _newer = seated(s.gm, "grandma-rose").await;
    assert_eq!(new.recv_type("kicked").await["reason"], "reclaimed");
    let info = room_info(s.gm).await;
    assert_eq!(info["showState"]["scores"]["grandma-rose"].as_i64(), Some(score));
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
    assert_eq!(show["coopState"]["controls"].as_array().unwrap().len(), 6);
    assert_eq!(tv.recv_type("snapshot").await["room"]["phase"], "act-4-coop");
    gm.send(json!({"type": "show-jump-act", "phase": "nonsense"})).await;
    assert_eq!(gm.recv_type("error").await["code"], "invalid_message");
    gm.send(json!({"type": "show-unfreeze"})).await;
    assert_eq!(gm.recv_type("error").await["code"], "wrong_step");
    gm.send(json!({"type": "show-bingo-action", "action": "spotlight_cell", "cellIndex": 99})).await;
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
