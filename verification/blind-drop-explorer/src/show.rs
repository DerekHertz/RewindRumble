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
//! * SH5 every host transition sends the GM fresh cues for the new version,
//!   and full-state frames (`snapshot`, `show-state`, `show-host-cues`) leave
//!   the server with strictly increasing `rev`.
//! * SH6 pacing: `version` never decreases; a successful `show-start` /
//!   `show-reset-lobby` always bumps it; a command with a stale
//!   `expectVersion` (next, skip, reveal, unfreeze, force-launch) changes
//!   nothing; a double-click (same `expectVersion` twice) advances once.
//! * SH7 a frame from a superseded or kicked socket (sent before its close
//!   was processed) changes nothing: no seat claim, no answer, no co-op input.
//! * SH8 a reveal's `points` equal the scoreboard delta it caused (a replayed
//!   round shows `{}`), and a replayed round has a fresh `roundId`.
//! * SH9 a reveal's `seatPicks` equal exactly the final accepted answers the
//!   GM saw (`liveAnswers`) just before it, write-in text stripped, and stay
//!   frozen while the round sits revealed. (While open, `seatPicks` is an
//!   SH3 answer key.)
//! * SH10 (D-24 round timer, on a manual clock moved by `Tick` ops through
//!   `lobby::advance_clock`): `roundTimer` exists iff a quiz round is open,
//!   with `remainingMs <= totalMs <= 10 min`, `allIn` never while paused
//!   and never on a clock showing 0 (the beat always runs its full length);
//!   a tick never moves an untimed step or a paused countdown (stale or
//!   frozen timers never fire) and never moves a running countdown that is
//!   not due; a due countdown or a finished all-in beat MUST reveal, and an
//!   auto-reveal is exactly one version bump from that round's open step to
//!   its reveal (same round id; SH8/SH9 then check its points and picks);
//!   pause freezes `remainingMs` and cancels `allIn`; extend never shrinks
//!   the clock, cancels `allIn`, and a moved clock is always broadcast as a
//!   new `version`; a timer command with a stale `expectVersion` changes nothing.
//!   (Room frames may start the all-in beat but never reveal: SH2.)
//! * SH11 (D-26): `livePicks` exists iff an Act 3 Hot Seat vote is open, and
//!   then equals exactly the recorded picks (Receipts / Freeze Frame stay
//!   secret until the reveal). Act 4's Mission Control (D-30 shouted
//!   orders): no room-visible frame carries a gadget, an order's `text` or
//!   `want`; each phone's own view (`lobby::show_state_for`) holds only its
//!   own gadgets and the orders it owns or holds, with text only on the ones
//!   it holds, and never the text of its own gadget's order while 2+ phones
//!   are connected (PR #61); every Mission Control frame still queued for a
//!   phone (including one held back up to 3 ops, as on a lagging socket,
//!   after the GM moved on) obeys the same rule as written, and one written
//!   after Mission Control was left and reopened keeps its own visit's share
//!   (`missionVisit`), never the new visit's gadgets or orders (PR #61
//!   re-check); a phone whose socket closes before an order's deadline has
//!   it cancelled, never charged as a miss, even when the deadline tick runs
//!   while `lobby::disconnect` still waits for the roster (`CloseRaced`, PR
//!   #61 re-check); GM cues (also what a
//!   reconnecting `/ws/gm` gets) never carry an order's text or a gadget
//!   label; fuel stays 0-100 and room input never lowers it or charges a
//!   miss (only an expired order on the clock does); after a tick no live
//!   order has an offline owner or holder (never stranded); `advancing` (the
//!   celebratory beat) runs iff the step's goal is met (a full tank / a
//!   charged vault); only a tick ends the beat, as exactly one version bump
//!   to the next step (never "forced"), and a tick past a full beat MUST
//!   advance; once launched, the rocket never launches again (no double
//!   launch, no double team bonus).
//! * SH12 (D-27 Act 3 Feud rounds, `who_wrote_that` / `survey_says`, seeded
//!   from a validated Feud bank incl. a tied #1): while one is open, no
//!   room-visible frame (recursively, anywhere in it) carries `livePicks`, the
//!   author, any vote count or total, a winner/majority id or scoring flag, and
//!   the prompt/choices keep the open shape; at its reveal every approved bank
//!   answer is on the board with its bank count, the tally has one row per
//!   choice and equals the recorded picks, the winners are exactly the seats
//!   that picked ANY tied #1 answer (or the author), each winner gets
//!   `CORRECT` and the earliest correct arrival (observed by the explorer) the
//!   fastest bonus; the explorer's own scored-round set decides first reveal
//!   (`alreadyScored: false`, exact scoreboard delta) vs replay
//!   (`alreadyScored: true`, `{}`, no delta).
//! * SH13 (PR #82, sequence-acked dial sends): a phone's dial frames carry a
//!   `seq`; each dial's `dialAck`, as its owner's phone sees it, never goes
//!   down within a Mission Control visit (checked after every op against the
//!   highest ack seen so far); a dial frame whose `seq` is at or below the
//!   ack (a repeat or a late send) changes nothing: not the knob, not the
//!   ack, not the order it names (which stays open, even when the frame
//!   carries its wanted value), the tank or the done/missed counts; and a
//!   frame one above the ack from the dial's live owner is applied and acked.
//! * SH14 (#95, everyone plays before launch): the Mission Control tank
//!   fills (the switchboard's auto-advance starts) only once every seat of
//!   the visit's crew has shouted an order someone filled AND filled someone
//!   else's order on its own gadget, judged from the explorer's own model
//!   (crew = seats seen connected during the visit, credits from the finished
//!   orders, GM excuses from `show-coop-excuse`, a model clock). Only a GM
//!   excuse, or a dropped phone whose grace ([`SEAT_GRACE_MS`]) has certainly
//!   run out, lets a seat off; an excuse forged on `/ws/room` changes nothing.
//!   The tank (#98 review): `ordersToFill` never shrinks within a visit, so
//!   meeting it with no misses means the fuel shows 99%+; the fuel shown
//!   equals the explorer's own ledger of the done/missed counts (a full tank
//!   held for the crew is never drained by an expired order); and a full
//!   tank waits on nobody, not even a phone that joins during its beat.
//!   The tank state (#98 round 2): the public `tank` moves only forward
//!   (filling -> held -> full); it equals the explorer's own state machine
//!   (the ledger is in: held while `waitingOn` names someone, else full;
//!   held is full once nobody is waited on); fuel and `ordersToFill` change
//!   only while filling;
//!   held always shows 99% with someone waited on and no beat; full always
//!   shows 100% with the beat, nobody waited on, and never changes again.

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use rewind_rumble_server::lobby::{self, Channel, LobbyState, Outbound, RoomServerMessage};
use rewind_rumble_server::show::{
    points, Act5View, AnswerView, CoopState, GadgetKind, DIAL_MAX, FUEL_FULL, LiveAnswer, MISS_FUEL, SEAT_GRACE_MS, RevealData, RevealSeatPick, RoundKind, ShowPhase,
    ShowPrompt, ShowStateSnapshot, ShowStep, ShowView, TankState, TimerConfig, TIMER_MAX_REMAINING_MS,
};
use rewind_rumble_server::feud::{validate_survey_says, validate_who_wrote_that, FeudBank, SurveySaysAnswer, SurveySaysInput, WhoWroteThatInput};
use rewind_rumble_server::AppState;
use serde_json::{json, Value};
use tokio::sync::broadcast;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::explore::Violation;
use crate::world::{Baseline, Who, World};

const CONNS: usize = 3;
/// How many ops a lagging socket may still be holding Mission Control frames from.
const HELD_OPS: usize = 3;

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
    /// #95: `show-coop-excuse` for Bob.
    Excuse,
}

/// A pacing command sent with an explicit `expectVersion`.
#[derive(Clone, Copy, Debug)]
pub enum Paced {
    Next,
    Skip,
    Reveal,
    Unfreeze,
    ForceLaunch,
}

impl Paced {
    fn ty(self) -> &'static str {
        match self {
            Paced::Next => "show-next",
            Paced::Skip => "show-skip",
            Paced::Reveal => "show-reveal",
            Paced::Unfreeze => "show-unfreeze",
            Paced::ForceLaunch => "show-force-launch",
        }
    }
}

/// SH13: the `seq` a [`SOp::Dial`] frame carries, against the dial's `dialAck`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DialSeq {
    /// `dialAck + 1`: must be applied and acked.
    Fresh,
    /// `dialAck` again (a re-sent or duplicated frame): must change nothing.
    Repeat,
    /// Below `dialAck` (a late frame), or 0: must change nothing.
    Stale,
}

impl DialSeq {
    fn seq(self, ack: u64) -> u64 {
        match self {
            DialSeq::Fresh => ack + 1,
            DialSeq::Repeat => ack,
            DialSeq::Stale => ack.saturating_sub(1),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub enum SOp {
    Start,
    Next,
    NextStale,
    /// `expectVersion` older/newer than the show: must change nothing.
    Stale(Paced),
    /// The same click delivered twice with the current `expectVersion`.
    DoubleClick(Paced),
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
    /// D-27: pick a #1 answer tied with the host's `correctChoiceId` (else any wrong one).
    AnswerTie(usize),
    Coop(usize),
    /// D-30: a wrong move on one of this phone's own gadgets (free, no penalty).
    CoopKnock(usize),
    /// PR #82: this phone sets its own dial to a value other than the knob's
    /// (the wanted one when an order is on it), with the `seq` this names.
    Dial(usize, DialSeq),
    /// D-30 (PR #61 re-check 6): the right move for the order this phone holds,
    /// made from the owner's phone but naming an order that is no longer live
    /// (the newest finished one, else none): a queued total for an order the
    /// server called off. It must complete nothing (`orderId` scoping).
    CoopMisnamed(usize),
    Mash(usize),
    React(usize),
    Emote(usize),
    Move(usize),
    HatCrown(usize),
    RoomForge(usize, Forge),
    /// D-24: GM pauses / resumes / adds 15s to the countdown.
    TimerPause,
    TimerResume,
    TimerExtend,
    /// D-24: `show-timer-extend` / `show-timer-pause` with a stale `expectVersion`.
    TimerStale,
    /// D-24: the (manual) clock moves `ms` forward and the waker fires.
    Tick(u64),
    /// D-30 (PR #61 re-check): socket `c` closes and, in Mission Control,
    /// the clock moves `ms` and the waker fires WHILE `lobby::disconnect` is
    /// still running (blocked on the roster: the store lock is held).
    /// Elsewhere it is a plain close.
    CloseRaced(usize, u64),
    /// #95: the GM stops waiting on seat 0 (Alice) or 1 (Bob).
    CoopExcuse(usize),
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
        for p in [Paced::Next, Paced::Skip, Paced::Reveal, Paced::Unfreeze, Paced::ForceLaunch] {
            v.push(SOp::Stale(p));
            v.push(SOp::DoubleClick(p));
        }
        v.push(SOp::DoubleClick(Paced::ForceLaunch));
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
                SOp::AnswerTie(c),
                SOp::Coop(c),
                SOp::Coop(c),
                SOp::Coop(c),
                SOp::CoopKnock(c),
                SOp::Dial(c, DialSeq::Fresh),
                SOp::Dial(c, DialSeq::Repeat),
                SOp::Dial(c, DialSeq::Stale),
                SOp::CoopMisnamed(c),
                SOp::Mash(c),
                SOp::Mash(c),
                SOp::React(c),
                SOp::Emote(c),
                SOp::Move(c),
                SOp::HatCrown(c),
            ]);
        }
        v.extend([SOp::CoopExcuse(0), SOp::CoopExcuse(1)]);
        for f in [Forge::Reveal, Forge::Next, Forge::Jump, Forge::Start, Forge::SetPhase, Forge::ForceLaunch, Forge::Reset, Forge::Bingo, Forge::Excuse] {
            v.push(SOp::RoomForge(0, f));
        }
        v.extend([SOp::TimerPause, SOp::TimerResume, SOp::TimerResume, SOp::TimerExtend, SOp::TimerStale]);
        v.extend([SOp::Tick(500), SOp::Tick(1_000), SOp::Tick(2_000), SOp::Tick(2_000), SOp::Tick(20_000), SOp::Tick(61_000)]);
        v.extend([SOp::CloseRaced(1, 12_000), SOp::CloseRaced(0, 2_000)]);
        v
    }

    /// The clock moves during this op (so the show may move and misses may be charged).
    fn ticks(self) -> bool {
        matches!(self, SOp::Tick(_) | SOp::CloseRaced(..))
    }

    fn is_gm(self) -> bool {
        matches!(
            self,
            SOp::Start
                | SOp::Next
                | SOp::NextStale
                | SOp::Stale(_)
                | SOp::DoubleClick(_)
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
                | SOp::TimerPause
                | SOp::TimerResume
                | SOp::TimerExtend
                | SOp::TimerStale
                | SOp::CoopExcuse(_)
        )
    }

    pub fn kind(self) -> String {
        match self {
            SOp::Jump(p) => format!("show-jump-act:{}", phase_name(p)),
            SOp::LegacySetPhase(p) => format!("set-phase:{}", phase_name(p)),
            SOp::RoomForge(_, f) => format!("room-forged:{f:?}"),
            SOp::Stale(p) => format!("stale:{}", p.ty()),
            SOp::DoubleClick(p) => format!("double-click:{}", p.ty()),
            SOp::Tick(ms) => format!("tick:{ms}"),
            SOp::CloseRaced(_, ms) => format!("close-raced:{ms}"),
            SOp::Dial(_, k) => format!("dial-seq:{k:?}"),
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
            SOp::Stale(p) => gm(&format!("{} {{expectVersion: stale}}", p.ty())),
            SOp::DoubleClick(p) => gm(&format!("{} {{expectVersion: current}} x2 (double-click)", p.ty())),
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
            SOp::AnswerTie(c) => room(c, "show-submit-answer <the other tied #1 answer>"),
            SOp::Coop(c) => room(c, "show-coop-input switchboard <the order this phone holds, done from the owner's phone>"),
            SOp::CoopKnock(c) => room(c, "show-coop-input switchboard <a wrong move on this phone's own gadget>"),
            SOp::Dial(c, k) => room(
                c,
                &format!(
                    "show-coop-input switchboard <this phone's dial to a new value (the order's when one is on it), seq = {}>",
                    match k {
                        DialSeq::Fresh => "dialAck + 1",
                        DialSeq::Repeat => "dialAck",
                        DialSeq::Stale => "dialAck - 1",
                    }
                ),
            ),
            SOp::CoopMisnamed(c) => room(c, "show-coop-input switchboard <the held order's right move, from the owner's phone, naming an order that is not live>"),
            SOp::Mash(c) => room(c, "show-coop-input vault mash"),
            SOp::React(c) => room(c, "show-react crushed_it"),
            SOp::Emote(c) => room(c, "emote toot"),
            SOp::Move(c) => room(c, "move"),
            SOp::HatCrown(c) => room(c, "swap-hat crown"),
            SOp::RoomForge(c, f) => room(c, &format!("FORGED GM frame {f:?}")),
            SOp::TimerPause => gm("show-timer-pause {paused: true}"),
            SOp::TimerResume => gm("show-timer-pause {paused: false}"),
            SOp::TimerExtend => gm("show-timer-extend {addMs: 15000}"),
            SOp::TimerStale => gm("show-timer-extend {addMs: 15000, expectVersion: stale}"),
            SOp::CoopExcuse(s) => gm(&format!("show-coop-excuse {}", if s == 0 { "Alice" } else { "Bob" })),
            SOp::Tick(ms) => format!("clock +{ms}ms, auto-reveal waker fires   (lobby::advance_clock)"),
            SOp::CloseRaced(c, ms) => format!("socket c{c} closes; mid-disconnect (roster pending) the clock moves +{ms}ms and the waker fires   (lobby::disconnect || lobby::advance_clock)"),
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
        SOp::Stale(p) => json!({"type": p.ty(), "expectVersion": version.wrapping_sub(1)}),
        SOp::DoubleClick(p) => json!({"type": p.ty(), "expectVersion": version}),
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
        SOp::TimerPause => json!({"type": "show-timer-pause", "paused": true}),
        SOp::TimerResume => json!({"type": "show-timer-pause", "paused": false}),
        SOp::TimerExtend => json!({"type": "show-timer-extend", "addMs": 15_000}),
        SOp::TimerStale => json!({"type": "show-timer-extend", "addMs": 15_000, "expectVersion": version.wrapping_sub(1)}),
        SOp::CoopExcuse(s) => json!({"type": "show-coop-excuse", "seatId": if s == 0 { "__A__" } else { "__B__" }}),
        SOp::RoomForge(_, f) => match f {
            Forge::Reveal => json!({"type": "show-reveal"}),
            Forge::Next => json!({"type": "show-next"}),
            Forge::Jump => json!({"type": "show-jump-act", "phase": "finale_awards"}),
            Forge::Start => json!({"type": "show-start"}),
            Forge::SetPhase => json!({"type": "set-phase", "phase": "finale-awards"}),
            Forge::ForceLaunch => json!({"type": "show-force-launch"}),
            Forge::Reset => json!({"type": "show-reset-lobby"}),
            Forge::Bingo => json!({"type": "show-bingo-action", "action": "stamp_all"}),
            Forge::Excuse => json!({"type": "show-coop-excuse", "seatId": "__B__"}),
        },
        _ => return None,
    })
}

/// Field names that are answer keys (or host-only data).
pub const ANSWER_KEYS: [&str; 7] = ["revealData", "correctChoiceId", "actualValue", "correctSide", "surveyTally", "liveAnswers", "seatPicks"];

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
    if show.get("livePicks").is_some() && !(show["phase"] == "act3_hot_seat" && show["step"] == "vote") {
        return Some(format!("`livePicks` is public at step {} of {} (only an open Hot Seat vote may show picks)", show["step"], show["phase"]));
    }
    if show["coopState"]["gadgets"].as_array().is_some_and(|g| !g.is_empty()) {
        return Some("Act 4 gadgets reached a room-wide frame".into());
    }
    if let Some(orders) = show["coopState"]["orders"].as_array() {
        if orders.iter().any(|o| o.get("text").is_some() || o.get("want").is_some()) {
            return Some("an Act 4 order's text/want reached a room-wide frame (the TV)".into());
        }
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
    let open_round = s.view.quiz().is_some() && step.is_open();
    if s.round_timer.is_some() != open_round {
        return Some(format!("SH10: roundTimer present={} at {phase:?}/{step:?}", s.round_timer.is_some()));
    }
    None
}

/// SH10 on one snapshot's countdown.
fn timer_error(s: &ShowStateSnapshot) -> Option<String> {
    let t = s.round_timer?;
    if t.remaining_ms > t.total_ms || t.total_ms > TIMER_MAX_REMAINING_MS {
        return Some(format!("countdown out of bounds: {t:?}"));
    }
    if t.all_in && t.paused {
        return Some(format!("allIn while paused: {t:?}"));
    }
    if t.all_in && t.remaining_ms == 0 {
        return Some(format!("the all-in beat outlived the clock (0:00 shown before the reveal): {t:?}"));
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
    /// Round ids opened this scenario (a new visit must get a new id).
    round_ids: BTreeSet<String>,
    /// D-27: the explorer's OWN record of which Feud rounds (by prompt) this
    /// run has already revealed and scored. Never read from `alreadyScored`.
    scored_rounds: HashSet<String>,
    /// D-27: arrival order of each seat's latest accepted answer in the round
    /// visit `answer_round`, observed from the GM's recorded answers op by op.
    answer_round: Option<String>,
    answer_order: BTreeMap<String, u64>,
    answer_seq: u64,
    last_rev: Option<u64>,
    last_cue_rev: Option<u64>,
    /// Mission Control frames from the last [`HELD_OPS`] ops, still unwritten on a lagging socket.
    held: VecDeque<Vec<(RoomServerMessage, Vec<u64>)>>,
    /// SH13: the highest `dialAck` any phone has seen per (visit, dial).
    dial_acks: BTreeMap<(u64, String), u64>,
    /// SH14: the lobby's manual clock, moved only by the explorer's ops.
    clock: i64,
    /// SH14: the Mission Control visit `crew` and `credited` belong to.
    crew_visit: u64,
    /// SH14: the explorer's own model of the visit's crew.
    crew: BTreeMap<String, CrewSeat>,
    /// SH14: finished orders already credited (by id).
    credited: BTreeSet<String>,
    /// SH14 (#98 review): the explorer's own fuel ledger for `crew_visit`.
    tank: Tank,
}

/// SH14 (#98 review): the explorer's own fuel ledger for a Mission Control
/// visit, kept from the public done/missed counts and the D-30 rule (done:
/// `+ceil(FUEL_FULL / ordersToFill)`, capped; miss: `-MISS_FUEL`, floor 0)
/// plus #98's tank state: fuel moves only while filling.
#[derive(Clone, Debug, Default)]
struct Tank {
    fuel_milli: u32,
    done: u32,
    missed: u32,
    /// The explorer's own tank state machine (see [`tank_error`]).
    state: TankState,
}

/// SH14: one seat of the explorer's crew model for a Mission Control visit.
#[derive(Clone, Debug, Default)]
struct CrewSeat {
    shouted: bool,
    worked: bool,
    /// A LOWER bound on when the server found this seat gone: the clock
    /// before the op after which it was first seen disconnected.
    offline_since: Option<i64>,
    excused: bool,
}

async fn send(state: &AppState, conn: u64, channel: Channel, v: &Value) {
    lobby::handle_text(state, conn, channel, &v.to_string()).await;
}

async fn exec(state: &AppState, r: &mut Run, op: SOp) {
    if let SOp::Tick(ms) = op {
        lobby::advance_clock(state, ms).await;
        r.clock += ms as i64;
        return;
    }
    let snap = lobby::snapshot(state).await.show_state;
    let cues = lobby::host_cues(state).await;
    if let Some(mut frame) = gm_frame(op, snap.version) {
        for key in ["memberId", "seatId"] {
            if frame[key] == "__A__" {
                frame[key] = json!(r.a);
            } else if frame[key] == "__B__" {
                frame[key] = json!(r.b);
            }
        }
        match op {
            SOp::RoomForge(c, _) => send(state, r.ids[c], Channel::Room, &frame).await,
            SOp::DoubleClick(_) => {
                send(state, r.gm, Channel::Gm, &frame).await;
                send(state, r.gm, Channel::Gm, &frame).await;
            }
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
        SOp::CloseRaced(c, ms) => {
            if r.rx[c].is_none() {
                return;
            }
            let id = r.ids[c];
            if snap.view.step() != ShowStep::Stage1Switchboard {
                lobby::disconnect(state, id).await;
            } else {
                // Hold the store so `disconnect` parks on the roster after its
                // first critical section; the waker fires in that gap.
                let store = state.store.lock().await;
                let task = tokio::spawn({
                    let state = state.clone();
                    async move { lobby::disconnect(&state, id).await }
                });
                while live_conn(state, id).await {
                    tokio::task::yield_now().await;
                }
                lobby::advance_clock(state, ms).await;
                r.clock += ms as i64;
                drop(store);
                task.await.expect("disconnect task");
            }
            r.rx[c] = None;
            return;
        }
        SOp::Reopen(c) => {
            // A closed socket, or one the server revoked (superseded/kicked), reconnects.
            if r.rx[c].is_none() || !live_conn(state, r.ids[c]).await {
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
        SOp::AnswerTie(c) => {
            let p = prompt.as_ref();
            let correct = cues.correct_choice_id.clone().unwrap_or_default();
            let spec = p.and_then(|p| feud_spec(&p.title));
            let top = spec.map(|f| f.answers.iter().map(|a| a.1).max().unwrap_or(0)).unwrap_or(u32::MAX);
            let tied = p.and_then(|p| {
                p.choices.iter().find(|ch| ch.id != correct && spec.is_some_and(|f| f.answers.iter().any(|a| a.0 == ch.label && a.1 == top)))
            });
            let pick = tied.or_else(|| p.and_then(|p| p.choices.iter().find(|ch| ch.id != correct))).map(|ch| ch.id.clone()).unwrap_or_else(|| "c0".into());
            room(c, json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": pick}))
        }
        SOp::AnswerStale(c) => room(c, json!({"type": "show-submit-answer", "roundId": "r0-a1-0", "choiceId": "c0"})),
        SOp::Coop(c) | SOp::CoopMisnamed(c) => {
            // The phone reads the order it holds aloud; the gadget's owner does
            // it (or, if the owner left, the holder does it themselves).
            let own = lobby::ownership(state).await;
            let conn_of = |seat: &str| own.seats.iter().find(|(s, _)| s == seat).and_then(|(_, conn)| *conn);
            let mine = coop_of_snap(&lobby::show_state_for(state, r.ids[c]).await);
            let me = own.conns.iter().find(|(id, _)| *id == r.ids[c]).and_then(|(_, s)| s.clone());
            let held = mine.as_ref().and_then(|cs| cs.orders.iter().find(|o| Some(&o.shown_to_seat_id) == me.as_ref() && o.want.is_some()).cloned());
            match held {
                Some(o) => {
                    let actor = conn_of(&o.owner_seat_id).unwrap_or(r.ids[c]);
                    let owner_view = coop_of_snap(&lobby::show_state_for(state, actor).await);
                    let gadget = owner_view.as_ref().and_then(|cs| cs.gadgets.iter().find(|g| g.id == o.gadget_id).cloned());
                    let want = o.want.clone().unwrap_or_else(|| unreachable!());
                    let value = match want.kind {
                        GadgetKind::Crank | GadgetKind::Squeeze => json!(want.count.unwrap_or(1)),
                        GadgetKind::Dial => json!(want.value.unwrap_or(0)),
                        GadgetKind::Wire => json!(gadget
                            .and_then(|g| g.wire_colors)
                            .and_then(|w| w.iter().position(|x| Some(x) == want.color.as_ref()))
                            .unwrap_or(0)),
                        GadgetKind::Lever | GadgetKind::BigButton => json!(true),
                    };
                    // The owner's phone names the visit of the frame it acted on, and the order it is for.
                    let visit = owner_view.as_ref().or(mine.as_ref()).map(|cs| cs.mission_visit);
                    // CoopMisnamed: the same move, but named for an order that has ended (or none showing).
                    let named = match op {
                        SOp::CoopMisnamed(_) => {
                            tally(&COOP_MISNAMED);
                            owner_view.as_ref().or(mine.as_ref()).and_then(|cs| cs.recent_orders.first()).map_or(Value::Null, |r| json!(r.id))
                        }
                        _ => json!(o.id),
                    };
                    (actor, json!({"type": "show-coop-input", "stage": "switchboard", "controlId": o.gadget_id, "value": value, "missionVisit": visit, "orderId": named}))
                }
                None => {
                    // Nothing to shout: fiddle with an own gadget (or a made-up one).
                    let visit = mine.as_ref().map(|cs| cs.mission_visit);
                    let g = mine.and_then(|cs| cs.gadgets.first().map(|g| g.id.clone())).unwrap_or_else(|| "g1".into());
                    room(c, json!({"type": "show-coop-input", "stage": "switchboard", "controlId": g, "value": true, "missionVisit": visit}))
                }
            }
        }
        SOp::CoopKnock(c) => {
            // A wrong move: a squeeze/crank count nobody asked for, a dial at 0.
            let mine = coop_of_snap(&lobby::show_state_for(state, r.ids[c]).await);
            let visit = mine.as_ref().map(|cs| cs.mission_visit);
            let g = mine.as_ref().and_then(|cs| cs.gadgets.iter().find(|g| !matches!(g.kind, GadgetKind::Lever | GadgetKind::BigButton)).map(|g| (g.id.clone(), g.kind)));
            let (id, value) = match g {
                Some((id, GadgetKind::Crank | GadgetKind::Squeeze)) => (id, json!(9)),
                Some((id, _)) => (id, json!(0)),
                None => ("g1".into(), json!(0)),
            };
            // Named for the gadget's live order (if any), so the wrong value is judged against it.
            let order = mine.as_ref().and_then(|cs| cs.orders.iter().find(|o| o.gadget_id == id).map(|o| o.id.clone()));
            room(c, json!({"type": "show-coop-input", "stage": "switchboard", "controlId": id, "value": value, "missionVisit": visit, "orderId": order}))
        }
        SOp::Dial(c, k) => {
            let frame = match dial_target(state, r, c).await {
                Some(t) => json!({"type": "show-coop-input", "stage": "switchboard", "controlId": t.id, "value": t.send, "missionVisit": t.visit, "orderId": t.order, "seq": k.seq(t.ack)}),
                None => {
                    // No dial on this phone: a frame for a made-up one (refused).
                    let visit = coop_of_snap(&lobby::show_state_for(state, r.ids[c]).await).map(|cs| cs.mission_visit);
                    json!({"type": "show-coop-input", "stage": "switchboard", "controlId": "g1", "value": 0, "missionVisit": visit, "orderId": null, "seq": 1})
                }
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

/// SH10 across one op (`before`/`after` are read at the manual clock).
fn timer_transition_error(op: SOp, before: &ShowStateSnapshot, after: &ShowStateSnapshot) -> Option<String> {
    let (tb, ta) = (before.round_timer, after.round_timer);
    let round_id = |s: &ShowStateSnapshot| s.view.quiz().and_then(|q| q.prompt.as_ref()).map(|p| p.round_id.clone());
    let moved = before.version != after.version || before.view.step() != after.view.step();
    match op {
        SOp::Tick(ms) => {
            let delay = TimerConfig::default().all_in_delay_ms;
            if matches!(before.view, ShowView::Act4Save2026(_)) {
                return None; // SH11
            }
            let Some(t) = tb else {
                return advance_tick_error(ms, before, after, moved);
            };
            if moved {
                tally(&AUTO_REVEALS);
                if t.all_in {
                    tally(&ALL_IN_REVEALS);
                }
                let due = t.all_in || (!t.paused && ms >= t.remaining_ms);
                let exact = after.version == before.version + 1
                    && after.view.phase() == before.view.phase()
                    && after.view.step().is_reveal()
                    && round_id(after) == round_id(before);
                if !due {
                    return Some(format!("a tick of {ms}ms revealed a round that was not due: {t:?}"));
                }
                if !exact {
                    return Some(format!("an auto-reveal was not exactly open -> reveal of the same round: v{} {:?} -> v{} {:?}", before.version, before.view.step(), after.version, after.view.step()));
                }
                return None;
            }
            if t.paused {
                tally(&PAUSED_TICKS);
                if ta != tb {
                    return Some(format!("a paused countdown moved: {tb:?} -> {ta:?}"));
                }
            }
            if (!t.paused && ms >= t.remaining_ms) || (t.all_in && ms >= delay) {
                return Some(format!("a due countdown did not reveal after {ms}ms: {t:?}"));
            }
            None
        }
        SOp::TimerPause => match (tb, ta) {
            (Some(b), Some(a)) if a.all_in || !a.paused || a.remaining_ms != b.remaining_ms => Some(format!("pause did not freeze the countdown cleanly: {b:?} -> {a:?}")),
            _ => None,
        },
        SOp::TimerExtend => match (tb, ta) {
            (Some(b), Some(a)) if a.remaining_ms < b.remaining_ms || a.all_in => Some(format!("extend shrank the clock or kept allIn: {b:?} -> {a:?}")),
            (Some(b), Some(a)) if a != b && after.version == before.version => Some(format!("extend moved the clock without a new version (screens keep the old deadline): {b:?} -> {a:?}")),
            _ => None,
        },
        _ => None,
    }
}

/// SH10 (D-29): on an untimed step only a running, due post-reveal
/// auto-advance may move the show, by exactly one version, off a scored
/// reveal; a held (paused) countdown never moves; a due one always fires.
fn advance_tick_error(ms: u64, before: &ShowStateSnapshot, after: &ShowStateSnapshot, moved: bool) -> Option<String> {
    let Some(a) = before.advance_timer else {
        return moved.then(|| format!("a tick moved an untimed step {:?} -> {:?} (a stale timer fired)", before.view.step(), after.view.step()));
    };
    if a.all_in {
        return Some(format!("an auto-advance countdown carried allIn: {a:?}"));
    }
    if !before.view.step().is_reveal() {
        return Some(format!("an auto-advance countdown ran outside a reveal ({:?}): {a:?}", before.view.step()));
    }
    let due = !a.paused && ms >= a.remaining_ms;
    if !moved {
        if a.paused && after.advance_timer != before.advance_timer {
            return Some(format!("a paused auto-advance moved: {a:?} -> {:?}", after.advance_timer));
        }
        return due.then(|| format!("a due auto-advance did not fire after {ms}ms: {a:?}"));
    }
    if !due {
        return Some(format!("a tick of {ms}ms auto-advanced a reveal that was not due: {a:?}"));
    }
    if after.version != before.version + 1 || after.view.step().is_reveal() {
        return Some(format!("an auto-advance was not exactly one Next off the reveal: v{} {:?} -> v{} {:?}", before.version, before.view.step(), after.version, after.view.step()));
    }
    tally(&AUTO_ADVANCES);
    None
}

/// SH11: a tick in Act 4 moves the show only to end a running beat, exactly
/// one step forward and never "forced"; a tick past a full beat must.
fn coop_tick_error(ms: u64, step: ShowStep, cs: &CoopState, before: &ShowStateSnapshot, after: &ShowStateSnapshot) -> Option<String> {
    let moved = before.version != after.version || before.view.step() != after.view.step();
    if !moved {
        return (cs.advancing && ms >= TimerConfig::default().coop_advance_ms).then(|| format!("a {ms}ms tick outlasted the {step:?} beat but nothing advanced"));
    }
    if !cs.advancing {
        return Some(format!("a tick moved Act 4 {step:?} with no goal met (a stale/cancelled beat fired)"));
    }
    let ShowView::Act4Save2026(ca) = &after.view else { return Some("an Act 4 auto-advance left the act".into()) };
    let want = match step {
        ShowStep::Stage1Switchboard => ShowStep::Stage2VaultLaunch,
        ShowStep::Stage2VaultLaunch => ShowStep::Launched,
        other => return Some(format!("a tick moved Act 4 from {other:?}")),
    };
    if ca.step != want || after.version != before.version + 1 {
        return Some(format!("an auto-advance went v{} {step:?} -> v{} {:?} (want exactly one bump to {want:?})", before.version, after.version, ca.step));
    }
    let forced = if want == ShowStep::Launched { ca.coop_state.launch_forced } else { ca.coop_state.switchboard_forced };
    if forced {
        return Some(format!("an earned auto-advance to {want:?} was marked forced (half bonus)"));
    }
    match want {
        ShowStep::Launched => tally(&COOP_AUTO_LAUNCHES),
        _ => tally(&COOP_AUTO_ADVANCES),
    };
    None
}

/// SH11 (PR #61 re-check): `leaving` closed its socket while its open
/// orders still had time left, so even if the deadline tick of `ms` ran
/// while the drop was still being handled, none of those orders may be
/// charged as a miss (they are cancelled). Other orders, and ones dealt to
/// the remaining phones after the drop, may expire as usual.
pub fn raced_close_error(leaving: Option<&str>, ms: u64, before: &ShowStateSnapshot, after: &ShowStateSnapshot) -> Option<String> {
    let (ShowView::Act4Save2026(vb), ShowView::Act4Save2026(va)) = (&before.view, &after.view) else { return None };
    if vb.step != ShowStep::Stage1Switchboard || va.step != ShowStep::Stage1Switchboard || vb.coop_state.mission_visit != va.coop_state.mission_visit {
        return None;
    }
    let leaving = leaving?;
    let theirs: Vec<&str> = vb
        .coop_state
        .orders
        .iter()
        .filter(|o| (o.owner_seat_id == leaving || o.shown_to_seat_id == leaving) && o.remaining_ms > 0)
        .map(|o| o.id.as_str())
        .collect();
    if vb.coop_state.orders.iter().any(|o| theirs.contains(&o.id.as_str()) && o.remaining_ms <= ms) {
        tally(&COOP_RACED_CLOSES);
    }
    let missed_before: Vec<&str> = vb.coop_state.recent_orders.iter().filter(|r| !r.done).map(|r| r.id.as_str()).collect();
    let charged: Vec<&str> = va
        .coop_state
        .recent_orders
        .iter()
        .filter(|r| !r.done && theirs.contains(&r.id.as_str()) && !missed_before.contains(&r.id.as_str()))
        .map(|r| r.id.as_str())
        .collect();
    (!charged.is_empty()).then(|| {
        format!(
            "{leaving} closed with {theirs:?} still open, yet the tick that ran mid-disconnect (+{ms}ms) charged {charged:?} as misses: {}% ({} missed) -> {}% ({} missed)",
            vb.coop_state.fuel, vb.coop_state.orders_missed, va.coop_state.fuel, va.coop_state.orders_missed
        )
    })
}

/// SH11 (PR #61 re-check): a Mission Control frame from another visit than
/// the live one (`live_visit`), written to `me`, keeps its own label and only
/// its own (public, redacted) share: never the live visit's gadgets/orders.
pub fn old_visit_frame_error(me: &str, original: &CoopState, written: &CoopState, live_visit: Option<u64>) -> Option<String> {
    let live = live_visit?;
    if original.mission_visit == live {
        return None;
    }
    tally(&COOP_OLD_VISIT_FRAMES);
    if written.mission_visit != original.mission_visit {
        return Some(format!("a visit-{} frame was relabelled visit {}", original.mission_visit, written.mission_visit));
    }
    let gadgets: Vec<_> = original.gadgets.iter().filter(|g| g.seat_id == me).cloned().collect();
    let orders: Vec<_> = original.orders.iter().filter(|o| o.owner_seat_id == me || o.shown_to_seat_id == me).cloned().collect();
    (written.gadgets != gadgets || written.orders != orders).then(|| {
        format!(
            "a visit-{} frame written during visit {live} carries other gadgets/orders: {:?} / {:?}",
            original.mission_visit,
            written.gadgets.iter().map(|g| &g.id).collect::<Vec<_>>(),
            written.orders.iter().map(|o| (&o.id, o.text.is_some())).collect::<Vec<_>>()
        )
    })
}

/// SH11 on one Act 4 snapshot (and, for room input, that fuel never drops).
fn coop_error(op: SOp, before: &ShowStateSnapshot, after: &ShowStateSnapshot) -> Option<String> {
    let ShowView::Act4Save2026(va) = &after.view else { return None };
    let cs = &va.coop_state;
    if cs.fuel > cs.fuel_target || cs.fuel_target != 100 {
        return Some(format!("fuel {}% of {}", cs.fuel, cs.fuel_target));
    }
    if (cs.power, cs.stability) != (cs.fuel, cs.fuel) {
        return Some(format!("legacy gauges {}%/{}% disagree with fuel {}%", cs.power, cs.stability, cs.fuel));
    }
    let goal = match va.step {
        ShowStep::Stage1Switchboard => cs.fuel >= cs.fuel_target,
        ShowStep::Stage2VaultLaunch => cs.vault_charged,
        _ => false,
    };
    if cs.advancing != goal {
        return Some(format!("advancing={} but the {:?} goal met={goal}", cs.advancing, va.step));
    }
    if goal && va.step == ShowStep::Stage1Switchboard && !cs.orders.is_empty() {
        return Some(format!("a full tank still has {} live orders", cs.orders.len()));
    }
    let ShowView::Act4Save2026(vb) = &before.view else { return None };
    // (A GM jump back into Act 4 is a fresh visit; only the room and the clock are checked here.)
    if op.is_gm() {
        return None;
    }
    if vb.step == ShowStep::Launched && va.step != ShowStep::Launched {
        return Some(format!("a launched rocket went back to {:?}", va.step));
    }
    if vb.step == ShowStep::Launched && after.scores != before.scores {
        return Some("the team bonus was paid again after liftoff (double launch)".into());
    }
    let room_input = !op.ticks();
    if room_input && vb.step == ShowStep::Stage1Switchboard && va.step == ShowStep::Stage1Switchboard {
        let b = &vb.coop_state;
        if cs.fuel < b.fuel || cs.orders_missed != b.orders_missed {
            return Some(format!("room input {op:?} cost fuel or charged a miss: {}% ({} missed) -> {}% ({} missed)", b.fuel, b.orders_missed, cs.fuel, cs.orders_missed));
        }
        if b.advancing && !cs.advancing {
            return Some("room input cancelled a full tank's beat".into());
        }
        if matches!(op, SOp::CoopMisnamed(_)) && (cs.orders_done != b.orders_done || cs.fuel != b.fuel) {
            return Some(format!(
                "a move named for an order that is not live completed one: {} done / {}% -> {} done / {}%",
                b.orders_done, b.fuel, cs.orders_done, cs.fuel
            ));
        }
        if cs.orders_done > b.orders_done {
            tally_n(&COOP_ORDERS_DONE, (cs.orders_done - b.orders_done) as usize);
        }
    }
    None
}

/// SH11: each phone's own Mission Control view, and (after a tick) no order
/// stranded on a phone that left.
async fn coop_private_error(state: &AppState, r: &Run, op: SOp, before: &ShowStateSnapshot, after: &ShowStateSnapshot) -> Option<String> {
    let ShowView::Act4Save2026(va) = &after.view else { return None };
    if va.step != ShowStep::Stage1Switchboard {
        return None;
    }
    let own = lobby::ownership(state).await;
    let online = |seat: &str| own.seats.iter().any(|(s, conn)| s == seat && conn.is_some());
    let phones = in_play(&own, r);
    // Coverage: a phone joined while the only other phone held its own solo order.
    if let ShowView::Act4Save2026(vb) = &before.view {
        if phones >= 2 && matches!(op, SOp::JoinA(_) | SOp::JoinB(_)) && vb.coop_state.orders.iter().any(|o| o.owner_seat_id == o.shown_to_seat_id) {
            tally(&COOP_SOLO_HANDOFFS);
        }
    }
    if op.ticks() {
        if let Some(o) = va.coop_state.orders.iter().find(|o| !online(&o.owner_seat_id) || !online(&o.shown_to_seat_id)) {
            return Some(format!("after a tick order {} is stranded (owner {} / holder {} offline)", o.id, o.owner_seat_id, o.shown_to_seat_id));
        }
    }
    let phones = in_play(&own, r);
    for id in r.ids {
        let me = own.conns.iter().find(|(c, _)| *c == id).and_then(|(_, s)| s.clone());
        let Some(cs) = coop_of_snap(&lobby::show_state_for(state, id).await) else { continue };
        if let Some(e) = phone_view_error(id, me.as_deref(), &cs, phones, true) {
            return Some(e);
        }
    }
    None
}

/// SH11: the phones in play: connected seats the GM has not excused (#95:
/// an excused phone is treated as gone, so one other phone runs solo).
fn in_play(own: &lobby::Ownership, r: &Run) -> usize {
    own.seats.iter().filter(|(s, conn)| conn.is_some() && !r.crew.get(s).is_some_and(|c| c.excused)).count()
}

/// SH11 (D-30, PR #61 review): what ONE socket may see of Mission Control.
/// Unseated (the TV): no gadget, no order text/want. Seated as `me`: only its
/// own gadgets and the orders it owns or holds, text/want only on the ones it
/// holds, and never the text of its own gadget's order while `phones` >= 2
/// are connected (someone else could shout it). `live`: the frame reflects
/// the current state, so every held order must carry its text.
pub fn phone_view_error(conn: u64, me: Option<&str>, cs: &CoopState, phones: usize, live: bool) -> Option<String> {
    let Some(me) = me else {
        if !cs.gadgets.is_empty() || cs.orders.iter().any(|o| o.text.is_some() || o.want.is_some()) {
            return Some(format!("an unseated socket c{conn} sees gadgets or order text"));
        }
        return None;
    };
    if let Some(g) = cs.gadgets.iter().find(|g| g.seat_id != me) {
        return Some(format!("{me}'s phone got {}'s gadget {}", g.seat_id, g.id));
    }
    for o in &cs.orders {
        if o.owner_seat_id != me && o.shown_to_seat_id != me {
            return Some(format!("{me}'s phone sees order {} between {} and {}", o.id, o.owner_seat_id, o.shown_to_seat_id));
        }
        let readable = o.text.is_some() || o.want.is_some();
        if readable && o.shown_to_seat_id != me || live && !readable && o.shown_to_seat_id == me {
            return Some(format!("{me}'s phone: order {} text shown to the wrong phone (holder {})", o.id, o.shown_to_seat_id));
        }
        if readable && o.owner_seat_id == me && phones >= 2 {
            return Some(format!("{me} reads the order for their own gadget ({}: {:?}) with {phones} phones connected", o.id, o.text));
        }
    }
    None
}

/// SH11 (D-30, PR #61 review): GM cues name who holds an order, never what
/// it says. `secrets`: every order text and gadget label the phones hold.
pub fn cue_leak(cues: &Value, secrets: &BTreeSet<String>) -> Option<String> {
    let raw = cues.to_string().to_uppercase();
    secrets.iter().find(|t| raw.contains(&t.to_uppercase())).map(|t| format!("GM cues carry Mission Control secret {t:?}"))
}

/// Every order text and gadget label any seated phone can see right now.
async fn mission_secrets(state: &AppState, r: &Run) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for id in r.ids {
        let Some(cs) = coop_of_snap(&lobby::show_state_for(state, id).await) else { continue };
        out.extend(cs.orders.iter().filter_map(|o| o.text.clone()));
        out.extend(cs.gadgets.iter().map(|g| g.label.clone()));
    }
    out
}

fn coop_of_snap(s: &ShowStateSnapshot) -> Option<CoopState> {
    match &s.view {
        ShowView::Act4Save2026(v) if v.step == ShowStep::Stage1Switchboard => Some(v.coop_state.clone()),
        _ => None,
    }
}

/// SH14 (#95): brings the explorer's crew model up to date after `op`, then,
/// if `op` started Mission Control's auto-advance (the tank filled), checks
/// that nobody the model says the tank must wait on was still owed. Sound
/// against the server's own bookkeeping: the model's crew is every seat seen
/// connected after an op in the visit (the server tracks every roster change
/// in the same critical section), credits come from the public finished
/// orders, and a dropped seat only stops counting once the clock is at least
/// [`SEAT_GRACE_MS`] past a LOWER bound on when it dropped.
async fn crew_error(state: &AppState, r: &mut Run, op: SOp, b: &Before, after: &ShowStateSnapshot) -> Option<String> {
    let ca = coop_of_snap(after)?;
    let cb = coop_of_snap(&b.show).filter(|c| c.mission_visit == ca.mission_visit);
    // An excuse forged on /ws/room is inert.
    if let (SOp::RoomForge(_, Forge::Excuse), Some(cb)) = (op, &cb) {
        if cb.waiting_on != ca.waiting_on {
            return Some(format!("a show-coop-excuse forged on /ws/room changed waitingOn {:?} -> {:?}", cb.waiting_on, ca.waiting_on));
        }
    }
    if ca.mission_visit != r.crew_visit {
        r.crew_visit = ca.mission_visit;
        r.crew.clear();
        r.credited.clear();
        r.tank = Tank::default();
    }
    if let Some(e) = tank_error(r, cb.as_ref(), &ca) {
        return Some(e);
    }
    let connected: Vec<String> = lobby::ownership(state).await.seats.into_iter().filter_map(|(s, c)| c.map(|_| s)).collect();
    for s in &connected {
        if ca.advancing && !r.crew.contains_key(s) {
            tally(&CREW_LATE_AFTER_FILL);
        }
        r.crew.entry(s.clone()).or_default().offline_since = None;
    }
    for (s, c) in &mut r.crew {
        if c.offline_since.is_none() && !connected.contains(s) {
            c.offline_since = Some(b.clock);
        }
    }
    if let SOp::CoopExcuse(i) = op {
        let seat = if i == 0 { r.a.clone() } else { r.b.clone() };
        if let Some(c) = r.crew.get_mut(&seat) {
            if cb.as_ref().is_some_and(|cb| cb.waiting_on.iter().any(|w| w.seat_id == seat)) && !ca.waiting_on.iter().any(|w| w.seat_id == seat) {
                tally(&CREW_EXCUSES);
            }
            c.excused = true;
        }
    }
    for o in ca.recent_orders.iter().filter(|o| o.done) {
        if !r.credited.insert(o.id.clone()) {
            continue;
        }
        let solo = o.owner_seat_id == o.shown_to_seat_id;
        if let Some(c) = r.crew.get_mut(&o.owner_seat_id) {
            c.worked = true;
            c.shouted |= solo;
        }
        if let Some(c) = r.crew.get_mut(&o.shown_to_seat_id).filter(|_| !solo) {
            c.shouted = true;
        }
    }
    if ca.tank == TankState::Held {
        tally(&CREW_HELD);
    }
    let started = ca.advancing && !ca.switchboard_forced && !cb.as_ref().is_some_and(|c| c.advancing);
    if !started {
        return None;
    }
    tally(&CREW_FILLS);
    let now = r.clock;
    let mut graced = false;
    let owed: Vec<String> = r
        .crew
        .iter()
        .filter(|(_, c)| !c.excused && !(c.shouted && c.worked))
        .filter(|(s, c)| {
            let blocks = connected.contains(s) || c.offline_since.is_some_and(|t| now - t < SEAT_GRACE_MS);
            graced |= !blocks;
            blocks
        })
        .map(|(s, c)| format!("{s} (shouted: {}, worked: {}, offline since: {:?})", c.shouted, c.worked, c.offline_since))
        .collect();
    if graced {
        tally(&CREW_GRACE_FILLS);
    }
    if owed.is_empty() {
        None
    } else {
        Some(format!("the tank filled at {}% (auto-advance started, clock {now}) while the crew still owed: {}", ca.fuel, owed.join("; ")))
    }
}

/// SH14 (#98 review): the tank side of "everyone plays". The order target
/// only grows within a visit (late joiners), so meeting it with no misses
/// means the fuel is in; the fuel shown is the explorer's own ledger (a full
/// tank held for the crew is never drained by an expired order); and once
/// the tank has filled, nobody is waited on (a phone joining during the
/// celebratory beat included). Within one op the server expires orders
/// (misses) before it applies a move (a done), against the target after the op.
///
/// #98 round 2: the tank is one explicit state, and every op is checked
/// against the explorer's own copy of the state machine.
fn tank_error(r: &mut Run, cb: Option<&CoopState>, ca: &CoopState) -> Option<String> {
    if let Some(cb) = cb.filter(|cb| ca.orders_to_fill < cb.orders_to_fill) {
        return Some(format!("the order target shrank {} -> {} (done {}, fuel {}%)", cb.orders_to_fill, ca.orders_to_fill, ca.orders_done, ca.fuel));
    }
    if let Some(cb) = cb {
        if tank_rank(ca.tank) < tank_rank(cb.tank) {
            return Some(format!("the tank moved back: {:?} -> {:?}", cb.tank, ca.tank));
        }
        // Outside filling the target is frozen, and so is the fuel until the tank moves on (held 99% -> full 100%).
        if cb.tank != TankState::Filling && (ca.orders_to_fill != cb.orders_to_fill || (ca.tank == cb.tank && ca.fuel != cb.fuel)) {
            return Some(format!("the {:?} tank's target/fuel moved: {}/{}% -> {:?} {}/{}%", cb.tank, cb.orders_to_fill, cb.fuel, ca.tank, ca.orders_to_fill, ca.fuel));
        }
        if cb.tank == TankState::Full {
            if (ca.fuel, ca.orders_done, ca.orders_missed, ca.orders_to_fill) != (cb.fuel, cb.orders_done, cb.orders_missed, cb.orders_to_fill) {
                return Some(format!("a full tank changed: {}% {}/{} ({} missed) -> {}% {}/{} ({} missed)", cb.fuel, cb.orders_done, cb.orders_to_fill, cb.orders_missed, ca.fuel, ca.orders_done, ca.orders_to_fill, ca.orders_missed));
            }
            tally(&TANK_FULL_OPS);
        }
    }
    let shape = match ca.tank {
        TankState::Filling => ca.fuel < 100 && !ca.advancing,
        TankState::Held => ca.fuel == 99 && !ca.waiting_on.is_empty() && !ca.advancing,
        TankState::Full => ca.fuel == 100 && ca.waiting_on.is_empty() && ca.advancing,
    };
    if !shape {
        return Some(format!("a {:?} tank shows fuel {}%, beat {}, waiting on {}", ca.tank, ca.fuel, ca.advancing, ca.waiting_on.len()));
    }
    if ca.orders_missed == 0 && ca.orders_done >= ca.orders_to_fill && ca.fuel < 99 {
        return Some(format!("{}/{} orders done with no misses, but the fuel is {}%", ca.orders_done, ca.orders_to_fill, ca.fuel));
    }
    if ca.advancing && !ca.waiting_on.is_empty() {
        return Some(format!("a full tank still waits on {:?}", ca.waiting_on.iter().map(|w| &w.seat_id).collect::<Vec<_>>()));
    }
    let t = &mut r.tank;
    if ca.orders_done < t.done || ca.orders_missed < t.missed {
        return Some(format!("the done/missed counts went down: {}/{} -> {}/{}", t.done, t.missed, ca.orders_done, ca.orders_missed));
    }
    // Fuel moves only while filling: misses (expired first), then dones.
    for _ in t.missed..ca.orders_missed {
        if t.state == TankState::Filling {
            t.fuel_milli = t.fuel_milli.saturating_sub(MISS_FUEL);
        } else {
            tally(&CREW_HELD_MISSES);
        }
    }
    for _ in t.done..ca.orders_done {
        if t.state == TankState::Filling {
            t.fuel_milli = t.fuel_milli.saturating_add(FUEL_FULL.div_ceil(ca.orders_to_fill.max(1))).min(FUEL_FULL);
        }
    }
    (t.done, t.missed) = (ca.orders_done, ca.orders_missed);
    t.state = match t.state {
        TankState::Filling if t.fuel_milli >= FUEL_FULL && !ca.waiting_on.is_empty() => TankState::Held,
        TankState::Filling if t.fuel_milli >= FUEL_FULL => TankState::Full,
        TankState::Held if ca.waiting_on.is_empty() => TankState::Full,
        s => s,
    };
    if ca.switchboard_forced {
        return None;
    }
    if ca.tank != t.state {
        return Some(format!("the tank is {:?} but the explorer's state machine says {:?} (ledger {} milli, waiting on {})", ca.tank, t.state, t.fuel_milli, ca.waiting_on.len()));
    }
    let want = match t.state {
        TankState::Filling => (t.fuel_milli / 1000) as u8,
        TankState::Held => 99,
        TankState::Full => 100,
    };
    (ca.fuel != want).then(|| {
        format!("fuel {}% but the explorer's ledger says {want}% ({} done, {} missed, target {}, ledger {} milli)", ca.fuel, ca.orders_done, ca.orders_missed, ca.orders_to_fill, t.fuel_milli)
    })
}

fn tank_rank(t: TankState) -> u8 {
    match t {
        TankState::Filling => 0,
        TankState::Held => 1,
        TankState::Full => 2,
    }
}

fn coop_of(s: &ShowStateSnapshot) -> CoopState {
    match &s.view {
        ShowView::Act4Save2026(v) => v.coop_state.clone(),
        _ => unreachable!("not Act 4"),
    }
}

/// SH11: live picks only on an open Hot Seat vote, equal to the recorded picks.
fn live_picks_error(after: &ShowStateSnapshot, recorded: &[LiveAnswer]) -> Option<String> {
    if open_feud(after).is_some() {
        return None; // SH12: a scored secret-answer round never shows picks.
    }
    let open_vote = after.view.phase() == ShowPhase::Act3HotSeat && after.view.step() == ShowStep::Vote;
    match (&after.live_picks, open_vote) {
        (Some(_), false) => Some(format!("livePicks public at {:?}/{:?}", after.view.phase(), after.view.step())),
        (None, true) => Some("an open Hot Seat vote has no livePicks (chibis cannot run)".into()),
        (Some(picks), true) => {
            tally_n(&HOT_SEAT_LIVE, usize::from(!picks.is_empty()));
            seat_pick_mismatch(recorded, picks).map(|e| format!("livePicks: {e}"))
        }
        (None, false) => None,
    }
}

/// One D-27 Feud round as the GM approved it (the explorer's ground truth).
pub struct FeudSpec {
    pub title: &'static str,
    /// Who Wrote That?!: the quote (author = Alice, decoy = Bob).
    pub quote: Option<&'static str>,
    pub respondents: u32,
    /// Survey Says!: clustered answers with their pre-show counts.
    pub answers: &'static [(&'static str, u32)],
}

/// The seeded bank: one Who Wrote That?!, one Survey Says! with a TIED #1
/// (Gravy = Gossip = 3) and one with a clear #1 (padded with a 0-vote decoy).
pub const FEUD: [FeudSpec; 3] = [
    FeudSpec { title: "Name something you shouldn't hold while driving", quote: Some("A live goose. Twice."), respondents: 0, answers: &[] },
    FeudSpec {
        title: "Name something that gets passed around at a family party",
        quote: None,
        respondents: 7,
        answers: &[("The gravy", 3), ("Gossip", 3), ("A cold", 1)],
    },
    FeudSpec {
        title: "Name something a cat does that would be creepy if a person did it",
        quote: None,
        respondents: 9,
        answers: &[("Stares at you", 5), ("Knocks things off", 2), ("Sits in boxes", 1)],
    },
];

fn feud_spec(title: &str) -> Option<&'static FeudSpec> {
    FEUD.iter().find(|f| f.title == title)
}

/// The approved Survey Says! answer labels for one prompt.
fn spec_labels(title: &str) -> Vec<&'static str> {
    feud_spec(title).map(|f| f.answers.iter().map(|a| a.0).collect()).unwrap_or_default()
}

/// The bank through the real importer validators (as `forms-csv/import` saves it).
fn feud_bank(author: &str, decoy: &str) -> FeudBank {
    let roster: std::collections::HashSet<&str> = [author, decoy].into_iter().collect();
    let ww = FEUD.iter().filter_map(|f| {
        Some(WhoWroteThatInput { prompt: f.title.into(), quote: f.quote?.into(), author_member_id: author.into(), decoy_member_ids: vec![decoy.into()] })
    });
    let ss = FEUD.iter().filter(|f| f.quote.is_none()).map(|f| SurveySaysInput {
        prompt: f.title.into(),
        respondents: f.respondents,
        answers: f.answers.iter().map(|(l, n)| SurveySaysAnswer { label: (*l).into(), count: *n }).collect(),
    });
    FeudBank {
        who_wrote_that: validate_who_wrote_that(ww.collect(), &roster).expect("valid Who Wrote That?! bank"),
        survey_says: validate_survey_says(ss.collect()).expect("valid Survey Says! bank"),
    }
}

fn is_feud(k: RoundKind) -> bool {
    matches!(k, RoundKind::WhoWroteThat | RoundKind::SurveySays)
}

/// The open D-27 Feud prompt, if a Feud round's vote is open.
fn open_feud(s: &ShowStateSnapshot) -> Option<&ShowPrompt> {
    let q = s.view.quiz()?;
    let p = q.prompt.as_ref()?;
    (s.view.phase() == ShowPhase::Act3HotSeat && q.step.is_open() && is_feud(p.kind)).then_some(p)
}

/// Keys that may never appear ANYWHERE in a room-visible frame (show state,
/// full room snapshot, direct-to-phone messages) while a Feud round is open:
/// the answer key, the author, any count or total, the bank, picks, scoring
/// flags and the reveal itself.
pub const FEUD_SECRETS: [&str; 30] = [
    "livePicks", "revealData", "reveal", "correctChoiceId", "correctChoiceIds", "correctLabel", "note", "surveyCounts", "surveyTotal", "surveyTally",
    "surveyTallies", "tally", "majorityChoiceIds", "winningChoiceIds", "winnerSeatIds", "seatPicks", "points", "authorMemberId", "authorName", "voteCount",
    "voteCounts", "totalSurveyVotes", "alreadyScored", "liveAnswers", "answerKey", "bank", "answers", "respondents", "count", "counts",
];
/// Strict ALLOWLISTS for an open Feud show state (`ShowStateSnapshot` with a
/// flattened `QuizView`), its round (`prompt`), each of `choices[]` and the
/// countdown: anything else, however named, fails SH12. D-29: the GM's
/// `autoAdvance` switch (a bare bool) is allowed; the reveal-only
/// `advanceTimer` never is, so an open round carrying one fails SH12.
const OPEN_SHOW_KEYS: [&str; 10] = ["version", "scores", "phase", "step", "roundIndex", "totalRounds", "prompt", "answeredSeatIds", "roundTimer", "autoAdvance"];
const OPEN_PROMPT_KEYS: [&str; 7] = ["roundId", "kind", "title", "body", "choices", "allowText", "quote"];
const OPEN_CHOICE_KEYS: [&str; 3] = ["id", "label", "memberId"];
const OPEN_TIMER_KEYS: [&str; 4] = ["totalMs", "remainingMs", "paused", "allIn"];

/// The first forbidden key anywhere in `v`, with its JSON path.
fn find_secret(v: &Value, path: &str) -> Option<String> {
    match v {
        Value::Object(m) => m.iter().find_map(|(k, x)| {
            let here = format!("{path}/{k}");
            if FEUD_SECRETS.contains(&k.as_str()) {
                Some(here)
            } else {
                find_secret(x, &here)
            }
        }),
        Value::Array(a) => a.iter().enumerate().find_map(|(i, x)| find_secret(x, &format!("{path}/{i}"))),
        _ => None,
    }
}

fn is_scalar(v: &Value) -> bool {
    !(v.is_object() || v.is_array())
}

/// `v` is an object whose keys are all in `allowed` and whose values are all
/// scalars except under `nested` (checked by the caller).
fn strict_keys(v: &Value, path: &str, allowed: &[&str], nested: &[&str]) -> Option<String> {
    let Some(o) = v.as_object() else { return Some(format!("`{path}` is not an object")) };
    o.iter().find_map(|(k, x)| {
        if !allowed.contains(&k.as_str()) {
            Some(format!("`{path}/{k}` is outside the open allowlist"))
        } else if !nested.contains(&k.as_str()) && !is_scalar(x) {
            Some(format!("`{path}/{k}` nests data on an open round"))
        } else {
            None
        }
    })
}

/// Strict open shape of one show state while a Feud round is open.
fn open_shape_error(show: &Value, path: &str) -> Option<String> {
    strict_keys(show, path, &OPEN_SHOW_KEYS, &["scores", "prompt", "answeredSeatIds", "roundTimer"])
        .or_else(|| {
            let bad = show["scores"].as_object().is_none_or(|m| !m.values().all(Value::is_number));
            bad.then(|| format!("`{path}/scores` is not a seat -> number map"))
        })
        .or_else(|| {
            let bad = show["answeredSeatIds"].as_array().is_none_or(|a| !a.iter().all(Value::is_string));
            bad.then(|| format!("`{path}/answeredSeatIds` is not a list of seat ids"))
        })
        .or_else(|| show.get("roundTimer").and_then(|t| strict_keys(t, &format!("{path}/roundTimer"), &OPEN_TIMER_KEYS, &[])))
        .or_else(|| strict_keys(&show["prompt"], &format!("{path}/prompt"), &OPEN_PROMPT_KEYS, &["choices"]))
        .or_else(|| {
            let Some(cs) = show["prompt"]["choices"].as_array() else { return Some(format!("`{path}/prompt/choices` is not a list")) };
            cs.iter().enumerate().find_map(|(i, c)| strict_keys(c, &format!("{path}/prompt/choices/{i}"), &OPEN_CHOICE_KEYS, &[]))
        })
}

/// A Feud round's wire kind.
fn feud_kind_str(k: RoundKind) -> Option<&'static str> {
    match k {
        RoundKind::WhoWroteThat => Some("who_wrote_that"),
        RoundKind::SurveySays => Some("survey_says"),
        _ => None,
    }
}

/// The open Feud round's kind in one show state, if it CLAIMS one is open.
fn open_feud_kind(show: &Value) -> Option<&str> {
    let kind = show["prompt"]["kind"].as_str()?;
    (show["phase"] == "act3_hot_seat" && show["step"] == "vote" && matches!(kind, "who_wrote_that" | "survey_says")).then_some(kind)
}

/// Every show state embedded in a frame (any object carrying `phase` + `step`).
fn shows_in<'a>(v: &'a Value, path: &str, out: &mut Vec<(String, &'a Value)>) {
    match v {
        Value::Object(m) => {
            if m.get("phase").is_some_and(Value::is_string) && m.contains_key("step") {
                out.push((path.to_string(), v));
            }
            for (k, x) in m {
                shows_in(x, &format!("{path}/{k}"), out);
            }
        }
        Value::Array(a) => a.iter().enumerate().for_each(|(i, x)| shows_in(x, &format!("{path}/{i}"), out)),
        _ => {}
    }
}

/// The Feud round the explorer's AUTHORITATIVE state says is open: the GM
/// opened it (the engine's typed state AND the GM's private cue stream sit on
/// an open Act 3 step for this round) and has not revealed it yet. Never
/// derived from a frame on its way to a phone/TV.
fn authoritative_open_feud(after: &ShowStateSnapshot, cues: &rewind_rumble_server::show::HostCues) -> Option<&'static str> {
    let p = after.view.quiz()?.prompt.as_ref()?;
    let kind = feud_kind_str(p.kind)?;
    let typed = open_feud(after).is_some();
    let gm = cues.phase == ShowPhase::Act3HotSeat && cues.step.is_open() && cues.round_id.as_deref() == Some(p.round_id.as_str());
    (typed || gm).then_some(kind)
}

/// SH12 on one room-visible frame: `frame` is the WHOLE serialized message
/// (or room snapshot) a phone/TV receives, `show` the show state it carries
/// (or, for a frame without one, the show state current when it was sent),
/// `open` the Feud round kind the explorer's authoritative state says is
/// still open (GM opened, not yet revealed). `None` when clean.
pub fn feud_leak(frame: &Value, show: &Value, open: Option<&str>) -> Option<String> {
    let mut shows = vec![("show".to_string(), show)];
    shows_in(frame, "frame", &mut shows);
    let kind = open.or_else(|| shows.iter().find_map(|(_, s)| open_feud_kind(s)))?;
    tally(&FEUD_OPEN);
    // Authoritatively open: no frame may show any other step or the reveal.
    if open.is_some() {
        for (at, s) in &shows {
            if s["phase"] != "act3_hot_seat" || s["step"] != "vote" || s["prompt"]["kind"] != kind {
                return Some(format!("`{at}` shows {}/{} while the GM's {kind} round is still open", s["phase"], s["step"]));
            }
        }
    }
    // Recursive: a secret nested beside `prompt`, inside `choices`, in the
    // room snapshot's players or in a direct-to-phone ack is still a leak.
    if let Some(at) = find_secret(frame, "").or_else(|| find_secret(show, "")) {
        return Some(format!("`{at}` is public while the {kind} round is open"));
    }
    let text = format!("{frame}{show}");
    for tell in ["Written by", " said: "] {
        if text.contains(tell) {
            return Some(format!("{tell:?} (the reveal note) is public while the {kind} round is open"));
        }
    }
    // Strict allowlist on every open show / round / choice in the frame.
    shows.iter().filter(|(_, s)| open.is_some() || open_feud_kind(s).is_some()).find_map(|(at, s)| open_shape_error(s, at)).map(|e| format!("{e} ({kind} round open)"))
}

/// What the explorer itself knows at a Feud reveal (never the engine's word).
pub struct FeudTruth<'a> {
    /// Arrival order of each seat's latest accepted answer this visit.
    pub order: &'a BTreeMap<String, u64>,
    /// The explorer's model says this round was already scored this run.
    pub replay: bool,
    /// How the scoreboard actually moved across the reveal.
    pub delta: &'a BTreeMap<String, i64>,
}

/// SH12 on a Feud reveal: bank-grounded choices/counts, tally, winners (ties
/// share #1), the fastest bonus by observed order, and first-vs-replay scoring.
fn feud_reveal_error(p: &ShowPrompt, rd: &RevealData, recorded: &[LiveAnswer], author: &str, t: &FeudTruth) -> Option<String> {
    let Some(spec) = feud_spec(&p.title) else { return Some(format!("a {:?} round {:?} that the GM never approved", p.kind, p.title)) };
    let picks: BTreeMap<&str, &str> = recorded
        .iter()
        .filter_map(|a| match &a.answer {
            AnswerView::Choice { choice_id } => Some((a.seat_id.as_str(), choice_id.as_str())),
            _ => None,
        })
        .collect();
    // Choice ids are unique, and the tally names each of them exactly once:
    // a decoy may never share an approved answer's id (and its votes).
    let ids: BTreeSet<&str> = p.choices.iter().map(|c| c.id.as_str()).collect();
    if ids.len() != p.choices.len() {
        return Some(format!("choice ids are not unique: {:?}", p.choices));
    }
    let tally_ids: BTreeSet<&str> = rd.tally.iter().map(|t| t.choice_id.as_str()).collect();
    if tally_ids.len() != rd.tally.len() || tally_ids != ids {
        return Some(format!("tally choice ids {:?} are not the board's choice ids {ids:?} one-to-one", rd.tally));
    }
    if rd.tally.len() != p.choices.len() {
        return Some(format!("live tally has {} rows for {} choices: {:?}", rd.tally.len(), p.choices.len(), rd.tally));
    }
    for (i, c) in p.choices.iter().enumerate() {
        let n = picks.values().filter(|x| **x == c.id).count() as u32;
        if rd.tally.get(i).is_none_or(|t| t.choice_id != c.id || t.count != n) {
            return Some(format!("live tally {:?} disagrees with the recorded picks {picks:?}", rd.tally));
        }
    }
    let winning: BTreeSet<String> = match p.kind {
        RoundKind::WhoWroteThat => {
            if p.quote.as_deref() != spec.quote {
                return Some(format!("quote {:?} but the bank's is {:?}", p.quote, spec.quote));
            }
            let Some(a) = p.choices.iter().find(|c| c.member_id.as_deref() == Some(author)) else { return Some("the author is not a choice".into()) };
            if rd.correct_choice_id.as_deref() != Some(a.id.as_str()) || rd.note.as_deref() != Some(&format!("Written by {}", a.label)) {
                return Some(format!("revealed author {:?} / note {:?}, but {} wrote it", rd.correct_choice_id, rd.note, a.label));
            }
            [a.id.clone()].into()
        }
        _ => {
            // Ground truth is the explorer's fixture bank, not whatever the engine published:
            // every approved answer must be on the board exactly once with its bank count.
            let mut want: BTreeMap<String, u32> = BTreeMap::new();
            for (label, n) in spec.answers {
                let on_board: Vec<&str> = p.choices.iter().filter(|c| c.label == *label).map(|c| c.id.as_str()).collect();
                let [id] = on_board.as_slice() else {
                    return Some(format!("approved answer {label:?} ({n} votes) is on the board {} times: {:?}", on_board.len(), p.choices));
                };
                want.insert(id.to_string(), *n);
            }
            // Anything else on the board is a 0-vote decoy.
            for c in &p.choices {
                want.entry(c.id.clone()).or_insert(0);
            }
            if rd.survey_counts.as_ref() != Some(&want) {
                return Some(format!("surveyCounts {:?} but the family said {want:?}", rd.survey_counts));
            }
            let top = spec.answers.iter().map(|a| a.1).max().unwrap_or(0);
            if rd.survey_total != Some(spec.respondents.max(top)) {
                return Some(format!("surveyTotal {:?}, want {}", rd.survey_total, spec.respondents.max(top)));
            }
            let tops: BTreeSet<String> = want.iter().filter(|(_, n)| **n == top).map(|(id, _)| id.clone()).collect();
            if rd.majority_choice_ids.iter().cloned().collect::<BTreeSet<_>>() != tops || !rd.correct_choice_id.as_ref().is_some_and(|c| tops.contains(c)) {
                return Some(format!("#1 answers {tops:?} (ties share #1) but the reveal crowned {:?} / {:?}", rd.majority_choice_ids, rd.correct_choice_id));
            }
            tops
        }
    };
    let winners: BTreeSet<String> = picks.iter().filter(|(_, c)| winning.contains(**c)).map(|(s, _)| s.to_string()).collect();
    if rd.winner_seat_ids.iter().cloned().collect::<BTreeSet<_>>() != winners {
        return Some(format!("winners {:?} but the seats that named a #1 answer were {winners:?}", rd.winner_seat_ids));
    }
    if t.replay {
        if !rd.already_scored || !rd.points.is_empty() || !t.delta.is_empty() {
            return Some(format!(
                "a replayed round (already scored this run) shows alreadyScored={} and paid {:?} (scoreboard moved {:?})",
                rd.already_scored, rd.points, t.delta
            ));
        }
        return None;
    }
    if rd.already_scored {
        return Some("the first reveal of this round this run says alreadyScored (nobody gets paid)".into());
    }
    // Expected points from the explorer's own model: each winner earns
    // CORRECT; the earliest correct answer (by observed arrival) the bonus.
    let mut want: BTreeMap<String, i64> = winners.iter().map(|s| (s.clone(), points::CORRECT)).collect();
    let mut first: Option<(u64, &String)> = None;
    for s in &winners {
        let Some(&o) = t.order.get(s) else { return Some(format!("winner {s} has no observed answer arrival")) };
        if first.is_none_or(|(f, _)| o < f) {
            first = Some((o, s));
        }
    }
    if let Some((_, s)) = first {
        *want.entry(s.clone()).or_default() += points::FASTEST_BONUS;
    }
    if rd.points != want || *t.delta != want {
        return Some(format!(
            "first reveal paid {:?} (scoreboard moved {:?}) but winners {winners:?} in arrival order {:?} earn {want:?} (fastest bonus to the earliest correct)",
            rd.points, t.delta, t.order
        ));
    }
    None
}

async fn live_conn(state: &AppState, id: u64) -> bool {
    lobby::ownership(state).await.conns.iter().any(|(c, _)| *c == id)
}

fn flip(s: rewind_rumble_server::show::OverUnderSide) -> rewind_rumble_server::show::OverUnderSide {
    use rewind_rumble_server::show::OverUnderSide::*;
    match s {
        Over => Under,
        Under => Over,
    }
}

fn rev_of(m: &RoomServerMessage) -> Option<u64> {
    match m {
        RoomServerMessage::ShowState { rev, .. } | RoomServerMessage::Snapshot { rev, .. } | RoomServerMessage::ShowHostCues { rev, .. } => Some(*rev),
        _ => None,
    }
}

fn public_json(m: &RoomServerMessage) -> Option<Value> {
    match m {
        RoomServerMessage::ShowState { show, .. } => serde_json::to_value(show).ok(),
        RoomServerMessage::Snapshot { room, .. } => serde_json::to_value(&room.show_state).ok(),
        _ => None,
    }
}

/// Everything a frame could change: the room, seat ownership and the GM's view.
async fn world_print(state: &AppState) -> String {
    let room = serde_json::to_string(&lobby::snapshot(state).await).unwrap_or_default();
    let cues = serde_json::to_string(&lobby::host_cues(state).await).unwrap_or_default();
    format!("{room}|{:?}|{cues}", lobby::ownership(state).await)
}

/// SH9: `seatPicks` must be exactly the recorded answers, minus write-in text.
fn seat_pick_mismatch(recorded: &[LiveAnswer], picks: &BTreeMap<String, RevealSeatPick>) -> Option<String> {
    let want: BTreeMap<String, RevealSeatPick> = recorded
        .iter()
        .map(|a| {
            let pick = match &a.answer {
                AnswerView::Choice { choice_id } => RevealSeatPick::Choice { choice_id: choice_id.clone() },
                AnswerView::Text { .. } => RevealSeatPick::Text,
                AnswerView::Side { side } => RevealSeatPick::OverUnder { side: *side },
            };
            (a.seat_id.clone(), pick)
        })
        .collect();
    (*picks != want).then(|| format!("seat picks {picks:?} but the recorded answers were {want:?}"))
}

/// SH13: the dial a [`SOp::Dial`] on one socket works, as that phone sees it.
#[derive(Clone, Debug)]
pub struct DialTarget {
    visit: u64,
    id: String,
    value: u8,
    ack: u64,
    /// The live order on this dial (the frame names it).
    order: Option<String>,
    /// The value the frame sends: never the knob's, and the order's wanted
    /// value when some phone holds it, so a stale frame that got through would
    /// visibly turn the knob and could complete the order.
    send: u8,
}

/// The dial a [`SOp::Dial`] on socket `c` works: this phone's own dial, if it has one.
async fn dial_target(state: &AppState, r: &Run, c: usize) -> Option<DialTarget> {
    let mine = coop_of_snap(&lobby::show_state_for(state, r.ids[c]).await)?;
    let g = mine.gadgets.iter().find(|g| g.kind == GadgetKind::Dial)?;
    let value = g.dial_value?;
    let order = mine.orders.iter().find(|o| o.gadget_id == g.id).map(|o| o.id.clone());
    let mut want = None;
    if let Some(oid) = &order {
        for (i, rx) in r.rx.iter().enumerate() {
            if rx.is_none() || want.is_some() {
                continue;
            }
            let held = coop_of_snap(&lobby::show_state_for(state, r.ids[i]).await);
            want = held.and_then(|cs| cs.orders.iter().find(|o| &o.id == oid).and_then(|o| o.want.as_ref()).and_then(|w| w.value));
        }
    }
    let send = want.filter(|w| *w != value).unwrap_or((value + 1) % (DIAL_MAX + 1));
    Some(DialTarget { visit: mine.mission_visit, id: g.id.clone(), value, ack: g.dial_ack.unwrap_or(0), order, send })
}

/// SH13 for one dial frame whose `seq` is at or below the ack `t` saw: the
/// dial as its owner sees it afterwards (`None`: gone), whether the order it
/// named was completed, and the tank (fuel, done, missed) before and after.
pub fn dial_stale_error(t: &DialTarget, seq: u64, seen: Option<(u8, u64)>, completed: bool, tank: ((u8, u32, u32), (u8, u32, u32))) -> Option<String> {
    let id = &t.id;
    match seen {
        Some(now) if now != (t.value, t.ack) => Some(format!("dial {id}: a frame with seq {seq} <= dialAck {} moved (knob, ack) {:?} -> {now:?}", t.ack, (t.value, t.ack))),
        _ if completed => Some(format!("dial {id}: a frame with seq {seq} <= dialAck {} completed order {:?}", t.ack, t.order)),
        _ if tank.0 != tank.1 => Some(format!("dial {id}: a frame with seq {seq} <= dialAck {} moved the tank (fuel, done, missed) {:?} -> {:?}", t.ack, tank.0, tank.1)),
        _ => None,
    }
}

/// SH13: every phone's dials after `op` (an ack never goes down within a
/// visit), and what a `Dial` frame did to its own dial.
async fn dial_seq_error(state: &AppState, r: &mut Run, op: SOp, b: &Before, after: &ShowStateSnapshot) -> Option<String> {
    if !matches!(after.view, ShowView::Act4Save2026(_)) {
        return None;
    }
    let mut views = Vec::new();
    for (i, rx) in r.rx.iter().enumerate() {
        if rx.is_some() {
            if let Some(cs) = coop_of_snap(&lobby::show_state_for(state, r.ids[i]).await) {
                views.push((i, cs));
            }
        }
    }
    let mut err = None;
    for (i, cs) in &views {
        for g in cs.gadgets.iter().filter(|g| g.kind == GadgetKind::Dial) {
            let ack = g.dial_ack.unwrap_or(0);
            let seen = r.dial_acks.entry((cs.mission_visit, g.id.clone())).or_insert(0);
            if ack < *seen && err.is_none() {
                err = Some(format!("dial {} (visit {}) on c{i}: dialAck went back from {} to {ack}", g.id, cs.mission_visit, *seen));
            }
            *seen = (*seen).max(ack);
        }
    }
    if err.is_some() {
        return err;
    }
    let (SOp::Dial(c, k), Some(t)) = (op, &b.dial) else { return None };
    let seq = k.seq(t.ack);
    let mine = views.iter().find(|(i, _)| *i == c).map(|(_, cs)| cs).filter(|cs| cs.mission_visit == t.visit);
    let seen = mine.and_then(|cs| cs.gadgets.iter().find(|g| g.id == t.id)).map(|g| (g.dial_value.unwrap_or(0), g.dial_ack.unwrap_or(0)));
    match k {
        DialSeq::Fresh => {
            let switchboard = before_step(b) == ShowStep::Stage1Switchboard && b.revoked.is_none();
            if switchboard && seen.is_some_and(|s| s != (t.send, seq)) {
                return Some(format!("dial {}: a frame with seq {seq} = dialAck {} + 1 was not applied and acked: (knob, ack) {:?}, want {:?}", t.id, t.ack, seen, (t.send, seq)));
            }
            if switchboard && seen.is_some() {
                tally(&DIAL_FRESH_ACKED);
            }
            None
        }
        DialSeq::Repeat | DialSeq::Stale => {
            let ShowView::Act4Save2026(pb) = &b.show.view else { return None };
            let ShowView::Act4Save2026(pa) = &after.view else { return None };
            let (cb, ca) = (&pb.coop_state, &pa.coop_state);
            let completed = t.order.as_ref().is_some_and(|o| ca.recent_orders.iter().any(|x| &x.id == o && x.done));
            let tank = ((cb.fuel, cb.orders_done, cb.orders_missed), (ca.fuel, ca.orders_done, ca.orders_missed));
            tally(&DIAL_STALE_SENDS);
            if t.order.is_some() {
                tally(&DIAL_STALE_ORDERED);
            }
            dial_stale_error(t, seq, seen, completed, tank)
        }
    }
}

fn before_step(b: &Before) -> ShowStep {
    b.show.view.step()
}

/// What the check needs to know about the moment before `op`.
pub struct Before {
    show: ShowStateSnapshot,
    /// The GM's view of the recorded answers (the round's ground truth).
    recorded: Vec<LiveAnswer>,
    /// `op` is a room frame from a connection the server already revoked.
    revoked: Option<String>,
    /// `CloseRaced(c, _)`: the seat socket `c` owned when it closed.
    leaving: Option<String>,
    /// `Dial(c, _)`: the dial the frame is for, as phone `c` saw it.
    dial: Option<DialTarget>,
    /// SH14: the model clock before `op`.
    clock: i64,
}

async fn before_op(state: &AppState, r: &Run, op: SOp) -> Before {
    let show = lobby::snapshot(state).await.show_state;
    let conn = match op {
        SOp::JoinA(c)
        | SOp::JoinB(c)
        | SOp::Close(c)
        | SOp::AnswerRight(c)
        | SOp::AnswerWrong(c)
        | SOp::AnswerText(c)
        | SOp::AnswerStale(c)
        | SOp::AnswerTie(c)
        | SOp::Coop(c)
        | SOp::CoopKnock(c)
        | SOp::Dial(c, _)
        | SOp::CoopMisnamed(c)
        | SOp::Mash(c)
        | SOp::React(c)
        | SOp::Emote(c)
        | SOp::Move(c)
        | SOp::HatCrown(c)
        | SOp::RoomForge(c, _) => Some(c),
        _ => None,
    };
    let revoked = match conn {
        Some(c) if r.rx[c].is_some() && !live_conn(state, r.ids[c]).await => Some(world_print(state).await),
        _ => None,
    };
    let recorded = lobby::host_cues(state).await.live_answers;
    let leaving = match op {
        SOp::CloseRaced(c, _) if r.rx[c].is_some() => lobby::ownership(state).await.conns.into_iter().find(|(id, _)| *id == r.ids[c]).and_then(|(_, seat)| seat),
        _ => None,
    };
    let dial = match op {
        SOp::Dial(c, _) => dial_target(state, r, c).await,
        _ => None,
    };
    Before { show, recorded, revoked, leaving, dial, clock: r.clock }
}

async fn check(state: &AppState, r: &mut Run, op: SOp, b: &Before) -> Vec<(&'static str, String)> {
    let mut v = Vec::new();
    let before = &b.show;
    let after = lobby::snapshot(state).await.show_state;
    let cues = lobby::host_cues(state).await;
    // SH7: a revoked socket's frame is inert.
    if let Some(print) = &b.revoked {
        tally(&REVOKED_FRAMES);
        if world_print(state).await != *print {
            v.push(("SH7", format!("{:?} from a superseded/kicked socket changed the room (seat, answer or show)", op)));
        }
    }

    // Model upkeep: a new run (or the lobby) forgets bingo reveals.
    let boundary = matches!(op, SOp::Start) || after.view.phase() == ShowPhase::Lobby || before.view.phase() == ShowPhase::Lobby;
    if boundary {
        r.model = Model::default();
        r.scored_rounds.clear();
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
    if !op.is_gm() && !op.ticks() {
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
    // SH6: pacing.
    if pa.version < pb.version {
        v.push(("SH6", format!("version went backwards {} -> {}", pb.version, pa.version)));
    }
    match op {
        SOp::Start | SOp::Reset if pa.version == pb.version => {
            v.push(("SH6", format!("{op:?} succeeded without bumping version {} (a queued click from the old run would still apply)", pb.version)));
        }
        SOp::Stale(_) | SOp::NextStale if pb != pa => v.push(("SH6", format!("a stale expectVersion moved the show: {pb:?} -> {pa:?}"))),
        SOp::TimerStale if pb != pa || before.round_timer != after.round_timer => {
            v.push(("SH10", format!("a stale timer command moved the show: {:?} -> {:?}", before.round_timer, after.round_timer)))
        }
        SOp::DoubleClick(_) if pa.version > pb.version + 1 => {
            v.push(("SH6", format!("a double-click advanced {} versions", pa.version - pb.version)));
        }
        _ => {}
    }
    // SH8: a reveal awards exactly what it shows; replays get a fresh round id.
    if pb.step.is_open() && pa.step.is_reveal() && pb.phase == pa.phase {
        let rd = after.view.quiz().and_then(|q| q.reveal_data.clone());
        let delta: BTreeMap<String, i64> =
            pa.scores.iter().map(|(k, s)| (k.clone(), s - pb.scores.get(k).copied().unwrap_or(0))).filter(|(_, d)| *d != 0).collect();
        if rd.as_ref().is_some_and(|rd| rd.already_scored) {
            tally(&REPLAYED_REVEALS);
        }
        if let Some(rd) = rd {
            if rd.points != delta {
                v.push(("SH8", format!("reveal shows points {:?} but the scoreboard moved by {delta:?}", rd.points)));
            }
            if let Some(e) = seat_pick_mismatch(&b.recorded, &rd.seat_picks) {
                v.push(("SH9", e));
            }
        }
    }
    // SH9: a revealed round's picks are frozen (late TVs get the settled state).
    let revealed = |s: &ShowStateSnapshot| s.view.quiz().and_then(|q| Some((q.prompt.as_ref()?.round_id.clone(), q.reveal_data.as_ref()?.seat_picks.clone())));
    if let (Some((rb, pb_picks)), Some((ra, pa_picks))) = (revealed(before), revealed(&after)) {
        if rb == ra && pb_picks != pa_picks {
            v.push(("SH9", format!("revealed round {ra}'s seatPicks changed {pb_picks:?} -> {pa_picks:?}")));
        }
    }
    if let Some(id) = after.view.quiz().and_then(|q| q.prompt.as_ref()).map(|p| p.round_id.clone()) {
        let entered = before.view.quiz().and_then(|q| q.prompt.as_ref()).map(|p| p.round_id.clone()) != Some(id.clone());
        if entered && pa.step.is_open() && !r.round_ids.insert(id.clone()) {
            v.push(("SH8", format!("round id {id} was reused for a new visit (stale answers would land)")));
        }
    }

    // SH12 model: arrival order of each seat's latest accepted answer, from
    // the GM's recorded answers (one op changes at most one seat's answer).
    let cur_round = after.view.quiz().and_then(|q| q.prompt.as_ref()).map(|p| p.round_id.clone());
    if cur_round != r.answer_round {
        r.answer_round = cur_round;
        r.answer_order.clear();
    }
    for a in &cues.live_answers {
        if b.recorded.iter().find(|x| x.seat_id == a.seat_id).map(|x| &x.answer) != Some(&a.answer) {
            r.answer_seq += 1;
            r.answer_order.insert(a.seat_id.clone(), r.answer_seq);
        }
    }
    // SH12: D-27 Feud rounds stay secret while open and score fairly once.
    if open_feud(&after).is_some() && after.live_picks.is_some() {
        v.push(("SH12", "livePicks published while a Feud round is open".into()));
    }
    let fp = |s: &ShowStateSnapshot| s.view.quiz().and_then(|q| q.prompt.clone()).filter(|p| is_feud(p.kind));
    if let (Some(pb_), Some(pa_)) = (open_feud(before), fp(&after)) {
        let rd = after.view.quiz().and_then(|q| q.reveal_data.as_ref());
        if let (true, Some(rd)) = (pa.step.is_reveal() && pb_.round_id == pa_.round_id, rd) {
            tally(&FEUD_REVEALS);
            let delta: BTreeMap<String, i64> =
                pa.scores.iter().map(|(k, s)| (k.clone(), s - pb.scores.get(k).copied().unwrap_or(0))).filter(|(_, d)| *d != 0).collect();
            let replay = r.scored_rounds.contains(&pa_.title);
            if replay {
                tally(&FEUD_REPLAYS);
            }
            let truth = FeudTruth { order: &r.answer_order, replay, delta: &delta };
            if let Some(e) = feud_reveal_error(&pa_, rd, &b.recorded, &r.a, &truth) {
                v.push(("SH12", e));
            }
            r.scored_rounds.insert(pa_.title.clone());
            // A true split: two winners named two DIFFERENT tied #1 answers.
            let won: BTreeSet<&str> = b
                .recorded
                .iter()
                .filter(|a| rd.winner_seat_ids.contains(&a.seat_id))
                .filter_map(|a| match &a.answer {
                    AnswerView::Choice { choice_id } if rd.majority_choice_ids.contains(choice_id) => Some(choice_id.as_str()),
                    _ => None,
                })
                .collect();
            if won.len() >= 2 {
                tally(&FEUD_TIE_SPLITS);
            }
        }
    }

    // SH14: no launch until every active seat contributed. (Runs first: SH11
    // reads its model of who the GM excused.)
    if let Some(e) = crew_error(state, r, op, b, &after).await {
        v.push(("SH14", e));
    }
    // SH11: D-26 live picks and the coupled switchboard.
    if let Some(e) = live_picks_error(&after, &cues.live_answers) {
        v.push(("SH11", e));
    }
    if let Some(e) = coop_error(op, before, &after) {
        v.push(("SH11", e));
    }
    if let Some(e) = coop_private_error(state, r, op, before, &after).await {
        v.push(("SH11", e));
    }
    if let (SOp::Tick(ms), ShowView::Act4Save2026(cb)) = (op, &before.view) {
        if let Some(e) = coop_tick_error(ms, cb.step, &cb.coop_state, before, &after) {
            v.push(("SH11", e));
        }
    }
    if let SOp::CloseRaced(_, ms) = op {
        if let Some(e) = raced_close_error(b.leaving.as_deref(), ms, before, &after) {
            v.push(("SH11", e));
        }
    }

    // SH13: sequence-acked dial sends.
    if let Some(e) = dial_seq_error(state, r, op, b, &after).await {
        v.push(("SH13", e));
    }

    // SH10: the D-24 countdown.
    if let Some(e) = timer_error(&after) {
        v.push(("SH10", e));
    }
    if let Some(e) = timer_transition_error(op, before, &after) {
        v.push(("SH10", e));
    }

    // SH3 / SH5: every frame delivered since the last check. Each entry is
    // (where, the whole frame as a phone/TV receives it, the show state in it).
    let after_json = serde_json::to_value(&after).unwrap_or(Value::Null);
    let room_info = serde_json::to_value(lobby::snapshot(state).await).unwrap_or(Value::Null);
    let mut public = vec![("/api/room/info".to_string(), room_info, after_json.clone())];
    // (frame, the sockets it is queued for) for the per-phone check.
    let live_ids: Vec<u64> = r.ids.iter().zip(&r.rx).filter(|(_, rx)| rx.is_some()).map(|(id, _)| *id).collect();
    let mut queued: Vec<(RoomServerMessage, Vec<u64>)> = Vec::new();
    loop {
        match r.events.try_recv() {
            Ok(m) => {
                queued.push((m.clone(), live_ids.clone()));
                if let Some(rev) = rev_of(&m) {
                    if r.last_rev.is_some_and(|l| rev <= l) {
                        v.push(("SH5", format!("broadcast rev {rev} after {:?}: a socket could step back in time", r.last_rev)));
                    }
                    r.last_rev = Some(rev);
                }
                if matches!(m, RoomServerMessage::ShowHostCues { .. }) {
                    v.push(("SH3", "show-host-cues was BROADCAST (every room socket got the answer key)".into()));
                }
                let show = public_json(&m).unwrap_or_else(|| after_json.clone());
                public.push(("broadcast".into(), serde_json::to_value(&m).unwrap_or(Value::Null), show));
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
                let show = public_json(&m).unwrap_or_else(|| after_json.clone());
                public.push((format!("direct to c{i}"), serde_json::to_value(&m).unwrap_or(Value::Null), show));
                queued.push((m, vec![r.ids[i]]));
            }
        }
    }
    // SH12 gates on the explorer's authoritative state, never on a frame's `step`.
    let open = authoritative_open_feud(&after, &cues);
    for (where_, frame, show) in &public {
        if let Some(e) = public_leak(show, Some(&r.model.revealed), Some(&r.model.done)) {
            v.push(("SH3", format!("{where_}: {e}")));
        }
        if let Some(e) = feud_leak(frame, show, open) {
            v.push(("SH12", format!("{where_}: {e}")));
        }
    }
    // SH11 (PR #61 review): every Mission Control frame queued for a seated
    // phone, as it would be written NOW (after this op), must be cut down to
    // that phone. The frames held back from the last HELD_OPS ops model a
    // socket whose writer lags behind (e.g. still holding a Mission Control
    // frame when the GM skips to the vault, or leaves and reopens the stage).
    let own = lobby::ownership(state).await;
    let phones = in_play(&own, r);
    let mission = |m: &RoomServerMessage| public_json(m).is_some_and(|s| s["step"] == "stage1_switchboard");
    let fresh: Vec<(RoomServerMessage, Vec<u64>)> = queued.into_iter().filter(|(m, _)| mission(m)).collect();
    let lagged: Vec<(RoomServerMessage, Vec<u64>)> = r.held.iter().flatten().cloned().collect();
    r.held.push_back(fresh.clone());
    while r.held.len() > HELD_OPS {
        r.held.pop_front();
    }
    let live_visit = coop_of_snap(&after).map(|c| c.mission_visit);
    for (m, conns) in lagged.iter().chain(&fresh) {
        for id in conns.iter().filter(|id| live_ids.contains(id)) {
            let Some(me) = own.conns.iter().find(|(c, _)| c == id).and_then(|(_, s)| s.clone()) else { continue };
            if after.view.step() != ShowStep::Stage1Switchboard {
                tally(&COOP_STALE_FRAMES);
            }
            let written = lobby::personalize(state, *id, m.clone()).await;
            let Some(cs) = public_json(&written).and_then(|v| serde_json::from_value::<CoopState>(v["coopState"].clone()).ok()) else { continue };
            if let Some(e) = phone_view_error(*id, Some(&me), &cs, phones, false) {
                v.push(("SH11", format!("queued frame to socket {id}: {e}")));
            }
            let original = public_json(m).and_then(|v| serde_json::from_value::<CoopState>(v["coopState"].clone()).ok());
            if let Some(e) = original.and_then(|o| old_visit_frame_error(&me, &o, &cs, live_visit)) {
                v.push(("SH11", format!("queued frame to socket {id}: {e}")));
            }
        }
    }
    let secrets = if after.view.step() == ShowStep::Stage1Switchboard { mission_secrets(state, r).await } else { BTreeSet::new() };
    if !secrets.is_empty() {
        tally(&COOP_CUE_CHECKS);
        if let Some(e) = cue_leak(&serde_json::to_value(&cues).unwrap_or(Value::Null), &secrets) {
            v.push(("SH11", format!("GM cues (a reconnecting /ws/gm gets these): {e}")));
        }
    }
    let mut gm_cues = Vec::new();
    while let Ok(o) = r.gm_rx.try_recv() {
        if let Outbound::Msg(RoomServerMessage::ShowHostCues { cues, rev }) = o {
            if let Some(e) = cue_leak(&serde_json::to_value(&cues).unwrap_or(Value::Null), &secrets) {
                v.push(("SH11", format!("GM cue frame: {e}")));
            }
            if r.last_cue_rev.is_some_and(|l| rev <= l) {
                v.push(("SH5", format!("GM cue rev {rev} after {:?}", r.last_cue_rev)));
            }
            r.last_cue_rev = Some(rev);
            gm_cues.push(cues.version);
        }
    }
    if pa.version != pb.version && !gm_cues.contains(&pa.version) {
        v.push(("SH5", format!("version {} -> {} but the GM got cues for {gm_cues:?}", pb.version, pa.version)));
    }
    v
}

/// `bingo.json` as GM Studio's bingo editor persists it (member-keyed map,
/// FREE center), plus a short legacy-shaped card so both readers are covered.
fn bingo_json(a: &str, b: &str) -> String {
    let cells: Vec<Value> = (0..25)
        .map(|i| match i {
            12 => json!({"text": "FREE", "completed": false, "freeSpace": true}),
            _ => json!({"text": format!("goal {i}"), "completed": i % 6 == 0 || i == 1, "highlight": i == 1}),
        })
        .collect();
    json!({
        "cards": {
            a: {"memberId": a, "title": "A's 2026 Bingo", "cells": cells, "updatedAt": "2026-12-01T00:00:00Z"},
            b: {"memberId": b, "title": "B's 2026 Bingo", "cells": [{"text": "learn guitar", "completed": false}, {"text": "run 5k", "completed": true}], "updatedAt": "2026-12-01T00:00:00Z"},
        },
        "media": {}
    })
    .to_string()
}

async fn fresh(world: &World) -> Run {
    let state = &world.state;
    *state.lobby.state.lock().await = LobbyState::with_show_seed(0x5eed).with_manual_clock(1_000_000);
    let events = state.lobby.tx.subscribe();
    let mut ids = [0; CONNS];
    let mut rx = Vec::new();
    for id in ids.iter_mut() {
        let (c, r) = lobby::register(state, Channel::Room).await;
        *id = c;
        rx.push(Some(r));
    }
    let (gm, gm_rx) = lobby::register(state, Channel::Gm).await;
    let mut r = Run {
        ids,
        rx,
        gm,
        gm_rx,
        events,
        a: world.fx(Who::A).id.clone(),
        b: world.fx(Who::B).id.clone(),
        model: Model::default(),
        round_ids: BTreeSet::new(),
        scored_rounds: HashSet::new(),
        answer_round: None,
        answer_order: BTreeMap::new(),
        answer_seq: 0,
        last_rev: None,
        last_cue_rev: None,
        held: VecDeque::new(),
        dial_acks: BTreeMap::new(),
        clock: 1_000_000,
        crew_visit: 0,
        crew: BTreeMap::new(),
        credited: BTreeSet::new(),
        tank: Tank::default(),
    };
    // Alice on c0, Bob on c1, c2 is a spare phone (reclaims, lurking).
    for (c, m) in [(0, r.a.clone()), (1, r.b.clone())] {
        send(state, r.ids[c], Channel::Room, &json!({"type": "join-seat", "memberId": m})).await;
    }
    // Discard setup traffic (remembering how far rev got).
    while let Ok(m) = r.events.try_recv() {
        r.last_rev = rev_of(&m).or(r.last_rev);
    }
    for x in r.rx.iter_mut().flatten() {
        while x.try_recv().is_ok() {}
    }
    while let Ok(o) = r.gm_rx.try_recv() {
        if let Outbound::Msg(m) = o {
            r.last_cue_rev = rev_of(&m).or(r.last_cue_rev);
        }
    }
    r
}

async fn scenario(world: &World, ops: &[SOp]) -> Option<(Violation, Vec<String>)> {
    let state = &world.state;
    let mut r = fresh(world).await;
    let mut trace = vec!["0. setup: c0 joins Alice, c1 joins Bob, GM connected".to_string()];
    for (n, op) in ops.iter().enumerate() {
        trace.push(format!("{}. {}", n + 1, op.describe()));
        let before = before_op(state, &r, *op).await;
        exec(state, &mut r, *op).await;
        if let Some((prop, detail)) = check(state, &mut r, *op, &before).await.into_iter().next() {
            return Some((Violation { key: format!("{prop}|{}|-", op.kind()), detail }, trace));
        }
    }
    None
}

/// Deterministic op sequence #`i`: a short prefix that lands deep in one
/// act (so random tails hit open rounds, a nearly solved switchboard and the
/// Bingo spotlight often), then `len` seeded random ops.
pub fn sequence(i: usize, len: usize) -> Vec<SOp> {
    let a = SOp::alphabet();
    let mut ops: Vec<SOp> = match i % 8 {
        0 => vec![SOp::Start, SOp::Next],
        1 => vec![SOp::Jump(ShowPhase::Act3HotSeat), SOp::Next],
        2 => match (i / 8) % 7 {
            0 => vec![SOp::Jump(ShowPhase::Act4Save2026), SOp::Next],
            // PR #61 re-check: Bob's phone drops 1ms before both orders are due,
            // and the deadline tick lands while the drop is still being handled.
            3 => [SOp::Jump(ShowPhase::Act4Save2026), SOp::Next, SOp::Tick(1_500)]
                .into_iter()
                .chain(std::iter::repeat_n(SOp::Tick(2_000), 5))
                .chain([SOp::Tick(1_999), SOp::CloseRaced(1, 1)])
                .collect(),
            // PR #61 re-check: live orders, then the GM leaves and reopens Mission Control
            // while frames of the first visit are still queued (lagging sockets).
            4 => vec![SOp::Jump(ShowPhase::Act4Save2026), SOp::Next, SOp::Tick(2_000), SOp::Jump(ShowPhase::Act4Save2026), SOp::Next, SOp::Tick(2_000)],
            // PR #61: Alice alone gets an order for her own gadget, then Bob is back.
            1 => vec![SOp::Jump(ShowPhase::Act4Save2026), SOp::Next, SOp::Close(1), SOp::Tick(2_000), SOp::Reopen(1), SOp::JoinB(1)],
            // #95 (SH14): Bob fills every order Alice shouts, so the tank sits at
            // 99% waiting on Alice to work a gadget and Bob to shout (random
            // tails finish it, excuse one, drop a phone past its grace...).
            5 => [SOp::Jump(ShowPhase::Act4Save2026), SOp::Next].into_iter().chain((0..8).flat_map(|_| [SOp::Tick(2_000), SOp::Coop(0)])).collect(),
            // #98 review (SH14): Bob's phone is off when Mission Control opens, Alice
            // fills the tank alone, and Bob joins during the celebratory beat.
            6 => [SOp::Close(1), SOp::Jump(ShowPhase::Act4Save2026), SOp::Next]
                .into_iter()
                .chain((0..6).flat_map(|_| [SOp::Tick(2_000), SOp::Coop(0)]))
                .chain([SOp::Reopen(1), SOp::JoinB(1)])
                .collect(),
            // PR #61: live orders, then the GM skips to the vault (lagging frames).
            _ => vec![SOp::Jump(ShowPhase::Act4Save2026), SOp::Next, SOp::Tick(2_000), SOp::ForceLaunch],
        },
        // D-30: a tank one order from full (random tails then fill it, knock,
        // drop a phone, tick it open, mash, force...).
        5 => [SOp::Jump(ShowPhase::Act4Save2026), SOp::Next].into_iter().chain((0..3).flat_map(|_| [SOp::Tick(2_000), SOp::Coop(0), SOp::Coop(1)])).collect(),
        // ...and a vault one mash from charged (the GM skipped the board).
        6 => [SOp::Jump(ShowPhase::Act4Save2026), SOp::Next, SOp::ForceLaunch].into_iter().chain(std::iter::repeat_n(SOp::Mash(0), 39)).collect(),
        // Intro + 3 family-total Over/Under rounds (open, reveal) -> Bingo.
        3 => std::iter::once(SOp::Jump(ShowPhase::Act5WrappedBingo)).chain(std::iter::repeat_n(SOp::Next, 7)).collect(),
        // D-27: an open Feud round (Act 3 rounds 1/3/5: Who Wrote That?!, tied
        // Survey Says!, clear Survey Says!), so tails answer, tie, reveal and replay.
        // Some land with the tied #1 already split between the seats, or on a
        // replay of a Feud round that was scored earlier in the run.
        4 => {
            let to = |round: usize| std::iter::once(SOp::Jump(ShowPhase::Act3HotSeat)).chain(std::iter::repeat_n(SOp::Next, 3 + 4 * (round / 2)));
            match (i / 8) % 6 {
                k @ 0..=2 => to(2 * k + 1).collect(),
                3 => to(3).chain([SOp::AnswerRight(0), SOp::AnswerTie(1)]).collect(),
                4 => to(3).chain([SOp::AnswerTie(0), SOp::AnswerRight(1), SOp::Reveal]).chain(to(3)).collect(),
                _ => to(1).chain([SOp::AnswerRight(1), SOp::Next]).chain(to(1)).collect(),
            }
        }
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
    let bank = feud_bank(&w.fx(Who::A).id, &w.fx(Who::B).id);
    w.state.store.try_lock().expect("a fresh world's store is free").feud = bank;
    w
}

// Coverage evidence: a pass must not mean "the deep states were never reached".
// Only the seeded sequences count: the self-check's scripted controls drive
// the same paths, and must not make an empty or shallow run look covered.
thread_local! {
    static SEEDED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Counts one piece of coverage evidence, if a seeded sequence produced it.
fn tally(counter: &AtomicUsize) {
    tally_n(counter, 1);
}

fn tally_n(counter: &AtomicUsize, n: usize) {
    if SEEDED.with(std::cell::Cell::get) {
        counter.fetch_add(n, Ordering::Relaxed);
    }
}

static STEPS: Mutex<BTreeSet<(ShowPhase, ShowStep)>> = Mutex::new(BTreeSet::new());
static SCORED_REVEALS: AtomicUsize = AtomicUsize::new(0);
static RECLAIMS_MID_ROUND: AtomicUsize = AtomicUsize::new(0);
static CLOSES_MID_ROUND: AtomicUsize = AtomicUsize::new(0);
static FORGED: AtomicUsize = AtomicUsize::new(0);
static BINGO_REVEALS: AtomicUsize = AtomicUsize::new(0);
static REVOKED_FRAMES: AtomicUsize = AtomicUsize::new(0);
static STALE_OR_DOUBLE: AtomicUsize = AtomicUsize::new(0);
static REPLAYED_REVEALS: AtomicUsize = AtomicUsize::new(0);
static AUTO_REVEALS: AtomicUsize = AtomicUsize::new(0);
static ALL_IN_REVEALS: AtomicUsize = AtomicUsize::new(0);
static AUTO_ADVANCES: AtomicUsize = AtomicUsize::new(0);
static PAUSED_TICKS: AtomicUsize = AtomicUsize::new(0);
static COOP_AUTO_ADVANCES: AtomicUsize = AtomicUsize::new(0);
static COOP_AUTO_LAUNCHES: AtomicUsize = AtomicUsize::new(0);
static COOP_ORDERS_DONE: AtomicUsize = AtomicUsize::new(0);
static COOP_SOLO_HANDOFFS: AtomicUsize = AtomicUsize::new(0);
static COOP_STALE_FRAMES: AtomicUsize = AtomicUsize::new(0);
static COOP_RACED_CLOSES: AtomicUsize = AtomicUsize::new(0);
static COOP_OLD_VISIT_FRAMES: AtomicUsize = AtomicUsize::new(0);
static COOP_CUE_CHECKS: AtomicUsize = AtomicUsize::new(0);
static COOP_MISNAMED: AtomicUsize = AtomicUsize::new(0);
static HOT_SEAT_LIVE: AtomicUsize = AtomicUsize::new(0);
static FEUD_OPEN: AtomicUsize = AtomicUsize::new(0);
static FEUD_REVEALS: AtomicUsize = AtomicUsize::new(0);
static FEUD_TIE_SPLITS: AtomicUsize = AtomicUsize::new(0);
static FEUD_REPLAYS: AtomicUsize = AtomicUsize::new(0);
static DIAL_FRESH_ACKED: AtomicUsize = AtomicUsize::new(0);
static DIAL_STALE_SENDS: AtomicUsize = AtomicUsize::new(0);
static DIAL_STALE_ORDERED: AtomicUsize = AtomicUsize::new(0);
static CREW_FILLS: AtomicUsize = AtomicUsize::new(0);
static CREW_HELD: AtomicUsize = AtomicUsize::new(0);
static CREW_EXCUSES: AtomicUsize = AtomicUsize::new(0);
static CREW_GRACE_FILLS: AtomicUsize = AtomicUsize::new(0);
static CREW_HELD_MISSES: AtomicUsize = AtomicUsize::new(0);
static CREW_LATE_AFTER_FILL: AtomicUsize = AtomicUsize::new(0);
static TANK_FULL_OPS: AtomicUsize = AtomicUsize::new(0);

fn cover(pa: &Pace, pb: &Pace, op: SOp) {
    if !SEEDED.with(std::cell::Cell::get) {
        return;
    }
    if let Ok(mut s) = STEPS.lock() {
        s.insert((pa.phase, pa.step));
    }
    let open_answered = pb.step.is_open() && pb.round.is_some();
    match op {
        _ if op.is_gm() && pa.scores.values().sum::<i64>() > pb.scores.values().sum::<i64>() => {
            tally(&SCORED_REVEALS);
        }
        SOp::JoinA(_) | SOp::JoinB(_) if open_answered => {
            tally(&RECLAIMS_MID_ROUND);
        }
        SOp::Close(_) if open_answered => {
            tally(&CLOSES_MID_ROUND);
        }
        SOp::RoomForge(..) => {
            tally(&FORGED);
        }
        SOp::Stale(_) | SOp::DoubleClick(_) | SOp::NextStale if pb.phase != ShowPhase::Lobby => {
            tally(&STALE_OR_DOUBLE);
        }
        SOp::BingoStamp | SOp::BingoSpot(_) if pb.step == ShowStep::BingoSpotlight => {
            tally(&BINGO_REVEALS);
        }
        _ => {}
    }
}

/// One line of coverage evidence for the summary.
pub fn coverage() -> String {
    let steps = STEPS.lock().map(|s| s.len()).unwrap_or(0);
    let legal: usize = ShowPhase::ALL.iter().map(|p| p.steps().len()).sum();
    format!(
        "reached {steps}/{legal} legal phase/step states; {} scoring transitions, {} seat reclaims and {} disconnects mid-round, {} forged GM frames on /ws/room, {} bingo stamp/spotlight reveals, {} frames from revoked sockets, {} stale/double clicks mid-show, {} replayed reveals, {} timer auto-reveals ({} after an all-in beat), {} ticks on a paused countdown, {} reveal auto-advances, {} switchboard auto-advances, {} vault auto-launches, {} shouted orders done ({} joins onto a solo order, {} stale Mission Control frames re-cut per phone, {} written after the stage reopened, {} drops racing their own orders' deadline, {} GM cue checks, {} right moves named for a dead order), {} live Hot Seat pick states, {} open Feud frames, {} Feud reveals ({} tied #1 split between winners, {} replays), {} fresh dial sends acked, {} repeated/late dial sends ignored ({} naming a live order), {} tank fills checked against the crew ({} after a dropped phone's grace), {} ops held at 99% for the crew, {} GM excuses that freed a seat, {} orders expired on a held tank, {} phones joining a full tank, {} ops on a latched full tank",
        SCORED_REVEALS.load(Ordering::Relaxed),
        RECLAIMS_MID_ROUND.load(Ordering::Relaxed),
        CLOSES_MID_ROUND.load(Ordering::Relaxed),
        FORGED.load(Ordering::Relaxed),
        BINGO_REVEALS.load(Ordering::Relaxed),
        REVOKED_FRAMES.load(Ordering::Relaxed),
        STALE_OR_DOUBLE.load(Ordering::Relaxed),
        REPLAYED_REVEALS.load(Ordering::Relaxed),
        AUTO_REVEALS.load(Ordering::Relaxed),
        ALL_IN_REVEALS.load(Ordering::Relaxed),
        PAUSED_TICKS.load(Ordering::Relaxed),
        AUTO_ADVANCES.load(Ordering::Relaxed),
        COOP_AUTO_ADVANCES.load(Ordering::Relaxed),
        COOP_AUTO_LAUNCHES.load(Ordering::Relaxed),
        COOP_ORDERS_DONE.load(Ordering::Relaxed),
        COOP_SOLO_HANDOFFS.load(Ordering::Relaxed),
        COOP_STALE_FRAMES.load(Ordering::Relaxed),
        COOP_OLD_VISIT_FRAMES.load(Ordering::Relaxed),
        COOP_RACED_CLOSES.load(Ordering::Relaxed),
        COOP_CUE_CHECKS.load(Ordering::Relaxed),
        COOP_MISNAMED.load(Ordering::Relaxed),
        HOT_SEAT_LIVE.load(Ordering::Relaxed),
        FEUD_OPEN.load(Ordering::Relaxed),
        FEUD_REVEALS.load(Ordering::Relaxed),
        FEUD_TIE_SPLITS.load(Ordering::Relaxed),
        FEUD_REPLAYS.load(Ordering::Relaxed),
        DIAL_FRESH_ACKED.load(Ordering::Relaxed),
        DIAL_STALE_SENDS.load(Ordering::Relaxed),
        DIAL_STALE_ORDERED.load(Ordering::Relaxed),
        CREW_FILLS.load(Ordering::Relaxed),
        CREW_GRACE_FILLS.load(Ordering::Relaxed),
        CREW_HELD.load(Ordering::Relaxed),
        CREW_EXCUSES.load(Ordering::Relaxed),
        CREW_HELD_MISSES.load(Ordering::Relaxed),
        CREW_LATE_AFTER_FILL.load(Ordering::Relaxed),
        TANK_FULL_OPS.load(Ordering::Relaxed),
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
                // From here on this thread only runs seeded sequences.
                SEEDED.with(|s| s.set(true));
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
    let mut self_fail = self_fail.into_inner().unwrap();
    // PR #61 re-check 3: SH11's two race checkers must have had something to
    // check in the seeded run itself (not just in the self-check's controls).
    let (old_visit, raced) = (COOP_OLD_VISIT_FRAMES.load(Ordering::Relaxed), COOP_RACED_CLOSES.load(Ordering::Relaxed));
    if old_visit == 0 || raced == 0 {
        self_fail.push(format!(
            "SH11 coverage: {seqs} seeded sequences wrote {old_visit} Mission Control frames after the stage reopened and raced {raced} drops against their own orders' deadline (need at least one of each): {}",
            coverage()
        ));
    }
    // A pass must not mean "no Feud round was ever revealed".
    // (Only seeded sequences count; the self-check's controls do not.)
    if seqs >= 1_000 && [&FEUD_REVEALS, &FEUD_TIE_SPLITS, &FEUD_REPLAYS].iter().any(|c| c.load(Ordering::Relaxed) < 10) {
        self_fail.push(format!("SH12 coverage: {}", coverage()));
    }
    // SH13 must have judged real dial frames, including late ones naming a live
    // order (about 2 per 1,000 sequences, so only runs of 10,000+ are gated).
    if seqs >= 10_000 && [&DIAL_FRESH_ACKED, &DIAL_STALE_SENDS, &DIAL_STALE_ORDERED].iter().any(|c| c.load(Ordering::Relaxed) < 10) {
        self_fail.push(format!("SH13 coverage: {}", coverage()));
    }
    // SH14 must have judged real fills and seen the tank held for the crew.
    // #98 review: and seen an order expire on a held tank, and a phone join a full one.
    if seqs >= 1_000 && [&CREW_FILLS, &CREW_HELD, &CREW_HELD_MISSES, &CREW_LATE_AFTER_FILL, &TANK_FULL_OPS].iter().any(|c| c.load(Ordering::Relaxed) < 1) {
        self_fail.push(format!("SH14 coverage: {}", coverage()));
    }
    (seqs, found.into_inner().unwrap(), self_fail)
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
    // c2 reclaims Alice's seat; c0's later frames are ones it sent before its close landed.
    let script = [SOp::Start, SOp::Next, SOp::AnswerRight(0), SOp::JoinA(2), SOp::AnswerWrong(0), SOp::JoinA(0), SOp::Close(0), SOp::Reveal];
    for op in script {
        let before = before_op(state, &r, op).await;
        if matches!(op, SOp::AnswerWrong(0) | SOp::JoinA(0)) && before.revoked.is_none() {
            fails.push(format!("SH7 control: c0 was superseded but {op:?} was not treated as a revoked socket's frame"));
        }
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
            let before = before_op(state, &r, op).await;
            exec(state, &mut r, op).await;
            if let Some((p, d)) = check(state, &mut r, op, &before).await.into_iter().next() {
                fails.push(format!("scripted walk {op:?} tripped {p}: {d}"));
            }
        }
    }
    if phases.len() != ShowPhase::ALL.len() {
        fails.push(format!("control walk only reached {phases:?}"));
    }
    // D-24 controls: both seats answer -> all-in beat -> a tick reveals;
    // a paused countdown survives a huge tick; resuming lets it expire.
    let mut r = fresh(world).await;
    for op in [SOp::Start, SOp::Next, SOp::AnswerRight(0), SOp::AnswerWrong(1)] {
        exec(state, &mut r, op).await;
    }
    let s = lobby::snapshot(state).await.show_state;
    if !s.round_timer.is_some_and(|t| t.all_in) {
        fails.push(format!("SH10 control: both seats answered but no all-in beat: {:?}", s.round_timer));
    }
    for op in [SOp::Tick(2_000), SOp::Next, SOp::TimerPause, SOp::Tick(600_000), SOp::TimerResume, SOp::Tick(61_000)] {
        let before = before_op(state, &r, op).await;
        exec(state, &mut r, op).await;
        if let Some((p, d)) = check(state, &mut r, op, &before).await.into_iter().next() {
            fails.push(format!("SH10 control {op:?} tripped {p}: {d}"));
        }
        let after = lobby::snapshot(state).await.show_state;
        let want_reveal = matches!(op, SOp::Tick(2_000) | SOp::Tick(61_000));
        if want_reveal != after.view.step().is_reveal() {
            fails.push(format!("SH10 control: after {op:?} the step is {:?}", after.view.step()));
        }
    }
    // Non-vacuity of SH10: a tick that reveals a round nobody's timer covered must be flagged.
    let open = lobby::snapshot(state).await.show_state;
    let mut untimed = open.clone();
    untimed.round_timer = None;
    let mut bumped = open.clone();
    bumped.version += 1;
    if timer_transition_error(SOp::Tick(1), &untimed, &bumped).is_none() {
        fails.push("SH10 checker: a tick moving an untimed step was not flagged".into());
    }

    // D-30 controls: two phones shout each other's orders until the tank is
    // full (wrong moves are free), a tick past the beat opens the vault; a
    // charged vault launches on a tick with no GM click.
    let mut r = fresh(world).await;
    for op in [SOp::Jump(ShowPhase::Act4Save2026), SOp::Next] {
        exec(state, &mut r, op).await;
    }
    let mut script: Vec<SOp> = vec![SOp::CoopKnock(0)];
    script.extend((0..5).flat_map(|_| [SOp::Tick(2_000), SOp::CoopKnock(1), SOp::CoopMisnamed(0), SOp::Coop(0), SOp::Coop(1)]));
    script.extend(std::iter::repeat_n(SOp::Mash(0), 45));
    script.push(SOp::Tick(2_000));
    let mut done = 0;
    // CoopMisnamed with a live held order on the board (PR #61 re-check 6), each completing nothing.
    let mut misnamed_live = 0;
    for op in script {
        let before = before_op(state, &r, op).await;
        exec(state, &mut r, op).await;
        if let Some((p, d)) = check(state, &mut r, op, &before).await.into_iter().next() {
            fails.push(format!("SH11 control {op:?} tripped {p}: {d}"));
        }
        let after = lobby::snapshot(state).await.show_state;
        if let (SOp::Coop(_), ShowView::Act4Save2026(b), ShowView::Act4Save2026(a)) = (op, &before.show.view, &after.view) {
            done += a.coop_state.orders_done.saturating_sub(b.coop_state.orders_done);
        }
        if let (SOp::CoopMisnamed(_), ShowView::Act4Save2026(b), ShowView::Act4Save2026(a)) = (op, &before.show.view, &after.view) {
            if b.step == ShowStep::Stage1Switchboard && !b.coop_state.orders.is_empty() && a.coop_state.orders_done == b.coop_state.orders_done {
                misnamed_live += 1;
            }
        }
    }
    if misnamed_live == 0 {
        fails.push("SH11 control: no right move named for a dead order ran against a live order (the orderId check is vacuous)".into());
    }
    let end = lobby::snapshot(state).await.show_state;
    match &end.view {
        ShowView::Act4Save2026(v) if v.step == ShowStep::Launched && !v.coop_state.launch_forced && !v.coop_state.switchboard_forced => {}
        other => fails.push(format!("SH11 control: phones + ticks did not fill, open and launch on their own: {:?}", other.step())),
    }
    if done < 7 {
        fails.push(format!("SH11 control: only {done} shouted orders were done (a full tank for 2 needs 7)"));
    }
    // SH13 control: both phones work their dials with fresh, repeated and
    // late seqs while orders come and go; nothing may trip, and late frames
    // naming a live order must actually have been judged.
    {
        let mut r = fresh(world).await;
        let mut script = vec![SOp::Jump(ShowPhase::Act4Save2026), SOp::Next];
        script.extend((0..20).flat_map(|_| {
            [
                SOp::Tick(2_000),
                SOp::Dial(0, DialSeq::Stale),
                SOp::Dial(1, DialSeq::Repeat),
                SOp::Dial(0, DialSeq::Fresh),
                SOp::Dial(1, DialSeq::Fresh),
                SOp::Dial(0, DialSeq::Repeat),
                SOp::Dial(1, DialSeq::Stale),
            ]
        }));
        let (mut judged, mut ordered) = (0, 0);
        for op in script {
            let before = before_op(state, &r, op).await;
            exec(state, &mut r, op).await;
            if let Some((p, d)) = check(state, &mut r, op, &before).await.into_iter().next() {
                fails.push(format!("SH13 control {op:?} tripped {p}: {d}"));
            }
            if let (SOp::Dial(_, k), Some(t)) = (op, &before.dial) {
                if k != DialSeq::Fresh {
                    judged += 1;
                    ordered += usize::from(t.order.is_some());
                }
            }
        }
        if judged == 0 || ordered == 0 {
            fails.push(format!("SH13 control: judged {judged} late dial frames, {ordered} naming a live order (need both)"));
        }
        let t = DialTarget { visit: 1, id: "g2".into(), value: 3, ack: 5, order: Some("o1".into()), send: 7 };
        let tank = ((40, 1, 0), (40, 1, 0));
        if dial_stale_error(&t, 5, Some((7, 5)), false, tank).is_none() {
            fails.push("SH13 checker: a repeated seq that turned the knob was not flagged".into());
        }
        if dial_stale_error(&t, 4, Some((3, 5)), true, ((40, 1, 0), (54, 2, 0))).is_none() {
            fails.push("SH13 checker: a late seq that completed its order was not flagged".into());
        }
        if dial_stale_error(&t, 4, Some((3, 5)), false, tank).is_some() {
            fails.push("SH13 checker: a late seq that changed nothing was flagged".into());
        }
    }
    // Non-vacuity of the PR #61 redaction checks (owner, queued frame, GM cues).
    {
        use rewind_rumble_server::show::{CoopGadget, CoopOrder, OrderWant};
        let order = |owner: &str, holder: &str, text: bool| CoopOrder {
            id: "o1".into(),
            gadget_id: "g1".into(),
            owner_seat_id: owner.into(),
            shown_to_seat_id: holder.into(),
            text: text.then(|| "ANN: YANK THE TURBO NOODLE!".into()),
            want: text.then(|| OrderWant { kind: GadgetKind::Lever, count: None, value: None, color: None }),
            total_ms: 12_000,
            remaining_ms: 9_000,
        };
        let mut cs = coop_of(&end);
        cs.orders = vec![order("ann", "ann", true)];
        if phone_view_error(0, Some("ann"), &cs, 2, true).is_none() {
            fails.push("SH11 checker: an owner reading their own order with 2 phones was not flagged".into());
        }
        if phone_view_error(0, Some("ann"), &cs, 1, true).is_some() {
            fails.push("SH11 checker: a solo phone's own order was flagged".into());
        }
        cs.orders = vec![order("bob", "cy", false)];
        if phone_view_error(0, Some("ann"), &cs, 3, false).is_none() {
            fails.push("SH11 checker: a stale frame with another pair's order was not flagged".into());
        }
        cs.orders = vec![];
        cs.gadgets = vec![CoopGadget { id: "g2".into(), seat_id: "bob".into(), kind: GadgetKind::Dial, label: "Wobbly Kazoo".into(), dial_value: Some(3), dial_ack: Some(0), wire_colors: None }];
        if phone_view_error(0, Some("ann"), &cs, 2, false).is_none() {
            fails.push("SH11 checker: another phone's gadget was not flagged".into());
        }
        let secrets: BTreeSet<String> = ["Wobbly Kazoo".to_string()].into();
        if cue_leak(&json!({"note": "Live orders: ANN: SET THE WOBBLY KAZOO TO 4!"}), &secrets).is_none() {
            fails.push("SH11 checker: order text in the GM cues was not flagged".into());
        }
        if cue_leak(&json!({"note": "Shouting now: Ann, Bob"}), &secrets).is_some() {
            fails.push("SH11 checker: holder names in the GM cues were flagged".into());
        }
        // PR #61 re-check: a frame from an earlier visit patched with the live visit's orders.
        let mut old = coop_of(&end);
        (old.mission_visit, old.gadgets, old.orders) = (2, vec![], vec![]);
        let mut patched = old.clone();
        patched.orders = vec![order("bob", "ann", true)];
        if old_visit_frame_error("ann", &old, &patched, Some(5)).is_none() {
            fails.push("SH11 checker: a visit-2 frame carrying visit 5's orders was not flagged".into());
        }
        if old_visit_frame_error("ann", &old, &old, Some(5)).is_some() || old_visit_frame_error("ann", &old, &patched, Some(2)).is_some() {
            fails.push("SH11 checker: an old frame's own share (or a live-visit frame) was flagged".into());
        }
        // PR #61 re-check: a drop before the deadline charged as misses by a mid-disconnect tick.
        use rewind_rumble_server::show::CoopOrderResult;
        let board = |missed: &[&str], orders: Vec<CoopOrder>| {
            let mut snap = end.clone();
            if let ShowView::Act4Save2026(v) = &mut snap.view {
                v.step = ShowStep::Stage1Switchboard;
                v.coop_state.mission_visit = 2;
                v.coop_state.orders_missed = missed.len() as u32;
                v.coop_state.orders = orders;
                v.coop_state.recent_orders = missed
                    .iter()
                    .map(|id| CoopOrderResult { id: (*id).into(), owner_seat_id: "ann".into(), shown_to_seat_id: "bob".into(), gadget_label: "Wobbly Kazoo".into(), kind: GadgetKind::Lever, done: false })
                    .collect();
            }
            snap
        };
        let due_in_1 = |id: &str, owner: &str, holder: &str| CoopOrder { id: id.into(), remaining_ms: 1, ..order(owner, holder, false) };
        let before = board(&[], vec![due_in_1("o1", "bob", "ann"), due_in_1("o2", "ann", "bob")]);
        if raced_close_error(Some("bob"), 1, &before, &board(&["o2", "o1"], vec![])).is_none() {
            fails.push("SH11 checker: a phone that left 1ms before its deadline being charged 2 misses was not flagged".into());
        }
        if raced_close_error(Some("bob"), 1, &before, &board(&[], vec![])).is_some() {
            fails.push("SH11 checker: cancelled orders of a phone that left were flagged".into());
        }
        if raced_close_error(Some("bob"), 12_000, &before, &board(&["o3"], vec![])).is_some() {
            fails.push("SH11 checker: a fresh solo order dealt after the drop expiring in the gap was flagged".into());
        }
        let others = board(&[], vec![due_in_1("o1", "ann", "cy")]);
        if raced_close_error(Some("bob"), 1, &others, &board(&["o1"], vec![])).is_some() {
            fails.push("SH11 checker: another pair's order expiring in the gap was flagged".into());
        }
    }
    // Non-vacuity of the D-30 privacy checks.
    let mut tv = serde_json::to_value(&end).unwrap();
    tv["coopState"]["orders"] = json!([{"id": "o1", "text": "ANN: YANK THE LEVER!"}]);
    if public_leak(&tv, None, None).is_none() {
        fails.push("SH11 checker: order text on a room-wide frame was not flagged".into());
    }
    // Non-vacuity of SH11.
    let mut leaky = serde_json::to_value(&end).unwrap();
    leaky["livePicks"] = json!({});
    if public_leak(&leaky, None, None).is_none() {
        fails.push("SH11 checker: livePicks outside a Hot Seat vote was not flagged".into());
    }
    let mut stale = end.clone();
    if let ShowView::Act4Save2026(v) = &mut stale.view {
        v.step = ShowStep::Stage1Switchboard;
        v.coop_state.advancing = false;
    }
    if coop_tick_error(10, ShowStep::Stage1Switchboard, &CoopState { advancing: false, ..coop_of(&stale) }, &stale, &end).is_none() {
        fails.push("SH11 checker: a tick advancing a board with no beat was not flagged".into());
    }

    fails.extend(feud_self_check(world).await);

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
    let mut picks_only = open.clone();
    picks_only["seatPicks"] = json!({ r.a.clone(): {"kind": "choice", "choiceId": "c0"} });
    if public_leak(&picks_only, None, None).is_none() {
        fails.push("SH3 checker: an open round carrying seatPicks was not flagged".into());
    }
    // Non-vacuity of SH9: a pick for a seat that never answered must be flagged.
    let rd: RevealData = serde_json::from_value(revealed["revealData"].clone()).unwrap();
    let phantom = vec![LiveAnswer { seat_id: "ghost".into(), answer: AnswerView::Text { text: "boo".into() } }];
    if seat_pick_mismatch(&phantom, &rd.seat_picks).is_none() {
        fails.push("SH9 checker: seatPicks disagreeing with the recorded answers was not flagged".into());
    }
    if public_leak(&open, None, None).is_some() || public_leak(&forged, None, None).is_none() {
        fails.push("SH3 checker: an open round with revealData was not flagged (or a clean one was)".into());
    }
    let cell_leak = json!({"phase": "act5_wrapped_bingo", "step": "bingo_spotlight", "bingoSpotlight": {"memberIndex": 0, "cells": [{"index": 3, "text": "x", "state": "done"}]}});
    if public_leak(&cell_leak, Some(&BTreeMap::new()), Some(&BTreeMap::new())).is_none() {
        fails.push("SH3 checker: an unstamped bingo cell showing `done` was not flagged".into());
    }
    let before = before_op(state, &r, SOp::Move(0)).await;
    let _ = state.lobby.tx.send(RoomServerMessage::ShowHostCues { cues: Box::new(lobby::host_cues(state).await), rev: u64::MAX });
    if !check(state, &mut r, SOp::Move(0), &before).await.iter().any(|(p, _)| *p == "SH3") {
        fails.push("SH3 checker: a broadcast of show-host-cues was not flagged".into());
    }
    fails
}

/// SH12 controls: walk to each Feud round, split the tied #1 between both
/// seats, reveal, replay; then tamper with frames and reveals to prove the
/// checker is not vacuous.
async fn feud_self_check(world: &World) -> Vec<String> {
    let mut fails = Vec::new();
    let state = &world.state;
    let mut r = fresh(world).await;
    // Round 1 (Who Wrote That?!): Alice names the author. Round 3 (tied
    // Survey Says!): Alice and Bob name DIFFERENT #1 answers. Then a jump back
    // replays round 3, which must pay nothing.
    let walk: Vec<SOp> = std::iter::once(SOp::Jump(ShowPhase::Act3HotSeat))
        .chain(std::iter::repeat_n(SOp::Next, 3))
        .chain([SOp::AnswerRight(0), SOp::AnswerWrong(1), SOp::Next, SOp::Next, SOp::Next, SOp::Next])
        .chain([SOp::AnswerRight(0), SOp::AnswerTie(1), SOp::Next])
        .chain(std::iter::once(SOp::Jump(ShowPhase::Act3HotSeat)))
        .chain(std::iter::repeat_n(SOp::Next, 7))
        .chain([SOp::AnswerTie(0), SOp::Next])
        .collect();
    let mut kinds = Vec::new();
    let mut reveals = Vec::new();
    for op in walk {
        let before = before_op(state, &r, op).await;
        exec(state, &mut r, op).await;
        for (p, d) in check(state, &mut r, op, &before).await {
            fails.push(format!("SH12 control {op:?} tripped {p}: {d}"));
        }
        let after = lobby::snapshot(state).await.show_state;
        if let Some(p) = open_feud(&after) {
            kinds.push(p.kind);
        }
        if let (Some(q), true) = (after.view.quiz(), after.view.step().is_reveal() && open_feud(&before.show).is_some()) {
            reveals.push(q.reveal_data.clone().expect("reveal step carries revealData"));
        }
    }
    if !kinds.contains(&RoundKind::WhoWroteThat) || !kinds.contains(&RoundKind::SurveySays) {
        fails.push(format!("SH12 control: the seeded Feud rounds were not reached at Act 3 rounds 1/3 (open kinds seen: {kinds:?})"));
    }
    match reveals.as_slice() {
        // (Walking back to round 3 also reveals round 1 unanswered: a replay too.)
        [wwt, tie, _, replay] => {
            if wwt.winner_seat_ids != vec![r.a.clone()] {
                fails.push(format!("SH12 control: Alice named the author but the winners were {:?}", wwt.winner_seat_ids));
            }
            if tie.winner_seat_ids.len() != 2 || tie.majority_choice_ids.len() != 2 {
                fails.push(format!("SH12 control: both tied #1 answers must win: {tie:?}"));
            }
            if !replay.already_scored || !replay.points.is_empty() {
                fails.push(format!("SH12 control: the replayed tied round paid again: {replay:?}"));
            }
            // Non-vacuity: a reveal that drops a tied #1, or pays a replay, must be flagged.
            let open = lobby::snapshot(state).await.show_state;
            let p = open.view.quiz().and_then(|q| q.prompt.clone()).expect("revealed prompt");
            let picks: Vec<LiveAnswer> = tie
                .seat_picks
                .iter()
                .filter_map(|(s, k)| match k {
                    RevealSeatPick::Choice { choice_id } => Some(LiveAnswer { seat_id: s.clone(), answer: AnswerView::Choice { choice_id: choice_id.clone() } }),
                    _ => None,
                })
                .collect();
            // Alice answered (a #1) before Bob (the other tied #1).
            let order: BTreeMap<String, u64> = [(r.a.clone(), 1), (r.b.clone(), 2)].into();
            let first = |delta| FeudTruth { order: &order, replay: false, delta };
            let fair = feud_reveal_error(&p, tie, &picks, &r.a, &first(&tie.points));
            if fair.is_some() {
                fails.push(format!("SH12 checker: the fair tied reveal was flagged: {fair:?}"));
            }
            let mut unfair = tie.clone();
            unfair.majority_choice_ids.truncate(1);
            if feud_reveal_error(&p, &unfair, &picks, &r.a, &first(&tie.points)).is_none() {
                fails.push("SH12 checker: a reveal dropping a tied #1 answer was not flagged".into());
            }
            // Bob gets the fastest bonus although Alice was right first.
            let mut swapped = tie.clone();
            swapped.points = [(r.a.clone(), points::CORRECT), (r.b.clone(), points::CORRECT + points::FASTEST_BONUS)].into();
            if feud_reveal_error(&p, &swapped, &picks, &r.a, &first(&swapped.points)).is_none() {
                fails.push("SH12 checker: the fastest bonus going to the later correct seat was not flagged".into());
            }
            // The reveal is right but the scoreboard moved by something else.
            let mut short: BTreeMap<String, i64> = tie.points.clone();
            short.remove(&r.b);
            if feud_reveal_error(&p, tie, &picks, &r.a, &first(&short)).is_none() {
                fails.push("SH12 checker: a scoreboard delta that differs from the reveal was not flagged".into());
            }
            // The engine claims alreadyScored on a round the model never scored.
            let mut lazy = tie.clone();
            lazy.already_scored = true;
            lazy.points.clear();
            let nothing = BTreeMap::new();
            if feud_reveal_error(&p, &lazy, &picks, &r.a, &first(&nothing)).is_none() {
                fails.push("SH12 checker: a first reveal claiming alreadyScored (paying nobody) was not flagged".into());
            }
            // A trailing bogus tally row.
            let mut bogus = tie.clone();
            bogus.tally.push(rewind_rumble_server::show::ChoiceTally { choice_id: "zz".into(), label: "bogus".into(), count: 0 });
            if feud_reveal_error(&p, &bogus, &picks, &r.a, &first(&tie.points)).is_none() {
                fails.push("SH12 checker: a trailing bogus tally row was not flagged".into());
            }
            // An approved answer ("A cold") missing from the board, counts relabelled to match.
            let mut dropped = p.clone();
            if let Some(c) = dropped.choices.iter_mut().find(|c| c.label == "A cold") {
                c.label = "A casserole".into();
            } else {
                fails.push(format!("SH12 control: the tied survey board lacks the approved answer \"A cold\": {:?}", p.choices));
            }
            if feud_reveal_error(&dropped, tie, &picks, &r.a, &first(&tie.points)).is_none() {
                fails.push("SH12 checker: an approved bank answer missing from the board was not flagged".into());
            }
            // A decoy reusing "A cold"'s id and sharing its 1 vote under that id.
            let mut shared = p.clone();
            if let Some(cold) = p.choices.iter().find(|c| c.label == "A cold") {
                let decoy = shared.choices.iter_mut().find(|c| !spec_labels(&p.title).contains(&c.label.as_str()));
                match decoy {
                    Some(d) => d.id = cold.id.clone(),
                    None => shared.choices.push(rewind_rumble_server::show::ShowChoice { id: cold.id.clone(), label: "A casserole".into(), member_id: None }),
                }
                let mut sh = tie.clone();
                sh.tally = shared
                    .choices
                    .iter()
                    .map(|c| rewind_rumble_server::show::ChoiceTally {
                        choice_id: c.id.clone(),
                        label: c.label.clone(),
                        count: picks.iter().filter(|a| a.answer == AnswerView::Choice { choice_id: c.id.clone() }).count() as u32,
                    })
                    .collect();
                if let Some(m) = sh.survey_counts.as_mut() {
                    m.retain(|id, _| shared.choices.iter().any(|c| &c.id == id));
                }
                if feud_reveal_error(&shared, &sh, &picks, &r.a, &first(&tie.points)).is_none() {
                    fails.push("SH12 checker: a decoy reusing the approved answer \"A cold\"'s choice id was not flagged".into());
                }
            }
            let mut miscounted = tie.clone();
            if let Some(n) = miscounted.survey_counts.as_mut().and_then(|m| m.values_mut().find(|n| **n == 1)) {
                *n = 2;
            }
            if feud_reveal_error(&p, &miscounted, &picks, &r.a, &first(&tie.points)).is_none() {
                fails.push("SH12 checker: a bank answer with the wrong vote count was not flagged".into());
            }
            let replay_truth = FeudTruth { order: &order, replay: true, delta: &BTreeMap::new() };
            let mut double = replay.clone();
            double.points.insert(r.a.clone(), points::CORRECT);
            if feud_reveal_error(&p, &double, &[], &r.a, &replay_truth).is_none() {
                fails.push("SH12 checker: a replayed Feud round paying points was not flagged".into());
            }
            let mut unflagged = replay.clone();
            unflagged.already_scored = false;
            if feud_reveal_error(&p, &unflagged, &[], &r.a, &replay_truth).is_none() {
                fails.push("SH12 checker: a replay without alreadyScored was not flagged".into());
            }
        }
        other => fails.push(format!("SH12 control: expected 4 Feud reveals (author, tie, replayed author, replayed tie), saw {other:?}")),
    }
    // Non-vacuity of the open-round leak checker.
    let mut r = fresh(world).await;
    for op in std::iter::once(SOp::Jump(ShowPhase::Act3HotSeat)).chain(std::iter::repeat_n(SOp::Next, 3)) {
        exec(state, &mut r, op).await;
    }
    let open = serde_json::to_value(lobby::snapshot(state).await.show_state).unwrap();
    let room = serde_json::to_value(lobby::snapshot(state).await).unwrap();
    let auth = open["prompt"]["kind"].as_str();
    if let Some(e) = feud_leak(&open, &open, auth).or_else(|| feud_leak(&room, &open, auth)).or_else(|| feud_leak(&room, &open, None)) {
        fails.push(format!("SH12 checker: a clean open Feud round was flagged: {e}"));
    }
    // Recursive scan: a secret anywhere in the frame (beside the prompt, in a
    // choice, in the room snapshot's players, in a direct-to-phone message).
    let pp = if open["quiz"]["prompt"].is_object() { "/quiz/prompt" } else { "/prompt" };
    for key in ["livePicks", "authorMemberId", "authorName", "voteCount", "voteCounts", "surveyTallies", "correctChoiceId", "correctChoiceIds", "winningChoiceIds", "totalSurveyVotes", "alreadyScored"] {
        let mut beside = open.clone();
        // (a sibling of `prompt`, so the prompt-shape allowlist alone cannot see it)
        if let Some(o) = beside.pointer_mut(pp.trim_end_matches("/prompt")).and_then(|v| v.as_object_mut()) {
            o.insert("extra".into(), json!({ "deep": { key: 1 } }));
        }
        let mut in_choice = open.clone();
        if let Some(c) = in_choice.pointer_mut(&format!("{pp}/choices/1")).and_then(|v| v.as_object_mut()) {
            c.insert("extra".into(), json!([{ key: "x" }]));
        }
        let mut in_room = room.clone();
        if let Some(pl) = in_room.pointer_mut("/players").and_then(|v| v.as_array_mut()) {
            pl.push(json!({ "meta": { key: true } }));
        }
        let ack = json!({"type": "show-answer-accepted", "roundId": "x", "answer": {"kind": "choice", "choiceId": "c0", key: "c0"}});
        for (where_, frame) in [("beside the prompt", &beside), ("inside a choice", &in_choice), ("in the room snapshot", &in_room), ("in a direct ack", &ack)] {
            if feud_leak(frame, &open, None).is_none() || feud_leak(frame, &open, auth).is_none() {
                fails.push(format!("SH12 checker: `{key}` nested {where_} on an open Feud round was not flagged"));
            }
        }
    }
    let prompt_path = if open["quiz"]["prompt"].is_object() { "/quiz/prompt" } else { "/prompt" };
    for (what, tamper) in [
        ("livePicks", json!({"livePicks": {}})),
        ("surveyCounts", json!({"surveyCounts": {"c0": 3}})),
        ("a choice count", json!(null)),
        ("the author note", json!({"note": "Written by Alice"})),
    ] {
        let mut leaky = open.clone();
        if what == "a choice count" {
            if let Some(c) = leaky.pointer_mut(&format!("{prompt_path}/choices/0")) {
                c["count"] = json!(3);
            }
        } else if let (Some(o), Some(t)) = (leaky.as_object_mut(), tamper.as_object()) {
            o.extend(t.clone());
        }
        if feud_leak(&leaky, &leaky, None).is_none() {
            fails.push(format!("SH12 checker: {what} on an open Feud round was not flagged"));
        }
    }
    // Strict allowlist: an unknown spoiler key (the whole bank) planted beside
    // the open prompt, inside it and inside a choice is caught by key, not name.
    let bank = json!({"answers": [{"label": "Gossip", "count": 3}], "respondents": 7});
    for (what, at) in [("beside the open prompt", ""), ("inside the open prompt", "/prompt"), ("inside a choice", "/prompt/choices/0")] {
        let mut planted = open.clone();
        if let Some(o) = planted.pointer_mut(at).and_then(|v| v.as_object_mut()) {
            o.insert("bank".into(), bank.clone());
        }
        let room_planted = json!({"type": "snapshot", "rev": 1, "room": {"showState": planted.clone()}});
        for (frame, show) in [(&planted, &planted), (&room_planted, &open)] {
            if feud_leak(frame, show, None).is_none() || feud_leak(frame, show, auth).is_none() {
                fails.push(format!("SH12 checker: the survey bank planted {what} was not flagged"));
            }
        }
        // Same payload under an innocuous name: only the allowlist can see it.
        let mut renamed = open.clone();
        if let Some(o) = renamed.pointer_mut(at).and_then(|v| v.as_object_mut()) {
            o.insert("extras".into(), json!({"g": [{"l": "Gossip", "n": 3}], "r": 7}));
        }
        if feud_leak(&renamed, &renamed, None).is_none() {
            fails.push(format!("SH12 checker: an unknown field planted {what} slipped past the allowlist"));
        }
    }
    // Authoritative gate: the GM's round is still open, yet a frame says
    // `step: "reveal"` with revealData (so the frame's own step can't gate it).
    let mut early = open.clone();
    early["step"] = json!("reveal");
    early["revealData"] = json!({"correctChoiceId": "c0", "winnerSeatIds": [], "points": {}});
    let early_frame = json!({"type": "show-state", "rev": 2, "show": early.clone()});
    if feud_leak(&early_frame, &early, auth).is_none() {
        fails.push("SH12 checker: a reveal broadcast while the GM's Feud round is still open was not flagged".into());
    }
    let mut stepped = open.clone();
    stepped["step"] = json!("prompt");
    if feud_leak(&stepped, &stepped, auth).is_none() {
        fails.push("SH12 checker: a non-vote step broadcast while the GM's Feud round is still open was not flagged".into());
    }
    if auth.is_none() {
        fails.push(format!("SH12 control: the authoritative state did not report the open Feud round: {open}"));
    }
    fails
}
