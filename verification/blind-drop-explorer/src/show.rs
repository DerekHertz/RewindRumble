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
//!   stamped or spotlighted them (or the DER-111 goal walk revealed their
//!   row), and then truthfully.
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
//!   DER-111: on a Goal Bingo spotlight a running, due goal walk is the only
//!   tick that moves the show: one version, same card, exactly its named row
//!   revealed; a held walk never moves and a due one always fires.
//!   (Room frames may start the all-in beat but never reveal: SH2.)
//! * SH11 (D-26): `livePicks` exists iff an Act 3 Hot Seat vote is open, and
//!   then equals exactly the recorded picks (Receipts / Freeze Frame stay
//!   secret until the reveal). Act 4 Sync Squads (#112): nothing in it is
//!   private, so every socket (each phone, the TV, `lobby::show_state_for`)
//!   gets the same show state; fuel stays 0-100 and room input never lowers
//!   it or charges a miss; `advancing` (the celebratory beat) runs iff the
//!   step's goal is met (a full tank / a charged vault); only a tick ends the
//!   beat, as exactly one version bump to the next step (never "forced"),
//!   and a tick past a full beat MUST advance; once launched, the rocket
//!   never launches again (no double launch, no double team bonus). The
//!   squads: at most [`MAX_SQUADS`], no seat in two, no two on the same
//!   control; while the tank fills, every member of an open or sputtering
//!   squad is in play (connected, not excused: a phone that drops dissolves
//!   its squad at once, with no miss, even when the window's deadline tick
//!   runs while `lobby::disconnect` still waits for the roster, `CloseRaced`),
//!   and with anyone in play there is always a squad (never a soft-lock).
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
//! * SH13: only an active safety holder can retract its own hold. Until all
//!   holders re-engage, gadget presses are inert and completed parts persist.
//!   For All Hands (#112 sync window, judged on the explorer's own clock): an
//!   attempt's window is [`SYNC_WINDOW_COZY_MS`] in a Cozy show or with a
//!   member in Simple Mode (the explorer's own record of `show-play-mode`),
//!   else [`SYNC_WINDOW_FULL_MS`], and its first action fixes it; an action
//!   lands only from a press; a squad succeeds only on the press that makes
//!   every member acted, no later than first action + window (inclusive),
//!   and sputters only on a tick past that; a valid press (a member's first,
//!   on its squad's open attempt, in this visit) always lands, so a press at
//!   the window's very end still counts; no open attempt outlives its window
//!   (timer safety: the tick that crosses it closes it); `tasksDone` and
//!   `tasksMissed` move by exactly the successes and sputters shown (a
//!   dissolved squad is never a miss); a second press from one phone, or a
//!   press naming another squad, another attempt or another visit, changes
//!   nothing.
//! * SH15 (DER-76 Family Feud boards, one approved player pitch by Alice plus
//!   the built-in boards): a board is host-paced (no countdown, no
//!   `livePicks`, never an auto-advance); an unflipped tile never carries its
//!   answer or points; strikes stay within 0..=3; the round bank equals the
//!   flipped tiles' points until the board resolves; the author can never
//!   buzz unless alone in the room; teams are disjoint seats of the lobby;
//!   a reveal is exactly a resolved board and pays every member of the
//!   winning team `bank x FEUD_POINT_SCALE` (nothing on a replay or with no
//!   winner). DER-77 Face-Off reps: each rep is a connected member of its
//!   team (never the author), a slot is empty only when nobody is eligible;
//!   only `show-feud-buzz` from a rep's seat during the Face-Off lands, any
//!   other buzz changes nothing; Swap Rep changes only the slot.
//! * SH16 (DER-77 Personal Jeopardy, the last Act 3 round): untimed, no
//!   `livePicks`; the board agrees with the GM's key; no open answer,
//!   `subjectSeatId` or key reaches a public frame, `revealedAnswer` only
//!   when `revealed`; `show-jeopardy-subject` only to the subject's own
//!   sockets, and only while they are locked; reps as SH15 with the subject
//!   locked only while a connected teammate can take their team's buzzer
//!   (PR #158); after the buzz, the rebound team's rep stays a connected,
//!   eligible teammate; only the active rep's buzz tagged with the open
//!   clue's `clueSeq` lands and never moves `version` or scores; pick / judge / rebound
//!   / skip / Back to Board / swap follow the explorer's exact model; the
//!   reveal pays each member their team's total once (SH8).
//! * SH17 (DER-79 Finish the Sentence): untimed, no `livePicks`; while the
//!   round is open no public frame names an entry's author, votes or crown
//!   (writing shows no entries at all); the stage only moves forward
//!   (writing -> voting with 2+ endings, else straight to the reveal), by a GM
//!   command or by a tick ending the all-in beat (exactly one version), and
//!   a due beat always fires, whoever is connected; whoever holds a seat
//!   writes, rewrites, casts and changes its ending / vote for someone
//!   else's entry (it lands as sent), a self-vote changes nothing (PR #161);
//!   once the beat arms, a seat the round never saw connected is a spectator
//!   whose input changes nothing, and a seat it saw (a writer who blipped)
//!   never becomes one; `show-sentence-mine`
//!   reaches only the writer's own sockets, naming their own entry, and every
//!   writer is told when voting opens; the reveal signs every entry and pays
//!   exactly +200 per vote and +300 per crown from the GM's tally, once per
//!   run (a replay pays nothing). Room input never moves `version` or scores
//!   (SH2). DER-79 `show-jump-round` is GM-only (forged on `/ws/room` it is
//!   inert, SH2) and the explorer reaches Act 3 rounds through it.
//! * SH18 (DER-78 / PR #160 Act 5 per-card loop): a Goal Bingo card is never
//!   spotlighted (so none of its cells can be stamped or shown) before its
//!   Goal Count Guess was revealed or explicitly skipped by the GM, judged
//!   from the explorer's own record of guess reveals/skips; the member
//!   controls (`next_member`, `select_member`) route through an unplayed
//!   card's guess; Next from a spotlight never reaches the Finale while a
//!   card's guess is still to play; the card's owner can never answer its
//!   guess (their pick is refused, so it is never in `answeredSeatIds`).
//! * SH14 (#95, everyone plays before launch): the tank fills (the stage's
//!   auto-advance starts) only once every seat of the visit's crew has been
//!   in a successful squad, judged from the explorer's own model (crew =
//!   seats seen connected during the visit, credits from the successes
//!   shown, GM excuses from `show-coop-excuse`, a model clock). Only a GM
//!   excuse, or a dropped phone whose grace ([`SEAT_GRACE_MS`]) has certainly
//!   run out, lets a seat off; an excuse forged on `/ws/room` changes nothing.
//!   The tank (#98): `tasksToFill` never shrinks within a visit, so meeting
//!   it means the fuel shows 99%+; the fuel shown equals the explorer's own
//!   ledger (a success adds `ceil(FUEL_FULL / tasksToFill)` while filling, a
//!   miss adds nothing); a full tank waits on nobody, not even a phone that
//!   joins during its beat; the public `tank` moves only forward (filling ->
//!   held -> full) and equals the explorer's own state machine; fuel and
//!   `tasksToFill` change only while filling; held shows 99% with someone
//!   waited on and no beat; full shows 100% with the beat, nobody waited on,
//!   and never changes again.
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};

use rewind_rumble_server::lobby::{self, Channel, LobbyState, Outbound, RoomServerMessage};
use rewind_rumble_server::model::SpiceLevel;
use rewind_rumble_server::show::{AwardId,
    points, Act5View, AnswerView, BingoCellState, GoalWalkView, FeudBoardView, FeudStage, FeudTeam, FeudTeamScores, FeudTeams, HostCues, HostKey, HotSeatPhase, JeopardyHostClue, JeopardyPhase, JeopardyPublicState, JeopardyResult, JEOPARDY_VALUES, FEUD_POINT_SCALE, FEUD_STRIKES, CoopSquad, CoopState, LiveAnswer, RevealData, RevealSeatPick, RoundKind, SentenceHostBoard, SentencePublicState, SentenceStage, ShowPhase, ShowPrompt, ShowStateSnapshot, ShowStep, ShowView,
    OrderKind, SquadMember, SquadPhase, TankState, TimerConfig, FUEL_FULL, MAX_SQUADS, SEAT_GRACE_MS, SYNC_WINDOW_COZY_MS, SYNC_WINDOW_FULL_MS, TIMER_MAX_REMAINING_MS,
};
use rewind_rumble_server::feud_boards::{FeudBoard, FeudBoardAnswer, FeudBoardBook, FeudBoardSource};
use rewind_rumble_server::feud::{validate_survey_says, validate_who_wrote_that, FeudBank, SurveySaysAnswer, SurveySaysInput, WhoWroteThatInput};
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
    /// #95: `show-coop-excuse` for Bob.
    Excuse,
    /// DER-77: the GM-only Personal Jeopardy and rep commands.
    JeopardyPick,
    JeopardyJudge,
    JeopardySkip,
    JeopardyBack,
    SwapRep,
    /// DER-79: the GM-only `show-jump-round`.
    JumpRound,
}

/// A pacing command sent with an explicit `expectVersion`.
#[derive(Clone, Copy, Debug)]
pub enum Paced {
    Next,
    Skip,
    Reveal,
    Unfreeze,
    ForceLaunch,
    /// DER-77: "WRONG" (a double-tap must not skip the rebound), "Back to
    /// Board" and "Swap Rep" (Gold).
    JeopardyJudge,
    JeopardyBack,
    SwapRep,
}

impl Paced {
    fn ty(self) -> &'static str {
        match self {
            Paced::Next => "show-next",
            Paced::Skip => "show-skip",
            Paced::Reveal => "show-reveal",
            Paced::Unfreeze => "show-unfreeze",
            Paced::ForceLaunch => "show-force-launch",
            Paced::JeopardyJudge => "show-jeopardy-judge",
            Paced::JeopardyBack => "show-jeopardy-back",
            Paced::SwapRep => "show-feud-swap-rep",
        }
    }

    /// The frame, with the command's own fields.
    fn frame(self, expect: u64) -> Value {
        let mut v = json!({"type": self.ty(), "expectVersion": expect});
        match self {
            Paced::JeopardyJudge => v["correct"] = json!(false),
            Paced::SwapRep => v["team"] = json!("gold"),
            _ => {}
        }
        v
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
    /// #112: this phone presses for its own squad (its current attempt, this visit).
    Coop(usize),
    /// #112: a press naming a squad this phone is not in (or one that does not exist).
    CoopForeign(usize),
    /// #112: a press for this phone's own squad, but another attempt (a late tap from the last one).
    CoopStaleAttempt(usize),
    /// #112 (PR #61 re-check 3): a press for this phone's own squad and
    /// attempt, but naming the previous Mission Control visit.
    CoopMisnamed(usize),
    CoopRelease(usize),
    /// #112: this phone switches to Simple Mode (`true`) or Full (`show-play-mode`).
    PlayMode(usize, bool),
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
    /// DER-76: this phone hits the Family Feud buzzer for the open round.
    FeudBuzz(usize),
    /// DER-76: the GM flips tile #i / strikes / hands control / re-opens the
    /// buzzer / reveals the rest / reshuffles the teams.
    FeudReveal(usize),
    FeudStrike,
    FeudControl(bool),
    FeudReopen,
    FeudRevealAll,
    FeudShuffle,
    /// DER-77: the phone holding Gold's (`false`) / Coral's (`true`) rep slot
    /// buzzes (`show-feud-buzz` on a board, else `show-jeopardy-buzz`).
    BuzzRep(bool),
    /// DER-77: a seated phone that is NOT a rep buzzes (else an unseated one).
    BuzzNonRep,
    /// DER-77: this phone sends `show-jeopardy-buzz` for the open round.
    JeopardyBuzz(usize),
    JeopardyPlayerPick(usize),
    /// PR #158: the phone holding Gold's rep slot buzzes with the PREVIOUS
    /// clue's `clueSeq` (a buzz delayed from a skipped clue).
    BuzzRepStale,
    /// DER-77: GM "Swap Rep" for Gold (`false`) / Coral (`true`).
    SwapRep(bool),
    /// DER-77: GM opens square (category, row) / the first unsolved square.
    JeopardyPick(usize, usize),
    JeopardyPickOpen,
    /// DER-77: GM CORRECT (`true`) / WRONG.
    JeopardyJudge(bool),
    JeopardySkip,
    JeopardyBack,
    /// DER-77: this phone joins as a guest (a third seat: a team of two, so a
    /// real non-rep exists).
    JoinGuest(usize),
    /// PR #164: this phone gives its seat up (`leave-seat`): a guest's seat
    /// is released for good, mid-board too.
    LeaveSeat(usize),
    /// DER-79: GM `show-jump-round {roundIndex}` (99: no such round).
    JumpRound(usize),
    /// DER-79: this phone writes (or rewrites) its Finish the Sentence ending.
    SentenceSubmit(usize),
    /// DER-79: this phone votes for the first entry on the ballot that is not its own.
    SentenceVote(usize),
    /// DER-79: this phone votes for its own entry (must change nothing).
    SentenceSelfVote(usize),
    /// DER-109: this phone taps the sit-out decoy lock-in (`show-sit-out-lock-in`).
    SitOutLockIn(usize),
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
        for p in [Paced::Next, Paced::Skip, Paced::Reveal, Paced::Unfreeze, Paced::ForceLaunch, Paced::JeopardyJudge, Paced::JeopardyBack, Paced::SwapRep] {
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
                SOp::CoopForeign(c),
                SOp::CoopStaleAttempt(c),
                SOp::CoopMisnamed(c),
                SOp::CoopRelease(c),
                SOp::PlayMode(c, true),
                SOp::PlayMode(c, false),
                SOp::Mash(c),
                SOp::Mash(c),
                SOp::React(c),
                SOp::Emote(c),
                SOp::Move(c),
                SOp::HatCrown(c),
                SOp::SentenceSubmit(c),
                SOp::SentenceSubmit(c),
                SOp::SentenceVote(c),
                SOp::SentenceVote(c),
                SOp::SentenceSelfVote(c),
                SOp::SitOutLockIn(c),
            ]);
        }
        v.extend([SOp::JumpRound(0), SOp::JumpRound(1), SOp::JumpRound(5), SOp::JumpRound(99)]);
        v.extend([SOp::CoopExcuse(0), SOp::CoopExcuse(1)]);
        v.extend([SOp::FeudBuzz(0), SOp::FeudBuzz(1), SOp::FeudReveal(0), SOp::FeudReveal(3), SOp::FeudReveal(9), SOp::FeudStrike, SOp::FeudStrike]);
        v.extend([SOp::FeudControl(false), SOp::FeudControl(true), SOp::FeudReopen, SOp::FeudRevealAll, SOp::FeudShuffle]);
        v.extend([SOp::BuzzRep(false), SOp::BuzzRep(true), SOp::BuzzRep(false), SOp::BuzzRep(true), SOp::BuzzNonRep, SOp::BuzzNonRep, SOp::JeopardyBuzz(0), SOp::JeopardyBuzz(1), SOp::JeopardyPlayerPick(0), SOp::JeopardyPlayerPick(1), SOp::BuzzRepStale]);
        v.extend([SOp::SwapRep(false), SOp::SwapRep(true), SOp::JoinGuest(2), SOp::LeaveSeat(2)]);
        v.extend([SOp::JeopardyPick(0, 0), SOp::JeopardyPick(1, 1), SOp::JeopardyPick(2, 2), SOp::JeopardyPick(3, 0), SOp::JeopardyPickOpen, SOp::JeopardyPickOpen]);
        v.extend([SOp::JeopardyJudge(true), SOp::JeopardyJudge(false), SOp::JeopardyJudge(false), SOp::JeopardySkip, SOp::JeopardyBack, SOp::JeopardyBack]);
        let forges = [Forge::Reveal, Forge::Next, Forge::Jump, Forge::Start, Forge::SetPhase, Forge::ForceLaunch, Forge::Reset, Forge::Bingo, Forge::Excuse];
        let der77 = [Forge::JeopardyPick, Forge::JeopardyJudge, Forge::JeopardySkip, Forge::JeopardyBack, Forge::SwapRep, Forge::JumpRound];
        for f in forges.into_iter().chain(der77) {
            v.push(SOp::RoomForge(0, f));
        }
        v.extend([SOp::TimerPause, SOp::TimerResume, SOp::TimerResume, SOp::TimerExtend, SOp::TimerStale]);
        v.extend([SOp::Tick(1), SOp::Tick(500), SOp::Tick(1_000), SOp::Tick(2_000), SOp::Tick(2_000), SOp::Tick(20_000), SOp::Tick(61_000)]);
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
                | SOp::FeudReveal(_)
                | SOp::FeudStrike
                | SOp::FeudControl(_)
                | SOp::FeudReopen
                | SOp::FeudRevealAll
                | SOp::FeudShuffle
                | SOp::SwapRep(_)
                | SOp::JeopardyPick(..)
                | SOp::JeopardyPickOpen
                | SOp::JeopardyJudge(_)
                | SOp::JeopardySkip
                | SOp::JeopardyBack
                | SOp::JumpRound(_)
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
            SOp::PlayMode(_, s) => format!("show-play-mode:{s}"),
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
            SOp::Coop(c) => room(c, "show-coop-input switchboard <this phone's squad, its attempt, this visit>"),
            SOp::CoopForeign(c) => room(c, "show-coop-input switchboard <a squad this phone is not in>"),
            SOp::CoopStaleAttempt(c) => room(c, "show-coop-input switchboard <this phone's squad, another attempt>"),
            SOp::CoopRelease(c) => room(c, "show-coop-input switchboard release safety pad"),
            SOp::CoopMisnamed(c) => room(c, "show-coop-input switchboard <this phone's squad and attempt, the previous missionVisit>"),
            SOp::PlayMode(c, s) => room(c, &format!("show-play-mode {{simple: {s}}}")),
            SOp::Mash(c) => room(c, "show-coop-input vault mash"),
            SOp::React(c) => room(c, "show-react crushed_it"),
            SOp::Emote(c) => room(c, if c % 2 == 0 { "emote tomato" } else { "emote toot" }),
            SOp::Move(c) => room(c, "move"),
            SOp::HatCrown(c) => room(c, "swap-hat crown"),
            SOp::RoomForge(c, f) => room(c, &format!("FORGED GM frame {f:?}")),
            SOp::TimerPause => gm("show-timer-pause {paused: true}"),
            SOp::TimerResume => gm("show-timer-pause {paused: false}"),
            SOp::TimerExtend => gm("show-timer-extend {addMs: 15000}"),
            SOp::TimerStale => gm("show-timer-extend {addMs: 15000, expectVersion: stale}"),
            SOp::CoopExcuse(s) => gm(&format!("show-coop-excuse {}", if s == 0 { "Alice" } else { "Bob" })),
            SOp::FeudBuzz(c) => room(c, "show-feud-buzz <the open round>"),
            SOp::FeudReveal(t) => gm(&format!("show-feud-reveal {{tile: {t}}}")),
            SOp::FeudStrike => gm("show-feud-strike"),
            SOp::FeudControl(coral) => gm(&format!("show-feud-set-control {}", if coral { "coral" } else { "gold" })),
            SOp::FeudReopen => gm("show-feud-reopen-buzz"),
            SOp::FeudRevealAll => gm("show-feud-reveal-all"),
            SOp::FeudShuffle => gm("show-feud-shuffle-teams"),
            SOp::BuzzRep(coral) => format!("the phone holding {} rep slot buzzes (show-feud-buzz on a board, else show-jeopardy-buzz)   (lobby::handle_text Room)", if coral { "Coral's" } else { "Gold's" }),
            SOp::BuzzNonRep => "a seated phone that is not a rep buzzes (show-feud-buzz on a board, else show-jeopardy-buzz)   (lobby::handle_text Room)".into(),
            SOp::JeopardyPlayerPick(c) => room(c, "show-jeopardy-player-pick <first open square>"),
            SOp::JeopardyBuzz(c) => room(c, "show-jeopardy-buzz <the open round, the open clue's clueSeq>"),
            SOp::BuzzRepStale => "the phone holding Gold's rep slot sends show-jeopardy-buzz with the previous clue's clueSeq   (lobby::handle_text Room)".into(),
            SOp::SwapRep(coral) => gm(&format!("show-feud-swap-rep {}", if coral { "coral" } else { "gold" })),
            SOp::JeopardyPick(c, row) => gm(&format!("show-jeopardy-pick {{category: {c}, row: {row}}}")),
            SOp::JeopardyPickOpen => gm("show-jeopardy-pick <the first unsolved square>"),
            SOp::JeopardyJudge(ok) => gm(&format!("show-jeopardy-judge {{correct: {ok}}}")),
            SOp::JeopardySkip => gm("show-jeopardy-skip"),
            SOp::JeopardyBack => gm("show-jeopardy-back"),
            SOp::JoinGuest(c) => room(c, "join-guest Gus"),
            SOp::LeaveSeat(c) => room(c, "leave-seat"),
            SOp::JumpRound(i) => gm(&format!("show-jump-round {{roundIndex: {i}}}")),
            SOp::SentenceSubmit(c) => room(c, "show-sentence-submit <an ending>"),
            SOp::SentenceVote(c) => room(c, "show-sentence-vote <the first entry that is not this phone's own>"),
            SOp::SentenceSelfVote(c) => room(c, "show-sentence-vote <this phone's own entry>"),
            SOp::SitOutLockIn(c) => room(c, "show-sit-out-lock-in <the open round>"),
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
        SOp::Stale(p) => p.frame(version.wrapping_sub(1)),
        SOp::DoubleClick(p) => p.frame(version),
        SOp::Reveal => json!({"type": "show-reveal"}),
        SOp::Skip => json!({"type": "show-skip"}),
        SOp::Unfreeze => json!({"type": "show-unfreeze"}),
        SOp::ForceLaunch => json!({"type": "show-force-launch"}),
        SOp::Jump(p) => json!({"type": "show-jump-act", "phase": p}),
        SOp::LegacySetPhase(p) => json!({"type": "set-phase", "phase": p.room_phase()}),
        SOp::BingoStamp => json!({"type": "show-bingo-action", "action": "stamp_all", "expectVersion": version}),
        SOp::BingoSpot(i) => json!({"type": "show-bingo-action", "action": "spotlight_cell", "cellIndex": i, "expectVersion": version}),
        SOp::BingoNext => json!({"type": "show-bingo-action", "action": "next_member", "expectVersion": version}),
        SOp::BingoSelectB => json!({"type": "show-bingo-action", "action": "select_member", "memberId": "__B__", "expectVersion": version}),
        SOp::Reset => json!({"type": "show-reset-lobby"}),
        SOp::TimerPause => json!({"type": "show-timer-pause", "paused": true, "expectVersion": version}),
        SOp::TimerResume => json!({"type": "show-timer-pause", "paused": false, "expectVersion": version}),
        SOp::TimerExtend => json!({"type": "show-timer-extend", "addMs": 15_000}),
        SOp::TimerStale => json!({"type": "show-timer-extend", "addMs": 15_000, "expectVersion": version.wrapping_sub(1)}),
        SOp::CoopExcuse(s) => json!({"type": "show-coop-excuse", "seatId": if s == 0 { "__A__" } else { "__B__" }}),
        SOp::FeudReveal(t) => json!({"type": "show-feud-reveal", "tile": t}),
        SOp::FeudStrike => json!({"type": "show-feud-strike"}),
        SOp::FeudControl(coral) => json!({"type": "show-feud-set-control", "team": if coral { "coral" } else { "gold" }}),
        SOp::FeudReopen => json!({"type": "show-feud-reopen-buzz"}),
        SOp::FeudRevealAll => json!({"type": "show-feud-reveal-all"}),
        SOp::FeudShuffle => json!({"type": "show-feud-shuffle-teams"}),
        SOp::SwapRep(coral) => json!({"type": "show-feud-swap-rep", "team": if coral { "coral" } else { "gold" }}),
        SOp::JeopardyPick(c, row) => json!({"type": "show-jeopardy-pick", "category": c, "row": row}),
        SOp::JeopardyJudge(ok) => json!({"type": "show-jeopardy-judge", "correct": ok}),
        SOp::JeopardySkip => json!({"type": "show-jeopardy-skip"}),
        SOp::JeopardyBack => json!({"type": "show-jeopardy-back"}),
        SOp::JumpRound(i) => json!({"type": "show-jump-round", "roundIndex": i}),
        SOp::RoomForge(_, f) => match f {
            Forge::Reveal => json!({"type": "show-reveal"}),
            Forge::Next => json!({"type": "show-next"}),
            Forge::Jump => json!({"type": "show-jump-act", "phase": "finale_awards"}),
            Forge::Start => json!({"type": "show-start"}),
            Forge::SetPhase => json!({"type": "set-phase", "phase": "finale-awards"}),
            Forge::ForceLaunch => json!({"type": "show-force-launch"}),
            Forge::Reset => json!({"type": "show-reset-lobby"}),
            Forge::Bingo => json!({"type": "show-bingo-action", "action": "stamp_all", "expectVersion": version}),
            Forge::Excuse => json!({"type": "show-coop-excuse", "seatId": "__B__"}),
            Forge::JeopardyPick => json!({"type": "show-jeopardy-pick", "category": 0, "row": 0}),
            Forge::JeopardyJudge => json!({"type": "show-jeopardy-judge", "correct": true}),
            Forge::JeopardySkip => json!({"type": "show-jeopardy-skip"}),
            Forge::JeopardyBack => json!({"type": "show-jeopardy-back"}),
            Forge::SwapRep => json!({"type": "show-feud-swap-rep", "team": "gold"}),
            Forge::JumpRound => json!({"type": "show-jump-round", "roundIndex": 0}),
        },
        _ => return None,
    })
}

/// Field names that are answer keys (or host-only data).
pub const ANSWER_KEYS: [&str; 9] = ["aboutName", "answer", "revealData", "correctChoiceId", "actualValue", "correctSide", "surveyTally", "liveAnswers", "seatPicks"];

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
    /// SH18: cards (by owner) whose Goal Count Guess the explorer saw
    /// revealed, or skipped by the GM straight to that card.
    guessed: BTreeSet<String>,
    /// SH18: cards (by owner) whose real count a Finale award published;
    /// their guess must never open again this run. [`ALL_CARDS`] once any
    /// Finale has shown: no guess may open again this run.
    spoiled: BTreeSet<String>,
}

/// SH18: the Act 5 facts of one public frame.
#[derive(Debug, Clone, Default)]
pub struct CardFrame {
    /// The owner of the card a Goal Count Guess on screen is about.
    pub guess_subject: Option<String>,
    pub guess_revealed: bool,
    pub guess_answered: Vec<String>,
    /// The owner of the spotlighted card, and how many cards the act plays.
    pub spot_member: Option<String>,
    pub spot_total: usize,
    pub finale: bool,
    /// Owners whose real goal count a Finale award (Goal Bingo Crusher) shows.
    pub counted: Vec<String>,
}

fn card_frame(s: &ShowStateSnapshot) -> CardFrame {
    let mut f = CardFrame { finale: s.view.phase() == ShowPhase::FinaleAwards, ..CardFrame::default() };
    match &s.view {
        ShowView::Act5WrappedBingo(Act5View::Bingo(b)) => {
            f.spot_member = b.bingo_spotlight.member_id.clone();
            f.spot_total = b.bingo_spotlight.total_members;
        }
        ShowView::Act5WrappedBingo(Act5View::Quiz(q)) if matches!(q.step, ShowStep::GoalGuess | ShowStep::GoalGuessReveal) => {
            f.guess_subject = q.prompt.as_ref().and_then(|p| p.card_owner_seat_id.clone());
            f.guess_revealed = q.step == ShowStep::GoalGuessReveal;
            f.guess_answered = q.answered_seat_ids.clone();
        }
        ShowView::FinaleAwards(v) => {
            let crusher = v.awards.iter().filter(|a| a.id == AwardId::BingoCrusher);
            f.counted = crusher.flat_map(|a| a.winners.iter().filter_map(|w| w.seat_id.clone())).collect();
        }
        _ => {}
    }
    f
}

/// SH18: marks every card's guess spoiled once the Finale has shown (its
/// Crusher award gives the other counts away by elimination).
const ALL_CARDS: &str = "*";

/// SH18 across one op. `next` is a GM `show-next`, `skip` a GM `show-skip`.
/// Updates `guessed`: only an observed guess reveal, or an explicit skip from
/// a guess straight to its own card's spotlight, plays that card's guess; a
/// Finale award that publishes a card's count spends (and spoils) its guess.
pub fn card_loop_error(
    (next, skip): (bool, bool),
    before: &CardFrame,
    after: &CardFrame,
    guessed: &mut BTreeSet<String>,
    spoiled: &mut BTreeSet<String>,
) -> Option<String> {
    for c in &after.counted {
        guessed.insert(c.clone());
        spoiled.insert(c.clone());
    }
    if after.finale {
        spoiled.insert(ALL_CARDS.into());
    }
    if let Some(s) = &after.guess_subject {
        if (spoiled.contains(s) || spoiled.contains(ALL_CARDS)) && !after.guess_revealed && before.guess_subject.as_ref() != Some(s) {
            return Some(format!("{s}'s Goal Count Guess opened after a Finale award published their count"));
        }
        if after.guess_answered.contains(s) {
            return Some(format!("the owner {s} answered the Goal Count Guess about their own card"));
        }
        if after.guess_revealed {
            guessed.insert(s.clone());
        }
    }
    if let (Some(s), Some(m)) = (&before.guess_subject, &after.spot_member) {
        if s == m && skip {
            guessed.insert(s.clone());
        }
    }
    if let Some(m) = &after.spot_member {
        // After the Finale, an unplayed card goes straight to its spotlight (its guess is spent).
        if spoiled.contains(ALL_CARDS) {
            guessed.insert(m.clone());
        }
        if !guessed.contains(m) {
            return Some(format!("card {m} is spotlighted (its cells stampable) before its Goal Count Guess was revealed or skipped"));
        }
    }
    if next && before.spot_member.is_some() && after.finale && guessed.len() < before.spot_total {
        return Some(format!("Next jumped from a spotlight to the Finale with only {}/{} cards' guesses played", guessed.len(), before.spot_total));
    }
    None
}

/// SH3 on one public show state. `None` when clean.
pub fn public_leak(show: &Value, model_revealed: Option<&BTreeMap<usize, BTreeSet<usize>>>, done: Option<&BTreeMap<usize, BTreeSet<usize>>>) -> Option<String> {
    if has_key(show, "liveAnswers") {
        return Some("public show state carries liveAnswers".into());
    }
    // DER-77: Personal Jeopardy never shows picks (it takes none).
    let hot_seat_vote = show["phase"] == "act3_hot_seat" && show["step"] == "vote" && matches!(
        show["prompt"]["kind"].as_str(), Some("wyr" | "most_likely" | "read_the_room")
    );
    if show.get("livePicks").is_some() && !hot_seat_vote {
        return Some(format!("`livePicks` is public at step {} of {} (only an open Hot Seat vote may show picks)", show["step"], show["phase"]));
    }
    let reveal = matches!(show["step"].as_str(), Some("reveal" | "unfrozen_reveal" | "goal_guess_reveal"));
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

/// SH17: an open Finish the Sentence ballot is anonymous (and empty while
/// writing). Openness comes from the GM's authoritative tally (`board`), never
/// from the frame's own `stage` label (PR #161 review: a frame mislabelled
/// `revealed` mid-vote must not get a pass).
pub fn sentence_leak(show: &Value, board: Option<&SentenceHostBoard>) -> Option<String> {
    let sentence = show.get("sentence")?;
    let stage = board.map(|b| b.stage).filter(|s| *s != SentenceStage::Revealed)?;
    let entries = sentence["entries"].as_array().map_or(&[][..], Vec::as_slice);
    if stage == SentenceStage::Writing && !entries.is_empty() {
        return Some(format!("{} Finish the Sentence entries are public while still writing (frame says {})", entries.len(), sentence["stage"]));
    }
    if let Some(k) = ["seatId", "name", "votes", "crowned"].iter().find(|k| entries.iter().any(|e| e.get(**k).is_some())) {
        return Some(format!("an open ({stage:?}) Finish the Sentence entry carries `{k}` (frame says {})", sentence["stage"]));
    }
    None
}

/// SH17: the GM tally a frame drained on an op is judged by: the one after
/// the op or, when the op left the round (a jump out of Act 3), the one
/// before it, so a leak on the way out is still caught (PR #161 re-check).
fn redaction_board<'a>(after: Option<&'a SentenceHostBoard>, before: Option<&'a SentenceHostBoard>) -> Option<&'a SentenceHostBoard> {
    after.or(before)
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
    // SH15/SH16: a Family Feud board and Personal Jeopardy are host-paced (no countdown).
    let open_round = s.view.quiz().is_some() && step.is_open() && board_of(s).is_none() && jeopardy_of(s).is_none() && sentence_of(s).is_none();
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
    /// DER-84: a paired host-remote socket (`Channel::Host`). It drives the
    /// show from a phone that also PLAYS, so it gets public frames only:
    /// every frame sent to it is checked like a room frame (SH3/SH17).
    host_rx: UnboundedReceiver<Outbound>,
    events: broadcast::Receiver<RoomServerMessage>,
    a: String,
    b: String,
    model: Model,
    /// Round ids opened this scenario (a new visit must get a new id).
    round_ids: BTreeSet<String>,
    /// D-27: the explorer's OWN record of which Feud rounds (by prompt) this
    /// run has already revealed and scored. Never read from `alreadyScored`.
    scored_rounds: HashSet<String>,
    /// PR #164: each unfinished board's credits, per player ([`Ledger`]).
    credits: BTreeMap<String, Ledger>,
    /// SH16: independently count observed Board -> Clue transitions, including GM picks.
    picks: BTreeMap<String, u32>,
    /// D-27: arrival order of each seat's latest accepted answer in the round
    /// visit `answer_round`, observed from the GM's recorded answers op by op.
    answer_round: Option<String>,
    /// PR #173: in the open round `.0`, the clients whose guest seat left holding
    /// a recorded ballot (`.1`), and the seats they joined since (`.2`: late, they
    /// answer from the next round). Each client's phone sends its own device key.
    late: (Option<String>, BTreeSet<usize>, BTreeSet<String>),
    /// Each client's latest guest seat.
    guest_seat: BTreeMap<usize, String>,
    answer_order: BTreeMap<String, u64>,
    answer_seq: u64,
    last_rev: Option<u64>,
    last_cue_rev: Option<u64>,
    /// SH13: the seats the explorer saw switch to Simple Mode (the engine never forgets one).
    simple: BTreeSet<String>,
    /// SH13: the show is Cozy (from the store's spice; no op changes it).
    cozy: bool,
    /// SH13: the explorer's own record of each attempt of `crew_visit` that has an action.
    attempts: BTreeMap<(String, u32), Attempt>,
    /// SH14: the lobby's manual clock, moved only by the explorer's ops.
    clock: i64,
    /// SH14: the Mission Control visit `crew`, `tank` and `attempts` belong to.
    crew_visit: u64,
    /// SH14: the explorer's own model of the visit's crew.
    crew: BTreeMap<String, CrewSeat>,
    /// SH14 (#98 review): the explorer's own fuel ledger for `crew_visit`.
    tank: Tank,
    /// DER-77: every guest seat the lobby has created this scenario.
    guests: BTreeSet<String>,
    /// PR #164 round 4: the seats after the last op, and guests whose seat
    /// went with the clock (the grace expired) rather than a leave.
    seated: BTreeSet<String>,
    expired: BTreeSet<String>,
    /// DER-77 (SH15): board visits whose author buzzed while alone in the
    /// room (the explorer saw one connected seat before that buzz).
    solo_author_rounds: BTreeSet<String>,
    /// SH17: voting starts before the final vote arms the beat.
    voting_since: Option<i64>,
    /// Round, stage and expected deadline on the explorer clock.
    sentence_armed: Option<(String, SentenceStage, i64)>,
    /// SH17 (PR #161): the seats the open Finish the Sentence round has seen
    /// connected while its all-in beat was unarmed (round id, seats). Once the
    /// beat arms, only a seat outside this set becomes a spectator.
    sentence_seen: Option<(String, BTreeSet<String>)>,
}

/// SH14 (#98 review): the explorer's own fuel ledger for a Mission Control
/// visit, kept from the public done/missed counts and the #112 rule (a
/// success: `+ceil(FUEL_FULL / tasksToFill)`, capped; a miss: nothing) plus
/// #98's tank state: fuel moves only while filling.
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
    /// Was in a squad the board showed succeed.
    played: bool,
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
    let frame = match op {
        SOp::JeopardyPickOpen => {
            let open = jeopardy_of(&snap).and_then(|j| {
                j.categories.iter().enumerate().find_map(|(c, col)| col.clues.iter().position(|q| !q.solved).map(|r| (c, r)))
            });
            let (c, row) = open.unwrap_or((0, 0));
            Some(json!({"type": "show-jeopardy-pick", "category": c, "row": row}))
        }
        _ => gm_frame(op, snap.version),
    };
    if let Some(mut frame) = frame {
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
            let frame = match &prompt {
                Some(p) if !p.choices.is_empty() => {
                    let correct = cues.correct_choice_id.clone().unwrap_or_else(|| p.choices[0].id.clone());
                    let pick = if right { correct } else { p.choices.iter().map(|c| c.id.clone()).find(|c| *c != correct).unwrap_or(correct) };
                    json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": pick})
                }
                _ => json!({"type": "show-submit-answer", "roundId": round_id, "choiceId": "c0"}),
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
        SOp::Coop(c) | SOp::CoopForeign(c) | SOp::CoopStaleAttempt(c) | SOp::CoopRelease(c) | SOp::CoopMisnamed(c) => {
            let p = press_for(state, r, op).await.unwrap_or_else(|| unreachable!("a press op"));
            room(c, p.frame)
        }
        SOp::PlayMode(c, simple) => room(c, json!({"type": "show-play-mode", "simple": simple})),
        SOp::Mash(c) => room(c, json!({"type": "show-coop-input", "stage": "vault", "controlId": "mash", "value": true})),
        SOp::React(c) => room(c, json!({"type": "show-react", "reaction": "crushed_it"})),
        SOp::Emote(c) => room(c, json!({"type": "emote", "kind": if c % 2 == 0 { "tomato" } else { "toot" }})),
        SOp::Move(c) => room(c, json!({"type": "move", "x": 0.25, "y": -0.5})),
        SOp::HatCrown(c) => room(c, json!({"type": "swap-hat", "hat": "crown"})),
        SOp::FeudBuzz(c) => room(c, json!({"type": "show-feud-buzz", "roundId": round_id})),
        SOp::JeopardyPlayerPick(c) => {
            let (category, row) = jeopardy_of(&snap).and_then(first_open).unwrap_or_default();
            room(c, json!({"type": "show-jeopardy-player-pick", "roundId": round_id, "category": category, "row": row}))
        }
        SOp::JeopardyBuzz(c) => room(c, json!({"type": "show-jeopardy-buzz", "roundId": round_id, "clueSeq": clue_seq_of(&snap)})),
        SOp::BuzzRepStale => {
            let c = room_target(state, r, op).await.unwrap_or(0);
            room(c, json!({"type": "show-jeopardy-buzz", "roundId": round_id, "clueSeq": clue_seq_of(&snap).saturating_sub(1)}))
        }
        SOp::BuzzRep(_) | SOp::BuzzNonRep => {
            let c = room_target(state, r, op).await.unwrap_or(0);
            match board_of(&snap) {
                Some(_) => room(c, json!({"type": "show-feud-buzz", "roundId": round_id})),
                None => room(c, json!({"type": "show-jeopardy-buzz", "roundId": round_id, "clueSeq": clue_seq_of(&snap)})),
            }
        }
        SOp::JoinGuest(c) => room(c, json!({"type": "join-guest", "name": "Gus", "deviceKey": format!("explorer-guest-phone-{c}")})),
        SOp::LeaveSeat(c) => room(c, json!({"type": "leave-seat"})),
        SOp::SitOutLockIn(c) => room(c, json!({"type": "show-sit-out-lock-in", "roundId": round_id})),
        SOp::SentenceSubmit(c) => room(c, json!({"type": "show-sentence-submit", "roundId": round_id, "text": submit_text(c, r.ids[c], snap.version)})),
        SOp::SentenceVote(c) | SOp::SentenceSelfVote(c) => {
            let own = matches!(op, SOp::SentenceSelfVote(_));
            let entry = sentence_pick(state, r, c, own).await;
            room(c, json!({"type": "show-sentence-vote", "roundId": round_id, "entryId": entry}))
        }
        _ => return,
    };
    send(state, conn, Channel::Room, &frame).await;
}

/// SH17: the ballot entry socket `c` votes for: its own (`own`), else the
/// first that is not its own (`e0` when there is none).
/// The ending socket `c` (conn id `conn`) sends at show `version`: a rewrite
/// on a later version differs, so SH17 can see it land.
fn submit_text(c: usize, conn: u64, version: u64) -> String {
    format!("the dog did it (c{c}#{conn}, v{})", version % 3)
}

async fn sentence_pick(state: &AppState, r: &Run, c: usize, own: bool) -> String {
    let seat = lobby::ownership(state).await.conns.into_iter().find(|(id, _)| *id == r.ids[c]).and_then(|(_, s)| s);
    let board = lobby::host_cues(state).await.sentence_board;
    board
        .and_then(|b| b.entries.into_iter().find(|e| e.id.is_some() && (Some(&e.seat_id) == seat.as_ref()) == own))
        .and_then(|e| e.id)
        // No ending of its own: a self-vote probes an id that is on no ballot.
        .unwrap_or_else(|| if own { "e-none".into() } else { "e0".into() })
}

/// SH17: the Finish the Sentence round on screen, if a `finish_sentence` round is up.
fn sentence_of(s: &ShowStateSnapshot) -> Option<&SentencePublicState> {
    let q = s.view.quiz()?;
    q.prompt.as_ref().filter(|p| matches!(p.kind, RoundKind::FinishSentence | RoundKind::FreezeFrame | RoundKind::OpenWall))?;
    q.sentence.as_ref()
}

fn stage_rank(s: SentenceStage) -> u8 {
    match s {
        SentenceStage::Writing => 0,
        SentenceStage::Voting => 1,
        SentenceStage::Revealed => 2,
    }
}

/// SH17: what the reveal must pay, from the GM's tally just before it:
/// +200 per vote, +300 to every most-voted entry (with at least one vote).
pub fn sentence_points(board: &SentenceHostBoard) -> BTreeMap<String, i64> {
    let on_ballot = || board.entries.iter().filter(|e| e.id.is_some());
    let top = on_ballot().map(|e| e.votes).max().unwrap_or(0);
    on_ballot()
        .map(|e| (e.seat_id.clone(), i64::from(e.votes) * points::SENTENCE_VOTE + if top > 0 && e.votes == top { points::SENTENCE_CROWN } else { 0 }))
        .filter(|(_, p)| *p > 0)
        .collect()
}

/// SH17 across one op on a Finish the Sentence round (`ba`: the GM's tally after it).
/// `sent`: the ending a submit carried. PR #161: the seat is the player, so
/// whoever holds it writes and rewrites its ending (and casts and changes its
/// vote) while that stage is open, whichever phone it is.
fn sentence_transition_error(op: SOp, b: &Before, after: &ShowStateSnapshot, ba: Option<&SentenceHostBoard>, sent: Option<&str>) -> Option<String> {
    let before = &b.show;
    let (Some(pb), Some(pa)) = (sentence_of(before), sentence_of(after)) else { return None };
    if round_of(before) != round_of(after) {
        return None;
    }
    if stage_rank(pa.stage) < stage_rank(pb.stage) {
        return Some(format!("the round went back {:?} -> {:?}", pb.stage, pa.stage));
    }
    let n = pb.submitted_seat_ids.len();
    match (pb.stage, pa.stage) {
        (SentenceStage::Writing, SentenceStage::Voting) if n < 2 => return Some(format!("voting opened with {n} ending(s)")),
        (SentenceStage::Writing, SentenceStage::Revealed) if n >= 2 => return Some(format!("{n} endings skipped the vote")),
        _ => {}
    }
    if pa.stage == SentenceStage::Voting && pa.entries.len() != pa.submitted_seat_ids.len() {
        return Some(format!("the ballot has {} entries for {} endings", pa.entries.len(), pa.submitted_seat_ids.len()));
    }
    if pb.stage != pa.stage && (op.is_gm() || op.ticks()) && after.version != before.version + 1 {
        return Some(format!("a stage change {:?} -> {:?} moved version {} -> {}", pb.stage, pa.stage, before.version, after.version));
    }
    let live = b.revoked.is_none() && b.seat.is_some();
    let unchanged = |why: &str| (b.sentence_board.as_ref() != ba || pb.submitted_seat_ids != pa.submitted_seat_ids || pb.voted_seat_ids != pa.voted_seat_ids).then(|| format!("{why} changed the tally {:?} -> {ba:?}", b.sentence_board));
    // PR #161: a seat that joined during the all-in beat watches the round.
    let spectating = b.seat.as_ref().is_some_and(|s| pb.spectator_seat_ids.contains(s));
    if live && spectating && matches!(op, SOp::SentenceSubmit(_) | SOp::SentenceVote(_) | SOp::SentenceSelfVote(_)) {
        tally(&SENTENCE_SPECTATOR_REFUSED);
        return unchanged("a spectator's submit/vote");
    }
    let text_of = |board: Option<&SentenceHostBoard>, seat: &String| board.and_then(|sb| sb.entries.iter().find(|e| &e.seat_id == seat)).map(|e| e.text.clone());
    match op {
        SOp::SentenceSubmit(_) if live && pb.stage == SentenceStage::Writing => {
            tally(&SENTENCE_SUBMITS);
            let seat = b.seat.as_ref()?;
            if pb.submitted_seat_ids.contains(seat) {
                tally(&SENTENCE_REWRITES);
            }
            let now = text_of(ba, seat);
            (!pa.submitted_seat_ids.contains(seat) || now.as_deref() != sent).then(|| format!("{seat}'s ending {sent:?} did not land (the GM sees {now:?})"))
        }
        SOp::SentenceVote(_) if live && pb.stage == SentenceStage::Voting => {
            let seat = b.seat.as_ref()?;
            let other = b.sentence_board.as_ref().is_some_and(|sb| sb.entries.iter().any(|e| e.id.is_some() && &e.seat_id != seat));
            if !other {
                return None;
            }
            tally(&SENTENCE_VOTES);
            if pb.voted_seat_ids.contains(seat) {
                tally(&SENTENCE_REWRITES);
            }
            // The vote went to the first ending that isn't the seat's own (what the op picks).
            let target = b.sentence_board.as_ref().and_then(|sb| sb.entries.iter().find(|e| e.id.is_some() && &e.seat_id != seat)).and_then(|e| e.id.clone());
            let got = ba.and_then(|sb| sb.entries.iter().find(|e| e.id == target)).map_or(0, |e| e.votes);
            let total: u32 = ba.map_or(0, |sb| sb.entries.iter().map(|e| e.votes).sum());
            (!pa.voted_seat_ids.contains(seat) || got == 0 || total as usize != pa.voted_seat_ids.len())
                .then(|| format!("{seat}'s vote for {target:?} did not land ({got} there, {total} votes for {} voters)", pa.voted_seat_ids.len()))
        }
        SOp::SentenceSelfVote(_) if pb.stage == SentenceStage::Voting => {
            if b.seat.as_ref().is_some_and(|s| b.sentence_board.as_ref().is_some_and(|sb| sb.entries.iter().any(|e| e.id.is_some() && &e.seat_id == s))) {
                tally(&SENTENCE_SELF_REFUSED);
            }
            (b.sentence_board.as_ref() != ba || pb.voted_seat_ids != pa.voted_seat_ids).then(|| format!("a self-vote changed the tally {:?} -> {ba:?}", b.sentence_board))
        }
        _ => None,
    }
}

/// SH17 at the reveal: every entry signed, crowns on the most-voted, and the
/// points exactly the GM's tally (nothing on a replay).
fn sentence_reveal_error(before: &SentenceHostBoard, pa: &SentencePublicState, rd: &RevealData, replay: bool) -> Option<String> {
    if let Some(e) = pa.entries.iter().find(|e| e.seat_id.is_none() || e.name.is_none() || e.votes.is_none()) {
        return Some(format!("revealed entry {} is not signed: {e:?}", e.id));
    }
    let top = pa.entries.iter().filter_map(|e| e.votes).max().unwrap_or(0);
    if let Some(e) = pa.entries.iter().find(|e| e.crowned != (top > 0 && e.votes == Some(top))) {
        return Some(format!("entry {} crowned={} with {:?} votes (top {top})", e.id, e.crowned, e.votes));
    }
    let want = if replay { BTreeMap::new() } else { sentence_points(before) };
    if rd.points != want || rd.already_scored != replay {
        return Some(format!("the reveal paid {:?} (alreadyScored {}) but the tally {:?} owes {want:?} (replay {replay})", rd.points, rd.already_scored, before.entries));
    }
    None
}

/// Independent TV layout budget (code points, including supplementary characters).
fn pages_shown_at(ballot: &SentencePublicState, since: i64) -> Option<i64> {
    let size = match ballot.entries.iter().map(|e| e.text.chars().count()).max()? {
        0..=12 => 12,
        13..=30 => 8,
        31..=60 => 4,
        _ => 3,
    };
    let pages = ballot.entries.len().div_ceil(size);
    (pages > 1).then(|| since + pages as i64 * 7_000)
}

/// SH10/SH17: a tick ending Finish the Sentence's all-in beat moves the
/// round exactly one stage, by one version, and only from a shown beat.
fn sentence_tick_error(before: &ShowStateSnapshot, after: &ShowStateSnapshot) -> Option<String> {
    let pb = sentence_of(before)?;
    if !pb.all_in {
        return Some("a tick moved Finish the Sentence with no all-in beat".into());
    }
    let pa = sentence_of(after).filter(|_| round_of(before) == round_of(after));
    let ok = after.version == before.version + 1 && pa.is_some_and(|pa| stage_rank(pa.stage) > stage_rank(pb.stage));
    tally(&SENTENCE_BEATS);
    (!ok).then(|| format!("the all-in beat moved v{} {:?} -> v{} {:?}", before.version, pb.stage, after.version, pa.map(|p| p.stage)))
}

/// SH17 (PR #161) on the room around one op. `seen`: the seats the round saw
/// connected while its beat was unarmed. Once the beat is armed, a connected
/// seat outside `seen` that is not in watches the round (a spectator, for
/// good); a seat in `seen` (a writer who blipped and came back) is never made
/// one. The armed beat fires on its own, whoever is connected (SH17 below).
fn sentence_room_error(b: &Before, after: &ShowStateSnapshot, connected: &BTreeSet<String>, seen: &BTreeSet<String>) -> Option<String> {
    let pa = sentence_of(after).filter(|_| after.view.step().is_open())?;
    let pb = sentence_of(&b.show).filter(|_| round_of(&b.show) == round_of(after) && b.show.view.step().is_open())?;
    if let Some(s) = pb.spectator_seat_ids.iter().find(|s| !pa.spectator_seat_ids.contains(s)) {
        return Some(format!("spectator {s} was dropped mid-round"));
    }
    if let Some(s) = pa.spectator_seat_ids.iter().find(|s| !pb.spectator_seat_ids.contains(s) && seen.contains(*s)) {
        return Some(format!("{s} was in the round before its beat armed but was made a spectator"));
    }
    if pb.all_in && pa.all_in && connected.iter().all(|s| pa.spectator_seat_ids.contains(s)) {
        tally(&SENTENCE_EMPTY_BEATS);
    }
    if !pb.all_in || pa.stage != pb.stage {
        return None;
    }
    let in_ = |s: &String| if pb.stage == SentenceStage::Writing { pb.submitted_seat_ids.contains(s) } else { pb.voted_seat_ids.contains(s) };
    let joined: Vec<&String> = connected.iter().filter(|s| !seen.contains(*s) && !in_(s)).collect();
    if let Some(s) = joined.iter().find(|s| !pa.spectator_seat_ids.contains(**s)) {
        return Some(format!("{s} joined during the all-in beat ({:?}) but is not a spectator {:?}", pb.stage, pa.spectator_seat_ids));
    }
    tally_n(&SENTENCE_SPECTATORS, joined.iter().filter(|s| !b.connected.contains(**s)).count());
    None
}

/// PR #158: the open clue's `clueSeq` (what a phone tags its buzz with), else 0.
fn clue_seq_of(s: &ShowStateSnapshot) -> u64 {
    jeopardy_of(s).and_then(|j| j.active.as_ref()).map_or(0, |a| a.clue_seq)
}

/// DER-77: the two reps (Gold, Coral) on screen: a board's Face-Off reps, or
/// the open Jeopardy clue's.
fn reps_of(s: &ShowStateSnapshot) -> [Option<String>; 2] {
    if let Some(v) = board_of(s) {
        return [v.faceoff_gold_seat_id.clone(), v.faceoff_coral_seat_id.clone()];
    }
    if let Some(j) = jeopardy_of(s) {
        return [j.faceoff_gold_seat_id.clone(), j.faceoff_coral_seat_id.clone()];
    }
    [None, None]
}

/// The socket a room op is sent from. DER-77: `BuzzRep` picks the live
/// socket holding that rep slot's seat; `BuzzNonRep` a live socket whose seat
/// is not a rep (else an unseated live one). Same answer in `before_op` and
/// `exec` (nothing moves in between).
async fn room_target(state: &AppState, r: &Run, op: SOp) -> Option<usize> {
    let snap = || async { lobby::snapshot(state).await.show_state };
    let own = lobby::ownership(state).await;
    let seat_of = |c: usize| -> Option<String> { own.conns.iter().find(|(id, _)| *id == r.ids[c]).and_then(|(_, s)| s.clone()) };
    let live = |c: usize| r.rx[c].is_some() && own.conns.iter().any(|(id, _)| *id == r.ids[c]);
    match op {
        SOp::BuzzRep(_) | SOp::BuzzRepStale => {
            let coral = matches!(op, SOp::BuzzRep(true));
            let rep = reps_of(&snap().await)[usize::from(coral)].clone();
            Some((0..CONNS).find(|c| live(*c) && rep.is_some() && seat_of(*c) == rep).unwrap_or(usize::from(coral)))
        }
        SOp::BuzzNonRep => {
            let reps = reps_of(&snap().await);
            let seated = (0..CONNS).find(|c| live(*c) && seat_of(*c).is_some_and(|s| !reps.contains(&Some(s))));
            Some(seated.or_else(|| (0..CONNS).find(|c| live(*c) && seat_of(*c).is_none())).unwrap_or(2))
        }
        SOp::JoinA(c)
        | SOp::JoinB(c)
        | SOp::JoinGuest(c)
        | SOp::LeaveSeat(c)
        | SOp::Close(c)
        | SOp::AnswerRight(c)
        | SOp::AnswerWrong(c)
        | SOp::AnswerText(c)
        | SOp::AnswerStale(c)
        | SOp::AnswerTie(c)
        | SOp::Coop(c)
        | SOp::CoopForeign(c)
        | SOp::CoopStaleAttempt(c)
        | SOp::CoopRelease(c) | SOp::CoopMisnamed(c)
        | SOp::PlayMode(c, _)
        | SOp::Mash(c)
        | SOp::React(c)
        | SOp::Emote(c)
        | SOp::Move(c)
        | SOp::HatCrown(c)
        | SOp::FeudBuzz(c)
        | SOp::JeopardyBuzz(c)
        | SOp::JeopardyPlayerPick(c)
        | SOp::SentenceSubmit(c)
        | SOp::SentenceVote(c)
        | SOp::SentenceSelfVote(c)
        | SOp::SitOutLockIn(c)
        | SOp::RoomForge(c, _) => Some(c),
        _ => None,
    }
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
                if moved && sentence_of(before).is_some_and(|s| s.all_in) {
                    return sentence_tick_error(before, after);
                }
                if let Some(w) = before.goal_walk {
                    return goal_walk_tick_error(ms, w, before, after, moved);
                }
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

/// SH10 (DER-111): on a Goal Bingo spotlight only a running, due goal walk
/// may move the show: by exactly one version, on the same card, revealing
/// exactly the row it named (and nothing else); a held walk never moves; a
/// due one always fires.
fn goal_walk_tick_error(ms: u64, w: GoalWalkView, before: &ShowStateSnapshot, after: &ShowStateSnapshot, moved: bool) -> Option<String> {
    let cells = |s: &ShowStateSnapshot| match &s.view {
        ShowView::Act5WrappedBingo(Act5View::Bingo(b)) => Some((b.bingo_spotlight.member_index, b.bingo_spotlight.cells.iter().map(|c| c.state).collect::<Vec<_>>())),
        _ => None,
    };
    let Some((card, was)) = cells(before) else {
        return Some(format!("a goal walk ran outside the Goal Bingo spotlight ({:?}): {w:?}", before.view.step()));
    };
    let due = !w.timer.paused && ms >= w.timer.remaining_ms;
    if !moved {
        if w.timer.paused && after.goal_walk.map(|a| a.timer) != Some(w.timer) {
            return Some(format!("a paused goal walk moved: {w:?} -> {:?}", after.goal_walk));
        }
        return due.then(|| format!("a due goal walk did not reveal its row after {ms}ms: {w:?}"));
    }
    if !due {
        return Some(format!("a tick of {ms}ms walked a goal row that was not due: {w:?}"));
    }
    let Some((card_after, now)) = cells(after).filter(|_| after.version == before.version + 1) else {
        return Some(format!("a goal walk step was not exactly one version on the spotlight: v{} -> v{} {:?}", before.version, after.version, after.view.step()));
    };
    let row = w.next_row * 5..(w.next_row + 1) * 5;
    let wrong = (0..was.len()).find(|i| {
        let hidden = |s: &[BingoCellState]| s.get(*i) == Some(&BingoCellState::Hidden);
        if row.contains(i) { hidden(&now) } else { was.get(*i) != now.get(*i) }
    });
    if card_after != card || now.len() != was.len() || wrong.is_some() {
        return Some(format!("a goal walk step revealed something other than row {} of card {card}: square {wrong:?}", w.next_row));
    }
    tally(&GOAL_WALK_ROWS);
    None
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
    // DER-109: the next Hot Seat round can open directly at its reveal.
    // SH9 also checks that this fresh round has no picks or points.
    let direct_reveal = before.view.phase() == ShowPhase::Act3HotSeat && after.view.phase() == before.view.phase()
        && before.view.quiz().zip(after.view.quiz()).is_some_and(|(prev, next)| {
            next.round_index == prev.round_index + 1 && round_of(before) != round_of(after)
                && next.reveal_data.as_ref().is_some_and(|rd| rd.opened_to_reveal && rd.points.is_empty() && rd.seat_picks.is_empty())
        });
    if after.version != before.version + 1 || (after.view.step().is_reveal() && !direct_reveal) {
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

/// SH11 (PR #61 re-check, #112): `leaving` closed its socket while its
/// squad's attempt was open, so even if the tick of `ms` that ran while the
/// drop was still being handled crossed that attempt's deadline, the squad
/// must dissolve, never sputter or be charged a miss. Other squads may
/// sputter as usual. `cb`/`ca`: the same visit's board before and after.
pub fn raced_close_error(leaving: Option<&str>, ms: u64, cb: &CoopState, ca: &CoopState) -> Option<String> {
    let leaving = leaving?;
    let q = cb.squads.iter().find(|q| q.phase == SquadPhase::Open && q.members.iter().any(|m| m.seat_id == leaving))?;
    if q.window_left_ms.is_some_and(|left| left < ms) {
        tally(&COOP_RACED_CLOSES);
    }
    if ca.squads.iter().any(|x| x.id == q.id && x.phase == SquadPhase::Sputter) {
        return Some(format!("{leaving} closed mid-attempt, yet the tick that ran mid-disconnect (+{ms}ms) sputtered their squad {} instead of dissolving it", q.id));
    }
    let shown = ca.squads.iter().filter(|x| x.phase == SquadPhase::Sputter && cb.squads.iter().any(|o| o.id == x.id && o.attempt == x.attempt && o.phase == SquadPhase::Open)).count();
    (ca.tasks_missed.saturating_sub(cb.tasks_missed) as usize > shown).then(|| {
        format!(
            "{leaving} closed mid-attempt (squad {}), yet the tick that ran mid-disconnect (+{ms}ms) charged a miss: {} -> {} missed with {shown} sputter(s) shown",
            q.id, cb.tasks_missed, ca.tasks_missed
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
    if vb.step == ShowStep::Stage1Switchboard && va.step == ShowStep::Stage1Switchboard {
        let b = &vb.coop_state;
        if cs.fuel < b.fuel || (room_input && cs.tasks_missed != b.tasks_missed) {
            return Some(format!("room input {op:?} cost fuel or charged a miss: {}% ({} missed) -> {}% ({} missed)", b.fuel, b.tasks_missed, cs.fuel, cs.tasks_missed));
        }
        if b.advancing && !cs.advancing {
            return Some("room input cancelled a full tank's beat".into());
        }
    }
    None
}

/// SH11 (#112): Act 4 holds no secrets, so every socket (each phone, the TV)
/// is handed exactly the show state the room snapshot carries.
async fn same_view_error(state: &AppState, r: &Run, after: &ShowStateSnapshot) -> Option<String> {
    for (id, rx) in r.ids.iter().zip(&r.rx) {
        if rx.is_some() && lobby::show_state_for(state, *id).await != *after {
            return Some(format!("socket {id} is handed a different show state than the room (lobby::show_state_for)"));
        }
    }
    None
}

/// SH11: the seats in play: connected and not excused by the GM (#95: an
/// excused phone is treated as gone, so the others play on without it).
fn in_play(own: &lobby::Ownership, r: &Run) -> BTreeSet<String> {
    own.seats.iter().filter(|(s, conn)| conn.is_some() && !r.crew.get(s).is_some_and(|c| c.excused)).map(|(s, _)| s.clone()).collect()
}

/// SH11 (#112): the squads' shape. At most [`MAX_SQUADS`], none empty, no
/// seat in two, no two on one control; while the tank fills, every member of
/// an open or sputtering squad is in play (a drop dissolves its squad), and
/// with anyone in play somebody is dealt a squad (never a soft-lock).
pub fn squad_shape_error(cs: &CoopState, in_play: &BTreeSet<String>) -> Option<String> {
    if cs.squads.len() > 1 {
        return Some(format!("{} squads at once (max {MAX_SQUADS})", cs.squads.len()));
    }
    let (mut seats, mut controls) = (BTreeSet::new(), BTreeSet::new());
    for q in &cs.squads {
        if q.phase == SquadPhase::Open && cs.tank != TankState::Full {
            let holders = q.members.iter().filter(|m| m.holder).count();
            let valid = match q.order_kind {
                OrderKind::Sequence => holders == 0 && !q.members.windows(2).any(|w| !w[0].acted && w[1].acted),
                OrderKind::HoldUnlock => (1..=2).contains(&holders) && holders < q.members.len(),
                OrderKind::AllHands => holders == 0 && q.members.len() > 1,
            };
            if !valid || q.members.iter().all(|m| m.acted) { return Some(format!("invalid or blocked order {q:?}")); }
        }
        if q.members.is_empty() {
            return Some(format!("squad {} has no members", q.id));
        }
        if !controls.insert(q.control) {
            return Some(format!("two squads work the {:?} at once", q.control));
        }
        if let Some(m) = q.members.iter().find(|m| !seats.insert(m.seat_id.clone())) {
            return Some(format!("{} is in two squads at once", m.seat_id));
        }
    }
    if cs.tank == TankState::Full {
        return None; // The squads freeze as the last frame showed them.
    }
    let working = cs.squads.iter().filter(|q| q.phase != SquadPhase::Success);
    if let Some((q, m)) = working.flat_map(|q| q.members.iter().map(move |m| (q, m))).find(|(_, m)| !in_play.contains(&m.seat_id)) {
        return Some(format!("squad {} ({:?}) still waits on {}, who is not in play (gone or excused)", q.id, q.phase, m.seat_id));
    }
    (!in_play.is_empty() && cs.squads.is_empty()).then(|| format!("{} seat(s) in play but no squad dealt (soft-lock)", in_play.len()))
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
/// squads, and a dropped seat only stops counting once the clock is at least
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
        r.attempts.clear();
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
    for q in ca.squads.iter().filter(|q| q.phase == SquadPhase::Success) {
        for m in &q.members {
            if let Some(c) = r.crew.get_mut(&m.seat_id) {
                c.played = true;
            }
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
        .filter(|(_, c)| !c.excused && !c.played)
        .filter(|(s, c)| {
            let blocks = connected.contains(s) || c.offline_since.is_some_and(|t| now - t < SEAT_GRACE_MS);
            graced |= !blocks;
            blocks
        })
        .map(|(s, c)| format!("{s} (played: {}, offline since: {:?})", c.played, c.offline_since))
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

/// SH14 (#98 review): the tank side of "everyone plays". The task target
/// only grows within a visit (late joiners), so meeting it means the fuel is
/// in; the fuel shown is the explorer's own ledger (a miss adds nothing); and
/// once the tank has filled, nobody is waited on (a phone joining during the
/// celebratory beat included).
///
/// #98 round 2: the tank is one explicit state, and every op is checked
/// against the explorer's own copy of the state machine.
fn tank_error(r: &mut Run, cb: Option<&CoopState>, ca: &CoopState) -> Option<String> {
    if let Some(cb) = cb.filter(|cb| ca.tasks_to_fill < cb.tasks_to_fill) {
        return Some(format!("the task target shrank {} -> {} (done {}, fuel {}%)", cb.tasks_to_fill, ca.tasks_to_fill, ca.tasks_done, ca.fuel));
    }
    if let Some(cb) = cb {
        if tank_rank(ca.tank) < tank_rank(cb.tank) {
            return Some(format!("the tank moved back: {:?} -> {:?}", cb.tank, ca.tank));
        }
        // Outside filling the target is frozen, and so is the fuel until the tank moves on (held 99% -> full 100%).
        if cb.tank != TankState::Filling && (ca.tasks_to_fill != cb.tasks_to_fill || (ca.tank == cb.tank && ca.fuel != cb.fuel)) {
            return Some(format!("the {:?} tank's target/fuel moved: {}/{}% -> {:?} {}/{}%", cb.tank, cb.tasks_to_fill, cb.fuel, ca.tank, ca.tasks_to_fill, ca.fuel));
        }
        if cb.tank == TankState::Full {
            if (ca.fuel, ca.tasks_done, ca.tasks_missed, ca.tasks_to_fill) != (cb.fuel, cb.tasks_done, cb.tasks_missed, cb.tasks_to_fill) {
                return Some(format!("a full tank changed: {}% {}/{} ({} missed) -> {}% {}/{} ({} missed)", cb.fuel, cb.tasks_done, cb.tasks_to_fill, cb.tasks_missed, ca.fuel, ca.tasks_done, ca.tasks_to_fill, ca.tasks_missed));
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
    if ca.tasks_done >= ca.tasks_to_fill && ca.fuel < 99 {
        return Some(format!("{}/{} tasks done, but the fuel is {}%", ca.tasks_done, ca.tasks_to_fill, ca.fuel));
    }
    if ca.advancing && !ca.waiting_on.is_empty() {
        return Some(format!("a full tank still waits on {:?}", ca.waiting_on.iter().map(|w| &w.seat_id).collect::<Vec<_>>()));
    }
    let t = &mut r.tank;
    if ca.tasks_done < t.done || ca.tasks_missed < t.missed {
        return Some(format!("the done/missed counts went down: {}/{} -> {}/{}", t.done, t.missed, ca.tasks_done, ca.tasks_missed));
    }
    // Fuel moves only while filling, and only on a success.
    if t.state != TankState::Filling {
        tally_n(&CREW_HELD_MISSES, (ca.tasks_missed - t.missed) as usize);
    }
    for _ in t.done..ca.tasks_done {
        if t.state == TankState::Filling {
            t.fuel_milli = t.fuel_milli.saturating_add(FUEL_FULL.div_ceil(ca.tasks_to_fill.max(1))).min(FUEL_FULL);
        }
    }
    (t.done, t.missed) = (ca.tasks_done, ca.tasks_missed);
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
        format!("fuel {}% but the explorer's ledger says {want}% ({} done, {} missed, target {}, ledger {} milli)", ca.fuel, ca.tasks_done, ca.tasks_missed, ca.tasks_to_fill, t.fuel_milli)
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
/// `sitting_out`: the GM's list of seats the open round is about (after the op).
fn live_picks_error(after: &ShowStateSnapshot, recorded: &[LiveAnswer], sitting_out: &[String]) -> Option<String> {
    if open_feud(after).is_some() {
        return None; // SH12: a scored secret-answer round never shows picks.
    }
    // DER-109: a count instead of names exactly while a seat secretly sits the open round out.
    if let Some(q) = after.view.quiz() {
        let open = q.step.is_open() && after.view.phase() == ShowPhase::Act3HotSeat;
        match (q.answered_count, open && !sitting_out.is_empty()) {
            (Some(n), true) => {
                // Who answered (or picked what) would name the seat that sits out.
                if !q.answered_seat_ids.is_empty() {
                    return Some(format!("a secret sit-out round names who answered: {:?}", q.answered_seat_ids));
                }
                // Each count is a guess or a sit-out's decoy: never more than both together.
                if n > recorded.len() + sitting_out.len() {
                    return Some(format!("answeredCount {n} exceeds {} answers + {} sit-outs", recorded.len(), sitting_out.len()));
                }
                tally(&SECRET_COUNTS);
                return after.live_picks.as_ref().map(|_| "livePicks public on a secret sit-out round".into());
            }
            (Some(n), false) => return Some(format!("answeredCount {n} on a round nobody secretly sits out ({:?})", q.step)),
            (None, true) => return Some(format!("an open round {sitting_out:?} sit out names who answered instead of counting")),
            (None, false) => {}
        }
    }
    if let Some(p) = after.view.quiz().and_then(|q| q.prompt.as_ref().filter(|_| q.step.is_open())) {
        if after.view.phase() == ShowPhase::Act3HotSeat && matches!(p.kind, RoundKind::WhoWroteThat | RoundKind::SurveySays | RoundKind::SpotTheMinority) {
            // DER-109: a survey "whose answer is this" round is secret-answer too.
            return after.live_picks.as_ref().map(|_| "livePicks public on a secret-answer survey round".into());
        }
    }
    if board_of(after).is_some() {
        return after.live_picks.as_ref().map(|_| "livePicks public on a Family Feud board".into()); // SH15
    }
    if jeopardy_of(after).is_some() {
        return after.live_picks.as_ref().map(|_| "livePicks public on Personal Jeopardy".into()); // SH16
    }
    if sentence_of(after).is_some() {
        return after.live_picks.as_ref().map(|_| "livePicks public on Finish the Sentence".into()); // SH17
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

/// An imported D-27 Feud round. DER-109: a "whose answer is this?" round
/// built from a pregame write-in (it carries `surveyRespondents`) is not one:
/// its quote and author come from the survey, not the GM's import bank.
fn is_feud(p: &ShowPrompt) -> bool {
    matches!(p.kind, RoundKind::WhoWroteThat | RoundKind::SurveySays) && p.survey_respondents.is_none()
}

/// The open D-27 Feud prompt, if a Feud round's vote is open.
fn open_feud(s: &ShowStateSnapshot) -> Option<&ShowPrompt> {
    let q = s.view.quiz()?;
    let p = q.prompt.as_ref()?;
    (s.view.phase() == ShowPhase::Act3HotSeat && q.step.is_open() && is_feud(p)).then_some(p)
}

/// DER-76: Alice's approved pitch. The deck plays player pitches first, so it
/// is the first board, followed by all matching built-ins.
fn pitched_board(author: &str) -> FeudBoardBook {
    let answers = [("Grandma's lasagna", 40), ("The dog", 30), ("A slipper", 20), ("The remote", 10)];
    FeudBoardBook {
        boards: vec![FeudBoard {
            id: "explorer-pitch".into(),
            prompt: "Name something Grandpa guards at the dinner table".into(),
            answers: answers.iter().map(|(l, p)| FeudBoardAnswer { label: (*l).into(), points: *p }).collect(),
            source: FeudBoardSource::Player,
            spice: None,
            author_member_id: Some(author.into()),
            approved: true,
            updated_at: None,
        }],
        ..Default::default()
    }
}

/// SH15: the Family Feud board on screen, if a `family_feud` round is up.
fn board_of(s: &ShowStateSnapshot) -> Option<&FeudBoardView> {
    let q = s.view.quiz()?;
    q.prompt.as_ref().filter(|p| p.kind == RoundKind::FamilyFeud)?;
    q.feud.as_ref()
}

/// SH15 on one snapshot's board. `seats`: every seat in the lobby;
/// `connected`: the seats with a live phone; `solo`: rounds whose author
/// buzzed while alone in the room (DER-77: then they may).
fn board_shape_error(s: &ShowStateSnapshot, seats: &BTreeSet<String>, connected: &BTreeSet<String>, solo: &BTreeSet<String>) -> Option<String> {
    let q = s.view.quiz()?;
    let is_board = q.prompt.as_ref().is_some_and(|p| p.kind == RoundKind::FamilyFeud);
    if is_board != q.feud.is_some() {
        return Some(format!("feud board present={} on a {:?} round", q.feud.is_some(), q.prompt.as_ref().map(|p| p.kind)));
    }
    let v = q.feud.as_ref()?;
    if let Some(t) = v.tiles.iter().find(|t| !t.revealed && (t.label.is_some() || t.points.is_some())) {
        return Some(format!("unflipped tile #{} leaks its answer: {t:?}", t.rank));
    }
    if v.strikes > FEUD_STRIKES {
        return Some(format!("{} strikes", v.strikes));
    }
    let resolved = v.stage == FeudStage::Resolved;
    if resolved != q.step.is_reveal() {
        return Some(format!("board stage {:?} at step {:?}", v.stage, q.step));
    }
    let flipped: u32 = v.tiles.iter().filter(|t| t.revealed).filter_map(|t| t.points).sum();
    if !resolved && v.round_bank != flipped {
        return Some(format!("round bank {} but the flipped tiles show {flipped}", v.round_bank));
    }
    if v.author_seat_id.is_some() && v.buzzed_seat_id == v.author_seat_id && !round_of(s).is_some_and(|r| solo.contains(&r)) {
        return Some(format!("the author {:?} buzzed in (while not alone in the room)", v.author_seat_id));
    }
    if let Some(e) = teams_error(&v.teams, seats) {
        return Some(e);
    }
    // DER-77: during the Face-Off both rep slots are valid.
    if v.stage == FeudStage::Faceoff && q.step.is_open() {
        let reps = [v.faceoff_gold_seat_id.clone(), v.faceoff_coral_seat_id.clone()];
        if let Some(e) = reps_error(&reps, &v.teams, connected, v.author_seat_id.as_deref()) {
            return Some(format!("Face-Off reps: {e}"));
        }
    }
    if q.step.is_open() && (s.round_timer.is_some() || s.live_picks.is_some() || s.advance_timer.is_some()) {
        return Some("an open board carries a countdown, livePicks or an auto-advance".into());
    }
    if resolved && s.advance_timer.is_some() {
        return Some("a resolved board auto-advances".into());
    }
    None
}

/// SH15 across one op. DER-77: a buzz lands iff it is `show-feud-buzz` from
/// the phone holding a rep slot during the Face-Off (that team takes
/// control); any other buzz (a non-rep, the author while others are in the
/// room, outside the Face-Off, a Jeopardy buzz) changes nothing. A rep swap
/// hands that slot to another eligible teammate (or changes nothing).
fn board_transition_error(op: SOp, b: &Before, after: &ShowStateSnapshot) -> Option<String> {
    let before = &b.show;
    let (vb, va) = (board_of(before)?, board_of(after)?);
    if round_of(before) != round_of(after) {
        return None;
    }
    let open = before.view.step().is_open() && after.view.step().is_open();
    match op {
        _ if buzz_kind(op, before).is_some() => {
            let seat = b.seat.as_deref();
            let team = seat.and_then(|s| team_of(&vb.teams, s));
            let feud = buzz_kind(op, before) == Some(Buzz::Feud);
            let rep = feud && open && b.revoked.is_none() && vb.stage == FeudStage::Faceoff && team.is_some_and(|t| reps_of(before)[ti(t)].as_deref() == seat);
            if rep {
                tally(&BUZZES_LANDED);
                if !(va.stage == FeudStage::Playing && va.buzzed_seat_id.as_deref() == seat && va.control_team == team) {
                    return Some(format!("the {team:?} rep {seat:?} buzzed in the Face-Off but did not take control: {va:?}"));
                }
                return None;
            }
            if feud && vb.stage == FeudStage::Faceoff && seat.is_some() && b.revoked.is_none() {
                tally(&NONREP_REFUSED);
            }
            (va != vb).then(|| format!("a buzz from {seat:?} (not a rep, or outside the Face-Off, or not show-feud-buzz) changed the board: {vb:?} -> {va:?}"))
        }
        SOp::SwapRep(_) | SOp::DoubleClick(Paced::SwapRep) if open && vb.stage == FeudStage::Faceoff => {
            let team = if matches!(op, SOp::SwapRep(true)) { FeudTeam::Coral } else { FeudTeam::Gold };
            if let Some(e) = swap_error(team, &vb.teams, &reps_of(before), &reps_of(after), &b.connected, vb.author_seat_id.as_deref()) {
                return Some(format!("Face-Off {e}"));
            }
            let mut rest = va.clone();
            (rest.faceoff_gold_seat_id, rest.faceoff_coral_seat_id) = (vb.faceoff_gold_seat_id.clone(), vb.faceoff_coral_seat_id.clone());
            (rest != *vb).then(|| format!("a rep swap moved more than the rep: {vb:?} -> {va:?}"))
        }
        SOp::SwapRep(_) | SOp::Stale(Paced::SwapRep) | SOp::DoubleClick(Paced::SwapRep) | SOp::RoomForge(_, Forge::SwapRep) if va != vb => {
            Some(format!("{op:?} outside the Face-Off (or stale, or forged) changed the board: {vb:?} -> {va:?}"))
        }
        SOp::FeudStrike if vb.stage == FeudStage::Playing && va.strikes != vb.strikes + 1 => Some(format!("a strike moved {} -> {}", vb.strikes, va.strikes)),
        _ if vb.stage == FeudStage::Resolved && (va.stage != FeudStage::Resolved || va.round_bank != vb.round_bank || va.winner_team != vb.winner_team) => {
            Some(format!("a resolved board changed its outcome: {vb:?} -> {va:?}"))
        }
        _ => None,
    }
}

/// SH15: a board's reveal pays each player what the explorer's own ledger
/// credited them while the winning team banked (x scale), not whoever is on
/// that team now (PR #164). PR #164 round 4: every credit in the pot is paid
/// to the players it names, whoever is in control (or nobody, the buzzer
/// re-opened); the winner is the larger share's team ([`Ledger::winner`]),
/// and the board names exactly the ledger's earners per team.
fn board_reveal_error(v: &FeudBoardView, rd: &RevealData, ledger: &Ledger) -> Option<String> {
    let want: BTreeMap<String, i64> = if rd.already_scored { BTreeMap::new() } else { ledger.owed(None, FEUD_POINT_SCALE) };
    if rd.points != want {
        return Some(format!("board reveal pays {:?}, want {want:?} (credits {ledger:?}, {v:?})", rd.points));
    }
    if v.winner_team != ledger.winner() {
        return Some(format!("board won by {:?} but the pot's larger share is {:?} (credits {ledger:?})", v.winner_team, ledger.winner()));
    }
    let earners = [FeudTeam::Gold, FeudTeam::Coral].map(|t| ledger.owed(Some(t), 1).into_keys().collect::<Vec<_>>());
    let shown = v.earners.as_ref().map(|e| [e.gold.clone(), e.coral.clone()]);
    // (A credit to an empty team names nobody; `owed` leaves zero-sum players out, earners never do: compare as sets.)
    let named = |team: usize| ledger.entries.iter().filter(|e| ti(e.0) == team).flat_map(|e| e.2.iter().cloned()).collect::<BTreeSet<_>>();
    match shown {
        Some(sh) if (0..2).all(|i| sh[i].iter().cloned().collect::<BTreeSet<_>>() == named(i)) => None,
        _ => Some(format!("a resolved board names earners {:?}, want {earners:?} (credits {ledger:?})", v.earners)),
    }
}

/// PR #164: the explorer's OWN record of one unfinished Feud or Jeopardy
/// board's points, credited the moment they are earned to the members of the
/// earning team as the TV showed them then (the earning op's own frame: the
/// server deals new seats before it scores). PR #164 round 4: a Feud pot
/// moves only on a successful steal (whole, to the stealing team's members at
/// that moment); control taps, buzzes, re-opens and missed steals move
/// nothing, and the explorer never reads control to decide a payout. The
/// reveal must pay exactly these, whoever joined, left, was released or was
/// shuffled since. `paid`: the board was revealed (a scored round never
/// parks, so its next visit opens a fresh board).
#[derive(Debug, Clone, Default)]
struct Ledger {
    entries: Vec<(FeudTeam, i64, BTreeSet<String>)>,
    paid: bool,
}

impl Ledger {
    fn earn(&mut self, t: FeudTeam, n: i64, players: BTreeSet<String>) {
        if n != 0 {
            self.entries.push((t, n, players));
        }
    }
    /// A successful steal of `tile` takes the whole pot.
    fn stolen_by(&mut self, t: FeudTeam, tile: i64, players: BTreeSet<String>) {
        let pot = self.total() + tile;
        self.entries.clear();
        self.earn(t, pot, players);
    }
    fn total(&self) -> i64 {
        self.entries.iter().map(|e| e.1).sum()
    }
    /// The stated rule: the team owning the larger share; on a tie the team
    /// that earned last; an empty pot has no winner.
    fn winner(&self) -> Option<FeudTeam> {
        let [g, c] = self.totals();
        match g.cmp(&c) {
            std::cmp::Ordering::Greater => Some(FeudTeam::Gold),
            std::cmp::Ordering::Less => Some(FeudTeam::Coral),
            std::cmp::Ordering::Equal => self.entries.last().map(|e| e.0),
        }
    }
    fn totals(&self) -> [i64; 2] {
        let mut t = [0; 2];
        self.entries.iter().for_each(|e| t[ti(e.0)] += e.1);
        t
    }
    fn owed(&self, team: Option<FeudTeam>, scale: i64) -> BTreeMap<String, i64> {
        let mut out: BTreeMap<String, i64> = BTreeMap::new();
        for (_, n, players) in self.entries.iter().filter(|e| team.is_none_or(|t| t == e.0)) {
            players.iter().for_each(|p| *out.entry(p.clone()).or_default() += n * scale);
        }
        out.retain(|_, n| *n != 0);
        out
    }
    /// Checker controls: what the old live-roster oracle assumed (each team
    /// on screen banked its whole total).
    fn of_teams(teams: &FeudTeams, totals: [i64; 2]) -> Self {
        let mut l = Self::default();
        for t in [FeudTeam::Gold, FeudTeam::Coral] {
            l.earn(t, totals[ti(t)], members(teams, t));
        }
        l
    }
}

fn members(teams: &FeudTeams, t: FeudTeam) -> BTreeSet<String> {
    (if t == FeudTeam::Gold { &teams.gold } else { &teams.coral }).iter().cloned().collect()
}

/// A round visit's base id (`#v2` and later visits share a board).
fn base_of(round_id: &str) -> &str {
    round_id.split("#v").next().unwrap_or(round_id)
}

/// PR #164: books this op's earnings into the explorer's ledgers (SH15/SH16)
/// and checks the board's totals still equal them.
fn book_credits(credits: &mut BTreeMap<String, Ledger>, before: &ShowStateSnapshot, after: &ShowStateSnapshot) -> Option<String> {
    let rid = round_of(after)?;
    let same = round_of(before).as_deref() == Some(rid.as_str());
    if let Some(va) = board_of(after) {
        let l = credits.entry(format!("feud:{}", base_of(&rid))).or_default();
        if !same && l.paid {
            *l = Ledger::default();
        }
        if let Some(vb) = board_of(before).filter(|_| same) {
            let d = i64::from(va.round_bank) - i64::from(vb.round_bank);
            if d < 0 {
                return Some(format!("a board's bank shrank {} -> {}", vb.round_bank, va.round_bank));
            }
            if d > 0 {
                // The team naming answers: the one in control, or on a steal
                // the other one (its tile lands the steal: the pot goes too).
                match (vb.stage, vb.control_team) {
                    (FeudStage::Steal, Some(t)) => l.stolen_by(t.other(), d, members(&va.teams, t.other())),
                    (_, Some(t)) => l.earn(t, d, members(&va.teams, t)),
                    (_, None) => return Some(format!("a board banked {d} with no team in control ({vb:?} -> {va:?})")),
                }
            }
        }
        if l.total() != i64::from(va.round_bank) {
            return Some(format!("a board shows bank {} but its credits sum to {} ({l:?})", va.round_bank, l.total()));
        }
        if [va.pot_by_team.gold, va.pot_by_team.coral] != l.totals() {
            return Some(format!("a board shows its pot as {:?} but its credits are {:?} ({l:?})", va.pot_by_team, l.totals()));
        }
    }
    if let Some(ja) = jeopardy_of(after) {
        let l = credits.entry(format!("jeopardy:{}", base_of(&rid))).or_default();
        if !same && l.paid {
            *l = Ledger::default();
        }
        let shown = [ja.team_scores.gold, ja.team_scores.coral];
        if let Some(jb) = jeopardy_of(before).filter(|_| same) {
            for t in [FeudTeam::Gold, FeudTeam::Coral] {
                let d = shown[ti(t)] - [jb.team_scores.gold, jb.team_scores.coral][ti(t)];
                if d < 0 {
                    return Some(format!("a Jeopardy total went down: {:?} -> {:?}", jb.team_scores, ja.team_scores));
                }
                l.earn(t, d, members(&ja.teams, t));
            }
        }
        if l.totals() != shown {
            return Some(format!("Jeopardy shows totals {:?} but its credits sum to {:?} ({l:?})", ja.team_scores, l.totals()));
        }
    }
    None
}

// ---------------------------------------------------------------------------
// DER-77: Face-Off reps (SH15) and Personal Jeopardy (SH16)
// ---------------------------------------------------------------------------

/// The round id on screen, if a round is up.
fn round_of(s: &ShowStateSnapshot) -> Option<String> {
    s.view.quiz().and_then(|q| q.prompt.as_ref()).map(|p| p.round_id.clone())
}

/// SH16: the Personal Jeopardy board on screen, if a `personal_jeopardy` round is up.
fn jeopardy_of(s: &ShowStateSnapshot) -> Option<&JeopardyPublicState> {
    let q = s.view.quiz()?;
    q.prompt.as_ref().filter(|p| p.kind == RoundKind::PersonalJeopardy)?;
    q.jeopardy.as_ref()
}

fn ti(t: FeudTeam) -> usize {
    usize::from(t == FeudTeam::Coral)
}

fn team_of(teams: &FeudTeams, seat: &str) -> Option<FeudTeam> {
    if teams.gold.iter().any(|s| s == seat) {
        Some(FeudTeam::Gold)
    } else if teams.coral.iter().any(|s| s == seat) {
        Some(FeudTeam::Coral)
    } else {
        None
    }
}

/// Teams are disjoint and hold only seats the lobby has (a guest who left for
/// good is off their team).
fn teams_error(teams: &FeudTeams, seats: &BTreeSet<String>) -> Option<String> {
    let (g, c) = (&teams.gold, &teams.coral);
    (g.iter().chain(c).any(|x| !seats.contains(x)) || g.iter().any(|x| c.contains(x))).then(|| format!("teams are not disjoint real seats: {teams:?}"))
}

/// Who may hold `team`'s rep slot: a connected teammate, never `locked` (the
/// board's author / the clue's subject) unless that phone is alone in the room.
fn eligible(teams: &FeudTeams, team: FeudTeam, connected: &BTreeSet<String>, locked: Option<&str>) -> BTreeSet<String> {
    let solo = connected.len() <= 1;
    let members = if team == FeudTeam::Gold { &teams.gold } else { &teams.coral };
    members.iter().filter(|s| connected.contains(*s) && (solo || locked != Some(s.as_str()))).cloned().collect()
}

/// PR #158: the open clue's subject is locked out only while their team has
/// another connected member (in a 1-vs-1 or solo room they keep their team's
/// buzzer, so an empty slot never tells the room whose clue it is).
fn jeopardy_lock(teams: &FeudTeams, connected: &BTreeSet<String>, subject: Option<&str>) -> Option<String> {
    let s = subject?;
    let members = if team_of(teams, s)? == FeudTeam::Gold { &teams.gold } else { &teams.coral };
    (members.iter().filter(|m| connected.contains(*m)).count() >= 2).then(|| s.to_string())
}

/// PR #158: once a rep buzzed, the team that answers next (`answering`: the
/// other team, unless it already tried; `rebound`: the team answering) and
/// whether it is already answering.
fn pending_team(j: &JeopardyPublicState) -> Option<(FeudTeam, bool)> {
    match j.phase {
        JeopardyPhase::Answering => j.buzzed_team.map(FeudTeam::other).filter(|t| !j.tried_teams.contains(t)).map(|t| (t, false)),
        JeopardyPhase::Rebound => j.buzzed_team.map(|t| (t, true)),
        _ => None,
    }
}

/// Both rep slots are valid: a rep is an eligible teammate, and a slot is
/// empty only when its team has nobody eligible.
fn reps_error(reps: &[Option<String>; 2], teams: &FeudTeams, connected: &BTreeSet<String>, locked: Option<&str>) -> Option<String> {
    for t in [FeudTeam::Gold, FeudTeam::Coral] {
        let ok = eligible(teams, t, connected, locked);
        match &reps[ti(t)] {
            Some(x) if !ok.contains(x) => {
                return Some(format!("{t:?}'s rep {x} is not an eligible teammate (connected {connected:?}, locked {locked:?}, teams {teams:?})"));
            }
            None if !ok.is_empty() => return Some(format!("{t:?} has no rep although {ok:?} could take the buzzer")),
            _ => {}
        }
    }
    None
}

/// A GM "Swap Rep" for `team`: the slot goes to ANOTHER eligible teammate
/// (or stays put when there is none); the other slot never moves.
fn swap_error(team: FeudTeam, teams: &FeudTeams, rb: &[Option<String>; 2], ra: &[Option<String>; 2], connected: &BTreeSet<String>, locked: Option<&str>) -> Option<String> {
    let others: BTreeSet<String> = eligible(teams, team, connected, locked).into_iter().filter(|s| Some(s) != rb[ti(team)].as_ref()).collect();
    if ra[1 - ti(team)] != rb[1 - ti(team)] {
        return Some(format!("swapping {team:?}'s rep moved the other team's: {rb:?} -> {ra:?}"));
    }
    match &ra[ti(team)] {
        x if others.is_empty() => (*x != rb[ti(team)]).then(|| format!("a swap with nobody else eligible moved {team:?}'s rep {rb:?} -> {ra:?}")),
        Some(x) if others.contains(x) => {
            tally(&REP_SWAPS);
            None
        }
        x => Some(format!("swap gave {team:?}'s buzzer to {x:?}, want one of {others:?}")),
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Buzz {
    Feud,
    Jeopardy,
}

/// Which buzz frame `op` sends (decided on the state before it, as `exec` does).
fn buzz_kind(op: SOp, before: &ShowStateSnapshot) -> Option<Buzz> {
    match op {
        SOp::FeudBuzz(_) => Some(Buzz::Feud),
        SOp::JeopardyBuzz(_) => Some(Buzz::Jeopardy),
        SOp::BuzzRep(_) | SOp::BuzzNonRep => Some(if board_of(before).is_some() { Buzz::Feud } else { Buzz::Jeopardy }),
        SOp::BuzzRepStale => Some(Buzz::Jeopardy),
        _ => None,
    }
}

fn active_at(j: &JeopardyPublicState) -> Option<(usize, usize)> {
    j.active.as_ref().map(|a| (a.category, a.row))
}

/// The GM's key entry for square `at`.
fn host_clue(cues: &HostCues, at: Option<(usize, usize)>) -> Option<&JeopardyHostClue> {
    let (c, r) = at?;
    cues.jeopardy_board.as_ref()?.categories.get(c)?.clues.get(r)
}

/// The open clue's subject (the GM's key), while a clue is up.
fn subject_of(j: &JeopardyPublicState, cues: &HostCues) -> Option<String> {
    host_clue(cues, active_at(j)).and_then(|c| c.subject_seat_id.clone())
}

/// SH16 on one snapshot's Jeopardy board, against the GM's key (`cues`).
fn jeopardy_shape_error(s: &ShowStateSnapshot, cues: &HostCues, seats: &BTreeSet<String>, connected: &BTreeSet<String>) -> Option<String> {
    use JeopardyPhase::*;
    let q = s.view.quiz()?;
    let is_j = q.prompt.as_ref().is_some_and(|p| p.kind == RoundKind::PersonalJeopardy);
    if is_j != q.jeopardy.is_some() {
        return Some(format!("jeopardy board present={} on a {:?} round", q.jeopardy.is_some(), q.prompt.as_ref().map(|p| p.kind)));
    }
    let j = q.jeopardy.as_ref()?;
    let picker = j.picking_seat_id.as_ref();
    if j.phase == Board {
        if picker.is_some_and(|id| !connected.contains(id) || team_of(&j.teams, id) != Some(j.picking_team))
            || (picker.is_none() && !connected.is_empty()) {
            return Some(format!("invalid picker {picker:?} for {:?} with {connected:?}", j.picking_team));
        }
    } else if picker.is_some() {
        return Some("picker advertised outside the board".into());
    }
    if (j.phase == Done) != q.step.is_reveal() {
        return Some(format!("Jeopardy phase {:?} at step {:?}", j.phase, q.step));
    }
    if s.round_timer.is_some() || s.live_picks.is_some() || s.advance_timer.is_some() {
        return Some("Personal Jeopardy carries a countdown, livePicks or an auto-advance (it is host-paced)".into());
    }
    let live = matches!(j.phase, Clue | Answering | Rebound | Revealed);
    if j.active.is_some() != live {
        return Some(format!("active clue present={} in phase {:?}", j.active.is_some(), j.phase));
    }
    if j.revealed_answer.is_some() != (j.phase == Revealed) {
        return Some(format!("revealedAnswer present={} in phase {:?}", j.revealed_answer.is_some(), j.phase));
    }
    if !live && (j.faceoff_gold_seat_id.is_some() || j.faceoff_coral_seat_id.is_some()) {
        return Some(format!("reps shown with no clue up (phase {:?})", j.phase));
    }
    if j.buzzed_seat_id.is_some() != j.buzzed_team.is_some() {
        return Some(format!("buzzedSeatId {:?} but buzzedTeam {:?}", j.buzzed_seat_id, j.buzzed_team));
    }
    if matches!(j.phase, Answering | Rebound) != j.buzzed_seat_id.is_some() && j.phase != Revealed {
        return Some(format!("buzzedSeatId {:?} in phase {:?}", j.buzzed_seat_id, j.phase));
    }
    if let (Some(seat), Some(t)) = (&j.buzzed_seat_id, j.buzzed_team) {
        let rep = if t == FeudTeam::Gold { &j.faceoff_gold_seat_id } else { &j.faceoff_coral_seat_id };
        if rep.as_ref() != Some(seat) {
            return Some(format!("{seat} answers for {t:?} but {t:?}'s rep is {rep:?}"));
        }
    }
    let tried: BTreeSet<FeudTeam> = j.tried_teams.iter().copied().collect();
    let rebound_ok = j.buzzed_team.is_some_and(|t| !tried.contains(&t) && tried.contains(&t.other()));
    if (matches!(j.phase, Clue | Answering) && !tried.is_empty()) || (j.phase == Rebound && !rebound_ok) {
        return Some(format!("triedTeams {tried:?} with {:?} answering in phase {:?}", j.buzzed_team, j.phase));
    }
    if !(3..=5).contains(&j.categories.len()) {
        return Some(format!("{} categories (3-5)", j.categories.len()));
    }
    let (mut total, mut solved) = (0, 0);
    for (c, col) in j.categories.iter().enumerate() {
        if !(3..=JEOPARDY_VALUES.len()).contains(&col.clues.len()) || col.clues.len() != j.categories[0].clues.len() {
            return Some(format!("category {c} has {} clues", col.clues.len()));
        }
        for (r, sq) in col.clues.iter().enumerate() {
            total += 1;
            solved += usize::from(sq.solved);
            if sq.value != JEOPARDY_VALUES[r] || (!sq.solved && sq.winner_team.is_some()) {
                return Some(format!("square ({c},{r}) is {sq:?}"));
            }
        }
    }
    if j.clues_left != total - solved {
        return Some(format!("cluesLeft {} but {} of {total} squares are open", j.clues_left, total - solved));
    }
    if let Some(a) = &j.active {
        let Some(sq) = j.categories.get(a.category).and_then(|c| c.clues.get(a.row)) else { return Some(format!("active clue {a:?} is off the grid")) };
        if a.value != sq.value || a.category_title != j.categories[a.category].title {
            return Some(format!("active clue {a:?} disagrees with its square {sq:?}"));
        }
        if sq.solved != (j.phase == Revealed) {
            return Some(format!("the active square solved={} in phase {:?}", sq.solved, j.phase));
        }
    }
    // The public board agrees with the GM's key.
    if let Some(h) = cues.jeopardy_board.as_ref() {
        let titles = |x: Vec<&String>, y: Vec<&String>| x == y;
        let solved_pub: Vec<Vec<bool>> = j.categories.iter().map(|c| c.clues.iter().map(|q| q.solved).collect()).collect();
        let solved_key: Vec<Vec<bool>> = h.categories.iter().map(|c| c.clues.iter().map(|q| q.solved).collect()).collect();
        if !titles(j.categories.iter().map(|c| &c.title).collect(), h.categories.iter().map(|c| &c.title).collect()) || solved_pub != solved_key {
            return Some("the public grid disagrees with the GM's key (titles / solved)".into());
        }
        if h.active_category.zip(h.active_row) != active_at(j) {
            return Some(format!("the GM's open square {:?} but the room's {:?}", h.active_category.zip(h.active_row), active_at(j)));
        }
        if let (Some(a), Some(k)) = (&j.active, host_clue(cues, active_at(j))) {
            if a.clue != k.clue || a.media != k.media {
                return Some(format!("the room's clue {a:?} is not the key's {k:?}"));
            }
            if j.revealed_answer.as_ref().is_some_and(|x| *x != k.answer) {
                return Some(format!("revealedAnswer {:?} but the key says {:?}", j.revealed_answer, k.answer));
            }
        }
    } else if q.step.is_open() {
        return Some("an open Jeopardy board but the GM has no key".into());
    }
    if let Some(e) = teams_error(&j.teams, seats) {
        return Some(e);
    }
    // The reps race only while the clue waits for a buzz: then both are valid.
    let reps = [j.faceoff_gold_seat_id.clone(), j.faceoff_coral_seat_id.clone()];
    let lock = jeopardy_lock(&j.teams, connected, subject_of(j, cues).as_deref());
    if j.phase == Clue && q.step.is_open() {
        if let Some(e) = reps_error(&reps, &j.teams, connected, lock.as_deref()) {
            return Some(format!("Jeopardy reps: {e}"));
        }
    }
    // PR #158: after the buzz, the team that answers next keeps a connected,
    // eligible rep; mid-rebound with nobody eligible left, the clue must already be revealed.
    if let Some((t, answering)) = pending_team(j).filter(|_| q.step.is_open()) {
        let ok = eligible(&j.teams, t, connected, lock.as_deref());
        if answering && ok.is_empty() {
            return Some(format!("{t:?} is still rebounding (rep {:?}) with no connected eligible teammate (connected {connected:?}, locked {lock:?}): the clue must be revealed", reps[ti(t)]));
        }
        match &reps[ti(t)] {
            Some(x) if !ok.contains(x) => {
                return Some(format!("{t:?} answers next with rep {x}, not an eligible teammate (eligible {ok:?}, connected {connected:?}, locked {lock:?})"));
            }
            None if !ok.is_empty() => return Some(format!("{t:?} answers next with no rep although {ok:?} could take it")),
            _ => {}
        }
    }
    None
}

/// What a GM op does to an open Jeopardy board: a double-click acts once, a
/// stale or forged one not at all.
enum JStep {
    Pick(Option<(usize, usize)>),
    Judge(bool),
    Skip,
    Back,
    Swap(FeudTeam),
    Inert,
}

fn first_open(j: &JeopardyPublicState) -> Option<(usize, usize)> {
    j.categories.iter().enumerate().find_map(|(c, col)| col.clues.iter().position(|q| !q.solved).map(|r| (c, r)))
}

fn jeopardy_step(op: SOp, jb: &JeopardyPublicState) -> Option<JStep> {
    Some(match op {
        SOp::JeopardyPick(c, r) => JStep::Pick(Some((c, r))),
        SOp::JeopardyPickOpen => JStep::Pick(first_open(jb)),
        SOp::JeopardyJudge(ok) => JStep::Judge(ok),
        SOp::DoubleClick(Paced::JeopardyJudge) => JStep::Judge(false),
        SOp::JeopardySkip => JStep::Skip,
        SOp::JeopardyBack | SOp::DoubleClick(Paced::JeopardyBack) => JStep::Back,
        SOp::SwapRep(coral) => JStep::Swap(if coral { FeudTeam::Coral } else { FeudTeam::Gold }),
        SOp::DoubleClick(Paced::SwapRep) => JStep::Swap(FeudTeam::Gold),
        SOp::Stale(Paced::JeopardyJudge | Paced::JeopardyBack | Paced::SwapRep) | SOp::RoomForge(..) => JStep::Inert,
        _ => return None,
    })
}

/// Marks square `at` done (won by `winner`).
fn solve(j: &mut JeopardyPublicState, at: Option<(usize, usize)>, winner: Option<FeudTeam>) {
    if let Some(sq) = at.and_then(|(c, r)| j.categories.get_mut(c).and_then(|col| col.clues.get_mut(r))) {
        if !sq.solved {
            j.clues_left -= 1;
        }
        sq.solved = true;
        sq.winner_team = winner;
    }
}

/// SH16 across one op on an open board: the explorer's own model of each
/// command (from the board before it), exact to the field. A buzz lands only
/// from the phone holding a rep slot while the clue waits (that team
/// answers); any other buzz, stale/forged command, or command in the wrong
/// phase changes nothing; any other op leaves the play alone (seat churn may
/// only move the teams and, while the clue waits, the racing reps).
fn jeopardy_transition_error(op: SOp, b: &Before, after: &ShowStateSnapshot, subject: Option<&str>, connected: &BTreeSet<String>) -> Option<String> {
    use JeopardyPhase::*;
    let before = &b.show;
    let (jb, ja) = (jeopardy_of(before)?, jeopardy_of(after)?);
    if round_of(before) != round_of(after) || !before.view.step().is_open() {
        return None;
    }
    tally(&JEOPARDY_OPS);
    let closed = after.view.step().is_reveal();
    if let Some(kind) = buzz_kind(op, before) {
        let seat = b.seat.as_deref();
        let team = seat.and_then(|s| team_of(&jb.teams, s));
        let fresh = !matches!(op, SOp::BuzzRepStale); // PR #158: a buzz tagged with another clue never lands
        let rep = kind == Buzz::Jeopardy && fresh && b.revoked.is_none() && jb.phase == Clue && team.is_some_and(|t| reps_of(before)[ti(t)].as_deref() == seat);
        if rep {
            tally(&JEOPARDY_BUZZES);
            let want = JeopardyPublicState { phase: Answering, buzzed_seat_id: seat.map(String::from), buzzed_team: team, ..jb.clone() };
            return (*ja != want).then(|| format!("the {team:?} rep {seat:?} buzzed on the clue but the board is not exactly {want:?}: {ja:?}"));
        }
        if kind == Buzz::Jeopardy && jb.phase == Clue && seat.is_some() && b.revoked.is_none() {
            tally(&NONREP_REFUSED);
        }
        return (ja != jb).then(|| format!("a buzz from {seat:?} (not a rep, or no clue waiting, or not show-jeopardy-buzz) changed the board: {jb:?} -> {ja:?}"));
    }
    let step = match op {
        SOp::JeopardyPlayerPick(_) if b.revoked.is_none() && b.seat.is_some() && b.seat == jb.picking_seat_id => Some(JStep::Pick(first_open(jb))),
        SOp::JeopardyPlayerPick(_) => Some(JStep::Inert),
        _ => jeopardy_step(op, jb),
    };
    let Some(step) = step else {
        if closed {
            return None; // Next / Reveal end the board: judged at its reveal.
        }
        type Core = (JeopardyPhase, Option<rewind_rumble_server::show::JeopardyActiveClue>, Vec<rewind_rumble_server::show::JeopardyColumn>, FeudTeamScores, Option<String>, Option<FeudTeam>, Vec<FeudTeam>, FeudTeam, Option<JeopardyResult>, Option<String>, usize);
        // PR #158: mid-rebound, a dropped rebound rep hands the answer to a teammate.
        let rebound = jb.phase == Rebound;
        let core = |j: &JeopardyPublicState| -> Core {
            let buzzed = j.buzzed_seat_id.clone().filter(|_| !rebound);
            (j.phase, j.active.clone(), j.categories.clone(), j.team_scores, buzzed, j.buzzed_team, j.tried_teams.clone(), j.picking_team, j.last_result.clone(), j.revealed_answer.clone(), j.clues_left)
        };
        // PR #158: mid-rebound, the expected transition follows the rebounding team's connected eligibility:
        // someone eligible left -> stay in Rebound (a dropped rep hands off); nobody -> reveal, no points.
        let rebound_t = jb.buzzed_team.filter(|_| rebound);
        let still_eligible = rebound_t.map(|t| !eligible(&ja.teams, t, connected, subject).is_empty());
        if still_eligible == Some(true) && ja.phase != Rebound {
            return Some(format!("{op:?}: the rebounding team still has a connected eligible teammate but the board left Rebound: {jb:?} -> {ja:?}"));
        }
        if still_eligible == Some(false) {
            let t = rebound_t?;
            let mut w = jb.clone();
            solve(&mut w, active_at(jb), None);
            w.last_result = Some(JeopardyResult { winner_team: None, seat_id: None, value: jb.active.as_ref().map_or(0, |a| a.value) });
            w.phase = Revealed;
            w.revealed_answer = ja.revealed_answer.clone();
            w.buzzed_seat_id = None;
            w.buzzed_team = None;
            w.teams = ja.teams.clone();
            match t {
                FeudTeam::Gold => w.faceoff_gold_seat_id = None,
                FeudTeam::Coral => w.faceoff_coral_seat_id = None,
            }
            return (*ja != w).then(|| format!("{op:?}: losing the rebound rep must reveal the clue exactly as {w:?}: {ja:?}"));
        }
        let mut expected = jb.clone();
        if jb.phase == Board && !connected.iter().any(|id| team_of(&ja.teams, id) == Some(jb.picking_team)) && !connected.is_empty() {
            expected.picking_team = jb.picking_team.other();
        }
        if core(ja) != core(&expected) {
            return Some(format!("{op:?} moved the Jeopardy play: {jb:?} -> {ja:?}"));
        }
        // Seat churn moves the racing reps (Clue) or the rep of the team that answers next.
        let pending = pending_team(jb).map(|(t, _)| ti(t));
        let (rb, ra) = (reps_of(before), reps_of(after));
        let stray = (0..2).find(|i| rb[*i] != ra[*i] && jb.phase != Clue && pending != Some(*i));
        return stray.map(|i| format!("{op:?} moved rep slot {i} outside the clue's race (answering next: {pending:?}): {rb:?} -> {ra:?}"));
    };
    let at = active_at(jb);
    let value = jb.active.as_ref().map_or(0, |a| a.value);
    let mut w = jb.clone();
    let over = |w: &mut JeopardyPublicState, winner: Option<FeudTeam>, seat: Option<String>| {
        solve(w, at, winner);
        w.last_result = Some(JeopardyResult { winner_team: winner, seat_id: seat, value });
        w.phase = Revealed;
        w.revealed_answer = ja.revealed_answer.clone(); // (the shape checks it against the key)
    };
    match step {
        JStep::Pick(Some((c, r))) if jb.phase == Board && jb.categories.get(c).and_then(|col| col.clues.get(r)).is_some_and(|q| !q.solved) => {
            tally(&JEOPARDY_PICKS);
            if matches!(op, SOp::JeopardyPlayerPick(_)) {
                tally(&PLAYER_PICKS);
            }
            let fresh = ja.phase == Clue && active_at(ja) == Some((c, r)) && ja.buzzed_seat_id.is_none() && ja.tried_teams.is_empty();
            let kept = ja.categories == jb.categories && ja.team_scores == jb.team_scores && ja.last_result == jb.last_result && ja.picking_team == jb.picking_team;
            return (!(fresh && kept)).then(|| format!("picking open square ({c},{r}) gave {ja:?}"));
        }
        JStep::Judge(true) if matches!(jb.phase, Answering | Rebound) => {
            let t = jb.buzzed_team?;
            tally(&JEOPARDY_CORRECT);
            over(&mut w, Some(t), jb.buzzed_seat_id.clone());
            match t {
                FeudTeam::Gold => w.team_scores.gold += i64::from(value),
                FeudTeam::Coral => w.team_scores.coral += i64::from(value),
            }
            w.picking_team = t;
        }
        JStep::Judge(false) if matches!(jb.phase, Answering | Rebound) => {
            let t = jb.buzzed_team?;
            if !w.tried_teams.contains(&t) {
                w.tried_teams.push(t);
                w.tried_teams.sort();
            }
            match reps_of(before)[ti(t.other())].clone() {
                Some(rep) if jb.phase == Answering && !jb.tried_teams.contains(&t.other()) => {
                    tally(&JEOPARDY_REBOUNDS);
                    w.phase = Rebound;
                    w.buzzed_seat_id = Some(rep);
                    w.buzzed_team = Some(t.other());
                }
                _ => over(&mut w, None, None),
            }
        }
        JStep::Skip if matches!(jb.phase, Clue | Answering | Rebound) => over(&mut w, None, None),
        JStep::Back if jb.phase == Revealed => {
            if jb.clues_left == 0 {
                tally(&JEOPARDY_FINISHED);
                return (!(closed && ja.phase == Done)).then(|| format!("Back to Board after the last clue did not end the board: {:?} at {:?}", ja.phase, after.view.step()));
            }
            w.phase = Board;
            if jb.last_result.as_ref().is_some_and(|r| r.winner_team.is_none()) {
                w.picking_team = w.picking_team.other();
            }
            if !connected.is_empty() && !connected.iter().any(|id| team_of(&ja.teams, id) == Some(w.picking_team)) {
                w.picking_team = w.picking_team.other();
            }
            w.picking_seat_id = ja.picking_seat_id.clone(); // membership checked by jeopardy_shape_error
            w.active = None;
            w.buzzed_seat_id = None;
            w.buzzed_team = None;
            w.tried_teams.clear();
            w.faceoff_gold_seat_id = None;
            w.faceoff_coral_seat_id = None;
            w.revealed_answer = None;
        }
        JStep::Swap(t) if jb.phase == Clue => {
            if let Some(e) = swap_error(t, &jb.teams, &reps_of(before), &reps_of(after), &b.connected, subject) {
                return Some(format!("Jeopardy {e}"));
            }
            (w.faceoff_gold_seat_id, w.faceoff_coral_seat_id) = (ja.faceoff_gold_seat_id.clone(), ja.faceoff_coral_seat_id.clone());
        }
        // Inert, or the command does not apply in this phase: nothing moves.
        _ => {}
    }
    (*ja != w).then(|| format!("{op:?} in phase {:?}: want {w:?}, got {ja:?}", jb.phase))
}

/// SH16 at the board's reveal: each player gets what the explorer's ledger
/// credited them as their team won clues (PR #164: not whoever is on the
/// team now) on the first reveal this run (explorer's own scored set); a
/// replay pays nothing and says `alreadyScored`.
fn jeopardy_reveal_error(j: &JeopardyPublicState, rd: Option<&RevealData>, replay: bool, ledger: &Ledger) -> Option<String> {
    let Some(rd) = rd else { return Some("the Jeopardy reveal carries no revealData".into()) };
    let want: BTreeMap<String, i64> = if replay { BTreeMap::new() } else { ledger.owed(None, 1) };
    (rd.already_scored != replay || rd.points != want).then(|| {
        format!("Jeopardy reveal (replay={replay}) paid {:?} alreadyScored={}, want {want:?} (team totals {:?}, credits {ledger:?})", rd.points, rd.already_scored, j.team_scores)
    })
}

/// Strict allowlists for every `jeopardy` object a room-visible frame carries.
const JEOPARDY_KEYS: [&str; 16] = [
    "nominatorName",
    "phase", "categories", "pickingTeam", "pickingSeatId", "active", "faceoffGoldSeatId", "faceoffCoralSeatId", "buzzedSeatId", "buzzedTeam", "triedTeams", "revealedAnswer", "lastResult", "cluesLeft", "teams", "teamScores",
];
const JEOPARDY_NESTED: [&str; 6] = ["categories", "active", "triedTeams", "lastResult", "teams", "teamScores"];
/// GM-only Jeopardy keys: never in a room-visible frame.
const JEOPARDY_SECRETS: [&str; 5] = ["jeopardyBoard", "subjectSeatId", "subjectName", "activeCategory", "activeRow"];

fn jeopardy_objs<'a>(v: &'a Value, path: &str, out: &mut Vec<(String, &'a Value)>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                let here = format!("{path}/{k}");
                if k == "jeopardy" && x.is_object() {
                    out.push((here.clone(), x));
                }
                jeopardy_objs(x, &here, out);
            }
        }
        Value::Array(a) => a.iter().enumerate().for_each(|(i, x)| jeopardy_objs(x, &format!("{path}/{i}"), out)),
        _ => {}
    }
}

fn strings_in<'a>(v: &'a Value, out: &mut Vec<&'a str>) {
    match v {
        Value::String(s) => out.push(s),
        Value::Object(m) => m.values().for_each(|x| strings_in(x, out)),
        Value::Array(a) => a.iter().for_each(|x| strings_in(x, out)),
        _ => {}
    }
}

/// SH3 (DER-77) on one room-visible frame: no GM-only Jeopardy key, no
/// `answer` field (except the answering phone's own `show-answer-accepted`
/// ack), the strict board shape, `revealedAnswer` only once its clue is over,
/// and no answer of a square still open (`secret`, from the GM's key)
/// anywhere in a board.
pub fn jeopardy_leak(frame: &Value, secret: &[String]) -> Option<String> {
    if let Some(k) = JEOPARDY_SECRETS.iter().find(|k| has_key(frame, k)) {
        return Some(format!("`{k}` (GM-only Jeopardy key) is in a room-visible frame"));
    }
    if frame["type"] != "show-answer-accepted" && has_key(frame, "answer") {
        return Some("an `answer` field is in a room-visible frame".into());
    }
    let mut boards = Vec::new();
    jeopardy_objs(frame, "", &mut boards);
    for (at, j) in boards {
        let shape = strict_keys(j, &at, &JEOPARDY_KEYS, &JEOPARDY_NESTED)
            .or_else(|| {
                let cols = j["categories"].as_array()?;
                cols.iter().enumerate().find_map(|(c, col)| {
                    strict_keys(col, &format!("{at}/categories/{c}"), &["title", "clues"], &["clues"]).or_else(|| {
                        let clues = col["clues"].as_array()?;
                        clues.iter().enumerate().find_map(|(r, q)| strict_keys(q, &format!("{at}/categories/{c}/clues/{r}"), &["value", "solved", "winnerTeam"], &[]))
                    })
                })
            })
            .or_else(|| j.get("active").and_then(|a| strict_keys(a, &format!("{at}/active"), &["category", "row", "categoryTitle", "value", "clue", "media", "clueSeq"], &["media"])))
            .or_else(|| j.get("lastResult").and_then(|x| strict_keys(x, &format!("{at}/lastResult"), &["winnerTeam", "seatId", "value"], &[])));
        if let Some(e) = shape {
            return Some(format!("Jeopardy board: {e}"));
        }
        if j.get("nominatorName").is_some() && j["phase"] != "revealed" {
            return Some(format!("nominator exposed in phase {}", j["phase"]));
        }
        if j.get("revealedAnswer").is_some() && j["phase"] != "revealed" {
            return Some(format!("`{at}/revealedAnswer` is public in phase {}", j["phase"]));
        }
        let mut strings = Vec::new();
        strings_in(j, &mut strings);
        for ans in secret {
            if strings.iter().any(|s| *s == ans || (ans.chars().count() >= 8 && s.contains(ans.as_str()))) {
                return Some(format!("the answer {ans:?} of a square still open is in `{at}`"));
            }
        }
    }
    None
}

/// The answers of the squares still open (minus any text a finished square shares).
fn open_answers(cues: &HostCues) -> Vec<String> {
    let Some(h) = cues.jeopardy_board.as_ref() else { return vec![] };
    let clues = h.categories.iter().flat_map(|c| &c.clues);
    let done: BTreeSet<&str> = clues.clone().filter(|q| q.solved).map(|q| q.answer.as_str()).collect();
    clues.filter(|q| !q.solved && !done.contains(q.answer.as_str())).map(|q| q.answer.clone()).collect()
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
/// DER-110: a round names its Act 3 phase (`phase`, `phaseOpens`); DER-109:
/// a survey-results round says how many answered (`surveyRespondents`), never who,
/// and while someone sits it out, how many have answered (`answeredCount`), not who.
const OPEN_SHOW_KEYS: [&str; 11] = ["version", "scores", "phase", "step", "roundIndex", "totalRounds", "prompt", "answeredSeatIds", "answeredCount", "roundTimer", "autoAdvance"];
const OPEN_PROMPT_KEYS: [&str; 10] = ["roundId", "kind", "title", "body", "choices", "allowText", "quote", "phase", "phaseOpens", "surveyRespondents"];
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
        // Every recorded pick counts, a departed seat's too: the split shows each ballot it pays.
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
                AnswerView::Date { day_of_year } => RevealSeatPick::Date { day_of_year: *day_of_year },
                AnswerView::Text { .. } => RevealSeatPick::Text,
            };
            (a.seat_id.clone(), pick)
        })
        .collect();
    (*picks != want).then(|| format!("seat picks {picks:?} but the recorded answers were {want:?}"))
}

/// SH13: which squad a press op names, against the board it saw.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PressKind {
    /// The seat's own squad, its current attempt, this visit.
    Valid,
    Release,
    /// A squad the seat is not in (or one that does not exist).
    Foreign,
    /// The seat's own squad, but another attempt.
    StaleAttempt,
    /// The seat's own squad and attempt, but the previous visit.
    StaleVisit,
}

/// SH13: one press op as it was sent.
#[derive(Clone, Debug)]
pub struct Press {
    pub kind: PressKind,
    /// The seat the sending socket held (`None`: unseated, closed or revoked).
    pub seat: Option<String>,
    /// The squad the frame names, as the board showed it before the op.
    pub squad: Option<CoopSquad>,
    pub frame: Value,
}

/// The frame a press op on its socket sends (`None`: not a press op). The
/// phone names the squad it is in (else the first one) with the attempt and
/// visit the board shows; the inert variants bend exactly one of those.
async fn press_for(state: &AppState, r: &Run, op: SOp) -> Option<Press> {
    let (c, kind) = match op {
        SOp::Coop(c) => (c, PressKind::Valid),
        SOp::CoopRelease(c) => (c, PressKind::Release),
        SOp::CoopForeign(c) => (c, PressKind::Foreign),
        SOp::CoopStaleAttempt(c) => (c, PressKind::StaleAttempt),
        SOp::CoopMisnamed(c) => (c, PressKind::StaleVisit),
        _ => return None,
    };
    let seat = lobby::ownership(state).await.conns.into_iter().find(|(id, _)| *id == r.ids[c]).and_then(|(_, s)| s);
    let cs = coop_of_snap(&lobby::snapshot(state).await.show_state);
    let visit = cs.as_ref().map_or(0, |cs| cs.mission_visit);
    let squads = cs.map(|cs| cs.squads).unwrap_or_default();
    let in_it = |q: &CoopSquad| seat.as_ref().is_some_and(|s| q.members.iter().any(|m| &m.seat_id == s));
    let mine = squads.iter().find(|q| in_it(q)).or(squads.first()).cloned();
    let (squad, id, attempt, visit) = match kind {
        PressKind::Foreign => match squads.iter().find(|q| !in_it(q)) {
            Some(q) => (Some(q.clone()), q.id.clone(), q.attempt, visit),
            None => (None, mine.as_ref().map_or_else(|| "q0".into(), |q| format!("{}x", q.id)), mine.as_ref().map_or(1, |q| q.attempt), visit),
        },
        _ => {
            let a = mine.as_ref().map_or(1, |q| q.attempt);
            let attempt = match kind {
                PressKind::StaleAttempt if a > 1 => a - 1,
                PressKind::StaleAttempt => a + 1,
                _ => a,
            };
            let visit = if kind == PressKind::StaleVisit { visit.saturating_sub(1) } else { visit };
            (mine.clone(), mine.as_ref().map_or_else(|| "q0".into(), |q| q.id.clone()), attempt, visit)
        }
    };
    let frame = json!({"type": "show-coop-input", "stage": "switchboard", "controlId": id, "value": kind != PressKind::Release, "missionVisit": visit, "attempt": attempt});
    Some(Press { kind, seat, squad, frame })
}

/// SH13: the explorer's own record of one attempt: its first action (on the
/// model clock) and the window that action fixed.
#[derive(Clone, Copy, Debug)]
pub struct Attempt {
    pub first_at: i64,
    pub window: u64,
}

/// SH13: what the sync checker knows about the op.
pub struct SyncCtx<'a> {
    /// The model clock after the op.
    pub clock: i64,
    /// The press the op sent, if it was one.
    pub press: Option<&'a Press>,
    /// The clock moved during the op.
    pub ticks: bool,
    /// The show is Cozy (the long window for everyone).
    pub cozy: bool,
    /// The seats the explorer saw switch to Simple Mode (never cleared).
    pub simple: &'a BTreeSet<String>,
}

/// SH13 (#112): every squad on the board `ca` against the same visit's board
/// before the op (`cb`, `None` on the first look at a visit) and the
/// explorer's own attempt records. See the module docs.
pub fn sync_error(attempts: &mut BTreeMap<(String, u32), Attempt>, cb: Option<&CoopState>, ca: &CoopState, x: &SyncCtx) -> Option<String> {
    use SquadPhase::{Open, Sputter, Success};
    let expect = |q: &CoopSquad| match x.cozy || q.members.iter().any(|m| x.simple.contains(&m.seat_id)) {
        true => SYNC_WINDOW_COZY_MS,
        false => SYNC_WINDOW_FULL_MS,
    };
    let pressed = |q: &CoopSquad| x.press.filter(|p| p.kind == PressKind::Valid && p.squad.as_ref().is_some_and(|s| s.id == q.id)).and_then(|p| p.seat.clone());
    let (mut successes, mut sputters) = (0u32, 0u32);
    for q in &ca.squads {
        let acted: BTreeSet<&str> = q.members.iter().filter(|m| m.acted).map(|m| m.seat_id.as_str()).collect();
        let tag = format!("squad {} attempt {} ({:?}, acted {acted:?}, clock {})", q.id, q.attempt, q.phase, x.clock);
        if q.window_ms != SYNC_WINDOW_FULL_MS && q.window_ms != SYNC_WINDOW_COZY_MS {
            return Some(format!("{tag}: window {}ms is neither Full nor Cozy", q.window_ms));
        }
        let key = (q.id.clone(), q.attempt);
        let rec = attempts.get(&key).copied();
        // Against the same squad before the op.
        let mut newly = None;
        match cb.and_then(|cb| cb.squads.iter().find(|o| o.id == q.id)) {
            None => {
                if q.phase != Open || q.attempt != 1 || !acted.is_empty() {
                    return Some(format!("{tag}: a squad must be dealt fresh (open, attempt 1, nobody acted)"));
                }
            }
            Some(o) if o.attempt != q.attempt => {
                let retry = q.attempt == o.attempt + 1 && o.phase == Sputter && x.ticks && q.phase == Open && acted.is_empty();
                if !retry {
                    return Some(format!("{tag}: attempt {} -> {} is not a fresh retry after a sputter on the clock", o.attempt, q.attempt));
                }
            }
            Some(o) => {
                let had: BTreeSet<&str> = o.members.iter().filter(|m| m.acted).map(|m| m.seat_id.as_str()).collect();
                let released = x.press.and_then(|p| released_holder(p, o));
                if had.difference(&acted).any(|id| Some(*id) != released) {
                    return Some(format!("{tag}: an action was taken back within the attempt ({had:?} -> {acted:?})"));
                }
                let by = pressed(q);
                if let Some(extra) = acted.difference(&had).find(|s| Some(**s) != by.as_deref()) {
                    return Some(format!("{tag}: {extra} acted without pressing for this squad"));
                }
                match (o.phase, q.phase) {
                    (Open, Open) | (Sputter, Sputter) | (Success, Success) => {}
                    (Open, Sputter) if x.ticks => newly = Some(Sputter),
                    (Open, Sputter) => return Some(format!("{tag}: sputtered without the clock moving (an action or a seat change charged a miss)")),
                    (Open, Success) if by.is_some() => newly = Some(Success),
                    (a, b) => return Some(format!("{tag}: {a:?} -> {b:?} within one attempt")),
                }
            }
        }
        if q.order_kind != OrderKind::AllHands {
            if q.window_left_ms.is_some() || q.phase == Sputter { return Some(format!("{tag}: timed a non-sync order")); }
            if newly == Some(Success) {
                if acted.len() != q.members.len() { return Some(format!("{tag}: incomplete order")); }
                successes += 1;
            }
            continue;
        }
        match q.phase {
            Open if acted.is_empty() => {
                if q.window_ms != expect(q) || q.window_left_ms.is_some() {
                    return Some(format!("{tag}: an idle squad shows window {}ms / left {:?}, want {}ms (cozy {}, simple {:?})", q.window_ms, q.window_left_ms, expect(q), x.cozy, x.simple));
                }
            }
            Open => {
                let rec = match rec {
                    Some(rec) => rec,
                    None => {
                        let by = pressed(q);
                        if by.is_none() || acted.len() != 1 || !acted.contains(by.as_deref().unwrap_or_default()) || q.window_ms != expect(q) {
                            return Some(format!("{tag}: the attempt's first action did not come from one press with the window it should get ({}ms, want {}ms)", q.window_ms, expect(q)));
                        }
                        let rec = Attempt { first_at: x.clock, window: q.window_ms };
                        if rec.window == SYNC_WINDOW_COZY_MS && !x.cozy {
                            tally(&SYNC_SIMPLE_WINDOWS);
                        }
                        attempts.insert(key, rec);
                        rec
                    }
                };
                let deadline = rec.first_at + rec.window as i64;
                if q.window_ms != rec.window {
                    return Some(format!("{tag}: the window moved mid-attempt {}ms -> {}ms", rec.window, q.window_ms));
                }
                if ca.tank != TankState::Full && x.clock > deadline {
                    return Some(format!("{tag}: the attempt outlived its window (first action at {}, deadline {deadline}): no tick closed it", rec.first_at));
                }
                let left = u64::try_from(deadline - x.clock).unwrap_or(0);
                if q.window_left_ms != Some(left) {
                    return Some(format!("{tag}: windowLeftMs {:?}, want {left}", q.window_left_ms));
                }
            }
            Sputter | Success if q.window_left_ms.is_some() => return Some(format!("{tag}: a finished attempt still shows windowLeftMs {:?}", q.window_left_ms)),
            Sputter => {
                if newly == Some(Sputter) {
                    let Some(rec) = rec else { return Some(format!("{tag}: sputtered with no action on record")) };
                    let deadline = rec.first_at + rec.window as i64;
                    if x.clock <= deadline {
                        return Some(format!("{tag}: sputtered at {} inside its window (first action at {}, deadline {deadline})", x.clock, rec.first_at));
                    }
                    if x.clock == deadline + 1 {
                        tally(&SYNC_EDGE_SPUTTERS);
                    }
                    sputters += 1;
                }
            }
            Success => {
                if newly == Some(Success) {
                    if acted.len() != q.members.len() {
                        return Some(format!("{tag}: a success before every member acted"));
                    }
                    let rec = match rec {
                        Some(rec) => rec,
                        None if q.members.len() == 1 => Attempt { first_at: x.clock, window: expect(q) },
                        None => return Some(format!("{tag}: a squad of {} succeeded with no first action on record", q.members.len())),
                    };
                    let spread = x.clock - rec.first_at;
                    if spread > rec.window as i64 {
                        return Some(format!("{tag}: succeeded {spread}ms after its first action (window {}ms)", rec.window));
                    }
                    if spread == rec.window as i64 {
                        tally(&SYNC_EDGE_ACCEPTS);
                    }
                    if q.attempt > 1 {
                        tally(&SYNC_RETRY_SUCCESSES);
                    }
                    successes += 1;
                }
            }
        }
    }
    tally_n(&SYNC_SUCCESSES, successes as usize);
    tally_n(&SYNC_SPUTTERS, sputters as usize);
    let cb = cb?;
    let (done, missed) = (i64::from(ca.tasks_done) - i64::from(cb.tasks_done), i64::from(ca.tasks_missed) - i64::from(cb.tasks_missed));
    (done != i64::from(successes) || missed != i64::from(sputters)).then(|| {
        format!(
            "tasksDone/tasksMissed moved by {done}/{missed} but the board shows {successes} new success(es) / {sputters} new sputter(s) (a dissolved squad charged, or a miss hidden): {}/{} -> {}/{}",
            cb.tasks_done, cb.tasks_missed, ca.tasks_done, ca.tasks_missed
        )
    })
}

/// Only a held safety pad on this live attempt can go back to waiting.
fn released_holder<'a>(press: &'a Press, order: &CoopSquad) -> Option<&'a str> {
    let seat = press.seat.as_deref()?;
    let sent = press.squad.as_ref()?;
    (press.kind == PressKind::Release && order.order_kind == OrderKind::HoldUnlock
        && order.phase == SquadPhase::Open && sent.id == order.id && sent.attempt == order.attempt
        && order.members.iter().any(|m| m.seat_id == seat && m.holder && m.acted))
        .then_some(seat)
}

/// SH13 (#112): a valid press (a member's first, on its squad's open
/// attempt, before the tank is full) always lands; any other press (a
/// second tap, another squad, attempt or visit, an unseated phone) changes
/// nothing at all. `cb`/`ca`: the same visit's board before and after.
pub fn press_error(p: &Press, cb: &CoopState, ca: &CoopState) -> Option<String> {
    let live = cb.squads.iter().find(|o| p.squad.as_ref().is_some_and(|q| q.id == o.id));
    if let Some(seat) = live.and_then(|q| released_holder(p, q)).filter(|_| cb.tank != TankState::Full) {
        let mut expected = cb.clone();
        let order = &mut expected.squads[0];
        order.holding_lost = true;
        for part in &mut order.members {
            if part.seat_id == seat { part.acted = false; }
        }
        return (ca != &expected).then(|| format!("SH13: {seat} releasing must pause only their hold"));
    }
    let should = match (p.kind, &p.seat, live) {
        (PressKind::Valid, Some(seat), Some(o)) => cb.tank != TankState::Full && o.phase == SquadPhase::Open && o.members.iter().any(|m| &m.seat_id == seat && !m.acted && match o.order_kind {
            OrderKind::Sequence => o.members.iter().find(|p| !p.acted) == Some(m),
            OrderKind::HoldUnlock => m.holder || o.members.iter().all(|p| !p.holder || p.acted),
            OrderKind::AllHands => true,
        }),
        _ => false,
    };
    if let (true, Some(seat), Some(o)) = (should, &p.seat, live) {
        let landed = ca.squads.iter().find(|x| x.id == o.id).is_some_and(|x| x.phase == SquadPhase::Success || (x.attempt == o.attempt && x.members.iter().any(|m| &m.seat_id == seat && m.acted)));
        return (!landed).then(|| format!("{seat}'s press for squad {} attempt {} (open, not yet acted) did not land: {:?}", o.id, o.attempt, ca.squads.iter().find(|x| x.id == o.id)));
    }
    tally(&SYNC_INERT_PRESSES);
    (ca != cb).then(|| format!("a press that cannot count ({:?} from {:?}, naming {}) changed the board", p.kind, p.seat, p.frame["controlId"]))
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
    /// SH13: the press the op sends, if it is one.
    press: Option<Press>,
    /// The seat the op's socket holds (live sockets only).
    seat: Option<String>,
    /// SH14: the model clock before `op`.
    clock: i64,
    /// DER-77: the seats with a live phone before `op`.
    connected: BTreeSet<String>,
    /// SH17: the GM's Finish the Sentence tally before `op`.
    sentence_board: Option<SentenceHostBoard>,
    /// DER-109: the seats the open survey-results round is about, before `op`.
    sitting_out: Vec<String>,
}

async fn before_op(state: &AppState, r: &Run, op: SOp) -> Before {
    let show = lobby::snapshot(state).await.show_state;
    let conn = room_target(state, r, op).await;
    let revoked = match conn {
        Some(c) if r.rx[c].is_some() && !live_conn(state, r.ids[c]).await => Some(world_print(state).await),
        _ => None,
    };
    let cues = lobby::host_cues(state).await;
    let (recorded, sentence_board, sitting_out) = (cues.live_answers, cues.sentence_board, cues.sitting_out);
    let leaving = match op {
        SOp::CloseRaced(c, _) if r.rx[c].is_some() => lobby::ownership(state).await.conns.into_iter().find(|(id, _)| *id == r.ids[c]).and_then(|(_, seat)| seat),
        _ => None,
    };
    let seat = match conn {
        Some(c) => lobby::ownership(state).await.conns.into_iter().find(|(id, _)| *id == r.ids[c]).and_then(|(_, s)| s),
        None => None,
    };
    let press = press_for(state, r, op).await;
    let connected = lobby::ownership(state).await.seats.into_iter().filter_map(|(s, c)| c.map(|_| s)).collect();
    Before { show, recorded, revoked, leaving, press, seat, clock: r.clock, connected, sentence_board, sitting_out }
}

async fn check(state: &AppState, r: &mut Run, op: SOp, b: &Before) -> Vec<(&'static str, String)> {
    let mut v = Vec::new();
    // SH3: a frame an op sent before its own reveal (an older show version, e.g. the room snapshot of a guest whose
    // grace ran out on the same clock jump that walks a Goal Bingo row) is checked against the cells shown then.
    let revealed_before = r.model.revealed.clone();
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
        r.credits.clear();
        r.picks.clear();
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
            // DER-111: a goal-walk step is the server's own stamp of the row it named
            // (SH10 checks it revealed exactly that row).
            if let (SOp::Tick(_), Some(w), Some((bcard, _))) = (op, before.goal_walk, spotlight_card(before)) {
                if !boundary && after.version == before.version + 1 {
                    r.model.revealed.entry(bcard).or_default().extend((w.next_row * 5..(w.next_row + 1) * 5).filter(|i| *i < cells));
                }
            }
        }
    }

    // SH18: the Act 5 per-card loop (guess before card, owner sits out).
    let (bf, af) = (card_frame(before), card_frame(&after));
    if af.counted.iter().any(|c| !r.model.guessed.contains(c)) {
        tally(&FINALE_SPENT_GUESSES);
    }
    let skip = matches!(op, SOp::Skip | SOp::DoubleClick(Paced::Skip));
    if let Some(e) = card_loop_error((matches!(op, SOp::Next), skip), &bf, &af, &mut r.model.guessed, &mut r.model.spoiled) {
        v.push(("SH18", e));
    }
    if !boundary && spotlight_card(before).is_some() && matches!(op, SOp::BingoNext | SOp::BingoSelectB) {
        tally(&CARD_SWITCHES);
        // Toward an unplayed card: the switch opened that card's Goal Count Guess.
        let landed = card_frame(&after);
        if landed.guess_subject.is_some() && !landed.guess_revealed {
            tally(&CARD_SWITCHES_UNPLAYED);
        }
    }

    // SH1
    if let Some(e) = shape_error(&after) {
        v.push(("SH1", e));
    }
    // DER-77: the lobby's seats now, and who has a live phone.
    let own = lobby::ownership(state).await;
    r.guests.extend(own.seats.iter().filter(|(s, _)| s.starts_with("guest-")).map(|(s, _)| s.clone()));
    let seats: BTreeSet<String> = own.seats.iter().map(|(s, _)| s.clone()).collect();
    let connected: BTreeSet<String> = own.seats.iter().filter(|(_, c)| c.is_some()).map(|(s, _)| s.clone()).collect();
    // SH15: Family Feud boards. (DER-77: a board's author may buzz only while
    // alone in the room: the explorer saw one connected seat before the buzz.)
    if let (Some(Buzz::Feud), Some(seat), Some(vb)) = (buzz_kind(op, before), &b.seat, board_of(before)) {
        if vb.author_seat_id.as_ref() == Some(seat) && b.connected.len() <= 1 {
            r.solo_author_rounds.extend(round_of(before));
        }
    }
    if let Some(e) = board_shape_error(&after, &seats, &connected, &r.solo_author_rounds) {
        v.push(("SH15", e));
    }
    if let Some(e) = board_transition_error(op, b, &after) {
        v.push(("SH15", e));
    }
    // SH16: Personal Jeopardy.
    if let Some(j) = jeopardy_of(&after) {
        if j.phase == JeopardyPhase::Done {
            r.picks.clear();
        }
        if j.phase == JeopardyPhase::Clue {
            if let Some(id) = jeopardy_of(before).and_then(|prev| prev.picking_seat_id.as_ref()) {
                *r.picks.entry(id.clone()).or_default() += 1;
            }
        }
        if let Some(id) = &j.picking_seat_id {
            let winner = j.last_result.as_ref().and_then(|result| result.seat_id.as_ref());
            let priority = |seat: &String| (r.picks.get(seat).copied().unwrap_or(0), Some(seat) != winner);
            if connected.iter().any(|seat| team_of(&j.teams, seat) == Some(j.picking_team) && priority(seat) < priority(id)) {
                v.push(("SH16", format!("picker {id} bypassed an eligible teammate: picks {:?}, winner {winner:?}", r.picks)));
            }
        }
    }
    if let Some(e) = jeopardy_shape_error(&after, &cues, &seats, &connected) {
        v.push(("SH16", e));
    }
    // PR #158: the subject is locked (and told) only while a connected teammate can take their team's buzzer.
    let subject = jeopardy_of(&after).and_then(|j| jeopardy_lock(&j.teams, &connected, subject_of(j, &cues).as_deref()));
    if let Some(e) = jeopardy_transition_error(op, b, &after, subject.as_deref(), &connected) {
        v.push(("SH16", e));
    }
    // PR #164 round 4: a control tap, buzz or re-open while the board holds a pot.
    if matches!(op, SOp::FeudControl(_) | SOp::FeudReopen | SOp::FeudBuzz(_))
        && board_of(before).is_some_and(|vb| vb.round_bank > 0 && before.view.step().is_open())
        && board_of(&after).is_some_and(|va| va.control_team != board_of(before).and_then(|vb| vb.control_team))
    {
        tally(&BOARD_CONTROL_OVER_POT);
    }
    // PR #164 round 4: a guest whose seat expired (grace past) is replaced by a
    // newly seated guest while an unpaid ledger still names the expired one.
    let gone: Vec<String> = r.seated.difference(&seats).filter(|s| s.starts_with("guest-")).cloned().collect();
    if op.ticks() {
        r.expired.extend(gone);
    }
    if matches!(op, SOp::JoinGuest(_))
        && seats.iter().any(|s| s.starts_with("guest-") && !r.seated.contains(s))
        && r.credits.values().any(|l| !l.paid && l.entries.iter().any(|e| e.2.iter().any(|p| r.expired.contains(p) && !seats.contains(p))))
    {
        tally(&GRACE_REPLACEMENTS);
    }
    r.seated = seats.clone();
    // PR #164: who earned each unfinished board's points, as they were earned.
    if let Some(e) = book_credits(&mut r.credits, before, &after) {
        v.push((if board_of(&after).is_some() { "SH15" } else { "SH16" }, e));
    }
    if let (Some(jb), Some(ja)) = (jeopardy_of(before).filter(|_| before.view.step().is_open()), jeopardy_of(&after)) {
        if round_of(before) == round_of(&after) && after.view.step().is_reveal() {
            let key = format!("jeopardy:{}", after.view.quiz().and_then(|q| q.prompt.as_ref()).map_or("", |p| p.title.as_str()));
            let replay = r.scored_rounds.contains(&key);
            let banked = ja.team_scores.gold > 0 || ja.team_scores.coral > 0;
            tally(if replay { &JEOPARDY_REPLAYS } else { &JEOPARDY_REVEALS });
            if replay && banked {
                tally(&JEOPARDY_BANKED_REPLAYS);
            }
            if ja.team_scores != jb.team_scores {
                v.push(("SH16", format!("ending the board moved the team totals {:?} -> {:?}", jb.team_scores, ja.team_scores)));
            }
            let l = r.credits.entry(format!("jeopardy:{}", base_of(&round_of(&after).unwrap_or_default()))).or_default();
            let on_screen: BTreeSet<String> = [FeudTeam::Gold, FeudTeam::Coral].into_iter().filter(|t| l.totals()[ti(*t)] > 0).flat_map(|t| members(&ja.teams, t)).collect();
            if !replay && l.owed(None, 1).into_keys().collect::<BTreeSet<_>>() != on_screen {
                tally(&CHURNED_PAYOUTS);
            }
            if let Some(e) = jeopardy_reveal_error(ja, after.view.quiz().and_then(|q| q.reveal_data.as_ref()), replay, l) {
                v.push(("SH16", e));
            }
            l.paid = true;
            r.scored_rounds.insert(key);
        }
    }
    // SH17: Finish the Sentence.
    let sent = match op {
        SOp::SentenceSubmit(c) => Some(submit_text(c, r.ids[c], before.version)),
        _ => None,
    };
    if let Some(e) = sentence_transition_error(op, b, &after, cues.sentence_board.as_ref(), sent.as_deref()) {
        v.push(("SH17", e));
    }
    let rid = round_of(&after).filter(|_| sentence_of(&after).is_some() && after.view.step().is_open());
    let mut seen = match (&r.sentence_seen, &rid) {
        (Some((sr, set)), Some(id)) if sr == id => set.clone(),
        _ => BTreeSet::new(),
    };
    if let Some(e) = sentence_room_error(b, &after, &connected, &seen) {
        v.push(("SH17", e));
    }
    // The server adds every connected seat to the round while its beat is
    // unarmed (and on the op that arms it); an armed beat adds none.
    let armed_through = sentence_of(before).is_some_and(|s| s.all_in) && sentence_of(&after).is_some_and(|s| s.all_in) && round_of(before) == round_of(&after);
    if !armed_through {
        seen.extend(connected.iter().cloned());
    }
    r.sentence_seen = rid.map(|id| (id, seen));
    if let (Some(_), Some(pa), Some(sb)) = (sentence_of(before).filter(|_| before.view.step().is_open()), sentence_of(&after), &b.sentence_board) {
        if round_of(before) == round_of(&after) && after.view.step().is_reveal() {
            let key = format!("sentence:{}", after.view.quiz().and_then(|q| q.prompt.as_ref()).map_or("", |p| p.title.as_str()));
            let replay = r.scored_rounds.contains(&key);
            if after.view.quiz().and_then(|q| q.prompt.as_ref()).is_some_and(|p| p.kind == RoundKind::OpenWall) && op.ticks() {
                tally(&WALL_AUTO_REVEALS);
            }
            tally(if replay { &SENTENCE_REPLAYS } else { &SENTENCE_REVEALS });
            match after.view.quiz().and_then(|q| q.reveal_data.as_ref()) {
                Some(rd) => {
                    if let Some(e) = sentence_reveal_error(sb, pa, rd, replay) {
                        v.push(("SH17", e));
                    }
                }
                None => v.push(("SH17", "a revealed Finish the Sentence round has no revealData".into())),
            }
            r.scored_rounds.insert(key);
        }
    }
    // Check both boundaries, even when an early tick has already cleared the beat.
    let ballot = sentence_of(&after).filter(|_| after.view.step().is_open());
    let beat = ballot.filter(|s| s.all_in).and_then(|s| Some((round_of(&after)?, s.stage)));
    let same = matches!((&beat, &r.sentence_armed),
        (Some((id, stage)), Some((old, prev, _))) if id == old && stage == prev);
    if let Some((_, stage, due)) = &r.sentence_armed {
        if op.ticks() && same != (r.clock < *due) {
            v.push(("SH17", format!("{stage:?} beat due {due}, clock {}, still armed={same}", r.clock)));
        }
    }
    if !ballot.is_some_and(|s| s.stage == SentenceStage::Voting) {
        r.voting_since = None;
    } else if round_of(before) != round_of(&after) || r.voting_since.is_none() {
        r.voting_since = Some(r.clock);
    }
    if !same {
        r.sentence_armed = beat.map(|(id, stage)| {
            let due = r.clock + TimerConfig::default().all_in_delay_ms as i64;
            let pages = r.voting_since.and_then(|start| pages_shown_at(ballot.unwrap(), start));
            (id, stage, pages.map_or(due, |at| at.max(due)))
        });
    }
    if let (Some(_), Some(va)) = (board_of(before).filter(|_| before.view.step().is_open()), board_of(&after)) {
        tally(&BOARD_OPEN);
        if va.stage == FeudStage::Steal {
            tally(&BOARD_STEALS);
        }
        if let Some(rd) = after.view.quiz().and_then(|q| q.reveal_data.as_ref()) {
            tally(&BOARD_REVEALS);
            let l = r.credits.entry(format!("feud:{}", base_of(&round_of(&after).unwrap_or_default()))).or_default();
            if !rd.already_scored && l.total() > 0 {
                let on_screen: BTreeSet<String> = [FeudTeam::Gold, FeudTeam::Coral].into_iter().filter(|t| l.totals()[ti(*t)] > 0).flat_map(|t| members(&va.teams, t)).collect();
                if l.owed(None, 1).into_keys().collect::<BTreeSet<_>>() != on_screen {
                    tally(&CHURNED_PAYOUTS);
                }
                // Round 4: a pot paid with the buzzer re-opened (no team in control), or split between the teams.
                if board_of(before).is_some_and(|vb| vb.control_team.is_none()) {
                    tally(&BOARD_PAID_REOPENED);
                }
                if l.totals().iter().all(|n| *n > 0) {
                    tally(&BOARD_SPLIT_POTS);
                }
            }
            if let Some(e) = board_reveal_error(va, rd, l) {
                v.push(("SH15", e));
            }
            l.paid = true;
        }
    }
    // SH2 + SH4 (room frames)
    let (pb, pa) = (pace(before), pace(&after));
    cover(&pa, &pb, op);
    // DER-109: a round nobody connected can guess closes to its reveal at once, whoever's
    // frame (a leave, a seat swap, a late guest) left only the seats it is about, or seats
    // whose phone left another seat holding this round's ballot (PR #173: they answer from
    // the next round), in the room.
    let here: BTreeSet<String> = lobby::ownership(state).await.seats.into_iter().filter_map(|(s, c)| c.map(|_| s)).collect();
    let open_id = before.view.quiz().filter(|q| q.step.is_open()).and_then(|q| q.prompt.as_ref()).map(|p| p.round_id.clone());
    if r.late.0 != open_id {
        r.late = (open_id.clone(), BTreeSet::new(), BTreeSet::new());
    }
    if open_id.is_some() {
        // A client's guest seat gone with a ballot this round (left, expired, or swapped away).
        let had_ballot = |g: &String| b.recorded.iter().any(|a| a.seat_id == *g);
        let gone: Vec<usize> = r.guest_seat.iter().filter(|(_, g)| !seats.contains(*g) && had_ballot(g)).map(|(c, _)| *c).collect();
        r.late.1.extend(gone);
    }
    if let SOp::JoinGuest(c) = op {
        let now = lobby::ownership(state).await.conns.into_iter().find(|(id, _)| *id == r.ids[c]).and_then(|(_, s)| s);
        if let Some(seat) = now {
            if open_id.is_some() && r.late.1.contains(&c) && r.late.2.insert(seat.clone()) {
                tally(&LATE_SEATS);
            }
            r.guest_seat.insert(c, seat);
        }
    }
    // PR #173: a late seat's answer is refused, so it never shows up among the recorded ones.
    if let Some(s) = b.seat.as_ref().filter(|s| r.late.2.contains(*s) && !b.recorded.iter().any(|a| a.seat_id == **s)) {
        if lobby::host_cues(state).await.live_answers.iter().any(|a| a.seat_id == *s) && open_id == r.late.0 {
            v.push(("SH2", format!("{s} joined after leaving a seat holding this round's ballot, and its answer was recorded (a second vote)")));
        }
    }
    let unguessable_close = !op.is_gm() && !b.sitting_out.is_empty() && pb.step.is_open() && pa.step.is_reveal() && (pb.phase, pb.round) == (pa.phase, pa.round) && pa.version == pb.version + 1 && {
        here.iter().all(|s| b.sitting_out.contains(s) || r.late.2.contains(s))
    };
    if unguessable_close {
        tally(&UNGUESSABLE_CLOSES);
    }
    if !op.is_gm() && !op.ticks() && !unguessable_close {
        if pb != pa {
            v.push(("SH2", format!("a /ws/room frame moved the show: {pb:?} -> {pa:?}")));
        }
        // (A guest who left for good takes their open-round answer along: DER-76.)
        let lost: Vec<String> = answered(before).into_iter().filter(|s| !answered(&after).contains(s) && seats.contains(s)).collect();
        if pb.round == pa.round && !lost.is_empty() {
            v.push(("SH4", format!("answers of {lost:?} vanished after a room op")));
        }
    }
    // SH4: real seats only; scores never regress within a run.
    let ans = answered(&after);
    if ans.iter().any(|s| *s != r.a && *s != r.b && !r.guests.contains(s)) || ans.iter().collect::<BTreeSet<_>>().len() != ans.len() {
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
            // DER-109: a Skip can open a round nobody here can guess, which reveals at once: that is
            // another round than the one the answers were recorded on.
            let round_id = |s: &ShowStateSnapshot| s.view.quiz().and_then(|q| q.prompt.as_ref()).map(|p| p.round_id.clone());
            if round_id(before) == round_id(&after) {
                if let Some(e) = seat_pick_mismatch(&b.recorded, &rd.seat_picks) {
                    v.push(("SH9", e));
                }
            }
        }
    }
    // DER-109: a round nobody connected can guess never stays open (whatever op left it so).
    if pa.step.is_open() && !cues.sitting_out.is_empty() {
        let here: BTreeSet<String> = lobby::ownership(state).await.seats.into_iter().filter_map(|(s, c)| c.map(|_| s)).collect();
        if here.iter().all(|s| cues.sitting_out.contains(s)) {
            v.push(("SH2", format!("round {:?} stayed open with only {here:?} here, all sitting it out", pa.round)));
        }
    }
    // DER-109: a round entered straight at its reveal (nobody here could guess) carries no picks or points
    // from the round before, and says so (DER-110: the TV shows its title card there); a reveal reached
    // from its own open round never claims it.
    let shown_round = |s: &ShowStateSnapshot| s.view.quiz().and_then(|q| q.prompt.as_ref()).map(|p| p.round_id.clone());
    if let Some(rd) = after.view.quiz().filter(|q| q.step.is_reveal()).and_then(|q| q.reveal_data.as_ref()) {
        let entered = shown_round(&after) != shown_round(before);
        if entered {
            tally(&OPENED_TO_REVEAL);
            if !rd.seat_picks.is_empty() || !rd.points.is_empty() || !rd.opened_to_reveal {
                v.push(("SH9", format!("round {:?} opened straight to a reveal with picks {:?} / points {:?} / openedToReveal {}", shown_round(&after), rd.seat_picks, rd.points, rd.opened_to_reveal)));
            }
        } else if rd.opened_to_reveal && before.view.step().is_open() {
            v.push(("SH9", format!("round {:?} was voted on, yet its reveal says it opened straight to it", shown_round(&after))));
        }
    }
    if matches!(op, SOp::SitOutLockIn(_)) && b.seat.as_ref().is_some_and(|s| b.sitting_out.contains(s)) && pb.step.is_open() {
        tally(&DECOY_TAPS);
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
    let fp = |s: &ShowStateSnapshot| s.view.quiz().and_then(|q| q.prompt.clone()).filter(is_feud);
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
    if let Some(e) = live_picks_error(&after, &cues.live_answers, &cues.sitting_out) {
        v.push(("SH11", e));
    }
    if let Some(e) = coop_error(op, before, &after) {
        v.push(("SH11", e));
    }
    if let (SOp::PlayMode(_, simple), Some(seat)) = (op, &b.seat) {
        if simple {
            r.simple.insert(seat.clone());
        } else {
            r.simple.remove(seat);
        }
    }
    if let Some(ca) = coop_of_snap(&after) {
        let play = in_play(&lobby::ownership(state).await, r);
        if let Some(e) = squad_shape_error(&ca, &play) {
            v.push(("SH11", e));
        }
        let cb = coop_of_snap(before).filter(|c| c.mission_visit == ca.mission_visit);
        let x = SyncCtx { clock: r.clock, press: b.press.as_ref(), ticks: op.ticks(), cozy: r.cozy, simple: &r.simple };
        if let Some(e) = sync_error(&mut r.attempts, cb.as_ref(), &ca, &x) {
            v.push(("SH13", e));
        }
        if let (Some(p), Some(cb)) = (&b.press, &cb) {
            if let Some(e) = press_error(p, cb, &ca) {
                v.push(("SH13", e));
            }
        }
        if let (SOp::CloseRaced(_, ms), Some(cb)) = (op, &cb) {
            if let Some(e) = raced_close_error(b.leaving.as_deref(), ms, cb, &ca) {
                v.push(("SH11", e));
            }
        }
    }
    if let Some(e) = same_view_error(state, r, &after).await {
        v.push(("SH11", e));
    }
    if let (SOp::Tick(ms), ShowView::Act4Save2026(cb)) = (op, &before.view) {
        if let Some(e) = coop_tick_error(ms, cb.step, &cb.coop_state, before, &after) {
            v.push(("SH11", e));
        }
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
    loop {
        match r.events.try_recv() {
            Ok(m) => {
                if let Some(rev) = rev_of(&m) {
                    if r.last_rev.is_some_and(|l| rev <= l) {
                        v.push(("SH5", format!("broadcast rev {rev} after {:?}: a socket could step back in time", r.last_rev)));
                    }
                    r.last_rev = Some(rev);
                }
                if matches!(m, RoomServerMessage::ShowHostCues { .. }) {
                    v.push(("SH3", "show-host-cues was BROADCAST (every room socket got the answer key)".into()));
                }
                if matches!(m, RoomServerMessage::ShowHostKey { .. }) {
                    v.push(("SH3", "show-host-key was BROADCAST (every room socket got the Feud board / Jeopardy response)".into()));
                }
                if matches!(m, RoomServerMessage::ShowJeopardySubject { .. }) {
                    v.push(("SH3", "show-jeopardy-subject was BROADCAST (the room learns who a clue is about)".into()));
                }
                if matches!(m, RoomServerMessage::ShowSentenceMine { .. }) {
                    v.push(("SH17", "show-sentence-mine was BROADCAST (the room learns who wrote an entry)".into()));
                }
                let show = public_json(&m).unwrap_or_else(|| after_json.clone());
                public.push(("broadcast".into(), serde_json::to_value(&m).unwrap_or(Value::Null), show));
            }
            Err(broadcast::error::TryRecvError::Lagged(_)) => continue,
            Err(_) => break,
        }
    }
    // DER-84: the host-remote socket is a player's phone: no GM cues, no
    // "about you" notice, no authorship, ever (the fairness rule). DER-123:
    // it does get `show-host-key`, the judging slice of the cues (the open
    // Feud board, the open Jeopardy response), which must be exactly that
    // slice of what the laptop holds now; it is not a public frame.
    while let Ok(o) = r.host_rx.try_recv() {
        if let Outbound::Msg(m) = o {
            match &m {
                RoomServerMessage::ShowHostKey { key, .. } => {
                    let now = HostKey::from_cues(&cues);
                    if key.version == now.version && **key != now {
                        v.push(("SH3", format!("show-host-key for v{} is not the judging slice of the GM's cues: {key:?} vs {now:?}", key.version)));
                    }
                    continue;
                }
                RoomServerMessage::ShowHostCues { .. } => v.push(("SH3", "show-host-cues was sent to the paired host phone (it plays too)".into())),
                RoomServerMessage::ShowJeopardySubject { .. } => v.push(("SH3", "show-jeopardy-subject was sent to the paired host phone".into())),
                RoomServerMessage::ShowSentenceMine { .. } => v.push(("SH17", "show-sentence-mine was sent to the paired host phone".into())),
                _ => {}
            }
            let show = public_json(&m).unwrap_or_else(|| after_json.clone());
            public.push(("host phone".into(), serde_json::to_value(&m).unwrap_or(Value::Null), show));
        }
    }
    // DER-77: the "that's about you" notice reaches the open clue's subject only.
    let live_clue = jeopardy_of(&after).filter(|j| matches!(j.phase, JeopardyPhase::Clue | JeopardyPhase::Answering | JeopardyPhase::Rebound));
    let notice = live_clue.and_then(|j| Some((subject.clone()?, round_of(&after)?, active_at(j)?)));
    let mut notified = BTreeSet::new();
    // SH17: each writer's own entry on the open ballot (the GM's tally).
    let ballot = sentence_of(&after).filter(|s| s.stage == SentenceStage::Voting).and(cues.sentence_board.as_ref());
    let mine_of = |seat: &Option<String>| ballot.and_then(|sb| sb.entries.iter().find(|e| Some(&e.seat_id) == seat.as_ref()).and_then(|e| e.id.clone()));
    let mut told_mine = BTreeSet::new();
    for (i, rx) in r.rx.iter_mut().enumerate() {
        let Some(rx) = rx else { continue };
        let seat_now = own.conns.iter().find(|(id, _)| *id == r.ids[i]).and_then(|(_, s)| s.clone());
        while let Ok(o) = rx.try_recv() {
            if let Outbound::Msg(m) = o {
                if matches!(m, RoomServerMessage::ShowHostCues { .. }) {
                    v.push(("SH3", format!("show-host-cues was sent to room socket c{i}")));
                }
                if matches!(m, RoomServerMessage::ShowHostKey { .. }) {
                    v.push(("SH3", format!("show-host-key was sent to room socket c{i}")));
                }
                if let RoomServerMessage::ShowJeopardySubject { round_id, category, row } = &m {
                    let sent = (round_id.clone(), (*category, *row));
                    match &notice {
                        Some((s, rid, at)) if seat_now.as_ref() == Some(s) && sent == (rid.clone(), *at) => {
                            notified.insert(i);
                        }
                        _ => v.push(("SH3", format!("show-jeopardy-subject {sent:?} reached c{i} (seat {seat_now:?}) but the open clue is {notice:?}"))),
                    }
                }
                if let RoomServerMessage::ShowSentenceMine { round_id, entry_id } = &m {
                    if round_of(&after).as_ref() != Some(round_id) || mine_of(&seat_now).as_ref() != Some(entry_id) {
                        v.push(("SH17", format!("show-sentence-mine {round_id}/{entry_id} reached c{i} (seat {seat_now:?}) whose entry is {:?}", mine_of(&seat_now))));
                    } else {
                        told_mine.insert(i);
                    }
                }
                let show = public_json(&m).unwrap_or_else(|| after_json.clone());
                public.push((format!("direct to c{i}"), serde_json::to_value(&m).unwrap_or(Value::Null), show));
            }
        }
    }
    // A clue just opened: every live phone of its subject was told (and only them).
    let picked = jeopardy_of(before).is_some_and(|j| j.phase == JeopardyPhase::Board) && live_clue.is_some() && round_of(before) == round_of(&after);
    if let (true, Some((s, _, _))) = (picked, &notice) {
        let owed: Vec<usize> = (0..CONNS).filter(|i| r.rx[*i].is_some() && own.conns.iter().any(|(id, seat)| *id == r.ids[*i] && seat.as_ref() == Some(s))).collect();
        if owed.iter().any(|i| !notified.contains(i)) {
            v.push(("SH3", format!("the clue is about {s} but their phone(s) {owed:?} got no show-jeopardy-subject (told {notified:?})")));
        } else if !owed.is_empty() {
            tally(&SUBJECT_NOTICES);
        }
    }
    // SH17: voting just opened, so every live phone of a writer was told its entry.
    let opened = ballot.is_some() && !(round_of(before) == round_of(&after) && sentence_of(before).is_some_and(|s| s.stage == SentenceStage::Voting));
    if opened {
        let owed: Vec<usize> = (0..CONNS)
            .filter(|i| r.rx[*i].is_some() && own.conns.iter().any(|(id, seat)| *id == r.ids[*i] && mine_of(seat).is_some()))
            .collect();
        if let Some(i) = owed.iter().find(|i| !told_mine.contains(i)) {
            v.push(("SH17", format!("voting opened but writer phone c{i} got no show-sentence-mine")));
        } else {
            tally_n(&SENTENCE_MINE, owed.len());
        }
    }
    // SH12 gates on the explorer's authoritative state, never on a frame's `step`.
    let open = authoritative_open_feud(&after, &cues);
    let secret = open_answers(&cues);
    for (where_, frame, show) in &public {
        let older = show["version"].as_u64().is_some_and(|fv| fv < after.version);
        if let Some(e) = public_leak(show, Some(if older { &revealed_before } else { &r.model.revealed }), Some(&r.model.done)) {
            v.push(("SH3", format!("{where_}: {e}")));
        }
        if let Some(e) = sentence_leak(show, redaction_board(cues.sentence_board.as_ref(), b.sentence_board.as_ref())) {
            v.push(("SH17", format!("{where_}: {e}")));
        }
        if let Some(e) = jeopardy_leak(frame, &secret).or_else(|| jeopardy_leak(show, &secret)) {
            v.push(("SH3", format!("{where_}: {e}")));
        }
        // advance_clock expires guests before firing the timer. A roster broadcast
        // can therefore still carry the previous, already public reveal. Bind it
        // to that exact version, prompt and reveal, never to the new open round.
        let prior_reveal = older && op.ticks() && before.view.step().is_reveal()
            && show["version"] == before.version && show["step"] == "reveal"
            && before.view.quiz().is_some_and(|q| {
                show["prompt"] == json!(q.prompt) && show["revealData"] == json!(q.reveal_data)
            });
        if let Some(e) = feud_leak(frame, show, open.filter(|_| !prior_reveal)) {
            v.push(("SH12", format!("{where_}: {e}")));
        }
    }
    let mut gm_cues = Vec::new();
    while let Ok(o) = r.gm_rx.try_recv() {
        if let Outbound::Msg(RoomServerMessage::ShowHostCues { cues, rev }) = o {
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
    let (_host, host_rx) = lobby::register(state, Channel::Host).await;
    let mut r = Run {
        host_rx,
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
        credits: BTreeMap::new(),
        picks: BTreeMap::new(),
        answer_round: None,
        late: (None, BTreeSet::new(), BTreeSet::new()),
        guest_seat: BTreeMap::new(),
        answer_order: BTreeMap::new(),
        answer_seq: 0,
        last_rev: None,
        last_cue_rev: None,
        simple: BTreeSet::new(),
        cozy: lobby::deck_source(state).await.spice == SpiceLevel::Cozy,
        attempts: BTreeMap::new(),
        clock: 1_000_000,
        crew_visit: 0,
        crew: BTreeMap::new(),
        tank: Tank::default(),
        guests: BTreeSet::new(),
        seated: BTreeSet::new(),
        expired: BTreeSet::new(),
        solo_author_rounds: BTreeSet::new(),
        voting_since: None,
        sentence_armed: None,
        sentence_seen: None,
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
    while r.host_rx.try_recv().is_ok() {}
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
        2 => {
            let open = [SOp::Jump(ShowPhase::Act4Save2026), SOp::Next];
            match (i / 8) % 10 {
                0 => open.to_vec(),
                // Alice alone gets a solo squad, then Bob is back.
                1 => open.into_iter().chain([SOp::Close(1), SOp::Tick(2_000), SOp::Reopen(1), SOp::JoinB(1)]).collect(),
                // PR #61 re-check (#112): Alice pressed, Bob's phone closes and the
                // tick that crosses the attempt's deadline lands mid-disconnect.
                3 => open.into_iter().chain([SOp::Coop(0), SOp::Tick(2_000), SOp::CloseRaced(1, 1_000)]).collect(),
                // PR #61 re-check: the GM leaves and reopens Mission Control mid-attempt.
                4 => open.into_iter().chain([SOp::Coop(0), SOp::Tick(1_000)]).chain(open).collect(),
                // #95 (SH14): Bob's phone drops, Alice fills the tank alone so it is
                // held for Bob. Finish the solo relay and let the idle safety order rotate to All Hands.
                5 => open
                    .into_iter()
                    .chain([SOp::Close(1)])
                    .chain((0..6).flat_map(|_| [SOp::Coop(0), SOp::Tick(1_500)]))
                    .chain([SOp::Reopen(1), SOp::JoinB(1), SOp::Coop(0), SOp::Tick(1_500), SOp::Tick(20_000), SOp::Coop(1), SOp::Tick(4_000)])
                    .collect(),
                // #98 review (SH14): Bob's phone is off when Mission Control opens, Alice
                // fills the tank alone, and Bob joins during the celebratory beat.
                6 => [SOp::Close(1)]
                    .into_iter()
                    .chain(open)
                    .chain((0..5).flat_map(|_| [SOp::Coop(0), SOp::Tick(1_500)]))
                    .chain([SOp::Coop(0), SOp::Reopen(1), SOp::JoinB(1)])
                    .collect(),
                // #112: an action at the window's very last ms still counts...
                7 => open.into_iter().chain([SOp::Coop(0), SOp::Tick(2_000), SOp::Tick(500), SOp::Coop(1)]).collect(),
                // ...one ms past it is a sputter, then the same squad retries.
                8 => open.into_iter().chain([SOp::Coop(0), SOp::Tick(2_000), SOp::Tick(500), SOp::Tick(1), SOp::Tick(1_500), SOp::Coop(1), SOp::Coop(0)]).collect(),
                // #112: a Simple phone's squad gets the long window.
                9 => vec![SOp::Jump(ShowPhase::Act4Save2026), SOp::PlayMode(1, true), SOp::Next, SOp::Coop(0), SOp::Tick(3_000), SOp::Coop(1)],
                // Live squads, then the GM skips to the vault.
                _ => open.into_iter().chain([SOp::Coop(0), SOp::ForceLaunch]).collect(),
            }
        }
        // #112: a tank one success from full (random tails then fill it,
        // sputter, drop a phone, tick it open, mash, force...).
        5 => [SOp::Jump(ShowPhase::Act4Save2026), SOp::Next].into_iter().chain((0..5).flat_map(|_| [SOp::Coop(0), SOp::Coop(1), SOp::Tick(1_500)])).collect(),
        // ...and a vault one mash from charged (the GM skipped the board).
        6 => [SOp::Jump(ShowPhase::Act4Save2026), SOp::Next, SOp::ForceLaunch].into_iter().chain(std::iter::repeat_n(SOp::Mash(0), 39)).collect(),
        // DER-78: intro -> the first card's Goal Count Guess (open, reveal) -> its Bingo spotlight.
        // PR #160 (SH18): some then press Next Family Member / select Bob and stamp at once.
        3 => {
            let spot = std::iter::once(SOp::Jump(ShowPhase::Act5WrappedBingo)).chain(std::iter::repeat_n(SOp::Next, 3));
            match (i / 8) % 4 {
                0 => spot.collect(),
                1 => spot.chain([SOp::BingoNext, SOp::BingoStamp, SOp::Next]).collect(),
                // PR #160 re-check: the Finale publishes the open guess's count, then the show returns.
                2 => vec![SOp::Jump(ShowPhase::Act5WrappedBingo), SOp::Next, SOp::Jump(ShowPhase::FinaleAwards), SOp::Jump(ShowPhase::Act5WrappedBingo), SOp::Next],
                _ => spot.chain([SOp::BingoSelectB, SOp::BingoStamp, SOp::Skip, SOp::BingoNext, SOp::Next]).collect(),
            }
        }
        // D-27: an open Feud round (Who Wrote That?!, tied Survey Says!; DER-79:
        // Act 3 plays every round so the clear Survey Says! no longer fits), so tails
        // answer, tie, reveal and replay. Some land with the tied #1 already split
        // between the seats, or on a replay of a Feud round scored earlier.
        // DER-76: some open Alice's pitched board (round 2), some mid-game:
        // Bob buzzed, a tile flipped, two strikes (tails strike out and steal).
        // DER-77: Personal Jeopardy (the last round): the open board, a clue
        // up, a rep answering, a rebound, a guest on Gold (a real non-rep), a
        // run-through to the last square, a paid board replayed (#v2); and a
        // guest on a board's Face-Off.
        4 => {
            // DER-79: Act 3 rounds are reached with the GM's jump-to-round.
            let to = |round: usize| [SOp::Jump(ShowPhase::Act3HotSeat), SOp::JumpRound(round)].into_iter();
            let jr = JEOPARDY_ROUND.load(Ordering::Relaxed);
            let j = || to(jr);
            let (wwt, tie) = (a3_title(FEUD[0].title), a3_title(FEUD[1].title));
            let (b0, b1) = (a3_nth(RoundKind::FamilyFeud, 0), a3_nth(RoundKind::FamilyFeud, 1));
            let (s0, s1) = (a3_nth(RoundKind::FinishSentence, 0), a3_nth(RoundKind::FinishSentence, 1));
            match (i / 8) % 26 {
                // (0, 1, 3, 4, 5: the Feud deck, see `feud_deck`.)
                k @ 0..=2 => to([wwt, tie, s0][k]).collect(),
                3 => to(tie).chain([SOp::AnswerRight(0), SOp::AnswerTie(1)]).collect(),
                4 => to(tie).chain([SOp::AnswerTie(0), SOp::AnswerRight(1), SOp::Reveal]).chain(to(tie)).collect(),
                5 => to(wwt).chain([SOp::AnswerRight(1), SOp::Next]).chain(to(wwt)).collect(),
                6 => to(b0).collect(),
                7 => to(b0).chain([SOp::FeudBuzz(0), SOp::FeudBuzz(1), SOp::FeudReveal(1), SOp::FeudStrike, SOp::FeudStrike]).collect(),
                8 => to(b1).chain([SOp::FeudControl(true), SOp::FeudReveal(0), SOp::FeudStrike, SOp::FeudStrike, SOp::FeudStrike]).collect(),
                9 => j().collect(),
                10 => j().chain([SOp::JeopardyPick(0, 0)]).collect(),
                11 => j().chain([SOp::JeopardyPick(1, 1), SOp::BuzzRep(false)]).collect(),
                12 => j().chain([SOp::JeopardyPick(2, 2), SOp::BuzzRep(true), SOp::JeopardyJudge(false)]).collect(),
                13 => [SOp::JoinGuest(2)].into_iter().chain(j()).chain([SOp::JeopardyPlayerPick(1), SOp::JeopardyPlayerPick(0), SOp::SwapRep(false), SOp::SwapRep(true)]).collect(),
                14 => j()
                    .chain((0..12).flat_map(|k| [SOp::JeopardyPickOpen, SOp::BuzzRep(k % 2 == 1), SOp::JeopardyJudge(k % 3 == 0), SOp::JeopardyJudge(false), SOp::JeopardyBack]))
                    .collect(),
                15 => j()
                    .chain([SOp::JeopardyPick(0, 0), SOp::BuzzRep(false), SOp::JeopardyJudge(true), SOp::JeopardyBack, SOp::Next])
                    .chain(j())
                    .chain([SOp::JeopardyPick(1, 0), SOp::BuzzRep(true), SOp::JeopardyJudge(true), SOp::JeopardyBack])
                    .collect(),
                16 => [SOp::JoinGuest(2)].into_iter().chain(to([b0, b1][(i / 192) % 2])).chain([SOp::SwapRep(false), SOp::SwapRep(true), SOp::BuzzRep(false)]).collect(),
                // DER-79 (SH17): Finish the Sentence replayed, writing, voting
                // (with a self-vote), and a guest's all-in beat.
                17 => to(s1).chain([SOp::Next]).chain(to(s1)).collect(),
                18 => to(s0).chain([SOp::SentenceSubmit(0), SOp::SentenceSubmit(1), SOp::Next]).collect(),
                19 => to(s1).chain([SOp::SentenceSubmit(0), SOp::SentenceSubmit(1), SOp::Next, SOp::SentenceVote(0), SOp::SentenceSelfVote(1)]).collect(),
                20 => [SOp::JoinGuest(2)].into_iter().chain(to(s0)).chain([SOp::SentenceSubmit(0), SOp::SentenceSubmit(1), SOp::SentenceSubmit(2), SOp::Tick(2_000)]).collect(),
                // PR #161: Bob's seat on a new phone rewrites his ending and
                // changes his vote; Gus joins mid-beat and watches; everyone
                // drops during the beat (it still fires) and comes back.
                21 => to(s0)
                    .chain([SOp::SentenceSubmit(0), SOp::SentenceSubmit(1), SOp::Close(1), SOp::Reopen(1), SOp::JoinB(1), SOp::SentenceSubmit(1), SOp::Next])
                    .chain([SOp::SentenceVote(1), SOp::Close(1), SOp::Reopen(1), SOp::JoinB(1), SOp::SentenceVote(1), SOp::SentenceVote(0)])
                    .collect(),
                22 => to(s1).chain([SOp::SentenceSubmit(0), SOp::SentenceSubmit(1), SOp::JoinGuest(2), SOp::SentenceSubmit(2), SOp::Tick(2_000), SOp::SentenceVote(2), SOp::SentenceVote(0)]).collect(),
                // PR #164: the roster changes under a board holding points.
                // Gus earns on Jeopardy, gives his seat up (or his phone drops
                // past the grace and the phone comes back as a new socket:
                // round 4, without `Reopen` it joined on a closed connection),
                // a new Gus is dealt onto the team he left, and the board ends
                // open, or after it was parked.
                24 => [SOp::JoinGuest(2)]
                    .into_iter()
                    .chain(j())
                    .chain([SOp::JeopardyPickOpen, SOp::BuzzRep(false), SOp::JeopardyJudge(true), SOp::JeopardyBack])
                    .chain([SOp::JeopardyPickOpen, SOp::BuzzRep(true), SOp::JeopardyJudge(true), SOp::JeopardyBack])
                    .chain(if (i / 208) % 2 == 0 { vec![SOp::LeaveSeat(2)] } else { vec![SOp::Close(2), SOp::Tick(61_000), SOp::Reopen(2)] })
                    .chain(if (i / 416) % 2 == 0 { vec![SOp::JoinGuest(2)] } else { vec![SOp::JumpRound(0), SOp::JoinGuest(2)].into_iter().chain(j()).collect() })
                    .chain([SOp::JeopardyPickOpen, SOp::BuzzRep(false), SOp::JeopardyJudge(true), SOp::JeopardyBack, SOp::Next])
                    .collect(),
                // ... and on a Feud board: Gold banks with Gus aboard, Gus
                // leaves and a new Gus joins, the board is parked and comes
                // back, and either Gold keeps the pot, Coral steals it, the GM
                // taps Coral and back before ending it, re-opens the buzzer
                // and ends it, or hands Coral control and Coral flips a tile
                // (round 4: none of these moves the pot; the last splits it).
                25 => [SOp::JoinGuest(2)]
                    .into_iter()
                    .chain(to(b0))
                    .chain([SOp::FeudControl(false), SOp::FeudReveal(0), SOp::LeaveSeat(2), SOp::JoinGuest(2), SOp::FeudReveal(1), SOp::FeudShuffle])
                    .chain([SOp::JumpRound(0), SOp::FeudShuffle])
                    .chain(to(b0))
                    .chain(match (i / 208) % 5 {
                        0 => vec![SOp::Next],
                        1 => vec![SOp::FeudStrike, SOp::FeudStrike, SOp::FeudStrike, SOp::FeudReveal(3)],
                        2 => vec![SOp::FeudControl(true), SOp::FeudControl(false), SOp::Next],
                        3 => vec![SOp::FeudReopen, SOp::Next],
                        // Coral gets control and flips a tile of its own: a split pot.
                        _ => vec![SOp::FeudControl(true), SOp::FeudReveal(2), SOp::Next],
                    })
                    .collect(),
                _ => to(s0)
                    .chain([SOp::SentenceSubmit(0), SOp::SentenceSubmit(1), SOp::Close(0), SOp::Close(1), SOp::Tick(3_000), SOp::Reopen(0), SOp::JoinA(0), SOp::Reopen(1), SOp::JoinB(1)])
                    .collect(),
            }
        }
        // Four long pre-show answers need two pages. Vote a second into the
        // ballot so a deadline measured from the final vote would be late.
        _ if wall_deck(i) => vec![
            SOp::Jump(ShowPhase::Act2FreezeFrame), SOp::JumpRound(WALL_ROUND.load(Ordering::Relaxed)),
            SOp::Tick(1_000), SOp::SentenceSelfVote(0), SOp::SentenceVote(0), SOp::SentenceVote(1),
            SOp::Tick(12_999), SOp::Tick(1),
        ],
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

fn wall_deck(i: usize) -> bool {
    i % 32 == 7
}

static WALL_ROUND: AtomicUsize = AtomicUsize::new(0);
static WALL_AUTO_REVEALS: AtomicUsize = AtomicUsize::new(0);

fn wall_world(base: &Baseline) -> World {
    use rewind_rumble_server::model::{SurveyAnswer, SurveyQuestion, SurveyQuestionKind};
    let w = new_world(base);
    let mut store = w.state.store.try_lock().unwrap();
    store.survey_questions = vec![SurveyQuestion {
        id: "wall".into(), kind: SurveyQuestionKind::Open, prompt: "Best line?".into(), choices: vec![], allow_custom_answer: false,
    }];
    for name in ["Cora", "Dee"] {
        let mut member = store.members[0].clone();
        member.id = name.into();
        member.name = name.into();
        store.members.push(member);
    }
    store.survey_answers = store.members.iter().map(|m| SurveyAnswer {
        question_id: "wall".into(), member_id: m.id.clone(), member_name: m.name.clone(), selected_choice: None,
        custom_answer: Some(format!("{} {}", m.name, "W".repeat(70))), target_member_id: None, note: None, updated_at: "x".into(),
    }).collect();
    drop(store);
    w
}

fn new_world(base: &Baseline) -> World {
    let w = World::new(base, crate::world::limits(base.quota));
    std::fs::write(w.data_dir.join("bingo.json"), bingo_json(&w.fx(Who::A).id, &w.fx(Who::B).id)).expect("write bingo.json");
    let bank = feud_bank(&w.fx(Who::A).id, &w.fx(Who::B).id);
    let mut store = w.state.store.try_lock().expect("a fresh world's store is free");
    store.feud = bank;
    store.feud_boards = pitched_board(&w.fx(Who::A).id);
    // Exercise the same number of boards and starters through explicit GM fixtures.
    let spice = store.settings.spice;
    store.feud_boards.boards.extend(rewind_rumble_server::feud_boards::builtin_boards().into_iter()
        .filter(|b| b.spice == Some(spice)).map(|mut b| { b.source = FeudBoardSource::Gm; b.id.push_str("-gm"); b }));
    store.sentence_starters.starters = rewind_rumble_server::sentence_starters::builtin_starters().into_iter()
        .filter(|s| s.spice == Some(spice)).map(|mut s| {
            s.source = rewind_rumble_server::sentence_starters::StarterSource::Gm;
            s.id.push_str("-gm");
            s
        }).collect();
    let _ = CLASSIC_QUESTIONS.set(store.survey_questions.clone());
    drop(store);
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
/// SH18: member controls pressed at a spotlight (and with Bob's card unplayed).
static CARD_SWITCHES: AtomicUsize = AtomicUsize::new(0);
static CARD_SWITCHES_UNPLAYED: AtomicUsize = AtomicUsize::new(0);
/// SH18: Finale frames that published an unplayed card's count.
static FINALE_SPENT_GUESSES: AtomicUsize = AtomicUsize::new(0);
static REVOKED_FRAMES: AtomicUsize = AtomicUsize::new(0);
static STALE_OR_DOUBLE: AtomicUsize = AtomicUsize::new(0);
static REPLAYED_REVEALS: AtomicUsize = AtomicUsize::new(0);
static AUTO_REVEALS: AtomicUsize = AtomicUsize::new(0);
/// DER-109: rounds a room frame closed because nobody left in the room could guess them.
static UNGUESSABLE_CLOSES: AtomicUsize = AtomicUsize::new(0);
static SECRET_COUNTS: AtomicUsize = AtomicUsize::new(0);
static OPENED_TO_REVEAL: AtomicUsize = AtomicUsize::new(0);
static DECOY_TAPS: AtomicUsize = AtomicUsize::new(0);
static LATE_SEATS: AtomicUsize = AtomicUsize::new(0);
static ALL_IN_REVEALS: AtomicUsize = AtomicUsize::new(0);
static AUTO_ADVANCES: AtomicUsize = AtomicUsize::new(0);
static GOAL_WALK_ROWS: AtomicUsize = AtomicUsize::new(0);
static PAUSED_TICKS: AtomicUsize = AtomicUsize::new(0);
static COOP_AUTO_ADVANCES: AtomicUsize = AtomicUsize::new(0);
static COOP_AUTO_LAUNCHES: AtomicUsize = AtomicUsize::new(0);
static COOP_RACED_CLOSES: AtomicUsize = AtomicUsize::new(0);
static HOT_SEAT_LIVE: AtomicUsize = AtomicUsize::new(0);
static FEUD_OPEN: AtomicUsize = AtomicUsize::new(0);
static FEUD_REVEALS: AtomicUsize = AtomicUsize::new(0);
static FEUD_TIE_SPLITS: AtomicUsize = AtomicUsize::new(0);
static FEUD_REPLAYS: AtomicUsize = AtomicUsize::new(0);
static BOARD_OPEN: AtomicUsize = AtomicUsize::new(0);
static BOARD_STEALS: AtomicUsize = AtomicUsize::new(0);
static BOARD_REVEALS: AtomicUsize = AtomicUsize::new(0);
static BOARD_CONTROL_OVER_POT: AtomicUsize = AtomicUsize::new(0);
static BOARD_PAID_REOPENED: AtomicUsize = AtomicUsize::new(0);
static BOARD_SPLIT_POTS: AtomicUsize = AtomicUsize::new(0);
static GRACE_REPLACEMENTS: AtomicUsize = AtomicUsize::new(0);
static SYNC_SUCCESSES: AtomicUsize = AtomicUsize::new(0);
static SYNC_SPUTTERS: AtomicUsize = AtomicUsize::new(0);
static SYNC_RETRY_SUCCESSES: AtomicUsize = AtomicUsize::new(0);
static SYNC_EDGE_ACCEPTS: AtomicUsize = AtomicUsize::new(0);
static SYNC_EDGE_SPUTTERS: AtomicUsize = AtomicUsize::new(0);
static SYNC_INERT_PRESSES: AtomicUsize = AtomicUsize::new(0);
static SYNC_SIMPLE_WINDOWS: AtomicUsize = AtomicUsize::new(0);
static CREW_FILLS: AtomicUsize = AtomicUsize::new(0);
static CREW_HELD: AtomicUsize = AtomicUsize::new(0);
static CREW_EXCUSES: AtomicUsize = AtomicUsize::new(0);
static CREW_GRACE_FILLS: AtomicUsize = AtomicUsize::new(0);
static CREW_HELD_MISSES: AtomicUsize = AtomicUsize::new(0);
static CREW_LATE_AFTER_FILL: AtomicUsize = AtomicUsize::new(0);
static TANK_FULL_OPS: AtomicUsize = AtomicUsize::new(0);
static BUZZES_LANDED: AtomicUsize = AtomicUsize::new(0);
static NONREP_REFUSED: AtomicUsize = AtomicUsize::new(0);
static REP_SWAPS: AtomicUsize = AtomicUsize::new(0);
static JEOPARDY_OPS: AtomicUsize = AtomicUsize::new(0);
static PLAYER_PICKS: AtomicUsize = AtomicUsize::new(0);
static JEOPARDY_PICKS: AtomicUsize = AtomicUsize::new(0);
static JEOPARDY_BUZZES: AtomicUsize = AtomicUsize::new(0);
static JEOPARDY_CORRECT: AtomicUsize = AtomicUsize::new(0);
static JEOPARDY_REBOUNDS: AtomicUsize = AtomicUsize::new(0);
static JEOPARDY_FINISHED: AtomicUsize = AtomicUsize::new(0);
static JEOPARDY_REVEALS: AtomicUsize = AtomicUsize::new(0);
static JEOPARDY_REPLAYS: AtomicUsize = AtomicUsize::new(0);
static JEOPARDY_BANKED_REPLAYS: AtomicUsize = AtomicUsize::new(0);
/// PR #164: first reveals that paid a set of players other than the team on
/// screen (an earner left, or someone joined after the points were earned).
static CHURNED_PAYOUTS: AtomicUsize = AtomicUsize::new(0);
static SUBJECT_NOTICES: AtomicUsize = AtomicUsize::new(0);
/// DER-77: Personal Jeopardy closes Act 3 (its round index in the explorer's
/// deck, probed once in [`run`] before any sequence is built).
static JEOPARDY_ROUND: AtomicUsize = AtomicUsize::new(usize::MAX);
static SENTENCE_SUBMITS: AtomicUsize = AtomicUsize::new(0);
static SENTENCE_VOTES: AtomicUsize = AtomicUsize::new(0);
static SENTENCE_SELF_REFUSED: AtomicUsize = AtomicUsize::new(0);
static SENTENCE_BEATS: AtomicUsize = AtomicUsize::new(0);
static SENTENCE_REVEALS: AtomicUsize = AtomicUsize::new(0);
static SENTENCE_REPLAYS: AtomicUsize = AtomicUsize::new(0);
static SENTENCE_MINE: AtomicUsize = AtomicUsize::new(0);
static SENTENCE_REWRITES: AtomicUsize = AtomicUsize::new(0);
static SENTENCE_SPECTATORS: AtomicUsize = AtomicUsize::new(0);
static SENTENCE_SPECTATOR_REFUSED: AtomicUsize = AtomicUsize::new(0);
static SENTENCE_EMPTY_BEATS: AtomicUsize = AtomicUsize::new(0);
/// DER-79: the explorer deck's Act 3 (kind, title) in order, probed once in [`run`].
static ACT3: OnceLock<Vec<(RoundKind, String)>> = OnceLock::new();

fn act3() -> &'static [(RoundKind, String)] {
    ACT3.get().map_or(&[], Vec::as_slice)
}

/// The Act 3 index of the `n`th round of `kind` (0 if none).
fn a3_nth(kind: RoundKind, n: usize) -> usize {
    act3().iter().enumerate().filter(|(_, (k, _))| *k == kind).nth(n).map_or(0, |(i, _)| i)
}

/// The Act 3 index of the round titled `title` in the Feud deck (0 if none).
fn a3_title(title: &str) -> usize {
    ACT3_FEUD.get().map_or(&[][..], Vec::as_slice).iter().position(|(_, t)| t == title).unwrap_or(0)
}

/// DER-79: Act 3 plays two opinion rounds, so the explorer runs two decks:
/// the store's survey questions (Would You Rather + Who Wrote That?!) and,
/// for the D-27 Feud prefixes, none (Who Wrote That?! + the tied Survey
/// Says!). Same Finish the Sentence, board and Jeopardy slots in both.
static ACT3_FEUD: OnceLock<Vec<(RoundKind, String)>> = OnceLock::new();
static CLASSIC_QUESTIONS: OnceLock<Vec<rewind_rumble_server::model::SurveyQuestion>> = OnceLock::new();

fn feud_deck(i: usize) -> bool {
    i % 8 == 4 && matches!((i / 8) % 24, 0 | 1 | 3 | 4 | 5)
}

async fn set_deck(world: &World, feud: bool) {
    let mut store = world.state.store.lock().await;
    store.survey_questions = if feud { vec![] } else { CLASSIC_QUESTIONS.get().cloned().unwrap_or_default() };
}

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
    let n = |c: &AtomicUsize| c.load(Ordering::Relaxed);
    format!(
        "reached {steps}/{legal} legal phase/step states; {} scoring transitions, {} seat reclaims and {} disconnects mid-round, {} forged GM frames on /ws/room, {} bingo stamp/spotlight reveals ({} member switches at a spotlight, {} toward an unplayed card, {} Finale frames spending an unplayed guess), {} frames from revoked sockets, {} stale/double clicks mid-show, {} replayed reveals, {} timer auto-reveals ({} after an all-in beat), {} ticks on a paused countdown, {} reveal auto-advances, {} goal-walk rows, {} switchboard auto-advances, {} vault auto-launches, {} squad successes ({} on a retry, {} at the window's last ms), {} sputters ({} one ms past the window), {} presses that could not count, {} attempts on a Simple phone's long window, {} drops racing their own squad's deadline, {} live Hot Seat pick states, {} open Feud frames, {} Feud reveals ({} tied #1 split between winners, {} replays), {} ops on an open Family Feud board ({} in a steal, {} board reveals), {} tank fills checked against the crew ({} after a dropped phone's grace), {} ops held at 99% for the crew, {} GM excuses that freed a seat, {} sputters on a held tank, {} phones joining a full tank, {} ops on a latched full tank; DER-77: {} rep buzzes landed ({} on Jeopardy), {} non-rep buzzes refused, {} rep swaps, {} ops on an open Jeopardy board ({} squares opened including {} phone picks, {} judged correct, {} rebounds, {} boards finished by the last Back to Board), {} Jeopardy reveals ({} replays, {} of them with points on the board), {} subject notices delivered, {} rounds closed when nobody left could guess ({} opened straight to their reveal), {} open secret-count frames, {} sit-out decoy taps, {} seats late after their phone left a ballot",
        n(&SCORED_REVEALS),
        n(&RECLAIMS_MID_ROUND),
        n(&CLOSES_MID_ROUND),
        n(&FORGED),
        n(&BINGO_REVEALS),
        n(&CARD_SWITCHES),
        n(&CARD_SWITCHES_UNPLAYED),
        n(&FINALE_SPENT_GUESSES),
        n(&REVOKED_FRAMES),
        n(&STALE_OR_DOUBLE),
        n(&REPLAYED_REVEALS),
        n(&AUTO_REVEALS),
        n(&ALL_IN_REVEALS),
        n(&PAUSED_TICKS),
        n(&AUTO_ADVANCES),
        n(&GOAL_WALK_ROWS),
        n(&COOP_AUTO_ADVANCES),
        n(&COOP_AUTO_LAUNCHES),
        n(&SYNC_SUCCESSES),
        n(&SYNC_RETRY_SUCCESSES),
        n(&SYNC_EDGE_ACCEPTS),
        n(&SYNC_SPUTTERS),
        n(&SYNC_EDGE_SPUTTERS),
        n(&SYNC_INERT_PRESSES),
        n(&SYNC_SIMPLE_WINDOWS),
        n(&COOP_RACED_CLOSES),
        n(&HOT_SEAT_LIVE),
        n(&FEUD_OPEN),
        n(&FEUD_REVEALS),
        n(&FEUD_TIE_SPLITS),
        n(&FEUD_REPLAYS),
        n(&BOARD_OPEN),
        n(&BOARD_STEALS),
        n(&BOARD_REVEALS),
        n(&CREW_FILLS),
        n(&CREW_GRACE_FILLS),
        n(&CREW_HELD),
        n(&CREW_EXCUSES),
        n(&CREW_HELD_MISSES),
        n(&CREW_LATE_AFTER_FILL),
        n(&TANK_FULL_OPS),
        n(&BUZZES_LANDED) + n(&JEOPARDY_BUZZES),
        n(&JEOPARDY_BUZZES),
        n(&NONREP_REFUSED),
        n(&REP_SWAPS),
        n(&JEOPARDY_OPS),
        n(&JEOPARDY_PICKS),
        n(&PLAYER_PICKS),
        n(&JEOPARDY_CORRECT),
        n(&JEOPARDY_REBOUNDS),
        n(&JEOPARDY_FINISHED),
        n(&JEOPARDY_REVEALS) + n(&JEOPARDY_REPLAYS),
        n(&JEOPARDY_REPLAYS),
        n(&JEOPARDY_BANKED_REPLAYS),
        n(&SUBJECT_NOTICES),
        n(&UNGUESSABLE_CLOSES),
        n(&OPENED_TO_REVEAL),
        n(&SECRET_COUNTS),
        n(&DECOY_TAPS),
        n(&LATE_SEATS),
    ) + &format!(
        "; DER-79: {} endings landed, {} votes landed, {} self-votes refused, {} all-in beats, {} sentence reveals ({} replays), {} entry notices delivered; PR #161: {} rewritten endings / changed votes, {} mid-beat spectators, {} spectator submits/votes refused, {} armed beats with no player connected, {} open wall auto-reveals",
        n(&SENTENCE_SUBMITS),
        n(&SENTENCE_VOTES),
        n(&SENTENCE_SELF_REFUSED),
        n(&SENTENCE_BEATS),
        n(&SENTENCE_REVEALS),
        n(&SENTENCE_REPLAYS),
        n(&SENTENCE_MINE),
        n(&SENTENCE_REWRITES),
        n(&SENTENCE_SPECTATORS),
        n(&SENTENCE_SPECTATOR_REFUSED),
        n(&SENTENCE_EMPTY_BEATS),
        n(&WALL_AUTO_REVEALS),
    ) + &format!(
        "; PR #164: {} board reveals paid across a roster change, {} control changes over a pot, {} pots paid with the buzzer re-opened, {} split pots, {} expired earners replaced",
        n(&CHURNED_PAYOUTS),
        n(&BOARD_CONTROL_OVER_POT),
        n(&BOARD_PAID_REOPENED),
        n(&BOARD_SPLIT_POTS),
        n(&GRACE_REPLACEMENTS)
    )
}

/// Returns (sequences, findings, self-check failures).
pub fn run(base: &Baseline, seqs: usize, len: usize, threads: usize) -> (usize, Vec<ShowFound>, Vec<String>) {
    {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let world = new_world(base);
        let walls = rt.block_on(quiz_layout(&wall_world(base), ShowPhase::Act2FreezeFrame));
        WALL_ROUND.store(walls.iter().position(|(k, _)| *k == RoundKind::OpenWall).expect("open wall"), Ordering::SeqCst);
        let layout = rt.block_on(act3_layout(&world));
        JEOPARDY_ROUND.store(layout.iter().position(|(k, _)| *k == RoundKind::PersonalJeopardy).unwrap_or(usize::MAX), Ordering::SeqCst);
        let _ = ACT3.set(layout);
        rt.block_on(set_deck(&world, true));
        let _ = ACT3_FEUD.set(rt.block_on(act3_layout(&world)));
    }
    let next = AtomicUsize::new(0);
    let found: Mutex<Vec<ShowFound>> = Mutex::new(Vec::new());
    let self_fail: Mutex<Vec<String>> = Mutex::new(Vec::new());
    std::thread::scope(|s| {
        for t in 0..threads.max(1) {
            let (next, found, self_fail) = (&next, &found, &self_fail);
            s.spawn(move || {
                let mut rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
                let mut world = new_world(base);
                let mut wall = wall_world(base);
                if t == 0 {
                    if let Err(message) = rt.block_on(scrapbook_control(&new_world(base))) {
                        self_fail.lock().unwrap().push(message);
                    }
                    if let Err(message) = rt.block_on(guess_control(&wall_world(base))) {
                        self_fail.lock().unwrap().push(message);
                    }
                    if !rt.block_on(survey_lineup_control(&new_world(base))) {
                        self_fail.lock().unwrap().push("D-36: survey lineup omitted a playable round".into());
                    }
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
                    let world = if wall_deck(i) {
                        &mut wall
                    } else {
                        rt.block_on(set_deck(&world, feud_deck(i)));
                        &mut world
                    };
                    let out = std::panic::catch_unwind(AssertUnwindSafe(|| rt.block_on(scenario(world, &ops))));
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
                            *world = if wall_deck(i) { wall_world(base) } else { new_world(base) };
                        }
                    }
                }
            });
        }
    });
    let mut self_fail = self_fail.into_inner().unwrap();
    // PR #61 re-check 3: SH11's race checker must have had something to
    // check in the seeded run itself (not just in the self-check's controls).
    if COOP_RACED_CLOSES.load(Ordering::Relaxed) == 0 {
        self_fail.push(format!("SH11 coverage: {seqs} seeded sequences raced no drop against its own squad's deadline (need at least one): {}", coverage()));
    }
    // PR #160: SH18 must have judged the spoiler path (a member switch toward Bob's unplayed card).
    if seqs >= 1_000 && CARD_SWITCHES_UNPLAYED.load(Ordering::Relaxed) == 0 {
        self_fail.push(format!("SH18 coverage: no member switch toward an unplayed card: {}", coverage()));
    }
    if seqs >= 1_000 && FINALE_SPENT_GUESSES.load(Ordering::Relaxed) == 0 {
        self_fail.push(format!("SH18 coverage: no Finale published an unplayed card's count: {}", coverage()));
    }
    // A pass must not mean "no Feud round was ever revealed".
    // (Only seeded sequences count; the self-check's controls do not.)
    if seqs >= 1_000 && [&FEUD_REVEALS, &FEUD_TIE_SPLITS, &FEUD_REPLAYS].iter().any(|c| c.load(Ordering::Relaxed) < 10) {
        self_fail.push(format!("SH12 coverage: {}", coverage()));
    }
    // DER-76: and SH15 judged live boards, steals and board reveals.
    if seqs >= 1_000 && [&BOARD_OPEN, &BOARD_STEALS, &BOARD_REVEALS].iter().any(|c| c.load(Ordering::Relaxed) < 10) {
        self_fail.push(format!("SH15 coverage: {}", coverage()));
    }
    // SH13 must have judged real successes, sputters and refused presses, and
    // both edges of the window, a retry and a Simple phone's long window.
    let sync = [(&SYNC_SUCCESSES, 10), (&SYNC_SPUTTERS, 10), (&SYNC_INERT_PRESSES, 10), (&SYNC_RETRY_SUCCESSES, 1), (&SYNC_EDGE_ACCEPTS, 1), (&SYNC_EDGE_SPUTTERS, 1), (&SYNC_SIMPLE_WINDOWS, 1)];
    if seqs >= 1_000 && sync.iter().any(|(c, min)| c.load(Ordering::Relaxed) < *min) {
        self_fail.push(format!("SH13 coverage: {}", coverage()));
    }
    // SH14 must have judged real fills and seen the tank held for the crew.
    // #98 review: and seen a sputter on a held tank, and a phone join a full one.
    if seqs >= 1_000 && [&CREW_FILLS, &CREW_HELD, &CREW_HELD_MISSES, &CREW_LATE_AFTER_FILL, &TANK_FULL_OPS].iter().any(|c| c.load(Ordering::Relaxed) < 1) {
        self_fail.push(format!("SH14 coverage: {}", coverage()));
    }
    // DER-77: SH15's reps and SH16 judged real buzzes, refusals, swaps,
    // judgements, rebounds, finished boards, first reveals and replays.
    let der77 = [
        (&BUZZES_LANDED, 10),
        (&NONREP_REFUSED, 10),
        (&REP_SWAPS, 10),
        (&JEOPARDY_PICKS, 10),
        (&PLAYER_PICKS, 1),
        (&JEOPARDY_BUZZES, 10),
        (&JEOPARDY_CORRECT, 10),
        (&JEOPARDY_REBOUNDS, 10),
        (&JEOPARDY_FINISHED, 1),
        (&JEOPARDY_REVEALS, 10),
        (&JEOPARDY_REPLAYS, 10),
        (&JEOPARDY_BANKED_REPLAYS, 1),
        (&SUBJECT_NOTICES, 10),
        (&CHURNED_PAYOUTS, 10),
        (&BOARD_CONTROL_OVER_POT, 10),
        (&BOARD_PAID_REOPENED, 1),
        (&BOARD_SPLIT_POTS, 1),
        (&GRACE_REPLACEMENTS, 1),
    ];
    if seqs >= 1_000 && der77.iter().any(|(c, min)| c.load(Ordering::Relaxed) < *min) {
        self_fail.push(format!("SH15/SH16 coverage: {}", coverage()));
    }
    // DER-79: SH17 judged real endings, votes, refused self-votes, beats,
    // first reveals, replays and entry notices.
    let der79 = [
        (&SENTENCE_SUBMITS, 10),
        (&SENTENCE_VOTES, 10),
        (&SENTENCE_SELF_REFUSED, 10),
        (&SENTENCE_BEATS, 10),
        (&SENTENCE_REVEALS, 10),
        (&SENTENCE_REPLAYS, 1),
        (&SENTENCE_MINE, 10),
        (&SENTENCE_REWRITES, 10),
        (&SENTENCE_SPECTATORS, 10),
        (&SENTENCE_SPECTATOR_REFUSED, 10),
        (&SENTENCE_EMPTY_BEATS, 10),
        (&WALL_AUTO_REVEALS, 10),
    ];
    if seqs >= 1_000 && der79.iter().any(|(c, min)| c.load(Ordering::Relaxed) < *min) {
        self_fail.push(format!("SH17 coverage: {}", coverage()));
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
    let mut walk = Vec::new();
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
        if phases.insert(before.view.phase()) {
            walk.push(before.view.phase());
        }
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
    use ShowPhase::*;
    if walk != [Act1Receipts, Act2FreezeFrame, Act4Save2026, Act3HotSeat, Act5WrappedBingo, FinaleAwards, Lobby] {
        fails.push(format!("wrong phase order {walk:?}"));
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

    // #112 controls: two phones sync up until the tank is full, with a forced
    // miss on the way (Alice presses, Bob is late: a sputter, then the SAME
    // squad retries and succeeds); presses for another squad, attempt or
    // visit, and second taps, change nothing; Simple Mode stretches an idle
    // squad's window; a tick past the beat opens the vault; a charged vault
    // launches on a tick with no GM click.
    let mut r = fresh(world).await;
    let mut script = vec![SOp::Jump(ShowPhase::Act4Save2026), SOp::Next, SOp::PlayMode(1, true), SOp::PlayMode(1, false)];
    script.extend([SOp::Coop(0), SOp::Coop(0), SOp::CoopForeign(1), SOp::CoopStaleAttempt(1), SOp::CoopMisnamed(1), SOp::Tick(2_500), SOp::Tick(1), SOp::Coop(1), SOp::Tick(1_500)]);
    script.extend([SOp::CoopStaleAttempt(0), SOp::Coop(0), SOp::Tick(2_500), SOp::Coop(1), SOp::Tick(1_500)]);
    // Finish the relay, then drop the interlock, try the gated gadget and re-hold.
    script.extend([SOp::Coop(0), SOp::Coop(1), SOp::Tick(1_500)]);
    script.extend([SOp::Coop(0), SOp::CoopRelease(0), SOp::Coop(1), SOp::Coop(0), SOp::Coop(1), SOp::Tick(1_500)]);
    script.extend((0..3).flat_map(|_| [SOp::Coop(0), SOp::Tick(2_000), SOp::Coop(1), SOp::Tick(1_500)]));
    let mut safety = Vec::new();
    script.extend(std::iter::repeat_n(SOp::Mash(0), 45));
    script.push(SOp::Tick(2_000));
    let (mut sputtered, mut retried, mut successes, mut cozy_seen, mut inert) = (0, 0, 0, false, 0);
    for op in script {
        let before = before_op(state, &r, op).await;
        exec(state, &mut r, op).await;
        if let Some((p, d)) = check(state, &mut r, op, &before).await.into_iter().next() {
            fails.push(format!("#112 control {op:?} tripped {p}: {d}"));
        }
        let after = lobby::snapshot(state).await.show_state;
        let (Some(cb), Some(ca)) = (coop_of_snap(&before.show), coop_of_snap(&after)) else { continue };
        if cb.squads.first().is_some_and(|q| q.order_kind == OrderKind::HoldUnlock && q.phase == SquadPhase::Open) && safety.len() < 5 {
            let Some(q) = ca.squads.first() else { continue };
            if let [holder, gadget] = q.members.as_slice() {
                safety.push((q.holding_lost, holder.acted, gadget.acted, ca.tasks_done));
            }
        }
        sputtered += ca.tasks_missed.saturating_sub(cb.tasks_missed);
        successes += ca.tasks_done.saturating_sub(cb.tasks_done);
        retried += ca.squads.iter().filter(|q| q.attempt > 1 && q.phase == SquadPhase::Success && cb.squads.iter().any(|o| o.id == q.id && o.phase == SquadPhase::Open)).count();
        if matches!(op, SOp::PlayMode(1, true)) {
            cozy_seen = ca.squads.first().is_some_and(|q| q.window_ms == SYNC_WINDOW_COZY_MS);
        }
        if matches!(op, SOp::CoopForeign(_) | SOp::CoopStaleAttempt(_) | SOp::CoopMisnamed(_)) || (matches!(op, SOp::Coop(0)) && cb == ca) {
            inert += usize::from(cb == ca);
        }
    }
    if safety != [(false,true,false,2), (true,false,false,2), (true,false,false,2), (false,true,false,2), (false,true,true,3)] {
        fails.push(format!("SH13 safety hold, release, blocked gadget, re-hold and finish: {safety:?}"));
    }
    if (sputtered, retried) != (1, 1) {
        fails.push(format!("#112 control: the forced miss gave {sputtered} sputter(s) and {retried} retried success(es) (want 1 and 1)"));
    }
    if !cozy_seen {
        fails.push("#112 control: Bob switched to Simple Mode but his idle squad did not get the long window".into());
    }
    if inert < 5 {
        fails.push(format!("#112 control: only {inert} presses that cannot count were judged unchanged (want 5)"));
    }
    let end = lobby::snapshot(state).await.show_state;
    match &end.view {
        ShowView::Act4Save2026(v) if v.step == ShowStep::Launched && !v.coop_state.launch_forced && !v.coop_state.switchboard_forced => {}
        other => fails.push(format!("#112 control: phones + ticks did not fill, open and launch on their own: {:?}", other.step())),
    }
    if successes < 6 {
        fails.push(format!("#112 control: only {successes} squad successes (a full tank for 2 needs 6)"));
    }
    // Non-vacuity of the #112 checkers on hand-made boards.
    {
        use SquadPhase::{Open, Sputter, Success};
        let squad = |id: &str, members: &[(&str, bool)], phase: SquadPhase, attempt: u32, window: u64, left: Option<u64>| CoopSquad {
            order_kind: OrderKind::AllHands, holding_lost: false,
            id: id.into(),
            control: rewind_rumble_server::show::ControlKind::Lever,
            members: members.iter().map(|(s, a)| SquadMember { holder:false, control:rewind_rumble_server::show::ControlKind::Button, seat_id: (*s).into(), name: (*s).into(), acted: *a }).collect(),
            attempt,
            phase,
            window_ms: window,
            window_left_ms: left,
        };
        let board = |squads: Vec<CoopSquad>, done: u32, missed: u32| CoopState { squads, tasks_done: done, tasks_missed: missed, tank: TankState::Filling, ..coop_of(&end) };
        let (full, cozy) = (SYNC_WINDOW_FULL_MS, SYNC_WINDOW_COZY_MS);
        let rec = || BTreeMap::from([(("q1".to_string(), 1), Attempt { first_at: 0, window: full })]);
        let none = BTreeSet::new();
        let open = board(vec![squad("q1", &[("ann", true), ("bob", false)], Open, 1, full, Some(0))], 0, 0);
        let bob_press = Press { kind: PressKind::Valid, seat: Some("bob".into()), squad: Some(open.squads[0].clone()), frame: Value::Null };
        let won = board(vec![squad("q1", &[("ann", true), ("bob", true)], Success, 1, full, None)], 1, 0);
        let at = |clock: i64, press: Option<&Press>, ticks: bool, attempts: &mut BTreeMap<(String, u32), Attempt>, cb: &CoopState, ca: &CoopState, simple: &BTreeSet<String>| {
            sync_error(attempts, Some(cb), ca, &SyncCtx { clock, press, ticks, cozy: false, simple })
        };
        if at(full as i64 + 1, Some(&bob_press), false, &mut rec(), &open, &won, &none).is_none() {
            fails.push("SH13 checker: a success 1ms past the window was not flagged".into());
        }
        if let Some(e) = at(full as i64, Some(&bob_press), false, &mut rec(), &open, &won, &none) {
            fails.push(format!("SH13 checker: a success at the window's last ms was flagged: {e}"));
        }
        let sputter = board(vec![squad("q1", &[("ann", true), ("bob", false)], Sputter, 1, full, None)], 0, 1);
        if at(3_000, None, false, &mut rec(), &open, &sputter, &none).is_none() {
            fails.push("SH13 checker: a sputter with no tick was not flagged".into());
        }
        if at(full as i64, None, true, &mut rec(), &open, &sputter, &none).is_none() {
            fails.push("SH13 checker: a sputter at the window's last ms was not flagged".into());
        }
        if let Some(e) = at(full as i64 + 1, None, true, &mut rec(), &open, &sputter, &none) {
            fails.push(format!("SH13 checker: a sputter 1ms past the window was flagged: {e}"));
        }
        let late = board(vec![squad("q1", &[("ann", true), ("bob", false)], Open, 1, full, Some(0))], 0, 0);
        if at(full as i64 + 1, None, true, &mut rec(), &open, &late, &none).is_none() {
            fails.push("SH13 checker: an attempt outliving its window (no tick closed it) was not flagged".into());
        }
        let idle = board(vec![squad("q2", &[("ann", false), ("bob", false)], Open, 1, full, None)], 0, 0);
        let bob_simple: BTreeSet<String> = ["bob".to_string()].into();
        if at(0, None, false, &mut BTreeMap::new(), &idle, &idle, &bob_simple).is_none() {
            fails.push("SH13 checker: a Full window for a squad with a Simple phone was not flagged".into());
        }
        let idle_cozy = board(vec![squad("q2", &[("ann", false), ("bob", false)], Open, 1, cozy, None)], 0, 0);
        if at(0, None, false, &mut BTreeMap::new(), &idle_cozy, &idle_cozy, &bob_simple).is_some() {
            fails.push("SH13 checker: a Simple squad's Cozy window was flagged".into());
        }
        let dissolved_charged = board(vec![], 0, 1);
        if at(3_000, None, true, &mut rec(), &open, &dissolved_charged, &none).is_none() {
            fails.push("SH13 checker: a miss charged for a squad that dissolved was not flagged".into());
        }
        let foreign = Press { kind: PressKind::Foreign, ..bob_press.clone() };
        let ann_both = board(vec![squad("q1", &[("ann", true), ("bob", true)], Open, 1, full, Some(0))], 0, 0);
        if press_error(&foreign, &open, &ann_both).is_none() {
            fails.push("SH13 checker: a press for another squad that changed the board was not flagged".into());
        }
        if press_error(&bob_press, &open, &open).is_none() {
            fails.push("SH13 checker: a valid press that did not land was not flagged".into());
        }
        if press_error(&bob_press, &open, &won).is_some() || press_error(&foreign, &open, &open).is_some() {
            fails.push("SH13 checker: a landed valid press (or an inert one that changed nothing) was flagged".into());
        }
        let both: BTreeSet<String> = ["ann".to_string(), "bob".to_string()].into();
        let mut twice = board(vec![squad("q1", &[("ann", false), ("bob", false)], Open, 1, full, None), squad("q2", &[("ann", false)], Open, 1, full, None)], 0, 0);
        twice.squads[1].control = rewind_rumble_server::show::ControlKind::Button;
        if squad_shape_error(&twice, &both).is_none() {
            fails.push("SH11 checker: a seat in two squads was not flagged".into());
        }
        if squad_shape_error(&open, &["ann".to_string()].into()).is_none() {
            fails.push("SH11 checker: a squad still waiting on a phone that left was not flagged".into());
        }
        if squad_shape_error(&board(vec![], 0, 0), &both).is_none() {
            fails.push("SH11 checker: seats in play with no squad dealt was not flagged".into());
        }
        if squad_shape_error(&open, &both).is_some() {
            fails.push("SH11 checker: a sound board was flagged".into());
        }
        let soon = board(vec![squad("q1", &[("ann", true), ("bob", false)], Open, 1, full, Some(500))], 0, 0);
        if raced_close_error(Some("bob"), 1_000, &soon, &board(vec![squad("q1", &[("ann", true), ("bob", false)], Sputter, 1, full, None)], 0, 1)).is_none() {
            fails.push("SH11 checker: a phone that left mid-attempt having its squad sputter was not flagged".into());
        }
        if raced_close_error(Some("bob"), 1_000, &soon, &board(vec![], 0, 1)).is_none() {
            fails.push("SH11 checker: a miss charged for a squad dissolved by a drop was not flagged".into());
        }
        if raced_close_error(Some("bob"), 1_000, &soon, &board(vec![], 0, 0)).is_some() {
            fails.push("SH11 checker: a squad cleanly dissolved by a drop was flagged".into());
        }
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
    fails.extend(board_self_check(world).await);
    fails.extend(jeopardy_self_check(world).await);
    fails.extend(sentence_self_check(world).await);
    if let Err(e) = playback_control() {
        fails.push(format!("SH17 playback control: {e}"));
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
    // Non-vacuity of SH18: the PR #160 spoiler path (spotlight A -> Next Family Member -> B's card before
    // B's guess), a Finale jump past B's guess, and the owner answering must each be flagged.
    let spot = |m: &str| CardFrame { spot_member: Some(m.into()), spot_total: 2, ..CardFrame::default() };
    let mut guessed: BTreeSet<String> = ["A".to_string()].into();
    let mut spoiled = BTreeSet::new();
    let open_b = CardFrame { guess_subject: Some("B".into()), ..CardFrame::default() };
    if card_loop_error((true, false), &open_b, &spot("B"), &mut guessed.clone(), &mut spoiled).is_none() {
        fails.push("SH18 checker: an open guess bypassed by Next to its own card was not flagged".into());
    }
    let counted_b = CardFrame { finale: true, counted: vec!["B".into()], ..CardFrame::default() };
    let (mut g2, mut s2) = (guessed.clone(), BTreeSet::new());
    let _ = card_loop_error((false, false), &open_b, &counted_b, &mut g2, &mut s2);
    if card_loop_error((true, false), &CardFrame::default(), &open_b, &mut g2, &mut s2).is_none() {
        fails.push("SH18 checker: a guess reopening after the Finale published its count was not flagged".into());
    }
    if card_loop_error((false, false), &spot("A"), &spot("B"), &mut guessed, &mut spoiled).is_none() {
        fails.push("SH18 checker: a card spotlighted before its guess was not flagged".into());
    }
    let finale = CardFrame { finale: true, ..CardFrame::default() };
    if card_loop_error((true, false), &spot("A"), &finale, &mut guessed, &mut spoiled).is_none() {
        fails.push("SH18 checker: Next jumping to the Finale past an unplayed guess was not flagged".into());
    }
    // After any Finale, B's unplayed card spotlights without its guess, and B's guess never opens.
    let (mut g3, mut s3) = (BTreeSet::new(), BTreeSet::new());
    let _ = card_loop_error((false, false), &spot("A"), &finale, &mut g3, &mut s3);
    if let Some(e) = card_loop_error((true, false), &CardFrame::default(), &spot("B"), &mut g3, &mut s3) {
        fails.push(format!("SH18 checker: B's spotlight after the Finale spent its guess was flagged: {e}"));
    }
    if card_loop_error((true, false), &CardFrame::default(), &open_b, &mut BTreeSet::new(), &mut s3).is_none() {
        fails.push("SH18 checker: a guess opening after the Finale was not flagged".into());
    }
    let own = CardFrame { guess_subject: Some("B".into()), guess_answered: vec!["B".into()], ..CardFrame::default() };
    if card_loop_error((false, false), &CardFrame::default(), &own, &mut guessed, &mut spoiled).is_none() {
        fails.push("SH18 checker: the owner answering their own card's guess was not flagged".into());
    }
    let skipped = CardFrame { guess_subject: Some("B".into()), ..CardFrame::default() };
    if let Some(e) = card_loop_error((false, true), &skipped, &spot("B"), &mut guessed, &mut spoiled) {
        fails.push(format!("SH18 checker: the GM's explicit skip to B's card was flagged: {e}"));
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
    // DER-84: cues addressed to the paired host phone's own socket.
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let real = std::mem::replace(&mut r.host_rx, rx);
    let before = before_op(state, &r, SOp::Move(0)).await;
    let _ = tx.send(Outbound::Msg(RoomServerMessage::ShowHostCues { cues: Box::new(lobby::host_cues(state).await), rev: u64::MAX }));
    if !check(state, &mut r, SOp::Move(0), &before).await.iter().any(|(p, why)| *p == "SH3" && why.contains("host phone")) {
        fails.push("SH3 checker: show-host-cues sent to the paired host phone was not flagged".into());
    }
    r.host_rx = real;
    fails
}

/// SH12 controls: walk to each Feud round, split the tied #1 between both
/// seats, reveal, replay; then tamper with frames and reveals to prove the
/// checker is not vacuous.
/// DER-76 (SH15) controls: Alice's pitched board (Act 3 round 2). Alice's
/// buzz is refused (she wrote it), Bob buzzes, flips #1, strikes out, and
/// the other team steals with #2. Then the checkers must not be vacuous.
async fn board_self_check(world: &World) -> Vec<String> {
    let mut fails = Vec::new();
    let state = &world.state;
    let mut r = fresh(world).await;
    let walk: Vec<SOp> = [SOp::Jump(ShowPhase::Act3HotSeat), SOp::JumpRound(a3_nth(RoundKind::FamilyFeud, 0))]
        .into_iter()
        .chain([SOp::FeudBuzz(0), SOp::FeudBuzz(1), SOp::FeudReveal(0), SOp::FeudStrike, SOp::FeudStrike, SOp::FeudStrike, SOp::FeudReveal(1)])
        .collect();
    let mut seen = Vec::new();
    for op in walk {
        let before = before_op(state, &r, op).await;
        exec(state, &mut r, op).await;
        for (p, d) in check(state, &mut r, op, &before).await {
            fails.push(format!("SH15 control {op:?} tripped {p}: {d}"));
        }
        let after = lobby::snapshot(state).await.show_state;
        if let Some(v) = board_of(&after) {
            seen.push((op, v.clone(), after.view.quiz().and_then(|q| q.reveal_data.clone())));
        }
    }
    let Some((_, v, Some(rd))) = seen.last().cloned() else {
        fails.push(format!("SH15 control: the pitched board never resolved: {:?}", seen.iter().map(|(op, v, _)| (*op, v.stage)).collect::<Vec<_>>()));
        return fails;
    };
    if v.author_seat_id.as_deref() != Some(r.a.as_str()) || seen.iter().any(|(_, v, _)| v.buzzed_seat_id.as_deref() == Some(r.a.as_str())) {
        fails.push(format!("SH15 control: Alice's pitch did not lock Alice out: {v:?}"));
    }
    let (bank, stolen) = (v.round_bank, v.winner_team != v.control_team);
    if !(bank > 0 && stolen && !rd.points.is_empty()) {
        fails.push(format!("SH15 control: the steal did not bank and pay: {v:?} {:?}", rd.points));
    }
    // Non-vacuity on the resolved snapshot.
    let snap = lobby::snapshot(state).await.show_state;
    let own = lobby::ownership(state).await;
    let seats: BTreeSet<String> = own.seats.iter().map(|(s, _)| s.clone()).collect();
    let connected: BTreeSet<String> = own.seats.iter().filter(|(_, c)| c.is_some()).map(|(s, _)| s.clone()).collect();
    let none = BTreeSet::new();
    let with = |f: &dyn Fn(&mut FeudBoardView)| {
        let mut s = snap.clone();
        if let ShowView::Act3HotSeat(q) = &mut s.view {
            if let Some(b) = q.feud.as_mut() {
                f(b);
            }
        }
        s
    };
    if board_shape_error(&snap, &seats, &connected, &none).is_some() {
        fails.push(format!("SH15 checker: the sound resolved board was flagged: {:?}", board_shape_error(&snap, &seats, &connected, &none)));
    }
    let leak = with(&|b| {
        if let Some(t) = b.tiles.iter_mut().find(|t| !t.revealed) {
            t.label = Some("leak".into());
        }
    });
    if board_shape_error(&leak, &seats, &connected, &none).is_none() {
        fails.push("SH15 checker: an unflipped tile carrying its answer was not flagged".into());
    }
    let author = with(&|b| b.buzzed_seat_id = b.author_seat_id.clone());
    if board_shape_error(&author, &seats, &connected, &none).is_none() {
        fails.push("SH15 checker: the author buzzing in (not alone in the room) was not flagged".into());
    }
    // DER-77: a Face-Off rep who is not on their team / not connected.
    let mut faceoff = with(&|b| {
        b.stage = FeudStage::Faceoff;
        b.faceoff_coral_seat_id = b.teams.gold.first().cloned();
    });
    if let ShowView::Act3HotSeat(q) = &mut faceoff.view {
        q.step = ShowStep::Vote;
        q.reveal_data = None;
    }
    let shape = board_shape_error(&faceoff, &seats, &connected, &none);
    if !shape.as_deref().is_some_and(|e| e.contains("Face-Off reps")) {
        fails.push(format!("SH15 checker: a Coral rep from Gold was not flagged ({shape:?})"));
    }
    let mut greedy = rd.clone();
    greedy.points.values_mut().for_each(|p| *p *= 2);
    let banked = Ledger::of_teams(&v.teams, [FeudTeam::Gold, FeudTeam::Coral].map(|t| if v.winner_team == Some(t) { i64::from(v.round_bank) } else { 0 }));
    if board_reveal_error(&v, &rd, &banked).is_some() {
        fails.push(format!("SH15 checker: the real board reveal {:?} was flagged against its bankers' credits {banked:?}", rd.points));
    }
    if board_reveal_error(&v, &greedy, &banked).is_none() {
        fails.push("SH15 checker: a board reveal paying double was not flagged".into());
    }
    // PR #164 round 4 controls on the other board: Gold banks, the GM taps
    // Coral and back, re-opens the buzzer and ends the board. Nothing trips,
    // Gold's bankers are paid, and dropping that bank would be flagged.
    let walk = [SOp::JumpRound(a3_nth(RoundKind::FamilyFeud, 1)), SOp::FeudControl(false), SOp::FeudReveal(0), SOp::FeudControl(true), SOp::FeudControl(false), SOp::FeudReopen, SOp::Next];
    for op in walk {
        let before = before_op(state, &r, op).await;
        exec(state, &mut r, op).await;
        for (p, d) in check(state, &mut r, op, &before).await {
            fails.push(format!("SH15 round-4 control {op:?} tripped {p}: {d}"));
        }
    }
    let snap = lobby::snapshot(state).await.show_state;
    match (board_of(&snap), snap.view.quiz().and_then(|q| q.reveal_data.as_ref()), round_of(&snap)) {
        (Some(v), Some(rd), Some(rid)) => {
            let l = r.credits.get(&format!("feud:{}", base_of(&rid))).cloned().unwrap_or_default();
            if rd.points.is_empty() || v.winner_team != Some(FeudTeam::Gold) || v.control_team.is_some() {
                fails.push(format!("SH15 round-4 control: the re-opened bank was not paid to Gold: {v:?} {:?}", rd.points));
            }
            let dropped = RevealData { points: BTreeMap::new(), ..rd.clone() };
            if board_reveal_error(v, &dropped, &l).is_none() {
                fails.push("SH15 checker: a reveal dropping a re-opened bank was not flagged".into());
            }
            let mut moved = v.clone();
            moved.winner_team = Some(FeudTeam::Coral);
            if board_reveal_error(&moved, rd, &l).is_none() {
                fails.push("SH15 checker: a board won by the team without the pot was not flagged".into());
            }
        }
        _ => fails.push("SH15 round-4 control: the board did not resolve".into()),
    }
    fails
}

/// DER-77: the explorer deck's Personal Jeopardy round (the last Act 3 round).
/// DER-79 (SH17) controls. The deck's Act 3 plays every round phase by phase
/// (DER-110: no phase comes back), Personal Jeopardy last. On the first Finish the Sentence round Alice and Bob
/// write, the GM opens the vote (each phone is told its own entry), Alice's
/// self-vote is refused, they vote for each other and the reveal pays both
/// +200 and the crown; a replay (jump back) runs on the all-in beats alone
/// and pays nothing; the second round with one ending skips the vote. Then
/// the checkers must not be vacuous.
async fn sentence_self_check(world: &World) -> Vec<String> {
    let mut fails = Vec::new();
    let kinds: Vec<RoundKind> = act3().iter().map(|(k, _)| *k).collect();
    use RoundKind::{FamilyFeud as F, FinishSentence as S, PersonalJeopardy as J};
    // PR #161: every round plays, Jeopardy last; DER-110: one phase at a time, in order.
    let phases = act3_phases(world).await;
    let in_order = phases.len() == kinds.len() && phases.iter().all(Option::is_some) && phases.windows(2).all(|w| w[0] <= w[1]);
    let count = |k: RoundKind| kinds.iter().filter(|x| **x == k).count();
    // Each spice example is submitted as a GM fixture alongside Alice's approved pitch.
    let spice = lobby::deck_source(&world.state).await.spice;
    let starters = rewind_rumble_server::sentence_starters::builtin_starters().iter().filter(|s| s.spice == Some(spice)).count();
    let boards = 1 + rewind_rumble_server::feud_boards::builtin_boards().iter().filter(|b| b.spice == Some(spice)).count();
    let shape = kinds.last() == Some(&J) && count(J) == 1 && count(S) == starters && count(F) == boards && in_order;
    if !shape {
        fails.push(format!("SH17 control: Act 3 must play {starters} sentences, {boards} boards and Jeopardy last, phase by phase: {kinds:?} {phases:?}"));
    }
    let state = &world.state;
    let mut r = fresh(world).await;
    let (s0, s1) = (a3_nth(S, 0), a3_nth(S, 1));
    let walk = [
        SOp::Jump(ShowPhase::Act3HotSeat),
        SOp::JumpRound(s0),
        SOp::SentenceSubmit(0),
        SOp::SentenceSubmit(1),
        SOp::Next,
        SOp::SentenceSelfVote(0),
        SOp::SentenceVote(0),
        SOp::SentenceVote(1),
        SOp::Reveal,
        SOp::JumpRound(s0),
        SOp::SentenceSubmit(0),
        SOp::SentenceSubmit(1),
        SOp::Tick(1_500),
        SOp::SentenceVote(0),
        SOp::SentenceVote(1),
        SOp::Tick(1_500),
        SOp::JumpRound(s1),
        SOp::SentenceSubmit(0),
        SOp::Next,
    ];
    let mut voting = None;
    let mut reveals: Vec<(SentencePublicState, RevealData)> = Vec::new();
    let mut stages = Vec::new();
    for op in walk {
        let before = before_op(state, &r, op).await;
        exec(state, &mut r, op).await;
        for (p, d) in check(state, &mut r, op, &before).await {
            fails.push(format!("SH17 control {op:?} tripped {p}: {d}"));
        }
        let after = lobby::snapshot(state).await.show_state;
        let Some(s) = sentence_of(&after) else { continue };
        stages.push(s.stage);
        if s.stage == SentenceStage::Voting && voting.is_none() {
            voting = Some(after.clone());
        }
        if let (true, Some(rd)) = (sentence_of(&before.show).is_some_and(|b| b.stage != SentenceStage::Revealed) && s.stage == SentenceStage::Revealed, after.view.quiz().and_then(|q| q.reveal_data.clone())) {
            reveals.push((s.clone(), rd));
        }
    }
    let both = BTreeMap::from([(r.a.clone(), points::SENTENCE_VOTE + points::SENTENCE_CROWN), (r.b.clone(), points::SENTENCE_VOTE + points::SENTENCE_CROWN)]);
    match reveals.as_slice() {
        [(first, paid), (_, replay), (solo, none)] => {
            if paid.points != both || first.entries.iter().filter(|e| e.crowned).count() != 2 {
                fails.push(format!("SH17 control: two endings with one vote each must both win +500: {:?} {:?}", paid.points, first.entries));
            }
            if !replay.already_scored || !replay.points.is_empty() {
                fails.push(format!("SH17 control: the replay paid again: {replay:?}"));
            }
            if solo.entries.len() != 1 || !none.points.is_empty() {
                fails.push(format!("SH17 control: one ending must skip the vote and pay nothing: {solo:?} {:?}", none.points));
            }
            // Non-vacuity: a reveal paying off the tally, or a missing crown.
            let mut short = paid.clone();
            short.points.remove(&r.a);
            let tally = SentenceHostBoard {
                stage: SentenceStage::Voting,
                entries: first.entries.iter().map(|e| rewind_rumble_server::show::SentenceHostEntry { id: Some(e.id.clone()), seat_id: e.seat_id.clone().unwrap_or_default(), name: String::new(), text: e.text.clone(), votes: e.votes.unwrap_or(0) }).collect(),
            };
            if let Some(e) = sentence_reveal_error(&tally, first, paid, false) {
                fails.push(format!("SH17 checker: the sound reveal was flagged: {e}"));
            }
            if sentence_reveal_error(&tally, first, &short, false).is_none() {
                fails.push("SH17 checker: a reveal short-changing a voted ending was not flagged".into());
            }
            if sentence_reveal_error(&tally, first, paid, true).is_none() {
                fails.push("SH17 checker: a replay paying again was not flagged".into());
            }
            let mut uncrowned = first.clone();
            uncrowned.entries[0].crowned = false;
            if sentence_reveal_error(&tally, &uncrowned, paid, false).is_none() {
                fails.push("SH17 checker: a most-voted entry without its crown was not flagged".into());
            }
        }
        other => fails.push(format!("SH17 control: expected 3 reveals (paid, replay, one ending), saw {other:?} (stages {stages:?})")),
    }
    let Some(voting) = voting else {
        fails.push(format!("SH17 control: voting never opened (stages {stages:?})"));
        return fails;
    };
    let mut leaky = serde_json::to_value(&voting).unwrap();
    if public_leak(&leaky, None, None).is_some() {
        fails.push("SH17 checker: the clean anonymous ballot was flagged".into());
    }
    let open_board = SentenceHostBoard { stage: SentenceStage::Voting, entries: Vec::new() };
    if sentence_leak(&leaky, Some(&open_board)).is_some() {
        fails.push("SH17 checker: the clean anonymous ballot was flagged".into());
    }
    leaky["sentence"]["entries"][0]["seatId"] = json!(r.a);
    if sentence_leak(&leaky, Some(&open_board)).is_none() {
        fails.push("SH17 checker: an open entry naming its author was not flagged".into());
    }
    // PR #161 review: a frame calling itself revealed mid-vote gets no pass.
    leaky["sentence"]["stage"] = json!("revealed");
    if sentence_leak(&leaky, Some(&open_board)).is_none() {
        fails.push("SH17 checker: an open entry naming its author in a frame mislabelled `revealed` was not flagged".into());
    }
    // PR #161 re-check: a leaked ballot drained on the op that jumps out of Act 3 (no GM tally after it).
    if sentence_leak(&leaky, redaction_board(None, Some(&open_board))).is_none() {
        fails.push("SH17 checker: an open entry naming its author, drained on a jump out of the round, was not flagged".into());
    }
    let mut cold = voting.clone();
    if let ShowView::Act3HotSeat(q) = &mut cold.view {
        if let Some(s) = q.sentence.as_mut() {
            s.stage = SentenceStage::Writing;
            s.all_in = false;
        }
    }
    let mut moved = voting.clone();
    moved.version = cold.version + 1;
    if sentence_tick_error(&cold, &moved).is_none() {
        fails.push("SH17 checker: a tick moving Finish the Sentence with no all-in beat was not flagged".into());
    }
    let before = before_op(state, &r, SOp::Move(0)).await;
    let _ = state.lobby.tx.send(RoomServerMessage::ShowSentenceMine { round_id: round_of(&voting).unwrap_or_default(), entry_id: "e0".into() });
    if !check(state, &mut r, SOp::Move(0), &before).await.iter().any(|(p, _)| *p == "SH17") {
        fails.push("SH17 checker: a broadcast of show-sentence-mine was not flagged".into());
    }
    fails.extend(sentence_seat_check(world).await);
    fails
}

/// PR #161 controls: the seat is the player. Bob blips during the armed beat
/// and comes back a writer (not a spectator), then writes; Gus, new during the
/// beat, is a spectator whose ending and vote change nothing; with only Gus
/// left connected the beat still fires; Bob's seat on a new phone changes its
/// vote. And the checkers must not be vacuous.
async fn sentence_seat_check(world: &World) -> Vec<String> {
    let mut fails = Vec::new();
    let state = &world.state;
    let mut r = fresh(world).await;
    let s0 = a3_nth(RoundKind::FinishSentence, 0);
    let walk = [
        SOp::Jump(ShowPhase::Act3HotSeat),
        SOp::JumpRound(s0),
        SOp::SentenceSubmit(0),
        SOp::Close(1),
        SOp::Reopen(1),
        SOp::JoinB(1),
        SOp::SentenceSubmit(1),
        SOp::Reopen(2),
        SOp::JoinGuest(2),
        SOp::SentenceSubmit(2),
        SOp::Close(0),
        SOp::Close(1),
        SOp::Tick(3_000),
        SOp::SentenceVote(2),
        SOp::Reopen(0),
        SOp::JoinA(0),
        SOp::Reopen(1),
        SOp::JoinB(1),
        SOp::SentenceVote(1),
        SOp::Close(1),
        SOp::Reopen(1),
        SOp::JoinB(1),
        SOp::SentenceVote(1),
        SOp::SentenceSelfVote(0),
    ];
    let mut hacked = None;
    let mut benched = None;
    let mut seen: Vec<String> = Vec::new();
    for (i, op) in walk.into_iter().enumerate() {
        let before = before_op(state, &r, op).await;
        let seen_before = r.sentence_seen.as_ref().map(|(_, s)| s.clone()).unwrap_or_default();
        exec(state, &mut r, op).await;
        for (p, d) in check(state, &mut r, op, &before).await {
            fails.push(format!("PR #161 control {i} {op:?} tripped {p}: {d}"));
        }
        let after = lobby::snapshot(state).await.show_state;
        let s = sentence_of(&after).cloned();
        let board = lobby::host_cues(state).await.sentence_board;
        let same_board = before.sentence_board == board;
        let ok = match i {
            // Bob's armed beat (Alice is in, Bob dropped): back, he is a writer, not a spectator.
            3 => s.as_ref().is_some_and(|s| s.all_in),
            5 => s.as_ref().is_some_and(|s| s.spectator_seat_ids.is_empty()),
            6 => s.as_ref().is_some_and(|s| s.submitted_seat_ids.contains(&r.b)),
            // Gus joined mid-beat: a spectator, and his ending changes nothing.
            8 => s.as_ref().is_some_and(|s| s.spectator_seat_ids.len() == 1),
            9 | 13 | 23 => same_board,
            // Only the spectator connected: the beat still fires.
            12 => s.as_ref().is_some_and(|s| s.stage == SentenceStage::Voting),
            18 | 22 => s.as_ref().is_some_and(|s| s.voted_seat_ids.contains(&r.b)),
            _ => true,
        };
        if !ok {
            seen.push(format!("step {i} {op:?}: {s:?} board {board:?}"));
        }
        if i == 5 {
            // Non-vacuity: Bob (seen before the beat armed) made a spectator is flagged.
            let mut bench = after.clone();
            if let ShowView::Act3HotSeat(q) = &mut bench.view {
                if let Some(s) = q.sentence.as_mut() {
                    s.spectator_seat_ids.push(r.b.clone());
                }
            }
            benched = Some(seen_before.contains(&r.b) && sentence_room_error(&before, &bench, &before.connected, &seen_before).is_some());
        }
        if i == 13 {
            hacked = Some((before, after));
        }
    }
    for e in seen {
        fails.push(format!("PR #161 control failed at {e}"));
    }
    // Non-vacuity: a spectator's vote that landed, a dropped spectator, and a blipped writer benched are flagged.
    if let Some((b, after)) = hacked {
        let mut landed = after.clone();
        let mut gone = after.clone();
        if let (ShowView::Act3HotSeat(q), ShowView::Act3HotSeat(g)) = (&mut landed.view, &mut gone.view) {
            if let (Some(s), Some(gs)) = (q.sentence.as_mut(), g.sentence.as_mut()) {
                s.voted_seat_ids.extend(b.seat.clone());
                gs.spectator_seat_ids.clear();
            }
        }
        if sentence_transition_error(SOp::SentenceVote(2), &b, &landed, b.sentence_board.as_ref(), None).is_none() {
            fails.push("PR #161 checker: a spectator's vote that landed was not flagged".into());
        }
        if sentence_room_error(&b, &gone, &b.connected, &BTreeSet::new()).is_none() {
            fails.push("PR #161 checker: a spectator dropped mid-round was not flagged".into());
        }
    } else {
        fails.push("PR #161 control: Gus never voted".into());
    }
    if benched != Some(true) {
        fails.push("PR #161 checker: a blipped writer made a spectator was not flagged".into());
    }
    fails
}

/// A frozen show must keep its upcoming photos private even if the GM
/// changes the live assignments. After reset the same files must be public.
async fn scrapbook_control(world: &World) -> Result<(), String> {
    use crate::guard::{build, BodyKind, Ctx};
    use crate::world::send;
    use axum::http::Method;
    use rewind_rumble_server::model::{AssignedAct, MediaKind, SubmissionStatus};

    let state = &world.state;
    {
        let mut store = state.store.lock().await;
        let photo = store.media[0].clone();
        store.media = (1..=11).map(|i| {
            let mut m = photo.clone();
            m.id = format!("photo-{i}");
            m.kind = MediaKind::Photo;
            m.status = SubmissionStatus::Approved;
            m.assigned_act = if i == 11 { AssignedAct::Jeopardy } else { AssignedAct::Unassigned };
            m
        }).collect();
        store.prompts.clear();
    }
    let phone = Ctx { name: "phone", gm_listener: true, peer: "192.168.1.55:41000", headers: vec![("host", "192.168.1.5:3001")] };
    let get = |path: &str| send(world.gm.clone(), build(&Method::GET, path, &BodyKind::None, &phone).unwrap());
    // Photo 10 moves to the scrapbook. Photo 11 is already on
    // the frozen Jeopardy board even after a move to scrapbook-only.
    for number in [10, 11] {
        state.store.lock().await.media[9].assigned_act = AssignedAct::Unassigned;
        state.store.lock().await.media[10].assigned_act = AssignedAct::Jeopardy;
        let mut run = fresh(world).await;
        exec(state, &mut run, SOp::Start).await;
        exec(state, &mut run, SOp::Next).await;
        if get("/api/room/media/photo-1/file").await.0 != 200 {
            return Err("DER-213: first Receipt was not shown".into());
        }
        state.store.lock().await.media[number - 1].assigned_act = AssignedAct::Scrapbook;
        let id = format!("photo-{number}");
        let path = format!("/api/room/media/{id}/file");
        for step in [None, Some(SOp::Reveal), Some(SOp::Jump(ShowPhase::Act2FreezeFrame)), Some(SOp::Reset)] {
            let reset = matches!(step, Some(SOp::Reset));
            if let Some(op) = step {
                exec(state, &mut run, op).await;
            }
            let (status, body) = get("/api/room/scrapbook").await;
            let list: Value = serde_json::from_slice(&body).unwrap_or_default();
            let listed = list["photos"].as_array().is_some_and(|items| items.iter().any(|p| p["id"] == id));
            let file = get(&path).await.0;
            if status != 200 || listed != reset || file != if reset { 200 } else { 404 } {
                return Err(format!("DER-213: {id} after reset={reset}: list={status}, listed={listed}, file={file}"));
            }
        }
    }
    Ok(())
}

/// D-36: drive a minority picker's own phone, then guess a non-player name.
async fn guess_control(world: &World) -> Result<(), String> {
    use rewind_rumble_server::model::{AssignedAct, PromptCategory, PromptSubmission, SubmissionStatus, SurveyQuestionKind};
    let state = &world.state;
    {
        let mut store = state.store.lock().await;
        let q = &mut store.survey_questions[0];
        q.kind = SurveyQuestionKind::Wyr;
        q.choices = vec!["Day".into(), "Night".into()];
        let a = world.fx(Who::A).id.clone();
        for vote in &mut store.survey_answers {
            vote.custom_answer = None;
            vote.selected_choice = Some(u32::from(vote.member_id == a));
        }
        store.prompts = vec![PromptSubmission {
            id: "visitor".into(), category: PromptCategory::Quote, member_id: a, member_name: "Alice".into(),
            prompt_text: "Dinner".into(), answer_text: "More soup, Zephyr!".into(),
            about_name: Some("Zephyr".into()), about_member_id: None,
            assigned_act: AssignedAct::HotSeat, status: SubmissionStatus::Approved, created_at: "x".into(),
        }];
    }

    for (kind, title, op) in [
        (RoundKind::SpotTheMinority, "Best line?", SOp::AnswerRight(0)),
        (RoundKind::WhoWroteThat, "Dinner", SOp::AnswerText(0)),
    ] {
        let write = kind == RoundKind::WhoWroteThat;
        let phase = if write { ShowPhase::Act3HotSeat } else { ShowPhase::Act2FreezeFrame };
        let layout = quiz_layout(world, phase).await;
        let at = layout.iter().position(|(k, t)| *k == kind && t == title).ok_or_else(|| format!("D-36: missing {kind:?}"))?;
        let mut r = fresh(world).await;
        for step in [SOp::Jump(phase), SOp::JumpRound(at), op] {
            exec(state, &mut r, step).await;
        }
        let s = lobby::snapshot(state).await.show_state;
        let cues = lobby::host_cues(state).await;
        let p = s.view.quiz().and_then(|q| q.prompt.as_ref()).ok_or("D-36: no open prompt")?;
        let write = kind == RoundKind::WhoWroteThat;
        if p.kind != kind || p.allow_text != write || p.choices.len() != if write { 0 } else { 4 }
            || !cues.sitting_out.is_empty() || cues.live_answers.len() != 1 || s.view.step() != if write { ShowStep::Vote } else { ShowStep::Frozen }
        {
            return Err(format!("D-36: expected an accepted {kind:?} guess from Alice"));
        }
        let mut frames = vec![json!(s)];
        while let Ok(m) = r.events.try_recv() {
            frames.push(json!(m));
        }
        for frame in frames {
            if has_key(&frame, "livePicks") || ANSWER_KEYS.iter().any(|k| has_key(&frame, k))
                || frame.to_string().contains("Zephyr") || frame.to_string().contains("the dog did it")
            {
                return Err(format!("D-36: spoiler before reveal on {kind:?}: {frame}"));
            }
        }
        let mut leak = json!(s);
        leak["livePicks"] = json!({});
        if public_leak(&leak, None, None).is_none() {
            return Err(format!("D-36: missed planted livePicks for {kind:?}"));
        }
        exec(state, &mut r, SOp::Reveal).await;
        let shown = json!(lobby::snapshot(state).await.show_state);
        if shown["step"] != if write { "reveal" } else { "unfrozen_reveal" } || (write && shown["revealData"]["note"] != "Said by Zephyr") {
            return Err(format!("D-36: missing {kind:?} reveal"));
        }
    }
    Ok(())
}

/// Every playable local question remains alongside all imported rounds.
async fn survey_lineup_control(world: &World) -> bool {
    use rewind_rumble_server::model::{SurveyQuestion, SurveyQuestionKind};
    {
        let mut store = world.state.store.lock().await;
        store.survey_questions = (0..15).map(|i| SurveyQuestion {
            id: format!("cap-{i}"),
            kind: if i < 6 { SurveyQuestionKind::Scenario } else { SurveyQuestionKind::Wyr },
            prompt: format!("Cap poll {i}"),
            choices: vec!["A".into(), "B".into()],
            allow_custom_answer: false,
        }).collect();
    }
    let polls: Vec<_> = act3_layout(world).await.into_iter().filter(|(k, _)| *k == RoundKind::Wyr).map(|(_, title)| title).collect();
    if polls != (6..15).map(|i| format!("Cap poll {i}")).collect::<Vec<_>>() {
        return false;
    }
    // Eleven bank rounds and six imported live polls leave all nine locals intact.
    {
        let mut store = world.state.store.lock().await;
        let sample = store.feud.survey_says[0].clone();
        store.feud.who_wrote_that.clear();
        store.feud.survey_says = (0..11).map(|i| rewind_rumble_server::feud::SurveySaysRound {
            id: format!("ss-{i}"), prompt: format!("Survey {i}"), ..sample.clone()
        }).collect();
        for i in 0..6 {
            store.survey_questions.insert(0, SurveyQuestion {
                id: format!("forms-ml-{i}"), kind: SurveyQuestionKind::MostLikely,
                prompt: format!("Imported poll {i}"), choices: vec![], allow_custom_answer: false,
            });
        }
    }
    let layout = act3_layout(world).await;
    let count = |kind| layout.iter().filter(|(k, _)| *k == kind).count();
    (count(RoundKind::SurveySays), count(RoundKind::MostLikely), count(RoundKind::Wyr)) == (11, 6, 9)
}

/// The explorer's Hot Seat deck, round by round (via `show-jump-round`).
async fn act3_layout(world: &World) -> Vec<(RoundKind, String)> {
    quiz_layout(world, ShowPhase::Act3HotSeat).await
}

async fn quiz_layout(world: &World, phase: ShowPhase) -> Vec<(RoundKind, String)> {
    let state = &world.state;
    let mut r = fresh(world).await;
    exec(state, &mut r, SOp::Jump(phase)).await;
    let total = lobby::snapshot(state).await.show_state.view.quiz().map_or(0, |q| q.total_rounds);
    let mut out = Vec::new();
    for i in 0..total {
        exec(state, &mut r, SOp::JumpRound(i)).await;
        let s = lobby::snapshot(state).await.show_state;
        if let Some(p) = s.view.quiz().filter(|q| q.round_index == i).and_then(|q| q.prompt.clone()) {
            out.push((p.kind, p.title));
        }
    }
    out
}

/// DER-110: the phase of each Act 3 round, in deck order (via `show-jump-round`).
async fn act3_phases(world: &World) -> Vec<Option<HotSeatPhase>> {
    let state = &world.state;
    let mut r = fresh(world).await;
    exec(state, &mut r, SOp::Jump(ShowPhase::Act3HotSeat)).await;
    let total = lobby::snapshot(state).await.show_state.view.quiz().map_or(0, |q| q.total_rounds);
    let mut out = Vec::new();
    for i in 0..total {
        exec(state, &mut r, SOp::JumpRound(i)).await;
        let s = lobby::snapshot(state).await.show_state;
        out.push(s.view.quiz().filter(|q| q.round_index == i).and_then(|q| q.prompt.as_ref()).and_then(|p| p.phase));
    }
    out
}

/// DER-77 (SH15 reps / SH16) controls. A guest joins (Gold: Alice + Gus,
/// Coral: Bob), then on Personal Jeopardy: a clue opens (its subject's phone
/// is told), the non-rep's buzz is refused, the Gold rep buzzes and answers
/// wrong, the rebound misses; Gold's rep is swapped, buzzes and is right;
/// End Jeopardy pays Gold; a replay (#v2) of a board with points on it pays
/// nothing. Then the checkers must not be vacuous.
async fn jeopardy_self_check(world: &World) -> Vec<String> {
    let mut fails = Vec::new();
    let state = &world.state;
    let jr = JEOPARDY_ROUND.load(Ordering::SeqCst);
    let mut r = fresh(world).await;
    let to_j = || [SOp::Jump(ShowPhase::Act3HotSeat), SOp::JumpRound(jr)].into_iter();
    let walk: Vec<SOp> = std::iter::once(SOp::JoinGuest(2))
        .chain(to_j())
        .chain([SOp::JeopardyPickOpen, SOp::BuzzNonRep, SOp::BuzzRep(false), SOp::BuzzRep(true), SOp::JeopardyJudge(false), SOp::JeopardyJudge(false), SOp::JeopardyBack])
        .chain([SOp::JeopardyPickOpen, SOp::BuzzRepStale, SOp::SwapRep(false), SOp::BuzzRep(false), SOp::JeopardyJudge(true), SOp::JeopardyBack, SOp::Next])
        .chain(to_j())
        .chain([SOp::JeopardyPickOpen, SOp::BuzzRep(false), SOp::JeopardyJudge(true), SOp::JeopardyBack, SOp::Next])
        .collect();
    let mut seen: Vec<(SOp, ShowStateSnapshot, ShowStateSnapshot)> = Vec::new();
    for (i, op) in walk.iter().copied().enumerate() {
        // Swap needs two eligible Gold reps. A shuffled clue about Alice
        // excludes her, so select a subject-free square for this control.
        let op = if matches!(walk.get(i + 1), Some(SOp::BuzzRepStale)) {
            let board = lobby::host_cues(state).await.jeopardy_board.unwrap();
            let square = board.categories.iter().enumerate().find_map(|(c, col)| {
                col.clues.iter().position(|q| !q.solved && q.subject_seat_id.is_none()).map(|r| SOp::JeopardyPick(c, r))
            });
            let Some(pick) = square else { return vec!["SH16 control: no eligible square for Swap Rep".into()] };
            pick
        } else { op };
        let before = before_op(state, &r, op).await;
        exec(state, &mut r, op).await;
        for (p, d) in check(state, &mut r, op, &before).await {
            fails.push(format!("SH16 control {op:?} tripped {p}: {d}"));
        }
        seen.push((op, before.show, lobby::snapshot(state).await.show_state));
    }
    let kind = seen.iter().find(|(op, ..)| matches!(op, SOp::JeopardyPickOpen)).and_then(|(_, b, _)| b.view.quiz()?.prompt.as_ref().map(|p| p.kind));
    if kind != Some(RoundKind::PersonalJeopardy) {
        fails.push(format!("SH16 control: Act 3 round {jr} (the last) is {kind:?}, not Personal Jeopardy"));
        return fails;
    }
    let phase_after = |i: usize| seen.get(i).and_then(|(_, _, a)| jeopardy_of(a)).map(|j| j.phase);
    let at = |op: SOp, nth: usize| seen.iter().enumerate().filter(|(_, (o, ..))| format!("{o:?}") == format!("{op:?}")).nth(nth).map(|(i, _)| i);
    if at(SOp::BuzzNonRep, 0).and_then(phase_after) != Some(JeopardyPhase::Clue) {
        fails.push(format!("SH16 control: the non-rep's buzz was not refused (phase {:?})", at(SOp::BuzzNonRep, 0).and_then(phase_after)));
    }
    if at(SOp::BuzzRepStale, 0).and_then(phase_after) != Some(JeopardyPhase::Clue) {
        fails.push(format!("SH16 control: a buzz tagged with the previous clue was not refused (phase {:?})", at(SOp::BuzzRepStale, 0).and_then(phase_after)));
    }
    if at(SOp::BuzzRep(false), 0).and_then(phase_after) != Some(JeopardyPhase::Answering) {
        fails.push(format!("SH16 control: Gold's rep buzzed but nobody is answering ({:?})", at(SOp::BuzzRep(false), 0).and_then(phase_after)));
    }
    let swapped = at(SOp::SwapRep(false), 0).map(|i| (reps_of(&seen[i].1), reps_of(&seen[i].2)));
    if !swapped.as_ref().is_some_and(|(b, a)| b[0].is_some() && a[0].is_some() && b[0] != a[0]) {
        fails.push(format!("SH15/SH16 control: Swap Rep did not hand Gold's buzzer to Gus/Alice: {swapped:?}"));
    }
    let reveals: Vec<RevealData> = seen
        .iter()
        .filter(|(_, b, a)| jeopardy_of(b).is_some() && b.view.step().is_open() && a.view.step().is_reveal() && round_of(b) == round_of(a))
        .filter_map(|(_, _, a)| a.view.quiz()?.reveal_data.clone())
        .collect();
    let template = reveals.first().cloned();
    match reveals.as_slice() {
        [first, replay] => {
            if first.points.is_empty() || first.already_scored {
                fails.push(format!("SH16 control: End Jeopardy did not pay Gold's total: {first:?}"));
            }
            if !replay.points.is_empty() || !replay.already_scored {
                fails.push(format!("SH16 control: the replayed board (points on it) paid again: {replay:?}"));
            }
        }
        other => fails.push(format!("SH16 control: expected 2 Jeopardy reveals (first, replay), saw {}", other.len())),
    }

    // Non-vacuity, on a clue that is up.
    let mut r = fresh(world).await;
    for op in std::iter::once(SOp::JoinGuest(2)).chain(to_j()).chain([SOp::JeopardyPick(0, 0)]) {
        exec(state, &mut r, op).await;
    }
    let clue = lobby::snapshot(state).await.show_state;
    let cues = lobby::host_cues(state).await;
    let own = lobby::ownership(state).await;
    let seats: BTreeSet<String> = own.seats.iter().map(|(s, _)| s.clone()).collect();
    let connected: BTreeSet<String> = own.seats.iter().filter(|(_, c)| c.is_some()).map(|(s, _)| s.clone()).collect();
    let Some(j) = jeopardy_of(&clue).cloned() else {
        fails.push("SH16 control: no clue up after show-jeopardy-pick {0,0}".into());
        return fails;
    };
    if let Some(e) = jeopardy_shape_error(&clue, &cues, &seats, &connected) {
        fails.push(format!("SH16 checker: the sound open clue was flagged: {e}"));
    }
    let secret = open_answers(&cues);
    let frame = serde_json::to_value(&clue).unwrap();
    if let Some(e) = jeopardy_leak(&frame, &secret) {
        fails.push(format!("SH3 checker: the sound open clue frame was flagged: {e}"));
    }
    let key = host_clue(&cues, active_at(&j)).map(|c| c.answer.clone()).unwrap_or_default();
    let tamper = |f: &dyn Fn(&mut Value)| {
        let mut x = frame.clone();
        f(&mut x);
        x
    };
    let leaks = [
        ("an `answer` on the open clue", tamper(&|x| x["jeopardy"]["active"]["answer"] = json!(key.clone()))),
        ("the clue's subjectSeatId", tamper(&|x| x["jeopardy"]["active"]["subjectSeatId"] = json!(r.a.clone()))),
        ("nominator before the clue is over", tamper(&|x| x["jeopardy"]["nominatorName"] = json!("Secret"))),
        ("revealedAnswer before the clue is over", tamper(&|x| x["jeopardy"]["revealedAnswer"] = json!(key.clone()))),
        ("the open clue's answer in its text", tamper(&|x| x["jeopardy"]["active"]["clue"] = json!(key.clone()))),
        ("an unknown key on a square", tamper(&|x| x["jeopardy"]["categories"][0]["clues"][1]["k"] = json!("x"))),
        ("the GM's whole key", json!({"type": "show-state", "show": {"jeopardyBoard": cues.jeopardy_board.clone()}})),
    ];
    for (what, f) in leaks {
        if jeopardy_leak(&f, &secret).is_none() {
            fails.push(format!("SH3 checker: {what} in a room-visible frame was not flagged"));
        }
    }
    let with = |f: &dyn Fn(&mut ShowStateSnapshot)| {
        let mut s = clue.clone();
        f(&mut s);
        s
    };
    let jmut = |s: &mut ShowStateSnapshot, f: &dyn Fn(&mut JeopardyPublicState)| {
        if let ShowView::Act3HotSeat(q) = &mut s.view {
            if let Some(j) = q.jeopardy.as_mut() {
                f(j);
            }
        }
    };
    let bad_shapes = [
        ("livePicks", with(&|s| s.live_picks = Some(BTreeMap::new()))),
        ("a Gold rep off Gold", with(&|s| jmut(s, &|j| j.faceoff_gold_seat_id = j.teams.coral.first().cloned()))),
        ("an empty Gold rep slot with Gold players connected", with(&|s| jmut(s, &|j| j.faceoff_gold_seat_id = None))),
        ("a solved square with the clue still waiting", with(&|s| jmut(s, &|j| j.categories[0].clues[0].solved = true))),
    ];
    for (what, s) in bad_shapes {
        if jeopardy_shape_error(&s, &cues, &seats, &connected).is_none() {
            fails.push(format!("SH16 checker: {what} was not flagged"));
        }
    }
    // A non-rep's buzz that took the clue; the rep's own buzz that did not.
    let reps = reps_of(&clue);
    let non_rep = connected.iter().find(|s| !reps.contains(&Some((*s).clone()))).cloned();
    let answering = with(&|s| {
        jmut(s, &|j| {
            j.phase = JeopardyPhase::Answering;
            j.buzzed_seat_id = non_rep.clone();
            j.buzzed_team = non_rep.as_deref().and_then(|x| team_of(&j.teams, x));
        })
    });
    let before = |seat: Option<String>| Before { show: clue.clone(), recorded: vec![], revoked: None, leaving: None, press: None, seat, clock: 0, connected: connected.clone(), sentence_board: None, sitting_out: vec![] };
    if non_rep.is_none() || jeopardy_transition_error(SOp::BuzzNonRep, &before(non_rep.clone()), &answering, None, &BTreeSet::new()).is_none() {
        fails.push(format!("SH16 checker: a non-rep ({non_rep:?}) taking the clue was not flagged"));
    }
    if jeopardy_transition_error(SOp::BuzzRep(false), &before(reps[0].clone()), &clue, None, &BTreeSet::new()).is_none() {
        fails.push("SH16 checker: a rep's buzz that did not land was not flagged".into());
    }
    // PR #158: the Gold rep's buzz tagged with the previous clue took this one.
    let stale_took = with(&|s| {
        jmut(s, &|j| {
            j.phase = JeopardyPhase::Answering;
            j.buzzed_seat_id = reps[0].clone();
            j.buzzed_team = Some(FeudTeam::Gold);
        })
    });
    if reps[0].is_none() || jeopardy_transition_error(SOp::BuzzRepStale, &before(reps[0].clone()), &stale_took, None, &BTreeSet::new()).is_none() {
        fails.push(format!("SH16 checker: a stale-clue buzz taking the clue was not flagged (Gold rep {:?})", reps[0]));
    }
    // PR #158: a rebound handed to a phone that left while a teammate is online.
    let gold_rep = j.faceoff_gold_seat_id.clone();
    let rebound = with(&|s| {
        jmut(s, &|j| {
            j.phase = JeopardyPhase::Rebound;
            j.buzzed_seat_id = gold_rep.clone();
            j.buzzed_team = Some(FeudTeam::Gold);
            j.tried_teams = vec![FeudTeam::Coral];
        })
    });
    let gone: BTreeSet<String> = connected.iter().filter(|s| Some(*s) != gold_rep.as_ref()).cloned().collect();
    let teammates = jeopardy_of(&rebound).map(|j| eligible(&j.teams, FeudTeam::Gold, &gone, None)).unwrap_or_default();
    if teammates.is_empty() || !jeopardy_shape_error(&rebound, &cues, &seats, &gone).is_some_and(|e| e.contains("answers next")) {
        fails.push(format!("SH16 checker: a rebound to Gold's departed rep {gold_rep:?} (teammates online {teammates:?}) was not flagged"));
    }
    let mut paid = j.clone();
    paid.team_scores.gold = 400;
    let Some(template) = template else {
        return fails;
    };
    let rd = RevealData { points: BTreeMap::new(), already_scored: false, ..template };
    let credited = Ledger::of_teams(&paid.teams, [400, 0]);
    if jeopardy_reveal_error(&paid, Some(&rd), false, &credited).is_none() {
        fails.push("SH16 checker: a first reveal paying nobody with 400 on the board was not flagged".into());
    }
    let mut greedy = rd.clone();
    greedy.points = paid.teams.gold.iter().map(|s| (s.clone(), 400)).collect();
    if jeopardy_reveal_error(&paid, Some(&greedy), true, &credited).is_none() {
        fails.push("SH16 checker: a replay paying again was not flagged".into());
    }
    // PR #164: the earner left and a newcomer took the team's place: paying
    // the team as it is now (the old live-roster payout) is flagged.
    let earners = Ledger::of_teams(&FeudTeams { gold: vec!["guest-gone".into()], coral: vec![] }, [400, 0]);
    let live = RevealData { points: paid.teams.gold.iter().map(|s| (s.clone(), 400)).collect(), ..rd.clone() };
    if live.points.contains_key("guest-gone") || jeopardy_reveal_error(&paid, Some(&live), false, &earners).is_none() {
        fails.push("SH16 checker: paying the live roster instead of the players who earned it was not flagged".into());
    }
    let before = before_op(state, &r, SOp::Move(0)).await;
    let _ = state.lobby.tx.send(RoomServerMessage::ShowJeopardySubject { round_id: round_of(&clue).unwrap_or_default(), category: 0, row: 0 });
    if !check(state, &mut r, SOp::Move(0), &before).await.iter().any(|(p, _)| *p == "SH3") {
        fails.push("SH3 checker: a broadcast of show-jeopardy-subject was not flagged".into());
    }
    fails
}

async fn feud_self_check(world: &World) -> Vec<String> {
    set_deck(world, true).await;
    let fails = feud_controls(world).await;
    set_deck(world, false).await;
    fails
}

async fn feud_controls(world: &World) -> Vec<String> {
    let mut fails = Vec::new();
    let state = &world.state;
    let mut r = fresh(world).await;
    // Who Wrote That?!: Alice names the author. The tied Survey Says!: Alice
    // and Bob name DIFFERENT #1 answers. Then jumps back replay both (the
    // author round unanswered), which must pay nothing.
    let (wwt, tie) = (a3_title(FEUD[0].title), a3_title(FEUD[1].title));
    let walk: Vec<SOp> = vec![
        SOp::Jump(ShowPhase::Act3HotSeat),
        SOp::JumpRound(wwt),
        SOp::AnswerRight(0),
        SOp::AnswerWrong(1),
        SOp::Next,
        SOp::JumpRound(tie),
        SOp::AnswerRight(0),
        SOp::AnswerTie(1),
        SOp::Next,
        SOp::JumpRound(wwt),
        SOp::Next,
        SOp::JumpRound(tie),
        SOp::AnswerTie(0),
        SOp::Next,
    ];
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
        fails.push(format!("SH12 control: the seeded Feud rounds were not reached at Act 3 rounds {wwt}/{tie} (open kinds seen: {kinds:?})"));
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
    for op in [SOp::Jump(ShowPhase::Act3HotSeat), SOp::JumpRound(a3_title(FEUD[0].title))] {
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

#[cfg(test)]
mod tests {
    use super::*;

    /// PR #173 SH3 report: a guest's seat grace runs out on the same clock jump that walks a Goal Bingo row. The
    /// expired guest's room snapshot goes out first, at the pre-walk version, with the row still hidden; the walk's
    /// frame follows with the row stamped. Only the later frame answers to the post-walk model.
    #[test]
    fn a_guest_expiring_on_a_walk_beat_is_no_leak() {
        let base = crate::world::build_baseline();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let world = new_world(&base);
        rt.block_on(set_deck(&world, false));
        let ops = [SOp::Jump(ShowPhase::Act5WrappedBingo), SOp::Next, SOp::Next, SOp::Next, SOp::JoinGuest(2), SOp::Close(2), SOp::JoinA(1), SOp::Tick(61_000)];
        let found = rt.block_on(scenario(&world, &ops));
        assert!(found.is_none(), "{found:?}");
    }
}

/// Exercise the real engine on a dated receipt, a fallback clip and a surveyed wall.
/// Keep these inputs independent of the classic-deck sequence alphabet.
fn playback_control() -> Result<(), String> {
    use rewind_rumble_server::model::{AssignedAct, MediaKind, SubmissionItem, SubmissionStatus, SurveyAnswer, SurveyQuestion, SurveyQuestionKind};
    use rewind_rumble_server::show::{AnswerInput, DeckSource, SeatRef, ShowCtx, ShowEngine, ShowError, ShowGmCommand};
    let seats = ["a", "b"].map(|id| SeatRef { id: id.into(), name: format!("Player {id}") });
    let ctx = ShowCtx { seats: &seats, now_ms: 1000, timers: TimerConfig::default() };
    let mut src = DeckSource {
        members: seats.iter().map(|s| (s.id.clone(), s.name.clone())).collect(),
        media: vec![SubmissionItem {
            id: "photo".into(), member_id: "a".into(), member_name: "Player a".into(), kind: MediaKind::Photo,
            mime_type: "image/jpeg".into(), size_bytes: 1, media_url: "/photo".into(), happened_at: Some("2026-07-01".into()),
            caption: "summer story".into(), trivia_prompt: None, freeze_at_sec: None, status: SubmissionStatus::Approved,
            assigned_act: AssignedAct::Receipts, exif_stripped: true, created_at: "2026-12-01".into(),
        }],
        survey_questions: vec![SurveyQuestion { id: "wall".into(), kind: SurveyQuestionKind::Open, prompt: "Best line?".into(), choices: vec![], allow_custom_answer: false }],
        survey_answers: seats.iter().map(|s| SurveyAnswer {
            question_id: "wall".into(), member_id: s.id.clone(), member_name: s.name.clone(), selected_choice: None,
            custom_answer: Some(format!("line {}", s.id)), target_member_id: None, note: None, updated_at: "x".into(),
        }).collect(),
        ..Default::default()
    };
    d38_control(src.clone())?;
    // With a clip, Freeze Frame and the Act 4 wall both still play.
    src.media.push(SubmissionItem {
        id: "clip".into(), kind: MediaKind::Video, assigned_act: AssignedAct::FreezeFrame,
        freeze_at_sec: Some(1.0), ..src.media[0].clone()
    });
    let mut e = ShowEngine::default();
    let gm = |e: &mut ShowEngine, cmd| e.gm(&cmd, Some(&src), &ctx).map_err(|err| format!("{err:?}"));
    let next = |e: &mut ShowEngine| gm(e, ShowGmCommand::ShowNext { expect_version: None });
    for phase in [ShowPhase::Act1Receipts, ShowPhase::Act2FreezeFrame, ShowPhase::Act3HotSeat] {
        for replay in [false, true] {
            gm(&mut e, ShowGmCommand::ShowJumpAct { phase })?;
            next(&mut e)?;
            let open = e.public_snapshot();
            let rid = round_of(&open).ok_or("no round")?;
            if phase == ShowPhase::Act1Receipts {
                let public = serde_json::to_string(&open).unwrap();
                if public.contains("2026-07-01") || public.contains("summer story") || public.contains("actualValue") || e.host_cues().actual_value != Some(182) {
                    return Err("date privacy or host cue".into());
                }
                for day in 0..=366 {
                    let input = AnswerInput { day_of_year: Some(day), ..Default::default() };
                    if e.submit_answer(&seats[0], &rid, input).is_ok() != (1..=365).contains(&day) {
                        return Err(format!("date range {day}"));
                    }
                }
                for (s, day) in seats.iter().zip([182, 122]) {
                    e.submit_answer(s, &rid, AnswerInput { day_of_year: Some(day), ..Default::default() }).map_err(|err| format!("{err:?}"))?;
                }
                next(&mut e)?;
                let shown = e.public_snapshot();
                let rd = shown.view.quiz().and_then(|q| q.reveal_data.as_ref()).ok_or("missing date reveal")?;
                if rd.actual_date.as_deref() != Some("2026-07-01") || rd.already_scored != replay || shown.scores.get("a") != Some(&1300) || shown.scores.get("b") != Some(&500) {
                    return Err("date scoring or replay".into());
                }
                continue;
            }
            if phase == ShowPhase::Act2FreezeFrame {
                for s in &seats {
                    e.sentence_submit(s, &rid, &s.id, &ctx).map_err(|err| format!("{err:?}"))?;
                }
                next(&mut e)?;
            }
            let voting = e.public_snapshot();
            let play = sentence_of(&voting).ok_or("missing vote")?;
            if play.stage != SentenceStage::Voting || play.entries.len() != 2 || play.entries.iter().any(|x| x.name.is_some() || x.seat_id.is_some() || x.votes.is_some() || x.crowned) {
                return Err("invalid anonymous ballot".into());
            }
            let mine = e.sentence_mine(&seats);
            if mine.len() != 2 || e.sentence_vote(&seats[0], &rid, &mine[0].2, &ctx) != Err(ShowError::SelfVote) {
                return Err("own entry".into());
            }
            e.sentence_vote(&seats[1], &rid, &mine[0].2, &ctx).map_err(|err| format!("{err:?}"))?;
            let board = e.host_cues().sentence_board.ok_or("missing host board")?;
            next(&mut e)?;
            let shown = e.public_snapshot();
            let rd = shown.view.quiz().and_then(|q| q.reveal_data.as_ref()).ok_or("missing reveal")?;
            if let Some(err) = sentence_reveal_error(&board, sentence_of(&shown).ok_or("missing authors")?, rd, replay) {
                return Err(err);
            }
        }
    }
    Ok(())
}

fn d38_control(mut src: rewind_rumble_server::show::DeckSource) -> Result<(), String> {
    use rewind_rumble_server::show::{SeatRef, ShowCtx, ShowEngine, ShowGmCommand};
    let seats = ["a", "b"].map(|id| SeatRef { id: id.into(), name: format!("Player {id}") });
    let ctx = ShowCtx { seats: &seats, now_ms: 1000, timers: TimerConfig::default() };
    let mut e = ShowEngine::default();
    for i in 1..5 {
        src.media.push(rewind_rumble_server::model::SubmissionItem {
            id: format!("photo-{i}"), caption: format!("secret caption {i}"), ..src.media[0].clone()
        });
    }
    use rewind_rumble_server::model::{AssignedAct, PromptCategory, PromptSubmission, SubmissionStatus};
    for (id, text) in [("linked", "Baked bread"), ("unlinked", "Secret response")] {
        src.prompts.push(PromptSubmission {
            id: id.into(), member_id: "a".into(), member_name: "Player a".into(),
            category: PromptCategory::BragOrDisaster, prompt_text: String::new(), answer_text: text.into(),
            about_member_id: None, about_name: None, status: SubmissionStatus::Approved,
            assigned_act: AssignedAct::Unassigned, created_at: "x".into(),
        });
    }
    src.feud.survey_says.push(rewind_rumble_server::feud::SurveySaysRound {
        id: "imported-wall".into(), prompt: "Best line?".into(), respondents: 2,
        answers: ["First", "Second"].map(|s| rewind_rumble_server::feud::SurveySaysAnswer {
            label: s.into(), count: 1,
        }).to_vec(),
    });
    src.jeopardy = Some(serde_json::from_value(json!({"categories": vec![json!({
        "title": "Who?", "clues": vec![json!({"clue": "Secret\nresponse by Anonymous\tauthor", "answer": "Secret response", "nominatorName": "Anonymous author"}); 4]
    }); 4]})).unwrap());
    src.jeopardy.as_mut().unwrap().categories[0].clues[0].prompt_id = Some("linked".into());
    let gm = |e: &mut ShowEngine, cmd| e.gm(&cmd, Some(&src), &ctx).map_err(|err| format!("{err:?}"));
    let next = |e: &mut ShowEngine| gm(e, ShowGmCommand::ShowNext { expect_version: None });
    gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts })?;
    let at = e.host_cues().rounds.iter().position(|r| r.kind == RoundKind::GuessCaption).ok_or("missing guess round")?;
    gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: at, expect_version: None })?;
    let guess = json!(e.public_snapshot()).to_string();
    for kind in [RoundKind::CaptionThis, RoundKind::FakeCaption] {
        let at = e.host_cues().rounds.iter().position(|r| r.kind == kind).ok_or("missing caption round")?;
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: at, expect_version: None })?;
        let writing = e.public_snapshot();
        if json!(writing).to_string().contains("secret caption") { return Err("caption visible while writing".into()); }
        let rid = round_of(&writing).ok_or("missing caption id")?;
        if kind == RoundKind::FakeCaption {
            let photo = writing.view.quiz().and_then(|q| q.prompt.as_ref()).and_then(|p| p.media.as_ref()).ok_or("missing photo")?;
            let truth = &src.media.iter().find(|m| m.id == photo.media_id).ok_or("unknown photo")?.caption;
            if guess.contains(truth) { return Err("Guess Caption exposed a later truth".into()); }
            if !matches!(e.sentence_submit(&seats[0], &rid, truth, &ctx), Err(rewind_rumble_server::show::ShowError::InvalidAnswer(_))) {
                return Err("Fake Caption accepted the truth".into());
            }
        }
        for seat in &seats {
            e.sentence_submit(seat, &rid, &seat.name, &ctx).map_err(|err| format!("{err:?}"))?;
        }
        next(&mut e)?;
        let frame = json!(e.public_snapshot());
        let ballot = frame["sentence"]["entries"].as_array().ok_or("no caption ballot")?;
        if ballot.len() != 2 + usize::from(kind == RoundKind::FakeCaption)
            || ballot.iter().any(|x| strict_keys(x, "caption", &["id", "number", "text"], &[]).is_some())
            || has_key(&frame, "truthId") || has_key(&frame, "truthEntryId")
            || frame.to_string().matches("secret caption").count() != usize::from(kind == RoundKind::FakeCaption) {
            return Err(format!("anonymous caption ballot violated: {frame}"));
        }
        next(&mut e)?;
    }
    gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act2FreezeFrame })?;
    next(&mut e)?;
    if !e.public_snapshot().view.quiz().is_some_and(|q| q.survey_mode && q.prompt.as_ref().is_some_and(|p| p.kind == RoundKind::OpenWall)) {
        return Err("missing Act 2 wall".into());
    }
    gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat })?;
    let rounds = e.host_cues().rounds;
    if rounds.iter().any(|r| matches!(r.kind, RoundKind::OpenWall | RoundKind::SurveySays)) { return Err("duplicate wall".into()); }
    gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards })?;
    if json!(e.public_snapshot())["highlights"].as_array().map(Vec::len) != Some(2) {
        return Err("a reserved clue suppressed an unplayed highlight".into());
    }
    gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat })?;
    let at = rounds.iter().position(|r| r.kind == RoundKind::PersonalJeopardy).ok_or("missing grid")?;
    gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: at, expect_version: None })?;
    for col in 0..4 {
        for row in 0..4 {
            gm(&mut e, ShowGmCommand::ShowJeopardyPick { category: col, row, expect_version: None })?;
            let open = json!(e.public_snapshot());
            if let Some(err) = jeopardy_leak(&open, &["Secret response".into(), "Anonymous author".into()]) { return Err(err); }
            if open["jeopardy"]["active"]["value"] != JEOPARDY_VALUES[row] { return Err("wrong row value".into()); }
            gm(&mut e, ShowGmCommand::ShowJeopardySkip { expect_version: None })?;
            let reveal = json!(e.public_snapshot());
            if reveal["jeopardy"]["nominatorName"] != "Anonymous author" { return Err("missing reveal author".into()); }
            gm(&mut e, ShowGmCommand::ShowJeopardyBack { expect_version: None })?;
        }
    }
    gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards })?;
    let finale = json!(e.public_snapshot());
    if finale["highlights"].as_array().map(Vec::len) != Some(1) || finale["highlights"][0]["text"] != "Secret response" {
        return Err("only an explicitly linked, opened clue should consume a highlight".into());
    }
    Ok(())
}
