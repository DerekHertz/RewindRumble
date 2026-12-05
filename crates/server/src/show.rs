//! Phase 3/4 host-paced live show: a pure, deterministic state machine.
//!
//! [`ShowEngine`] owns no sockets, clocks or files. The live room
//! (`crate::lobby`) feeds it GM commands, player inputs, the connected seats
//! and the current time, and broadcasts what it returns. That keeps every
//! transition unit-testable and lets `verification/blind-drop-explorer` drive
//! the exact code the sockets use.
//!
//! Design rules:
//! * The internal [`Stage`] is a nested enum, so an impossible phase/step pair
//!   cannot be stored, and the wire views are built from it by one function.
//! * **Spoiler safety by construction:** [`ShowPrompt`] (what `/ws/room` sees
//!   while answers are open) has no answer-key field at all. Answer keys appear
//!   only in [`RevealData`] (built only for a revealed round) and in
//!   [`HostCues`], which the room sends only to `/ws/gm` connections.
//! * Phase, step, `version` and scores change only through GM commands
//!   ([`ShowEngine::gm`]) and the D-24 auto-reveal ([`ShowEngine::tick`]),
//!   which runs the very same version-guarded `show-reveal` path. Player
//!   inputs only record answers, co-op progress, reactions and (D-24) arm the
//!   "Everyone's in!" beat.
//! * **D-24 round timer:** an open quiz round carries a countdown (45s choice,
//!   60s write-in). The engine stores a deadline, never a ticking counter, so
//!   `remainingMs` is exact for any `now` without per-second broadcasts.
//! * Points for a round are granted once per run (`scored` set), so a GM
//!   double-click, a jump back, or a seat reclaim can never double-count or
//!   lose them. A revealed round stores the points it actually awarded, so a
//!   replayed round shows `{}` (and `alreadyScored`) rather than phantom
//!   points. Scores are keyed by seat (member) id, never by socket.
//! * Every visit to a round gets its own `roundId` (`…#v2` on a replay), so an
//!   answer still in flight from an earlier visit is `stale_round`.
//! * Choice order and the Over/Under line direction come from a per-run OS
//!   CSPRNG nonce ([`ShowEngine::default`]), never from the public `roundId`.
//!   [`ShowEngine::with_seed`] makes them reproducible for tests and the explorer.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::lobby::{LobbyEmoteKind, RoomPhase};
use crate::model::{
    AssignedAct, ChatStatsSummary, MediaKind, PromptSubmission, SubmissionItem, SubmissionStatus,
    SpiceLevel, SurveyAnswer, SurveyPresetId, SurveyQuestion, SurveyQuestionKind, ToyHatId,
};
use crate::feud::FeudBank;

/// Optional Goal Bingo cards in the data dir (written by GM Studio's bingo editor).
pub const BINGO_FILE: &str = "bingo.json";
pub const MAX_TEXT_ANSWER_CHARS: usize = 140;
const MAX_RECEIPTS_ROUNDS: usize = 8;
/// D-29: after the reveal auto-advanced, an unversioned pacing command
/// arriving within this window was aimed at the reveal (sent before the GM saw
/// the new step), so it is `stale_version` instead of acting on the new step.
const AUTO_ADVANCE_GRACE_MS: i64 = 3_000;
const MAX_FREEZE_ROUNDS: usize = 4;
const MAX_HOT_SEAT_ROUNDS: usize = 15;
/// D-27: imported Family Feud rounds reserve up to this many Hot Seat slots.
const MAX_FEUD_HOT_SEAT_ROUNDS: usize = 8;
/// "Survey Says!" shows the top answers as the 4 big buttons.
const SURVEY_SAYS_CHOICES: usize = 4;
const MAX_CHAT_OVER_UNDER: usize = 4;
const MAX_BINGO_CARDS: usize = 30;
const BINGO_CELLS: usize = 25;
const MAX_CHOICE_MEMBERS: usize = 12;
/// Counts (chat stats, totals) are clamped here before any arithmetic, so an
/// Over/Under line `n + 0.5` and every award value stay exact in an `f64` and
/// in a JavaScript number.
pub const MAX_SAFE_COUNT: u64 = 1 << 50;
pub const REACTION_COOLDOWN_MS: i64 = 300;
pub const DIAL_MAX: u8 = 10;
/// D-24: `show-timer-extend` adds between 1s and 2min per click ...
pub const TIMER_EXTEND_MIN_MS: u64 = 1_000;
pub const TIMER_EXTEND_MAX_MS: u64 = 120_000;
/// ... up to 10 minutes on the clock, or the round's own length when a
/// `RR_ROUND_TIMER_MS` override is longer. `+15s` never shortens the clock.
pub const TIMER_MAX_REMAINING_MS: u64 = 600_000;

/// D-24 round timer lengths. `Default` is the production pacing; the
/// `RR_ROUND_TIMER_MS` / `RR_ALL_IN_DELAY_MS` env overrides (see
/// `Config::from_env`) shorten it for fast deterministic tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TimerConfig {
    /// Tap/choice rounds.
    pub choice_ms: u64,
    /// Write-in (`allowText`) rounds.
    pub text_ms: u64,
    /// The "Everyone's in!" beat before the auto-reveal.
    pub all_in_delay_ms: u64,
    /// D-26: the celebratory beat between Act 4 hitting its goal (Mission
    /// Control fuel at 100%, vault charged) and the automatic advance / launch.
    pub coop_advance_ms: u64,
    /// D-30: how long one shouted Act 4 order stays open (env `RR_COOP_ORDER_MS`).
    pub coop_order_ms: u64,
    /// D-29: how long a scored quiz reveal stays up before the show advances
    /// by itself (env `RR_REVEAL_ADVANCE_MS`; `0` disables it entirely).
    pub auto_advance_ms: u64,
}

impl Default for TimerConfig {
    fn default() -> Self {
        TimerConfig { choice_ms: 45_000, text_ms: 60_000, all_in_delay_ms: 1_500, coop_advance_ms: 1_200, coop_order_ms: 12_000, auto_advance_ms: 7_000 }
    }
}

impl TimerConfig {
    /// `round_ms` (> 0) replaces both round lengths; `all_in_delay_ms` replaces the beat.
    pub fn with_overrides(round_ms: Option<u64>, all_in_delay_ms: Option<u64>) -> Self {
        let mut c = TimerConfig::default();
        if let Some(ms) = round_ms.filter(|ms| *ms > 0) {
            c.choice_ms = ms;
            c.text_ms = ms;
        }
        if let Some(ms) = all_in_delay_ms {
            c.all_in_delay_ms = ms;
        }
        c
    }

    fn round_ms(&self, allow_text: bool) -> u64 {
        if allow_text {
            self.text_ms
        } else {
            self.choice_ms
        }
    }
}

/// Points table (public so tests and the explorer can reason about scores).
pub mod points {
    pub const CORRECT: i64 = 1000;
    pub const FASTEST_BONUS: i64 = 100;
    pub const MAJORITY: i64 = 500;
    pub const OVER_UNDER: i64 = 500;
    pub const PARTICIPATION: i64 = 100;
    pub const TEAM: i64 = 300;
    pub const TEAM_FORCED: i64 = 150;
}

// ---------------------------------------------------------------------------
// Wire vocabulary (mirrors packages/protocol/src/show.ts)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize)]
pub enum ShowPhase {
    #[default]
    #[serde(rename = "lobby")]
    Lobby,
    #[serde(rename = "act1_receipts")]
    Act1Receipts,
    #[serde(rename = "act2_freeze_frame")]
    Act2FreezeFrame,
    #[serde(rename = "act3_hot_seat")]
    Act3HotSeat,
    #[serde(rename = "act4_save_2026")]
    Act4Save2026,
    #[serde(rename = "act5_wrapped_bingo")]
    Act5WrappedBingo,
    #[serde(rename = "finale_awards")]
    FinaleAwards,
}

impl ShowPhase {
    pub const ALL: [ShowPhase; 7] = [
        ShowPhase::Lobby,
        ShowPhase::Act1Receipts,
        ShowPhase::Act2FreezeFrame,
        ShowPhase::Act3HotSeat,
        ShowPhase::Act4Save2026,
        ShowPhase::Act5WrappedBingo,
        ShowPhase::FinaleAwards,
    ];

    /// The Phase 2 lobby's coarse phase label (kept for older clients).
    pub fn room_phase(self) -> RoomPhase {
        match self {
            ShowPhase::Lobby => RoomPhase::Lobby,
            ShowPhase::Act1Receipts => RoomPhase::Act1Receipts,
            ShowPhase::Act2FreezeFrame => RoomPhase::Act2FreezeFrame,
            ShowPhase::Act3HotSeat => RoomPhase::Act3Survey,
            ShowPhase::Act4Save2026 => RoomPhase::Act4Coop,
            ShowPhase::Act5WrappedBingo => RoomPhase::Act5OverUnder,
            ShowPhase::FinaleAwards => RoomPhase::FinaleAwards,
        }
    }

    pub fn from_room_phase(p: RoomPhase) -> Self {
        match p {
            RoomPhase::Lobby => ShowPhase::Lobby,
            RoomPhase::Act1Receipts => ShowPhase::Act1Receipts,
            RoomPhase::Act2FreezeFrame => ShowPhase::Act2FreezeFrame,
            RoomPhase::Act3Survey => ShowPhase::Act3HotSeat,
            RoomPhase::Act4Coop => ShowPhase::Act4Save2026,
            RoomPhase::Act5OverUnder => ShowPhase::Act5WrappedBingo,
            RoomPhase::FinaleAwards => ShowPhase::FinaleAwards,
        }
    }

    /// Every step this phase can be in (the only legal phase/step pairs).
    pub fn steps(self) -> &'static [ShowStep] {
        use ShowStep::*;
        match self {
            ShowPhase::Lobby => &[Idle],
            ShowPhase::Act1Receipts => &[Intro, Prompt, Reveal],
            ShowPhase::Act2FreezeFrame => &[Intro, Frozen, UnfrozenReveal],
            ShowPhase::Act3HotSeat => &[Intro, Vote, Reveal],
            ShowPhase::Act4Save2026 => &[Intro, Stage1Switchboard, Stage2VaultLaunch, Launched],
            ShowPhase::Act5WrappedBingo => &[Intro, OverUnder, OverUnderReveal, BingoSpotlight],
            ShowPhase::FinaleAwards => &[Podium],
        }
    }

    fn next_act(self) -> ShowPhase {
        match self {
            ShowPhase::Lobby => ShowPhase::Act1Receipts,
            ShowPhase::Act1Receipts => ShowPhase::Act2FreezeFrame,
            ShowPhase::Act2FreezeFrame => ShowPhase::Act3HotSeat,
            ShowPhase::Act3HotSeat => ShowPhase::Act4Save2026,
            ShowPhase::Act4Save2026 => ShowPhase::Act5WrappedBingo,
            ShowPhase::Act5WrappedBingo => ShowPhase::FinaleAwards,
            ShowPhase::FinaleAwards => ShowPhase::Lobby,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShowStep {
    Idle,
    Intro,
    Prompt,
    Reveal,
    Frozen,
    UnfrozenReveal,
    Vote,
    Stage1Switchboard,
    Stage2VaultLaunch,
    Launched,
    OverUnder,
    OverUnderReveal,
    BingoSpotlight,
    Podium,
}

impl ShowStep {
    /// Steps during which a round's answer key is public.
    pub fn is_reveal(self) -> bool {
        matches!(self, ShowStep::Reveal | ShowStep::UnfrozenReveal | ShowStep::OverUnderReveal)
    }
    /// Steps during which players may submit answers.
    pub fn is_open(self) -> bool {
        matches!(self, ShowStep::Prompt | ShowStep::Frozen | ShowStep::Vote | ShowStep::OverUnder)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OverUnderSide {
    Over,
    Under,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CoopStageId {
    Switchboard,
    Vault,
}

/// A co-op control input: a switch position or a dial number.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CoopValue {
    Bool(bool),
    Number(f64),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShowReaction {
    CrushedIt,
    NextYear,
    GoalpostMove,
    Applause,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoundKind {
    WhoSubmitted,
    GuessCaption,
    FunnyPrompt,
    CrowdPick,
    FreezeFrame,
    Wyr,
    Scenario,
    MostLikely,
    OverUnder,
    /// D-27 Act 3: which family member wrote this anonymous quote?
    WhoWroteThat,
    /// D-27 Act 3: guess the family's #1 pre-show answer.
    SurveySays,
}

/// Player (TV/phone) show messages on `/ws/room`. GM show commands are not
/// variants, so `/ws/room` cannot even parse them.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum ShowRoomCommand {
    ShowSubmitAnswer {
        round_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        choice_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        over_under: Option<OverUnderSide>,
    },
    ShowCoopInput {
        stage: CoopStageId,
        control_id: String,
        value: CoopValue,
        /// D-30: the `coopState.missionVisit` of the frame the phone acted on.
        /// Required for `switchboard` (a move from another visit is
        /// `stale_round`, so a delayed press never completes a later visit's
        /// order on a reused gadget id); ignored for `vault`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mission_visit: Option<u64>,
        /// D-30: the live order on this gadget that the move was made for
        /// (`null`/absent: none was showing). A switchboard move can only ever
        /// complete the order it names, so a total queued for an order that
        /// has since ended never scores the gadget's next one; ignored for `vault`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        order_id: Option<String>,
        /// D-30 dial only (absent from older clients): the phone's send
        /// number, higher than any it sent before. A dial move is applied
        /// only when `seq` is above the gadget's `dialAck`, which then becomes
        /// `seq`; a lower or repeated one changes nothing (see
        /// [`MissionControl::apply_input`]). Ignored for other gadgets.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        seq: Option<u64>,
    },
    ShowReact {
        reaction: ShowReaction,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum BingoAction {
    NextMember,
    SelectMember { member_id: String },
    StampAll,
    SpotlightCell { cell_index: usize },
}

/// GM show commands, accepted ONLY on `/ws/gm`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum ShowGmCommand {
    ShowStart,
    ShowJumpAct {
        phase: ShowPhase,
    },
    /// `expectVersion` (optional): ignore this click unless the show is still
    /// at that `version`, so a double-click advances once.
    ShowNext {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    ShowReveal {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    ShowSkip {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    ShowUnfreeze {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// `expectVersion` matters most here: one Force Launch skips one stage.
    ShowForceLaunch {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    ShowBingoAction {
        #[serde(flatten)]
        action: BingoAction,
    },
    ShowResetLobby,
    /// D-24: freeze (`true`) or resume (`false`) the open round's countdown.
    ShowTimerPause {
        paused: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// D-24: add time to the open round (clamped to 1s..=2min per click).
    ShowTimerExtend {
        add_ms: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// D-29: turn the post-reveal auto-advance on or off (default on).
    ShowSetAutoAdvance {
        enabled: bool,
    },
    /// #95: Mission Control stops waiting on this seat (a phone that went
    /// quiet). It gets no more orders this visit; the others play on.
    ShowCoopExcuse {
        seat_id: String,
    },
}

impl ShowGmCommand {
    /// Commands that may need a fresh deck built from the store.
    pub fn needs_deck(&self) -> bool {
        matches!(self, ShowGmCommand::ShowStart | ShowGmCommand::ShowJumpAct { .. })
    }

    /// The `version` this click was made against, for the pacing commands that carry one.
    pub fn expect_version(&self) -> Option<u64> {
        match self {
            ShowGmCommand::ShowNext { expect_version }
            | ShowGmCommand::ShowReveal { expect_version }
            | ShowGmCommand::ShowSkip { expect_version }
            | ShowGmCommand::ShowUnfreeze { expect_version }
            | ShowGmCommand::ShowForceLaunch { expect_version }
            | ShowGmCommand::ShowTimerPause { expect_version, .. }
            | ShowGmCommand::ShowTimerExtend { expect_version, .. } => *expect_version,
            ShowGmCommand::ShowStart
            | ShowGmCommand::ShowJumpAct { .. }
            | ShowGmCommand::ShowBingoAction { .. }
            | ShowGmCommand::ShowResetLobby
            | ShowGmCommand::ShowSetAutoAdvance { .. }
            | ShowGmCommand::ShowCoopExcuse { .. } => None,
        }
    }

    /// Commands that begin a new run or leave it: they always bump `version`,
    /// so a click queued against the previous run can never apply to the next.
    fn starts_or_ends_run(&self) -> bool {
        matches!(self, ShowGmCommand::ShowStart | ShowGmCommand::ShowResetLobby | ShowGmCommand::ShowJumpAct { phase: ShowPhase::Lobby })
    }

    /// D-29: commands that move the show to another step. Only these clear the
    /// post-auto-advance guard; the toggle, pause, `+15s` and bingo taps leave
    /// it armed so a delayed unversioned Next still cannot hit the new step.
    fn steps_show(&self) -> bool {
        matches!(
            self,
            ShowGmCommand::ShowNext { .. }
                | ShowGmCommand::ShowReveal { .. }
                | ShowGmCommand::ShowSkip { .. }
                | ShowGmCommand::ShowUnfreeze { .. }
                | ShowGmCommand::ShowJumpAct { .. }
                | ShowGmCommand::ShowStart
                | ShowGmCommand::ShowResetLobby
                | ShowGmCommand::ShowForceLaunch { .. }
        )
    }
}

// ---------------------------------------------------------------------------
// Public (spoiler-safe) views
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowMedia {
    pub media_id: String,
    pub kind: MediaKind,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub freeze_at_sec: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowChoice {
    /// Opaque (`c0`, `c1`, …), assigned after a seeded shuffle: it says nothing about correctness.
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member_id: Option<String>,
}

/// What players see while a round is open. There is deliberately no field
/// that could carry a correct answer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowPrompt {
    pub round_id: String,
    pub kind: RoundKind,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<ShowMedia>,
    pub choices: Vec<ShowChoice>,
    pub allow_text: bool,
    /// Over/Under: the line to bet against (always `n + 0.5`, never a tie).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    /// Who Wrote That?!: the anonymous quote (never its author).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChoiceTally {
    pub choice_id: String,
    pub label: String,
    pub count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextAnswer {
    pub seat_id: String,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SideTally {
    pub over: u32,
    pub under: u32,
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// Where one seat's final accepted answer sends its chibi at the reveal
/// (D-22 scatter). Deliberately carries no write-in text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RevealSeatPick {
    Choice {
        #[serde(rename = "choiceId")]
        choice_id: String,
    },
    OverUnder {
        side: OverUnderSide,
    },
    Text,
}

/// Built only for a revealed round, once, at the reveal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealData {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correct_choice_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correct_side: Option<OverUnderSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_value: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Live votes cast in the room.
    pub tally: Vec<ChoiceTally>,
    /// Hot Seat: the family's pre-submitted Unhinged Survey answers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub survey_tally: Option<Vec<ChoiceTally>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_tally: Option<SideTally>,
    /// Anonymous custom scenario answers from the survey.
    pub custom_answers: Vec<String>,
    pub text_answers: Vec<TextAnswer>,
    /// Majority pick(s); on a Most-Likely-To card this is the Hot Seat winner.
    pub majority_choice_ids: Vec<String>,
    pub winner_seat_ids: Vec<String>,
    /// Exactly what this reveal added to `scores` (empty on a replayed round).
    pub points: BTreeMap<String, i64>,
    /// This round was already scored earlier in the run (the GM jumped back).
    #[serde(default, skip_serializing_if = "is_false")]
    pub already_scored: bool,
    /// Each answering seat's final accepted pick for this round visit.
    /// Abstainers and spectators are absent.
    pub seat_picks: BTreeMap<String, RevealSeatPick>,
    /// Survey Says!: choice id → how many pre-show respondents gave that answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub survey_counts: Option<BTreeMap<String, u32>>,
    /// Survey Says!: how many people answered the prompt ("7 OF 9 SAID").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub survey_total: Option<u32>,
}

/// D-30 Mission Control gadget kinds (one per phone card).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GadgetKind {
    /// Spin it: the phone sends completed full turns since the grab.
    Crank,
    /// Pull it down: `true`.
    Lever,
    /// Hold it for 2s (the phone times the hold): `true`.
    BigButton,
    /// Tap it N times: the phone sends the taps in one burst.
    Squeeze,
    /// Set it to 0-10.
    Dial,
    /// Drag the plug to a socket: the index into `wireColors`.
    Wire,
}

pub const GADGET_KINDS: [GadgetKind; 6] = [GadgetKind::Crank, GadgetKind::Lever, GadgetKind::BigButton, GadgetKind::Squeeze, GadgetKind::Dial, GadgetKind::Wire];

/// One phone's tactile gadget. Only its owner's phone receives it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoopGadget {
    pub id: String,
    pub seat_id: String,
    pub kind: GadgetKind,
    /// Goofy name from the D-27 spice bank ("Turbo Noodle").
    pub label: String,
    /// Dial only: where it points now (0-10).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dial_value: Option<u8>,
    /// Dial only: the highest `seq` applied to this dial this visit (0:
    /// none). The phone holds its own value until this reaches its latest send.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dial_ack: Option<u64>,
    /// Wire only: this phone's socket colors, in order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wire_colors: Option<Vec<String>>,
}

/// What an order wants done to its gadget.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderWant {
    pub kind: GadgetKind,
    /// Crank turns / squeeze taps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u8>,
    /// Dial setting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<u8>,
    /// Wire socket color.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// D-30 shouted order. `text` / `want` reach ONLY the `shownToSeatId` phone
/// (the TV and the gadget's owner get the holder and the countdown), so the
/// room has to yell to each other.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoopOrder {
    pub id: String,
    pub gadget_id: String,
    pub owner_seat_id: String,
    pub shown_to_seat_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub want: Option<OrderWant>,
    pub total_ms: u64,
    pub remaining_ms: u64,
}

/// #98: Mission Control's fuel tank, the one state the TV, the GM remote and
/// every phone render from. It only ever moves forward:
/// `Filling` -> `Held` -> `Full`, or `Filling` -> `Full`.
/// - `Filling`: done orders add fuel, a miss drains a little, the order
///   target grows with late joiners.
/// - `Held`: the fuel is all in but `waitingOn` still names a seat. Fuel and
///   the target are frozen (a miss drains nothing); it leaves only for `Full`,
///   once nobody is waited on (they played, were excused, or dropped past the grace).
/// - `Full`: latched. Fuel 100, target and counters frozen, nobody waited on,
///   and a late joiner changes nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TankState {
    #[default]
    Filling,
    Held,
    Full,
}

/// #95: a seat Mission Control is still waiting on before the tank can fill.
/// Public: the TV and every phone show who still has to help.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoopWaiting {
    pub seat_id: String,
    pub name: String,
    /// Nobody has filled an order this seat held yet (it has to shout one out).
    pub needs_shout: bool,
    /// This seat has not filled someone else's order on its own gadget yet.
    pub needs_work: bool,
    /// The phone dropped; it stops blocking after [`SEAT_GRACE_MS`].
    #[serde(default, skip_serializing_if = "is_false")]
    pub offline: bool,
}

/// A finished order for the TV ticker (newest first). Public: it is over.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoopOrderResult {
    pub id: String,
    pub owner_seat_id: String,
    pub shown_to_seat_id: String,
    pub gadget_label: String,
    pub kind: GadgetKind,
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoopState {
    /// D-30: this phone's gadgets (empty on the TV and on every other phone).
    pub gadgets: Vec<CoopGadget>,
    /// D-30: live orders. The TV gets all of them without `text`/`want`; a
    /// phone gets the ones it holds or owns, with `text`/`want` only on the
    /// ones it holds.
    pub orders: Vec<CoopOrder>,
    /// D-30: which Mission Control visit this state belongs to. Stamped when
    /// the stage opens with the wall-clock millisecond it opened at (at least
    /// one past the previous visit), so it never repeats, not even across a
    /// server restart (the engine's `version` restarts at 0), and only changes
    /// when Mission Control is (re)entered (a GM toggle that bumps `version`
    /// mid-stage leaves it alone). Switchboard inputs must echo it. `0` = not
    /// opened yet.
    #[serde(default)]
    pub mission_visit: u64,
    /// Mission Control fuel, 0-100: below 100 while `Filling`, 99 while
    /// `Held`, 100 once `Full` (which opens the vault after the beat).
    pub fuel: u8,
    pub fuel_target: u8,
    pub orders_done: u32,
    pub orders_missed: u32,
    /// How many done orders fill the tank (scales with the room). Grows with
    /// late joiners only while `Filling`; frozen once `Held` or `Full`.
    pub orders_to_fill: u32,
    /// #98: where the tank is (see [`TankState`]). Every display derives its
    /// tank cues from this alone.
    #[serde(default)]
    pub tank: TankState,
    /// The latest finished orders, newest first (TV ticker).
    pub recent_orders: Vec<CoopOrderResult>,
    /// #95: who the tank is still waiting on, in join order (empty once
    /// `Full`). Every seat has to shout an order someone else filled AND
    /// fill someone else's order on its own gadget.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub waiting_on: Vec<CoopWaiting>,
    /// Deprecated pre-D-30 gauge names, kept equal to `fuel` for old readers.
    pub power: u8,
    pub stability: u8,
    /// D-26: the goal is met and the celebratory beat before the automatic
    /// advance (Mission Control -> vault) or launch (vault -> liftoff) is running.
    #[serde(default, skip_serializing_if = "is_false")]
    pub advancing: bool,
    pub switchboard_cleared: bool,
    pub switchboard_forced: bool,
    pub vault_charge: u32,
    pub vault_target: u32,
    pub vault_charged: bool,
    pub launched: bool,
    pub launch_forced: bool,
    pub contributor_seat_ids: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BingoCellState {
    Hidden,
    Done,
    NotDone,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BingoCellView {
    pub index: usize,
    pub text: String,
    /// `state` is whether the goal was achieved (`completed`).
    pub state: BingoCellState,
    /// A free space is public card layout: it always counts toward a line,
    /// never toward goals achieved.
    #[serde(default, skip_serializing_if = "is_false")]
    pub free_space: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BingoSpotlight {
    pub member_index: usize,
    pub total_members: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member_id: Option<String>,
    pub member_name: String,
    pub cells: Vec<BingoCellView>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spotlight_cell: Option<usize>,
    /// Complete lines (rows, columns, diagonals): every cell revealed done or a free space.
    pub revealed_lines: u32,
    pub reactions: BTreeMap<ShowReaction, u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AwardId {
    Champion,
    ReceiptsDetective,
    FastestFinger,
    HiveMind,
    HotSeatMagnet,
    ButtonMasher,
    TootMonarch,
    CrownKeeper,
    Chatterbox,
    NightOwl,
    BingoCrusher,
    CrowdFavorite,
    Survivor,
}

impl AwardId {
    fn title(self) -> &'static str {
        match self {
            AwardId::Champion => "2026 Champion",
            AwardId::ReceiptsDetective => "Receipts Detective",
            AwardId::FastestFinger => "Fastest Finger",
            AwardId::HiveMind => "Hive Mind",
            AwardId::HotSeatMagnet => "Hot Seat Magnet",
            AwardId::ButtonMasher => "Vault Button Masher",
            AwardId::TootMonarch => "Toot Monarch",
            AwardId::CrownKeeper => "Crown Keeper",
            AwardId::Chatterbox => "Group Chat Chatterbox",
            AwardId::NightOwl => "Night Owl",
            AwardId::BingoCrusher => "Goal Bingo Crusher",
            AwardId::CrowdFavorite => "Crowd Favorite",
            AwardId::Survivor => "Certified 2026 Survivor",
        }
    }
    fn blurb(self) -> &'static str {
        match self {
            AwardId::Champion => "Top of tonight's scoreboard",
            AwardId::ReceiptsDetective => "Most correct answers",
            AwardId::FastestFinger => "First to answer the most rounds",
            AwardId::HiveMind => "Agreed with the family majority most often",
            AwardId::HotSeatMagnet => "Most Most-Likely-To votes",
            AwardId::ButtonMasher => "Most mashes on the 2026 Gold Vault",
            AwardId::TootMonarch => "Most toots and mega rips in the lobby",
            AwardId::CrownKeeper => "Longest time wearing the crown",
            AwardId::Chatterbox => "Most messages in the family chat",
            AwardId::NightOwl => "Most messages between midnight and 5am",
            AwardId::BingoCrusher => "Most 2026 goals crushed",
            AwardId::CrowdFavorite => "Most cheers during Goal Bingo",
            AwardId::Survivor => "Made it through 2026. Barely.",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AwardWinner {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seat_id: Option<String>,
    pub name: String,
    pub value: i64,
    /// 1 = gold. Ties share a place.
    pub place: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Award {
    pub id: AwardId,
    pub title: String,
    pub blurb: String,
    pub winners: Vec<AwardWinner>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalAward {
    pub award_id: AwardId,
    pub title: String,
    pub blurb: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdleView {
    pub step: ShowStep,
}

/// Acts 1–3 and Act 5's Over/Under: intro → open round → reveal → …
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizView {
    pub step: ShowStep,
    pub round_index: usize,
    pub total_rounds: usize,
    /// Absent during `intro`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<ShowPrompt>,
    pub answered_seat_ids: Vec<String>,
    /// Present only in a reveal step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reveal_data: Option<RevealData>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoopView {
    pub step: ShowStep,
    pub coop_state: CoopState,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BingoView {
    pub step: ShowStep,
    pub bingo_spotlight: BingoSpotlight,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[allow(clippy::large_enum_variant)] // a short-lived wire view; boxing buys nothing
pub enum Act5View {
    Quiz(QuizView),
    Bingo(BingoView),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinaleView {
    pub step: ShowStep,
    pub awards: Vec<Award>,
    pub personal_awards: BTreeMap<String, PersonalAward>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "phase")]
pub enum ShowView {
    #[serde(rename = "lobby")]
    Lobby(IdleView),
    #[serde(rename = "act1_receipts")]
    Act1Receipts(QuizView),
    #[serde(rename = "act2_freeze_frame")]
    Act2FreezeFrame(QuizView),
    #[serde(rename = "act3_hot_seat")]
    Act3HotSeat(QuizView),
    #[serde(rename = "act4_save_2026")]
    Act4Save2026(CoopView),
    #[serde(rename = "act5_wrapped_bingo")]
    Act5WrappedBingo(Act5View),
    #[serde(rename = "finale_awards")]
    FinaleAwards(FinaleView),
}

impl ShowView {
    pub fn phase(&self) -> ShowPhase {
        match self {
            ShowView::Lobby(_) => ShowPhase::Lobby,
            ShowView::Act1Receipts(_) => ShowPhase::Act1Receipts,
            ShowView::Act2FreezeFrame(_) => ShowPhase::Act2FreezeFrame,
            ShowView::Act3HotSeat(_) => ShowPhase::Act3HotSeat,
            ShowView::Act4Save2026(_) => ShowPhase::Act4Save2026,
            ShowView::Act5WrappedBingo(_) => ShowPhase::Act5WrappedBingo,
            ShowView::FinaleAwards(_) => ShowPhase::FinaleAwards,
        }
    }
    pub fn step(&self) -> ShowStep {
        match self {
            ShowView::Lobby(v) => v.step,
            ShowView::Act1Receipts(v) | ShowView::Act2FreezeFrame(v) | ShowView::Act3HotSeat(v) => v.step,
            ShowView::Act4Save2026(v) => v.step,
            ShowView::Act5WrappedBingo(Act5View::Quiz(v)) => v.step,
            ShowView::Act5WrappedBingo(Act5View::Bingo(v)) => v.step,
            ShowView::FinaleAwards(v) => v.step,
        }
    }
    pub fn quiz(&self) -> Option<&QuizView> {
        match self {
            ShowView::Act1Receipts(v) | ShowView::Act2FreezeFrame(v) | ShowView::Act3HotSeat(v) => Some(v),
            ShowView::Act5WrappedBingo(Act5View::Quiz(v)) => Some(v),
            _ => None,
        }
    }
}

/// The spoiler-safe show state every `/ws/room` socket and `/api/room/info` sees.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowStateSnapshot {
    /// Bumps on every host transition (never on player input).
    pub version: u64,
    pub scores: BTreeMap<String, i64>,
    #[serde(flatten)]
    pub view: ShowView,
    /// D-24: present only while a quiz round is open.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub round_timer: Option<RoundTimerView>,
    /// D-29: whether scored reveals advance by themselves (GM toggle).
    #[serde(default)]
    pub auto_advance: bool,
    /// D-29: present only while a scored quiz reveal is counting down to the
    /// automatic `show-next` (`allIn` never set).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advance_timer: Option<RoundTimerView>,
    /// D-26: seat -> current pick, ONLY while an Act 3 Hot Seat vote is open
    /// (the chibis run to their coaster at once). Receipts and Freeze Frame
    /// never carry it: their picks stay secret until the reveal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_picks: Option<BTreeMap<String, RevealSeatPick>>,
}

/// D-24 countdown as the room sees it. Clients interpolate `remainingMs`
/// between frames while `!paused`; the server re-sends it on every change
/// (open, pause/resume, extend, all-in, reveal) and on join.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundTimerView {
    pub total_ms: u64,
    pub remaining_ms: u64,
    pub paused: bool,
    /// The 1.5s "Everyone's in!" beat before the auto-reveal.
    #[serde(default, skip_serializing_if = "is_false")]
    pub all_in: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum AnswerView {
    Choice { choice_id: String },
    Text { text: String },
    Side { side: OverUnderSide },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveAnswer {
    pub seat_id: String,
    pub answer: AnswerView,
}

/// GM-only cues (`/ws/gm`): the answer key BEFORE the reveal.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostCues {
    pub version: u64,
    pub phase: ShowPhase,
    pub step: ShowStep,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub round_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correct_choice_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correct_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_value: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correct_side: Option<OverUnderSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub survey_tally: Option<Vec<ChoiceTally>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub live_answers: Vec<LiveAnswer>,
    pub bingo_done_cells: Vec<usize>,
    pub next_hint: String,
}

/// A crowd reaction to broadcast to the TV.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReactionEvent {
    pub reaction: ShowReaction,
    /// The Goal Bingo card being cheered, if any.
    pub target_member_id: Option<String>,
}

// ---------------------------------------------------------------------------
// Errors and engine inputs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShowError {
    NotRunning,
    DeckUnavailable,
    StaleVersion,
    WrongStep,
    StaleRound,
    AnswersClosed,
    InvalidAnswer(&'static str),
    InvalidInput(&'static str),
    NotYourControl,
    UnknownMember,
    BadCell,
}

impl ShowError {
    pub fn code(&self) -> &'static str {
        match self {
            ShowError::NotRunning => "show_not_running",
            ShowError::DeckUnavailable => "deck_unavailable",
            ShowError::StaleVersion => "stale_version",
            ShowError::WrongStep => "wrong_step",
            ShowError::StaleRound => "stale_round",
            ShowError::AnswersClosed => "answers_closed",
            ShowError::InvalidAnswer(_) => "invalid_answer",
            ShowError::InvalidInput(_) => "invalid_input",
            ShowError::NotYourControl => "not_your_control",
            ShowError::UnknownMember => "unknown_member",
            ShowError::BadCell => "bad_cell",
        }
    }
    pub fn message(&self) -> String {
        match self {
            ShowError::NotRunning => "The show has not started".into(),
            ShowError::DeckUnavailable => "Could not build the show deck".into(),
            ShowError::StaleVersion => "The show already moved on (double click?)".into(),
            ShowError::WrongStep => "That does not apply right now".into(),
            ShowError::StaleRound => "That round is over".into(),
            ShowError::AnswersClosed => "Answers are closed for this round".into(),
            ShowError::InvalidAnswer(why) | ShowError::InvalidInput(why) => (*why).into(),
            ShowError::NotYourControl => "That control belongs to someone else".into(),
            ShowError::UnknownMember => "No Goal Bingo card for that member".into(),
            ShowError::BadCell => "No such bingo cell".into(),
        }
    }
}

/// Which audience a successful input changed things for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Unchanged,
    /// Only the GM's cues moved (a seat replaced its answer before the reveal):
    /// the public snapshot is identical, so nothing is broadcast to the room.
    HostCuesOnly,
    /// The public snapshot moved.
    Changed,
}

/// A seated player as the room knows them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeatRef {
    pub id: String,
    pub name: String,
}

/// What the room tells the engine about "now".
pub struct ShowCtx<'a> {
    /// Currently connected seats, in join order.
    pub seats: &'a [SeatRef],
    pub now_ms: i64,
    /// D-24 round timer lengths.
    pub timers: TimerConfig,
}

/// One `show-submit-answer` payload.
#[derive(Debug, Clone, Default)]
pub struct AnswerInput {
    pub choice_id: Option<String>,
    pub text: Option<String>,
    pub over_under: Option<OverUnderSide>,
}

/// Store data the deck is built from (copied before the room lock is taken).
#[derive(Debug, Clone, Default)]
pub struct DeckSource {
    /// `(id, name)` of every roster member.
    pub members: Vec<(String, String)>,
    pub media: Vec<SubmissionItem>,
    pub prompts: Vec<PromptSubmission>,
    pub survey_questions: Vec<SurveyQuestion>,
    pub survey_answers: Vec<SurveyAnswer>,
    pub chat_stats: Option<ChatStatsSummary>,
    pub bingo: Vec<BingoCardSource>,
    /// D-27 GM-approved Survey Says! / Who Wrote That?! rounds.
    pub feud: FeudBank,
    /// D-27 tone: picks the fallback Hot Seat deck when the GM's is empty.
    pub spice: SpiceLevel,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BingoCardSource {
    pub member_id: Option<String>,
    pub name: Option<String>,
    pub cells: Vec<BingoCellSource>,
}

/// One Goal Bingo square, as GM Studio's bingo editor saves it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BingoCellSource {
    pub text: String,
    /// The goal was achieved (counts toward goals crushed).
    pub completed: bool,
    /// Always marked for 5-in-a-row lines; counts as a goal only if `completed` too.
    pub free_space: bool,
}

/// Tolerant reader for `bingo.json`. Accepts what GM Studio's bingo editor
/// persists (`{ "cards": { "<memberId>": BingoCard }, "media": ... }`, a map
/// keyed by member id), the demo/import shape `{ "cards": [BingoCard...] }`
/// (or `boards`), and a bare `[BingoCard...]`. Each card has
/// `memberId`/`member_id` (a map key fills in a missing one), optional
/// `memberName`/`name`, and `cells` (or `goals`) as strings or objects with
/// `text`/`goal`/`label`, a `completed`/`done`/`achieved`/`stamped` flag or
/// `status: "done"`, and `freeSpace`/`free_space`/`free`. Anything unreadable
/// yields no cards; the show simply skips the Bingo spotlight.
pub fn parse_bingo(bytes: &[u8]) -> Vec<BingoCardSource> {
    use serde_json::Value;
    let Ok(v) = serde_json::from_slice::<Value>(bytes) else { return vec![] };
    let cards: Vec<(Option<&str>, &Value)> = match &v {
        Value::Array(a) => a.iter().map(|c| (None, c)).collect(),
        Value::Object(o) => match o.get("cards").or_else(|| o.get("boards")) {
            Some(Value::Array(a)) => a.iter().map(|c| (None, c)).collect(),
            Some(Value::Object(m)) => m.iter().map(|(k, c)| (Some(k.as_str()), c)).collect(),
            _ => vec![],
        },
        _ => vec![],
    };
    let str_of = |o: &serde_json::Map<String, Value>, keys: &[&str]| {
        keys.iter().find_map(|k| o.get(*k).and_then(|v| v.as_str())).map(|s| clean_text(s, MAX_TEXT_ANSWER_CHARS)).filter(|s| !s.is_empty())
    };
    let flag = |c: &serde_json::Map<String, Value>, keys: &[&str]| keys.iter().any(|k| c.get(*k).and_then(Value::as_bool) == Some(true));
    let cell_of = |cell: &Value| match cell {
        Value::String(s) => Some(BingoCellSource { text: clean_text(s, MAX_TEXT_ANSWER_CHARS), ..Default::default() }),
        Value::Object(c) => Some(BingoCellSource {
            text: str_of(c, &["text", "goal", "label", "title"]).unwrap_or_default(),
            completed: flag(c, &["completed", "done", "achieved", "stamped", "crushed"])
                || c.get("status").and_then(Value::as_str).is_some_and(|s| {
                    matches!(s.to_ascii_lowercase().as_str(), "done" | "completed" | "achieved" | "crushed" | "stamped")
                }),
            free_space: flag(c, &["freeSpace", "free_space", "free"]),
        }),
        _ => None,
    };
    cards
        .into_iter()
        .filter_map(|(key, c)| Some((key, c.as_object()?)))
        .take(MAX_BINGO_CARDS)
        .filter_map(|(key, o)| {
            let cells_v = o.get("cells").or_else(|| o.get("goals")).and_then(Value::as_array)?;
            let cells: Vec<BingoCellSource> = cells_v.iter().filter_map(cell_of).take(BINGO_CELLS).collect();
            let key = key.map(|k| clean_text(k, MAX_TEXT_ANSWER_CHARS)).filter(|k| !k.is_empty());
            (!cells.is_empty()).then(|| BingoCardSource {
                member_id: str_of(o, &["memberId", "member_id"]).or(key),
                name: str_of(o, &["memberName", "member_name", "name"]),
                cells,
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Deck
// ---------------------------------------------------------------------------

/// A choice label and, for a family-member choice, the member id.
type ChoiceLabel = (String, Option<String>);

#[derive(Debug, Clone, PartialEq)]
enum AnswerKey {
    /// One right answer (a choice id).
    Correct(String),
    /// Points for agreeing with the room's live majority.
    Majority,
    /// Points for matching the family's pre-submitted survey majority
    /// (falls back to the live majority when nobody filled the survey).
    Survey { counts: Vec<u32>, custom: Vec<String> },
    /// D-27 Survey Says!: points for naming a #1 pre-show answer (`top`, plus
    /// any tied with it). `counts` align with the round's choices.
    Feud { top: String, counts: Vec<u32>, total: u32 },
}

#[derive(Debug, Clone, PartialEq)]
struct ChoiceRound {
    id: String,
    kind: RoundKind,
    title: String,
    body: Option<String>,
    media: Option<ShowMedia>,
    choices: Vec<ShowChoice>,
    allow_text: bool,
    key: AnswerKey,
    /// Revealed with the answer (e.g. "Submitted by Rose").
    note: Option<String>,
    /// Who Wrote That?!: the quote shown with the open prompt.
    quote: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
struct OverUnderRound {
    id: String,
    question: String,
    /// The public line is `line_floor + 0.5`, so there is never a tie.
    line_floor: u64,
    /// Clamped to [`MAX_SAFE_COUNT`].
    actual: u64,
    unit: String,
}

impl OverUnderRound {
    /// Integer compare: `actual > floor + 0.5` exactly when `actual > floor`.
    fn correct(&self) -> OverUnderSide {
        if self.actual > self.line_floor {
            OverUnderSide::Over
        } else {
            OverUnderSide::Under
        }
    }
    fn line(&self) -> f64 {
        self.line_floor as f64 + 0.5
    }
}

/// `floor(actual * 0.8)` or `floor(actual * 1.25)` in integers: no float
/// rounding and no overflow (`actual` is at most [`MAX_SAFE_COUNT`]).
fn over_under_line_floor(actual: u64, lower: bool) -> u64 {
    if lower {
        actual * 4 / 5
    } else {
        actual + actual / 4
    }
}

#[derive(Debug, Clone, PartialEq)]
struct BingoCard {
    member_id: Option<String>,
    name: String,
    cells: Vec<BingoCellSource>,
}

impl BingoCard {
    fn key(&self) -> String {
        self.member_id.clone().unwrap_or_else(|| format!("name:{}", self.name))
    }
    /// Goals achieved; a free space counts only when it is `completed` too.
    fn done_count(&self) -> usize {
        self.cells.iter().filter(|c| c.completed).count()
    }
}

/// Everything one show run plays, built once at `show-start`. Round ids carry
/// only the public run number; every shuffle and line direction is seeded by
/// the run's secret nonce, so a round id says nothing about its answer.
#[derive(Debug, Clone, PartialEq)]
pub struct ShowDeck {
    run: u64,
    members: Vec<(String, String)>,
    receipts: Vec<ChoiceRound>,
    freeze: Vec<ChoiceRound>,
    hot_seat: Vec<ChoiceRound>,
    over_under: Vec<OverUnderRound>,
    bingo: Vec<BingoCard>,
    coop_seed: u64,
    /// D-30: picks Act 4's gadget name bank.
    spice: SpiceLevel,
    chatterbox: Option<(String, u64)>,
    night_owl: Option<(String, u64)>,
}

fn mix(key: u64, s: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325 ^ key.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    for b in s.bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h ^ (h >> 31)
}

fn shuffled<T>(mut v: Vec<T>, seed: u64) -> Vec<T> {
    let mut x = seed | 1;
    for i in (1..v.len()).rev() {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        v.swap(i, (x % (i as u64 + 1)) as usize);
    }
    v
}

/// Trims, turns control characters into spaces and caps the length.
fn clean_text(s: &str, max: usize) -> String {
    let s: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    s.trim().chars().take(max).collect()
}

/// Labels → choices with ids assigned AFTER the shuffle.
fn make_choices(items: Vec<(String, Option<String>)>) -> Vec<ShowChoice> {
    items
        .into_iter()
        .enumerate()
        .map(|(i, (label, member_id))| ShowChoice { id: format!("c{i}"), label, member_id })
        .collect()
}

fn choice_id_where(choices: &[ShowChoice], pred: impl Fn(&ShowChoice) -> bool) -> Option<String> {
    choices.iter().find(|c| pred(c)).map(|c| c.id.clone())
}

/// D-27 Survey Says! fillers for rounds with fewer than 4 real clusters
/// (0 survey votes, so they can never be the #1 answer).
const SURVEY_SAYS_DECOYS_COZY: [&str; 8] = [
    "Grandma's fruitcake",
    "An ugly Christmas sweater",
    "The TV remote",
    "A very long nap",
    "Hot cocoa",
    "The family dog",
    "Leftover pie",
    "A snow globe",
];
const SURVEY_SAYS_DECOYS_UNHINGED: [&str; 8] = [
    "A suspicious casserole",
    "Grandpa's dentures",
    "The family group chat",
    "Somebody's ex",
    "A wet sock",
    "Light tax fraud",
    "Uncle's browser history",
    "The good Tupperware",
];

fn survey_says_decoys(spice: SpiceLevel) -> &'static [&'static str; 8] {
    match spice {
        SpiceLevel::Cozy => &SURVEY_SAYS_DECOYS_COZY,
        SpiceLevel::Unhinged => &SURVEY_SAYS_DECOYS_UNHINGED,
    }
}

const FREEZE_DECOYS: [&str; 8] = [
    "Someone trips over absolutely nothing",
    "The dog steals the show",
    "Everyone screams at once",
    "Nothing. Absolutely nothing happens.",
    "A surprise cameo from Grandpa",
    "The cake does not survive",
    "Somebody yells \"I'm FINE\"",
    "Dramatic slow-motion fall",
];

const FALLBACK_SCENES: [(&str, &str); 2] = [
    ("Freeze! The family is lighting the birthday candles…", "Built-in scene: no clips this year, so use your imagination."),
    ("Freeze! Someone just said \"watch this\"…", "Built-in scene: famous last words."),
];

const FALLBACK_CROWD: [&str; 3] = [
    "Who had the most chaotic 2026?",
    "Who will be first to break a 2027 resolution?",
    "Who sends the most voice memos?",
];

const GENERIC_CROWD_CHOICES: [&str; 4] = ["The group chat", "The dog", "Whoever hosted", "Honestly? All of us"];

impl ShowDeck {
    /// `run` numbers the round ids; `nonce` (secret) seeds every shuffle.
    pub fn build(src: &DeckSource, run: u64, nonce: u64) -> Self {
        let members: Vec<(String, String)> = src.members.clone();
        let rid = |act: &str, i: usize| format!("r{run}-{act}-{i}");

        // Up to 4 member choices that always include `who`, seeded-shuffled.
        let member_choices = |who_id: &str, who_name: &str, seed: u64| -> Vec<ShowChoice> {
            let others: Vec<(String, Option<String>)> = shuffled(
                members.iter().filter(|(id, _)| id != who_id).map(|(id, n)| (n.clone(), Some(id.clone()))).collect(),
                seed,
            );
            let mut picks = vec![(who_name.to_string(), Some(who_id.to_string()))];
            picks.extend(others.into_iter().take(3));
            make_choices(shuffled(picks, seed.rotate_left(17)))
        };

        let live_media: Vec<&SubmissionItem> = src.media.iter().filter(|m| m.status != SubmissionStatus::Rejected).collect();
        let is_freeze = |m: &SubmissionItem| {
            m.kind == MediaKind::Video
                && (m.assigned_act == AssignedAct::FreezeFrame
                    || (m.assigned_act == AssignedAct::Unassigned && m.freeze_at_sec.is_some()))
        };
        let media_of = |m: &SubmissionItem, freeze: bool| ShowMedia {
            media_id: m.id.clone(),
            kind: m.kind,
            url: m.media_url.clone(),
            freeze_at_sec: if freeze { m.freeze_at_sec.filter(|s| s.is_finite() && *s >= 0.0) } else { None },
        };

        // Act 1: Receipts.
        let mut act1: Vec<&SubmissionItem> = live_media
            .iter()
            .copied()
            .filter(|m| matches!(m.assigned_act, AssignedAct::Receipts | AssignedAct::Unassigned) && !is_freeze(m))
            .collect();
        act1.sort_by_key(|m| m.assigned_act != AssignedAct::Receipts);
        let captions: Vec<String> = {
            let mut seen = BTreeSet::new();
            act1.iter()
                .map(|m| clean_text(&m.caption, MAX_TEXT_ANSWER_CHARS))
                .filter(|c| !c.is_empty() && seen.insert(c.clone()))
                .collect()
        };
        let mut receipts = Vec::new();
        for (i, m) in act1.iter().enumerate() {
            let id = rid("a1", receipts.len());
            let seed = mix(nonce, &id);
            let caption = clean_text(&m.caption, MAX_TEXT_ANSWER_CHARS);
            let note = Some(format!("Submitted by {}", m.member_name));
            if i % 2 == 1 && !caption.is_empty() && captions.len() >= 2 {
                let others: Vec<String> = shuffled(captions.iter().filter(|c| **c != caption).cloned().collect(), seed);
                let mut picks = vec![(caption.clone(), None)];
                picks.extend(others.into_iter().take(3).map(|c| (c, None)));
                let choices = make_choices(shuffled(picks, seed.rotate_left(9)));
                let Some(correct) = choice_id_where(&choices, |c| c.label == caption) else { continue };
                receipts.push(ChoiceRound {
                    id,
                    kind: RoundKind::GuessCaption,
                    title: "Guess the caption!".into(),
                    body: None,
                    media: Some(media_of(m, false)),
                    choices,
                    allow_text: false,
                    key: AnswerKey::Correct(correct),
                    note,
                    quote: None,
                });
            } else {
                let choices = member_choices(&m.member_id, &m.member_name, seed);
                let Some(correct) = choice_id_where(&choices, |c| c.member_id.as_deref() == Some(m.member_id.as_str())) else { continue };
                receipts.push(ChoiceRound {
                    id,
                    kind: RoundKind::WhoSubmitted,
                    title: "Who dropped this receipt?".into(),
                    body: m.trivia_prompt.as_deref().map(|t| clean_text(t, 280)).filter(|t| !t.is_empty()),
                    media: Some(media_of(m, false)),
                    choices,
                    allow_text: false,
                    key: AnswerKey::Correct(correct),
                    note: Some(match caption.is_empty() {
                        true => format!("Submitted by {}", m.member_name),
                        false => format!("Submitted by {}: \u{201c}{caption}\u{201d}", m.member_name),
                    }),
                    quote: None,
                });
            }
        }
        for p in src
            .prompts
            .iter()
            .filter(|p| p.status != SubmissionStatus::Rejected && matches!(p.assigned_act, AssignedAct::Receipts | AssignedAct::Unassigned))
        {
            let id = rid("a1", receipts.len());
            let choices = member_choices(&p.member_id, &p.member_name, mix(nonce, &id));
            let Some(correct) = choice_id_where(&choices, |c| c.member_id.as_deref() == Some(p.member_id.as_str())) else { continue };
            receipts.push(ChoiceRound {
                id,
                kind: RoundKind::FunnyPrompt,
                title: "Who wrote this?".into(),
                body: Some(format!("{}\n\u{201c}{}\u{201d}", clean_text(&p.prompt_text, 280), clean_text(&p.answer_text, 280))),
                media: None,
                choices,
                allow_text: false,
                key: AnswerKey::Correct(correct),
                note: Some(format!("Written by {}", p.member_name)),
                quote: None,
            });
        }
        receipts.truncate(MAX_RECEIPTS_ROUNDS);
        if receipts.is_empty() {
            for (i, title) in FALLBACK_CROWD.iter().enumerate() {
                let id = rid("a1", i);
                let picks: Vec<(String, Option<String>)> = if members.len() >= 2 {
                    shuffled(members.iter().map(|(id, n)| (n.clone(), Some(id.clone()))).collect(), mix(nonce, &id))
                        .into_iter()
                        .take(6)
                        .collect()
                } else {
                    GENERIC_CROWD_CHOICES.iter().map(|s| (s.to_string(), None)).collect()
                };
                receipts.push(ChoiceRound {
                    id,
                    kind: RoundKind::CrowdPick,
                    title: (*title).into(),
                    body: Some("No receipts submitted, so the crowd decides!".into()),
                    media: None,
                    choices: make_choices(picks),
                    allow_text: false,
                    key: AnswerKey::Majority,
                    note: Some("The crowd has spoken.".into()),
                    quote: None,
                });
            }
        }

        // Act 2: Freeze Frame.
        let mut freeze = Vec::new();
        for m in live_media.iter().copied().filter(|m| is_freeze(m)).take(MAX_FREEZE_ROUNDS) {
            let id = rid("a2", freeze.len());
            let seed = mix(nonce, &id);
            let caption = clean_text(&m.caption, MAX_TEXT_ANSWER_CHARS);
            let decoys: Vec<String> = shuffled(FREEZE_DECOYS.iter().map(|s| s.to_string()).filter(|d| *d != caption).collect(), seed);
            let (picks, key_label) = if caption.is_empty() {
                (decoys.into_iter().take(4).map(|d| (d, None)).collect::<Vec<_>>(), None)
            } else {
                let mut p = vec![(caption.clone(), None)];
                p.extend(decoys.into_iter().take(3).map(|d| (d, None)));
                (p, Some(caption.clone()))
            };
            let choices = make_choices(shuffled(picks, seed.rotate_left(5)));
            let key = match key_label.and_then(|k| choice_id_where(&choices, |c| c.label == k)) {
                Some(c) => AnswerKey::Correct(c),
                None => AnswerKey::Majority,
            };
            freeze.push(ChoiceRound {
                id,
                kind: RoundKind::FreezeFrame,
                title: m.trivia_prompt.as_deref().map(|t| clean_text(t, 280)).filter(|t| !t.is_empty()).unwrap_or_else(|| "What happens next?".into()),
                body: None,
                media: Some(media_of(m, true)),
                choices,
                allow_text: true,
                key,
                note: Some(format!("Clip from {}", m.member_name)),
                quote: None,
            });
        }
        if freeze.is_empty() {
            for (i, (title, body)) in FALLBACK_SCENES.iter().enumerate() {
                let id = rid("a2", i);
                let picks = shuffled(FREEZE_DECOYS.iter().map(|s| (s.to_string(), None)).collect(), mix(nonce, &id)).into_iter().take(4).collect();
                freeze.push(ChoiceRound {
                    id,
                    kind: RoundKind::FreezeFrame,
                    title: (*title).into(),
                    body: Some((*body).into()),
                    media: None,
                    choices: make_choices(picks),
                    allow_text: true,
                    key: AnswerKey::Majority,
                    note: Some("Roll the imaginary tape!".into()),
                    quote: None,
                });
            }
        }

        // Act 3: Hot Seat (the Unhinged Survey deck).
        let hot_from = |qs: &[SurveyQuestion]| -> Vec<ChoiceRound> {
            let mut out = Vec::new();
            for q in qs.iter() {
                if out.len() >= MAX_HOT_SEAT_ROUNDS {
                    break;
                }
                let answers: Vec<&SurveyAnswer> = src.survey_answers.iter().filter(|a| a.question_id == q.id).collect();
                let (kind, labels, counts): (RoundKind, Vec<ChoiceLabel>, Vec<u32>) = match q.kind {
                    SurveyQuestionKind::Wyr | SurveyQuestionKind::Scenario => {
                        let counts = (0..q.choices.len())
                            .map(|i| answers.iter().filter(|a| a.selected_choice == Some(i as u32)).count() as u32)
                            .collect();
                        let kind = if q.kind == SurveyQuestionKind::Wyr { RoundKind::Wyr } else { RoundKind::Scenario };
                        (kind, q.choices.iter().map(|c| (c.clone(), None)).collect(), counts)
                    }
                    SurveyQuestionKind::MostLikely => {
                        let ms: Vec<&(String, String)> = members.iter().take(MAX_CHOICE_MEMBERS).collect();
                        let counts = ms
                            .iter()
                            .map(|(id, _)| answers.iter().filter(|a| a.target_member_id.as_deref() == Some(id.as_str())).count() as u32)
                            .collect();
                        (RoundKind::MostLikely, ms.iter().map(|(id, n)| (n.clone(), Some(id.clone()))).collect(), counts)
                    }
                };
                if labels.len() < 2 {
                    continue;
                }
                let custom = answers.iter().filter_map(|a| a.custom_answer.as_deref()).map(|c| clean_text(c, 280)).filter(|c| !c.is_empty()).collect();
                out.push(ChoiceRound {
                    id: rid("a3", out.len()),
                    kind,
                    title: q.prompt.clone(),
                    body: None,
                    media: None,
                    choices: make_choices(labels),
                    allow_text: q.kind == SurveyQuestionKind::Scenario && q.allow_custom_answer,
                    key: AnswerKey::Survey { counts, custom },
                    note: None,
                    quote: None,
                });
            }
            out
        };
        // D-27: imported Family Feud rounds, interleaved with the survey deck.
        let name_of_member = |id: &str| members.iter().find(|(m, _)| m == id).map(|(_, n)| n.clone());
        let mut who_wrote: Vec<ChoiceRound> = Vec::new();
        for q in &src.feud.who_wrote_that {
            let Some(author) = name_of_member(&q.author_member_id) else { continue };
            let seed = mix(nonce, &format!("wwt:{}", q.id));
            let mut picks: Vec<ChoiceLabel> = vec![(author.clone(), Some(q.author_member_id.clone()))];
            for d in q.decoy_member_ids.iter().filter(|d| **d != q.author_member_id) {
                if let Some(n) = name_of_member(d) {
                    picks.push((n, Some(d.clone())));
                }
            }
            let rest: Vec<ChoiceLabel> = shuffled(
                members
                    .iter()
                    .filter(|(id, _)| picks.iter().all(|(_, m)| m.as_deref() != Some(id.as_str())))
                    .map(|(id, n)| (n.clone(), Some(id.clone())))
                    .collect(),
                seed,
            );
            picks.extend(rest);
            picks.truncate(1 + crate::feud::MAX_DECOYS);
            if picks.len() < 2 {
                continue;
            }
            let choices = make_choices(shuffled(picks, seed.rotate_left(23)));
            let Some(correct) = choice_id_where(&choices, |c| c.member_id.as_deref() == Some(q.author_member_id.as_str())) else { continue };
            who_wrote.push(ChoiceRound {
                id: String::new(),
                kind: RoundKind::WhoWroteThat,
                title: clean_text(&q.prompt, 280),
                body: None,
                media: None,
                choices,
                allow_text: false,
                key: AnswerKey::Correct(correct),
                note: Some(format!("Written by {author}")),
                quote: Some(clean_text(&q.quote, 280)).filter(|t| !t.is_empty()),
            });
        }
        let mut survey_says: Vec<ChoiceRound> = Vec::new();
        for q in &src.feud.survey_says {
            let mut ranked: Vec<&crate::feud::SurveySaysAnswer> = q.answers.iter().collect();
            ranked.sort_by(|a, b| b.count.cmp(&a.count));
            ranked.truncate(SURVEY_SAYS_CHOICES);
            if ranked.len() < 2 || ranked[0].count == 0 {
                continue;
            }
            let top_label = clean_text(&ranked[0].label, 140);
            let mut items: Vec<(ChoiceLabel, u32)> = ranked.iter().map(|a| ((clean_text(&a.label, 140), None), a.count)).collect();
            // Fewer than 4 clusters: pad with 0-vote decoys so the board always has 4 buttons.
            let decoys = shuffled(survey_says_decoys(src.spice).to_vec(), mix(nonce, &format!("ss-decoy:{}", q.id)));
            for d in decoys {
                if items.len() >= SURVEY_SAYS_CHOICES {
                    break;
                }
                if items.iter().all(|((l, _), _)| !l.eq_ignore_ascii_case(d)) {
                    items.push(((d.to_string(), None), 0));
                }
            }
            let items = shuffled(items, mix(nonce, &format!("ss:{}", q.id)));
            let counts: Vec<u32> = items.iter().map(|(_, n)| *n).collect();
            let choices = make_choices(items.into_iter().map(|(l, _)| l).collect());
            let Some(top) = choice_id_where(&choices, |c| c.label == top_label) else { continue };
            let total = q.respondents.max(ranked[0].count);
            survey_says.push(ChoiceRound {
                id: String::new(),
                kind: RoundKind::SurveySays,
                title: clean_text(&q.prompt, 280),
                body: None,
                media: None,
                choices,
                allow_text: false,
                key: AnswerKey::Feud { top, counts, total },
                note: Some(format!("{} of {total} said: {top_label}", ranked[0].count)),
                quote: None,
            });
        }
        // Round-robin the two kinds so a big pool of one never crowds out the other.
        let mut feud: Vec<ChoiceRound> = Vec::with_capacity(who_wrote.len() + survey_says.len());
        let (mut ww, mut ss) = (who_wrote.into_iter(), survey_says.into_iter());
        loop {
            let (w, s) = (ww.next(), ss.next());
            if w.is_none() && s.is_none() {
                break;
            }
            feud.extend(w);
            feud.extend(s);
        }
        feud.truncate(MAX_FEUD_HOT_SEAT_ROUNDS);
        let mut classic = hot_from(&src.survey_questions);
        if classic.is_empty() && feud.is_empty() {
            let preset = match src.spice {
                SpiceLevel::Cozy => SurveyPresetId::Clean,
                SpiceLevel::Unhinged => SurveyPresetId::Unhinged,
            };
            classic = hot_from(&crate::survey::preset(preset));
        }
        classic.truncate(MAX_HOT_SEAT_ROUNDS - feud.len());
        let mut hot_seat = Vec::with_capacity(classic.len() + feud.len());
        let (mut classic, mut feud) = (classic.into_iter(), feud.into_iter());
        loop {
            let (c, f) = (classic.next(), feud.next());
            if c.is_none() && f.is_none() {
                break;
            }
            hot_seat.extend(c);
            hot_seat.extend(f);
        }
        for (i, r) in hot_seat.iter_mut().enumerate() {
            r.id = rid("a3", i);
        }

        // Act 5: Over/Under on chat stats, topped up with family totals.
        let line_for = |id: &str, actual: u64| over_under_line_floor(actual, mix(nonce, id).is_multiple_of(2));
        let mut over_under = Vec::new();
        if let Some(cs) = &src.chat_stats {
            for q in cs.suggested_over_under.iter().take(MAX_CHAT_OVER_UNDER) {
                let id = rid("a5", over_under.len());
                let actual = q.answer.min(MAX_SAFE_COUNT);
                over_under.push(OverUnderRound {
                    line_floor: line_for(&id, actual),
                    id,
                    question: clean_text(&q.question, 280),
                    actual,
                    unit: clean_text(&q.unit, 40),
                });
            }
        }
        let family: [(&str, u64, &str); 3] = [
            ("How many photos & videos did the family drop into the Rewind?", live_media.len() as u64, "drops"),
            ("How many Unhinged Survey answers did the family lock in?", src.survey_answers.len() as u64, "answers"),
            (
                "How many quotes, brags & disasters did the family confess?",
                src.prompts.iter().filter(|p| p.status != SubmissionStatus::Rejected).count() as u64,
                "confessions",
            ),
        ];
        let family_take = if over_under.is_empty() { family.len() } else { 2 };
        for (question, actual, unit) in family.into_iter().take(family_take) {
            let id = rid("a5", over_under.len());
            let actual = actual.min(MAX_SAFE_COUNT);
            over_under.push(OverUnderRound { line_floor: line_for(&id, actual), id, question: question.into(), actual, unit: unit.into() });
        }

        let name_of = |id: &str| members.iter().find(|(m, _)| m == id).map(|(_, n)| n.clone());
        let bingo = src
            .bingo
            .iter()
            .take(MAX_BINGO_CARDS)
            .filter(|c| !c.cells.is_empty())
            .map(|c| BingoCard {
                member_id: c.member_id.clone(),
                name: c
                    .member_id
                    .as_deref()
                    .and_then(name_of)
                    .or_else(|| c.name.clone())
                    .unwrap_or_else(|| "Mystery Player".into()),
                cells: c.cells.iter().take(BINGO_CELLS).cloned().collect(),
            })
            .collect();

        let top = |f: fn(&rewind_rumble_chat_parser::ChatParticipantStat) -> u64| {
            src.chat_stats.as_ref().and_then(|cs| {
                cs.participants
                    .iter()
                    .filter(|p| f(p) > 0)
                    .max_by(|a, b| f(a).cmp(&f(b)).then_with(|| b.name.cmp(&a.name)))
                    .map(|p| (p.name.clone(), f(p).min(MAX_SAFE_COUNT)))
            })
        };

        ShowDeck {
            run,
            members: members.clone(),
            receipts,
            freeze,
            hot_seat,
            over_under,
            bingo,
            coop_seed: mix(nonce, "coop"),
            spice: src.spice,
            chatterbox: top(|p| p.message_count),
            night_owl: top(|p| p.night_owl_messages),
        }
    }

    fn quiz_rounds(&self, act: QuizAct) -> &[ChoiceRound] {
        match act {
            QuizAct::Receipts => &self.receipts,
            QuizAct::Freeze => &self.freeze,
            QuizAct::HotSeat => &self.hot_seat,
        }
    }
}

// ---------------------------------------------------------------------------
// Internal state
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum QuizAct {
    Receipts,
    Freeze,
    HotSeat,
}

impl QuizAct {
    fn phase(self) -> ShowPhase {
        match self {
            QuizAct::Receipts => ShowPhase::Act1Receipts,
            QuizAct::Freeze => ShowPhase::Act2FreezeFrame,
            QuizAct::HotSeat => ShowPhase::Act3HotSeat,
        }
    }
    fn open_step(self) -> ShowStep {
        match self {
            QuizAct::Receipts => ShowStep::Prompt,
            QuizAct::Freeze => ShowStep::Frozen,
            QuizAct::HotSeat => ShowStep::Vote,
        }
    }
    fn reveal_step(self) -> ShowStep {
        match self {
            QuizAct::Freeze => ShowStep::UnfrozenReveal,
            QuizAct::Receipts | QuizAct::HotSeat => ShowStep::Reveal,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum AnswerValue {
    Choice(String),
    Text(String),
    Side(OverUnderSide),
}

impl AnswerValue {
    fn view(&self) -> AnswerView {
        match self {
            AnswerValue::Choice(c) => AnswerView::Choice { choice_id: c.clone() },
            AnswerValue::Text(t) => AnswerView::Text { text: t.clone() },
            AnswerValue::Side(s) => AnswerView::Side { side: *s },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Answer {
    value: AnswerValue,
    /// Arrival order of this seat's LATEST answer (fastest correct, fastest
    /// finger): a wrong answer fixed later never beats an earlier right one.
    order: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum RoundStep {
    Open,
    /// Frozen at the reveal: exactly what was shown and awarded.
    Revealed(Box<RevealData>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RoundState {
    index: usize,
    /// Public id of THIS visit to the round (`…#v2` when the GM replays it).
    round_id: String,
    step: RoundStep,
    answers: BTreeMap<String, Answer>,
    next_order: u32,
}

impl RoundState {
    fn is_open(&self) -> bool {
        self.step == RoundStep::Open
    }
    fn reveal_data(&self) -> Option<RevealData> {
        match &self.step {
            RoundStep::Open => None,
            RoundStep::Revealed(r) => Some((**r).clone()),
        }
    }
    /// `Changed` for a seat's first answer (the public `answeredSeatIds`
    /// grows), `HostCuesOnly` for a replacement (only the GM sees it).
    fn upsert(&mut self, seat: &str, value: AnswerValue) -> Outcome {
        let order = self.next_order;
        let out = match self.answers.get_mut(seat) {
            Some(a) if a.value == value => return Outcome::Unchanged,
            Some(a) => {
                *a = Answer { value, order };
                Outcome::HostCuesOnly
            }
            None => {
                self.answers.insert(seat.to_string(), Answer { value, order });
                Outcome::Changed
            }
        };
        self.next_order += 1;
        out
    }
    fn seat_picks(&self) -> BTreeMap<String, RevealSeatPick> {
        self.answers
            .iter()
            .map(|(s, a)| {
                let pick = match &a.value {
                    AnswerValue::Choice(c) => RevealSeatPick::Choice { choice_id: c.clone() },
                    AnswerValue::Text(_) => RevealSeatPick::Text,
                    AnswerValue::Side(side) => RevealSeatPick::OverUnder { side: *side },
                };
                (s.clone(), pick)
            })
            .collect()
    }
    fn live_answers(&self) -> Vec<LiveAnswer> {
        self.answers.iter().map(|(s, a)| LiveAnswer { seat_id: s.clone(), answer: a.value.view() }).collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum QuizStage {
    Intro,
    Round(RoundState),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CoopStep {
    Intro,
    Switchboard,
    Vault,
    Launched,
}

/// A gadget as the engine stores it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Gadget {
    id: String,
    seat: String,
    kind: GadgetKind,
    label: String,
    dial: u8,
    /// The highest dial `seq` applied (0: none yet).
    dial_ack: u64,
    wires: Vec<&'static str>,
}

/// A live order as the engine stores it (the wire view is redacted per viewer).
#[derive(Debug, Clone, PartialEq, Eq)]
struct Order {
    id: String,
    gadget: String,
    owner: String,
    shown_to: String,
    text: String,
    want: OrderWant,
    total_ms: u64,
    deadline_ms: i64,
}

/// What one gadget input amounts to, checked against an order's `want`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Did {
    Turns(u8),
    Taps(u8),
    Pressed,
    Dial(u8),
    Plug(&'static str),
}

impl Did {
    fn meets(self, w: &OrderWant) -> bool {
        match self {
            // Crank turns arrive as a running count, so reaching the count is enough.
            Did::Turns(n) => n >= w.count.unwrap_or(1),
            // A squeeze sends its order's running total, so the latest one has to be exactly right
            // (a short total costs nothing and the next tap re-sends; an overshoot misses).
            Did::Taps(n) => Some(n) == w.count,
            Did::Pressed => true,
            Did::Dial(v) => Some(v) == w.value,
            Did::Plug(c) => w.color.as_deref() == Some(c),
        }
    }
}

/// #95: one seat's part in a Mission Control visit.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Crew {
    name: String,
    /// When it first joined this visit (the waiting list follows it).
    joined: usize,
    /// Someone else filled an order this seat held: it shouted one out.
    shouted: bool,
    /// It filled an order someone else held, on its own gadget.
    worked: bool,
    /// When the engine first found this seat gone (`None` while connected).
    offline_since: Option<i64>,
    /// The GM let this seat off: it no longer blocks and gets no orders.
    excused: bool,
}

impl Crew {
    fn done(&self) -> bool {
        self.shouted && self.worked
    }
    /// Still holding the tank back at `now`.
    fn blocks(&self, now: i64) -> bool {
        !self.excused && !self.done() && self.offline_since.is_none_or(|t| now.saturating_sub(t) < SEAT_GRACE_MS)
    }
}

/// D-30 Mission Control (Act 4 stage 1): every phone's gadgets, the live
/// shouted orders and the fuel tank. Deterministic from its seed.
///
/// #95: the tank only fills once every seat has done its part (see
/// [`Crew`]). #98: the tank is an explicit [`TankState`]: once the fuel is
/// in, it is `Held` (frozen) while `waitingOn` names who is still needed. A seat that dropped stops blocking after [`SEAT_GRACE_MS`],
/// and the GM can excuse one (`show-coop-excuse`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct MissionControl {
    gadgets: Vec<Gadget>,
    orders: Vec<Order>,
    /// Thousandths of a percent ([`FUEL_FULL`] = 100%), so `100 / n` adds up exactly.
    fuel_milli: u32,
    done: u32,
    missed: u32,
    to_fill: u32,
    /// When each connected seat without an order may be handed its next one.
    next_at: BTreeMap<String, i64>,
    /// The engine re-checks seats and deadlines at least this often (disconnects, late joiners).
    heartbeat_at: Option<i64>,
    recent: Vec<CoopOrderResult>,
    seq: u64,
    rng: u64,
    spice: SpiceLevel,
    /// See [`CoopState::mission_visit`]; stamped by [`ShowEngine::gm`] once the stage opens.
    visit: u64,
    /// Phones in play for the call now running, set by [`Self::settle`]: see [`Self::recent_cap`].
    in_play: usize,
    /// #95: every seat seen this visit, and its part so far.
    crew: BTreeMap<String, Crew>,
    /// #95: the seats still holding the tank back, in join order (see [`Self::refresh_waiting`]).
    waiting: Vec<String>,
    /// #98: Filling -> Held -> Full (latched); see [`Self::step_tank`].
    tank: TankState,
}

/// Full tank, in thousandths of a percent.
pub const FUEL_FULL: u32 = 100_000;
/// A missed order drains 3% (D-30: "only a little").
pub const MISS_FUEL: u32 = 3_000;
/// The beat between one order ending and the holder's next one (lets the ticker land).
pub const ORDER_GAP_MS: i64 = 1_200;
/// Time to look at your gadgets before the first orders arrive.
pub const ORDERS_WARMUP_MS: i64 = 1_500;
const HEARTBEAT_MS: i64 = 1_000;
/// #95: a dropped phone keeps holding the tank back this long, then the room plays on without it.
pub const SEAT_GRACE_MS: i64 = 20_000;
const RECENT_ORDERS: usize = 6;
/// Simple Mode phones show two gadgets, so at most two of one owner's gadgets are wanted at once.
pub const MAX_TARGETED_PER_OWNER: usize = 2;
const WIRE_COLORS: [&str; 4] = ["red", "blue", "yellow", "green"];
pub const MASH_CONTROL: &str = "mash";

const COZY_ADJ: [&str; 16] = [
    "Turbo", "Sparkly", "Wobbly", "Fuzzy", "Jolly", "Bouncy", "Toasty", "Giggly", "Snuggly", "Squishy", "Zippy", "Cosmic", "Noodly", "Fancy", "Grandma's", "Jiggly",
];
const COZY_NOUN: [&str; 16] = [
    "Noodle", "Spatula", "Teapot", "Mitten", "Pancake", "Muffin", "Sprocket", "Doohickey", "Whisk", "Pickle", "Waffle", "Gizmo", "Slipper", "Biscuit", "Kazoo", "Thingamajig",
];
const UNHINGED_ADJ: [&str; 16] = [
    "Moist", "Haunted", "Forbidden", "Sweaty", "Feral", "Cursed", "Unholy", "Greasy", "Suspicious", "Spicy", "Damp", "Chaotic", "Questionable", "Unwashed", "Rogue", "Uncle's",
];
const UNHINGED_NOUN: [&str; 16] = [
    "Plunger", "Spork", "Burrito", "Toenail", "Meatball", "Rubber Chicken", "Weasel", "Gym Sock", "Hot Dog", "Whoopee Cushion", "Fish Stick", "Toilet Brush", "Corn Dog", "Wiener", "Wet Noodle", "Sock Puppet",
];

/// D-27 spice picks the gadget name bank.
fn name_bank(spice: SpiceLevel) -> (&'static [&'static str], &'static [&'static str]) {
    match spice {
        SpiceLevel::Cozy => (&COZY_ADJ, &COZY_NOUN),
        SpiceLevel::Unhinged => (&UNHINGED_ADJ, &UNHINGED_NOUN),
    }
}

/// Done orders that fill the tank: about 6 at 1 seat, 12 at 10, 20 at 28.
pub fn orders_to_fill(seats: usize) -> u32 {
    let n = seats.max(1) as u32;
    if n <= 10 {
        6 + ((n - 1) * 6 + 4) / 9
    } else {
        (12 + ((n - 10) * 8 + 9) / 18).min(20)
    }
}

/// 3-4 gadgets per phone: four in a small room, three once it is crowded.
pub fn gadgets_per_seat(seats: usize) -> usize {
    if seats <= 4 {
        4
    } else {
        3
    }
}

fn vault_target(seats: usize) -> u32 {
    (20 * seats.max(1) as u32).min(200)
}

/// The order's shouty line: "Uncle Dave: CRANK THE TURBO NOODLE 3 TIMES!".
fn order_text(owner: &str, label: &str, w: &OrderWant) -> String {
    let who = match owner.trim() {
        "" => "Someone",
        name => name,
    };
    let label = label.to_uppercase();
    let times = |n: Option<u8>| match n.unwrap_or(1) {
        1 => "ONCE".to_string(),
        n => format!("{n} TIMES"),
    };
    let act = match w.kind {
        GadgetKind::Crank => format!("CRANK THE {label} {}", times(w.count)),
        GadgetKind::Lever => format!("YANK THE {label}"),
        GadgetKind::BigButton => format!("HOLD DOWN THE {label}"),
        GadgetKind::Squeeze => format!("SQUEEZE THE {label} {}", times(w.count)),
        GadgetKind::Dial => format!("SET THE {label} TO {}", w.value.unwrap_or(0)),
        // The phone shows ONE plug and coloured sockets, so the plug is the gadget and the colour is where it goes.
        GadgetKind::Wire => format!("PLUG THE {label} INTO {}", w.color.as_deref().unwrap_or("red").to_uppercase()),
    };
    format!("{who}: {act}!")
}

impl MissionControl {
    fn new(seed: u64, spice: SpiceLevel) -> Self {
        MissionControl { rng: seed, spice, ..Default::default() }
    }

    /// splitmix64: reproducible per room seed.
    fn rand(&mut self) -> u64 {
        self.rng = self.rng.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.rng;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.rand() % n.max(1) as u64) as usize
    }

    fn shuffle<T>(&mut self, v: &mut [T]) {
        for i in (1..v.len()).rev() {
            let j = self.below(i + 1);
            v.swap(i, j);
        }
    }

    fn full(&self) -> bool {
        self.tank == TankState::Full
    }

    /// #98: moves the tank forward, never back. `Filling` with the fuel all in
    /// becomes `Held` while someone is still waited on, else `Full`; `Held`
    /// becomes `Full` once nobody is. `Full` closes the stage. Run after
    /// anything that adds fuel or changes `waiting`. `true` when it moved.
    fn step_tank(&mut self) -> bool {
        let next = match self.tank {
            TankState::Filling if self.fuel_milli >= FUEL_FULL && !self.waiting.is_empty() => TankState::Held,
            TankState::Filling if self.fuel_milli >= FUEL_FULL => TankState::Full,
            TankState::Held if self.waiting.is_empty() => TankState::Full,
            t => t,
        };
        if next == self.tank {
            return false;
        }
        self.tank = next;
        if next == TankState::Full {
            self.close();
        }
        true
    }

    /// #95: notes who is connected at `now`: newcomers join the crew, a
    /// seat that left is stamped offline (once), one that came back is not.
    fn track(&mut self, seats: &[SeatRef], now: i64) {
        for s in seats {
            let joined = self.crew.len();
            let c = self.crew.entry(s.id.clone()).or_insert_with(|| Crew {
                name: s.name.clone(),
                joined,
                shouted: false,
                worked: false,
                offline_since: None,
                excused: false,
            });
            c.name.clone_from(&s.name);
            c.offline_since = None;
        }
        for (id, c) in &mut self.crew {
            if c.offline_since.is_none() && !seats.iter().any(|s| &s.id == id) {
                c.offline_since = Some(now);
            }
        }
    }

    /// #95: recomputes who still holds the tank back at `now`. `true` when that changed.
    /// Nobody, once the tank is `Full`: a phone joining during the celebratory beat is not waited on.
    fn refresh_waiting(&mut self, now: i64) -> bool {
        let filled = self.full();
        let mut w: Vec<(&String, &Crew)> = self.crew.iter().filter(|(_, c)| !filled && c.blocks(now)).collect();
        w.sort_by_key(|(_, c)| c.joined);
        let w: Vec<String> = w.into_iter().map(|(id, _)| id.clone()).collect();
        let changed = w != self.waiting;
        self.waiting = w;
        changed
    }

    /// #95: the seats that play: connected and not excused by the GM.
    fn active(&self, seats: &[SeatRef]) -> Vec<SeatRef> {
        seats.iter().filter(|s| !self.crew.get(&s.id).is_some_and(|c| c.excused)).cloned().collect()
    }

    /// #95: a filled order credits the seat that worked its gadget and the
    /// seat that held it (both, for a solo order on its owner's own phone).
    fn credit(&mut self, worker: &str, holder: &str) {
        let solo = worker == holder;
        if let Some(c) = self.crew.get_mut(worker) {
            c.worked = true;
            c.shouted |= solo;
        }
        if let Some(c) = self.crew.get_mut(holder).filter(|_| !solo) {
            c.shouted = true;
        }
    }

    /// #95: the GM stops waiting on `seat`. `None` when it never played this visit.
    fn excuse(&mut self, seat: &str) -> Option<bool> {
        let c = self.crew.get_mut(seat)?;
        Some(!std::mem::replace(&mut c.excused, true))
    }

    /// The public fuel, from the tank state: what is in while `Filling` (always
    /// under 100 there), 99 while `Held`, 100 once `Full`.
    fn fuel(&self) -> u8 {
        match self.tank {
            TankState::Filling => (self.fuel_milli / 1000) as u8,
            TankState::Held => 99,
            TankState::Full => 100,
        }
    }

    /// Opens the stage: everyone connected gets gadgets; orders follow after a warm-up.
    fn start(&mut self, seats: &[SeatRef], now: i64) {
        self.track(seats, now);
        self.refresh_waiting(now);
        self.to_fill = orders_to_fill(seats.len());
        let per = gadgets_per_seat(seats.len());
        for s in seats {
            self.give_gadgets(&s.id, per);
            self.next_at.insert(s.id.clone(), now.saturating_add(ORDERS_WARMUP_MS));
        }
        self.heartbeat_at = Some(now.saturating_add(HEARTBEAT_MS));
    }

    /// Leaving the stage (fuel full, or the GM skipped it): nothing else is due.
    fn close(&mut self) {
        self.orders.clear();
        self.next_at.clear();
        self.heartbeat_at = None;
    }

    fn give_gadgets(&mut self, seat: &str, count: usize) {
        let mut kinds = GADGET_KINDS.to_vec();
        self.shuffle(&mut kinds);
        for kind in kinds.into_iter().take(count) {
            let label = self.fresh_label();
            let dial = self.below(usize::from(DIAL_MAX) + 1) as u8;
            let wires = if kind == GadgetKind::Wire {
                let mut w = WIRE_COLORS.to_vec();
                self.shuffle(&mut w);
                w.truncate(3);
                w
            } else {
                vec![]
            };
            let id = format!("g{}", self.gadgets.len() + 1);
            self.gadgets.push(Gadget { id, seat: seat.to_string(), kind, label, dial, dial_ack: 0, wires });
        }
    }

    /// A goofy name nobody else in the room has.
    fn fresh_label(&mut self) -> String {
        let (adj, noun) = name_bank(self.spice);
        for _ in 0..32 {
            let label = format!("{} {}", adj[self.below(adj.len())], noun[self.below(noun.len())]);
            if !self.gadgets.iter().any(|g| g.label == label) {
                return label;
            }
        }
        format!("{} {} {}", adj[0], noun[0], self.gadgets.len() + 1)
    }

    /// When the engine next has something to do on its own (a deadline, a seat
    /// due an order, or the heartbeat).
    fn wake_at(&self) -> Option<i64> {
        self.orders.iter().map(|o| o.deadline_ms).chain(self.next_at.values().copied()).chain(self.heartbeat_at).min()
    }

    /// Brings the stage in line with `seats` (connected, join order) at `now`:
    /// [`Self::settle`] then [`Self::deal`]. `true` when anything changed.
    fn reconcile(&mut self, seats: &[SeatRef], now: i64, order_ms: u64) -> bool {
        let settled = self.settle(seats, now);
        self.deal(seats, now, order_ms) || settled
    }

    /// Everything [`Self::reconcile`] does short of dealing new orders:
    /// expires overdue orders first (a miss, whoever is still connected),
    /// then drops the still-running ones whose holder or owner left (no
    /// penalty), gives late joiners gadgets and moves solo orders off their
    /// owner's phone. Expiring first keeps the tally independent of whether
    /// the clock's tick or a leave reached the engine first. Never creates an
    /// order, so an input applied right after it can only complete orders
    /// some phone has already been sent.
    ///
    /// #95: also tracks the crew (who joined, left or came back), lets the
    /// target grow with late joiners (never shrink, and only while `Filling`), and
    /// steps the tank (a `Held` one is `Full` once the last seat it was waiting on
    /// stops blocking: grace ran out, or excused).
    /// Excused seats are left out as if they had left.
    fn settle(&mut self, seats: &[SeatRef], now: i64) -> bool {
        self.track(seats, now);
        let seats = &self.active(seats);
        // Every order still open was dealt to a phone connected at an earlier call, one each.
        self.in_play = seats.len().max(self.orders.len());
        let online = |id: &str| seats.iter().any(|s| s.id == id);
        let mut changed = false;
        let (late, live): (Vec<Order>, Vec<Order>) = std::mem::take(&mut self.orders).into_iter().partition(|o| o.deadline_ms <= now);
        self.orders = live;
        for o in late {
            self.finish(o, false, now);
            changed = true;
        }
        let before = self.orders.len();
        self.orders.retain(|o| online(&o.owner) && online(&o.shown_to));
        changed |= self.orders.len() != before;
        self.next_at.retain(|id, _| online(id));
        if !self.full() {
            let per = gadgets_per_seat(seats.len());
            for s in seats {
                if !self.gadgets.iter().any(|g| g.seat == s.id) {
                    self.give_gadgets(&s.id, per);
                    self.next_at.insert(s.id.clone(), now.saturating_add(ORDER_GAP_MS));
                    changed = true;
                }
            }
            changed |= self.unshare_solo_orders(seats, now);
            // The target grows with late joiners and never shrinks: every done order added at least
            // 1/target of the tank, so a room that meets the target with no misses always has its fuel in.
            // #98: frozen once the fuel is in (`Held`): the TV never asks for more orders than it got.
            let to_fill = orders_to_fill(seats.len());
            if self.tank == TankState::Filling && to_fill > self.to_fill {
                self.to_fill = to_fill;
                changed = true;
            }
        }
        changed |= self.refresh_waiting(now);
        changed | self.step_tank()
    }

    /// Hands every free seat its next order and re-arms the heartbeat. Run
    /// after [`Self::settle`] (and after any input it lets through).
    fn deal(&mut self, seats: &[SeatRef], now: i64, order_ms: u64) -> bool {
        let seats = &self.active(seats);
        let mut changed = false;
        if !self.full() {
            for s in seats {
                if self.orders.iter().any(|o| o.shown_to == s.id) || self.next_at.get(&s.id).is_some_and(|due| *due > now) {
                    continue;
                }
                if self.issue(s, seats, now, order_ms) {
                    self.next_at.remove(&s.id);
                    changed = true;
                } else {
                    // Every gadget is spoken for: try again on the next heartbeat.
                    self.next_at.insert(s.id.clone(), now.saturating_add(HEARTBEAT_MS));
                }
            }
        }
        self.heartbeat_at = (!self.full()).then(|| now.saturating_add(HEARTBEAT_MS));
        changed
    }

    /// A solo order sits on its owner's own phone. Once a second phone is
    /// connected, each one moves (same id and clock) to a phone holding none,
    /// a seat already due an order first, then join order; with no such phone
    /// it is called off (no miss) and its owner is served afresh. The owner
    /// never reads their own order while someone else could shout it.
    fn unshare_solo_orders(&mut self, seats: &[SeatRef], now: i64) -> bool {
        if seats.len() < 2 {
            return false;
        }
        let mut changed = false;
        for i in 0..self.orders.len() {
            let owner = self.orders[i].owner.clone();
            if self.orders[i].shown_to != owner {
                continue;
            }
            let target = seats
                .iter()
                .filter(|s| s.id != owner && !self.orders.iter().any(|o| o.shown_to == s.id))
                .min_by_key(|s| self.next_at.get(&s.id).is_some_and(|due| *due > now))
                .map(|s| s.id.clone());
            if let Some(t) = target {
                self.next_at.remove(&t);
                self.orders[i].shown_to = t;
            }
            changed = true;
        }
        self.orders.retain(|o| o.owner != o.shown_to);
        changed
    }

    /// Hands `holder` a new order for someone else's gadget (their own when
    /// they are alone). #95: a holder that still has to get an order filled
    /// gets one for a seat that has already worked a gadget (it answers
    /// shouts); any other holder's order goes to a seat that still has to
    /// work one. Then the owner with the fewest live orders goes first.
    fn issue(&mut self, holder: &SeatRef, seats: &[SeatRef], now: i64, order_ms: u64) -> bool {
        let solo = seats.len() < 2;
        let holder_needs_shout = self.crew.get(&holder.id).is_some_and(|c| !c.shouted);
        let mut candidates: Vec<((bool, usize), SeatRef)> = vec![];
        for s in seats.iter().filter(|s| solo || s.id != holder.id) {
            let wanted: Vec<&str> = self.orders.iter().filter(|o| o.owner == s.id).map(|o| o.gadget.as_str()).collect();
            let free = self.gadgets.iter().any(|g| g.seat == s.id && !wanted.contains(&g.id.as_str()));
            if wanted.len() < MAX_TARGETED_PER_OWNER && free {
                let worked = self.crew.get(&s.id).is_some_and(|c| c.worked);
                candidates.push(((worked != holder_needs_shout, wanted.len()), s.clone()));
            }
        }
        let Some(least) = candidates.iter().map(|c| c.0).min() else { return false };
        candidates.retain(|c| c.0 == least);
        let owner = candidates[self.below(candidates.len())].1.clone();
        let free: Vec<usize> = self
            .gadgets
            .iter()
            .enumerate()
            .filter(|(_, g)| g.seat == owner.id && !self.orders.iter().any(|o| o.gadget == g.id))
            .map(|(i, _)| i)
            .collect();
        let gi = free[self.below(free.len())];
        let want = self.want_for(gi);
        let g = &self.gadgets[gi];
        let text = order_text(&owner.name, &g.label, &want);
        let gadget = g.id.clone();
        self.seq += 1;
        self.orders.push(Order {
            id: format!("o{}", self.seq),
            gadget,
            owner: owner.id,
            shown_to: holder.id.clone(),
            text,
            want,
            total_ms: order_ms,
            deadline_ms: now.saturating_add(i64::try_from(order_ms).unwrap_or(i64::MAX)),
        });
        true
    }

    fn want_for(&mut self, gi: usize) -> OrderWant {
        let kind = self.gadgets[gi].kind;
        let mut w = OrderWant { kind, count: None, value: None, color: None };
        match kind {
            GadgetKind::Crank => w.count = Some(1 + self.below(3) as u8),
            GadgetKind::Squeeze => w.count = Some(2 + self.below(4) as u8),
            GadgetKind::Dial => {
                // Anything but where it points now, so it always takes a turn.
                let now = self.gadgets[gi].dial;
                let v = self.below(usize::from(DIAL_MAX)) as u8;
                w.value = Some(if v >= now { v + 1 } else { v });
            }
            GadgetKind::Wire => {
                let i = self.below(self.gadgets[gi].wires.len());
                w.color = Some(self.gadgets[gi].wires[i].to_string());
            }
            GadgetKind::Lever | GadgetKind::BigButton => {}
        }
        w
    }

    /// Ends an order: done fills the tank, a miss drains a little. #98: fuel
    /// moves only while `Filling`; a `Held` tank keeps counting orders but its
    /// fuel is frozen (a miss never drains it). The caller then steps the tank.
    fn finish(&mut self, o: Order, done: bool, now: i64) {
        let filling = self.tank == TankState::Filling;
        if done {
            if filling {
                self.fuel_milli = self.fuel_milli.saturating_add(FUEL_FULL.div_ceil(self.to_fill.max(1))).min(FUEL_FULL);
            }
            self.done += 1;
        } else {
            if filling {
                self.fuel_milli = self.fuel_milli.saturating_sub(MISS_FUEL);
            }
            self.missed += 1;
        }
        let label = self.gadgets.iter().find(|g| g.id == o.gadget).map(|g| g.label.clone()).unwrap_or_default();
        self.recent.insert(0, CoopOrderResult { id: o.id, owner_seat_id: o.owner, shown_to_seat_id: o.shown_to.clone(), gadget_label: label, kind: o.want.kind, done });
        self.recent.truncate(self.recent_cap());
        self.next_at.insert(o.shown_to, now.saturating_add(ORDER_GAP_MS));
    }

    /// How many finished orders `recent` keeps: [`RECENT_ORDERS`], or one per
    /// phone in play when that is more. Phones in play are the ones connected
    /// now, or the orders open when the call began if more (a holder who left
    /// in the same call as its order expired). Each phone holds at most one
    /// order, so every order one call can finish (a whole wave expiring in one
    /// tick, plus an input) stays in the next frame and every holder and owner
    /// gets its NAILED IT! / FIZZLED… flash. Bounded by the live room, never by
    /// how long the stage runs or how many seats have come and gone.
    fn recent_cap(&self) -> usize {
        RECENT_ORDERS.max(self.in_play)
    }

    /// Checks a gadget input without touching anything: the gadget exists,
    /// `seat` owns it, and the value is one this kind of gadget can send
    /// (a whole number in range: crank 0-99 turns, squeeze 1-99 taps, dial
    /// 0-10, a wire socket index; `true` for a lever or button). Fractions,
    /// NaN and infinities are refused rather than rounded into a match.
    fn check_input(&self, seat: &SeatRef, gadget_id: &str, value: CoopValue) -> Result<(usize, Did), ShowError> {
        let gi = self.gadgets.iter().position(|g| g.id == gadget_id).ok_or(ShowError::InvalidInput("Unknown gadget"))?;
        let g = &self.gadgets[gi];
        // #95: only the owner ever moves a gadget (a bot can never do a player's part).
        if g.seat != seat.id {
            return Err(ShowError::NotYourControl);
        }
        let whole = |n: f64, lo: u8, hi: u8| (n.is_finite() && n.fract() == 0.0 && n >= f64::from(lo) && n <= f64::from(hi)).then(|| n as u8);
        let did = match (g.kind, value) {
            (GadgetKind::Crank, CoopValue::Number(n)) => whole(n, 0, 99).map(Did::Turns),
            (GadgetKind::Squeeze, CoopValue::Number(n)) => whole(n, 1, 99).map(Did::Taps),
            (GadgetKind::Lever | GadgetKind::BigButton, CoopValue::Bool(true)) => Some(Did::Pressed),
            (GadgetKind::Dial, CoopValue::Number(n)) => whole(n, 0, DIAL_MAX).map(Did::Dial),
            (GadgetKind::Wire, CoopValue::Number(n)) => whole(n, 0, u8::MAX).and_then(|i| g.wires.get(usize::from(i))).map(|c| Did::Plug(c)),
            _ => None,
        };
        Ok((gi, did.ok_or(ShowError::InvalidInput("That is not how this gadget works"))?))
    }

    /// Applies a checked input. Wrong actions cost nothing; a right one
    /// completes the order once. Called between [`Self::settle`] and
    /// [`Self::deal`], so every order it can see was dealt (and broadcast) by
    /// an earlier tick, seat change or input. `order` is the order the phone
    /// made the move for: only that order, still live on this gadget, can be
    /// completed. A move for an order that has ended (or for none) is stale:
    /// it completes nothing and costs nothing (a dial still turns). A dial
    /// move with a `seq` at or below the gadget's `dial_ack` is late or
    /// repeated: it changes nothing at all (not the knob, the ack or any
    /// order). One above it becomes the new ack, which alone is a change, so
    /// the owner's phone hears that its send landed. A dial move without a
    /// `seq` (an older client) turns the knob and leaves the ack alone.
    /// Returns whether anything changed and who to credit.
    fn apply_input(&mut self, gi: usize, did: Did, order: Option<&str>, seq: Option<u64>, seat: &SeatRef, now: i64) -> (bool, Vec<String>) {
        let gadget_id = self.gadgets[gi].id.clone();
        let mut changed = false;
        if let Did::Dial(v) = did {
            let g = &mut self.gadgets[gi];
            if let Some(seq) = seq {
                if seq <= g.dial_ack {
                    return (false, vec![]);
                }
                g.dial_ack = seq;
                changed = true;
            }
            changed |= g.dial != v;
            g.dial = v;
        }
        // An overdue order is a miss the next reconcile records, never a late win.
        let Some(order) = order else { return (changed, vec![]) };
        let hit = self.orders.iter().position(|o| o.id == order && o.gadget == gadget_id && o.deadline_ms > now && did.meets(&o.want));
        let Some(i) = hit else { return (changed, vec![]) };
        let o = self.orders.remove(i);
        let crew = vec![seat.id.clone(), o.shown_to.clone()];
        self.credit(&seat.id, &o.shown_to);
        self.finish(o, true, now);
        self.refresh_waiting(now);
        self.step_tank();
        (true, crew)
    }

    fn view(&self, now: Option<i64>) -> (Vec<CoopGadget>, Vec<CoopOrder>) {
        let gadgets = self
            .gadgets
            .iter()
            .map(|g| CoopGadget {
                id: g.id.clone(),
                seat_id: g.seat.clone(),
                kind: g.kind,
                label: g.label.clone(),
                dial_value: (g.kind == GadgetKind::Dial).then_some(g.dial),
                dial_ack: (g.kind == GadgetKind::Dial).then_some(g.dial_ack),
                wire_colors: (g.kind == GadgetKind::Wire).then(|| g.wires.iter().map(|c| c.to_string()).collect()),
            })
            .collect();
        let orders = self
            .orders
            .iter()
            .map(|o| CoopOrder {
                id: o.id.clone(),
                gadget_id: o.gadget.clone(),
                owner_seat_id: o.owner.clone(),
                shown_to_seat_id: o.shown_to.clone(),
                text: Some(o.text.clone()),
                want: Some(o.want.clone()),
                total_ms: o.total_ms,
                remaining_ms: now.map_or(o.total_ms, |n| u64::try_from(o.deadline_ms.saturating_sub(n)).unwrap_or(0).min(o.total_ms)),
            })
            .collect();
        (gadgets, orders)
    }
}

/// D-30: what one viewer may see of Act 4. `None` is the TV (and every
/// unseated socket, the GM and `/api/room/info`): each order's holder, owner
/// and countdown but never its `text`/`want`, and no gadgets. `Some(seat)` is
/// that phone: its own gadgets, and the orders it holds (with `text`/`want`)
/// or owns (without them, so the holder has to shout).
pub fn redact_coop(state: &mut CoopState, viewer: Option<&str>) {
    state.gadgets.retain(|g| Some(g.seat_id.as_str()) == viewer);
    state.orders.retain(|o| viewer.is_none_or(|v| o.owner_seat_id == v || o.shown_to_seat_id == v));
    for o in &mut state.orders {
        if Some(o.shown_to_seat_id.as_str()) != viewer {
            o.text = None;
            o.want = None;
        }
    }
}

fn redact_view(view: &mut ShowView, viewer: Option<&str>) {
    if let ShowView::Act4Save2026(v) = view {
        redact_coop(&mut v.coop_state, viewer);
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Coop {
    step: CoopStep,
    mission: MissionControl,
    switchboard_forced: bool,
    vault_charge: u32,
    vault_target: u32,
    launch_forced: bool,
    contributors: BTreeSet<String>,
    /// D-26: when the celebratory beat ends and the act advances by itself
    /// (Mission Control -> vault, or vault -> launch). `None` = goal not met.
    advance_at: Option<i64>,
}

impl Coop {
    fn new(seed: u64, seats: &[SeatRef], spice: SpiceLevel) -> Self {
        Coop {
            step: CoopStep::Intro,
            mission: MissionControl::new(seed, spice),
            switchboard_forced: false,
            vault_charge: 0,
            vault_target: vault_target(seats.len()),
            launch_forced: false,
            contributors: BTreeSet::new(),
            advance_at: None,
        }
    }
    /// Intro -> Mission Control: gadgets out, first orders after the warm-up.
    fn open_mission(&mut self, seats: &[SeatRef], now_ms: i64) {
        self.step = CoopStep::Switchboard;
        self.mission.start(seats, now_ms);
    }
    /// Mission Control -> vault (by the GM, or by the D-26 auto-advance at full fuel).
    fn enter_vault(&mut self, seats: usize) {
        self.switchboard_forced = !self.cleared();
        self.mission.close();
        self.vault_target = vault_target(seats);
        self.step = CoopStep::Vault;
        self.advance_at = None;
    }
    fn cleared(&self) -> bool {
        self.mission.full()
    }
    fn charged(&self) -> bool {
        self.vault_charge >= self.vault_target
    }
    /// The current step's goal is met (fuel full / vault charged).
    fn goal_met(&self) -> bool {
        match self.step {
            CoopStep::Switchboard => self.cleared(),
            CoopStep::Vault => self.charged(),
            CoopStep::Intro | CoopStep::Launched => false,
        }
    }
    /// D-26: starts the celebratory beat when the goal is newly met (and
    /// cancels it should it ever be unmet again). `true` when the public
    /// `advancing` flag changed.
    fn settle_advance(&mut self, now_ms: i64, delay_ms: u64) -> bool {
        match (self.goal_met(), self.advance_at) {
            (true, None) => {
                self.advance_at = Some(now_ms.saturating_add(i64::try_from(delay_ms).unwrap_or(i64::MAX)));
                true
            }
            (false, Some(_)) => {
                self.advance_at = None;
                true
            }
            _ => false,
        }
    }
    /// D-30: the next time Mission Control needs a tick (orders due, seats to serve, heartbeat).
    fn wake_at(&self) -> Option<i64> {
        (self.step == CoopStep::Switchboard).then(|| self.mission.wake_at()).flatten()
    }
    /// The full (unredacted) state; [`redact_coop`] cuts it down per viewer.
    fn view(&self, now: Option<i64>) -> CoopState {
        let m = &self.mission;
        let (gadgets, orders) = m.view(now);
        let fuel = m.fuel();
        CoopState {
            gadgets,
            orders,
            mission_visit: m.visit,
            fuel,
            fuel_target: 100,
            orders_done: m.done,
            orders_missed: m.missed,
            orders_to_fill: m.to_fill,
            tank: m.tank,
            recent_orders: m.recent.clone(),
            waiting_on: m
                .waiting
                .iter()
                .filter_map(|id| m.crew.get(id).map(|c| (id, c)))
                .map(|(id, c)| CoopWaiting { seat_id: id.clone(), name: c.name.clone(), needs_shout: !c.shouted, needs_work: !c.worked, offline: c.offline_since.is_some() })
                .collect(),
            power: fuel,
            stability: fuel,
            advancing: self.advance_at.is_some(),
            switchboard_cleared: self.cleared() || self.switchboard_forced,
            switchboard_forced: self.switchboard_forced,
            vault_charge: self.vault_charge.min(self.vault_target),
            vault_target: self.vault_target,
            vault_charged: self.charged(),
            launched: self.step == CoopStep::Launched,
            launch_forced: self.launch_forced,
            contributor_seat_ids: self.contributors.iter().cloned().collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct BingoSpot {
    card: usize,
    spotlight: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Act5Stage {
    Intro,
    OverUnder(RoundState),
    Bingo(BingoSpot),
}

#[derive(Debug, Clone, PartialEq)]
struct Finale {
    awards: Vec<Award>,
    personal: BTreeMap<String, PersonalAward>,
}

#[derive(Debug, Clone, PartialEq)]
enum Stage {
    Quiz(QuizAct, QuizStage),
    Coop(Coop),
    Act5(Act5Stage),
    Finale(Finale),
}

impl Stage {
    fn phase(&self) -> ShowPhase {
        match self {
            Stage::Quiz(a, _) => a.phase(),
            Stage::Coop(_) => ShowPhase::Act4Save2026,
            Stage::Act5(_) => ShowPhase::Act5WrappedBingo,
            Stage::Finale(_) => ShowPhase::FinaleAwards,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct SeatStats {
    correct: i64,
    fastest: i64,
    majority: i64,
    mashes: i64,
}

#[derive(Debug, Clone, PartialEq)]
struct Run {
    deck: ShowDeck,
    stage: Stage,
    scores: BTreeMap<String, i64>,
    /// Round ids already scored this run (points are granted once).
    scored: BTreeSet<String>,
    /// How many times each deck round has been opened (for visit round ids).
    visits: BTreeMap<String, u32>,
    names: BTreeMap<String, String>,
    stats: BTreeMap<String, SeatStats>,
    /// Most-Likely-To votes (live + survey) received, by member id.
    hot_seat_votes: BTreeMap<String, i64>,
    /// Revealed cells per bingo card index.
    bingo_revealed: BTreeMap<usize, BTreeSet<usize>>,
    /// Reactions per bingo card index.
    bingo_cheers: BTreeMap<usize, BTreeMap<ShowReaction, u32>>,
}

/// Lobby fun stats for the Finale; they survive show resets.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct LobbyStats {
    names: BTreeMap<String, String>,
    toots: BTreeMap<String, i64>,
    crown_ms: BTreeMap<String, i64>,
    crown_since: BTreeMap<String, i64>,
    last_reaction_ms: BTreeMap<String, i64>,
}

/// Where each run's secret shuffle nonce comes from.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum NonceSource {
    /// Production: the OS CSPRNG (the same source as invite tokens).
    #[default]
    Os,
    /// Tests and the explorer: reproducible decks.
    Seeded(u64),
}

impl NonceSource {
    fn nonce(self, run: u64) -> u64 {
        match self {
            NonceSource::Os => rand::RngCore::next_u64(&mut rand::rngs::OsRng),
            NonceSource::Seeded(seed) => mix(seed, &run.to_string()),
        }
    }
}

/// D-24 countdown for the open round `round_id`. Stores a deadline anchor,
/// not a ticking counter: `remaining_ms` is what was left at `anchor_ms`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct RoundTimer {
    round_id: String,
    total_ms: u64,
    remaining_ms: u64,
    anchor_ms: i64,
    paused: bool,
    /// When the "Everyone's in!" beat ends and the round reveals itself.
    all_in_at: Option<i64>,
    /// D-29: frozen by the room-wide GM pause (advance countdown only).
    held: bool,
}

impl RoundTimer {
    fn new(round_id: String, total_ms: u64, now_ms: i64) -> Self {
        RoundTimer { round_id, total_ms, remaining_ms: total_ms, anchor_ms: now_ms, paused: false, all_in_at: None, held: false }
    }
    fn frozen(&self) -> bool {
        self.paused || self.held
    }
    fn remaining_at(&self, now_ms: i64) -> u64 {
        if self.frozen() {
            return self.remaining_ms;
        }
        let elapsed = u64::try_from(now_ms.saturating_sub(self.anchor_ms)).unwrap_or(0);
        self.remaining_ms.saturating_sub(elapsed)
    }
    /// Re-bases the countdown on `now_ms` (no observable change in time left).
    fn reanchor(&mut self, now_ms: i64) {
        self.remaining_ms = self.remaining_at(now_ms);
        self.anchor_ms = now_ms;
    }
    /// When the auto-reveal is due: the end of the all-in beat when one is
    /// running (the family always gets the whole beat, even if the clock had
    /// less left), else the end of the running countdown.
    fn due_at(&self) -> Option<i64> {
        self.all_in_at.or_else(|| (!self.frozen()).then(|| self.anchor_ms.saturating_add(i64::try_from(self.remaining_ms).unwrap_or(i64::MAX))))
    }
    fn is_due(&self, now_ms: i64) -> bool {
        self.due_at().is_some_and(|d| now_ms >= d)
    }
    fn view(&self, now_ms: Option<i64>) -> RoundTimerView {
        RoundTimerView {
            total_ms: self.total_ms,
            remaining_ms: now_ms.map_or(self.remaining_ms, |n| self.remaining_at(n)),
            paused: self.frozen(),
            all_in: self.all_in_at.is_some(),
        }
    }
}

/// The authoritative show. `run == None` is the lobby.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ShowEngine {
    version: u64,
    runs_started: u64,
    nonces: NonceSource,
    run: Option<Run>,
    lobby: LobbyStats,
    /// D-24: the open round's countdown (`None` on every untimed step).
    timer: Option<RoundTimer>,
    /// D-29: the scored reveal's countdown to the automatic `show-next`.
    advance: Option<RoundTimer>,
    /// D-29: the GM switched auto-advance off (so `Default` keeps it on).
    auto_advance_off: bool,
    /// D-29: the room-wide GM pause (`set-paused`) also holds the advance.
    room_paused: bool,
    /// D-29: `RR_REVEAL_ADVANCE_MS=0` switched auto-advance off for this server
    /// (the GM toggle cannot turn it back on; see [`ShowEngine::configure`]).
    auto_advance_disabled: bool,
    /// D-29: when the reveal last auto-advanced, until the GM's next command.
    auto_advanced_at: Option<i64>,
    /// D-30: the last `missionVisit` handed out (see [`CoopState::mission_visit`]).
    last_mission_visit: u64,
}

/// Outcome of scoring one round (pure; used for both the reveal view and points).
struct Scored {
    reveal: RevealData,
    correct: BTreeSet<String>,
    majority: BTreeSet<String>,
    fastest: Option<String>,
    hot_seat_votes: BTreeMap<String, i64>,
}

fn tally(choices: &[ShowChoice], counts: impl Fn(&ShowChoice) -> u32) -> Vec<ChoiceTally> {
    choices.iter().map(|c| ChoiceTally { choice_id: c.id.clone(), label: c.label.clone(), count: counts(c) }).collect()
}

fn majority_of(t: &[ChoiceTally]) -> Vec<String> {
    let max = t.iter().map(|c| c.count).max().unwrap_or(0);
    if max == 0 {
        return vec![];
    }
    t.iter().filter(|c| c.count == max).map(|c| c.choice_id.clone()).collect()
}

fn score_choice(round: &ChoiceRound, rs: &RoundState) -> Scored {
    let live = tally(&round.choices, |c| {
        rs.answers.values().filter(|a| a.value == AnswerValue::Choice(c.id.clone())).count() as u32
    });
    let (survey_tally, custom, majority_ids) = match &round.key {
        AnswerKey::Survey { counts, custom } => {
            let st = tally(&round.choices, |c| {
                round.choices.iter().position(|x| x.id == c.id).and_then(|i| counts.get(i)).copied().unwrap_or(0)
            });
            let m = if st.iter().any(|c| c.count > 0) { majority_of(&st) } else { majority_of(&live) };
            (Some(st), custom.clone(), m)
        }
        // Survey Says!: the family's #1 answer(s) (ties share #1).
        AnswerKey::Feud { counts, .. } => {
            let st = tally(&round.choices, |c| {
                round.choices.iter().position(|x| x.id == c.id).and_then(|i| counts.get(i)).copied().unwrap_or(0)
            });
            (None, vec![], majority_of(&st))
        }
        _ => (None, vec![], majority_of(&live)),
    };
    let (survey_counts, survey_total) = match &round.key {
        AnswerKey::Feud { counts, total, .. } => (
            Some(round.choices.iter().zip(counts).map(|(c, n)| (c.id.clone(), *n)).collect::<BTreeMap<_, _>>()),
            Some(*total),
        ),
        _ => (None, None),
    };
    let mut points: BTreeMap<String, i64> = BTreeMap::new();
    let mut correct = BTreeSet::new();
    let mut majority = BTreeSet::new();
    let mut text_answers = Vec::new();
    for (seat, a) in &rs.answers {
        match &a.value {
            AnswerValue::Choice(c) => match &round.key {
                AnswerKey::Correct(k) if k == c => {
                    correct.insert(seat.clone());
                    *points.entry(seat.clone()).or_default() += points::CORRECT;
                }
                AnswerKey::Feud { .. } if majority_ids.contains(c) => {
                    correct.insert(seat.clone());
                    *points.entry(seat.clone()).or_default() += points::CORRECT;
                }
                AnswerKey::Majority | AnswerKey::Survey { .. } if majority_ids.contains(c) => {
                    majority.insert(seat.clone());
                    *points.entry(seat.clone()).or_default() += points::MAJORITY;
                }
                _ => {}
            },
            AnswerValue::Text(t) => {
                text_answers.push(TextAnswer { seat_id: seat.clone(), text: t.clone() });
                *points.entry(seat.clone()).or_default() += points::PARTICIPATION;
            }
            AnswerValue::Side(_) => {}
        }
    }
    let winners: BTreeSet<String> = correct.union(&majority).cloned().collect();
    if let Some((seat, _)) = rs.answers.iter().filter(|(s, _)| correct.contains(*s)).min_by_key(|(_, a)| a.order) {
        *points.entry(seat.clone()).or_default() += points::FASTEST_BONUS;
    }
    let fastest = rs.answers.iter().min_by_key(|(_, a)| a.order).map(|(s, _)| s.clone());
    let mut hot_seat_votes = BTreeMap::new();
    if round.kind == RoundKind::MostLikely {
        for (i, c) in round.choices.iter().enumerate() {
            let survey = match &round.key {
                AnswerKey::Survey { counts, .. } => counts.get(i).copied().unwrap_or(0),
                _ => 0,
            };
            let n = i64::from(live[i].count.saturating_add(survey));
            if let (Some(m), true) = (&c.member_id, n > 0) {
                hot_seat_votes.insert(m.clone(), n);
            }
        }
    }
    let correct_choice_id = match &round.key {
        AnswerKey::Correct(k) | AnswerKey::Feud { top: k, .. } => Some(k.clone()),
        _ => None,
    };
    let note = match (round.kind, majority_ids.first()) {
        (RoundKind::MostLikely, Some(m)) => round.choices.iter().find(|c| &c.id == m).map(|c| format!("{} is in the Hot Seat!", c.label)),
        _ => round.note.clone(),
    };
    Scored {
        reveal: RevealData {
            correct_choice_id,
            correct_side: None,
            actual_value: None,
            note,
            tally: live,
            survey_tally,
            side_tally: None,
            custom_answers: custom,
            text_answers,
            majority_choice_ids: majority_ids,
            winner_seat_ids: winners.into_iter().collect(),
            points,
            already_scored: false,
            seat_picks: rs.seat_picks(),
            survey_counts,
            survey_total,
        },
        correct,
        majority,
        fastest,
        hot_seat_votes,
    }
}

fn score_over_under(round: &OverUnderRound, rs: &RoundState) -> Scored {
    let right = round.correct();
    let mut side = SideTally { over: 0, under: 0 };
    let mut correct = BTreeSet::new();
    let mut points = BTreeMap::new();
    for (seat, a) in &rs.answers {
        if let AnswerValue::Side(s) = a.value {
            match s {
                OverUnderSide::Over => side.over += 1,
                OverUnderSide::Under => side.under += 1,
            }
            if s == right {
                correct.insert(seat.clone());
                points.insert(seat.clone(), points::OVER_UNDER);
            }
        }
    }
    if let Some((seat, _)) = rs.answers.iter().filter(|(s, _)| correct.contains(*s)).min_by_key(|(_, a)| a.order) {
        *points.entry(seat.clone()).or_default() += points::FASTEST_BONUS;
    }
    Scored {
        reveal: RevealData {
            correct_choice_id: None,
            correct_side: Some(right),
            actual_value: Some(round.actual),
            note: Some(format!("{} {}", round.actual, round.unit)),
            tally: vec![],
            survey_tally: None,
            side_tally: Some(side),
            custom_answers: vec![],
            text_answers: vec![],
            majority_choice_ids: vec![],
            winner_seat_ids: correct.iter().cloned().collect(),
            points,
            already_scored: false,
            seat_picks: rs.seat_picks(),
            survey_counts: None,
            survey_total: None,
        },
        correct,
        majority: BTreeSet::new(),
        fastest: rs.answers.iter().min_by_key(|(_, a)| a.order).map(|(s, _)| s.clone()),
        hot_seat_votes: BTreeMap::new(),
    }
}

fn choice_prompt(r: &ChoiceRound, round_id: &str) -> ShowPrompt {
    ShowPrompt {
        round_id: round_id.to_string(),
        kind: r.kind,
        title: r.title.clone(),
        body: r.body.clone(),
        media: r.media.clone(),
        choices: r.choices.clone(),
        allow_text: r.allow_text,
        line: None,
        unit: None,
        quote: r.quote.clone(),
    }
}

fn over_under_prompt(r: &OverUnderRound, round_id: &str) -> ShowPrompt {
    ShowPrompt {
        round_id: round_id.to_string(),
        kind: RoundKind::OverUnder,
        title: r.question.clone(),
        body: None,
        media: None,
        choices: vec![],
        allow_text: false,
        line: Some(r.line()),
        unit: Some(r.unit.clone()),
        quote: None,
    }
}

/// Lines (5 rows, 5 columns, 2 diagonals) whose cells are all marked: revealed
/// done, or a free space (always marked, like on the paper card).
fn bingo_lines(card: &BingoCard, revealed: &BTreeSet<usize>) -> u32 {
    if card.cells.len() < BINGO_CELLS {
        return 0;
    }
    let done = |i: usize| card.cells.get(i).is_some_and(|c| c.free_space || (c.completed && revealed.contains(&i)));
    let mut lines: Vec<[usize; 5]> = Vec::new();
    for r in 0..5 {
        lines.push([r * 5, r * 5 + 1, r * 5 + 2, r * 5 + 3, r * 5 + 4]);
        lines.push([r, r + 5, r + 10, r + 15, r + 20]);
    }
    lines.push([0, 6, 12, 18, 24]);
    lines.push([4, 8, 12, 16, 20]);
    lines.iter().filter(|l| l.iter().all(|i| done(*i))).count() as u32
}

impl Run {
    fn new(deck: ShowDeck) -> Self {
        Run {
            deck,
            stage: Stage::Quiz(QuizAct::Receipts, QuizStage::Intro),
            scores: BTreeMap::new(),
            scored: BTreeSet::new(),
            visits: BTreeMap::new(),
            names: BTreeMap::new(),
            stats: BTreeMap::new(),
            hot_seat_votes: BTreeMap::new(),
            bingo_revealed: BTreeMap::new(),
            bingo_cheers: BTreeMap::new(),
        }
    }

    /// Grants a round's points once per run. `false` if it was already scored.
    fn award(&mut self, round_id: &str, s: &Scored) -> bool {
        if !self.scored.insert(round_id.to_string()) {
            return false;
        }
        for (seat, p) in &s.reveal.points {
            *self.scores.entry(seat.clone()).or_default() += p;
        }
        for seat in &s.correct {
            self.stats.entry(seat.clone()).or_default().correct += 1;
        }
        for seat in &s.majority {
            self.stats.entry(seat.clone()).or_default().majority += 1;
        }
        if let Some(f) = &s.fastest {
            self.stats.entry(f.clone()).or_default().fastest += 1;
        }
        for (m, n) in &s.hot_seat_votes {
            *self.hot_seat_votes.entry(m.clone()).or_default() += n;
        }
        true
    }

    /// A fresh open round for deck round `base_id`, with a per-visit public id.
    fn open_round(&mut self, index: usize, base_id: &str) -> RoundState {
        let visit = self.visits.entry(base_id.to_string()).or_default();
        *visit += 1;
        let round_id = if *visit == 1 { base_id.to_string() } else { format!("{base_id}#v{visit}") };
        RoundState { index, round_id, step: RoundStep::Open, answers: BTreeMap::new(), next_order: 0 }
    }

    fn award_team(&mut self, coop: &Coop) {
        if !self.scored.insert(format!("r{}-coop", self.deck.run)) {
            return;
        }
        let p = if coop.launch_forced || coop.switchboard_forced { points::TEAM_FORCED } else { points::TEAM };
        for seat in &coop.contributors {
            *self.scores.entry(seat.clone()).or_default() += p;
        }
    }

    /// Enters `phase` at its first step.
    fn enter(&mut self, phase: ShowPhase, ctx: &ShowCtx, lobby: &LobbyStats) {
        self.stage = match phase {
            ShowPhase::Lobby | ShowPhase::Act1Receipts => Stage::Quiz(QuizAct::Receipts, QuizStage::Intro),
            ShowPhase::Act2FreezeFrame => Stage::Quiz(QuizAct::Freeze, QuizStage::Intro),
            ShowPhase::Act3HotSeat => Stage::Quiz(QuizAct::HotSeat, QuizStage::Intro),
            ShowPhase::Act4Save2026 => Stage::Coop(Coop::new(self.deck.coop_seed, ctx.seats, self.deck.spice)),
            ShowPhase::Act5WrappedBingo => Stage::Act5(Act5Stage::Intro),
            ShowPhase::FinaleAwards => Stage::Finale(self.finale(ctx.now_ms, lobby)),
        };
    }

    /// Opens the first Bingo card, or goes to the Finale when there is none.
    fn bingo_or_finale(&mut self, ctx: &ShowCtx, lobby: &LobbyStats) {
        if self.deck.bingo.is_empty() {
            self.enter(ShowPhase::FinaleAwards, ctx, lobby);
        } else {
            self.stage = Stage::Act5(Act5Stage::Bingo(BingoSpot { card: 0, spotlight: None }));
        }
    }

    /// Opens round `index` of the current quiz act, or the next act if done.
    fn quiz_round_or_next(&mut self, act: QuizAct, index: usize, ctx: &ShowCtx, lobby: &LobbyStats) {
        if let Some(base) = self.deck.quiz_rounds(act).get(index).map(|r| r.id.clone()) {
            let rs = self.open_round(index, &base);
            self.stage = Stage::Quiz(act, QuizStage::Round(rs));
        } else {
            self.enter(act.phase().next_act(), ctx, lobby);
        }
    }

    fn over_under_or_bingo(&mut self, index: usize, ctx: &ShowCtx, lobby: &LobbyStats) {
        if let Some(base) = self.deck.over_under.get(index).map(|r| r.id.clone()) {
            let rs = self.open_round(index, &base);
            self.stage = Stage::Act5(Act5Stage::OverUnder(rs));
        } else {
            self.bingo_or_finale(ctx, lobby);
        }
    }

    /// Reveals the open round, scoring it once per run, and freezes what the
    /// room sees: `points` is exactly what this reveal added to `scores`.
    /// A no-op if nothing is open.
    fn reveal(&mut self) {
        let scored = match &self.stage {
            Stage::Quiz(act, QuizStage::Round(rs)) if rs.is_open() => {
                self.deck.quiz_rounds(*act).get(rs.index).map(|r| (r.id.clone(), score_choice(r, rs)))
            }
            Stage::Act5(Act5Stage::OverUnder(rs)) if rs.is_open() => {
                self.deck.over_under.get(rs.index).map(|r| (r.id.clone(), score_over_under(r, rs)))
            }
            _ => return,
        };
        let Some((id, s)) = scored else { return };
        let mut reveal = s.reveal.clone();
        if !self.award(&id, &s) {
            reveal.points.clear();
            reveal.already_scored = true;
        }
        if let Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::OverUnder(rs)) = &mut self.stage {
            rs.step = RoundStep::Revealed(Box::new(reveal));
        }
    }

    /// D-26: every seat's current pick while a Hot Seat opinion poll is open
    /// (the chibis sprint to their coaster at once). `None` on every other
    /// step, so Receipts and Freeze Frame picks stay secret until the reveal,
    /// and on D-27's scored secret-answer rounds (Who Wrote That?! / Survey
    /// Says!), where a visible pick would let later players copy it.
    fn live_picks(&self) -> Option<BTreeMap<String, RevealSeatPick>> {
        match &self.stage {
            Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) if rs.is_open() => {
                let kind = self.deck.quiz_rounds(QuizAct::HotSeat).get(rs.index).map(|r| r.kind)?;
                matches!(kind, RoundKind::Wyr | RoundKind::Scenario | RoundKind::MostLikely).then(|| rs.seat_picks())
            }
            _ => None,
        }
    }

    /// D-26: when Act 4's celebratory beat ends (goal met, auto-advance pending).
    fn coop_advance_at(&self) -> Option<i64> {
        match &self.stage {
            Stage::Coop(c) => c.advance_at,
            _ => None,
        }
    }

    /// D-30: when Mission Control next needs a tick (order deadlines, new orders, heartbeat).
    fn coop_wake_at(&self) -> Option<i64> {
        match &self.stage {
            Stage::Coop(c) => c.wake_at(),
            _ => None,
        }
    }

    /// D-29: the visit id of a scored quiz round that is showing its reveal
    /// (Acts 1-3 and the Act 5 Over/Under), i.e. where auto-advance runs.
    fn scored_reveal(&self) -> Option<&str> {
        match &self.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::OverUnder(rs)) if !rs.is_open() => Some(&rs.round_id),
            _ => None,
        }
    }

    /// The open round's visit id and whether it takes write-ins (D-24 timer length).
    fn timed_round(&self) -> Option<(&RoundState, bool)> {
        match &self.stage {
            Stage::Quiz(act, QuizStage::Round(rs)) if rs.is_open() => Some((rs, self.deck.quiz_rounds(*act).get(rs.index).is_some_and(|r| r.allow_text))),
            Stage::Act5(Act5Stage::OverUnder(rs)) if rs.is_open() => Some((rs, false)),
            _ => None,
        }
    }

    fn launch(&mut self, forced: bool) {
        if let Stage::Coop(c) = &mut self.stage {
            c.step = CoopStep::Launched;
            c.advance_at = None;
            c.launch_forced = forced && !c.charged();
            let c = c.clone();
            self.award_team(&c);
        }
    }

    fn next(&mut self, ctx: &ShowCtx, lobby: &LobbyStats) {
        match self.stage.clone() {
            Stage::Quiz(act, QuizStage::Intro) => self.quiz_round_or_next(act, 0, ctx, lobby),
            Stage::Quiz(act, QuizStage::Round(rs)) => match rs.is_open() {
                true => self.reveal(),
                false => self.quiz_round_or_next(act, rs.index + 1, ctx, lobby),
            },
            Stage::Coop(mut c) => match c.step {
                CoopStep::Intro => {
                    c.open_mission(ctx.seats, ctx.now_ms);
                    self.stage = Stage::Coop(c);
                }
                CoopStep::Switchboard => {
                    c.enter_vault(ctx.seats.len());
                    self.stage = Stage::Coop(c);
                }
                CoopStep::Vault => self.launch(true),
                CoopStep::Launched => self.enter(ShowPhase::Act5WrappedBingo, ctx, lobby),
            },
            Stage::Act5(Act5Stage::Intro) => self.over_under_or_bingo(0, ctx, lobby),
            Stage::Act5(Act5Stage::OverUnder(rs)) => match rs.is_open() {
                true => self.reveal(),
                false => self.over_under_or_bingo(rs.index + 1, ctx, lobby),
            },
            Stage::Act5(Act5Stage::Bingo(spot)) => {
                if spot.card + 1 < self.deck.bingo.len() {
                    self.stage = Stage::Act5(Act5Stage::Bingo(BingoSpot { card: spot.card + 1, spotlight: None }));
                } else {
                    self.enter(ShowPhase::FinaleAwards, ctx, lobby);
                }
            }
            Stage::Finale(_) => {}
        }
    }

    fn skip(&mut self, ctx: &ShowCtx, lobby: &LobbyStats) {
        match self.stage.clone() {
            Stage::Quiz(act, QuizStage::Intro) => self.enter(act.phase().next_act(), ctx, lobby),
            Stage::Quiz(act, QuizStage::Round(rs)) => self.quiz_round_or_next(act, rs.index + 1, ctx, lobby),
            Stage::Coop(_) | Stage::Act5(Act5Stage::Intro) => self.enter(self.stage.phase().next_act(), ctx, lobby),
            Stage::Act5(Act5Stage::OverUnder(rs)) => self.over_under_or_bingo(rs.index + 1, ctx, lobby),
            Stage::Act5(Act5Stage::Bingo(_)) => self.next(ctx, lobby),
            Stage::Finale(_) => {}
        }
    }

    fn finale(&self, now_ms: i64, lobby: &LobbyStats) -> Finale {
        let name = |seat: &str| {
            self.names
                .get(seat)
                .or_else(|| lobby.names.get(seat))
                .cloned()
                .or_else(|| self.deck.members.iter().find(|(id, _)| id == seat).map(|(_, n)| n.clone()))
                .unwrap_or_else(|| seat.to_string())
        };
        // Everyone tied at the top value (> 0), place 1.
        let top = |it: Vec<(String, i64)>| -> Vec<AwardWinner> {
            let max = it.iter().map(|(_, v)| *v).max().unwrap_or(0);
            if max <= 0 {
                return vec![];
            }
            it.into_iter()
                .filter(|(_, v)| *v == max)
                .map(|(s, v)| AwardWinner { name: name(&s), seat_id: Some(s), value: v, place: 1 })
                .collect()
        };
        let stat = |f: fn(&SeatStats) -> i64| top(self.stats.iter().map(|(s, st)| (s.clone(), f(st))).collect());
        let mut awards: Vec<Award> = Vec::new();
        let mut push = |id: AwardId, winners: Vec<AwardWinner>| {
            if !winners.is_empty() {
                awards.push(Award { id, title: id.title().into(), blurb: id.blurb().into(), winners });
            }
        };

        let mut podium: Vec<(String, i64)> = self.scores.iter().filter(|(_, v)| **v > 0).map(|(s, v)| (s.clone(), *v)).collect();
        podium.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let mut place = 0u8;
        let mut last = None;
        let mut champions = Vec::new();
        for (s, v) in podium {
            if last != Some(v) {
                place += 1;
                last = Some(v);
            }
            if place > 3 {
                break;
            }
            champions.push(AwardWinner { name: name(&s), seat_id: Some(s), value: v, place });
        }
        push(AwardId::Champion, champions);
        push(AwardId::ReceiptsDetective, stat(|s| s.correct));
        push(AwardId::FastestFinger, stat(|s| s.fastest));
        push(AwardId::HiveMind, stat(|s| s.majority));
        push(AwardId::HotSeatMagnet, top(self.hot_seat_votes.iter().map(|(k, v)| (k.clone(), *v)).collect()));
        push(AwardId::ButtonMasher, stat(|s| s.mashes));
        push(AwardId::TootMonarch, top(lobby.toots.iter().map(|(k, v)| (k.clone(), *v)).collect()));
        let mut crown = lobby.crown_ms.clone();
        for (s, since) in &lobby.crown_since {
            *crown.entry(s.clone()).or_default() += (now_ms - since).max(0);
        }
        push(AwardId::CrownKeeper, top(crown.into_iter().collect()));
        let by_name = |n: &str| {
            self.deck.members.iter().find(|(_, m)| m.trim().eq_ignore_ascii_case(n.trim())).map(|(id, _)| id.clone())
        };
        for (id, best) in [(AwardId::Chatterbox, &self.deck.chatterbox), (AwardId::NightOwl, &self.deck.night_owl)] {
            if let Some((n, v)) = best {
                let value = i64::try_from((*v).min(MAX_SAFE_COUNT)).unwrap_or(i64::MAX);
                push(id, vec![AwardWinner { seat_id: by_name(n), name: n.clone(), value, place: 1 }]);
            }
        }
        let cards = &self.deck.bingo;
        let card_top = |vals: Vec<(usize, i64)>| -> Vec<AwardWinner> {
            let max = vals.iter().map(|(_, v)| *v).max().unwrap_or(0);
            if max <= 0 {
                return vec![];
            }
            vals.into_iter()
                .filter(|(_, v)| *v == max)
                .filter_map(|(i, v)| cards.get(i).map(|c| AwardWinner { seat_id: c.member_id.clone(), name: c.name.clone(), value: v, place: 1 }))
                .collect()
        };
        push(AwardId::BingoCrusher, card_top(cards.iter().enumerate().map(|(i, c)| (i, c.done_count() as i64)).collect()));
        push(
            AwardId::CrowdFavorite,
            card_top(self.bingo_cheers.iter().map(|(i, m)| (*i, m.values().map(|n| i64::from(*n)).sum())).collect()),
        );

        let mut seats: BTreeSet<String> = self.names.keys().cloned().collect();
        seats.extend(self.scores.keys().cloned());
        let personal = seats
            .into_iter()
            .map(|s| {
                let id = awards
                    .iter()
                    .find(|a| a.winners.iter().any(|w| w.seat_id.as_deref() == Some(s.as_str())))
                    .map(|a| a.id)
                    .unwrap_or(AwardId::Survivor);
                (s, PersonalAward { award_id: id, title: id.title().into(), blurb: id.blurb().into() })
            })
            .collect();
        Finale { awards, personal }
    }

    /// The full view (D-30: Act 4 unredacted). `now` makes order countdowns exact.
    fn view(&self, now: Option<i64>) -> ShowView {
        let answered = |rs: &RoundState| rs.answers.keys().cloned().collect::<Vec<_>>();
        match &self.stage {
            Stage::Quiz(act, qs) => {
                let rounds = self.deck.quiz_rounds(*act);
                let v = match qs {
                    QuizStage::Intro => QuizView {
                        step: ShowStep::Intro,
                        round_index: 0,
                        total_rounds: rounds.len(),
                        prompt: None,
                        answered_seat_ids: vec![],
                        reveal_data: None,
                    },
                    QuizStage::Round(rs) => QuizView {
                        step: if rs.is_open() { act.open_step() } else { act.reveal_step() },
                        round_index: rs.index,
                        total_rounds: rounds.len(),
                        prompt: rounds.get(rs.index).map(|r| choice_prompt(r, &rs.round_id)),
                        answered_seat_ids: answered(rs),
                        reveal_data: rs.reveal_data(),
                    },
                };
                match act {
                    QuizAct::Receipts => ShowView::Act1Receipts(v),
                    QuizAct::Freeze => ShowView::Act2FreezeFrame(v),
                    QuizAct::HotSeat => ShowView::Act3HotSeat(v),
                }
            }
            Stage::Coop(c) => ShowView::Act4Save2026(CoopView {
                step: match c.step {
                    CoopStep::Intro => ShowStep::Intro,
                    CoopStep::Switchboard => ShowStep::Stage1Switchboard,
                    CoopStep::Vault => ShowStep::Stage2VaultLaunch,
                    CoopStep::Launched => ShowStep::Launched,
                },
                coop_state: c.view(now),
            }),
            Stage::Act5(a) => ShowView::Act5WrappedBingo(match a {
                Act5Stage::Intro => Act5View::Quiz(QuizView {
                    step: ShowStep::Intro,
                    round_index: 0,
                    total_rounds: self.deck.over_under.len(),
                    prompt: None,
                    answered_seat_ids: vec![],
                    reveal_data: None,
                }),
                Act5Stage::OverUnder(rs) => Act5View::Quiz(QuizView {
                    step: if rs.is_open() { ShowStep::OverUnder } else { ShowStep::OverUnderReveal },
                    round_index: rs.index,
                    total_rounds: self.deck.over_under.len(),
                    prompt: self.deck.over_under.get(rs.index).map(|r| over_under_prompt(r, &rs.round_id)),
                    answered_seat_ids: answered(rs),
                    reveal_data: rs.reveal_data(),
                }),
                Act5Stage::Bingo(spot) => Act5View::Bingo(BingoView { step: ShowStep::BingoSpotlight, bingo_spotlight: self.spotlight(spot) }),
            }),
            Stage::Finale(f) => ShowView::FinaleAwards(FinaleView {
                step: ShowStep::Podium,
                awards: f.awards.clone(),
                personal_awards: f.personal.clone(),
            }),
        }
    }

    fn spotlight(&self, spot: &BingoSpot) -> BingoSpotlight {
        let empty = BTreeSet::new();
        let revealed = self.bingo_revealed.get(&spot.card).unwrap_or(&empty);
        let card = self.deck.bingo.get(spot.card);
        BingoSpotlight {
            member_index: spot.card,
            total_members: self.deck.bingo.len(),
            member_id: card.and_then(|c| c.member_id.clone()),
            member_name: card.map(|c| c.name.clone()).unwrap_or_default(),
            cells: card
                .map(|c| {
                    c.cells
                        .iter()
                        .enumerate()
                        .map(|(i, cell)| BingoCellView {
                            index: i,
                            text: cell.text.clone(),
                            state: match (revealed.contains(&i), cell.completed) {
                                (false, _) => BingoCellState::Hidden,
                                (true, true) => BingoCellState::Done,
                                (true, false) => BingoCellState::NotDone,
                            },
                            free_space: cell.free_space,
                        })
                        .collect()
                })
                .unwrap_or_default(),
            spotlight_cell: spot.spotlight,
            revealed_lines: card.map(|c| bingo_lines(c, revealed)).unwrap_or(0),
            reactions: self.bingo_cheers.get(&spot.card).cloned().unwrap_or_default(),
        }
    }

    fn bingo(&mut self, action: &BingoAction) -> Result<(), ShowError> {
        let Stage::Act5(Act5Stage::Bingo(spot)) = &mut self.stage else { return Err(ShowError::WrongStep) };
        let n = self.deck.bingo.len();
        let cells = self.deck.bingo.get(spot.card).map_or(0, |c| c.cells.len());
        match action {
            BingoAction::NextMember => *spot = BingoSpot { card: (spot.card + 1) % n.max(1), spotlight: None },
            BingoAction::SelectMember { member_id } => {
                let i = self.deck.bingo.iter().position(|c| c.member_id.as_deref() == Some(member_id.as_str())).ok_or(ShowError::UnknownMember)?;
                if i != spot.card {
                    *spot = BingoSpot { card: i, spotlight: None };
                }
            }
            BingoAction::StampAll => {
                self.bingo_revealed.entry(spot.card).or_default().extend(0..cells);
            }
            BingoAction::SpotlightCell { cell_index } => {
                if *cell_index >= cells {
                    return Err(ShowError::BadCell);
                }
                spot.spotlight = Some(*cell_index);
                self.bingo_revealed.entry(spot.card).or_default().insert(*cell_index);
            }
        }
        Ok(())
    }

    fn host_cues(&self, version: u64) -> HostCues {
        let view = self.view(None);
        let mut cues = HostCues {
            version,
            phase: view.phase(),
            step: view.step(),
            round_id: None,
            correct_choice_id: None,
            correct_label: None,
            actual_value: None,
            correct_side: None,
            survey_tally: None,
            note: None,
            live_answers: vec![],
            bingo_done_cells: vec![],
            next_hint: String::new(),
        };
        match &self.stage {
            Stage::Quiz(act, QuizStage::Round(rs)) => {
                cues.round_id = Some(rs.round_id.clone());
                if let Some(r) = self.deck.quiz_rounds(*act).get(rs.index) {
                    cues.note = r.note.clone();
                    match &r.key {
                        AnswerKey::Correct(k) | AnswerKey::Feud { top: k, .. } => {
                            cues.correct_choice_id = Some(k.clone());
                            cues.correct_label = r.choices.iter().find(|c| &c.id == k).map(|c| c.label.clone());
                        }
                        AnswerKey::Survey { .. } => cues.survey_tally = score_choice(r, rs).reveal.survey_tally,
                        AnswerKey::Majority => {}
                    }
                }
                cues.live_answers = rs.live_answers();
            }
            Stage::Act5(Act5Stage::OverUnder(rs)) => {
                cues.round_id = Some(rs.round_id.clone());
                if let Some(r) = self.deck.over_under.get(rs.index) {
                    cues.actual_value = Some(r.actual);
                    cues.correct_side = Some(r.correct());
                }
                cues.live_answers = rs.live_answers();
            }
            Stage::Coop(c) if c.step == CoopStep::Switchboard => {
                // Who holds an order, never what it says: the GM's screen is in
                // the room too (and the TV shows each countdown).
                let m = &c.mission;
                let holders: Vec<&str> = m.orders.iter().map(|o| self.names.get(&o.shown_to).map_or(o.shown_to.as_str(), String::as_str)).collect();
                let mut note = match holders.is_empty() {
                    true => format!("Fuel {}% ({} done, {} missed). Orders on their way.", m.fuel(), m.done, m.missed),
                    false => format!("Fuel {}% ({} done, {} missed). Shouting now: {}", m.fuel(), m.done, m.missed, holders.join(", ")),
                };
                // #95: who the tank is still waiting on (the GM can excuse a quiet phone).
                let waiting: Vec<&str> = m.waiting.iter().filter_map(|id| m.crew.get(id)).map(|c| c.name.as_str()).collect();
                if !waiting.is_empty() {
                    note.push_str(&format!(" Waiting on: {}.", waiting.join(", ")));
                }
                cues.note = Some(note);
            }
            Stage::Act5(Act5Stage::Bingo(spot)) => {
                if let Some(c) = self.deck.bingo.get(spot.card) {
                    cues.bingo_done_cells = c.cells.iter().enumerate().filter(|(_, c)| c.completed).map(|(i, _)| i).collect();
                }
            }
            _ => {}
        }
        cues.next_hint = match (cues.phase, cues.step) {
            (_, ShowStep::Intro) => "Next: start the first round".into(),
            (_, s) if s.is_open() => "Next: reveal the answer".into(),
            (_, s) if s.is_reveal() => "Next: next round".into(),
            (_, ShowStep::Stage1Switchboard) => "Let them shout it out (100% fuel opens the vault by itself), or Next to skip".into(),
            (_, ShowStep::Stage2VaultLaunch) => "Launches by itself when charged; Force Launch to launch now".into(),
            (_, ShowStep::Launched) => "Next: Act 5".into(),
            (_, ShowStep::BingoSpotlight) => "Stamp or spotlight cells, then Next member".into(),
            (_, ShowStep::Podium) => "Next: back to the lobby".into(),
            _ => "Start the show".into(),
        };
        cues
    }
}

impl ShowEngine {
    /// Reproducible decks (choice order, line directions) for tests and the
    /// verification explorer. Production uses [`ShowEngine::default`], whose
    /// nonces come from the OS CSPRNG.
    pub fn with_seed(seed: u64) -> Self {
        ShowEngine { nonces: NonceSource::Seeded(seed), ..Default::default() }
    }

    pub fn version(&self) -> u64 {
        self.version
    }

    /// D-29: applies the server's timer config to what the public state reports
    /// (`autoAdvance` is `false` whenever `RR_REVEAL_ADVANCE_MS=0`). Called
    /// before the first snapshot and on every command/tick.
    pub fn configure(&mut self, timers: &TimerConfig) {
        self.auto_advance_disabled = timers.auto_advance_ms == 0;
    }

    pub fn phase(&self) -> ShowPhase {
        self.run.as_ref().map_or(ShowPhase::Lobby, |r| r.stage.phase())
    }

    pub fn room_phase(&self) -> RoomPhase {
        self.phase().room_phase()
    }

    pub fn scores(&self) -> BTreeMap<String, i64> {
        self.run.as_ref().map(|r| r.scores.clone()).unwrap_or_default()
    }

    /// The spoiler-safe snapshot, with the countdown as of its last change
    /// (time-independent; used for change detection and tests).
    pub fn public_snapshot(&self) -> ShowStateSnapshot {
        self.snapshot_at(None)
    }

    /// The spoiler-safe snapshot for `/ws/room` and `/api/room/info`, with
    /// `roundTimer.remainingMs` exact at `now_ms` (late joiners included).
    pub fn public_snapshot_at(&self, now_ms: i64) -> ShowStateSnapshot {
        self.snapshot_at(Some(now_ms))
    }

    /// D-30: the snapshot one phone receives: the public state plus its own
    /// Act 4 gadgets and the orders it holds or owns.
    pub fn seat_snapshot_at(&self, seat: &str, now_ms: i64) -> ShowStateSnapshot {
        let mut s = self.full_snapshot_at(Some(now_ms));
        redact_view(&mut s.view, Some(seat));
        s
    }

    /// D-30: patches `seat`'s private Act 4 gadgets and orders into a public
    /// frame on its way to that phone. A Mission Control frame is first cut
    /// down to `seat`'s own share (so one still queued after the show moved
    /// on never hands a phone the room's order list), then refreshed from
    /// the live state while the show is still in the SAME Mission Control
    /// visit (a frame queued before the GM left and reopened the stage keeps
    /// its own visit's share, so it never carries another visit's orders
    /// under its `version`/`missionVisit`). Any other frame is left as it is.
    pub fn personalize(&self, show: &mut ShowStateSnapshot, seat: &str, now_ms: i64) {
        let ShowView::Act4Save2026(frame) = &mut show.view else { return };
        if frame.step != ShowStep::Stage1Switchboard {
            return;
        }
        redact_coop(&mut frame.coop_state, Some(seat));
        if let ShowView::Act4Save2026(mine) = self.seat_snapshot_at(seat, now_ms).view {
            if mine.step == ShowStep::Stage1Switchboard && mine.coop_state.mission_visit == frame.coop_state.mission_visit {
                frame.coop_state.gadgets = mine.coop_state.gadgets;
                frame.coop_state.orders = mine.coop_state.orders;
            }
        }
    }

    fn snapshot_at(&self, now_ms: Option<i64>) -> ShowStateSnapshot {
        let mut s = self.full_snapshot_at(now_ms);
        redact_view(&mut s.view, None);
        s
    }

    fn full_snapshot_at(&self, now_ms: Option<i64>) -> ShowStateSnapshot {
        ShowStateSnapshot {
            version: self.version,
            scores: self.scores(),
            view: self.run.as_ref().map_or(ShowView::Lobby(IdleView { step: ShowStep::Idle }), |r| r.view(now_ms)),
            round_timer: self.timer.as_ref().map(|t| t.view(now_ms)),
            auto_advance: !self.auto_advance_off && !self.auto_advance_disabled,
            advance_timer: self.advance.as_ref().map(|t| t.view(now_ms)),
            live_picks: self.run.as_ref().and_then(Run::live_picks),
        }
    }

    /// D-24: when the room should next call [`ShowEngine::tick`] (`None`: no
    /// auto-reveal pending, e.g. paused or untimed).
    pub fn next_wake_ms(&self) -> Option<i64> {
        let coop = self.run.as_ref().and_then(Run::coop_advance_at);
        let orders = self.run.as_ref().and_then(Run::coop_wake_at);
        [self.timer.as_ref().and_then(RoundTimer::due_at), coop, orders, self.advance.as_ref().and_then(RoundTimer::due_at)].into_iter().flatten().min()
    }

    /// D-24 auto-reveal: when the all-in beat is over or the running countdown
    /// hit 0, reveals through the exact `show-reveal` path (version-guarded,
    /// scores once, `seatPicks`, `version` bump). `armed_at`: the `version` the
    /// waker was scheduled at; a waker from an earlier version never fires.
    ///
    /// D-26: also ends Act 4's celebratory beat: a solved switchboard advances
    /// to the vault, a charged vault launches, through the exact `show-next`
    /// path (version-guarded, so a GM `FORCE LAUNCH` that got there first
    /// leaves nothing to fire and the rocket can never launch twice).
    pub fn tick(&mut self, armed_at: Option<u64>, ctx: &ShowCtx) -> Outcome {
        if armed_at.is_some_and(|v| v != self.version) {
            return Outcome::Unchanged;
        }
        if self.run.as_ref().and_then(Run::coop_advance_at).is_some_and(|at| ctx.now_ms >= at) {
            return self.gm(&ShowGmCommand::ShowNext { expect_version: Some(self.version) }, None, ctx).unwrap_or(Outcome::Unchanged);
        }
        // D-30: Mission Control expires and hands out orders on the clock. Like
        // player input, it never bumps `version`.
        if self.in_mission() {
            return self.seats_changed(ctx);
        }
        // D-29: the reveal stayed up long enough; same path as a GM `Next`.
        if self.advance.as_ref().is_some_and(|t| t.is_due(ctx.now_ms)) {
            let out = self.gm(&ShowGmCommand::ShowNext { expect_version: Some(self.version) }, None, ctx).unwrap_or(Outcome::Unchanged);
            if out == Outcome::Changed {
                self.auto_advanced_at = Some(ctx.now_ms);
            }
            return out;
        }
        if !self.timer.as_ref().is_some_and(|t| t.is_due(ctx.now_ms)) {
            return Outcome::Unchanged;
        }
        self.gm(&ShowGmCommand::ShowReveal { expect_version: Some(self.version) }, None, ctx).unwrap_or(Outcome::Unchanged)
    }

    fn in_mission(&self) -> bool {
        matches!(&self.run, Some(Run { stage: Stage::Coop(c), .. }) if c.step == CoopStep::Switchboard)
    }

    /// D-30: brings Mission Control in line with `ctx.seats` at `ctx.now_ms`
    /// (the clock's tick, and every join, leave, kick or dropped phone).
    /// Never bumps `version`. `Changed` when any phone's view moved.
    pub fn seats_changed(&mut self, ctx: &ShowCtx) -> Outcome {
        if !self.in_mission() {
            return Outcome::Unchanged;
        }
        // Late joiners' names, for the GM's "Shouting now" cue.
        self.remember(ctx.seats);
        let Some(Run { stage: Stage::Coop(c), .. }) = self.run.as_mut() else { return Outcome::Unchanged };
        if c.step != CoopStep::Switchboard {
            return Outcome::Unchanged;
        }
        let moved = c.mission.reconcile(ctx.seats, ctx.now_ms, ctx.timers.coop_order_ms);
        let beat = c.settle_advance(ctx.now_ms, ctx.timers.coop_advance_ms);
        if moved || beat {
            Outcome::Changed
        } else {
            Outcome::Unchanged
        }
    }

    /// D-24: once every connected seat (at least one) has answered the open
    /// round, starts the "Everyone's in!" beat. Never while paused; an armed
    /// beat is never restarted and runs to the end even if someone new joins
    /// (only a GM reveal/skip/jump/reset, pause or extend cancels it).
    /// `Changed` when the beat started (the public snapshot gained `allIn`).
    pub fn arm_all_in(&mut self, ctx: &ShowCtx) -> Outcome {
        let Some(t) = self.timer.as_ref() else { return Outcome::Unchanged };
        if t.paused || t.all_in_at.is_some() || ctx.seats.is_empty() {
            return Outcome::Unchanged;
        }
        let all_in = self
            .run
            .as_ref()
            .and_then(Run::timed_round)
            .is_some_and(|(rs, _)| rs.round_id == t.round_id && ctx.seats.iter().all(|s| rs.answers.contains_key(&s.id)));
        let Some(t) = self.timer.as_mut().filter(|_| all_in) else { return Outcome::Unchanged };
        t.reanchor(ctx.now_ms);
        // The beat always runs its full length: a clock with less left is
        // topped up so it never shows 0:00 before the reveal.
        t.remaining_ms = t.remaining_ms.max(ctx.timers.all_in_delay_ms);
        t.total_ms = t.total_ms.max(t.remaining_ms);
        t.all_in_at = Some(ctx.now_ms.saturating_add(i64::try_from(ctx.timers.all_in_delay_ms).unwrap_or(i64::MAX)));
        Outcome::Changed
    }

    /// Starts a fresh countdown when a new round visit opens; drops it on
    /// every untimed step. Pause/extend state survives only within one visit.
    fn sync_timer(&mut self, ctx: &ShowCtx) {
        let open = self.run.as_ref().and_then(Run::timed_round).map(|(rs, text)| (rs.round_id.clone(), text));
        self.timer = match open {
            None => None,
            Some((id, _)) if self.timer.as_ref().is_some_and(|t| t.round_id == id) => self.timer.take(),
            Some((round_id, text)) => Some(RoundTimer::new(round_id, ctx.timers.round_ms(text), ctx.now_ms)),
        };
        let revealed = self.run.as_ref().and_then(Run::scored_reveal).map(str::to_owned);
        let ms = ctx.timers.auto_advance_ms;
        self.advance = match revealed {
            Some(_) if self.auto_advance_off || ms == 0 => None,
            None => None,
            Some(id) if self.advance.as_ref().is_some_and(|t| t.round_id == id) => self.advance.take(),
            Some(id) => Some(RoundTimer { held: self.room_paused, ..RoundTimer::new(id, ms, ctx.now_ms) }),
        };
    }

    /// D-29: the room-wide GM pause (`set-paused` on `/ws/gm`) also holds the
    /// reveal's auto-advance countdown. `Changed` (and a `version` bump, so a
    /// queued waker is stale) when a running advance countdown froze or resumed.
    pub fn set_room_paused(&mut self, paused: bool, now_ms: i64) -> Outcome {
        self.room_paused = paused;
        let Some(t) = self.advance.as_mut().filter(|t| t.held != paused) else { return Outcome::Unchanged };
        t.reanchor(now_ms);
        t.held = paused;
        self.version += 1;
        Outcome::Changed
    }

    /// `show-timer-pause` / `show-timer-extend`. `wrong_step` without a running countdown.
    /// D-29: on a scored reveal they act on the auto-advance countdown instead.
    fn timer_command(&mut self, cmd: &ShowGmCommand, now_ms: i64) -> Result<(), ShowError> {
        let t = self.timer.as_mut().or(self.advance.as_mut()).ok_or(ShowError::WrongStep)?;
        match cmd {
            ShowGmCommand::ShowTimerPause { paused, .. } if *paused != t.paused => {
                t.reanchor(now_ms);
                t.paused = *paused;
                t.all_in_at = None;
            }
            ShowGmCommand::ShowTimerExtend { add_ms, .. } => {
                t.reanchor(now_ms);
                let add = (*add_ms).clamp(TIMER_EXTEND_MIN_MS, TIMER_EXTEND_MAX_MS);
                let cap = TIMER_MAX_REMAINING_MS.max(t.total_ms).max(t.remaining_ms);
                t.remaining_ms = t.remaining_ms.saturating_add(add).min(cap);
                t.total_ms = t.total_ms.max(t.remaining_ms);
                t.all_in_at = None;
            }
            _ => {}
        }
        Ok(())
    }

    /// GM-only cues (answer keys included). Never send these to `/ws/room`.
    pub fn host_cues(&self) -> HostCues {
        match &self.run {
            Some(r) => r.host_cues(self.version),
            None => HostCues {
                version: self.version,
                phase: ShowPhase::Lobby,
                step: ShowStep::Idle,
                round_id: None,
                correct_choice_id: None,
                correct_label: None,
                actual_value: None,
                correct_side: None,
                survey_tally: None,
                note: None,
                live_answers: vec![],
                bingo_done_cells: vec![],
                next_hint: "Start the show".into(),
            },
        }
    }

    fn remember(&mut self, seats: &[SeatRef]) {
        if let Some(r) = &mut self.run {
            for s in seats {
                r.names.insert(s.id.clone(), s.name.clone());
            }
        }
    }

    fn start(&mut self, deck: Option<&DeckSource>) -> Result<(), ShowError> {
        let src = deck.ok_or(ShowError::DeckUnavailable)?;
        self.runs_started += 1;
        let nonce = self.nonces.nonce(self.runs_started);
        self.run = Some(Run::new(ShowDeck::build(src, self.runs_started, nonce)));
        Ok(())
    }

    /// Applies one GM command. Only this method changes phase, step, version or scores.
    /// `Changed` (and a `version` bump) when the public show state moved, and
    /// always for `show-start` / `show-reset-lobby`, so a click queued against
    /// an earlier run is `stale_version`. A repeated pacing command is a no-op;
    /// one carrying a stale `expectVersion` is refused. A failed command changes nothing.
    pub fn gm(&mut self, cmd: &ShowGmCommand, deck: Option<&DeckSource>, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        if cmd.expect_version().is_some_and(|e| e != self.version) {
            return Err(ShowError::StaleVersion);
        }
        if self.late_for_auto_advance(cmd, ctx.now_ms) {
            return Err(ShowError::StaleVersion);
        }
        self.configure(&ctx.timers);
        let before = self.clone();
        // Compared at `now`: `+15s` re-anchors the deadline, so the stored
        // remaining time can match the old one while the clock moved.
        let before_view = self.public_snapshot_at(ctx.now_ms);
        if let Err(e) = self.gm_inner(cmd, deck, ctx) {
            *self = before;
            return Err(e);
        }
        self.sync_timer(ctx);
        if cmd.steps_show() {
            self.auto_advanced_at = None;
        }
        if matches!(cmd, ShowGmCommand::ShowTimerPause { paused: false, .. }) {
            // Resuming a round everyone already answered goes straight to the beat.
            self.arm_all_in(ctx);
        }
        if !cmd.starts_or_ends_run() && self.public_snapshot_at(ctx.now_ms) == before_view {
            return Ok(Outcome::Unchanged);
        }
        self.version += 1;
        // D-30: a freshly opened Mission Control gets a visit id that is
        // unique even across restarts (see `CoopState::mission_visit`).
        if let Some(Run { stage: Stage::Coop(c), .. }) = self.run.as_mut() {
            if c.step == CoopStep::Switchboard && c.mission.visit == 0 {
                let visit = self.last_mission_visit.saturating_add(1).max(u64::try_from(ctx.now_ms).unwrap_or(0));
                c.mission.visit = visit;
                self.last_mission_visit = visit;
            }
        }
        Ok(Outcome::Changed)
    }

    /// D-29: an unversioned `show-next` / `show-skip` / `show-reveal` /
    /// `show-unfreeze` that lands right after the reveal auto-advanced (and
    /// before any other GM command) was meant for the reveal the GM was looking
    /// at; acting on it would reveal or skip the brand-new step. Versioned
    /// commands are already refused by `expectVersion`.
    fn late_for_auto_advance(&self, cmd: &ShowGmCommand, now_ms: i64) -> bool {
        let pacing = matches!(
            cmd,
            ShowGmCommand::ShowNext { expect_version: None }
                | ShowGmCommand::ShowSkip { expect_version: None }
                | ShowGmCommand::ShowReveal { expect_version: None }
                | ShowGmCommand::ShowUnfreeze { expect_version: None }
        );
        pacing && self.auto_advanced_at.is_some_and(|at| now_ms < at.saturating_add(AUTO_ADVANCE_GRACE_MS))
    }

    fn gm_inner(&mut self, cmd: &ShowGmCommand, deck: Option<&DeckSource>, ctx: &ShowCtx) -> Result<(), ShowError> {
        match cmd {
            ShowGmCommand::ShowResetLobby | ShowGmCommand::ShowJumpAct { phase: ShowPhase::Lobby } => {
                self.run = None;
                return Ok(());
            }
            ShowGmCommand::ShowStart => {
                self.start(deck)?;
                self.remember(ctx.seats);
                return Ok(());
            }
            ShowGmCommand::ShowTimerPause { .. } | ShowGmCommand::ShowTimerExtend { .. } => {
                return self.timer_command(cmd, ctx.now_ms);
            }
            ShowGmCommand::ShowSetAutoAdvance { enabled } => {
                self.auto_advance_off = !enabled;
                return Ok(());
            }
            ShowGmCommand::ShowJumpAct { phase } => {
                if self.run.is_none() {
                    self.start(deck)?;
                }
                self.remember(ctx.seats);
                let lobby = self.lobby.clone();
                if let Some(r) = &mut self.run {
                    r.enter(*phase, ctx, &lobby);
                }
                return Ok(());
            }
            _ => {}
        }
        self.remember(ctx.seats);
        let lobby = self.lobby.clone();
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        match cmd {
            ShowGmCommand::ShowNext { .. } => {
                if matches!(run.stage, Stage::Finale(_)) {
                    self.run = None;
                } else {
                    run.next(ctx, &lobby);
                }
                Ok(())
            }
            ShowGmCommand::ShowSkip { .. } => {
                run.skip(ctx, &lobby);
                Ok(())
            }
            ShowGmCommand::ShowReveal { .. } => {
                run.reveal();
                Ok(())
            }
            ShowGmCommand::ShowUnfreeze { .. } => match &run.stage {
                Stage::Quiz(QuizAct::Freeze, QuizStage::Round(rs)) if rs.is_open() => {
                    run.reveal();
                    Ok(())
                }
                Stage::Quiz(QuizAct::Freeze, QuizStage::Round(_)) => Ok(()),
                _ => Err(ShowError::WrongStep),
            },
            ShowGmCommand::ShowForceLaunch { .. } => match &mut run.stage {
                Stage::Coop(c) if c.step == CoopStep::Switchboard => {
                    c.enter_vault(ctx.seats.len());
                    Ok(())
                }
                Stage::Coop(c) if c.step == CoopStep::Vault => {
                    run.launch(true);
                    Ok(())
                }
                Stage::Coop(c) if c.step == CoopStep::Launched => Ok(()),
                _ => Err(ShowError::WrongStep),
            },
            ShowGmCommand::ShowBingoAction { action } => run.bingo(action),
            ShowGmCommand::ShowCoopExcuse { seat_id } => match &mut run.stage {
                Stage::Coop(c) if c.step == CoopStep::Switchboard => {
                    c.mission.excuse(seat_id).ok_or(ShowError::InvalidInput("That player is not in Mission Control"))?;
                    c.mission.reconcile(ctx.seats, ctx.now_ms, ctx.timers.coop_order_ms);
                    c.settle_advance(ctx.now_ms, ctx.timers.coop_advance_ms);
                    Ok(())
                }
                _ => Err(ShowError::WrongStep),
            },
            ShowGmCommand::ShowStart
            | ShowGmCommand::ShowJumpAct { .. }
            | ShowGmCommand::ShowResetLobby
            | ShowGmCommand::ShowTimerPause { .. }
            | ShowGmCommand::ShowTimerExtend { .. }
            | ShowGmCommand::ShowSetAutoAdvance { .. } => Ok(()),
        }
    }

    /// `show-submit-answer` from a seated player. Idempotent per seat: a
    /// re-submit before the reveal replaces the answer (`HostCuesOnly`: the
    /// public `answeredSeatIds` did not change, so the room learns nothing);
    /// after it, it is refused. `round_id` must name this visit to the round.
    pub fn submit_answer(&mut self, seat: &SeatRef, round_id: &str, input: AnswerInput) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let text = input.text.as_deref().map(|t| clean_text(t, MAX_TEXT_ANSWER_CHARS + 1));
        let given = usize::from(input.choice_id.is_some()) + usize::from(text.is_some()) + usize::from(input.over_under.is_some());
        if given != 1 {
            return Err(ShowError::InvalidAnswer("Send exactly one of choiceId, text or overUnder"));
        }
        let live = matches!(run.stage, Stage::Quiz(QuizAct::HotSeat, _));
        let (rs, value) = match &mut run.stage {
            Stage::Quiz(act, QuizStage::Round(rs)) => {
                let round = run.deck.quiz_rounds(*act).get(rs.index).ok_or(ShowError::StaleRound)?;
                if rs.round_id != round_id {
                    return Err(ShowError::StaleRound);
                }
                let value = match (&input.choice_id, text) {
                    (Some(c), _) if round.choices.iter().any(|x| &x.id == c) => AnswerValue::Choice(c.clone()),
                    (Some(_), _) => return Err(ShowError::InvalidAnswer("Unknown choice")),
                    (None, Some(t)) if round.allow_text => {
                        if t.is_empty() || t.chars().count() > MAX_TEXT_ANSWER_CHARS {
                            return Err(ShowError::InvalidAnswer("Answers are 1-140 characters"));
                        }
                        AnswerValue::Text(t)
                    }
                    _ => return Err(ShowError::InvalidAnswer("This round needs a choice")),
                };
                (rs, value)
            }
            Stage::Act5(Act5Stage::OverUnder(rs)) => {
                if rs.round_id != round_id {
                    return Err(ShowError::StaleRound);
                }
                let Some(side) = input.over_under else { return Err(ShowError::InvalidAnswer("Pick over or under")) };
                (rs, AnswerValue::Side(side))
            }
            _ => return Err(ShowError::StaleRound),
        };
        if !rs.is_open() {
            return Err(ShowError::AnswersClosed);
        }
        let out = match rs.upsert(&seat.id, value) {
            // D-26: a changed Hot Seat pick moves that chibi on every TV.
            Outcome::HostCuesOnly if live => Outcome::Changed,
            out => out,
        };
        run.names.insert(seat.id.clone(), seat.name.clone());
        Ok(out)
    }

    fn current_round_mut(&mut self) -> Option<&mut RoundState> {
        match &mut self.run.as_mut()?.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::OverUnder(rs)) => Some(rs),
            _ => None,
        }
    }

    /// This seat's answer to `round_id` while that visit is the current round.
    pub fn answer_of(&self, round_id: &str, seat: &str) -> Option<AnswerView> {
        let rs = match &self.run.as_ref()?.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::OverUnder(rs)) => rs,
            _ => return None,
        };
        (rs.round_id == round_id).then(|| rs.answers.get(seat).map(|a| a.value.view())).flatten()
    }

    /// A seat that can never come back (a departed guest): drops its ballot
    /// from the open round and its reaction cooldown, so guest churn cannot
    /// grow either beyond the guests actually in the room. Earned points and
    /// awards stay. `Changed` when the public `answeredSeatIds` shrank.
    pub fn forget_seat(&mut self, seat: &str) -> Outcome {
        self.lobby.last_reaction_ms.remove(seat);
        match self.current_round_mut().filter(|rs| rs.is_open()).and_then(|rs| rs.answers.remove(seat)) {
            Some(_) => Outcome::Changed,
            None => Outcome::Unchanged,
        }
    }

    /// `show-coop-input`. `ctx.seats` are the currently connected seats. D-30
    /// stage 1: `control_id` is a gadget id; only its owner may work it
    /// (#95: never anyone else, even once the owner left), a wrong action costs nothing and a right one
    /// completes its order once. `visit` is the `missionVisit` the phone saw:
    /// required, and a move made in another visit is `StaleRound` (gadget and
    /// order ids restart every visit, so it could otherwise finish a new
    /// visit's order). D-26: meeting the goal (fuel full, vault
    /// charged) starts the `coop_advance_ms` beat (public `advancing`);
    /// [`ShowEngine::tick`] then advances. `order` is the order id the move
    /// was made for: it can complete that order and no other (see
    /// [`MissionControl::apply_input`]). Never bumps `version` itself.
    #[allow(clippy::too_many_arguments)]
    pub fn coop_input(&mut self, seat: &SeatRef, stage: CoopStageId, control_id: &str, value: CoopValue, visit: Option<u64>, order: Option<&str>, seq: Option<u64>, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        let seats = ctx.seats;
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let Stage::Coop(c) = &mut run.stage else { return Err(ShowError::WrongStep) };
        let out = match (c.step, stage) {
            (CoopStep::Switchboard, CoopStageId::Switchboard) => {
                match visit {
                    None => return Err(ShowError::InvalidInput("Send the missionVisit you saw")),
                    Some(v) if v != c.mission.visit => return Err(ShowError::StaleRound),
                    Some(_) => {}
                }
                let (gi, did) = c.mission.check_input(seat, control_id, value)?;
                // Expire -> apply -> deal. Orders due by now are settled BEFORE
                // the input, exactly as the clock's tick would have, so the tank
                // never depends on whether the waker or the input reached the
                // engine first; new orders are dealt only AFTER it, so an input
                // can never complete an order no phone has been sent yet.
                let swept = c.mission.settle(seats, ctx.now_ms);
                let (moved, crew) = c.mission.apply_input(gi, did, order, seq, seat, ctx.now_ms);
                let mut joined = false;
                for id in crew {
                    joined |= c.contributors.insert(id);
                }
                let served = c.mission.deal(seats, ctx.now_ms, ctx.timers.coop_order_ms);
                if swept || moved || joined || served {
                    Outcome::Changed
                } else {
                    Outcome::Unchanged
                }
            }
            (CoopStep::Vault, CoopStageId::Vault) => {
                if control_id != MASH_CONTROL || matches!(value, CoopValue::Bool(false)) {
                    return Err(ShowError::InvalidInput("Mash with controlId \"mash\""));
                }
                if c.charged() {
                    return Ok(Outcome::Unchanged);
                }
                c.vault_charge += 1;
                c.contributors.insert(seat.id.clone());
                run.stats.entry(seat.id.clone()).or_default().mashes += 1;
                Outcome::Changed
            }
            _ => return Err(ShowError::WrongStep),
        };
        let out = if c.settle_advance(ctx.now_ms, ctx.timers.coop_advance_ms) { Outcome::Changed } else { out };
        run.names.insert(seat.id.clone(), seat.name.clone());
        Ok(out)
    }

    /// `show-react`. Returns the event to broadcast, or `None` when the seat
    /// is still cooling down (dropped silently).
    pub fn react(&mut self, seat: &SeatRef, reaction: ShowReaction, now_ms: i64) -> Option<ReactionEvent> {
        let last = self.lobby.last_reaction_ms.get(&seat.id).copied();
        if last.is_some_and(|t| now_ms - t < REACTION_COOLDOWN_MS && now_ms >= t) {
            return None;
        }
        self.lobby.last_reaction_ms.insert(seat.id.clone(), now_ms);
        self.lobby.names.insert(seat.id.clone(), seat.name.clone());
        let mut target = None;
        if let Some(run) = &mut self.run {
            if let Stage::Act5(Act5Stage::Bingo(spot)) = &run.stage {
                *run.bingo_cheers.entry(spot.card).or_default().entry(reaction).or_default() += 1;
                target = Some(run.deck.bingo.get(spot.card).map(BingoCard::key).unwrap_or_default());
            }
        }
        Some(ReactionEvent { reaction, target_member_id: target })
    }

    /// Lobby emote (Finale "Toot Monarch").
    pub fn record_emote(&mut self, seat: &SeatRef, kind: LobbyEmoteKind) {
        self.lobby.names.insert(seat.id.clone(), seat.name.clone());
        if matches!(kind, LobbyEmoteKind::Toot | LobbyEmoteKind::MegaRip) {
            *self.lobby.toots.entry(seat.id.clone()).or_default() += 1;
        }
    }

    /// Hat swap (Finale "Crown Keeper" counts time since swapping to the crown).
    pub fn record_hat(&mut self, seat: &SeatRef, hat: ToyHatId, now_ms: i64) {
        self.lobby.names.insert(seat.id.clone(), seat.name.clone());
        let wearing = self.lobby.crown_since.get(&seat.id).copied();
        match (hat == ToyHatId::Crown, wearing) {
            (true, None) => {
                self.lobby.crown_since.insert(seat.id.clone(), now_ms);
            }
            (false, Some(since)) => {
                self.lobby.crown_since.remove(&seat.id);
                *self.lobby.crown_ms.entry(seat.id.clone()).or_default() += (now_ms - since).max(0);
            }
            _ => {}
        }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{SubmissionItem, SurveyAnswer};
    use serde_json::{json, Value};

    fn seat(id: &str) -> SeatRef {
        SeatRef { id: id.into(), name: id.to_uppercase() }
    }

    fn members() -> Vec<(String, String)> {
        ["ann", "bob", "cy", "dee"].iter().map(|m| (m.to_string(), m.to_uppercase())).collect()
    }

    fn media(id: &str, member: &str, kind: MediaKind, caption: &str, act: AssignedAct, freeze: Option<f64>) -> SubmissionItem {
        SubmissionItem {
            id: id.into(),
            member_id: member.into(),
            member_name: member.to_uppercase(),
            kind,
            mime_type: "image/jpeg".into(),
            size_bytes: 1,
            media_url: format!("/api/gm/media/{id}/file"),
            caption: caption.into(),
            trivia_prompt: None,
            freeze_at_sec: freeze,
            status: SubmissionStatus::Approved,
            assigned_act: act,
            exif_stripped: true,
            created_at: "2026-01-01T00:00:00Z".into(),
        }
    }

    fn rich_source() -> DeckSource {
        DeckSource {
            members: members(),
            media: vec![
                media("m1", "ann", MediaKind::Photo, "Beach day", AssignedAct::Receipts, None),
                media("m2", "bob", MediaKind::Photo, "Burnt turkey", AssignedAct::Unassigned, None),
                media("v1", "cy", MediaKind::Video, "He fell in the pool", AssignedAct::FreezeFrame, Some(4.5)),
            ],
            prompts: vec![],
            survey_questions: crate::survey::preset(SurveyPresetId::Unhinged),
            survey_answers: vec![SurveyAnswer {
                question_id: "unhinged-01".into(),
                member_id: "ann".into(),
                member_name: "ANN".into(),
                selected_choice: Some(1),
                custom_answer: None,
                target_member_id: None,
                note: None,
                updated_at: "x".into(),
            }],
            chat_stats: None,
            bingo: parse_bingo(gm_studio_bingo().to_string().as_bytes()),
            ..Default::default()
        }
    }

    /// Exactly what GM Studio's bingo editor persists to `bingo.json`: a map
    /// keyed by member id, 25 cells each, `freeSpace` only when set.
    fn gm_studio_bingo() -> Value {
        let cell = |i: usize| {
            let mut c = json!({"text": format!("goal {i}"), "completed": i.is_multiple_of(6) && i != 12});
            if i == 12 {
                c["freeSpace"] = json!(true);
                c["text"] = json!("FREE");
            }
            if i == 6 {
                c["progressNote"] = json!("halfway");
                c["revisedFrom"] = json!("old goal");
                c["mediaId"] = json!("bm-1");
                c["highlight"] = json!(true);
            }
            c
        };
        let card = |id: &str, title: &str, cells: Vec<Value>| json!({"memberId": id, "title": title, "cells": cells, "updatedAt": "2026-11-30T12:00:00Z"});
        let mut bob: Vec<Value> = (0..25).map(|i| json!({"text": format!("bob {i}"), "completed": false})).collect();
        bob[0] = json!({"text": "learn guitar", "completed": false});
        bob[1] = json!({"text": "run 5k", "completed": true});
        json!({
            "cards": {
                "ann": card("ann", "ANN's 2026 Bingo", (0..25).map(cell).collect()),
                "bob": card("bob", "BOB's 2026 Bingo", bob),
            },
            "media": {"bm-1": {"id": "bm-1", "memberId": "ann", "fileName": "x.jpg", "mimeType": "image/jpeg", "sizeBytes": 1, "exifStripped": true, "createdAt": "x"}}
        })
    }

    fn ctx(seats: &[SeatRef]) -> ShowCtx<'_> {
        ShowCtx { seats, now_ms: 1_000, timers: TimerConfig::default() }
    }

    fn gm(e: &mut ShowEngine, cmd: ShowGmCommand, src: &DeckSource, seats: &[SeatRef]) -> Result<Outcome, ShowError> {
        e.gm(&cmd, Some(src), &ctx(seats))
    }

    fn next(e: &mut ShowEngine, src: &DeckSource, seats: &[SeatRef]) {
        gm(e, ShowGmCommand::ShowNext { expect_version: None }, src, seats).unwrap();
    }

    fn snap(e: &ShowEngine) -> Value {
        serde_json::to_value(e.public_snapshot()).unwrap()
    }

    fn round_id(e: &ShowEngine) -> String {
        e.public_snapshot().view.quiz().and_then(|q| q.prompt.clone()).map(|p| p.round_id).unwrap()
    }

    #[test]
    fn wire_names_match_the_typescript_contract() {
        let names: Vec<Value> = ShowPhase::ALL.iter().map(|p| serde_json::to_value(p).unwrap()).collect();
        assert_eq!(
            names,
            ["lobby", "act1_receipts", "act2_freeze_frame", "act3_hot_seat", "act4_save_2026", "act5_wrapped_bingo", "finale_awards"]
        );
        assert_eq!(serde_json::to_value(ShowStep::Stage1Switchboard).unwrap(), "stage1_switchboard");
        assert_eq!(serde_json::to_value(ShowStep::Stage2VaultLaunch).unwrap(), "stage2_vault_launch");
        assert_eq!(serde_json::to_value(ShowStep::UnfrozenReveal).unwrap(), "unfrozen_reveal");
        assert_eq!(serde_json::to_value(ShowReaction::GoalpostMove).unwrap(), "goalpost_move");
        let c: ShowRoomCommand = serde_json::from_value(json!({"type": "show-submit-answer", "roundId": "r", "choiceId": "c1"})).unwrap();
        assert!(matches!(c, ShowRoomCommand::ShowSubmitAnswer { choice_id: Some(_), text: None, over_under: None, .. }));
        let c: ShowRoomCommand = serde_json::from_value(json!({"type": "show-coop-input", "stage": "switchboard", "controlId": "x", "value": 3})).unwrap();
        assert!(matches!(c, ShowRoomCommand::ShowCoopInput { value: CoopValue::Number(_), .. }));
        let c: ShowGmCommand = serde_json::from_value(json!({"type": "show-bingo-action", "action": "spotlight_cell", "cellIndex": 3})).unwrap();
        assert!(matches!(c, ShowGmCommand::ShowBingoAction { action: BingoAction::SpotlightCell { cell_index: 3 } }));
        let c: ShowGmCommand = serde_json::from_value(json!({"type": "show-bingo-action", "action": "select_member", "memberId": "ann"})).unwrap();
        assert_eq!(serde_json::to_value(&c).unwrap(), json!({"type": "show-bingo-action", "action": "select_member", "memberId": "ann"}));
        assert!(serde_json::from_value::<ShowGmCommand>(json!({"type": "show-next"})).is_ok());
        assert!(serde_json::from_value::<ShowGmCommand>(json!({"type": "show-jump-act", "phase": "act4_save_2026"})).is_ok());
        // GM commands never parse as room commands.
        for t in ["show-start", "show-next", "show-reveal", "show-jump-act", "show-skip", "show-force-launch", "show-reset-lobby", "show-unfreeze", "show-bingo-action"] {
            assert!(serde_json::from_value::<ShowRoomCommand>(json!({"type": t, "phase": "act1_receipts", "action": "stamp_all"})).is_err(), "{t}");
        }
    }

    #[test]
    fn snapshot_round_trips_and_is_flat() {
        let src = rich_source();
        let mut e = ShowEngine::default();
        let v = snap(&e);
        assert_eq!(v["phase"], "lobby");
        assert_eq!(v["step"], "idle");
        gm(&mut e, ShowGmCommand::ShowStart, &src, &[seat("ann")]).unwrap();
        next(&mut e, &src, &[]);
        let v = snap(&e);
        assert_eq!(v["phase"], "act1_receipts");
        assert_eq!(v["step"], "prompt");
        assert_eq!(v["roundIndex"], 0);
        assert!(v["prompt"]["choices"].is_array());
        let back: ShowStateSnapshot = serde_json::from_value(v).unwrap();
        assert_eq!(back, e.public_snapshot());
        // Every phase's snapshot round-trips.
        for p in ShowPhase::ALL {
            gm(&mut e, ShowGmCommand::ShowJumpAct { phase: p }, &src, &[]).unwrap();
            for _ in 0..3 {
                let s = e.public_snapshot();
                let v = serde_json::to_value(&s).unwrap();
                assert_eq!(serde_json::from_value::<ShowStateSnapshot>(v).unwrap(), s, "{p:?}");
                if e.phase() == ShowPhase::Lobby {
                    break;
                }
                next(&mut e, &src, &[]);
            }
        }
    }

    #[test]
    fn full_arc_lobby_to_finale_and_back() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = ShowEngine::default();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowNext { expect_version: None }, &src, &seats), Err(ShowError::NotRunning));
        gm(&mut e, ShowGmCommand::ShowStart, &src, &seats).unwrap();
        let mut seen = vec![(e.phase(), e.public_snapshot().view.step())];
        for _ in 0..500 {
            if e.phase() == ShowPhase::Lobby {
                break;
            }
            let s = e.public_snapshot().view;
            assert!(s.phase().steps().contains(&s.step()), "{:?}/{:?}", s.phase(), s.step());
            next(&mut e, &src, &seats);
            let s = e.public_snapshot().view;
            if seen.last() != Some(&(s.phase(), s.step())) {
                seen.push((s.phase(), s.step()));
            }
        }
        let phases: Vec<ShowPhase> = seen.iter().map(|(p, _)| *p).fold(vec![], |mut acc, p| {
            if acc.last() != Some(&p) {
                acc.push(p);
            }
            acc
        });
        assert_eq!(phases, ShowPhase::ALL[1..].iter().copied().chain([ShowPhase::Lobby]).collect::<Vec<_>>());
        for step in [
            ShowStep::Frozen,
            ShowStep::UnfrozenReveal,
            ShowStep::Vote,
            ShowStep::Stage1Switchboard,
            ShowStep::Stage2VaultLaunch,
            ShowStep::Launched,
            ShowStep::OverUnder,
            ShowStep::OverUnderReveal,
            ShowStep::BingoSpotlight,
            ShowStep::Podium,
        ] {
            assert!(seen.iter().any(|(_, s)| *s == step), "never saw {step:?}");
        }
    }

    #[test]
    fn act1_scoring_and_spoiler_safety() {
        let src = rich_source();
        let (a, b) = (seat("ann"), seat("bob"));
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowStart, &src, &[a.clone(), b.clone()]).unwrap();
        // Intro: no prompt, answers closed.
        assert!(snap(&e).get("prompt").is_none());
        assert_eq!(e.submit_answer(&a, "r1-a1-0", AnswerInput { choice_id: Some("c0".into()), ..Default::default() }), Err(ShowError::StaleRound));
        next(&mut e, &src, &[]);
        let rid = round_id(&e);
        let cues = e.host_cues();
        let correct = cues.correct_choice_id.clone().unwrap();
        let wrong = e.public_snapshot().view.quiz().unwrap().prompt.as_ref().unwrap().choices.iter().find(|c| c.id != correct).unwrap().id.clone();
        // Spoiler safety: nothing in the public JSON names the answer.
        let text = serde_json::to_string(&e.public_snapshot()).unwrap();
        for leak in ["correctChoiceId", "revealData", "Submitted by", "note"] {
            assert!(!text.contains(leak), "pre-reveal snapshot leaked {leak}: {text}");
        }
        let ans = |c: &str| AnswerInput { choice_id: Some(c.into()), ..Default::default() };
        assert_eq!(e.submit_answer(&b, &rid, ans(&wrong)), Ok(Outcome::Changed));
        assert_eq!(e.submit_answer(&a, &rid, ans(&wrong)), Ok(Outcome::Changed));
        assert_eq!(e.submit_answer(&a, &rid, ans(&wrong)), Ok(Outcome::Unchanged));
        let public = e.public_snapshot();
        assert_eq!(e.submit_answer(&a, &rid, ans(&correct)), Ok(Outcome::HostCuesOnly), "re-submit before reveal updates, privately");
        assert_eq!(e.public_snapshot(), public, "a replaced answer leaves the public snapshot untouched");
        assert_eq!(e.submit_answer(&a, &rid, ans("nope")), Err(ShowError::InvalidAnswer("Unknown choice")));
        assert_eq!(e.submit_answer(&a, "stale", ans(&correct)), Err(ShowError::StaleRound));
        assert!(e.submit_answer(&a, &rid, AnswerInput { text: Some("hi".into()), ..Default::default() }).is_err());
        assert_eq!(e.public_snapshot().view.quiz().unwrap().answered_seat_ids, vec!["ann", "bob"]);
        let v0 = e.version();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, &src, &[]), Ok(Outcome::Changed));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, &src, &[]), Ok(Outcome::Unchanged), "reveal is idempotent");
        assert_eq!(e.version(), v0 + 1);
        let s = e.public_snapshot();
        let rd = s.view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!(rd.correct_choice_id.as_deref(), Some(correct.as_str()));
        assert_eq!(rd.winner_seat_ids, vec!["ann"]);
        // Ann was second to answer at all, but first (only) correct: bonus.
        assert_eq!(s.scores.get("ann"), Some(&(points::CORRECT + points::FASTEST_BONUS)));
        assert_eq!(s.scores.get("bob"), None);
        assert_eq!(e.submit_answer(&b, &rid, ans(&correct)), Err(ShowError::AnswersClosed));
        // Jumping back and replaying the round never double-scores, gets a
        // fresh round id (stale in-flight answers bounce), and its reveal shows
        // the points it actually awarded: none.
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        let rid2 = round_id(&e);
        assert_eq!(rid2, format!("{rid}#v2"));
        assert_eq!(e.host_cues().round_id.as_deref(), Some(rid2.as_str()));
        assert_eq!(e.submit_answer(&a, &rid, ans(&correct)), Err(ShowError::StaleRound), "an answer from the first visit");
        e.submit_answer(&a, &rid2, ans(&correct)).unwrap();
        let before = e.scores();
        gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, &src, &[]).unwrap();
        assert_eq!(e.scores(), before);
        assert_eq!(e.scores().get("ann"), Some(&(points::CORRECT + points::FASTEST_BONUS)));
        let rd = e.public_snapshot().view.quiz().unwrap().reveal_data.clone().unwrap();
        assert!(rd.points.is_empty() && rd.already_scored, "{rd:?}");
        assert_eq!(rd.winner_seat_ids, vec!["ann"], "who was right is still shown");
        // A third visit is #v3.
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        assert_eq!(round_id(&e), format!("{rid}#v3"));
    }

    #[test]
    fn reveal_points_always_equal_the_scoreboard_delta() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = ShowEngine::with_seed(3);
        gm(&mut e, ShowGmCommand::ShowStart, &src, &seats).unwrap();
        let (mut reveals, mut replays) = (0, 0);
        for i in 0..400 {
            if e.phase() == ShowPhase::Lobby {
                break;
            }
            let open = e.public_snapshot().view.step().is_open();
            if let Some(p) = e.public_snapshot().view.quiz().and_then(|q| q.prompt.clone()).filter(|_| open) {
                for (k, s) in seats.iter().enumerate() {
                    let input = match (p.kind, p.choices.get((i + k) % p.choices.len().max(1))) {
                        (RoundKind::OverUnder, _) => AnswerInput { over_under: Some(if k == 0 { OverUnderSide::Over } else { OverUnderSide::Under }), ..Default::default() },
                        (_, Some(c)) => AnswerInput { choice_id: Some(c.id.clone()), ..Default::default() },
                        (_, None) => AnswerInput { text: Some("x".into()), ..Default::default() },
                    };
                    e.submit_answer(s, &p.round_id, input).unwrap();
                }
            }
            let before = e.scores();
            next(&mut e, &src, &seats);
            let s = e.public_snapshot();
            if open && s.view.step().is_reveal() {
                let rd = s.view.quiz().and_then(|q| q.reveal_data.clone()).unwrap();
                let delta: BTreeMap<String, i64> =
                    s.scores.iter().map(|(k, v)| (k.clone(), v - before.get(k).copied().unwrap_or(0))).filter(|(_, d)| *d != 0).collect();
                assert_eq!(rd.points, delta, "reveal at {:?}/{:?}", s.view.phase(), s.view.step());
                reveals += 1;
                replays += usize::from(rd.already_scored);
                // Replay every act once, right after its first reveal.
                if !rd.already_scored && s.view.quiz().is_some_and(|q| q.round_index == 0) {
                    let phase = e.phase();
                    gm(&mut e, ShowGmCommand::ShowJumpAct { phase }, &src, &seats).unwrap();
                }
            }
        }
        assert!(reveals > 6 && replays >= 3, "{reveals} reveals, {replays} replays");
    }

    #[test]
    fn expect_version_makes_double_clicks_advance_once() {
        let src = rich_source();
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowStart, &src, &[]).unwrap();
        let v = e.version();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowNext { expect_version: Some(v) }, &src, &[]), Ok(Outcome::Changed));
        let after = e.public_snapshot();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowNext { expect_version: Some(v) }, &src, &[]), Err(ShowError::StaleVersion));
        assert_eq!(e.public_snapshot(), after);
    }

    #[test]
    fn freeze_frame_unfreeze_and_text_answers() {
        let src = rich_source();
        let a = seat("ann");
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act2FreezeFrame }, &src, &[]).unwrap();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowUnfreeze { expect_version: None }, &src, &[]), Err(ShowError::WrongStep));
        next(&mut e, &src, &[]);
        let s = e.public_snapshot();
        assert_eq!(s.view.step(), ShowStep::Frozen);
        let p = s.view.quiz().unwrap().prompt.clone().unwrap();
        assert_eq!(p.media.as_ref().and_then(|m| m.freeze_at_sec), Some(4.5));
        assert!(p.allow_text);
        let text = serde_json::to_string(&s).unwrap();
        assert!(!text.contains("Clip from"), "{text}");
        let rid = p.round_id;
        assert!(e.submit_answer(&a, &rid, AnswerInput { text: Some("x".repeat(141)), ..Default::default() }).is_err());
        e.submit_answer(&a, &rid, AnswerInput { text: Some("  the pool wins \u{7} ".into()), ..Default::default() }).unwrap();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowUnfreeze { expect_version: None }, &src, &[]), Ok(Outcome::Changed));
        let s = e.public_snapshot();
        assert_eq!(s.view.step(), ShowStep::UnfrozenReveal);
        let rd = s.view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!(rd.text_answers, vec![TextAnswer { seat_id: "ann".into(), text: "the pool wins".into() }]);
        assert!(rd.correct_choice_id.is_some());
        assert_eq!(s.scores.get("ann"), Some(&points::PARTICIPATION));
    }

    #[test]
    fn hot_seat_reveals_survey_tallies_and_custom_answers() {
        let mut src = rich_source();
        src.survey_questions = vec![
            SurveyQuestion { id: "q1".into(), kind: SurveyQuestionKind::Wyr, prompt: "A or B?".into(), choices: vec!["A".into(), "B".into()], allow_custom_answer: false },
            SurveyQuestion { id: "q2".into(), kind: SurveyQuestionKind::Scenario, prompt: "Zombies?".into(), choices: vec!["Run".into(), "Hide".into()], allow_custom_answer: true },
            SurveyQuestion { id: "q3".into(), kind: SurveyQuestionKind::MostLikely, prompt: "Most likely to nap?".into(), choices: vec![], allow_custom_answer: false },
        ];
        let ans = |q: &str, m: &str, sel: Option<u32>, custom: Option<&str>, target: Option<&str>| SurveyAnswer {
            question_id: q.into(),
            member_id: m.into(),
            member_name: m.into(),
            selected_choice: sel,
            custom_answer: custom.map(Into::into),
            target_member_id: target.map(Into::into),
            note: Some("secret roast".into()),
            updated_at: "x".into(),
        };
        src.survey_answers = vec![
            ans("q1", "ann", Some(1), None, None),
            ans("q1", "bob", Some(1), None, None),
            ans("q1", "cy", Some(0), None, None),
            ans("q2", "ann", None, Some("Befriend them"), None),
            ans("q3", "ann", None, None, Some("dee")),
            ans("q3", "bob", None, None, Some("dee")),
        ];
        let (a, b) = (seat("ann"), seat("bob"));
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Vote);
        let text = serde_json::to_string(&e.public_snapshot()).unwrap();
        assert!(!text.contains("surveyTally"), "{text}");
        assert_eq!(e.host_cues().survey_tally.unwrap().iter().map(|t| t.count).collect::<Vec<_>>(), vec![1, 2]);
        let rid = round_id(&e);
        e.submit_answer(&a, &rid, AnswerInput { choice_id: Some("c1".into()), ..Default::default() }).unwrap();
        e.submit_answer(&b, &rid, AnswerInput { choice_id: Some("c0".into()), ..Default::default() }).unwrap();
        next(&mut e, &src, &[]);
        let rd = e.public_snapshot().view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!(rd.majority_choice_ids, vec!["c1"], "Side B won the survey");
        assert_eq!(rd.survey_tally.unwrap()[1].count, 2);
        assert_eq!(rd.winner_seat_ids, vec!["ann"]);
        assert!(!serde_json::to_string(&e.public_snapshot()).unwrap().contains("secret roast"), "notes stay private");
        // Scenario: custom answers revealed anonymously; typed answers accepted.
        next(&mut e, &src, &[]);
        let rid = round_id(&e);
        e.submit_answer(&b, &rid, AnswerInput { text: Some("Bake them cookies".into()), ..Default::default() }).unwrap();
        next(&mut e, &src, &[]);
        let rd = e.public_snapshot().view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!(rd.custom_answers, vec!["Befriend them"]);
        assert_eq!(rd.text_answers[0].text, "Bake them cookies");
        // Most likely: Dee is in the Hot Seat.
        next(&mut e, &src, &[]);
        let p = e.public_snapshot().view.quiz().unwrap().prompt.clone().unwrap();
        assert_eq!(p.kind, RoundKind::MostLikely);
        let dee = p.choices.iter().find(|c| c.member_id.as_deref() == Some("dee")).unwrap().id.clone();
        e.submit_answer(&a, &p.round_id, AnswerInput { choice_id: Some(dee.clone()), ..Default::default() }).unwrap();
        next(&mut e, &src, &[]);
        let rd = e.public_snapshot().view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!(rd.majority_choice_ids, vec![dee]);
        assert_eq!(rd.note.as_deref(), Some("DEE is in the Hot Seat!"));
        // Finale: Dee is the Hot Seat Magnet (2 survey + 1 live).
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards }, &src, &[]).unwrap();
        let ShowView::FinaleAwards(f) = e.public_snapshot().view else { panic!() };
        let magnet = f.awards.iter().find(|a| a.id == AwardId::HotSeatMagnet).unwrap();
        assert_eq!((magnet.winners[0].seat_id.as_deref(), magnet.winners[0].value), (Some("dee"), 3));
    }

    #[test]
    fn act4_coop_progress_assignment_and_force_launch() {
        let src = rich_source();
        let (a, b) = (seat("ann"), seat("bob"));
        let seats = [a.clone(), b.clone()];
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, &src, &seats).unwrap();
        assert_eq!(e.coop_now(&a, CoopStageId::Switchboard, "g1", CoopValue::Bool(true), &ctx(&seats)), Err(ShowError::WrongStep));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowForceLaunch { expect_version: None }, &src, &seats), Err(ShowError::WrongStep));
        next(&mut e, &src, &seats);
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert_eq!(v.step, ShowStep::Stage1Switchboard);
        assert!(!v.coop_state.switchboard_cleared);
        let version = e.version();
        // Every order filled by its gadget's owner: the tank fills.
        d30_fill(&mut e, &seats, 1_000);
        let lever = mission(&e).gadgets.iter().find(|g| g.seat == "ann" && matches!(g.kind, GadgetKind::Lever | GadgetKind::BigButton)).map(|g| g.id.clone());
        if let Some(id) = lever {
            assert_eq!(
                e.coop_now(&a, CoopStageId::Switchboard, &id, CoopValue::Bool(true), &ctx(&seats)),
                Ok(Outcome::Unchanged),
                "input after a full tank is a harmless no-op"
            );
        }
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert!(v.coop_state.switchboard_cleared && !v.coop_state.switchboard_forced);
        assert_eq!((v.coop_state.fuel, v.coop_state.power, v.coop_state.stability), (100, 100, 100));
        assert!(v.coop_state.advancing, "full: the celebratory beat runs");
        assert_eq!(e.version(), version, "player input never moves the show");
        assert_eq!(v.step, ShowStep::Stage1Switchboard, "the beat runs before the vault opens");
        next(&mut e, &src, &seats);
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert_eq!((v.step, v.coop_state.vault_target), (ShowStep::Stage2VaultLaunch, 40));
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert!(!v.coop_state.advancing, "a GM advance ends the beat");
        for _ in 0..10 {
            e.coop_now(&a, CoopStageId::Vault, MASH_CONTROL, CoopValue::Bool(true), &ctx(&seats)).unwrap();
        }
        assert_eq!(e.coop_now(&a, CoopStageId::Switchboard, "g1", CoopValue::Bool(true), &ctx(&seats)), Err(ShowError::WrongStep));
        // The room is stuck (Bob left): the GM force-launches.
        assert_eq!(gm(&mut e, ShowGmCommand::ShowForceLaunch { expect_version: None }, &src, std::slice::from_ref(&a)), Ok(Outcome::Changed));
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert!(v.coop_state.launched && v.coop_state.launch_forced);
        assert_eq!(v.step, ShowStep::Launched);
        assert_eq!(e.scores().get("ann"), Some(&points::TEAM_FORCED));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowForceLaunch { expect_version: None }, &src, &[]), Ok(Outcome::Unchanged));
        next(&mut e, &src, &seats);
        assert_eq!(e.phase(), ShowPhase::Act5WrappedBingo);
    }

    #[test]
    fn act5_over_under_and_bingo_spotlight() {
        let mut src = rich_source();
        src.chat_stats = Some(serde_json::from_value(json!({
            "sourceFormat": "whatsapp", "parsedAt": "x", "yearFilter": 2026, "totalMessages": 100, "totalWords": 500,
            "totalMediaMentions": 3, "busiestDay": null, "topEmojis": [],
            "participants": [{"name": "Ann", "messageCount": 80, "mediaCount": 1, "wordCount": 400, "topEmojis": [], "nightOwlMessages": 0, "longestStreakDays": 3},
                             {"name": "Bob", "messageCount": 20, "mediaCount": 2, "wordCount": 100, "topEmojis": [], "nightOwlMessages": 7, "longestStreakDays": 1}],
            "suggestedOverUnder": [{"id": "ou1", "question": "How many messages?", "answer": 100, "unit": "messages"}]
        })).unwrap());
        let (a, b) = (seat("ann"), seat("bob"));
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        let s = e.public_snapshot();
        assert_eq!(s.view.step(), ShowStep::OverUnder);
        let p = s.view.quiz().unwrap().prompt.clone().unwrap();
        assert_eq!(p.title, "How many messages?");
        let line = p.line.unwrap();
        assert_eq!(line.fract(), 0.5);
        assert!(!serde_json::to_string(&s).unwrap().contains("actualValue"));
        let right = if 100.0 > line { OverUnderSide::Over } else { OverUnderSide::Under };
        let wrong = if right == OverUnderSide::Over { OverUnderSide::Under } else { OverUnderSide::Over };
        assert_eq!(e.host_cues().correct_side, Some(right));
        e.submit_answer(&a, &p.round_id, AnswerInput { over_under: Some(right), ..Default::default() }).unwrap();
        e.submit_answer(&b, &p.round_id, AnswerInput { over_under: Some(wrong), ..Default::default() }).unwrap();
        assert!(e.submit_answer(&b, &p.round_id, AnswerInput { choice_id: Some("c0".into()), ..Default::default() }).is_err());
        next(&mut e, &src, &[]);
        let rd = e.public_snapshot().view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!((rd.actual_value, rd.correct_side), (Some(100), Some(right)));
        assert_eq!(rd.side_tally, Some(SideTally { over: 1, under: 1 }));
        assert_eq!(e.scores().get("ann"), Some(&(points::OVER_UNDER + points::FASTEST_BONUS)));
        // Walk to the bingo spotlight (2 family-total rounds follow).
        while e.public_snapshot().view.step() != ShowStep::BingoSpotlight {
            next(&mut e, &src, &[]);
        }
        let bingo = |e: &ShowEngine| match e.public_snapshot().view {
            ShowView::Act5WrappedBingo(Act5View::Bingo(b)) => b.bingo_spotlight,
            v => panic!("{v:?}"),
        };
        let spot = bingo(&e);
        assert_eq!((spot.member_name.as_str(), spot.total_members, spot.cells.len()), ("ANN", 2, 25));
        assert!(spot.cells.iter().all(|c| c.state == BingoCellState::Hidden), "done-ness is hidden until stamped");
        assert_eq!(e.host_cues().bingo_done_cells, vec![0, 6, 18, 24]);
        assert_eq!(gm(&mut e, ShowGmCommand::ShowBingoAction { action: BingoAction::SpotlightCell { cell_index: 6 } }, &src, &[]), Ok(Outcome::Changed));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowBingoAction { action: BingoAction::SpotlightCell { cell_index: 6 } }, &src, &[]), Ok(Outcome::Unchanged));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowBingoAction { action: BingoAction::SpotlightCell { cell_index: 25 } }, &src, &[]), Err(ShowError::BadCell));
        let spot = bingo(&e);
        assert_eq!((spot.spotlight_cell, spot.cells[6].state, spot.cells[0].state), (Some(6), BingoCellState::Done, BingoCellState::Hidden));
        assert_eq!(spot.revealed_lines, 0);
        gm(&mut e, ShowGmCommand::ShowBingoAction { action: BingoAction::StampAll }, &src, &[]).unwrap();
        let spot = bingo(&e);
        assert_eq!(spot.revealed_lines, 1, "the main diagonal");
        assert_eq!(spot.cells[1].state, BingoCellState::NotDone);
        // Cheers land on the spotlighted card.
        let ev = e.react(&b, ShowReaction::CrushedIt, 10_000).unwrap();
        assert_eq!(ev.target_member_id.as_deref(), Some("ann"));
        assert!(e.react(&b, ShowReaction::CrushedIt, 10_100).is_none(), "cooldown");
        e.react(&a, ShowReaction::GoalpostMove, 10_100).unwrap();
        assert_eq!(bingo(&e).reactions.get(&ShowReaction::CrushedIt), Some(&1));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowBingoAction { action: BingoAction::SelectMember { member_id: "zed".into() } }, &src, &[]), Err(ShowError::UnknownMember));
        gm(&mut e, ShowGmCommand::ShowBingoAction { action: BingoAction::SelectMember { member_id: "bob".into() } }, &src, &[]).unwrap();
        assert_eq!(bingo(&e).member_name, "BOB");
        gm(&mut e, ShowGmCommand::ShowBingoAction { action: BingoAction::NextMember }, &src, &[]).unwrap();
        assert_eq!(bingo(&e).member_name, "ANN", "next_member wraps around");
        assert_eq!(bingo(&e).cells[6].state, BingoCellState::Done, "stamps persist per card");
        next(&mut e, &src, &[]);
        next(&mut e, &src, &[]);
        assert_eq!(e.phase(), ShowPhase::FinaleAwards);
        let ShowView::FinaleAwards(f) = e.public_snapshot().view else { panic!() };
        let get = |id: AwardId| f.awards.iter().find(|a| a.id == id).unwrap().winners[0].clone();
        assert_eq!(get(AwardId::Chatterbox).seat_id.as_deref(), Some("ann"), "chat names map to members");
        assert_eq!(get(AwardId::NightOwl).name, "Bob");
        assert_eq!((get(AwardId::BingoCrusher).seat_id.as_deref(), get(AwardId::BingoCrusher).value), (Some("ann"), 4), "the free center is not a crushed goal");
        assert_eq!(get(AwardId::CrowdFavorite).seat_id.as_deref(), Some("ann"));
        assert_eq!(get(AwardId::Champion).seat_id.as_deref(), Some("ann"));
    }

    #[test]
    fn finale_awards_use_lobby_stats_and_give_everyone_a_badge() {
        let src = DeckSource { members: members(), ..Default::default() };
        let (a, b, c) = (seat("ann"), seat("bob"), seat("cy"));
        let mut e = ShowEngine::default();
        e.record_emote(&b, LobbyEmoteKind::Toot);
        e.record_emote(&b, LobbyEmoteKind::MegaRip);
        e.record_emote(&a, LobbyEmoteKind::Honk);
        e.record_hat(&c, ToyHatId::Crown, 0);
        e.record_hat(&a, ToyHatId::Crown, 0);
        e.record_hat(&a, ToyHatId::Chef, 500);
        gm(&mut e, ShowGmCommand::ShowStart, &src, &[a.clone(), b.clone(), c.clone()]).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards }, &src, &[]).unwrap();
        let ShowView::FinaleAwards(f) = e.public_snapshot().view else { panic!() };
        let get = |id: AwardId| f.awards.iter().find(|a| a.id == id).map(|a| a.winners.clone());
        assert_eq!(get(AwardId::TootMonarch).unwrap()[0].seat_id.as_deref(), Some("bob"));
        assert_eq!(get(AwardId::TootMonarch).unwrap()[0].value, 2);
        // Cy has worn the crown since t=0 and the finale ran at t=1000.
        assert_eq!(get(AwardId::CrownKeeper).unwrap()[0].seat_id.as_deref(), Some("cy"));
        assert!(get(AwardId::Champion).is_none(), "nobody scored");
        assert_eq!(f.personal_awards.len(), 3);
        assert_eq!(f.personal_awards["bob"].award_id, AwardId::TootMonarch);
        assert_eq!(f.personal_awards["ann"].award_id, AwardId::Survivor);
        next(&mut e, &src, &[]);
        assert_eq!(e.phase(), ShowPhase::Lobby);
    }

    #[test]
    fn empty_deck_falls_back_and_never_panics() {
        let src = DeckSource::default();
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowStart, &src, &[]).unwrap();
        let deck = &e.run.as_ref().unwrap().deck;
        assert_eq!(deck.receipts.len(), 3);
        assert!(deck.receipts.iter().all(|r| r.kind == RoundKind::CrowdPick && r.choices.len() == 4));
        assert_eq!(deck.freeze.len(), 2);
        assert!(!deck.hot_seat.is_empty(), "falls back to the Unhinged preset (most-likely skipped without a roster)");
        assert!(deck.hot_seat.iter().all(|r| r.kind != RoundKind::MostLikely));
        assert_eq!(deck.over_under.len(), 3);
        assert!(deck.bingo.is_empty());
        // Walk the whole show with every command at every step.
        let mut steps = 0;
        while e.phase() != ShowPhase::Lobby {
            for cmd in [
                ShowGmCommand::ShowReveal { expect_version: None },
                ShowGmCommand::ShowUnfreeze { expect_version: None },
                ShowGmCommand::ShowForceLaunch { expect_version: None },
                ShowGmCommand::ShowBingoAction { action: BingoAction::StampAll },
            ] {
                let _ = e.gm(&cmd, None, &ctx(&[]));
            }
            next(&mut e, &src, &[]);
            steps += 1;
            assert!(steps < 200);
        }
        // Garbage bingo files are ignored.
        for bad in [&b"not json"[..], b"{}", b"[1,2]", b"{\"cards\": [{\"cells\": []}]}", b"{\"cards\": [{\"cells\": [7, null]}]}", b"{\"cards\": {\"x\": 3}}"] {
            assert!(parse_bingo(bad).is_empty());
        }
        assert_eq!(gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &src, &[]), Ok(Outcome::Changed));
        assert_eq!(e.gm(&ShowGmCommand::ShowStart, None, &ctx(&[])), Err(ShowError::DeckUnavailable));
        assert_eq!(e.phase(), ShowPhase::Act1Receipts, "a failed command changes nothing");
    }

    #[test]
    fn receipts_deck_from_real_submissions() {
        let mut src = rich_source();
        src.media.push(media("m3", "dee", MediaKind::Photo, "", AssignedAct::Unassigned, None));
        src.media.push(media("rej", "dee", MediaKind::Photo, "nope", AssignedAct::Receipts, None));
        src.media[3].status = SubmissionStatus::Pending;
        src.media[4].status = SubmissionStatus::Rejected;
        let deck = ShowDeck::build(&src, 7, 99);
        let kinds: Vec<RoundKind> = deck.receipts.iter().map(|r| r.kind).collect();
        assert_eq!(kinds, vec![RoundKind::WhoSubmitted, RoundKind::GuessCaption, RoundKind::WhoSubmitted]);
        assert!(deck.receipts.iter().all(|r| r.choices.iter().enumerate().all(|(i, c)| c.id == format!("c{i}"))));
        assert_eq!(deck.freeze.len(), 1);
        assert_eq!(deck.freeze[0].media.as_ref().unwrap().media_id, "v1");
        // Deterministic per (run, nonce).
        assert_eq!(ShowDeck::build(&src, 7, 99), deck);
    }

    /// The public round id (`r1-a1-0`) is the same in every run #1, so the
    /// right slot and the Over/Under direction must come from the secret nonce.
    #[test]
    fn round_ids_never_predict_the_answer() {
        let mut src = rich_source();
        src.chat_stats = Some(serde_json::from_value(json!({
            "sourceFormat": "whatsapp", "parsedAt": "x", "yearFilter": 2026, "totalMessages": 100, "totalWords": 500,
            "totalMediaMentions": 3, "busiestDay": null, "topEmojis": [], "participants": [],
            "suggestedOverUnder": [{"id": "ou1", "question": "How many messages?", "answer": 1000, "unit": "messages"}]
        })).unwrap());
        let decks: Vec<ShowDeck> = (0..32).map(|nonce| ShowDeck::build(&src, 1, nonce)).collect();
        assert!(decks.iter().all(|d| d.receipts[0].id == "r1-a1-0" && d.over_under[0].id == "r1-a5-0"));
        let slots: BTreeSet<String> = decks
            .iter()
            .filter_map(|d| match &d.receipts[0].key {
                AnswerKey::Correct(c) => Some(c.clone()),
                _ => None,
            })
            .collect();
        assert!(slots.len() > 1, "same round id, same slot every time: {slots:?}");
        let freeze: BTreeSet<String> = decks
            .iter()
            .filter_map(|d| match &d.freeze[0].key {
                AnswerKey::Correct(c) => Some(c.clone()),
                _ => None,
            })
            .collect();
        assert!(freeze.len() > 1, "{freeze:?}");
        let sides: BTreeSet<_> = decks.iter().map(|d| format!("{:?}", d.over_under[0].correct())).collect();
        assert_eq!(sides.len(), 2, "the line direction must not be fixed by the round id");
        // Production engines draw the nonce from the OS: same id, varying slot.
        let live: BTreeSet<Option<String>> = (0..24)
            .map(|_| {
                let mut e = ShowEngine::default();
                gm(&mut e, ShowGmCommand::ShowStart, &src, &[]).unwrap();
                next(&mut e, &src, &[]);
                assert_eq!(round_id(&e), "r1-a1-0");
                e.host_cues().correct_choice_id
            })
            .collect();
        assert!(live.len() > 1, "{live:?}");
        // Seeded engines are reproducible (tests and the explorer).
        let seeded = |seed| {
            let mut e = ShowEngine::with_seed(seed);
            gm(&mut e, ShowGmCommand::ShowStart, &src, &[]).unwrap();
            e.run.unwrap().deck
        };
        assert_eq!(seeded(5), seeded(5));
    }

    #[test]
    fn fastest_correct_goes_by_the_latest_edit() {
        let src = rich_source();
        let (a, b) = (seat("ann"), seat("bob"));
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowStart, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        let rid = round_id(&e);
        let correct = e.host_cues().correct_choice_id.unwrap();
        let wrong = e.public_snapshot().view.quiz().unwrap().prompt.as_ref().unwrap().choices.iter().find(|c| c.id != correct).unwrap().id.clone();
        let ans = |c: &str| AnswerInput { choice_id: Some(c.into()), ..Default::default() };
        // Ann answers first (wrong), Bob second (right), Ann corrects herself third.
        assert_eq!(e.submit_answer(&a, &rid, ans(&wrong)), Ok(Outcome::Changed));
        assert_eq!(e.submit_answer(&b, &rid, ans(&correct)), Ok(Outcome::Changed));
        assert_eq!(e.submit_answer(&a, &rid, ans(&correct)), Ok(Outcome::HostCuesOnly));
        assert_eq!(e.host_cues().live_answers.len(), 2);
        next(&mut e, &src, &[]);
        let s = e.public_snapshot();
        assert_eq!(s.scores.get("bob"), Some(&(points::CORRECT + points::FASTEST_BONUS)), "Bob was right first");
        assert_eq!(s.scores.get("ann"), Some(&points::CORRECT));
    }

    #[test]
    fn start_and_reset_always_bump_version_and_stale_clicks_bounce() {
        let src = rich_source();
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowStart, &src, &[]).unwrap();
        let v1 = e.version();
        // Restarting from Act 1 intro looks identical, but it is a new run.
        assert_eq!(gm(&mut e, ShowGmCommand::ShowStart, &src, &[]), Ok(Outcome::Changed));
        assert_eq!(e.version(), v1 + 1);
        assert_eq!(gm(&mut e, ShowGmCommand::ShowNext { expect_version: Some(v1) }, &src, &[]), Err(ShowError::StaleVersion), "a click from the old run");
        assert_eq!(gm(&mut e, ShowGmCommand::ShowResetLobby, &src, &[]), Ok(Outcome::Changed));
        let v2 = e.version();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowResetLobby, &src, &[]), Ok(Outcome::Changed), "every reset bumps");
        assert_eq!(e.version(), v2 + 1);
        assert_eq!(gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Lobby }, &src, &[]), Ok(Outcome::Changed));
        // Reveal and unfreeze honor expectVersion too.
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act2FreezeFrame }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        let v = e.version();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowUnfreeze { expect_version: Some(v) }, &src, &[]), Ok(Outcome::Changed));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowUnfreeze { expect_version: Some(v) }, &src, &[]), Err(ShowError::StaleVersion));
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        let v = e.version();
        let snap = e.public_snapshot();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowReveal { expect_version: Some(v + 1) }, &src, &[]), Err(ShowError::StaleVersion));
        assert_eq!(e.public_snapshot(), snap);
        assert_eq!(gm(&mut e, ShowGmCommand::ShowReveal { expect_version: Some(v) }, &src, &[]), Ok(Outcome::Changed));
    }

    #[test]
    fn force_launch_double_click_skips_one_stage() {
        let src = rich_source();
        let seats = [seat("ann")];
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, &src, &seats).unwrap();
        next(&mut e, &src, &seats);
        let v = e.version();
        let launch = ShowGmCommand::ShowForceLaunch { expect_version: Some(v) };
        assert_eq!(gm(&mut e, launch.clone(), &src, &seats), Ok(Outcome::Changed));
        assert_eq!(gm(&mut e, launch, &src, &seats), Err(ShowError::StaleVersion), "the second tap of a double-click");
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Stage2VaultLaunch, "switchboard skipped, vault NOT launched");
        assert_eq!(serde_json::to_value(ShowGmCommand::ShowForceLaunch { expect_version: Some(3) }).unwrap(), json!({"type": "show-force-launch", "expectVersion": 3}));
        assert!(matches!(
            serde_json::from_value::<ShowGmCommand>(json!({"type": "show-force-launch"})).unwrap(),
            ShowGmCommand::ShowForceLaunch { expect_version: None }
        ));
    }

    #[test]
    fn huge_chat_counts_keep_lines_and_awards_exact() {
        let mut src = rich_source();
        src.chat_stats = Some(serde_json::from_value(json!({
            "sourceFormat": "whatsapp", "parsedAt": "x", "yearFilter": 2026, "totalMessages": 1, "totalWords": 1,
            "totalMediaMentions": 0, "busiestDay": null, "topEmojis": [],
            "participants": [{"name": "Ann", "messageCount": u64::MAX, "mediaCount": 0, "wordCount": 0, "topEmojis": [], "nightOwlMessages": u64::MAX - 1, "longestStreakDays": 0}],
            "suggestedOverUnder": [{"id": "ou1", "question": "Big?", "answer": u64::MAX, "unit": "x"}, {"id": "ou2", "question": "Odd?", "answer": (1u64 << 53) + 1, "unit": "x"}]
        })).unwrap());
        for nonce in 0..8 {
            let deck = ShowDeck::build(&src, 1, nonce);
            for r in deck.over_under.iter().take(2) {
                assert_eq!(r.actual, MAX_SAFE_COUNT);
                let line = r.line();
                assert_eq!(line.fract(), 0.5, "{line}");
                let right = if (r.actual as f64) > line { OverUnderSide::Over } else { OverUnderSide::Under };
                assert_eq!(r.correct(), right);
            }
        }
        let mut e = ShowEngine::with_seed(2);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards }, &src, &[]).unwrap();
        let ShowView::FinaleAwards(f) = e.public_snapshot().view else { panic!() };
        let chatter = f.awards.iter().find(|a| a.id == AwardId::Chatterbox).unwrap();
        assert_eq!(chatter.winners[0].value, MAX_SAFE_COUNT as i64);
        assert_eq!(over_under_line_floor(0, true), 0);
        assert_eq!(over_under_line_floor(10, true), 8);
        assert_eq!(over_under_line_floor(10, false), 12);
    }

    #[test]
    fn forgetting_a_departed_seat_drops_its_open_ballot_only() {
        let src = rich_source();
        let (a, g) = (seat("ann"), seat("guest-1"));
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        let rid = round_id(&e);
        let side = |s| AnswerInput { over_under: Some(s), ..Default::default() };
        e.submit_answer(&a, &rid, side(OverUnderSide::Over)).unwrap();
        e.submit_answer(&g, &rid, side(OverUnderSide::Over)).unwrap();
        assert_eq!(e.forget_seat("guest-1"), Outcome::Changed);
        assert_eq!(e.forget_seat("guest-1"), Outcome::Unchanged);
        assert_eq!(e.public_snapshot().view.quiz().unwrap().answered_seat_ids, vec!["ann"]);
        // After the reveal a departed guest's points stay.
        e.submit_answer(&g, &rid, side(e.host_cues().correct_side.unwrap())).unwrap();
        next(&mut e, &src, &[]);
        assert_eq!(e.forget_seat("guest-1"), Outcome::Unchanged);
        assert!(e.scores().contains_key("guest-1"));
    }

    #[test]
    fn bingo_reads_gm_studio_map_demo_array_and_bare_array() {
        let cards = parse_bingo(gm_studio_bingo().to_string().as_bytes());
        assert_eq!(cards.len(), 2);
        assert_eq!((cards[0].member_id.as_deref(), cards[1].member_id.as_deref()), (Some("ann"), Some("bob")));
        assert_eq!(cards[0].cells.len(), 25);
        let free = &cards[0].cells[12];
        assert!(free.free_space && !free.completed && free.text == "FREE");
        assert!(cards[0].cells[6].completed, "extra PR #15 fields (progressNote, mediaId, ...) are tolerated");
        // A map entry without memberId takes its key.
        let keyed = parse_bingo(json!({"version": 2, "cards": {"cy": {"cells": [{"text": "nap", "completed": true}]}}}).to_string().as_bytes());
        assert_eq!(keyed[0].member_id.as_deref(), Some("cy"));
        assert!(keyed[0].cells[0].completed);
        // content/demo/bingo.json (array of cards) and a bare array still load.
        let demo = parse_bingo(json!({"cards": [{"memberId": "ann", "cells": [{"text": "a", "completed": true, "freeSpace": true}]}]}).to_string().as_bytes());
        assert!(demo[0].cells[0].completed && demo[0].cells[0].free_space);
        assert_eq!(parse_bingo(json!([{"memberId": "bob", "goals": ["x"]}]).to_string().as_bytes())[0].cells[0].text, "x");
        let real_demo = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../content/demo/bingo.json"));
        if let Ok(bytes) = real_demo {
            assert!(!parse_bingo(&bytes).is_empty(), "the shipped demo bingo file loads");
        }
    }

    #[test]
    fn free_space_marks_lines_but_never_counts_as_a_goal() {
        let src = rich_source();
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        while e.public_snapshot().view.step() != ShowStep::BingoSpotlight {
            next(&mut e, &src, &[]);
        }
        let ShowView::Act5WrappedBingo(Act5View::Bingo(b)) = e.public_snapshot().view else { panic!() };
        assert!(b.bingo_spotlight.cells[12].free_space && b.bingo_spotlight.cells[12].state == BingoCellState::Hidden);
        assert_eq!(e.host_cues().bingo_done_cells, vec![0, 6, 18, 24], "the free center is not an achieved goal");
        gm(&mut e, ShowGmCommand::ShowBingoAction { action: BingoAction::StampAll }, &src, &[]).unwrap();
        let ShowView::Act5WrappedBingo(Act5View::Bingo(b)) = e.public_snapshot().view else { panic!() };
        assert_eq!(b.bingo_spotlight.revealed_lines, 1, "0, 6, FREE, 18, 24 is a diagonal");
        assert_eq!(b.bingo_spotlight.cells[12].state, BingoCellState::NotDone);
        let json = serde_json::to_value(&b.bingo_spotlight.cells[12]).unwrap();
        assert_eq!(json["freeSpace"], true);
        assert!(serde_json::to_value(&b.bingo_spotlight.cells[0]).unwrap().get("freeSpace").is_none());
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards }, &src, &[]).unwrap();
        let ShowView::FinaleAwards(f) = e.public_snapshot().view else { panic!() };
        let crusher = f.awards.iter().find(|a| a.id == AwardId::BingoCrusher).unwrap();
        assert_eq!((crusher.winners[0].seat_id.as_deref(), crusher.winners[0].value), (Some("ann"), 4));
    }

    #[test]
    fn reset_preserves_lobby_stats_and_clears_the_run() {
        let src = rich_source();
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowStart, &src, &[]).unwrap();
        e.record_emote(&seat("ann"), LobbyEmoteKind::Toot);
        assert_eq!(gm(&mut e, ShowGmCommand::ShowResetLobby, &src, &[]), Ok(Outcome::Changed));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowResetLobby, &src, &[]), Ok(Outcome::Changed), "every reset bumps the version");
        assert_eq!(e.phase(), ShowPhase::Lobby);
        assert_eq!(e.lobby.toots.get("ann"), Some(&1));
        assert_eq!(e.room_phase(), RoomPhase::Lobby);
        assert!(e.submit_answer(&seat("ann"), "x", AnswerInput { choice_id: Some("c0".into()), ..Default::default() }).is_err());
    }

    fn ctx_at(seats: &[SeatRef], now_ms: i64) -> ShowCtx<'_> {
        ShowCtx { seats, now_ms, timers: TimerConfig { choice_ms: 10_000, text_ms: 20_000, all_in_delay_ms: 1_500, auto_advance_ms: 0, ..TimerConfig::default() } }
    }

    /// D-29: a scored reveal counts down `auto_advance_ms` and then runs the
    /// exact version-guarded `show-next`; pause holds it, a manual `Next`
    /// supersedes it, the GM toggle and `0` switch it off.
    #[test]
    fn d29_reveal_auto_advance_fires_pauses_and_never_double_skips() {
        let src = rich_source();
        let seats = [seat("ann")];
        let timers = TimerConfig { auto_advance_ms: 7_000, ..TimerConfig::default() };
        let at = |now: i64| ShowCtx { seats: &seats, now_ms: now, timers };
        let mut e = d24_open(&src, &seats, timers);
        let gm = |e: &mut ShowEngine, cmd: ShowGmCommand, now: i64| e.gm(&cmd, Some(&src), &at(now));
        assert!(e.public_snapshot().auto_advance, "on by default");
        assert!(e.public_snapshot().advance_timer.is_none(), "never while answers are open");
        // Reveal at t=1s -> a 7s countdown to the next round.
        gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, 1_000).unwrap();
        let reveal_id = round_id(&e);
        let t = e.public_snapshot_at(3_000).advance_timer.unwrap();
        assert_eq!((t.total_ms, t.remaining_ms, t.paused, t.all_in), (7_000, 5_000, false, false));
        assert_eq!(e.next_wake_ms(), Some(8_000));
        assert_eq!(e.tick(None, &at(7_999)), Outcome::Unchanged);
        // Pause (show-timer-pause) freezes it; nothing fires however long we wait.
        gm(&mut e, ShowGmCommand::ShowTimerPause { paused: true, expect_version: None }, 4_000).unwrap();
        assert_eq!(e.next_wake_ms(), None);
        assert_eq!(e.tick(None, &at(999_999)), Outcome::Unchanged, "paused reveal advanced anyway");
        let t = e.public_snapshot_at(999_999).advance_timer.unwrap();
        assert_eq!((t.remaining_ms, t.paused), (4_000, true));
        // +15s works here too; resume, then it fires through the Next path.
        gm(&mut e, ShowGmCommand::ShowTimerExtend { add_ms: 15_000, expect_version: None }, 5_000).unwrap();
        gm(&mut e, ShowGmCommand::ShowTimerPause { paused: false, expect_version: None }, 5_000).unwrap();
        assert_eq!(e.next_wake_ms(), Some(5_000 + 19_000));
        let v = e.version();
        assert_eq!(e.tick(Some(v), &at(24_000)), Outcome::Changed);
        assert_eq!(e.version(), v + 1);
        assert_ne!(round_id(&e), reveal_id, "advanced to the next round");
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Vote);
        assert!(e.public_snapshot().advance_timer.is_none() && e.public_snapshot().round_timer.is_some());

        // Manual Next before the countdown: the stale waker can never skip again.
        let mut e = d24_open(&src, &seats, timers);
        gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, 0).unwrap();
        let armed = e.version();
        gm(&mut e, ShowGmCommand::ShowNext { expect_version: Some(armed) }, 2_000).unwrap();
        let after_manual = (e.version(), round_id(&e));
        assert_eq!(e.tick(Some(armed), &at(7_000)), Outcome::Unchanged, "stale waker double-skipped");
        assert_eq!((e.version(), round_id(&e)), after_manual);
        // ... and an auto-advance that won the race makes the GM's click stale.
        gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, 10_000).unwrap();
        let clicked_at = e.version();
        assert_eq!(e.tick(Some(clicked_at), &at(17_000)), Outcome::Changed);
        assert_eq!(gm(&mut e, ShowGmCommand::ShowNext { expect_version: Some(clicked_at) }, 17_001), Err(ShowError::StaleVersion));

        // GM toggle off suppresses it (and drops a running countdown); on restarts it.
        let mut e = d24_open(&src, &seats, timers);
        assert_eq!(gm(&mut e, ShowGmCommand::ShowSetAutoAdvance { enabled: false }, 0), Ok(Outcome::Changed));
        assert!(!e.public_snapshot().auto_advance);
        gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, 0).unwrap();
        assert!(e.public_snapshot().advance_timer.is_none());
        assert_eq!(e.next_wake_ms(), None);
        assert_eq!(e.tick(None, &at(999_999)), Outcome::Unchanged);
        assert_eq!(gm(&mut e, ShowGmCommand::ShowSetAutoAdvance { enabled: false }, 1), Ok(Outcome::Unchanged), "repeat is a no-op");
        gm(&mut e, ShowGmCommand::ShowSetAutoAdvance { enabled: true }, 50_000).unwrap();
        assert_eq!(e.public_snapshot_at(50_000).advance_timer.unwrap().remaining_ms, 7_000);
        gm(&mut e, ShowGmCommand::ShowSetAutoAdvance { enabled: false }, 51_000).unwrap();
        assert!(e.public_snapshot().advance_timer.is_none());

        // The room-wide pause holds it too.
        let mut e = d24_open(&src, &seats, timers);
        gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, 0).unwrap();
        assert_eq!(e.set_room_paused(true, 3_000), Outcome::Changed);
        assert!(e.public_snapshot().advance_timer.unwrap().paused);
        assert_eq!(e.tick(None, &at(999_999)), Outcome::Unchanged);
        assert_eq!(e.set_room_paused(false, 10_000), Outcome::Changed);
        assert_eq!(e.next_wake_ms(), Some(14_000));

        // RR_REVEAL_ADVANCE_MS=0 disables it whatever the toggle says, and says so.
        let off = TimerConfig { auto_advance_ms: 0, ..timers };
        let off_ctx = |now: i64| ShowCtx { seats: &seats, now_ms: now, timers: off };
        let mut e = d24_open(&src, &seats, off);
        assert!(!e.public_snapshot().auto_advance, "autoAdvance reads On while RR_REVEAL_ADVANCE_MS=0");
        assert_eq!(e.gm(&ShowGmCommand::ShowSetAutoAdvance { enabled: true }, Some(&src), &off_ctx(0)), Ok(Outcome::Unchanged));
        assert!(!e.public_snapshot().auto_advance);
        e.gm(&ShowGmCommand::ShowReveal { expect_version: None }, Some(&src), &off_ctx(0)).unwrap();
        assert!(e.public_snapshot().advance_timer.is_none());
        assert_eq!(e.next_wake_ms(), None);
        let mut fresh = ShowEngine::default();
        fresh.configure(&off);
        assert!(!fresh.public_snapshot().auto_advance, "the lobby snapshot must report it off too");

        // Codex #1: a delayed UNVERSIONED Next (sent while the GM looked at the
        // reveal) that lands right after the auto-advance never reveals the new round.
        let mut e = d24_open(&src, &seats, timers);
        gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, 0).unwrap();
        assert_eq!(e.tick(None, &at(7_000)), Outcome::Changed);
        let (fresh_v, fresh_id) = (e.version(), round_id(&e));
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Vote);
        for late in [
            ShowGmCommand::ShowNext { expect_version: None },
            ShowGmCommand::ShowSkip { expect_version: None },
            ShowGmCommand::ShowReveal { expect_version: None },
        ] {
            assert_eq!(gm(&mut e, late.clone(), 7_200), Err(ShowError::StaleVersion), "{late:?}");
        }
        assert_eq!((e.version(), round_id(&e), e.public_snapshot().view.step()), (fresh_v, fresh_id.clone(), ShowStep::Vote));
        // Versioned commands and the GM's other controls are unaffected, but
        // non-stepping ones (toggle, pause, +15s) leave the guard armed...
        assert_eq!(gm(&mut e, ShowGmCommand::ShowSetAutoAdvance { enabled: true }, 7_250), Ok(Outcome::Unchanged));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowTimerPause { paused: true, expect_version: Some(fresh_v) }, 7_300), Ok(Outcome::Changed));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowNext { expect_version: None }, 7_350), Err(ShowError::StaleVersion));
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Vote);
        // ... and once the GM stepped (or the window passed) unversioned Next works again.
        let v = e.version();
        gm(&mut e, ShowGmCommand::ShowNext { expect_version: Some(v) }, 7_400).unwrap();
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Reveal);
        gm(&mut e, ShowGmCommand::ShowNext { expect_version: None }, 7_450).unwrap();
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Vote);
        let mut e = d24_open(&src, &seats, timers);
        gm(&mut e, ShowGmCommand::ShowReveal { expect_version: None }, 0).unwrap();
        assert_eq!(e.tick(None, &at(7_000)), Outcome::Changed);
        gm(&mut e, ShowGmCommand::ShowNext { expect_version: None }, 7_000 + AUTO_ADVANCE_GRACE_MS).unwrap();
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Reveal);

        // Only on scored quiz reveals: never on intros, co-op, bingo or the finale.
        let mut e = d24_open(&src, &seats, timers);
        for phase in [ShowPhase::Act1Receipts, ShowPhase::Act4Save2026, ShowPhase::Act5WrappedBingo, ShowPhase::FinaleAwards] {
            gm(&mut e, ShowGmCommand::ShowJumpAct { phase }, 0).unwrap();
            assert!(e.public_snapshot().advance_timer.is_none(), "{phase:?}");
        }
        // Wire names; the room never parses the toggle.
        let c: ShowGmCommand = serde_json::from_value(json!({"type": "show-set-auto-advance", "enabled": false})).unwrap();
        assert!(matches!(c, ShowGmCommand::ShowSetAutoAdvance { enabled: false }));
        assert!(serde_json::from_value::<ShowRoomCommand>(json!({"type": "show-set-auto-advance", "enabled": false})).is_err());
    }

    #[test]
    fn d24_timer_deadlines_pause_extend_and_all_in_rules() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = ShowEngine::with_seed(7);
        let gm_at = |e: &mut ShowEngine, cmd: ShowGmCommand, now: i64| e.gm(&cmd, Some(&src), &ctx_at(&seats, now));
        gm_at(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, 0).unwrap();
        assert!(e.public_snapshot().round_timer.is_none(), "intro is untimed");
        gm_at(&mut e, ShowGmCommand::ShowNext { expect_version: None }, 1_000).unwrap();
        let t = e.public_snapshot_at(4_000).round_timer.unwrap();
        assert_eq!((t.total_ms, t.remaining_ms, t.paused, t.all_in), (10_000, 7_000, false, false));
        assert_eq!(e.next_wake_ms(), Some(11_000));
        // Not due yet; a waker armed at another version never fires.
        assert_eq!(e.tick(None, &ctx_at(&seats, 10_999)), Outcome::Unchanged);
        assert_eq!(e.tick(Some(e.version() - 1), &ctx_at(&seats, 99_999)), Outcome::Unchanged);
        // Pause freezes; extend clamps to 2 min per click and lifts totalMs.
        gm_at(&mut e, ShowGmCommand::ShowTimerPause { paused: true, expect_version: None }, 5_000).unwrap();
        assert_eq!(e.public_snapshot_at(50_000).round_timer.unwrap().remaining_ms, 6_000);
        assert_eq!(e.next_wake_ms(), None);
        assert_eq!(gm_at(&mut e, ShowGmCommand::ShowTimerPause { paused: true, expect_version: None }, 6_000).unwrap(), Outcome::Unchanged);
        gm_at(&mut e, ShowGmCommand::ShowTimerExtend { add_ms: 999_999, expect_version: None }, 6_000).unwrap();
        let t = e.public_snapshot().round_timer.unwrap();
        assert_eq!((t.remaining_ms, t.total_ms), (126_000, 126_000));
        // All answers while paused: no beat until resume.
        let rid = round_id(&e);
        for s in &seats {
            e.submit_answer(s, &rid, AnswerInput { choice_id: Some("c0".into()), ..Default::default() }).unwrap();
        }
        assert_eq!(e.arm_all_in(&ctx_at(&seats, 7_000)), Outcome::Unchanged);
        gm_at(&mut e, ShowGmCommand::ShowTimerPause { paused: false, expect_version: None }, 8_000).unwrap();
        assert!(e.public_snapshot().round_timer.unwrap().all_in);
        assert_eq!(e.next_wake_ms(), Some(9_500));
        // A newcomer during the beat does not cancel it; extend does.
        assert_eq!(e.arm_all_in(&ctx_at(&[seat("ann"), seat("bob"), seat("cy")], 8_500)), Outcome::Unchanged);
        gm_at(&mut e, ShowGmCommand::ShowTimerExtend { add_ms: 0, expect_version: None }, 9_000).unwrap();
        let t = e.public_snapshot().round_timer.unwrap();
        assert!(!t.all_in);
        assert_eq!(t.remaining_ms, 126_000 - 1_000 + 1_000, "extend adds at least 1s");
        // Re-armed by the room (e.g. a departure); then due -> the reveal path.
        assert_eq!(e.arm_all_in(&ctx_at(&seats, 9_000)), Outcome::Changed);
        let v = e.version();
        assert_eq!(e.tick(Some(v), &ctx_at(&seats, 10_500)), Outcome::Changed);
        let snap = e.public_snapshot();
        assert_eq!((snap.version, snap.view.step(), snap.round_timer), (v + 1, ShowStep::Reveal, None));
        assert_eq!(snap.view.quiz().unwrap().reveal_data.as_ref().unwrap().seat_picks.len(), 2);
        assert_eq!(e.tick(None, &ctx_at(&seats, 99_999)), Outcome::Unchanged, "fires once");
        // No seats connected: never "all in".
        gm_at(&mut e, ShowGmCommand::ShowNext { expect_version: None }, 11_000).unwrap();
        assert_eq!(e.arm_all_in(&ctx_at(&[], 11_000)), Outcome::Unchanged);
        // Timer commands are wrong_step without a countdown and change nothing.
        gm_at(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, 12_000).unwrap();
        let before = e.clone();
        assert!(matches!(gm_at(&mut e, ShowGmCommand::ShowTimerExtend { add_ms: 15_000, expect_version: None }, 12_000), Err(ShowError::WrongStep)));
        assert_eq!(e, before);
        // Wire names.
        let c: ShowGmCommand = serde_json::from_value(json!({"type": "show-timer-extend", "addMs": 15000, "expectVersion": 3})).unwrap();
        assert_eq!(c.expect_version(), Some(3));
        assert!(serde_json::from_value::<ShowRoomCommand>(json!({"type": "show-timer-pause", "paused": true})).is_err());
    }

    /// A fresh engine with Act 3's first (45s choice) round opened at `t = 0`.
    fn d24_open(src: &DeckSource, seats: &[SeatRef], timers: TimerConfig) -> ShowEngine {
        let mut e = ShowEngine::with_seed(7);
        let c = ShowCtx { seats, now_ms: 0, timers };
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, Some(src), &c).unwrap();
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(src), &c).unwrap();
        assert!(e.public_snapshot().round_timer.is_some());
        e
    }

    fn d24_answer_all(e: &mut ShowEngine, seats: &[SeatRef]) {
        let rid = round_id(e);
        for s in seats {
            e.submit_answer(s, &rid, AnswerInput { choice_id: Some("c0".into()), ..Default::default() }).unwrap();
        }
    }

    /// Codex #1 + #2: `+15s` always moves the deadline and broadcasts (even
    /// when the new time left equals the old total), and never shortens it.
    #[test]
    fn d24_extend_always_broadcasts_and_never_shortens() {
        let src = rich_source();
        let seats = [seat("ann")];
        let cfg = TimerConfig::default();
        let at = |now: i64, timers: TimerConfig| ShowCtx { seats: &seats, now_ms: now, timers };
        let extend = ShowGmCommand::ShowTimerExtend { add_ms: 15_000, expect_version: None };

        // 45s round, +15s at 15s in: 30s -> 45s (== the old total).
        let mut e = d24_open(&src, &seats, cfg);
        let v = e.version();
        assert_eq!(e.gm(&extend, Some(&src), &at(15_000, cfg)), Ok(Outcome::Changed));
        assert_eq!(e.version(), v + 1, "a moved deadline must reach every screen");
        let t = e.public_snapshot_at(15_000).round_timer.unwrap();
        assert_eq!((t.total_ms, t.remaining_ms), (45_000, 45_000));
        assert_eq!(e.next_wake_ms(), Some(60_000));
        assert_eq!(e.tick(None, &at(45_000, cfg)), Outcome::Unchanged, "the old deadline is gone");

        // RR_ROUND_TIMER_MS=900000: +15s at 1s keeps (never cuts) 899s.
        let long = TimerConfig::with_overrides(Some(900_000), None);
        let mut e = d24_open(&src, &seats, long);
        assert_eq!(e.gm(&extend, Some(&src), &at(1_000, long)), Ok(Outcome::Changed));
        let t = e.public_snapshot_at(1_000).round_timer.unwrap();
        assert!(t.remaining_ms > 899_000, "+15s shortened the clock: {t:?}");
        assert!(t.remaining_ms <= t.total_ms);
        // At the cap, more clicks hold the clock (never shorter) and change nothing.
        let v = e.version();
        assert_eq!(e.gm(&extend, Some(&src), &at(1_000, long)), Ok(Outcome::Unchanged));
        assert_eq!((e.version(), e.public_snapshot_at(1_000).round_timer.unwrap().remaining_ms), (v, t.remaining_ms));
        // Default lengths still stop at 10 minutes.
        let mut e = d24_open(&src, &seats, cfg);
        for _ in 0..60 {
            e.gm(&extend, Some(&src), &at(0, cfg)).unwrap();
        }
        assert_eq!(e.public_snapshot_at(0).round_timer.unwrap().remaining_ms, TIMER_MAX_REMAINING_MS);
    }

    /// Codex #3: the last answer with 200ms left still gets the whole beat.
    #[test]
    fn d24_all_in_beat_runs_its_full_length_with_200ms_left() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let cfg = TimerConfig::default();
        let at = |now: i64| ShowCtx { seats: &seats, now_ms: now, timers: cfg };
        let mut e = d24_open(&src, &seats, cfg);
        d24_answer_all(&mut e, &seats);
        assert_eq!(e.arm_all_in(&at(44_800)), Outcome::Changed);
        let t = e.public_snapshot_at(44_800).round_timer.unwrap();
        assert!(t.all_in && t.remaining_ms >= cfg.all_in_delay_ms, "{t:?}");
        assert_eq!(e.next_wake_ms(), Some(44_800 + 1_500));
        assert_eq!(e.tick(None, &at(45_000)), Outcome::Unchanged, "revealed at the old deadline, cutting the beat");
        assert_eq!(e.tick(None, &at(46_299)), Outcome::Unchanged);
        assert_eq!(e.public_snapshot_at(46_299).round_timer.unwrap().remaining_ms, 1, "the clock never shows 0:00 mid-beat");
        assert_eq!(e.tick(None, &at(46_300)), Outcome::Changed);
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Reveal);
    }

    /// Codex #4: during "ALL IN!" the GM can still Pause (holds the reveal
    /// until Resume) and `+15s` (cancels the beat, adds the time).
    #[test]
    fn d24_gm_pause_and_extend_during_the_all_in_beat() {
        let src = rich_source();
        let seats = [seat("ann")];
        let cfg = TimerConfig::default();
        let at = |now: i64| ShowCtx { seats: &seats, now_ms: now, timers: cfg };
        let gm = |e: &mut ShowEngine, cmd: ShowGmCommand, now: i64| e.gm(&cmd, Some(&src), &at(now));

        let mut e = d24_open(&src, &seats, cfg);
        d24_answer_all(&mut e, &seats);
        assert_eq!(e.arm_all_in(&at(10_000)), Outcome::Changed);
        let v = e.version();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowTimerPause { paused: true, expect_version: Some(v) }, 10_500), Ok(Outcome::Changed));
        let t = e.public_snapshot_at(10_500).round_timer.unwrap();
        assert!(t.paused && !t.all_in, "{t:?}");
        assert_eq!(e.next_wake_ms(), None);
        assert_eq!(e.tick(None, &at(9_999_999)), Outcome::Unchanged, "paused beat revealed anyway");
        let v = e.version();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowTimerPause { paused: false, expect_version: Some(v) }, 100_000), Ok(Outcome::Changed));
        assert!(e.public_snapshot_at(100_000).round_timer.unwrap().all_in, "resume replays the beat");
        assert_eq!(e.tick(None, &at(101_499)), Outcome::Unchanged);
        assert_eq!(e.tick(None, &at(101_500)), Outcome::Changed);

        let mut e = d24_open(&src, &seats, cfg);
        d24_answer_all(&mut e, &seats);
        assert_eq!(e.arm_all_in(&at(44_800)), Outcome::Changed);
        let left = e.public_snapshot_at(45_000).round_timer.unwrap().remaining_ms;
        let v = e.version();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowTimerExtend { add_ms: 15_000, expect_version: Some(v) }, 45_000), Ok(Outcome::Changed));
        let t = e.public_snapshot_at(45_000).round_timer.unwrap();
        assert!(!t.all_in && !t.paused && t.remaining_ms >= 15_000 && t.remaining_ms == left + 15_000, "{t:?}");
        assert_eq!(e.tick(None, &at(46_300)), Outcome::Unchanged, "the cancelled beat still fired");
        assert_eq!(e.next_wake_ms(), Some(45_000 + i64::try_from(t.remaining_ms).unwrap()));
    }

    // -----------------------------------------------------------------------
    // D-26: coupled switchboard, auto-advance, Hot Seat live picks
    // -----------------------------------------------------------------------

    /// A phone's move on the frame it just saw: `coop_input` stamped with the
    /// live `missionVisit` and the gadget's live order (what `Save2026PlayView` sends).
    trait CoopNow {
        fn coop_now(&mut self, seat: &SeatRef, stage: CoopStageId, control_id: &str, value: CoopValue, ctx: &ShowCtx) -> Result<Outcome, ShowError>;
    }

    impl CoopNow for ShowEngine {
        fn coop_now(&mut self, seat: &SeatRef, stage: CoopStageId, control_id: &str, value: CoopValue, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
            let (visit, order) = match self.run.as_ref().map(|r| &r.stage) {
                Some(Stage::Coop(c)) => (Some(c.mission.visit), c.mission.orders.iter().find(|o| o.gadget == control_id).map(|o| o.id.clone())),
                _ => (None, None),
            };
            self.coop_input(seat, stage, control_id, value, visit, order.as_deref(), None, ctx)
        }
    }

    fn coop_view(e: &ShowEngine) -> (ShowStep, CoopState) {
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!("not in Act 4") };
        (v.step, v.coop_state)
    }

    fn mission(e: &ShowEngine) -> &MissionControl {
        match &e.run.as_ref().expect("running").stage {
            Stage::Coop(c) => &c.mission,
            _ => panic!("not in Act 4"),
        }
    }

    /// The owner's right move for `o`.
    fn right_input(m: &MissionControl, o: &Order) -> CoopValue {
        let g = m.gadgets.iter().find(|g| g.id == o.gadget).expect("gadget");
        match g.kind {
            GadgetKind::Crank | GadgetKind::Squeeze => CoopValue::Number(f64::from(o.want.count.expect("count"))),
            GadgetKind::Lever | GadgetKind::BigButton => CoopValue::Bool(true),
            GadgetKind::Dial => CoopValue::Number(f64::from(o.want.value.expect("value"))),
            GadgetKind::Wire => CoopValue::Number(g.wires.iter().position(|c| Some(*c) == o.want.color.as_deref()).expect("color") as f64),
        }
    }

    /// A valid but wrong move for `o`, when its gadget has one.
    fn wrong_input(m: &MissionControl, o: &Order) -> Option<CoopValue> {
        let g = m.gadgets.iter().find(|g| g.id == o.gadget).expect("gadget");
        match g.kind {
            GadgetKind::Crank => Some(CoopValue::Number(0.0)),
            GadgetKind::Squeeze => Some(CoopValue::Number(f64::from(o.want.count.expect("count") + 1))),
            GadgetKind::Dial => Some(CoopValue::Number(f64::from((o.want.value.expect("value") + 1) % (DIAL_MAX + 1)))),
            GadgetKind::Wire => g.wires.iter().position(|c| Some(*c) != o.want.color.as_deref()).map(|i| CoopValue::Number(i as f64)),
            GadgetKind::Lever | GadgetKind::BigButton => None,
        }
    }

    /// Act 4 Mission Control open at `now_ms` 0 with `seats` connected.
    fn d30_mission(src: &DeckSource, seats: &[SeatRef], seed: u64) -> ShowEngine {
        let mut e = ShowEngine::with_seed(seed);
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, Some(src), &ctx_at(seats, 0)).unwrap();
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(src), &ctx_at(seats, 0)).unwrap();
        assert_eq!(coop_view(&e).0, ShowStep::Stage1Switchboard);
        e
    }

    /// Every live order done by its owner. Returns how many completed.
    fn d30_complete_all(e: &mut ShowEngine, seats: &[SeatRef], now: i64) -> usize {
        let orders = mission(e).orders.clone();
        let mut n = 0;
        for o in orders {
            let v = right_input(mission(e), &o);
            let who = seats.iter().find(|s| s.id == o.owner).expect("owner connected");
            if e.coop_now(who, CoopStageId::Switchboard, &o.gadget, v, &ctx_at(seats, now)) == Ok(Outcome::Changed) {
                n += 1;
            }
        }
        n
    }

    /// Plays Mission Control to a full tank; returns the time it got there.
    fn d30_fill(e: &mut ShowEngine, seats: &[SeatRef], mut now: i64) -> i64 {
        for _ in 0..400 {
            now += ORDER_GAP_MS;
            e.tick(None, &ctx_at(seats, now));
            d30_complete_all(e, seats, now);
            if mission(e).full() {
                return now;
            }
        }
        panic!("the tank never filled");
    }

    #[test]
    fn d30_gadgets_and_orders_are_seeded_named_and_cross_phone() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob"), seat("cy")];
        let mut e = d30_mission(&src, &seats, 7);
        let m = mission(&e);
        assert_eq!(m.gadgets.len(), 12, "4 gadgets per phone in a small room");
        for s in &seats {
            let mut kinds: Vec<GadgetKind> = m.gadgets.iter().filter(|g| g.seat == s.id).map(|g| g.kind).collect();
            kinds.sort();
            kinds.dedup();
            assert_eq!(kinds.len(), 4, "{}: every gadget on one phone is a different kind", s.id);
        }
        let labels: BTreeSet<&str> = m.gadgets.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(labels.len(), 12, "gadget names are unique in the room");
        assert!(m.gadgets.iter().filter(|g| g.kind == GadgetKind::Wire).all(|g| g.wires.len() == 3));
        assert!(m.orders.is_empty(), "a warm-up before the first orders");
        assert_eq!(e.next_wake_ms(), Some(ORDERS_WARMUP_MS.min(1_000)));
        assert_eq!(e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS)), Outcome::Changed);
        let m = mission(&e);
        assert_eq!(m.orders.len(), 3, "one order per phone");
        for s in &seats {
            assert_eq!(m.orders.iter().filter(|o| o.shown_to == s.id).count(), 1, "{} holds exactly one order", s.id);
        }
        for o in &m.orders {
            assert_ne!(o.owner, o.shown_to, "with 2+ phones an order is never shown to its own gadget's owner");
            let g = m.gadgets.iter().find(|g| g.id == o.gadget).unwrap();
            assert_eq!(g.seat, o.owner);
            assert_eq!(o.want.kind, g.kind);
            let owner = seats.iter().find(|s| s.id == o.owner).unwrap();
            assert!(o.text.starts_with(&format!("{}: ", owner.name)), "{}", o.text);
            assert!(o.text.contains(&g.label.to_uppercase()) && o.text.ends_with('!'), "{}", o.text);
            assert_eq!((o.total_ms, o.deadline_ms), (12_000, ORDERS_WARMUP_MS + 12_000));
        }
        // Seeded: the same room seed deals the same orders.
        let mut again = d30_mission(&src, &seats, 7);
        again.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
        let texts = |e: &ShowEngine| mission(e).orders.iter().map(|o| o.text.clone()).collect::<Vec<_>>();
        assert_eq!(texts(&again), texts(&e));
        assert_eq!(mission(&again).gadgets, mission(&e).gadgets);
        assert_eq!(order_text("", "Turbo Noodle", &OrderWant { kind: GadgetKind::Crank, count: Some(3), value: None, color: None }), "Someone: CRANK THE TURBO NOODLE 3 TIMES!");
        assert_eq!(
            order_text("Uncle Dave", "Wet Noodle", &OrderWant { kind: GadgetKind::Wire, count: None, value: None, color: Some("blue".into()) }),
            "Uncle Dave: PLUG THE WET NOODLE INTO BLUE!"
        );
    }

    #[test]
    fn d30_the_tv_never_sees_order_text_and_phones_see_only_their_own() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = d30_mission(&src, &seats, 3);
        e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
        let m = mission(&e).clone();
        let (_, tv) = coop_view(&e);
        assert!(tv.gadgets.is_empty(), "the TV gets no gadgets");
        assert_eq!(tv.orders.len(), 2, "the TV sees who holds an order");
        assert!(tv.orders.iter().all(|o| o.text.is_none() && o.want.is_none()));
        let json = serde_json::to_string(&e.public_snapshot_at(ORDERS_WARMUP_MS + 500)).unwrap();
        for o in &m.orders {
            assert!(!json.contains(&o.text), "public frame leaks {}", o.text);
        }
        assert!(!json.contains("\"want\"") && !json.contains("\"text\""));
        for s in &seats {
            let ShowView::Act4Save2026(v) = e.seat_snapshot_at(&s.id, ORDERS_WARMUP_MS + 500).view else { panic!() };
            let cs = v.coop_state;
            assert!(!cs.gadgets.is_empty() && cs.gadgets.iter().all(|g| g.seat_id == s.id), "{}: only its own gadgets", s.id);
            assert!(cs.orders.iter().all(|o| o.owner_seat_id == s.id || o.shown_to_seat_id == s.id));
            let held = cs.orders.iter().find(|o| o.shown_to_seat_id == s.id).expect("holds one");
            assert!(held.text.is_some() && held.want.is_some());
            assert_eq!(held.remaining_ms, 11_500);
            for o in cs.orders.iter().filter(|o| o.shown_to_seat_id != s.id) {
                assert!(o.text.is_none() && o.want.is_none(), "{}: the owner must hear it shouted", s.id);
            }
        }
        // `personalize` patches only the phone's own share into a public frame.
        let mut frame = e.public_snapshot_at(ORDERS_WARMUP_MS + 500);
        e.personalize(&mut frame, "ann", ORDERS_WARMUP_MS + 500);
        assert_eq!(frame, e.seat_snapshot_at("ann", ORDERS_WARMUP_MS + 500));
        assert!(e.host_cues().note.is_some_and(|n| m.orders.iter().all(|o| !n.contains(&o.text))), "the GM sees holders, never order text");
    }

    #[test]
    fn d30_only_the_owner_works_a_gadget_wrong_moves_are_free_and_an_order_completes_once() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        // Find a seed whose first orders include one with a "wrong" move to try.
        let (mut e, o) = (0..64)
            .find_map(|seed| {
                let mut e = d30_mission(&src, &seats, seed);
                e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
                let o = mission(&e).orders.iter().find(|o| wrong_input(mission(&e), o).is_some())?.clone();
                Some((e, o))
            })
            .expect("some seed deals a squeeze/crank/dial/wire order");
        let now = ORDERS_WARMUP_MS + 100;
        let owner = seats.iter().find(|s| s.id == o.owner).unwrap();
        let other = seats.iter().find(|s| s.id != o.owner).unwrap();
        let right = right_input(mission(&e), &o);
        assert_eq!(e.coop_now(other, CoopStageId::Switchboard, &o.gadget, right, &ctx_at(&seats, now)), Err(ShowError::NotYourControl));
        assert_eq!(e.coop_now(owner, CoopStageId::Switchboard, "g999", right, &ctx_at(&seats, now)), Err(ShowError::InvalidInput("Unknown gadget")));
        assert!(matches!(e.coop_now(owner, CoopStageId::Switchboard, &o.gadget, CoopValue::Number(f64::NAN), &ctx_at(&seats, now)), Err(ShowError::InvalidInput(_))));
        let wrong = wrong_input(mission(&e), &o).unwrap();
        let version = e.version();
        e.coop_now(owner, CoopStageId::Switchboard, &o.gadget, wrong, &ctx_at(&seats, now)).unwrap();
        let (_, s) = coop_view(&e);
        assert_eq!((s.fuel, s.orders_done, s.orders_missed), (0, 0, 0), "a wrong move costs nothing");
        assert!(mission(&e).orders.iter().any(|x| x.id == o.id), "and the order stays open");
        assert_eq!(e.coop_now(owner, CoopStageId::Switchboard, &o.gadget, right, &ctx_at(&seats, now)), Ok(Outcome::Changed));
        let (_, s) = coop_view(&e);
        let per = FUEL_FULL.div_ceil(orders_to_fill(2)) / 1000;
        assert_eq!((s.fuel, s.orders_done), (per as u8, 1));
        assert_eq!(s.recent_orders[0].id, o.id);
        assert!(s.recent_orders[0].done);
        assert!(s.contributor_seat_ids.contains(&o.owner) && s.contributor_seat_ids.contains(&o.shown_to), "the doer and the shouter both helped");
        // A repeat (double tap / resend) never completes it twice.
        assert_eq!(e.coop_now(owner, CoopStageId::Switchboard, &o.gadget, right, &ctx_at(&seats, now + 10)).map(|_| coop_view(&e).1.orders_done), Ok(1));
        assert_eq!(e.version(), version, "player input never moves the show");
        // The holder's next order comes after a short gap.
        assert!(mission(&e).orders.iter().all(|x| x.shown_to != o.shown_to));
        assert_eq!(e.tick(None, &ctx_at(&seats, now + ORDER_GAP_MS)), Outcome::Changed);
        assert!(mission(&e).orders.iter().any(|x| x.shown_to == o.shown_to));
    }

    #[test]
    fn d30_misses_drain_a_little_and_never_below_zero() {
        let src = rich_source();
        let seats = [seat("ann")];
        let mut e = d30_mission(&src, &seats, 11);
        e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
        let o = mission(&e).orders[0].clone();
        assert_eq!(o.owner, o.shown_to, "alone: the order shows on your own phone");
        // Expires at the deadline: a miss, at 0 fuel stays at 0.
        assert_eq!(e.tick(None, &ctx_at(&seats, o.deadline_ms - 1)), Outcome::Unchanged);
        assert_eq!(e.tick(None, &ctx_at(&seats, o.deadline_ms)), Outcome::Changed);
        let (_, s) = coop_view(&e);
        assert_eq!((s.fuel, s.orders_missed), (0, 1));
        assert!(!s.recent_orders[0].done);
        // A late answer for the expired order is no win.
        assert_eq!(e.coop_now(&seats[0], CoopStageId::Switchboard, &o.gadget, right_input(mission(&e), &o), &ctx_at(&seats, o.deadline_ms + 1)).map(|_| coop_view(&e).1.orders_done), Ok(0));
        // Two done (2 x 17%), then a miss: -3.
        let mut now = o.deadline_ms;
        while coop_view(&e).1.orders_done < 2 {
            now += ORDER_GAP_MS;
            e.tick(None, &ctx_at(&seats, now));
            d30_complete_all(&mut e, &seats, now);
        }
        now += ORDER_GAP_MS;
        e.tick(None, &ctx_at(&seats, now));
        let deadline = mission(&e).orders[0].deadline_ms;
        e.tick(None, &ctx_at(&seats, deadline));
        let (_, s) = coop_view(&e);
        assert_eq!((s.fuel, s.orders_done, s.orders_missed), (30, 2, 2), "33.334% - 3% = 30%");
    }

    /// #81: a 2-phone room whose first orders include a dial order, with the
    /// other order already done so the tank holds fuel a miss could drain.
    fn d81_dial_room() -> (ShowEngine, [SeatRef; 2], Order) {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        for seed in 0..256 {
            let mut e = d30_mission(&src, &seats, seed);
            e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
            let m = mission(&e);
            let Some(dial) = m.orders.iter().find(|o| o.want.kind == GadgetKind::Dial).cloned() else { continue };
            let other = m.orders.iter().find(|o| o.id != dial.id).cloned().expect("one order per phone");
            let who = seats.iter().find(|s| s.id == other.owner).expect("owner").clone();
            let v = right_input(m, &other);
            assert_eq!(e.coop_now(&who, CoopStageId::Switchboard, &other.gadget, v, &ctx_at(&seats, ORDERS_WARMUP_MS + 100)), Ok(Outcome::Changed));
            assert!(coop_view(&e).1.fuel > 0);
            return (e, seats, dial);
        }
        panic!("no seed deals a dial order");
    }

    /// #81: the frame the phone sends for `dial`, as JSON, plus any extra
    /// fields a phone might add (e.g. a claimed "set at" time).
    fn d81_dial_frame(e: &ShowEngine, dial: &Order, extra: serde_json::Value) -> ShowRoomCommand {
        let want = mission(e).orders.iter().chain([dial]).find(|o| o.id == dial.id).and_then(|o| o.want.value).expect("dial value");
        let mut frame = json!({"type": "show-coop-input", "stage": "switchboard", "controlId": dial.gadget, "value": want, "missionVisit": mission(e).visit, "orderId": dial.id});
        frame.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap_or_default());
        serde_json::from_value(frame).expect("a phone frame")
    }

    /// #81: runs a parsed `show-coop-input` exactly as `lobby::show_room_message` does, at `now`.
    fn d81_send(e: &mut ShowEngine, who: &SeatRef, cmd: ShowRoomCommand, seats: &[SeatRef], now: i64) -> Result<Outcome, ShowError> {
        let ShowRoomCommand::ShowCoopInput { stage, control_id, value, mission_visit, order_id, seq } = cmd else { panic!("not a coop input") };
        e.coop_input(who, stage, &control_id, value, mission_visit, order_id.as_deref(), seq, &ctx_at(seats, now))
    }

    /// #81: a correct dial value that reaches the server before its order's
    /// deadline is a success: the order completes, the tank fills, nothing is
    /// missed, and the deadline tick that follows charges nothing. 200 ms
    /// early is PR #82 re-check 1's case under the 500 ms phone margin: a tap
    /// at 11.5s on a 12s order whose frame came 150 ms late is sent at
    /// 11.65s and takes 150 ms to arrive (11.8s).
    #[test]
    fn d81_a_correct_dial_before_the_deadline_scores_and_costs_no_fuel() {
        for early in [300, 200, 1] {
            let (mut e, seats, dial) = d81_dial_room();
            let owner = seats.iter().find(|s| s.id == dial.owner).expect("owner").clone();
            let before = coop_view(&e).1;
            let cmd = d81_dial_frame(&e, &dial, json!({"seq": 1}));
            assert_eq!(d81_send(&mut e, &owner, cmd, &seats, dial.deadline_ms - early), Ok(Outcome::Changed));
            let s = coop_view(&e).1;
            let per = (FUEL_FULL.div_ceil(orders_to_fill(2)) / 1000) as u8;
            assert_eq!((s.orders_done, s.orders_missed), (before.orders_done + 1, before.orders_missed), "-{early}ms: done, not missed");
            assert!(s.fuel > before.fuel && s.fuel - before.fuel >= per, "-{early}ms: the tank filled: {}% -> {}%", before.fuel, s.fuel);
            assert_eq!((s.recent_orders[0].id.as_str(), s.recent_orders[0].done), (dial.id.as_str(), true));
            let filled = s.fuel;
            e.tick(None, &ctx_at(&seats, dial.deadline_ms));
            let s = coop_view(&e).1;
            assert_eq!((s.orders_missed, s.fuel), (before.orders_missed, filled), "-{early}ms: the deadline tick charges the done order nothing");
        }
    }

    /// #81: the server judges an order on its own clock. A correct dial that
    /// reaches it at or after the deadline (e.g. the old 700 ms settle timer
    /// firing at deadline + 400 ms) is a miss that drains 3%, and a phone
    /// cannot backdate it: the frame has no time field, so a claimed
    /// `setAtMs`/`sentAtMs` is dropped when it is parsed.
    #[test]
    fn d81_a_dial_after_the_deadline_misses_and_a_phone_cannot_backdate_it() {
        for late in [0, 1, 400] {
            let (mut e, seats, dial) = d81_dial_room();
            let owner = seats.iter().find(|s| s.id == dial.owner).expect("owner").clone();
            let before = coop_view(&e).1;
            let claim = json!({"setAtMs": dial.deadline_ms - 300, "sentAtMs": dial.deadline_ms - 300, "clientNowMs": 0, "at": dial.deadline_ms - 300});
            let cmd = d81_dial_frame(&e, &dial, claim);
            let wire = serde_json::to_value(&cmd).unwrap();
            for key in ["setAtMs", "sentAtMs", "clientNowMs", "at"] {
                assert!(wire.get(key).is_none(), "the parsed frame kept the phone's {key}: {wire}");
            }
            d81_send(&mut e, &owner, cmd, &seats, dial.deadline_ms + late).unwrap();
            let s = coop_view(&e).1;
            assert_eq!((s.orders_done, s.orders_missed), (before.orders_done, before.orders_missed + 1), "+{late}ms: a miss, never a late win");
            assert_eq!(s.fuel, before.fuel - 3, "+{late}ms: a miss drains 3%");
            assert!(s.recent_orders.iter().any(|r| r.id == dial.id && !r.done));
            assert!(mission(&e).orders.iter().all(|o| o.id != dial.id), "the expired order is gone");
            assert_eq!(mission(&e).gadgets.iter().find(|g| g.id == dial.gadget).map(|g| g.dial), dial.want.value, "the knob still turns");
        }
    }

    /// The owner's own view of `dial`'s gadget: `(dialValue, dialAck)`.
    fn d82_dial_seen(e: &ShowEngine, dial: &Order) -> (Option<u8>, Option<u64>) {
        let ShowView::Act4Save2026(v) = e.seat_snapshot_at(&dial.owner, ORDERS_WARMUP_MS).view else { panic!("not in Act 4") };
        let g = v.coop_state.gadgets.iter().find(|g| g.id == dial.gadget).expect("the owner's phone gets its dial");
        (g.dial_value, g.dial_ack)
    }

    /// PR #82 re-check 1: the phone matched echoes by value, which can't tell
    /// a late 5 from a new 5. Each dial send now carries a `seq`; the server
    /// applies one only above the gadget's `dialAck`, then reports that ack
    /// to the owner's phone. A repeated or older `seq` changes nothing (not
    /// the knob, not the order), a send that moves only the ack is still a
    /// change (so the phone is told), and a frame without `seq` (an older
    /// client) still turns the knob without touching the ack.
    #[test]
    fn d82_a_stale_or_repeated_dial_seq_changes_nothing_and_the_ack_is_reported() {
        let (mut e, seats, dial) = d81_dial_room();
        let owner = seats.iter().find(|s| s.id == dial.owner).expect("owner").clone();
        let want = dial.want.value.expect("dial value");
        let wrong = (want + 1) % (DIAL_MAX + 1);
        let at = ORDERS_WARMUP_MS + 200;
        let send = |e: &mut ShowEngine, value: u8, seq: Option<u64>, now: i64| {
            let mut extra = json!({"value": value});
            if let Some(seq) = seq {
                extra["seq"] = json!(seq);
            }
            let cmd = d81_dial_frame(e, &dial, extra);
            d81_send(e, &owner, cmd, &seats, now)
        };
        assert_eq!(d82_dial_seen(&e, &dial).1, Some(0), "no send applied yet");

        assert_eq!(send(&mut e, wrong, Some(10), at), Ok(Outcome::Changed));
        assert_eq!(d82_dial_seen(&e, &dial), (Some(wrong), Some(10)), "seq 10 applied and acked");
        let before = coop_view(&e).1;
        for (stale, now) in [(10, at + 1), (9, at + 2), (1, at + 3)] {
            assert_eq!(send(&mut e, want, Some(stale), now), Ok(Outcome::Unchanged), "seq {stale} <= ack 10 is ignored");
            assert_eq!(d82_dial_seen(&e, &dial), (Some(wrong), Some(10)), "seq {stale}: the knob and the ack stay put");
            assert!(mission(&e).orders.iter().any(|o| o.id == dial.id), "seq {stale}: the order is still open, not completed");
            assert_eq!(coop_view(&e).1.orders_done, before.orders_done);
        }

        assert_eq!(send(&mut e, wrong, Some(11), at + 4), Ok(Outcome::Changed), "a same-value send moves the ack, so the phone is told");
        assert_eq!(d82_dial_seen(&e, &dial), (Some(wrong), Some(11)));
        assert_eq!(send(&mut e, want, Some(12), at + 5), Ok(Outcome::Changed));
        assert_eq!(d82_dial_seen(&e, &dial), (Some(want), Some(12)));
        assert_eq!(coop_view(&e).1.orders_done, before.orders_done + 1, "the newest send completed the order");

        assert_eq!(send(&mut e, wrong, None, at + 6), Ok(Outcome::Changed), "an older client's frame still turns the knob");
        assert_eq!(d82_dial_seen(&e, &dial), (Some(wrong), Some(12)), "and leaves the ack alone");
        let wire = serde_json::to_value(d81_dial_frame(&e, &dial, json!({"seq": 13}))).unwrap();
        assert_eq!(wire["seq"], json!(13), "the frame keeps its seq");
    }

    #[test]
    fn d30_full_tank_auto_advances_after_the_beat_never_forced() {
        let src = rich_source();
        for n in [1usize, 2, 5] {
            let seats: Vec<SeatRef> = (0..n).map(|i| seat(&format!("p{i}"))).collect();
            let mut e = d30_mission(&src, &seats, 21);
            let version = e.version();
            let full_at = d30_fill(&mut e, &seats, 0);
            let (step, s) = coop_view(&e);
            assert_eq!((step, s.fuel, s.orders_done), (ShowStep::Stage1Switchboard, 100, orders_to_fill(n)), "{n} seats");
            assert!(s.advancing && s.switchboard_cleared && s.orders.is_empty(), "a full tank stops the orders and starts the beat");
            assert_eq!(e.version(), version);
            assert_eq!(e.next_wake_ms(), Some(full_at + 1_200), "{n} seats, full at {full_at}");
            assert_eq!(e.tick(Some(version), &ctx_at(&seats, full_at + 1_199)), Outcome::Unchanged);
            assert_eq!(e.tick(Some(version), &ctx_at(&seats, full_at + 1_200)), Outcome::Changed);
            let (step, s) = coop_view(&e);
            assert_eq!(step, ShowStep::Stage2VaultLaunch);
            assert!(!s.switchboard_forced && !s.advancing);
            assert_eq!(e.version(), version + 1, "advanced exactly once");
        }
    }

    #[test]
    fn d30_gm_skip_still_works_and_counts_as_forced() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = d30_mission(&src, &seats, 4);
        e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
        let v = e.version();
        assert_eq!(e.gm(&ShowGmCommand::ShowForceLaunch { expect_version: Some(v) }, None, &ctx_at(&seats, 2_000)), Ok(Outcome::Changed));
        let (step, s) = coop_view(&e);
        assert_eq!(step, ShowStep::Stage2VaultLaunch);
        assert!(s.switchboard_forced && s.orders.is_empty());
        assert_eq!(e.next_wake_ms(), None, "no order timers survive the skip");
        assert_eq!(
            e.coop_now(&seats[0], CoopStageId::Switchboard, "g1", CoopValue::Bool(true), &ctx_at(&seats, 2_100)),
            Err(ShowError::WrongStep)
        );
    }

    #[test]
    fn d30_disconnects_never_strand_an_order_and_late_joiners_get_gadgets() {
        let src = rich_source();
        let (a, b, c) = (seat("ann"), seat("bob"), seat("cy"));
        let both = [a.clone(), b.clone()];
        let mut e = d30_mission(&src, &both, 5);
        e.tick(None, &ctx_at(&both, ORDERS_WARMUP_MS));
        assert_eq!(mission(&e).orders.len(), 2);
        // Bob's phone drops: within one tick nothing he holds or owns is left open, and no miss is charged.
        let alone = [a.clone()];
        assert_eq!(e.tick(None, &ctx_at(&alone, 2_000)), Outcome::Changed);
        let m = mission(&e);
        assert!(m.orders.iter().all(|o| o.owner == "ann" && o.shown_to == "ann"), "{:?}", m.orders);
        assert_eq!(m.orders.len(), 1, "Ann gets one on her own gadgets right away");
        assert_eq!(m.missed, 0);
        // #95: Bob's gadgets move for nobody else, not even while he is gone.
        for g in m.gadgets.clone().iter().filter(|g| g.seat == "bob") {
            let v = match g.kind {
                GadgetKind::Lever | GadgetKind::BigButton => CoopValue::Bool(true),
                GadgetKind::Squeeze => CoopValue::Number(1.0),
                _ => CoopValue::Number(0.0),
            };
            assert_eq!(e.coop_now(&a, CoopStageId::Switchboard, &g.id, v, &ctx_at(&alone, 2_100)), Err(ShowError::NotYourControl), "{:?}", g.kind);
        }
        // Cy joins mid-stage: gadgets now, an order on the next wave.
        let three = [a.clone(), b.clone(), c.clone()];
        assert_eq!(e.tick(None, &ctx_at(&three, 3_000)), Outcome::Changed);
        assert_eq!(mission(&e).gadgets.iter().filter(|g| g.seat == "cy").count(), 4);
        assert!(mission(&e).orders.iter().all(|o| o.shown_to != "cy"));
        e.tick(None, &ctx_at(&three, 3_000 + ORDER_GAP_MS));
        assert!(mission(&e).orders.iter().any(|o| o.shown_to == "cy"));
        assert!(mission(&e).orders.iter().any(|o| o.shown_to == "bob"), "Bob is back in the rotation");
        // Everyone leaves: every order is dropped, nothing ticks down forever.
        assert_eq!(e.tick(None, &ctx_at(&[], 5_000)), Outcome::Changed);
        assert!(mission(&e).orders.is_empty() && mission(&e).next_at.is_empty());
        assert_eq!(e.next_wake_ms(), Some(6_000), "only the heartbeat stays");
    }

    #[test]
    fn d30_scales_from_1_to_28_seats() {
        assert_eq!([1, 2, 10, 11, 28, 40].map(orders_to_fill), [6, 7, 12, 12, 20, 20]);
        let src = rich_source();
        for n in [1usize, 4, 5, 10, 28] {
            let seats: Vec<SeatRef> = (0..n).map(|i| seat(&format!("p{i}"))).collect();
            let mut e = d30_mission(&src, &seats, n as u64);
            assert_eq!(mission(&e).gadgets.len(), n * gadgets_per_seat(n));
            e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
            let m = mission(&e);
            assert_eq!(m.orders.len(), n, "{n} seats: everyone holds an order");
            for s in &seats {
                assert!(m.orders.iter().filter(|o| o.owner == s.id).count() <= MAX_TARGETED_PER_OWNER);
            }
            let ids: BTreeSet<&str> = m.orders.iter().map(|o| o.gadget.as_str()).collect();
            assert_eq!(ids.len(), n, "never two live orders on one gadget");
        }
    }

    // -----------------------------------------------------------------------
    // #95: every seat has to help before the tank fills
    // -----------------------------------------------------------------------

    fn d95_seats(n: usize) -> Vec<SeatRef> {
        (0..n).map(|i| seat(&format!("p{i}"))).collect()
    }

    /// One beat of play in which every seat but `idle` shouts what it holds
    /// and works what it is told: an order an idle seat holds (nobody hears
    /// it) or owns (it never touches its phone) stays open.
    fn d95_play_without(e: &mut ShowEngine, seats: &[SeatRef], now: i64, idle: &[&str]) {
        let orders = mission(e).orders.clone();
        for o in orders.iter().filter(|o| !idle.contains(&o.owner.as_str()) && !idle.contains(&o.shown_to.as_str())) {
            let v = right_input(mission(e), o);
            let who = seats.iter().find(|s| s.id == o.owner).expect("owner connected");
            let _ = e.coop_now(who, CoopStageId::Switchboard, &o.gadget, v, &ctx_at(seats, now));
        }
    }

    /// Plays (without `idle`) until the fuel is in and only `idle` seats are
    /// still needed; returns the time.
    fn d95_fuel_without(e: &mut ShowEngine, seats: &[SeatRef], mut now: i64, idle: &[&str]) -> i64 {
        for _ in 0..600 {
            now += ORDER_GAP_MS;
            e.tick(None, &ctx_at(seats, now));
            d95_play_without(e, seats, now, idle);
            let m = mission(e);
            if m.fuel_milli >= FUEL_FULL && m.waiting.iter().all(|w| idle.contains(&w.as_str())) {
                return now;
            }
        }
        panic!("{} seats: the rest of the room never fuelled the tank", seats.len());
    }

    /// Plays everyone until the tank fills; returns the time.
    fn d95_fill(e: &mut ShowEngine, seats: &[SeatRef], mut now: i64) -> i64 {
        for _ in 0..600 {
            now += ORDER_GAP_MS;
            e.tick(None, &ctx_at(seats, now));
            d95_play_without(e, seats, now, &[]);
            if mission(e).full() {
                return now;
            }
        }
        panic!("{} seats: the tank never filled", seats.len());
    }

    /// Derek's playtest (#95): the rest of the room finished the puzzle while
    /// one phone never moved. Now the tank holds at 99% and names that phone
    /// until it shouts one order and works one gadget, at 4, 10 and 12 seats.
    #[test]
    fn d95_the_tank_waits_at_99_for_a_phone_that_never_plays() {
        let src = rich_source();
        for n in [4usize, 10, 12] {
            let seats = d95_seats(n);
            let quiet = seats[n - 1].id.clone();
            let mut e = d30_mission(&src, &seats, n as u64);
            let now = d95_fuel_without(&mut e, &seats, ORDERS_WARMUP_MS, &[&quiet]);
            let now = d95_fuel_without(&mut e, &seats, now + 30_000, &[&quiet]);
            let (step, s) = coop_view(&e);
            assert_eq!((step, s.fuel, s.advancing, s.switchboard_cleared), (ShowStep::Stage1Switchboard, 99, false, false), "{n} seats");
            assert_eq!(s.waiting_on.iter().map(|w| w.seat_id.as_str()).collect::<Vec<_>>(), [quiet.as_str()], "{n} seats");
            let w = &s.waiting_on[0];
            assert!(w.needs_shout && w.needs_work && !w.offline && w.name == quiet.to_uppercase(), "{w:?}");
            assert!(!mission(&e).orders.is_empty(), "{n} seats: the room keeps playing while it waits");
            // The quiet phone joins in: the tank fills and the vault beat starts.
            d95_fill(&mut e, &seats, now);
            let (_, s) = coop_view(&e);
            assert!(s.fuel == 100 && s.advancing && s.waiting_on.is_empty() && !s.switchboard_forced, "{n} seats: {s:?}");
        }
    }

    /// Every seat does its part in an ordinary game, quickly: the tank fills
    /// within one extra wave of the D-30 target at 1, 2, 4, 10 and 12 seats,
    /// and on the way every seat both held and owned an order that was done.
    #[test]
    fn d95_dealing_gives_every_seat_an_order_to_hold_and_a_gadget_someone_needs() {
        let src = rich_source();
        for n in [1usize, 2, 4, 10, 12] {
            let seats = d95_seats(n);
            let mut e = d30_mission(&src, &seats, 40 + n as u64);
            d95_fill(&mut e, &seats, ORDERS_WARMUP_MS);
            let m = mission(&e);
            assert!(m.crew.values().all(Crew::done), "{n} seats: {:?}", m.crew);
            assert!(m.done <= orders_to_fill(n) + n as u32, "{n} seats: {} orders for a target of {}", m.done, orders_to_fill(n));
            assert_eq!(m.missed, 0, "{n} seats");
        }
    }

    /// A dropped phone keeps the tank waiting for [`SEAT_GRACE_MS`] (it may
    /// be a Wi-Fi blip), then the room plays on without it. Coming back
    /// within the grace puts it straight back on the list.
    #[test]
    fn d95_a_dropped_phone_stops_blocking_after_the_grace() {
        let src = rich_source();
        let seats = d95_seats(4);
        let quiet = seats[3].id.clone();
        let mut e = d30_mission(&src, &seats, 9);
        let now = d95_fuel_without(&mut e, &seats, ORDERS_WARMUP_MS, &[&quiet]);
        let three = &seats[..3];
        // Gone, but still waited on (shown offline) until the grace runs out.
        e.tick(None, &ctx_at(three, now + 100));
        let (_, s) = coop_view(&e);
        assert!(s.waiting_on.len() == 1 && s.waiting_on[0].offline && s.fuel == 99, "{s:?}");
        // Back within the grace: on the list again, online.
        e.tick(None, &ctx_at(&seats, now + 5_000));
        let (_, s) = coop_view(&e);
        assert!(s.waiting_on.len() == 1 && !s.waiting_on[0].offline, "{s:?}");
        // Gone for good: the tick that ends the grace fills the tank.
        let left = now + 6_000;
        e.tick(None, &ctx_at(three, left));
        assert!(!mission(&e).full());
        e.tick(None, &ctx_at(three, left + SEAT_GRACE_MS - 1));
        // (The others keep playing meanwhile; misses may have drained a little.)
        let t = d95_fuel_without(&mut e, three, left + SEAT_GRACE_MS - 1, &[]);
        assert!(t >= left + SEAT_GRACE_MS && mission(&e).full(), "filled at {t}, grace ends {}", left + SEAT_GRACE_MS);
        let (_, s) = coop_view(&e);
        assert!(s.advancing && s.waiting_on.is_empty() && !s.switchboard_forced, "{s:?}");
    }

    /// Two players, one asleep: nothing the awake one holds or owns can be
    /// done, so the room stalls. The GM excuses the sleeper from /gm: it gets
    /// no more orders, the awake player goes solo and fills the tank alone.
    #[test]
    fn d95_the_gm_excuses_a_quiet_phone_and_the_room_plays_on() {
        let src = rich_source();
        let seats = d95_seats(2);
        let mut e = d30_mission(&src, &seats, 3);
        let mut now = ORDERS_WARMUP_MS;
        for _ in 0..20 {
            now += ORDER_GAP_MS;
            e.tick(None, &ctx_at(&seats, now));
            d95_play_without(&mut e, &seats, now, &["p1"]);
        }
        let (_, s) = coop_view(&e);
        assert_eq!((s.orders_done, s.waiting_on.len()), (0, 2), "a 2-seat room needs both: {s:?}");
        let ctx = ctx_at(&seats, now);
        assert_eq!(e.gm(&ShowGmCommand::ShowCoopExcuse { seat_id: "nobody".into() }, None, &ctx), Err(ShowError::InvalidInput("That player is not in Mission Control")));
        let v = e.version();
        assert_eq!(e.gm(&ShowGmCommand::ShowCoopExcuse { seat_id: "p1".into() }, None, &ctx), Ok(Outcome::Changed));
        assert_eq!(e.version(), v + 1);
        assert_eq!(e.gm(&ShowGmCommand::ShowCoopExcuse { seat_id: "p1".into() }, None, &ctx), Ok(Outcome::Unchanged), "excusing twice is a no-op");
        let m = mission(&e);
        assert!(m.orders.iter().all(|o| o.owner == "p0" && o.shown_to == "p0"), "the excused phone holds and owns nothing: {:?}", m.orders);
        assert_eq!(m.waiting, ["p0"]);
        d95_fill(&mut e, &seats, now);
        let (_, s) = coop_view(&e);
        assert!(s.advancing && s.waiting_on.is_empty(), "{s:?}");
        // Outside Mission Control there is nobody to excuse.
        let mut e = ShowEngine::with_seed(1);
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, Some(&src), &ctx).unwrap();
        assert_eq!(e.gm(&ShowGmCommand::ShowCoopExcuse { seat_id: "p0".into() }, None, &ctx), Err(ShowError::WrongStep));
    }

    /// A late joiner is dealt in (gadgets, an order to hold, one to work) and
    /// is waited on too; the target grows with them and never shrinks.
    #[test]
    fn d95_late_joiners_are_dealt_in_and_the_target_follows_the_seats() {
        let src = rich_source();
        let seats = d95_seats(4);
        let three = &seats[..3];
        let mut e = d30_mission(&src, three, 11);
        assert_eq!(mission(&e).to_fill, orders_to_fill(3));
        let now = d95_fuel_without(&mut e, three, ORDERS_WARMUP_MS, &[]);
        // The three would have filled it; the tank was full the moment they all helped.
        assert!(mission(&e).full());
        let mut e = d30_mission(&src, three, 11);
        e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
        let (_, s) = coop_view(&e);
        assert_eq!(s.orders_to_fill, orders_to_fill(4));
        assert!(s.waiting_on.iter().any(|w| w.seat_id == "p3"), "{s:?}");
        // Down to two phones and back: the target keeps the late joiner's size (it never shrinks).
        e.tick(None, &ctx_at(&seats[..2], ORDERS_WARMUP_MS + 10));
        assert_eq!(coop_view(&e).1.orders_to_fill, orders_to_fill(4));
        e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS + 20));
        assert_eq!(coop_view(&e).1.orders_to_fill, orders_to_fill(4));
        let (mut held, mut owned) = (false, false);
        let mut t = ORDERS_WARMUP_MS;
        while !(held && owned) && t < now + 60_000 {
            t += ORDER_GAP_MS;
            e.tick(None, &ctx_at(&seats, t));
            held |= mission(&e).orders.iter().any(|o| o.shown_to == "p3");
            owned |= mission(&e).orders.iter().any(|o| o.owner == "p3");
            d95_play_without(&mut e, &seats, t, &[]);
        }
        assert!(held && owned, "the late joiner never got an order to hold ({held}) or work ({owned})");
    }

    #[test]
    fn d95_waiting_on_is_public_and_camel_case() {
        let src = rich_source();
        let seats = d95_seats(2);
        let e = d30_mission(&src, &seats, 1);
        let json = serde_json::to_value(e.public_snapshot()).unwrap();
        let w = &json["coopState"]["waitingOn"];
        assert_eq!(w, &json!([
            {"seatId": "p0", "name": "P0", "needsShout": true, "needsWork": true},
            {"seatId": "p1", "name": "P1", "needsShout": true, "needsWork": true},
        ]), "{json}");
    }

    /// Ticks until some order is live, then has its owner do exactly one. Returns the time.
    fn d95_do_one(e: &mut ShowEngine, seats: &[SeatRef], mut now: i64) -> i64 {
        for _ in 0..60 {
            if let Some(o) = mission(e).orders.first().cloned() {
                let v = right_input(mission(e), &o);
                let who = seats.iter().find(|s| s.id == o.owner).expect("owner connected");
                let done = mission(e).done;
                e.coop_now(who, CoopStageId::Switchboard, &o.gadget, v, &ctx_at(seats, now)).unwrap();
                assert_eq!(mission(e).done, done + 1);
                return now;
            }
            now += ORDER_GAP_MS;
            e.tick(None, &ctx_at(seats, now));
        }
        panic!("no order was dealt");
    }

    /// #98 review: a 2-seat room fills only the orders one player holds, so
    /// the fuel is all in while both still owe a part. The other player's
    /// orders then run out: the tank keeps its 99% hold (and `waitingOn`),
    /// it is not drained back below it.
    #[test]
    fn d95_an_expired_order_never_breaks_the_99_hold() {
        let src = rich_source();
        let seats = d95_seats(2);
        let mut e = d30_mission(&src, &seats, 5);
        let mut now = ORDERS_WARMUP_MS;
        while mission(&e).fuel_milli < FUEL_FULL {
            assert!(now < 600_000, "the tank never fuelled");
            now += ORDER_GAP_MS;
            e.tick(None, &ctx_at(&seats, now));
            for o in mission(&e).orders.clone().iter().filter(|o| o.shown_to == "p0") {
                let v = right_input(mission(&e), o);
                let _ = e.coop_now(&seats[1], CoopStageId::Switchboard, &o.gadget, v, &ctx_at(&seats, now));
            }
        }
        let (_, s) = coop_view(&e);
        assert_eq!((s.tank, s.fuel, s.advancing, s.waiting_on.len()), (TankState::Held, 99, false, 2), "{s:?}");
        let (waiting, missed, target) = (s.waiting_on.clone(), s.orders_missed, s.orders_to_fill);
        // Nobody plays now: every open order runs out.
        for _ in 0..40 {
            now += ORDER_GAP_MS;
            e.tick(None, &ctx_at(&seats, now));
            let (_, s) = coop_view(&e);
            assert_eq!((s.tank, s.fuel, &s.waiting_on, s.orders_to_fill), (TankState::Held, 99, &waiting, target), "{now}: {s:?}");
        }
        assert!(coop_view(&e).1.orders_missed > missed, "orders did run out");
    }

    /// #98 review: the room does all but one order of the target with no
    /// misses, then a phone drops. The target never shrinks, so the GM still
    /// sees one order to go (not "11/11" at 91%), and that one order fills
    /// the fuel, at 2, 4, 10 and 12 seats.
    #[test]
    fn d95_a_dropped_phone_never_leaves_the_target_met_with_the_tank_short() {
        let src = rich_source();
        for n in [2usize, 4, 10, 12] {
            let seats = d95_seats(n);
            let target = orders_to_fill(n);
            let mut e = d30_mission(&src, &seats, 70 + n as u64);
            let mut now = ORDERS_WARMUP_MS;
            while mission(&e).done + 1 < target {
                now = d95_do_one(&mut e, &seats, now);
            }
            assert_eq!(mission(&e).missed, 0, "{n} seats");
            let rest = &seats[..n - 1];
            now += 10;
            e.tick(None, &ctx_at(rest, now));
            let (_, s) = coop_view(&e);
            assert_eq!((s.orders_done, s.orders_to_fill), (target - 1, target), "{n} seats: {s:?}");
            assert!(s.fuel < 99 && !s.advancing, "{n} seats: one order short is not a full tank: {s:?}");
            d95_do_one(&mut e, rest, now);
            let (_, s) = coop_view(&e);
            assert!(s.orders_done >= s.orders_to_fill && s.fuel >= 99, "{n} seats: the target is met, so the fuel is in: {s:?}");
        }
    }

    /// #98 review: once the tank has filled, a phone that joins during the
    /// celebratory beat is dealt nothing and waited on by nobody: not on the
    /// TV/phones (`waitingOn`) and not in the GM's cue.
    #[test]
    fn d95_a_late_joiner_after_the_tank_filled_is_never_waited_on() {
        let src = rich_source();
        let seats = d95_seats(2);
        let mut e = d30_mission(&src, &seats[..1], 8);
        let now = d95_fill(&mut e, &seats[..1], ORDERS_WARMUP_MS);
        e.tick(None, &ctx_at(&seats, now + 10));
        let (_, s) = coop_view(&e);
        assert!(s.fuel == 100 && s.advancing && s.orders.is_empty() && s.waiting_on.is_empty(), "{s:?}");
        let note = e.host_cues().note.unwrap_or_default();
        assert!(!note.contains("Waiting on"), "{note}");
    }

    // -----------------------------------------------------------------------
    // #98 round 2: the tank is one explicit state, Filling -> Held -> Full
    // -----------------------------------------------------------------------

    fn mission_mut(e: &mut ShowEngine) -> &mut MissionControl {
        match &mut e.run.as_mut().expect("running").stage {
            Stage::Coop(c) => &mut c.mission,
            _ => panic!("not in Act 4"),
        }
    }

    /// Completes exactly `k` orders, none held or owned by an `idle` seat,
    /// ticking the clock on as orders are dealt. Returns the time.
    fn d98_complete(e: &mut ShowEngine, seats: &[SeatRef], mut now: i64, mut k: u32, idle: &[&str]) -> i64 {
        for _ in 0..200 {
            for o in mission(e).orders.clone().iter().filter(|o| !idle.contains(&o.owner.as_str()) && !idle.contains(&o.shown_to.as_str())) {
                if k == 0 {
                    return now;
                }
                let v = right_input(mission(e), o);
                let who = seats.iter().find(|s| s.id == o.owner).expect("owner connected");
                if e.coop_now(who, CoopStageId::Switchboard, &o.gadget, v, &ctx_at(seats, now)) == Ok(Outcome::Changed) {
                    k -= 1;
                }
            }
            if k == 0 {
                return now;
            }
            now += ORDER_GAP_MS;
            e.tick(None, &ctx_at(seats, now));
        }
        panic!("could not complete the orders");
    }

    /// Exactly `k` live orders (an `idle` seat's first) run out: their
    /// deadline is now and the clock's tick lands on it. Returns the time.
    fn d98_expire(e: &mut ShowEngine, seats: &[SeatRef], mut now: i64, k: usize, idle: &[&str]) -> i64 {
        while mission(e).orders.len() < k {
            now += ORDER_GAP_MS;
            e.tick(None, &ctx_at(seats, now));
        }
        now += 1;
        let missed = mission(e).missed;
        let m = mission_mut(e);
        m.orders.sort_by_key(|o| !(idle.contains(&o.owner.as_str()) || idle.contains(&o.shown_to.as_str())));
        for o in m.orders.iter_mut().take(k) {
            o.deadline_ms = now;
        }
        e.tick(None, &ctx_at(seats, now));
        assert_eq!(mission(e).missed, missed + k as u32, "exactly {k} ran out");
        now
    }

    fn d98_tank(e: &ShowEngine) -> TankState {
        coop_view(e).1.tank
    }

    /// Review repro 1: at 10 seats, 7 done, 3 run out, 6 more done: the fuel
    /// is at 99% but not all in, so the tank is still `Filling` (no hold cue),
    /// and two more misses drain it to 93%, still `Filling`.
    #[test]
    fn d98_repro_99_percent_while_filling_is_not_held_and_drains() {
        let src = rich_source();
        let seats = d95_seats(10);
        let idle = ["p9"];
        let mut e = d30_mission(&src, &seats, 98);
        let now = d98_complete(&mut e, &seats, ORDERS_WARMUP_MS, 7, &idle);
        let now = d98_expire(&mut e, &seats, now, 3, &idle);
        let now = d98_complete(&mut e, &seats, now, 6, &idle);
        let (_, s) = coop_view(&e);
        assert_eq!((s.orders_done, s.orders_missed, s.orders_to_fill), (13, 3, 12), "{s:?}");
        assert_eq!((s.tank, s.fuel, s.advancing), (TankState::Filling, 99, false), "99% that can still drain is Filling: {s:?}");
        assert!(s.waiting_on.iter().any(|w| w.seat_id == "p9"), "{s:?}");
        d98_expire(&mut e, &seats, now, 2, &idle);
        let (_, s) = coop_view(&e);
        assert_eq!((s.tank, s.fuel), (TankState::Filling, 93), "{s:?}");
    }

    /// Review repro 2: at 10 seats, 12 orders fill the fuel while one seat
    /// still owes its part: `Held`, target 12. Two phones join (waited on,
    /// target still 12), drop, and the GM excuses everyone left: `Full`, and
    /// the counter reads 12 of 12, never "12/13".
    #[test]
    fn d98_repro_target_frozen_once_held_and_full_reads_its_target() {
        let src = rich_source();
        let all = d95_seats(12);
        let seats = &all[..10];
        let idle = ["p9"];
        let mut e = d30_mission(&src, seats, 99);
        let now = d98_complete(&mut e, seats, ORDERS_WARMUP_MS, 12, &idle);
        let (_, s) = coop_view(&e);
        assert_eq!((s.tank, s.fuel, s.orders_done, s.orders_to_fill, s.orders_missed), (TankState::Held, 99, 12, 12, 0), "{s:?}");
        // Two phones join while Held: dealt in and waited on, the target stays 12.
        e.tick(None, &ctx_at(&all, now + 10));
        let (_, s) = coop_view(&e);
        assert_eq!((s.tank, s.orders_to_fill), (TankState::Held, 12), "{s:?}");
        assert!(["p10", "p11"].iter().all(|id| s.waiting_on.iter().any(|w| w.seat_id == *id)), "{s:?}");
        assert!(mission(&e).gadgets.iter().any(|g| g.seat == "p11"), "the late joiner is dealt gadgets");
        // They drop again (still waited on, offline, for the grace).
        e.tick(None, &ctx_at(seats, now + 20));
        let (_, s) = coop_view(&e);
        assert_eq!((s.tank, s.orders_to_fill), (TankState::Held, 12), "{s:?}");
        assert!(s.waiting_on.iter().filter(|w| w.offline).count() == 2, "{s:?}");
        // The GM excuses everyone left; the last excuse fills the tank.
        for w in s.waiting_on.clone() {
            assert_eq!(d98_tank(&e), TankState::Held);
            e.gm(&ShowGmCommand::ShowCoopExcuse { seat_id: w.seat_id.clone() }, None, &ctx_at(seats, now + 30)).unwrap();
        }
        let (_, s) = coop_view(&e);
        assert_eq!((s.tank, s.fuel, s.advancing), (TankState::Full, 100, true), "{s:?}");
        assert!(s.orders_done >= s.orders_to_fill && s.orders_to_fill == 12 && s.waiting_on.is_empty(), "{s:?}");
    }

    /// Every transition and every event in each state, at 4, 10 and 12
    /// seats (2 seats: [`d95_an_expired_order_never_breaks_the_99_hold`]): Filling (miss drains, join grows the target, drop never shrinks
    /// it, excuse keeps Filling) -> Held (miss, join, drop within the grace
    /// change no fuel or target) -> Full once the last waited-on seat plays;
    /// then Full ignores joins, drops and the clock.
    #[test]
    fn d98_tank_transitions_in_every_state() {
        let src = rich_source();
        for n in [4usize, 10, 12] {
            let all = d95_seats(n + 1);
            let seats = &all[..n];
            let quiet = seats[n - 1].id.clone();
            let idle = [quiet.as_str()];
            let mut e = d30_mission(&src, seats, 200 + n as u64);
            assert_eq!(d98_tank(&e), TankState::Filling, "{n} seats");
            // Filling: one done, then a miss drains it.
            let now = d98_complete(&mut e, seats, ORDERS_WARMUP_MS, 1, &idle);
            let before = coop_view(&e).1.fuel;
            let now = d98_expire(&mut e, seats, now, 1, &[]);
            let s = coop_view(&e).1;
            assert_eq!((s.tank, s.fuel), (TankState::Filling, before.saturating_sub(3)), "{n} seats: {s:?}");
            // Filling: a join grows the target, a drop never shrinks it.
            let target = s.orders_to_fill;
            e.tick(None, &ctx_at(&all, now + 1));
            let grown = coop_view(&e).1.orders_to_fill;
            assert_eq!(grown, target.max(orders_to_fill(n + 1)), "{n} seats");
            e.tick(None, &ctx_at(seats, now + 2));
            assert_eq!((d98_tank(&e), coop_view(&e).1.orders_to_fill), (TankState::Filling, grown), "{n} seats");
            // Filling: excusing the joiner keeps it Filling.
            e.gm(&ShowGmCommand::ShowCoopExcuse { seat_id: all[n].id.clone() }, None, &ctx_at(seats, now + 3)).unwrap();
            assert_eq!(d98_tank(&e), TankState::Filling, "{n} seats");
            // Fuel in, quiet seat owed: Held at 99.
            let now = d95_fuel_without(&mut e, seats, now + 3, &idle);
            let s = coop_view(&e).1;
            assert_eq!((s.tank, s.fuel, s.advancing), (TankState::Held, 99, false), "{n} seats: {s:?}");
            let (target, fuel_milli) = (s.orders_to_fill, mission(&e).fuel_milli);
            // Held: misses, a drop within the grace and a rejoin change neither fuel nor target.
            let now = if mission(&e).orders.is_empty() { now } else { d98_expire(&mut e, seats, now, 1, &[]) };
            e.tick(None, &ctx_at(&seats[..n - 1], now + 1));
            e.tick(None, &ctx_at(seats, now + 2));
            let s = coop_view(&e).1;
            assert_eq!((s.tank, s.fuel, s.orders_to_fill, mission(&e).fuel_milli), (TankState::Held, 99, target, fuel_milli), "{n} seats: {s:?}");
            assert_eq!(s.waiting_on.iter().map(|w| w.seat_id.as_str()).collect::<Vec<_>>(), [quiet.as_str()], "{n} seats");
            // Held -> Full: the quiet seat plays its part.
            let now = d95_fill(&mut e, seats, now + 2);
            let s = coop_view(&e).1;
            assert_eq!((s.tank, s.fuel, s.orders_to_fill), (TankState::Full, 100, target), "{n} seats: {s:?}");
            // Full is latched: joins, drops and the clock change nothing.
            let frozen = (s.fuel, s.orders_done, s.orders_missed, s.orders_to_fill);
            for (i, room) in [&all[..], &seats[..1], &all[..]].into_iter().enumerate() {
                e.tick(None, &ctx_at(room, now + 100 + i as i64 * 30_000));
                let s = coop_view(&e).1;
                assert_eq!((s.tank, (s.fuel, s.orders_done, s.orders_missed, s.orders_to_fill)), (TankState::Full, frozen), "{n} seats: {s:?}");
                assert!(s.waiting_on.is_empty() && s.orders.is_empty(), "{n} seats: {s:?}");
            }
        }
    }

    /// Filling -> Full in one step when everyone has already played by the
    /// time the fuel is in (never Held).
    #[test]
    fn d98_a_room_that_all_played_goes_straight_to_full() {
        let src = rich_source();
        for n in [1usize, 2, 4, 10, 12] {
            let seats = d95_seats(n);
            let mut e = d30_mission(&src, &seats, 300 + n as u64);
            let mut now = ORDERS_WARMUP_MS;
            let mut saw_held = false;
            while !mission(&e).full() {
                assert!(now < 600_000, "{n} seats: never filled");
                now += ORDER_GAP_MS;
                e.tick(None, &ctx_at(&seats, now));
                d95_play_without(&mut e, &seats, now, &[]);
                saw_held |= d98_tank(&e) == TankState::Held;
            }
            if !saw_held {
                assert_eq!(d98_tank(&e), TankState::Full, "{n} seats");
            }
        }
        // Built so the crew is done before the fuel: one seat, it always both shouts and works.
        let seats = d95_seats(1);
        let mut e = d30_mission(&src, &seats, 7);
        let mut now = ORDERS_WARMUP_MS;
        let mut tanks = vec![];
        while !mission(&e).full() {
            now += ORDER_GAP_MS;
            e.tick(None, &ctx_at(&seats, now));
            d95_play_without(&mut e, &seats, now, &[]);
            tanks.push(d98_tank(&e));
        }
        assert!(!tanks.contains(&TankState::Held), "{tanks:?}");
    }

    /// The state invariants, on a seeded random walk of plays, misses, joins,
    /// drops and excuses at 2, 4, 10 and 12 seats: the tank never moves back;
    /// fuel and target change only while Filling; Held shows 99 and keeps a
    /// non-empty `waitingOn`; Full never changes and waits on nobody; the
    /// public cues (`advancing`, fuel 100) agree with the state.
    #[test]
    fn d98_tank_invariants_hold_on_a_random_walk() {
        let src = rich_source();
        let rank = |t: TankState| match t {
            TankState::Filling => 0,
            TankState::Held => 1,
            TankState::Full => 2,
        };
        let mut seen = BTreeSet::new();
        for n in [2usize, 4, 10, 12] {
            for seed in 0..6u64 {
                let all = d95_seats(n + 2);
                let mut e = d30_mission(&src, &all[..n], 400 + seed * 31 + n as u64);
                let mut rng = MissionControl::new(seed ^ 0xabc, SpiceLevel::Cozy);
                let mut now = ORDERS_WARMUP_MS;
                let mut room: Vec<SeatRef> = all[..n].to_vec();
                let mut prev = (coop_view(&e).1, mission(&e).fuel_milli);
                for _ in 0..400 {
                    now += 400;
                    match rng.below(10) {
                        0 if room.len() < all.len() => room.push(all[room.len()].clone()),
                        1 if room.len() > 1 => {
                            room.pop();
                        }
                        2 => {
                            let id = all[rng.below(all.len())].id.clone();
                            let _ = e.gm(&ShowGmCommand::ShowCoopExcuse { seat_id: id }, None, &ctx_at(&room, now));
                        }
                        3 | 4 => {
                            let idle = [room[rng.below(room.len())].id.as_str()];
                            d95_play_without(&mut e, &room, now, &idle);
                        }
                        _ => {}
                    }
                    e.tick(None, &ctx_at(&room, now));
                    if coop_view(&e).0 != ShowStep::Stage1Switchboard {
                        break;
                    }
                    let (s, milli) = (coop_view(&e).1, mission(&e).fuel_milli);
                    let (p, pmilli) = &prev;
                    let at = format!("{n} seats, seed {seed}, {now}: {p:?} -> {s:?}");
                    assert!(rank(s.tank) >= rank(p.tank), "the tank moved back: {at}");
                    if p.tank != TankState::Filling {
                        assert_eq!((milli, s.orders_to_fill), (*pmilli, p.orders_to_fill), "fuel or target moved outside Filling: {at}");
                    }
                    match s.tank {
                        TankState::Filling => assert!(s.fuel < 100 && milli < FUEL_FULL && !s.advancing, "{at}"),
                        TankState::Held => assert!(s.fuel == 99 && !s.waiting_on.is_empty() && !s.advancing, "{at}"),
                        TankState::Full => assert!(s.fuel == 100 && s.waiting_on.is_empty() && s.advancing && s.orders.is_empty(), "{at}"),
                    }
                    if p.tank == TankState::Full {
                        assert_eq!((s.fuel, s.orders_done, s.orders_missed, s.orders_to_fill), (p.fuel, p.orders_done, p.orders_missed, p.orders_to_fill), "Full changed: {at}");
                    }
                    seen.insert((rank(p.tank), rank(s.tank)));
                    prev = (s, milli);
                }
            }
        }
        // The walk took every edge (and stayed in every state).
        assert_eq!(seen, BTreeSet::from([(0, 0), (0, 1), (0, 2), (1, 1), (1, 2), (2, 2)]), "{seen:?}");
    }

    #[test]
    fn d98_tank_is_public_and_snake_case() {
        let src = rich_source();
        let seats = d95_seats(2);
        let e = d30_mission(&src, &seats, 1);
        let json = serde_json::to_value(e.public_snapshot()).unwrap();
        assert_eq!(json["coopState"]["tank"], json!("filling"), "{json}");
        assert_eq!(serde_json::to_value(TankState::Held).unwrap(), json!("held"));
        assert_eq!(serde_json::to_value(TankState::Full).unwrap(), json!("full"));
    }

    #[test]
    fn d30_spice_picks_the_gadget_name_bank() {
        for (spice, adj) in [(SpiceLevel::Cozy, &COZY_ADJ), (SpiceLevel::Unhinged, &UNHINGED_ADJ)] {
            let src = DeckSource { members: members(), spice, ..Default::default() };
            let e = d30_mission(&src, &[seat("ann")], 2);
            assert!(mission(&e).gadgets.iter().all(|g| adj.iter().any(|a| g.label.starts_with(a))), "{spice:?}");
        }
    }

    #[test]
    fn d26_charged_vault_auto_launches_once_and_force_launch_wins_the_race() {
        let src = rich_source();
        let seats = [seat("ann")];
        for force_first in [false, true] {
            let mut e = d30_mission(&src, &seats, 9);
            let t = d30_fill(&mut e, &seats, 0);
            assert_eq!(e.tick(None, &ctx_at(&seats, t + 1_200)), Outcome::Changed);
            let (step, s) = coop_view(&e);
            assert_eq!((step, s.vault_target), (ShowStep::Stage2VaultLaunch, 20));
            let t = t + 2_000;
            for i in 0..19 {
                e.coop_now(&seats[0], CoopStageId::Vault, MASH_CONTROL, CoopValue::Bool(true), &ctx_at(&seats, t + i)).unwrap();
            }
            assert!(!coop_view(&e).1.advancing);
            assert_eq!(e.coop_now(&seats[0], CoopStageId::Vault, MASH_CONTROL, CoopValue::Bool(true), &ctx_at(&seats, t + 1_000)), Ok(Outcome::Changed));
            let (_, s) = coop_view(&e);
            assert!(s.vault_charged && s.advancing && !s.launched);
            assert_eq!(e.next_wake_ms(), Some(t + 2_200));
            assert_eq!(e.coop_now(&seats[0], CoopStageId::Vault, MASH_CONTROL, CoopValue::Bool(true), &ctx_at(&seats, t + 1_100)), Ok(Outcome::Unchanged));
            let armed = e.version();
            if force_first {
                // The GM's FORCE LAUNCH lands mid-beat: it launches now and the pending auto-launch is gone.
                let out = e.gm(&ShowGmCommand::ShowForceLaunch { expect_version: Some(armed) }, None, &ctx_at(&seats, t + 1_500));
                assert_eq!(out, Ok(Outcome::Changed));
                assert_eq!(e.next_wake_ms(), None);
            }
            assert_eq!(e.tick(Some(armed), &ctx_at(&seats, t + 2_200)), if force_first { Outcome::Unchanged } else { Outcome::Changed });
            let (step, s) = coop_view(&e);
            assert_eq!(step, ShowStep::Launched);
            assert!(s.launched && !s.launch_forced && !s.switchboard_forced && !s.advancing, "a charged vault is never 'forced'");
            assert_eq!(e.version(), armed + 1, "launched exactly once");
            assert_eq!(e.scores().get("ann"), Some(&points::TEAM));
            assert_eq!(e.tick(None, &ctx_at(&seats, 999_000)), Outcome::Unchanged);
            assert_eq!(e.gm(&ShowGmCommand::ShowForceLaunch { expect_version: None }, None, &ctx_at(&seats, 999_000)), Ok(Outcome::Unchanged));
            assert_eq!(e.scores().get("ann"), Some(&points::TEAM), "never double-launched or double-scored");
        }
    }

    #[test]
    fn d26_live_picks_only_while_a_hot_seat_vote_is_open() {
        let src = rich_source();
        let (a, b) = (seat("ann"), seat("bob"));
        let seats = [a.clone(), b.clone()];
        // Receipts and Freeze Frame: answers stay secret until the reveal.
        for phase in [ShowPhase::Act1Receipts, ShowPhase::Act2FreezeFrame] {
            let mut e = ShowEngine::with_seed(4);
            gm(&mut e, ShowGmCommand::ShowJumpAct { phase }, &src, &seats).unwrap();
            next(&mut e, &src, &seats);
            let rid = round_id(&e);
            let choice = e.public_snapshot().view.quiz().unwrap().prompt.clone().unwrap().choices[0].id.clone();
            e.submit_answer(&a, &rid, AnswerInput { choice_id: Some(choice), ..Default::default() }).unwrap();
            assert!(e.public_snapshot().live_picks.is_none(), "{phase:?}");
            assert!(!serde_json::to_string(&e.public_snapshot()).unwrap().contains("livePicks"));
        }
        let mut e = ShowEngine::with_seed(4);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        assert!(e.public_snapshot().live_picks.is_none(), "intro");
        next(&mut e, &src, &seats);
        assert_eq!(e.public_snapshot().live_picks, Some(BTreeMap::new()), "open vote, nobody picked yet");
        let rid = round_id(&e);
        let pick = |c: &str| AnswerInput { choice_id: Some(c.into()), ..Default::default() };
        assert_eq!(e.submit_answer(&a, &rid, pick("c0")), Ok(Outcome::Changed));
        assert_eq!(e.public_snapshot().live_picks.unwrap()["ann"], RevealSeatPick::Choice { choice_id: "c0".into() });
        // Changing a Hot Seat pick is public (the chibi re-routes), unlike a Receipts re-submit.
        assert_eq!(e.submit_answer(&a, &rid, pick("c1")), Ok(Outcome::Changed));
        assert_eq!(e.submit_answer(&a, &rid, pick("c1")), Ok(Outcome::Unchanged));
        assert_eq!(e.public_snapshot().live_picks.unwrap()["ann"], RevealSeatPick::Choice { choice_id: "c1".into() });
        let wire = snap(&e);
        assert_eq!(wire["livePicks"]["ann"], json!({"kind": "choice", "choiceId": "c1"}));
        next(&mut e, &src, &seats);
        assert!(e.public_snapshot().live_picks.is_none(), "the reveal's seatPicks take over");
    }

    // -----------------------------------------------------------------------
    // D-27: Who Wrote That?! and Survey Says!
    // -----------------------------------------------------------------------

    fn feud_bank() -> FeudBank {
        use crate::feud::{SurveySaysAnswer, SurveySaysRound, WhoWroteThatRound};
        let a = |label: &str, count: u32| SurveySaysAnswer { label: label.into(), count };
        FeudBank {
            survey_says: vec![SurveySaysRound {
                id: "ss-1".into(),
                prompt: "Name something you pack for a trip".into(),
                respondents: 9,
                answers: vec![a("Passport", 7), a("Socks", 2), a("Snacks", 1), a("Charger", 1), a("The dog", 1)],
            }],
            who_wrote_that: vec![WhoWroteThatRound {
                id: "wwt-1".into(),
                prompt: "If your refrigerator could talk…".into(),
                quote: "Close me. I am begging you.".into(),
                author_member_id: "cy".into(),
                decoy_member_ids: vec!["ann".into()],
            }],
        }
    }

    fn feud_source() -> DeckSource {
        DeckSource { members: members(), feud: feud_bank(), ..Default::default() }
    }

    fn open_prompt(e: &ShowEngine) -> ShowPrompt {
        e.public_snapshot().view.quiz().and_then(|q| q.prompt.clone()).unwrap()
    }

    fn reveal_data(e: &ShowEngine) -> RevealData {
        e.public_snapshot().view.quiz().and_then(|q| q.reveal_data.clone()).unwrap()
    }

    fn pick(e: &mut ShowEngine, s: &SeatRef, choice: &str) {
        let rid = round_id(e);
        e.submit_answer(s, &rid, AnswerInput { choice_id: Some(choice.into()), ..Default::default() }).unwrap();
    }

    #[test]
    fn d27_round_kind_wire_names() {
        assert_eq!(serde_json::to_value(RoundKind::WhoWroteThat).unwrap(), "who_wrote_that");
        assert_eq!(serde_json::to_value(RoundKind::SurveySays).unwrap(), "survey_says");
    }

    #[test]
    fn d27_who_wrote_that_is_spoiler_safe_scores_the_author_and_replays_as_v2() {
        let src = feud_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        next(&mut e, &src, &seats);
        let p = open_prompt(&e);
        assert_eq!(p.kind, RoundKind::WhoWroteThat);
        assert_eq!(p.quote.as_deref(), Some("Close me. I am begging you."));
        assert!(!p.allow_text);
        assert_eq!(p.choices.len(), 4, "author + 3 decoys");
        let ids: BTreeSet<&str> = p.choices.iter().filter_map(|c| c.member_id.as_deref()).collect();
        assert_eq!(ids.len(), 4);
        assert!(ids.contains("cy") && ids.contains("ann"), "author and the GM's decoy");
        let wire = serde_json::to_string(&e.public_snapshot()).unwrap();
        for leak in ["Written by", "correctChoiceId", "revealData", "author"] {
            assert!(!wire.contains(leak), "{leak} leaked: {wire}");
        }
        assert_eq!(e.public_snapshot().round_timer.unwrap().total_ms, TimerConfig::default().round_ms(false));
        let cy = p.choices.iter().find(|c| c.member_id.as_deref() == Some("cy")).unwrap().id.clone();
        assert_eq!(e.host_cues().correct_choice_id.as_deref(), Some(cy.as_str()), "the GM still gets the answer key");
        let wrong = p.choices.iter().find(|c| c.id != cy).unwrap().id.clone();
        pick(&mut e, &seats[1], &wrong);
        pick(&mut e, &seats[0], &cy);
        assert!(e.public_snapshot().live_picks.is_none(), "a scored secret-answer round never shows picks before the reveal");
        assert!(!serde_json::to_string(&e.public_snapshot()).unwrap().contains("livePicks"));
        next(&mut e, &src, &seats);
        let rd = reveal_data(&e);
        assert_eq!(rd.correct_choice_id.as_deref(), Some(cy.as_str()));
        assert_eq!(rd.note.as_deref(), Some("Written by CY"));
        assert_eq!(rd.winner_seat_ids, vec!["ann"]);
        assert_eq!(rd.points, BTreeMap::from([("ann".to_string(), points::CORRECT + points::FASTEST_BONUS)]));
        assert_eq!(rd.seat_picks.len(), 2);
        assert_eq!(rd.survey_counts, None);
        // The GM jumps back: the replay is `#v2` and scores nothing twice.
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        next(&mut e, &src, &seats);
        assert!(round_id(&e).ends_with("#v2"), "{}", round_id(&e));
        let cy = open_prompt(&e).choices.iter().find(|c| c.member_id.as_deref() == Some("cy")).unwrap().id.clone();
        pick(&mut e, &seats[0], &cy);
        next(&mut e, &src, &seats);
        let rd = reveal_data(&e);
        assert!(rd.already_scored && rd.points.is_empty());
    }

    #[test]
    fn d27_who_wrote_that_author_position_follows_the_secret_nonce() {
        let src = feud_source();
        let mut positions = BTreeSet::new();
        for seed in 0..24 {
            let mut e = ShowEngine::with_seed(seed);
            gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &[]).unwrap();
            next(&mut e, &src, &[]);
            let p = open_prompt(&e);
            positions.insert(p.choices.iter().position(|c| c.member_id.as_deref() == Some("cy")).unwrap());
        }
        assert!(positions.len() >= 3, "the author is not always the same button: {positions:?}");
        // An author who left the roster drops the round instead of leaking a stale id.
        let mut src = feud_source();
        src.members.retain(|(id, _)| id != "cy");
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        assert_eq!(open_prompt(&e).kind, RoundKind::SurveySays);
    }

    #[test]
    fn d27_survey_says_hides_counts_until_the_reveal() {
        let src = feud_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        for _ in 0..3 {
            next(&mut e, &src, &seats);
        }
        let p = open_prompt(&e);
        assert_eq!(p.kind, RoundKind::SurveySays);
        assert_eq!(p.title, "Name something you pack for a trip");
        let labels: BTreeSet<&str> = p.choices.iter().map(|c| c.label.as_str()).collect();
        assert_eq!(labels, BTreeSet::from(["Passport", "Socks", "Snacks", "Charger"]), "top 4 only");
        assert!(p.quote.is_none() && p.choices.iter().all(|c| c.member_id.is_none()));
        let wire = serde_json::to_string(&e.public_snapshot()).unwrap();
        for leak in ["surveyCounts", "surveyTotal", "of 9 said", "correctChoiceId", "surveyTally"] {
            assert!(!wire.contains(leak), "{leak} leaked: {wire}");
        }
        let passport = p.choices.iter().find(|c| c.label == "Passport").unwrap().id.clone();
        let socks = p.choices.iter().find(|c| c.label == "Socks").unwrap().id.clone();
        assert_eq!(e.host_cues().correct_choice_id.as_deref(), Some(passport.as_str()));
        pick(&mut e, &seats[0], &socks);
        pick(&mut e, &seats[1], &passport);
        next(&mut e, &src, &seats);
        let rd = reveal_data(&e);
        assert_eq!(rd.correct_choice_id.as_deref(), Some(passport.as_str()));
        assert_eq!(rd.majority_choice_ids, vec![passport.clone()]);
        let counts = rd.survey_counts.clone().unwrap();
        assert_eq!((counts[&passport], counts[&socks], counts.len()), (7, 2, 4));
        assert_eq!(rd.survey_total, Some(9));
        assert_eq!(rd.note.as_deref(), Some("7 of 9 said: Passport"));
        assert_eq!(rd.winner_seat_ids, vec!["bob"]);
        assert_eq!(rd.points, BTreeMap::from([("bob".to_string(), points::CORRECT + points::FASTEST_BONUS)]));
        assert_eq!(e.scores()["bob"], points::CORRECT + points::FASTEST_BONUS);
        let wire = serde_json::to_value(e.public_snapshot()).unwrap();
        assert_eq!(wire["revealData"]["surveyTotal"], 9);
        assert_eq!(wire["revealData"]["surveyCounts"][&passport], 7);
    }

    #[test]
    fn d27_feud_rounds_never_publish_live_picks_but_opinion_polls_still_do() {
        let mut src = feud_source();
        src.survey_questions = vec![
            SurveyQuestion { id: "q1".into(), kind: SurveyQuestionKind::Wyr, prompt: "A or B?".into(), choices: vec!["A".into(), "B".into()], allow_custom_answer: false },
            SurveyQuestion { id: "q2".into(), kind: SurveyQuestionKind::Scenario, prompt: "Zombies?".into(), choices: vec!["Run".into(), "Hide".into()], allow_custom_answer: true },
            SurveyQuestion { id: "q3".into(), kind: SurveyQuestionKind::MostLikely, prompt: "Most likely to nap?".into(), choices: vec![], allow_custom_answer: false },
        ];
        let seats = [seat("ann"), seat("bob")];
        let mut e = ShowEngine::with_seed(42);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        let mut seen = BTreeSet::new();
        for _ in 0..5 {
            next(&mut e, &src, &seats);
            let p = open_prompt(&e);
            let c0 = p.choices[0].id.clone();
            pick(&mut e, &seats[0], &c0);
            let live = e.public_snapshot().live_picks;
            let wire = serde_json::to_string(&e.public_snapshot()).unwrap();
            match p.kind {
                RoundKind::WhoWroteThat | RoundKind::SurveySays => {
                    assert!(live.is_none(), "{:?} leaked live picks", p.kind);
                    assert!(!wire.contains("livePicks"), "{:?}: {wire}", p.kind);
                }
                RoundKind::Wyr | RoundKind::Scenario | RoundKind::MostLikely => {
                    assert_eq!(live.unwrap()["ann"], RevealSeatPick::Choice { choice_id: c0 }, "{:?}", p.kind);
                }
                k => panic!("unexpected Hot Seat kind {k:?}"),
            }
            seen.insert(format!("{:?}", p.kind));
            next(&mut e, &src, &seats);
            assert!(e.public_snapshot().live_picks.is_none(), "reveal");
        }
        assert_eq!(seen.len(), 5, "every Hot Seat kind was exercised: {seen:?}");
    }

    #[test]
    fn d27_survey_says_all_in_auto_reveals() {
        let src = feud_source();
        let seats = [seat("ann"), seat("bob")];
        let cfg = TimerConfig::default();
        let at = |now: i64| ShowCtx { seats: &seats, now_ms: now, timers: cfg };
        let mut e = ShowEngine::with_seed(3);
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, Some(&src), &at(0)).unwrap();
        for _ in 0..3 {
            e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &at(0)).unwrap();
        }
        assert_eq!(open_prompt(&e).kind, RoundKind::SurveySays);
        let c0 = open_prompt(&e).choices[0].id.clone();
        pick(&mut e, &seats[0], &c0);
        pick(&mut e, &seats[1], &c0);
        assert_eq!(e.arm_all_in(&at(1_000)), Outcome::Changed);
        assert!(e.public_snapshot_at(1_000).round_timer.unwrap().all_in);
        assert_eq!(e.tick(None, &at(1_000 + cfg.all_in_delay_ms as i64)), Outcome::Changed);
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Reveal);
        assert_eq!(reveal_data(&e).survey_total, Some(9));
    }

    #[test]
    fn d27_feud_rounds_interleave_with_the_survey_deck() {
        let mut src = feud_source();
        src.survey_questions = vec![
            SurveyQuestion { id: "q1".into(), kind: SurveyQuestionKind::Wyr, prompt: "A or B?".into(), choices: vec!["A".into(), "B".into()], allow_custom_answer: false },
            SurveyQuestion { id: "q2".into(), kind: SurveyQuestionKind::Scenario, prompt: "Zombies?".into(), choices: vec!["Run".into(), "Hide".into()], allow_custom_answer: true },
            SurveyQuestion { id: "q3".into(), kind: SurveyQuestionKind::MostLikely, prompt: "Most likely to nap?".into(), choices: vec![], allow_custom_answer: false },
        ];
        let deck = ShowDeck::build(&src, 1, 42);
        let kinds: Vec<RoundKind> = deck.hot_seat.iter().map(|r| r.kind).collect();
        assert_eq!(kinds, [RoundKind::Wyr, RoundKind::WhoWroteThat, RoundKind::Scenario, RoundKind::SurveySays, RoundKind::MostLikely]);
        let ids: Vec<&str> = deck.hot_seat.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["r1-a3-0", "r1-a3-1", "r1-a3-2", "r1-a3-3", "r1-a3-4"]);
        // A full survey deck still leaves room for the imported rounds.
        src.survey_questions = (0..20)
            .map(|i| SurveyQuestion { id: format!("w{i}"), kind: SurveyQuestionKind::Wyr, prompt: format!("Q{i}?"), choices: vec!["A".into(), "B".into()], allow_custom_answer: false })
            .collect();
        let deck = ShowDeck::build(&src, 1, 42);
        assert_eq!(deck.hot_seat.len(), MAX_HOT_SEAT_ROUNDS);
        assert_eq!(deck.hot_seat.iter().filter(|r| matches!(r.kind, RoundKind::WhoWroteThat | RoundKind::SurveySays)).count(), 2);
    }

    #[test]
    fn d27_spice_picks_the_fallback_hot_seat_deck() {
        for (spice, preset) in [(SpiceLevel::Cozy, SurveyPresetId::Clean), (SpiceLevel::Unhinged, SurveyPresetId::Unhinged)] {
            let src = DeckSource { members: members(), spice, ..Default::default() };
            let deck = ShowDeck::build(&src, 1, 7);
            assert_eq!(deck.hot_seat[0].title, crate::survey::preset(preset)[0].prompt, "{spice:?}");
        }
    }

    #[test]
    fn d27_fix6_survey_says_survives_a_big_who_wrote_that_pool() {
        use crate::feud::WhoWroteThatRound;
        let mut src = feud_source();
        src.feud.who_wrote_that = (0..8)
            .map(|i| WhoWroteThatRound {
                id: format!("wwt-{i}"),
                prompt: "If your refrigerator could talk…".into(),
                quote: format!("Fictional fridge confession number {i}"),
                author_member_id: "cy".into(),
                decoy_member_ids: vec![],
            })
            .collect();
        assert_eq!(src.feud.survey_says.len(), 1);
        let deck = ShowDeck::build(&src, 1, 42);
        let count = |k: RoundKind| deck.hot_seat.iter().filter(|r| r.kind == k).count();
        assert_eq!(count(RoundKind::SurveySays), 1, "the lone Survey Says! round is kept");
        assert_eq!(count(RoundKind::WhoWroteThat), MAX_FEUD_HOT_SEAT_ROUNDS - 1);
        let kinds: Vec<RoundKind> = deck.hot_seat.iter().take(2).map(|r| r.kind).collect();
        assert_eq!(kinds, [RoundKind::WhoWroteThat, RoundKind::SurveySays], "interleaved, not appended");
    }

    #[test]
    fn d27_fix7_two_cluster_survey_says_pads_to_four_choices_and_the_real_top_still_scores() {
        let a = |label: &str, count: u32| crate::feud::SurveySaysAnswer { label: label.into(), count };
        for spice in [SpiceLevel::Cozy, SpiceLevel::Unhinged] {
            let mut src = feud_source();
            src.spice = spice;
            src.feud.who_wrote_that.clear();
            src.feud.survey_says[0].answers = vec![a("Passport", 5), a("Socks", 2)];
            src.feud.survey_says[0].respondents = 6;
            let seats = [seat("ann"), seat("bob")];
            let mut e = ShowEngine::with_seed(9);
            gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
            next(&mut e, &src, &seats);
            let p = open_prompt(&e);
            assert_eq!(p.kind, RoundKind::SurveySays);
            let labels: BTreeSet<String> = p.choices.iter().map(|c| c.label.to_lowercase()).collect();
            assert_eq!((p.choices.len(), labels.len()), (4, 4), "{spice:?}: 4 distinct buttons: {labels:?}");
            assert!(labels.contains("passport") && labels.contains("socks"));
            let decoys = survey_says_decoys(spice);
            assert!(p.choices.iter().filter(|c| c.label != "Passport" && c.label != "Socks").all(|c| decoys.contains(&c.label.as_str())));
            let passport = p.choices.iter().find(|c| c.label == "Passport").unwrap().id.clone();
            let decoy = p.choices.iter().find(|c| c.label != "Passport" && c.label != "Socks").unwrap().id.clone();
            pick(&mut e, &seats[0], &passport);
            pick(&mut e, &seats[1], &decoy);
            next(&mut e, &src, &seats);
            let rd = reveal_data(&e);
            assert_eq!(rd.correct_choice_id.as_deref(), Some(passport.as_str()));
            assert_eq!(rd.winner_seat_ids, vec!["ann"]);
            let counts = rd.survey_counts.clone().unwrap();
            assert_eq!(counts.len(), 4);
            assert_eq!(counts.values().sum::<u32>(), 7, "decoys add 0 votes");
            assert_eq!((counts[&passport], counts[&decoy]), (5, 0));
            assert_eq!(rd.survey_total, Some(6));
        }
    }

    // -----------------------------------------------------------------------
    // PR #61 Codex correctness review fixes (each test failed on 50c8af5)
    // -----------------------------------------------------------------------

    /// Fix 1 (P1): an order that falls due at the same instant as a gadget
    /// input is settled first, so the tank ends the same whether the waker or
    /// the input reached the engine first (the 3% miss floors at 0 before the
    /// done order adds its share).
    #[test]
    fn d30_fix1_expiries_settle_before_input_so_fuel_never_depends_on_arrival_order() {
        let src = rich_source();
        let (a, b, c) = (seat("ann"), seat("bob"), seat("cy"));
        let two = [a.clone(), b.clone()];
        let three = [a, b, c];
        let mut e = d30_mission(&src, &two, 11);
        e.tick(None, &ctx_at(&two, ORDERS_WARMUP_MS));
        let deadline = ORDERS_WARMUP_MS + 12_000;
        assert!(mission(&e).orders.len() == 2 && mission(&e).orders.iter().all(|o| o.deadline_ms == deadline));
        e.tick(None, &ctx_at(&three, 2_000));
        e.tick(None, &ctx_at(&three, 2_000 + ORDER_GAP_MS));
        let cys = mission(&e).orders.iter().find(|o| o.shown_to == "cy").expect("Cy holds one").clone();
        assert!(cys.deadline_ms > deadline);
        assert_eq!(coop_view(&e).1.fuel, 0);
        let value = right_input(mission(&e), &cys);
        let owner = three.iter().find(|s| s.id == cys.owner).expect("owner").clone();
        let mut tick_first = e.clone();
        tick_first.tick(None, &ctx_at(&three, deadline));
        tick_first.coop_now(&owner, CoopStageId::Switchboard, &cys.gadget, value, &ctx_at(&three, deadline)).unwrap();
        e.coop_now(&owner, CoopStageId::Switchboard, &cys.gadget, value, &ctx_at(&three, deadline)).unwrap();
        let (t, i) = (coop_view(&tick_first).1, coop_view(&e).1);
        assert_eq!((t.fuel, t.orders_done, t.orders_missed), (14, 1, 2), "waker first");
        assert_eq!((i.fuel, i.orders_done, i.orders_missed), (14, 1, 2), "input first: same tank");
        assert_eq!(mission(&e).fuel_milli, mission(&tick_first).fuel_milli);
    }

    /// Fix 2 (P1): a solo order (shown on its owner's own phone) moves to the
    /// second phone the moment one connects; it keeps its id and clock, and
    /// the owner never sees its own order text again.
    #[test]
    fn d30_fix2_a_solo_order_moves_off_its_owner_once_a_second_phone_connects() {
        let src = rich_source();
        let (a, b) = (seat("ann"), seat("bob"));
        let solo = [a.clone()];
        let both = [a, b];
        let mut e = d30_mission(&src, &solo, 4);
        e.tick(None, &ctx_at(&solo, ORDERS_WARMUP_MS));
        let o = mission(&e).orders[0].clone();
        assert_eq!((o.owner.as_str(), o.shown_to.as_str()), ("ann", "ann"));
        assert_eq!(e.seats_changed(&ctx_at(&both, 2_000)), Outcome::Changed);
        assert!(mission(&e).orders.iter().all(|x| x.owner != x.shown_to), "{:?}", mission(&e).orders);
        let moved = mission(&e).orders.iter().find(|x| x.id == o.id).expect("kept, not dropped");
        assert_eq!((moved.shown_to.as_str(), moved.deadline_ms), ("bob", o.deadline_ms));
        assert_eq!(mission(&e).missed, 0);
        let ShowView::Act4Save2026(v) = e.seat_snapshot_at("ann", 2_000).view else { panic!("Act 4") };
        assert!(v.coop_state.orders.iter().filter(|x| x.owner_seat_id == "ann").all(|x| x.text.is_none() && x.want.is_none()), "{:?}", v.coop_state.orders);
        // The same holds on the clock's own path (a tick with the new seats).
        let mut e2 = d30_mission(&src, &solo, 4);
        e2.tick(None, &ctx_at(&solo, ORDERS_WARMUP_MS));
        e2.tick(None, &ctx_at(&both, 2_000));
        assert!(mission(&e2).orders.iter().all(|x| x.owner != x.shown_to));
    }

    /// Fix 3 (P2): GM cues name who holds an order, never what it says (the
    /// GM's phone or a reconnecting `/ws/gm` is no place for the answer).
    #[test]
    fn d30_fix3_gm_cues_name_the_holders_never_the_order_text() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = d30_mission(&src, &seats, 3);
        e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
        let m = mission(&e).clone();
        let cues = e.host_cues();
        let json = serde_json::to_string(&cues).unwrap().to_uppercase();
        for o in &m.orders {
            assert!(!json.contains(&o.text.to_uppercase()), "cues leak {}", o.text);
            let label = m.gadgets.iter().find(|g| g.id == o.gadget).unwrap().label.to_uppercase();
            assert!(!json.contains(&label), "cues name the wanted gadget {label}");
        }
        let note = cues.note.expect("a note");
        assert!(note.contains("ANN") && note.contains("BOB"), "{note}");
    }

    /// Fix 4 (P2): a Mission Control frame still queued for a phone after the
    /// GM skipped to the vault is cut down to that phone's own share.
    #[test]
    fn d30_fix4_a_stale_mission_frame_is_cut_to_the_phone_after_a_skip() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = d30_mission(&src, &seats, 6);
        e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
        let stale = e.public_snapshot_at(ORDERS_WARMUP_MS + 100);
        let first = mission(&e).orders[0].clone();
        let viewer = seats.iter().find(|s| s.id != first.owner && s.id != first.shown_to).unwrap().id.clone();
        e.gm(&ShowGmCommand::ShowForceLaunch { expect_version: None }, Some(&src), &ctx_at(&seats, ORDERS_WARMUP_MS + 200)).unwrap();
        assert_eq!(coop_view(&e).0, ShowStep::Stage2VaultLaunch);
        let mut frame = stale;
        e.personalize(&mut frame, &viewer, ORDERS_WARMUP_MS + 300);
        let ShowView::Act4Save2026(v) = frame.view else { panic!("Act 4") };
        assert!(v.coop_state.gadgets.iter().all(|g| g.seat_id == viewer));
        assert!(
            v.coop_state.orders.iter().all(|o| o.owner_seat_id == viewer || o.shown_to_seat_id == viewer),
            "{viewer} sees others' orders: {:?}",
            v.coop_state.orders
        );
        assert!(v.coop_state.orders.iter().all(|o| o.text.is_none() && o.want.is_none()));
    }

    /// Fix 5 (P2): only whole, in-range numbers work a numeric gadget and only
    /// `true` works a lever/button; anything else is refused and changes nothing.
    #[test]
    fn d30_fix5_only_whole_in_range_gadget_values_count() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = d30_mission(&src, &seats, 1);
        e.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
        let n = CoopValue::Number;
        let cases: [(GadgetKind, Vec<CoopValue>); 6] = [
            (GadgetKind::Dial, vec![n(-0.25), n(0.4), n(9.6), n(10.4), n(11.0), n(-1.0), n(3.5), n(f64::NAN), n(f64::INFINITY), CoopValue::Bool(true)]),
            (GadgetKind::Squeeze, vec![n(3.9), n(0.0), n(0.5), n(100.0), n(-1.0), n(f64::NAN), CoopValue::Bool(true)]),
            (GadgetKind::Crank, vec![n(1.5), n(-1.0), n(100.0), n(f64::NAN), n(f64::NEG_INFINITY), CoopValue::Bool(true)]),
            (GadgetKind::Wire, vec![n(0.5), n(-1.0), n(3.0), n(f64::NAN), CoopValue::Bool(true)]),
            (GadgetKind::Lever, vec![n(1.0), n(0.0), CoopValue::Bool(false)]),
            (GadgetKind::BigButton, vec![n(1.0), n(f64::NAN), CoopValue::Bool(false)]),
        ];
        for (kind, bad) in cases {
            let g = mission(&e).gadgets.iter().find(|g| g.kind == kind).unwrap_or_else(|| panic!("a {kind:?}")).clone();
            let owner = seats.iter().find(|s| s.id == g.seat).unwrap().clone();
            for v in bad {
                let before = mission(&e).clone();
                let got = e.coop_now(&owner, CoopStageId::Switchboard, &g.id, v, &ctx_at(&seats, ORDERS_WARMUP_MS + 10));
                assert!(matches!(got, Err(ShowError::InvalidInput(_))), "{kind:?} {v:?} -> {got:?}");
                assert_eq!(mission(&e), &before, "{kind:?} {v:?} changed the mission");
            }
        }
        // Whole in-range values still work.
        let dial = mission(&e).gadgets.iter().find(|g| g.kind == GadgetKind::Dial).unwrap().clone();
        let owner = seats.iter().find(|s| s.id == dial.seat).unwrap().clone();
        for v in [0.0, 10.0, 7.0] {
            assert!(e.coop_now(&owner, CoopStageId::Switchboard, &dial.id, n(v), &ctx_at(&seats, ORDERS_WARMUP_MS + 20)).is_ok(), "dial {v}");
        }
    }

    // -----------------------------------------------------------------------
    // PR #61 correctness review @1dade58 (each test failed on 1dade58)
    // -----------------------------------------------------------------------

    /// Review P1: an input can only complete an order that was already open
    /// when the input reached the engine, i.e. one an earlier tick, seat
    /// change or input dealt and broadcast. An input landing exactly on the
    /// warm-up boundary deals the first orders (the sweep the clock would have
    /// run) but cannot complete one of them in the same call: nobody could
    /// have read or shouted it yet.
    #[test]
    fn d30_review_p1_an_input_never_completes_an_order_dealt_in_the_same_call() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let mut checked = 0;
        for seed in 0..16 {
            let fresh = d30_mission(&src, &seats, seed);
            let mut dealt = fresh.clone();
            dealt.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
            for o in mission(&dealt).orders.clone() {
                let owner = seats.iter().find(|s| s.id == o.owner).unwrap();
                let value = right_input(mission(&dealt), &o);
                // Input first, at the boundary: the order is dealt, not done.
                let mut e = fresh.clone();
                assert_eq!(e.coop_now(owner, CoopStageId::Switchboard, &o.gadget, value, &ctx_at(&seats, ORDERS_WARMUP_MS)), Ok(Outcome::Changed), "seed {seed}: the sweep deals");
                let (_, s) = coop_view(&e);
                assert_eq!((s.fuel, s.orders_done, s.orders_missed), (0, 0, 0), "seed {seed}: {} done before anyone saw it", o.id);
                assert!(mission(&e).orders.iter().any(|x| x.id == o.id && x.deadline_ms == o.deadline_ms), "seed {seed}: {} stays open", o.id);
                // Once dealt by an earlier call (and so broadcast), the right move counts. (The order is
                // dealt AFTER the input, so a dial order asks against where that input left the knob.)
                let open = mission(&e).orders.iter().find(|x| x.id == o.id).unwrap().clone();
                let value = right_input(mission(&e), &open);
                assert_eq!(e.coop_now(owner, CoopStageId::Switchboard, &o.gadget, value, &ctx_at(&seats, ORDERS_WARMUP_MS)), Ok(Outcome::Changed));
                assert_eq!(coop_view(&e).1.orders_done, 1, "seed {seed}: {}", o.id);
                checked += 1;
            }
        }
        assert_eq!(checked, 32);
        // The reviewer's case: seed 1, `g1 = true` right on the boundary.
        let mut e = d30_mission(&src, &seats, 1);
        let g1 = mission(&e).gadgets.iter().find(|g| g.id == "g1").unwrap().clone();
        let owner = seats.iter().find(|s| s.id == g1.seat).unwrap();
        let _ = e.coop_now(owner, CoopStageId::Switchboard, "g1", CoopValue::Bool(true), &ctx_at(&seats, ORDERS_WARMUP_MS));
        assert_eq!((coop_view(&e).1.fuel, coop_view(&e).1.orders_done), (0, 0));
    }

    /// Holistic review P3-1: an input is applied before the call deals new
    /// orders (expire -> apply -> deal), so a dial order dealt in the same
    /// call as a dial move asks for somewhere the knob is NOT already pointing
    /// (on the old reconcile -> apply order it could ask for exactly the value
    /// the move had just set, so the order sat there already "done").
    #[test]
    fn d30_review_p3_a_dial_order_dealt_with_a_dial_move_never_asks_for_where_it_points() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let mut checked = 0;
        for seed in 0..64 {
            let fresh = d30_mission(&src, &seats, seed);
            let mut dealt = fresh.clone();
            dealt.tick(None, &ctx_at(&seats, ORDERS_WARMUP_MS));
            for o in mission(&dealt).orders.iter().filter(|o| o.want.kind == GadgetKind::Dial) {
                let owner = seats.iter().find(|s| s.id == o.owner).unwrap();
                let mut e = fresh.clone();
                e.coop_now(owner, CoopStageId::Switchboard, &o.gadget, right_input(mission(&dealt), o), &ctx_at(&seats, ORDERS_WARMUP_MS)).unwrap();
                let m = mission(&e);
                let knob = m.gadgets.iter().find(|g| g.id == o.gadget).unwrap().dial;
                for open in m.orders.iter().filter(|x| x.gadget == o.gadget) {
                    assert_ne!(open.want.value, Some(knob), "seed {seed}: {} asks for where the knob already is", open.id);
                    checked += 1;
                }
            }
        }
        assert!(checked > 0, "no seed dealt a dial order at the boundary");
    }

    /// Review P2: orders already due when a phone leaves are misses, whether
    /// the clock's tick or the leave reaches the engine first.
    #[test]
    fn d30_review_p2_a_leave_never_erases_expired_misses() {
        let src = rich_source();
        let both = [seat("ann"), seat("bob")];
        let alone = [seat("ann")];
        let mut e = d30_mission(&src, &both, 5);
        e.tick(None, &ctx_at(&both, ORDERS_WARMUP_MS));
        let due = ORDERS_WARMUP_MS + 12_000;
        assert!(mission(&e).orders.len() == 2 && mission(&e).orders.iter().all(|o| o.deadline_ms == due));
        let mut tick_first = e.clone();
        tick_first.tick(None, &ctx_at(&both, due));
        tick_first.seats_changed(&ctx_at(&alone, due));
        let mut leave_first = e.clone();
        assert_eq!(leave_first.seats_changed(&ctx_at(&alone, due)), Outcome::Changed);
        leave_first.tick(None, &ctx_at(&alone, due));
        let mut leave_by_tick = e;
        leave_by_tick.tick(None, &ctx_at(&alone, due));
        for (how, e) in [("tick then leave", &tick_first), ("leave then tick", &leave_first), ("leave seen by the tick", &leave_by_tick)] {
            let (_, s) = coop_view(e);
            assert_eq!((s.fuel, s.orders_done, s.orders_missed), (0, 0, 2), "{how}");
            assert_eq!(s.recent_orders.iter().filter(|r| !r.done).count(), 2, "{how}");
        }
        assert_eq!(mission(&tick_first).fuel_milli, mission(&leave_first).fuel_milli);
    }

    /// PR #61 re-check 4 P3: when every one of a full room's orders expires in
    /// the same tick, the next frame still lists all of them, so every holder
    /// and owner gets its FIZZLED… flash (the old fixed 6 left most phones
    /// silent). The list stays bounded by the phones in play.
    #[test]
    fn d30_recheck4_a_whole_wave_of_misses_reaches_every_phone() {
        let src = rich_source();
        let room: Vec<SeatRef> = (0..28).map(|i| seat(&format!("s{i}"))).collect();
        let mut e = d30_mission(&src, &room, 9);
        e.tick(None, &ctx_at(&room, ORDERS_WARMUP_MS));
        let wave: Vec<String> = mission(&e).orders.iter().map(|o| o.id.clone()).collect();
        assert_eq!(wave.len(), 28, "every phone holds an order");
        let due = mission(&e).orders.iter().map(|o| o.deadline_ms).max().unwrap();
        e.tick(None, &ctx_at(&room, due));
        let (_, s) = coop_view(&e);
        assert_eq!(s.orders_missed, 28);
        for id in &wave {
            assert!(s.recent_orders.iter().any(|r| &r.id == id && !r.done), "{id} missing from recentOrders");
        }
        for p in &room {
            assert!(s.recent_orders.iter().any(|r| r.shown_to_seat_id == p.id), "{} gets no flash", p.id);
        }
        // Later finishes keep it bounded by the room, not by the stage's length.
        for k in 1..=3 {
            let next = mission(&e).wake_at().unwrap();
            e.tick(None, &ctx_at(&room, next.max(due + 12_000 * k)));
            assert!(coop_view(&e).1.recent_orders.len() <= 28);
        }
    }

    /// PR #61 re-check 5 P3: a guest who keeps reconnecting comes back as a
    /// new guest seat each time, and the gadgets of every departed seat stay
    /// behind. `recentOrders` is capped by the phones actually in play, so one
    /// stable phone and one guest reconnecting over and over stay at 6.
    #[test]
    fn d30_recheck5_guest_reconnects_never_grow_recent_orders() {
        let src = rich_source();
        let ann = seat("ann");
        let mut e = d30_mission(&src, &[ann.clone(), seat("guest0")], 3);
        let mut t = ORDERS_WARMUP_MS;
        for k in 0..12 {
            let room = [ann.clone(), seat(&format!("guest{k}"))];
            e.seats_changed(&ctx_at(&room, t));
            // Sit out a whole order or two: every one of them is a miss.
            let until = t + 16_000;
            while t < until {
                t = mission(&e).wake_at().unwrap().clamp(t + 1, until);
                e.tick(None, &ctx_at(&room, t));
                let (_, s) = coop_view(&e);
                assert!(s.recent_orders.len() <= RECENT_ORDERS, "guest{k} at {t}: {} recent orders", s.recent_orders.len());
            }
        }
        let (_, s) = coop_view(&e);
        assert!(s.orders_missed > 12, "{} misses", s.orders_missed);
        assert_eq!(s.recent_orders.len(), RECENT_ORDERS);
        assert!(mission(&e).gadgets.iter().map(|g| g.seat.as_str()).collect::<BTreeSet<_>>().len() > RECENT_ORDERS, "departed seats keep gadgets");
    }

    /// Review P2, pinned per the contract ("the owner's open orders are
    /// reassigned or cancelled within one tick"; only an expiry is a miss):
    /// a phone that drops and comes back before the deadline has its open
    /// orders called off with no penalty, and fresh ones are dealt. The solo
    /// hand-off (same id and clock) is unaffected.
    #[test]
    fn d30_review_p2_a_quick_reconnect_cancels_open_orders_without_a_miss() {
        let src = rich_source();
        let both = [seat("ann"), seat("bob")];
        let alone = [seat("ann")];
        let mut e = d30_mission(&src, &both, 5);
        e.tick(None, &ctx_at(&both, ORDERS_WARMUP_MS));
        let first: Vec<String> = mission(&e).orders.iter().map(|o| o.id.clone()).collect();
        assert_eq!(first.len(), 2);
        assert_eq!(e.seats_changed(&ctx_at(&alone, 2_000)), Outcome::Changed);
        assert_eq!(e.seats_changed(&ctx_at(&both, 4_000)), Outcome::Changed);
        e.tick(None, &ctx_at(&both, 4_000 + ORDER_GAP_MS));
        let m = mission(&e);
        assert!(m.orders.iter().all(|o| !first.contains(&o.id)), "both orders involved Bob: called off, {:?}", m.orders);
        assert!(m.orders.iter().all(|o| o.owner != o.shown_to), "{:?}", m.orders);
        assert_eq!(m.orders.len(), 2, "both phones hold a fresh order");
        let (_, s) = coop_view(&e);
        assert_eq!((s.fuel, s.orders_done, s.orders_missed), (0, 0, 0), "a cancel is never a miss");
        assert!(s.recent_orders.is_empty(), "called-off orders never show as misses");
    }
    /// PR #61 re-check 6 P2: a move only ever completes the order it was made
    /// for. The reviewer's two-phone case, seed 89: Bob holds Ann's squeeze
    /// order `o2` and drops while Ann's total of 3 for it is still on the
    /// wire; the leave calls `o2` off and deals Ann's gadget a fresh order
    /// wanting the same 3. That total arrives a millisecond later naming `o2`:
    /// stale, so it completes nothing and costs nothing. The same total for
    /// the live order counts.
    #[test]
    fn d30_recheck6_a_stale_total_never_scores_the_gadgets_next_order() {
        let src = rich_source();
        let both = [seat("ann"), seat("bob")];
        let alone = [seat("ann")];
        let mut e = d30_mission(&src, &both, 89);
        e.tick(None, &ctx_at(&both, ORDERS_WARMUP_MS));
        let o2 = mission(&e).orders.iter().find(|o| o.id == "o2").expect("o2 dealt").clone();
        assert_eq!((o2.want.kind, o2.owner.as_str(), o2.shown_to.as_str()), (GadgetKind::Squeeze, "ann", "bob"), "{o2:?}");
        let total = right_input(mission(&e), &o2);
        let left = ORDERS_WARMUP_MS + 2_000;
        assert_eq!(e.seats_changed(&ctx_at(&alone, left)), Outcome::Changed);
        let o3 = mission(&e).orders.iter().find(|o| o.gadget == o2.gadget).expect("the leave deals Ann's gadget a new order").clone();
        assert_ne!(o3.id, o2.id);
        assert_eq!(right_input(mission(&e), &o3), total, "the reviewer's case: the stale total is exactly right for {}", o3.id);
        let visit = Some(mission(&e).visit);
        let stale = e.coop_input(&alone[0], CoopStageId::Switchboard, &o2.gadget, total, visit, Some(&o2.id), None, &ctx_at(&alone, left + 1));
        assert_eq!(stale, Ok(Outcome::Unchanged), "a stale total is dropped quietly");
        let (_, s) = coop_view(&e);
        assert_eq!((s.fuel, s.orders_done, s.orders_missed), (0, 0, 0), "o2's total scored {}", o3.id);
        assert!(mission(&e).orders.iter().any(|o| o.id == o3.id && o.deadline_ms == o3.deadline_ms), "{} stays open", o3.id);
        // No order named (none was showing) completes nothing either.
        assert_eq!(e.coop_input(&alone[0], CoopStageId::Switchboard, &o2.gadget, total, visit, None, None, &ctx_at(&alone, left + 2)), Ok(Outcome::Unchanged));
        assert_eq!(coop_view(&e).1.orders_done, 0);
        // Another live order's id on this gadget's move: nothing.
        if let Some(other) = mission(&e).orders.iter().find(|o| o.gadget != o2.gadget).cloned() {
            assert_eq!(e.coop_input(&alone[0], CoopStageId::Switchboard, &o2.gadget, total, visit, Some(&other.id), None, &ctx_at(&alone, left + 3)), Ok(Outcome::Unchanged));
            assert_eq!(coop_view(&e).1.orders_done, 0);
        }
        // The same total made for the live order counts.
        assert_eq!(e.coop_input(&alone[0], CoopStageId::Switchboard, &o2.gadget, total, visit, Some(&o3.id), None, &ctx_at(&alone, left + 4)), Ok(Outcome::Changed));
        assert_eq!(coop_view(&e).1.orders_done, 1);
    }

    /// PR #61 re-check 6 P2, every gadget kind: a right move named for an
    /// order that has ended never completes the order that replaced it.
    #[test]
    fn d30_recheck6_no_gadget_kind_scores_a_replacement_order() {
        let src = rich_source();
        let both = [seat("ann"), seat("bob")];
        let mut kinds = BTreeSet::new();
        for seed in 0..200 {
            let mut e = d30_mission(&src, &both, seed);
            e.tick(None, &ctx_at(&both, ORDERS_WARMUP_MS));
            for o in mission(&e).orders.clone() {
                let holder_left: Vec<SeatRef> = both.iter().filter(|s| s.id != o.shown_to).cloned().collect();
                if holder_left.is_empty() || o.owner == o.shown_to {
                    continue;
                }
                let mut f = e.clone();
                let at = ORDERS_WARMUP_MS + 2_000;
                f.seats_changed(&ctx_at(&holder_left, at));
                let Some(next) = mission(&f).orders.iter().find(|x| x.gadget == o.gadget && x.id != o.id).cloned() else { continue };
                let owner = holder_left.iter().find(|s| s.id == o.owner).unwrap();
                let value = right_input(mission(&f), &next);
                let visit = Some(mission(&f).visit);
                let before = coop_view(&f).1.orders_done;
                let _ = f.coop_input(owner, CoopStageId::Switchboard, &o.gadget, value, visit, Some(&o.id), None, &ctx_at(&holder_left, at + 1));
                assert_eq!(coop_view(&f).1.orders_done, before, "seed {seed}: a move for {} completed {}", o.id, next.id);
                kinds.insert(o.want.kind);
            }
        }
        assert!(kinds.len() >= 4, "only covered {kinds:?}");
    }

    /// PR #61 re-check P2: `missionVisit` names one Mission Control visit.
    /// It survives a GM toggle that bumps `version` mid-stage (same orders,
    /// same deadlines) and changes, never repeating, when the stage reopens.
    #[test]
    fn d30_recheck_the_mission_visit_changes_only_when_mission_control_opens() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let timers = TimerConfig { auto_advance_ms: 7_000, ..ctx_at(&seats, 0).timers };
        let at = |now: i64| ShowCtx { seats: &seats, now_ms: now, timers };
        let mut e = d30_mission(&src, &seats, 3);
        let opened = coop_view(&e).1.mission_visit;
        assert!(opened > 0, "named when it opens");
        let opened_at = e.version();
        e.tick(None, &at(ORDERS_WARMUP_MS));
        let orders = mission(&e).orders.clone();
        assert_eq!(e.gm(&ShowGmCommand::ShowSetAutoAdvance { enabled: false }, Some(&src), &at(ORDERS_WARMUP_MS + 10)), Ok(Outcome::Changed));
        assert_eq!(e.version(), opened_at + 1, "the toggle bumps the version");
        assert_eq!(coop_view(&e).1.mission_visit, opened, "but it is still the same visit");
        assert_eq!(mission(&e).orders, orders, "with the same orders and deadlines");
        // Skip to the vault, jump back into Act 4 and reopen Mission Control.
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &at(2_000)).unwrap();
        assert_eq!(coop_view(&e).0, ShowStep::Stage2VaultLaunch);
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, Some(&src), &at(2_100)).unwrap();
        assert_eq!(coop_view(&e).1.mission_visit, 0, "not opened yet");
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &at(2_200)).unwrap();
        let (step, again) = coop_view(&e);
        assert_eq!(step, ShowStep::Stage1Switchboard);
        assert!(again.mission_visit > opened, "a reopened stage is a new visit");
    }

    /// PR #61 re-check 3 P2: one phone, seed 0: both visits deal `o1` on the
    /// big button `g1`. A `true` sent in the first visit and delivered after
    /// the second visit dealt must not complete the second visit's `o1`.
    #[test]
    fn d30_recheck3_a_delayed_input_never_completes_an_order_in_a_later_visit() {
        let src = rich_source();
        let alone = [seat("ann")];
        let mut e = d30_mission(&src, &alone, 0);
        e.tick(None, &ctx_at(&alone, ORDERS_WARMUP_MS));
        let first = mission(&e).visit;
        let o1 = mission(&e).orders.iter().find(|o| o.id == "o1").expect("o1 dealt").clone();
        let value = right_input(mission(&e), &o1);
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx_at(&alone, 2_000)).unwrap();
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, Some(&src), &ctx_at(&alone, 2_100)).unwrap();
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx_at(&alone, 2_200)).unwrap();
        let now = 2_200 + ORDERS_WARMUP_MS;
        e.tick(None, &ctx_at(&alone, now));
        let second = mission(&e).visit;
        assert_ne!(first, second);
        let again = mission(&e).orders.iter().find(|o| o.id == "o1").expect("o1 dealt again").clone();
        assert_eq!((again.gadget.as_str(), right_input(mission(&e), &again)), (o1.gadget.as_str(), value), "the reviewer's case: same id, gadget and move");
        // The late press from the first visit: refused, nothing done.
        assert_eq!(e.coop_input(&alone[0], CoopStageId::Switchboard, &o1.gadget, value, Some(first), Some("o1"), None, &ctx_at(&alone, now + 10)), Err(ShowError::StaleRound));
        assert_eq!(e.coop_input(&alone[0], CoopStageId::Switchboard, &o1.gadget, value, None, Some("o1"), None, &ctx_at(&alone, now + 10)), Err(ShowError::InvalidInput("Send the missionVisit you saw")));
        let (_, s) = coop_view(&e);
        assert_eq!((s.fuel, s.orders_done, s.orders_missed), (0, 0, 0), "a stale press completed visit {second}'s o1");
        assert!(mission(&e).orders.iter().any(|o| o.id == "o1" && o.deadline_ms == again.deadline_ms));
        // The same press made in this visit counts.
        assert_eq!(e.coop_input(&alone[0], CoopStageId::Switchboard, &o1.gadget, value, Some(second), Some("o1"), None, &ctx_at(&alone, now + 20)), Ok(Outcome::Changed));
        assert_eq!(coop_view(&e).1.orders_done, 1);
    }

    /// PR #61 re-check 3 P2: `missionVisit` never repeats across a restart.
    /// A restarted server is a fresh engine whose `version` starts over, so
    /// the same GM clicks used to name the new visit exactly like the old one.
    #[test]
    fn d30_recheck3_the_mission_visit_never_repeats_across_a_restart() {
        let src = rich_source();
        let seats = [seat("ann")];
        let open_at = |now: i64| {
            let mut e = ShowEngine::with_seed(7);
            e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, Some(&src), &ctx_at(&seats, now)).unwrap();
            e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx_at(&seats, now)).unwrap();
            (e.version(), coop_view(&e).1.mission_visit)
        };
        let boot1 = open_at(1_764_000_000_000);
        let boot2 = open_at(1_764_000_009_000);
        assert_eq!(boot1.0, boot2.0, "same clicks, same version");
        assert!(boot2.1 > boot1.1, "a restarted server reused missionVisit {}", boot1.1);
        // Within one run, back-to-back opens in the same millisecond still differ.
        let mut e = ShowEngine::with_seed(7);
        let mut seen = BTreeSet::new();
        for _ in 0..3 {
            e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, Some(&src), &ctx_at(&seats, 50)).unwrap();
            e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx_at(&seats, 50)).unwrap();
            assert!(seen.insert(coop_view(&e).1.mission_visit), "repeated {:?}", seen);
        }
    }

    /// PR #61 re-check P2: a Mission Control frame queued in one visit and
    /// written after the GM left and reopened the stage keeps its own visit's
    /// (redacted) share; it never carries the new visit's private orders
    /// under its old `version`/`missionVisit`.
    #[test]
    fn d30_recheck_a_frame_queued_in_one_visit_never_carries_the_next_visits_orders() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = d30_mission(&src, &seats, 3);
        let first = e.version();
        let first_visit = coop_view(&e).1.mission_visit;
        let queued = e.public_snapshot_at(100);
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx_at(&seats, 200)).unwrap();
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, Some(&src), &ctx_at(&seats, 300)).unwrap();
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx_at(&seats, 300)).unwrap();
        let second = e.version();
        assert_ne!(first, second);
        let now = 300 + ORDERS_WARMUP_MS;
        assert_eq!(e.tick(None, &ctx_at(&seats, now)), Outcome::Changed, "the new visit deals its first wave");
        assert_eq!(mission(&e).orders.len(), 2);
        for s in &seats {
            let mut frame = queued.clone();
            e.personalize(&mut frame, &s.id, now + 10);
            assert_eq!(frame.version, first, "{}", s.id);
            let ShowView::Act4Save2026(v) = frame.view else { panic!("Act 4") };
            assert_eq!(v.coop_state.mission_visit, first_visit, "{}", s.id);
            assert!(v.coop_state.orders.is_empty(), "{}: visit {first}'s frame carries visit {second}'s orders: {:?}", s.id, v.coop_state.orders);
            assert!(v.coop_state.gadgets.is_empty(), "{}: the new visit's gadgets in an old frame", s.id);
            // A frame of the live visit still gets this phone's own share.
            let mut live = e.public_snapshot_at(now + 10);
            e.personalize(&mut live, &s.id, now + 10);
            assert_eq!(live, e.seat_snapshot_at(&s.id, now + 10));
        }
    }
}
