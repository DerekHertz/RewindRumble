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
    SurveyAnswer, SurveyPresetId, SurveyQuestion, SurveyQuestionKind, ToyHatId,
};

/// Optional Goal Bingo cards in the data dir (written by GM Studio's bingo editor).
pub const BINGO_FILE: &str = "bingo.json";
pub const MAX_TEXT_ANSWER_CHARS: usize = 140;
const MAX_RECEIPTS_ROUNDS: usize = 8;
const MAX_FREEZE_ROUNDS: usize = 4;
const MAX_HOT_SEAT_ROUNDS: usize = 15;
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
}

impl Default for TimerConfig {
    fn default() -> Self {
        TimerConfig { choice_ms: 45_000, text_ms: 60_000, all_in_delay_ms: 1_500 }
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
            ShowGmCommand::ShowStart | ShowGmCommand::ShowJumpAct { .. } | ShowGmCommand::ShowBingoAction { .. } | ShowGmCommand::ShowResetLobby => None,
        }
    }

    /// Commands that begin a new run or leave it: they always bump `version`,
    /// so a click queued against the previous run can never apply to the next.
    fn starts_or_ends_run(&self) -> bool {
        matches!(self, ShowGmCommand::ShowStart | ShowGmCommand::ShowResetLobby | ShowGmCommand::ShowJumpAct { phase: ShowPhase::Lobby })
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
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CoopControlKind {
    Switch,
    Dial,
}

/// A control position: a switch (`true`/`false`) or a dial (`0..=10`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ControlValue {
    Switch(bool),
    Dial(u8),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoopControlView {
    pub id: String,
    pub label: String,
    pub kind: CoopControlKind,
    pub value: ControlValue,
    pub target: ControlValue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assigned_seat_id: Option<String>,
    pub on_target: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoopState {
    pub controls: Vec<CoopControlView>,
    /// % of switches on target.
    pub power: u8,
    /// 100 minus the average dial distance from target, in %.
    pub stability: u8,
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
                });
            }
            out
        };
        let mut hot_seat = hot_from(&src.survey_questions);
        if hot_seat.is_empty() {
            hot_seat = hot_from(&crate::survey::preset(SurveyPresetId::Unhinged));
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

#[derive(Debug, Clone, PartialEq, Eq)]
struct Control {
    id: &'static str,
    label: &'static str,
    value: ControlValue,
    target: ControlValue,
    assigned: Option<String>,
}

impl Control {
    fn on_target(&self) -> bool {
        self.value == self.target
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CoopStep {
    Intro,
    Switchboard,
    Vault,
    Launched,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Coop {
    step: CoopStep,
    controls: Vec<Control>,
    switchboard_forced: bool,
    vault_charge: u32,
    vault_target: u32,
    launch_forced: bool,
    contributors: BTreeSet<String>,
}

const CONTROLS: [(&str, &str, CoopControlKind); 6] = [
    ("power_relay", "Power Relay", CoopControlKind::Switch),
    ("glitter_coolant", "Glitter Coolant", CoopControlKind::Switch),
    ("snack_reserve", "Snack Reserve", CoopControlKind::Switch),
    ("vibe_dial", "Vibe Frequency", CoopControlKind::Dial),
    ("chaos_damper", "Chaos Damper", CoopControlKind::Dial),
    ("cringe_filter", "Cringe Filter", CoopControlKind::Dial),
];
pub const MASH_CONTROL: &str = "mash";

fn vault_target(seats: usize) -> u32 {
    (20 * seats.max(1) as u32).min(200)
}

impl Coop {
    fn new(seed: u64, seats: &[SeatRef]) -> Self {
        let controls = CONTROLS
            .iter()
            .enumerate()
            .map(|(i, (id, label, kind))| {
                let bits = seed.rotate_right(8 * i as u32);
                let (value, target) = match kind {
                    CoopControlKind::Switch => {
                        let t = bits & 1 == 1;
                        (ControlValue::Switch(!t), ControlValue::Switch(t))
                    }
                    CoopControlKind::Dial => (ControlValue::Dial(0), ControlValue::Dial(1 + (bits % 9) as u8)),
                };
                Control { id, label, value, target, assigned: None }
            })
            .collect();
        let mut c = Coop {
            step: CoopStep::Intro,
            controls,
            switchboard_forced: false,
            vault_charge: 0,
            vault_target: vault_target(seats.len()),
            launch_forced: false,
            contributors: BTreeSet::new(),
        };
        c.assign(seats);
        c
    }
    fn assign(&mut self, seats: &[SeatRef]) {
        for (i, c) in self.controls.iter_mut().enumerate() {
            c.assigned = (!seats.is_empty()).then(|| seats[i % seats.len()].id.clone());
        }
    }
    fn cleared(&self) -> bool {
        self.controls.iter().all(Control::on_target)
    }
    fn charged(&self) -> bool {
        self.vault_charge >= self.vault_target
    }
    fn view(&self) -> CoopState {
        let (mut sw_on, mut sw_n, mut dist, mut dial_n) = (0u32, 0u32, 0u32, 0u32);
        for c in &self.controls {
            match (c.value, c.target) {
                (ControlValue::Switch(v), ControlValue::Switch(t)) => {
                    sw_n += 1;
                    sw_on += u32::from(v == t);
                }
                (ControlValue::Dial(v), ControlValue::Dial(t)) => {
                    dial_n += 1;
                    dist += u32::from(v.abs_diff(t));
                }
                _ => {}
            }
        }
        CoopState {
            controls: self
                .controls
                .iter()
                .map(|c| CoopControlView {
                    id: c.id.into(),
                    label: c.label.into(),
                    kind: match c.target {
                        ControlValue::Switch(_) => CoopControlKind::Switch,
                        ControlValue::Dial(_) => CoopControlKind::Dial,
                    },
                    value: c.value,
                    target: c.target,
                    assigned_seat_id: c.assigned.clone(),
                    on_target: c.on_target(),
                })
                .collect(),
            power: (sw_on * 100).checked_div(sw_n).unwrap_or(100) as u8,
            stability: 100u32.saturating_sub((dist * 100).checked_div(u32::from(DIAL_MAX) * dial_n).unwrap_or(0)) as u8,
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
}

impl RoundTimer {
    fn remaining_at(&self, now_ms: i64) -> u64 {
        if self.paused {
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
        self.all_in_at.or_else(|| (!self.paused).then(|| self.anchor_ms.saturating_add(i64::try_from(self.remaining_ms).unwrap_or(i64::MAX))))
    }
    fn is_due(&self, now_ms: i64) -> bool {
        self.due_at().is_some_and(|d| now_ms >= d)
    }
    fn view(&self, now_ms: Option<i64>) -> RoundTimerView {
        RoundTimerView {
            total_ms: self.total_ms,
            remaining_ms: now_ms.map_or(self.remaining_ms, |n| self.remaining_at(n)),
            paused: self.paused,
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
        _ => (None, vec![], majority_of(&live)),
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
        AnswerKey::Correct(k) => Some(k.clone()),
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
            ShowPhase::Act4Save2026 => Stage::Coop(Coop::new(self.deck.coop_seed, ctx.seats)),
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
                    c.assign(ctx.seats);
                    c.step = CoopStep::Switchboard;
                    self.stage = Stage::Coop(c);
                }
                CoopStep::Switchboard => {
                    c.switchboard_forced = !c.cleared();
                    c.vault_target = vault_target(ctx.seats.len());
                    c.step = CoopStep::Vault;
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

    fn view(&self) -> ShowView {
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
                coop_state: c.view(),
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
        let view = self.view();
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
                        AnswerKey::Correct(k) => {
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
            (_, ShowStep::Stage1Switchboard) => "Next: skip to the vault (or let them finish!)".into(),
            (_, ShowStep::Stage2VaultLaunch) => "Next / Force Launch: launch the vault".into(),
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

    fn snapshot_at(&self, now_ms: Option<i64>) -> ShowStateSnapshot {
        ShowStateSnapshot {
            version: self.version,
            scores: self.scores(),
            view: self.run.as_ref().map_or(ShowView::Lobby(IdleView { step: ShowStep::Idle }), Run::view),
            round_timer: self.timer.as_ref().map(|t| t.view(now_ms)),
        }
    }

    /// D-24: when the room should next call [`ShowEngine::tick`] (`None`: no
    /// auto-reveal pending, e.g. paused or untimed).
    pub fn next_wake_ms(&self) -> Option<i64> {
        self.timer.as_ref().and_then(RoundTimer::due_at)
    }

    /// D-24 auto-reveal: when the all-in beat is over or the running countdown
    /// hit 0, reveals through the exact `show-reveal` path (version-guarded,
    /// scores once, `seatPicks`, `version` bump). `armed_at`: the `version` the
    /// waker was scheduled at; a waker from an earlier version never fires.
    pub fn tick(&mut self, armed_at: Option<u64>, ctx: &ShowCtx) -> Outcome {
        if armed_at.is_some_and(|v| v != self.version) || !self.timer.as_ref().is_some_and(|t| t.is_due(ctx.now_ms)) {
            return Outcome::Unchanged;
        }
        self.gm(&ShowGmCommand::ShowReveal { expect_version: Some(self.version) }, None, ctx).unwrap_or(Outcome::Unchanged)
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
            Some((round_id, text)) => {
                let total_ms = ctx.timers.round_ms(text);
                Some(RoundTimer { round_id, total_ms, remaining_ms: total_ms, anchor_ms: ctx.now_ms, paused: false, all_in_at: None })
            }
        };
    }

    /// `show-timer-pause` / `show-timer-extend`. `wrong_step` without a running countdown.
    fn timer_command(&mut self, cmd: &ShowGmCommand, now_ms: i64) -> Result<(), ShowError> {
        let t = self.timer.as_mut().ok_or(ShowError::WrongStep)?;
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
        let before = self.clone();
        // Compared at `now`: `+15s` re-anchors the deadline, so the stored
        // remaining time can match the old one while the clock moved.
        let before_view = self.public_snapshot_at(ctx.now_ms);
        if let Err(e) = self.gm_inner(cmd, deck, ctx) {
            *self = before;
            return Err(e);
        }
        self.sync_timer(ctx);
        if matches!(cmd, ShowGmCommand::ShowTimerPause { paused: false, .. }) {
            // Resuming a round everyone already answered goes straight to the beat.
            self.arm_all_in(ctx);
        }
        if !cmd.starts_or_ends_run() && self.public_snapshot_at(ctx.now_ms) == before_view {
            return Ok(Outcome::Unchanged);
        }
        self.version += 1;
        Ok(Outcome::Changed)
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
                    c.switchboard_forced = !c.cleared();
                    c.vault_target = vault_target(ctx.seats.len());
                    c.step = CoopStep::Vault;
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
            ShowGmCommand::ShowStart
            | ShowGmCommand::ShowJumpAct { .. }
            | ShowGmCommand::ShowResetLobby
            | ShowGmCommand::ShowTimerPause { .. }
            | ShowGmCommand::ShowTimerExtend { .. } => Ok(()),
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
        let out = rs.upsert(&seat.id, value);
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

    /// `show-coop-input`. `seats` are the currently connected seats: a control
    /// whose assignee left may be flipped by anyone, so the room never sticks.
    pub fn coop_input(&mut self, seat: &SeatRef, stage: CoopStageId, control_id: &str, value: CoopValue, seats: &[SeatRef]) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let Stage::Coop(c) = &mut run.stage else { return Err(ShowError::WrongStep) };
        let out = match (c.step, stage) {
            (CoopStep::Switchboard, CoopStageId::Switchboard) => {
                let ctl = c.controls.iter_mut().find(|x| x.id == control_id).ok_or(ShowError::InvalidInput("Unknown control"))?;
                let allowed = match &ctl.assigned {
                    None => true,
                    Some(a) => *a == seat.id || !seats.iter().any(|s| &s.id == a),
                };
                if !allowed {
                    return Err(ShowError::NotYourControl);
                }
                let new = match (ctl.target, value) {
                    (ControlValue::Switch(_), CoopValue::Bool(b)) => ControlValue::Switch(b),
                    (ControlValue::Dial(_), CoopValue::Number(n)) if n.is_finite() => ControlValue::Dial(n.round().clamp(0.0, f64::from(DIAL_MAX)) as u8),
                    _ => return Err(ShowError::InvalidInput("Switches take true/false, dials take a number")),
                };
                let joined = c.contributors.insert(seat.id.clone());
                if ctl.value == new && !joined {
                    Outcome::Unchanged
                } else {
                    ctl.value = new;
                    Outcome::Changed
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
        assert_eq!(e.coop_input(&a, CoopStageId::Switchboard, "power_relay", CoopValue::Bool(true), &seats), Err(ShowError::WrongStep));
        assert_eq!(gm(&mut e, ShowGmCommand::ShowForceLaunch { expect_version: None }, &src, &seats), Err(ShowError::WrongStep));
        next(&mut e, &src, &seats);
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert_eq!(v.step, ShowStep::Stage1Switchboard);
        assert!(!v.coop_state.switchboard_cleared);
        let version = e.version();
        // Each player sets their own controls to target; others' are refused.
        for c in &v.coop_state.controls {
            let owner = if c.assigned_seat_id.as_deref() == Some("ann") { &a } else { &b };
            let other = if owner.id == "ann" { &b } else { &a };
            let val = match c.target {
                ControlValue::Switch(t) => CoopValue::Bool(t),
                ControlValue::Dial(t) => CoopValue::Number(f64::from(t) + 0.2),
            };
            assert_eq!(e.coop_input(other, CoopStageId::Switchboard, &c.id, val, &seats), Err(ShowError::NotYourControl));
            assert_eq!(e.coop_input(owner, CoopStageId::Switchboard, &c.id, val, &seats), Ok(Outcome::Changed));
            assert_eq!(e.coop_input(owner, CoopStageId::Switchboard, &c.id, val, &seats), Ok(Outcome::Unchanged));
        }
        assert_eq!(e.coop_input(&a, CoopStageId::Switchboard, "power_relay", CoopValue::Number(1.0), &seats), Err(ShowError::InvalidInput("Switches take true/false, dials take a number")));
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert!(v.coop_state.switchboard_cleared && !v.coop_state.switchboard_forced);
        assert_eq!((v.coop_state.power, v.coop_state.stability), (100, 100));
        assert_eq!(e.version(), version, "player input never moves the show");
        assert_eq!(v.step, ShowStep::Stage1Switchboard, "the host advances, not the players");
        next(&mut e, &src, &seats);
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert_eq!((v.step, v.coop_state.vault_target), (ShowStep::Stage2VaultLaunch, 40));
        for _ in 0..10 {
            e.coop_input(&a, CoopStageId::Vault, MASH_CONTROL, CoopValue::Bool(true), &seats).unwrap();
        }
        assert_eq!(e.coop_input(&a, CoopStageId::Switchboard, "power_relay", CoopValue::Bool(true), &seats), Err(ShowError::WrongStep));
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
    fn coop_vault_charges_fully_and_unassigned_controls_free_up() {
        let src = rich_source();
        let (a, b) = (seat("ann"), seat("bob"));
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, &src, &[]).unwrap();
        next(&mut e, &src, &[a.clone(), b.clone()]);
        // Bob disconnected: Ann may flip his controls.
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        let bobs = v.coop_state.controls.iter().find(|c| c.assigned_seat_id.as_deref() == Some("bob")).unwrap();
        let val = match bobs.target {
            ControlValue::Switch(t) => CoopValue::Bool(t),
            ControlValue::Dial(t) => CoopValue::Number(f64::from(t)),
        };
        assert_eq!(e.coop_input(&a, CoopStageId::Switchboard, &bobs.id, val, std::slice::from_ref(&a)), Ok(Outcome::Changed));
        gm(&mut e, ShowGmCommand::ShowForceLaunch { expect_version: None }, &src, std::slice::from_ref(&a)).unwrap();
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert!(v.coop_state.switchboard_forced);
        for _ in 0..25 {
            e.coop_input(&a, CoopStageId::Vault, MASH_CONTROL, CoopValue::Bool(true), std::slice::from_ref(&a)).unwrap();
        }
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert!(v.coop_state.vault_charged);
        assert_eq!(v.coop_state.vault_charge, 20);
        next(&mut e, &src, std::slice::from_ref(&a));
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert!(v.coop_state.launched && !v.coop_state.launch_forced);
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
    fn a_new_coop_contributor_is_broadcast() {
        let src = rich_source();
        let (a, b) = (seat("ann"), seat("bob"));
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, &src, &[]).unwrap();
        // Nobody seated at the intro: every control is unassigned.
        next(&mut e, &src, &[]);
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        let c = v.coop_state.controls[0].clone();
        let val = match c.target {
            ControlValue::Switch(t) => CoopValue::Bool(t),
            ControlValue::Dial(t) => CoopValue::Number(f64::from(t)),
        };
        assert_eq!(e.coop_input(&a, CoopStageId::Switchboard, &c.id, val, &[]), Ok(Outcome::Changed));
        // Bob sets the same value: the control did not move, but he joined the crew.
        assert_eq!(e.coop_input(&b, CoopStageId::Switchboard, &c.id, val, &[]), Ok(Outcome::Changed));
        assert_eq!(e.coop_input(&b, CoopStageId::Switchboard, &c.id, val, &[]), Ok(Outcome::Unchanged));
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!() };
        assert_eq!(v.coop_state.contributor_seat_ids, vec!["ann", "bob"]);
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
        ShowCtx { seats, now_ms, timers: TimerConfig { choice_ms: 10_000, text_ms: 20_000, all_in_delay_ms: 1_500 } }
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
}
