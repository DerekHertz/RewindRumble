//! Phase 3/4 live show (`crates/server/src/show.rs`, driven through
//! `crates/server/src/lobby.rs`).
//!
//! Seeded random interleavings of GM commands, player answers, co-op input,
//! reactions, lobby emotes, seat reclaims, disconnects/reconnects and forged
//! GM frames on `/ws/room`. Every frame goes through `lobby::handle_text` (the
//! exact parser + dispatcher the socket tasks use), so channel authorization
//! is exercised at the wire level. As in `room.rs`, each engine op is one
//! lobby-lock critical section, so sequential orders cover concurrent ones.
//!
//! Checked after every op:
//! * SH1 every public snapshot is a legal phase/step pair; `revealData` exists
//!   iff the step is a reveal step; a quiz `prompt` exists iff a round is open
//!   or revealed, with `roundIndex < totalRounds`.
//! * SH2 a `/ws/room` frame (answers, co-op, reactions, emotes, joins,
//!   reclaims, closes, forged GM commands) never changes the phase, step,
//!   version, round or scores.
//! * SH3 no public frame (broadcast, direct-to-room, `/api/room/info`)
//!   carries an answer key before the reveal; `show-host-cues` never reaches
//!   a room socket; Goal Bingo cells show done/not-done only after the GM
//!   stamped or spotlighted them, and then truthfully.
//! * SH4 answered seats are real seats (at most one answer per seat); a
//!   seat's answer and score survive reclaims and disconnects; scores never
//!   decrease within a run.
//! * SH5 every host transition sends the GM fresh cues for the new version.

use std::collections::{BTreeMap, BTreeSet};
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use rewind_rumble_server::lobby::{self, Channel, LobbyState, Outbound, RoomServerMessage};
use rewind_rumble_server::show::{Act5View, ShowPhase, ShowStateSnapshot, ShowStep, ShowView};
use rewind_rumble_server::AppState;
use serde_json::{json, Value};
use tokio::sync::broadcast;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::explore::Violation;
use crate::world::{Baseline, Who, World};

const CONNS: usize = 3;

/// A GM-only frame forged on `/ws/room`.
#[derive(Clone, Copy, Debug)]
pub enum Forge {
    Reveal,
    Next,
    Jump,
    Start,
    SetPhase,
    ForceLaunch,
    Reset,
    Bingo,
}

#[derive(Clone, Copy, Debug)]
pub enum SOp {
    Start,
    Next,
    NextStale,
    Reveal,
    Skip,
    Unfreeze,
    ForceLaunch,
    Jump(ShowPhase),
    LegacySetPhase(ShowPhase),
    BingoStamp,
    BingoSpot(usize),
    BingoNext,
    BingoSelectB,
    Reset,
    JoinA(usize),
    JoinB(usize),
    Close(usize),
    Reopen(usize),
    AnswerRight(usize),
    AnswerWrong(usize),
    AnswerText(usize),
    AnswerStale(usize),
    Coop(usize),
    Mash(usize),
    React(usize),
    Emote(usize),
    Move(usize),
    HatCrown(usize),
    RoomForge(usize, Forge),
}

impl SOp {
    pub fn alphabet() -> Vec<SOp> {
        let mut v = vec![
            SOp::Start,
            SOp::Next,
            SOp::Next,
            SOp::Next,
            SOp::Next,
            SOp::NextStale,
            SOp::Reveal,
            SOp::Skip,
            SOp::Unfreeze,
            SOp::ForceLaunch,
            SOp::BingoStamp,
            SOp::BingoSpot(0),
            SOp::BingoSpot(12),
            SOp::BingoSpot(30),
            SOp::BingoNext,
            SOp::BingoSelectB,
            SOp::Reset,
        ];
        v.extend(ShowPhase::ALL.iter().map(|p| SOp::Jump(*p)));
        v.push(SOp::LegacySetPhase(ShowPhase::Act3HotSeat));
        v.push(SOp::LegacySetPhase(ShowPhase::Lobby));
        for c in 0..CONNS {
            v.extend([
                SOp::JoinA(c),
                SOp::JoinB(c),
                SOp::Close(c),
                SOp::Reopen(c),
                SOp::AnswerRight(c),
                SOp::AnswerRight(c),
                SOp::AnswerWrong(c),
                SOp::AnswerText(c),
                SOp::AnswerStale(c),
                SOp::Coop(c),
                SOp::Coop(c),
                SOp::Mash(c),
                SOp::Mash(c),
                SOp::React(c),
                SOp::Emote(c),
                SOp::Move(c),
                SOp::HatCrown(c),
            ]);
        }
        for f in [Forge::Reveal, Forge::Next, Forge::Jump, Forge::Start, Forge::SetPhase, Forge::ForceLaunch, Forge::Reset, Forge::Bingo] {
            v.push(SOp::RoomForge(0, f));
        }
        v
    }

    fn is_gm(self) -> bool {
        matches!(
            self,
            SOp::Start
                | SOp::Next
                | SOp::NextStale
                | SOp::Reveal
                | SOp::Skip
                | SOp::Unfreeze
                | SOp::ForceLaunch
                | SOp::Jump(_)
                | SOp::LegacySetPhase(_)
                | SOp::BingoStamp
                | SOp::BingoSpot(_)
                | SOp::BingoNext
                | SOp::BingoSelectB
                | SOp::Reset
        )
    }

    pub fn kind(self) -> String {
        match self {
            SOp::Jump(p) => format!("show-jump-act:{}", phase_name(p)),
            SOp::LegacySetPhase(p) => format!("set-phase:{}", phase_name(p)),
            SOp::RoomForge(_, f) => format!("room-forged:{f:?}"),
            other => {
                let d = format!("{other:?}");
                d.split('(').next().unwrap_or("").to_string()
            }
        }
    }

    fn describe(self) -> String {
        let room = |c: usize, what: &str| format!("socket c{c} /ws/room {what}   (lobby::handle_text Room)");
        let gm = |what: &str| format!("GM /ws/gm {what}   (lobby::handle_text Gm)");
        match self {
            SOp::Start => gm("show-start"),
            SOp::Next => gm("show-next"),
            SOp::NextStale => gm("show-next {expectVersion: stale}"),
            SOp::Reveal => gm("show-reveal"),
            SOp::Skip => gm("show-skip"),
            SOp::Unfreeze => gm("show-unfreeze"),
            SOp::ForceLaunch => gm("show-force-launch"),
            SOp::Jump(p) => gm(&format!("show-jump-act {}", phase_name(p))),
            SOp::LegacySetPhase(p) => gm(&format!("set-phase {:?}", p.room_phase())),
            SOp::BingoStamp => gm("show-bingo-action stamp_all"),
            SOp::BingoSpot(i) => gm(&format!("show-bingo-action spotlight_cell {i}")),
            SOp::BingoNext => gm("show-bingo-action next_member"),
            SOp::BingoSelectB => gm("show-bingo-action select_member Bob"),
            SOp::Reset => gm("show-reset-lobby"),
            SOp::JoinA(c) => room(c, "join-seat Alice"),
            SOp::JoinB(c) => room(c, "join-seat Bob"),
            SOp::Close(c) => format!("socket c{c} closes   (lobby::disconnect)"),
            SOp::Reopen(c) => format!("socket c{c} reconnects   (lobby::register)"),
            SOp::AnswerRight(c) => room(c, "show-submit-answer <correct/first>"),
            SOp::AnswerWrong(c) => room(c, "show-submit-answer <wrong>"),
            SOp::AnswerText(c) => room(c, "show-submit-answer {text}"),
            SOp::AnswerStale(c) => room(c, "show-submit-answer {roundId: stale}"),
            SOp::Coop(c) => room(c, "show-coop-input switchboard <a control to target>"),
            SOp::Mash(c) => room(c, "show-coop-input vault mash"),
            SOp::React(c) => room(c, "show-react crushed_it"),
            SOp::Emote(c) => room(c, "emote toot"),
            SOp::Move(c) => room(c, "move"),
            SOp::HatCrown(c) => room(c, "swap-hat crown"),
            SOp::RoomForge(c, f) => room(c, &format!("FORGED GM frame {f:?}")),
        }
    }
}

fn phase_name(p: ShowPhase) -> String {
    serde_json::to_value(p).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default()
}

fn gm_frame(op: SOp, version: u64) -> Option<Value> {
    Some(match op {
        SOp::Start => json!({"type": "show-start"}),
        SOp::Next => json!({"type": "show-next"}),
        SOp::NextStale => json!({"type": "show-next", "expectVersion": version + 7}),
        SOp::Reveal => json!({"type": "show-reveal"}),
        SOp::Skip => json!({"type": "show-skip"}),
        SOp::Unfreeze => json!({"type": "show-unfreeze"}),
        SOp::ForceLaunch => json!({"type": "show-force-launch"}),
        SOp::Jump(p) => json!({"type": "show-jump-act", "phase": p}),
        SOp::LegacySetPhase(p) => json!({"type": "set-phase", "phase": p.room_phase()}),
        SOp::BingoStamp => json!({"type": "show-bingo-action", "action": "stamp_all"}),
        SOp::BingoSpot(i) => json!({"type": "show-bingo-action", "action": "spotlight_cell", "cellIndex": i}),
        SOp::BingoNext => json!({"type": "show-bingo-action", "action": "next_member"}),
        SOp::BingoSelectB => json!({"type": "show-bingo-action", "action": "select_member", "memberId": "__B__"}),
        SOp::Reset => json!({"type": "show-reset-lobby"}),
        SOp::RoomForge(_, f) => match f {
            Forge::Reveal => json!({"type": "show-reveal"}),
            Forge::Next => json!({"type": "show-next"}),
            Forge::Jump => json!({"type": "show-jump-act", "phase": "finale_awards"}),
            Forge::Start => json!({"type": "show-start"}),
            Forge::SetPhase => json!({"type": "set-phase", "phase": "finale-awards"}),
            Forge::ForceLaunch => json!({"type": "show-force-launch"}),
            Forge::Reset => json!({"type": "show-reset-lobby"}),
            Forge::Bingo => json!({"type": "show-bingo-action", "action": "stamp_all"}),
        },
        _ => return None,
    })
}

/// Field names that are answer keys (or host-only data).
pub const ANSWER_KEYS: [&str; 6] = ["revealData", "correctChoiceId", "actualValue", "correctSide", "surveyTally", "liveAnswers"];

fn has_key(v: &Value, key: &str) -> bool {
    match v {
        Value::Object(m) => m.contains_key(key) || m.values().any(|x| has_key(x, key)),
        Value::Array(a) => a.iter().any(|x| has_key(x, key)),
        _ => false,
    }
}

/// Model of what the GM has revealed on each Goal Bingo card this run.
#[derive(Default, Clone)]
struct Model {
    revealed: BTreeMap<usize, BTreeSet<usize>>,
    done: BTreeMap<usize, BTreeSet<usize>>,
}

/// SH3 on one public show state. `None` when clean.
pub fn public_leak(show: &Value, model_revealed: Option<&BTreeMap<usize, BTreeSet<usize>>>, done: Option<&BTreeMap<usize, BTreeSet<usize>>>) -> Option<String> {
    if has_key(show, "liveAnswers") {
        return Some("public show state carries liveAnswers".into());
    }
    let reveal = matches!(show["step"].as_str(), Some("reveal" | "unfrozen_reveal" | "over_under_reveal"));
    if !reveal {
        if let Some(k) = ANSWER_KEYS.iter().find(|k| has_key(show, k)) {
            return Some(format!("`{k}` is public at step {} of {}", show["step"], show["phase"]));
        }
    }
    if let (Some(spot), Some(revealed), Some(done)) = (show.get("bingoSpotlight"), model_revealed, done) {
        let card = spot["memberIndex"].as_u64().unwrap_or(0) as usize;
        let empty = BTreeSet::new();
        let rev = revealed.get(&card).unwrap_or(&empty);
        let truth = done.get(&card).unwrap_or(&empty);
        for c in spot["cells"].as_array().into_iter().flatten() {
            let i = c["index"].as_u64().unwrap_or(0) as usize;
            let st = c["state"].as_str().unwrap_or("");
            if st != "hidden" && !rev.contains(&i) {
                return Some(format!("bingo card {card} cell {i} shows `{st}` but the GM never stamped or spotlighted it"));
            }
            if rev.contains(&i) && st != if truth.contains(&i) { "done" } else { "not_done" } {
                return Some(format!("bingo card {card} cell {i} was revealed as `{st}`, which is not the truth"));
            }
        }
    }
    None
}

/// SH1 on one snapshot.
fn shape_error(s: &ShowStateSnapshot) -> Option<String> {
    let (phase, step) = (s.view.phase(), s.view.step());
    if !phase.steps().contains(&step) {
        return Some(format!("illegal phase/step pair {phase:?}/{step:?}"));
    }
    if let Some(q) = s.view.quiz() {
        if q.reveal_data.is_some() != step.is_reveal() {
            return Some(format!("revealData present={} at step {step:?}", q.reveal_data.is_some()));
        }
        let round = step.is_open() || step.is_reveal();
        if q.prompt.is_some() != round {
            return Some(format!("prompt present={} at step {step:?}", q.prompt.is_some()));
        }
        if round && q.round_index >= q.total_rounds {
            return Some(format!("roundIndex {} >= totalRounds {}", q.round_index, q.total_rounds));
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq)]
struct Pace {
    version: u64,
    phase: ShowPhase,
    step: ShowStep,
    round: Option<usize>,
    scores: BTreeMap<String, i64>,
}

fn pace(s: &ShowStateSnapshot) -> Pace {
    Pace {
        version: s.version,
        phase: s.view.phase(),
        step: s.view.step(),
        round: s.view.quiz().filter(|q| q.prompt.is_some()).map(|q| q.round_index),
        scores: s.scores.clone(),
    }
}

fn answered(s: &ShowStateSnapshot) -> Vec<String> {
    s.view.quiz().map(|q| q.answered_seat_ids.clone()).unwrap_or_default()
}

fn spotlight_card(s: &ShowStateSnapshot) -> Option<(usize, usize)> {
    match &s.view {
        ShowView::Act5WrappedBingo(Act5View::Bingo(b)) => Some((b.bingo_spotlight.member_index, b.bingo_spotlight.cells.len())),
        _ => None,
    }
}

struct Run {
    ids: [u64; CONNS],
    rx: Vec<Option<UnboundedReceiver<Outbound>>>,
    gm: u64,
    gm_rx: UnboundedReceiver<Outbound>,
    events: broadcast::Receiver<RoomServerMessage>,
    a: String,
    b: String,
    model: Model,
}

async fn send(state: &AppState, conn: u64, channel: Channel, v: &Value) {
    lobby::handle_text(state, conn, channel, &v.to_string()).await;
}

async fn exec(state: &AppState, r: &mut Run, op: SOp) {
    let snap = lobby::snapshot(state).await.show_state;
    let cues = lobby::host_cues(state).await;
    if let Some(mut frame) = gm_frame(op, snap.version) {
        if frame["memberId"] == "__B__" {
            frame["memberId"] = json!(r.b);
        }
        match op {
            SOp::RoomForge(c, _) => send(state, r.ids[c], Channel::Room, &frame).await,
            _ => send(state, r.gm, Channel::Gm, &frame).await,
        }
        return;
    }
    let prompt = snap.view.quiz().and_then(|q| q.prompt.clone());
    let round_id = prompt.as_ref().map_or("none".to_string(), |p| p.round_id.clone());
    let room = |c: usize, v: Value| (r.ids[c], v);
    let (conn, frame) = match op {
        SOp::JoinA(c) => room(c, json!({"type": "join-seat", "memberId": r.a})),
        SOp::JoinB(c) => room(c, json!({"type": "join-seat", "memberId": r.b})),
        SOp::Close(c) => {
            if r.rx[c].is_some() {
                lobby::disconnect(state, r.ids[c]).await;
                r.rx[c] = None;
            }
            return;
        }
        SOp::Reopen(c) => {
            if r.rx[c].is_none() {
                let (id, rx) = lobby::register(state, Channel::Room).await;
                r.ids[c] = id;
                r.rx[c] = Some(rx);
            }
            return;
        }
        SOp::AnswerRight(c) | SOp::AnswerWrong(c) => {
            let right = matches!(op, SOp::AnswerRight(_));
            let frame = match (&prompt, cues.correct_side) {
                (Some(_), Some(side)) => {
                    let pick = if right { side } else { flip(side) };
                    json!({"type": "show-submit-answer", "roundId": round_id, "overUnder": pick})
                }
                (Some(p), None) if !p.choices.is_empty() => {
                    let correct = cues.correct_choice_id.clone().unwrap_or_else(|| p.choices[0].id.clone());
                    let pick = if right { correct } else { p.choices.iter().map(|c| c.id.clone()).find(|c| *c != correct).unwrap_or(correct) };
                    json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": pick})
                }
                _ => json!({"type": "show-submit-answer", "roundId": round_id, "overUnder": "over"}),
            };
            room(c, frame)
        }
        SOp::AnswerText(c) => room(c, json!({"type": "show-submit-answer", "roundId": round_id, "text": "the dog did it"})),
        SOp::AnswerStale(c) => room(c, json!({"type": "show-submit-answer", "roundId": "r0-a1-0", "choiceId": "c0"})),
        SOp::Coop(c) => {
            let frame = match &snap.view {
                ShowView::Act4Save2026(v) => {
                    let ctl = v.coop_state.controls.iter().find(|x| !x.on_target).or(v.coop_state.controls.first());
                    match ctl {
                        Some(x) => json!({"type": "show-coop-input", "stage": "switchboard", "controlId": x.id, "value": x.target}),
                        None => json!({"type": "show-coop-input", "stage": "switchboard", "controlId": "power_relay", "value": true}),
                    }
                }
                _ => json!({"type": "show-coop-input", "stage": "switchboard", "controlId": "power_relay", "value": true}),
            };
            room(c, frame)
        }
        SOp::Mash(c) => room(c, json!({"type": "show-coop-input", "stage": "vault", "controlId": "mash", "value": true})),
        SOp::React(c) => room(c, json!({"type": "show-react", "reaction": "crushed_it"})),
        SOp::Emote(c) => room(c, json!({"type": "emote", "kind": "toot"})),
        SOp::Move(c) => room(c, json!({"type": "move", "x": 0.25, "y": -0.5})),
        SOp::HatCrown(c) => room(c, json!({"type": "swap-hat", "hat": "crown"})),
        _ => return,
    };
    send(state, conn, Channel::Room, &frame).await;
}

fn flip(s: rewind_rumble_server::show::OverUnderSide) -> rewind_rumble_server::show::OverUnderSide {
    use rewind_rumble_server::show::OverUnderSide::*;
    match s {
        Over => Under,
        Under => Over,
    }
}

fn public_json(m: &RoomServerMessage) -> Option<Value> {
    match m {
        RoomServerMessage::ShowState { show } => serde_json::to_value(show).ok(),
        RoomServerMessage::Snapshot { room } => serde_json::to_value(&room.show_state).ok(),
        _ => None,
    }
}

async fn check(state: &AppState, r: &mut Run, op: SOp, before: &ShowStateSnapshot) -> Vec<(&'static str, String)> {
    let mut v = Vec::new();
    let after = lobby::snapshot(state).await.show_state;
    let cues = lobby::host_cues(state).await;

    // Model upkeep: a new run (or the lobby) forgets bingo reveals.
    let boundary = matches!(op, SOp::Start) || after.view.phase() == ShowPhase::Lobby || before.view.phase() == ShowPhase::Lobby;
    if boundary {
        r.model = Model::default();
    }
    if let Some((card, cells)) = spotlight_card(&after) {
        r.model.done.insert(card, cues.bingo_done_cells.iter().copied().collect());
        if let Some((bcard, _)) = spotlight_card(before) {
            if op.is_gm() && !boundary {
                match op {
                    SOp::BingoStamp => r.model.revealed.entry(bcard).or_default().extend(0..cells),
                    SOp::BingoSpot(i) if i < cells => {
                        r.model.revealed.entry(bcard).or_default().insert(i);
                    }
                    _ => {}
                }
            }
        }
    }

    // SH1
    if let Some(e) = shape_error(&after) {
        v.push(("SH1", e));
    }
    // SH2 + SH4 (room frames)
    let (pb, pa) = (pace(before), pace(&after));
    cover(&pa, &pb, op);
    if !op.is_gm() {
        if pb != pa {
            v.push(("SH2", format!("a /ws/room frame moved the show: {pb:?} -> {pa:?}")));
        }
        let lost: Vec<String> = answered(before).into_iter().filter(|s| !answered(&after).contains(s)).collect();
        if pb.round == pa.round && !lost.is_empty() {
            v.push(("SH4", format!("answers of {lost:?} vanished after a room op")));
        }
    }
    // SH4: real seats only; scores never regress within a run.
    let ans = answered(&after);
    if ans.iter().any(|s| *s != r.a && *s != r.b) || ans.len() > 2 || ans.iter().collect::<BTreeSet<_>>().len() != ans.len() {
        v.push(("SH4", format!("answeredSeatIds {ans:?} are not distinct real seats")));
    }
    if !boundary {
        for (seat, s) in &pb.scores {
            let now = pa.scores.get(seat).copied().unwrap_or(0);
            if now < *s {
                v.push(("SH4", format!("{seat}'s score fell {s} -> {now}")));
            }
        }
    }

    // SH3 / SH5: every frame delivered since the last check.
    let mut public = vec![("/api/room/info".to_string(), serde_json::to_value(&after).unwrap_or(Value::Null))];
    loop {
        match r.events.try_recv() {
            Ok(m) => {
                if matches!(m, RoomServerMessage::ShowHostCues { .. }) {
                    v.push(("SH3", "show-host-cues was BROADCAST (every room socket got the answer key)".into()));
                }
                if let Some(j) = public_json(&m) {
                    public.push(("broadcast".into(), j));
                }
            }
            Err(broadcast::error::TryRecvError::Lagged(_)) => continue,
            Err(_) => break,
        }
    }
    for (i, rx) in r.rx.iter_mut().enumerate() {
        let Some(rx) = rx else { continue };
        while let Ok(o) = rx.try_recv() {
            if let Outbound::Msg(m) = o {
                if matches!(m, RoomServerMessage::ShowHostCues { .. }) {
                    v.push(("SH3", format!("show-host-cues was sent to room socket c{i}")));
                }
                if let Some(j) = public_json(&m) {
                    public.push((format!("direct to c{i}"), j));
                }
            }
        }
    }
    for (where_, j) in &public {
        if let Some(e) = public_leak(j, Some(&r.model.revealed), Some(&r.model.done)) {
            v.push(("SH3", format!("{where_}: {e}")));
        }
    }
    let mut gm_cues = Vec::new();
    while let Ok(o) = r.gm_rx.try_recv() {
        if let Outbound::Msg(RoomServerMessage::ShowHostCues { cues }) = o {
            gm_cues.push(cues.version);
        }
    }
    if pa.version != pb.version && !gm_cues.contains(&pa.version) {
        v.push(("SH5", format!("version {} -> {} but the GM got cues for {gm_cues:?}", pb.version, pa.version)));
    }
    v
}

fn bingo_json(a: &str, b: &str) -> String {
    let cells: Vec<Value> = (0..25).map(|i| json!({"text": format!("goal {i}"), "done": i % 6 == 0 || i == 1})).collect();
    json!({"cards": [{"memberId": a, "cells": cells}, {"memberId": b, "cells": ["learn guitar", {"goal": "run 5k", "status": "done"}]}]}).to_string()
}

async fn fresh(world: &World) -> Run {
    let state = &world.state;
    *state.lobby.state.lock().await = LobbyState::default();
    let events = state.lobby.tx.subscribe();
    let mut ids = [0; CONNS];
    let mut rx = Vec::new();
    for id in ids.iter_mut() {
        let (c, r) = lobby::register(state, Channel::Room).await;
        *id = c;
        rx.push(Some(r));
    }
    let (gm, gm_rx) = lobby::register(state, Channel::Gm).await;
    let mut r = Run { ids, rx, gm, gm_rx, events, a: world.fx(Who::A).id.clone(), b: world.fx(Who::B).id.clone(), model: Model::default() };
    // Alice on c0, Bob on c1, c2 is a spare phone (reclaims, lurking).
    for (c, m) in [(0, r.a.clone()), (1, r.b.clone())] {
        send(state, r.ids[c], Channel::Room, &json!({"type": "join-seat", "memberId": m})).await;
    }
    // Discard setup traffic.
    while r.events.try_recv().is_ok() {}
    for x in r.rx.iter_mut().flatten() {
        while x.try_recv().is_ok() {}
    }
    while r.gm_rx.try_recv().is_ok() {}
    r
}

async fn scenario(world: &World, ops: &[SOp]) -> Option<(Violation, Vec<String>)> {
    let state = &world.state;
    let mut r = fresh(world).await;
    let mut trace = vec!["0. setup: c0 joins Alice, c1 joins Bob, GM connected".to_string()];
    for (n, op) in ops.iter().enumerate() {
        trace.push(format!("{}. {}", n + 1, op.describe()));
        let before = lobby::snapshot(state).await.show_state;
        exec(state, &mut r, *op).await;
        if let Some((prop, detail)) = check(state, &mut r, *op, &before).await.into_iter().next() {
            return Some((Violation { key: format!("{prop}|{}|-", op.kind()), detail }, trace));
        }
    }
    None
}

/// Deterministic op sequence #`i`: a short GM prefix that lands deep in one
/// act (so random tails hit open rounds, the switchboard and the Bingo
/// spotlight often), then `len` seeded random ops.
pub fn sequence(i: usize, len: usize) -> Vec<SOp> {
    let a = SOp::alphabet();
    let mut ops: Vec<SOp> = match i % 5 {
        0 => vec![SOp::Start, SOp::Next],
        1 => vec![SOp::Jump(ShowPhase::Act3HotSeat), SOp::Next],
        2 => vec![SOp::Jump(ShowPhase::Act4Save2026), SOp::Next],
        // Intro + 3 family-total Over/Under rounds (open, reveal) -> Bingo.
        3 => std::iter::once(SOp::Jump(ShowPhase::Act5WrappedBingo)).chain(std::iter::repeat_n(SOp::Next, 7)).collect(),
        _ => vec![],
    };
    let mut x = (i as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ 0xd1b5_4a32_d192_ed03;
    ops.extend((0..len).map(|_| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        a[(x % a.len() as u64) as usize]
    }));
    ops
}

pub struct ShowFound {
    pub idx: usize,
    pub violation: Violation,
    pub trace: Vec<String>,
}

fn new_world(base: &Baseline) -> World {
    let w = World::new(base, crate::world::limits(base.quota));
    std::fs::write(w.data_dir.join("bingo.json"), bingo_json(&w.fx(Who::A).id, &w.fx(Who::B).id)).expect("write bingo.json");
    w
}

// Coverage evidence: a pass must not mean "the deep states were never reached".
static STEPS: Mutex<BTreeSet<(ShowPhase, ShowStep)>> = Mutex::new(BTreeSet::new());
static SCORED_REVEALS: AtomicUsize = AtomicUsize::new(0);
static RECLAIMS_MID_ROUND: AtomicUsize = AtomicUsize::new(0);
static CLOSES_MID_ROUND: AtomicUsize = AtomicUsize::new(0);
static FORGED: AtomicUsize = AtomicUsize::new(0);
static BINGO_REVEALS: AtomicUsize = AtomicUsize::new(0);

fn cover(pa: &Pace, pb: &Pace, op: SOp) {
    if let Ok(mut s) = STEPS.lock() {
        s.insert((pa.phase, pa.step));
    }
    let open_answered = pb.step.is_open() && pb.round.is_some();
    match op {
        _ if op.is_gm() && pa.scores.values().sum::<i64>() > pb.scores.values().sum::<i64>() => {
            SCORED_REVEALS.fetch_add(1, Ordering::Relaxed);
        }
        SOp::JoinA(_) | SOp::JoinB(_) if open_answered => {
            RECLAIMS_MID_ROUND.fetch_add(1, Ordering::Relaxed);
        }
        SOp::Close(_) if open_answered => {
            CLOSES_MID_ROUND.fetch_add(1, Ordering::Relaxed);
        }
        SOp::RoomForge(..) => {
            FORGED.fetch_add(1, Ordering::Relaxed);
        }
        SOp::BingoStamp | SOp::BingoSpot(_) if pb.step == ShowStep::BingoSpotlight => {
            BINGO_REVEALS.fetch_add(1, Ordering::Relaxed);
        }
        _ => {}
    }
}

/// One line of coverage evidence for the summary.
pub fn coverage() -> String {
    let steps = STEPS.lock().map(|s| s.len()).unwrap_or(0);
    let legal: usize = ShowPhase::ALL.iter().map(|p| p.steps().len()).sum();
    format!(
        "reached {steps}/{legal} legal phase/step states; {} scoring transitions, {} seat reclaims and {} disconnects mid-round, {} forged GM frames on /ws/room, {} bingo stamp/spotlight reveals",
        SCORED_REVEALS.load(Ordering::Relaxed),
        RECLAIMS_MID_ROUND.load(Ordering::Relaxed),
        CLOSES_MID_ROUND.load(Ordering::Relaxed),
        FORGED.load(Ordering::Relaxed),
        BINGO_REVEALS.load(Ordering::Relaxed),
    )
}

/// Returns (sequences, findings, self-check failures).
pub fn run(base: &Baseline, seqs: usize, len: usize, threads: usize) -> (usize, Vec<ShowFound>, Vec<String>) {
    let next = AtomicUsize::new(0);
    let found: Mutex<Vec<ShowFound>> = Mutex::new(Vec::new());
    let self_fail: Mutex<Vec<String>> = Mutex::new(Vec::new());
    std::thread::scope(|s| {
        for t in 0..threads.max(1) {
            let (next, found, self_fail) = (&next, &found, &self_fail);
            s.spawn(move || {
                let mut rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
                let mut world = new_world(base);
                if t == 0 {
                    for e in rt.block_on(self_check(&world)) {
                        self_fail.lock().unwrap().push(e);
                    }
                }
                loop {
                    let i = next.fetch_add(1, Ordering::SeqCst);
                    if i >= seqs {
                        break;
                    }
                    let ops = sequence(i, len);
                    let out = std::panic::catch_unwind(AssertUnwindSafe(|| rt.block_on(scenario(&world, &ops))));
                    match out {
                        Ok(Some((violation, trace))) => found.lock().unwrap().push(ShowFound { idx: i, violation, trace }),
                        Ok(None) => {}
                        Err(p) => {
                            let msg = p.downcast_ref::<String>().cloned().or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default();
                            let trace = ops.iter().enumerate().map(|(n, o)| format!("{}. {}", n + 1, o.describe())).collect();
                            found.lock().unwrap().push(ShowFound {
                                idx: i,
                                violation: Violation { key: "SH1|panic|-".into(), detail: format!("the server panicked: {msg}") },
                                trace,
                            });
                            rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
                            world = new_world(base);
                        }
                    }
                }
            });
        }
    });
    (seqs, found.into_inner().unwrap(), self_fail.into_inner().unwrap())
}

/// Positive controls: (1) a scripted show reaches every phase, scores a
/// correct answer and keeps it across a reclaim; (2) the checkers are not
/// vacuous: a leaked answer key, a broadcast of host cues and an unrevealed
/// bingo cell must each be flagged.
async fn self_check(world: &World) -> Vec<String> {
    let mut fails = Vec::new();
    let state = &world.state;
    let mut r = fresh(world).await;
    let mut phases = BTreeSet::new();
    let script = [SOp::Start, SOp::Next, SOp::AnswerRight(0), SOp::JoinA(2), SOp::Close(0), SOp::Reveal];
    for op in script {
        let before = lobby::snapshot(state).await.show_state;
        exec(state, &mut r, op).await;
        if let Some((p, d)) = check(state, &mut r, op, &before).await.into_iter().next() {
            fails.push(format!("scripted control {op:?} tripped {p}: {d}"));
        }
    }
    let s = lobby::snapshot(state).await.show_state;
    let score = s.scores.get(&r.a).copied().unwrap_or(0);
    if score < rewind_rumble_server::show::points::CORRECT {
        fails.push(format!("control: Alice answered correctly then reclaimed her seat, but scored {score} ({:?})", s.view.step()));
    }
    for _ in 0..200 {
        let before = lobby::snapshot(state).await.show_state;
        phases.insert(before.view.phase());
        if before.view.phase() == ShowPhase::Lobby && phases.len() > 1 {
            break;
        }
        for op in [SOp::AnswerRight(1), SOp::Coop(1), SOp::Mash(1), SOp::BingoStamp, SOp::Next] {
            let before = lobby::snapshot(state).await.show_state;
            exec(state, &mut r, op).await;
            if let Some((p, d)) = check(state, &mut r, op, &before).await.into_iter().next() {
                fails.push(format!("scripted walk {op:?} tripped {p}: {d}"));
            }
        }
    }
    if phases.len() != ShowPhase::ALL.len() {
        fails.push(format!("control walk only reached {phases:?}"));
    }
    // Non-vacuity of SH3.
    *state.lobby.state.lock().await = LobbyState::default();
    let mut r = fresh(world).await;
    for op in [SOp::Start, SOp::Next] {
        exec(state, &mut r, op).await;
    }
    let open = serde_json::to_value(lobby::snapshot(state).await.show_state).unwrap();
    exec(state, &mut r, SOp::Reveal).await;
    let revealed = serde_json::to_value(lobby::snapshot(state).await.show_state).unwrap();
    let mut forged = open.clone();
    forged["revealData"] = revealed["revealData"].clone();
    if public_leak(&open, None, None).is_some() || public_leak(&forged, None, None).is_none() {
        fails.push("SH3 checker: an open round with revealData was not flagged (or a clean one was)".into());
    }
    let cell_leak = json!({"phase": "act5_wrapped_bingo", "step": "bingo_spotlight", "bingoSpotlight": {"memberIndex": 0, "cells": [{"index": 3, "text": "x", "state": "done"}]}});
    if public_leak(&cell_leak, Some(&BTreeMap::new()), Some(&BTreeMap::new())).is_none() {
        fails.push("SH3 checker: an unstamped bingo cell showing `done` was not flagged".into());
    }
    let before = lobby::snapshot(state).await.show_state;
    let _ = state.lobby.tx.send(RoomServerMessage::ShowHostCues { cues: Box::new(lobby::host_cues(state).await) });
    if !check(state, &mut r, SOp::Move(0), &before).await.iter().any(|(p, _)| *p == "SH3") {
        fails.push("SH3 checker: a broadcast of show-host-cues was not flagged".into());
    }
    fails
}
