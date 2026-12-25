//!
//!

use std::collections::{BTreeMap, BTreeSet, HashSet};

use serde::{Deserialize, Serialize};

use crate::lobby::{LobbyEmoteKind, RoomPhase};
use crate::model::{
    AssignedAct, PromptCategory, ChatStatsSummary, MediaKind, PromptSubmission, SubmissionItem, SubmissionStatus,
    AvatarConfig, SpiceLevel, SurveyAnswer, SurveyPresetId, SurveyQuestion, SurveyQuestionKind, ToyHatId,
};
use crate::feud::FeudBank;
use crate::feud_boards::{FeudBoard, FeudBoardAnswer};

#[path = "show_feud.rs"]
mod feud_play;
#[path = "show_jeopardy.rs"]
mod jeopardy_play;
#[path = "show_sentence.rs"]
mod sentence_play;
pub use sentence_play::{SentenceEntryView, SentenceHostBoard, SentenceHostEntry, SentencePublicState, SentenceStage, MAX_SENTENCE_ENDING_CHARS};
use sentence_play::SentencePlay;
pub use sentence_play::{PhotoMemeView, MemeStage, MemeEntry};
pub use jeopardy_play::{
    JeopardyActiveClue, JeopardyColumn, JeopardyHostBoard, JeopardyHostCategory, JeopardyHostClue, JeopardyPhase, JeopardyPublicState, JeopardyResult,
    JeopardySquare, JEOPARDY_VALUES,
};
use jeopardy_play::JeopardyPlay;
pub use feud_play::{FeudBoardOrigin, FeudBoardView, FeudHostBoard, FeudStage, FeudTeam, FeudTeamScores, FeudTeams, FeudTile, FEUD_POINT_SCALE, FEUD_STRIKES};
use feud_play::FeudPlay;

/// Optional Goal Bingo cards in the data dir (written by GM Studio's bingo editor).
pub const BINGO_FILE: &str = "bingo.json";
pub const MAX_TEXT_ANSWER_CHARS: usize = 140;
/// D-29: after the reveal auto-advanced, an unversioned pacing command
/// arriving within this window was aimed at the reveal (sent before the GM saw
/// the new step), so it is `stale_version` instead of acting on the new step.
const AUTO_ADVANCE_GRACE_MS: i64 = 3_000;
/// DER-76 Spot the Minority: names on the ballot (the minority plus decoys).
const SPOT_CHOICES: usize = 4;
/// "Survey Says!" shows the top answers as the 4 big buttons.
const SURVEY_SAYS_CHOICES: usize = 4;
const MAX_BINGO_CARDS: usize = 30;
/// DER-78 Goal Count Guess: count brackets per card (the 4 phone buttons).
const GOAL_GUESS_BRACKETS: usize = 4;
const BINGO_CELLS: usize = 25;
const MAX_CHOICE_MEMBERS: usize = 12;
/// Counts (chat stats, totals) are clamped here before any arithmetic, so every
/// award value stays exact in an `f64` and in a JavaScript number.
pub const MAX_SAFE_COUNT: u64 = 1 << 50;
pub const REACTION_COOLDOWN_MS: i64 = 300;
/// D-24: `show-timer-extend` adds between 1s and 2min per click ...
pub const TIMER_EXTEND_MIN_MS: u64 = 1_000;
pub const TIMER_EXTEND_MAX_MS: u64 = 120_000;
/// ... up to 10 minutes on the clock, or the round's own length when a
/// `RR_ROUND_TIMER_MS` override is longer. `+15s` never shortens the clock.
pub const TIMER_MAX_REMAINING_MS: u64 = 600_000;

/// DER-111: once a Goal Bingo spotlight opens (right after the Goal Count
/// Guess) the server reveals the card one row at a time, top to bottom, one
/// row every this many ms. DER-124: quick succession, like a controlled
/// demolition (each row's TV rumble and boom fit inside it and the next
/// row's boom overlaps the tail of the last). The walk ends on the finished
/// card and never moves the show on, so the card stays up to read.
/// The one place the goal walk's pace lives.
pub const GOAL_WALK_ROW_MS: u64 = 700;

/// Squares per Goal Bingo row (the walk reveals a row at a time).
const BINGO_ROW: usize = 5;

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
    /// D-26: the celebratory beat between Act 4 hitting its goal (a full
    /// tank, vault charged) and the automatic advance / launch.
    pub coop_advance_ms: u64,
    /// D-29: how long a scored quiz reveal stays up before the show advances
    /// by itself (env `RR_REVEAL_ADVANCE_MS`; `0` disables it entirely).
    pub auto_advance_ms: u64,
}

impl Default for TimerConfig {
    fn default() -> Self {
        TimerConfig { choice_ms: 45_000, text_ms: 60_000, all_in_delay_ms: 1_500, coop_advance_ms: 1_200, auto_advance_ms: 7_000 }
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
    pub const PHOTO_SUBMITTER: i64 = 100;
    pub const MAJORITY: i64 = 500;
    /// DER-78 Goal Count Guess: the bracket holding the real count...
    pub const GOAL_GUESS: i64 = 500;
    /// ...or the bracket right next to it ("Close!").
    pub const GOAL_GUESS_CLOSE: i64 = 200;
    pub const PARTICIPATION: i64 = 100;
    pub const TEAM: i64 = 300;
    pub const TEAM_FORCED: i64 = 150;
    /// DER-79 Finish the Sentence: per vote your ending got ...
    pub const SENTENCE_VOTE: i64 = 200;
    /// ... plus this for the crowned (most-voted) ending.
    pub const SENTENCE_CROWN: i64 = 300;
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
        ShowPhase::Act4Save2026,
        ShowPhase::Act3HotSeat,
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
            ShowPhase::Act5WrappedBingo => RoomPhase::Act5GoalBingo,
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
            RoomPhase::Act5GoalBingo => ShowPhase::Act5WrappedBingo,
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
            ShowPhase::Act5WrappedBingo => &[Intro, GoalGuess, GoalGuessReveal, BingoSpotlight],
            ShowPhase::FinaleAwards => &[Podium],
        }
    }

    fn next_act(self) -> ShowPhase {
        match self {
            ShowPhase::Lobby => ShowPhase::Act1Receipts,
            ShowPhase::Act1Receipts => ShowPhase::Act2FreezeFrame,
            ShowPhase::Act2FreezeFrame => ShowPhase::Act4Save2026,
            ShowPhase::Act4Save2026 => ShowPhase::Act3HotSeat,
            ShowPhase::Act3HotSeat => ShowPhase::Act5WrappedBingo,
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
    /// DER-78 Act 5: guess how many 2026 goals the next card's owner crushed.
    GoalGuess,
    GoalGuessReveal,
    BingoSpotlight,
    Podium,
}

impl ShowStep {
    /// Steps during which a round's answer key is public.
    pub fn is_reveal(self) -> bool {
        matches!(self, ShowStep::Reveal | ShowStep::UnfrozenReveal | ShowStep::GoalGuessReveal)
    }
    /// Steps during which players may submit answers.
    pub fn is_open(self) -> bool {
        matches!(self, ShowStep::Prompt | ShowStep::Frozen | ShowStep::Vote | ShowStep::GoalGuess)
    }
}

/// DER-78: no round takes a side any more (Act 5's Over/Under is gone); this
/// only types [`RevealData::correct_side`], which is always absent now.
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

/// A co-op control input: `true` for a press (a number is refused).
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoundKind {
    ZoomRoulette,
    PhotoMeme,
    PhotoAward,
    PhotoOfTheYear,
    WhoSubmitted,
    PhotoDate,
    GuessCaption,
    CaptionThis,
    FakeCaption,
    FunnyPrompt,
    CrowdPick,
    FreezeFrame,
    Wyr,
    Scenario,
    MostLikely,
    /// DER-78 Act 5: which count bracket holds a Goal Bingo card's crushed goals?
    GoalGuess,
    /// D-27 Act 3: which family member wrote this anonymous quote?
    WhoWroteThat,
    /// D-27 Act 3: guess the family's #1 pre-show answer.
    SurveySays,
    /// DER-76 Act 3: a Would You Rather the family answered before the show
    /// with no clear minority: bet on which side the family picked.
    ReadTheRoom,
    /// DER-76 Act 3: 1–2 people secretly picked one side of a Would You
    /// Rather: vote for who they were.
    SpotTheMinority,
    /// DER-76 Act 3: a Family Feud board (teams, buzzer, strikes, steal).
    FamilyFeud,
    /// DER-77 Act 3's finale: one Personal Jeopardy board built from the
    /// family's own submissions (teams, reps buzz, the GM judges).
    PersonalJeopardy,
    /// DER-79 Act 3: everyone finishes a starter sentence on their phone,
    /// then votes for the funniest ending.
    FinishSentence,
    OpenWall,
}

/// DER-110: Act 3 plays its rounds grouped into these phases, in this order
/// (the TV shows a title card where a phase begins; the GM's jump strip
/// labels each group).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HotSeatPhase {
    /// Would You Rather questions: asked live, or the pregame results
    /// (Read the Room, Spot the Minority).
    WouldYouRather,
    /// Finish the Sentence, and "whose answer is this?" rounds (Who Wrote That?!).
    FinishSentence,
    /// Most Likely To questions: asked live, or the pregame results (the
    /// family's verdict, or a board of the top names).
    MostLikely,
    /// Family Feud boards and imported Survey Says!.
    FamilyFeud,
    /// The finale: one Personal Jeopardy board.
    PersonalJeopardy,
}

impl HotSeatPhase {
    pub const ALL: [HotSeatPhase; 5] =
        [HotSeatPhase::WouldYouRather, HotSeatPhase::FinishSentence, HotSeatPhase::MostLikely, HotSeatPhase::FamilyFeud, HotSeatPhase::PersonalJeopardy];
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
        day_of_year: Option<u16>,
    },
    ShowCoopInput {
        stage: CoopStageId,
        /// `switchboard`: the squad id the phone acted for; `vault`: `"mash"`.
        control_id: String,
        value: CoopValue,
        /// The `coopState.missionVisit` of the frame the phone acted on.
        /// Required for `switchboard` (an action from another visit is
        /// `stale_round`, so a delayed press never lands in a later visit's
        /// squad with a reused id); ignored for `vault`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mission_visit: Option<u64>,
        /// `switchboard`: the squad attempt the phone acted for. An
        /// action for another attempt (a press that arrives after the
        /// sputter) counts for nothing; ignored for `vault`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attempt: Option<u32>,
    },
    /// This phone is in Simple Mode (`true`) or Full (`false`). A squad
    /// with a Simple phone gets the long sync window. Sent on seat and on
    /// every mode switch; any time in the show.
    ShowPlayMode {
        simple: bool,
    },
    ShowReact {
        reaction: ShowReaction,
    },
    /// DER-76: hit the Family Feud buzzer during the faceoff. The first buzz
    /// wins control for the buzzer's team; the board's author cannot buzz.
    ShowFeudBuzz {
        round_id: String,
    },
    ShowJeopardyPlayerPick { round_id: String, category: usize, row: usize },
    /// DER-77: buzz on the open Personal Jeopardy clue.
    /// `clue_seq` names the opening of the clue the phone saw.
    ShowJeopardyBuzz {
        round_id: String,
        clue_seq: u64,
    },
    ShowMemePick { round_id: String, media_id: String },
    ShowMemeVote { round_id: String, entry_id: String },
    /// Write or revise a prediction or ending within the current character limit.
    ShowSentenceSubmit {
        round_id: String,
        text: String,
    },
    /// DER-79: vote for one ending on the ballot (never your own).
    ShowSentenceVote {
        round_id: String,
        entry_id: String,
    },
    /// DER-109: a phone sitting a survey-results round out locks in its
    /// decoy (counts like an answer; scores and shows nothing).
    ShowSitOutLockIn {
        round_id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum BingoAction {
    NextMember,
    SelectMember { member_id: String },
    /// Reveals every square at once (DER-111: also "skip to the end" of the goal walk).
    StampAll,
    SpotlightCell { cell_index: usize },
    /// DER-111: reveal the goal walk's next row now instead of waiting for its timer.
    StampNext,
}

/// GM show commands, accepted ONLY on `/ws/gm`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum ShowGmCommand {
    /// `expectVersion` (optional) makes a late tap from a remote
    /// that still showed START SHOW bounce once another remote started the
    /// show; without it, Start begins a new run from anywhere (as before).
    ShowStart {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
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
        expect_version: u64,
    },
    ShowResetLobby,
    /// D-24: freeze (`true`) or resume (`false`) the open round's countdown.
    ShowTimerPause {
        paused: bool,
        expect_version: u64,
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
    /// Mission Control stops waiting on this seat (a phone that went
    /// quiet). It gets no more orders this visit; the others play on.
    ShowCoopExcuse {
        seat_id: String,
    },
    /// DER-76 Family Feud host controls (the open board only). `tile` is the
    /// answer's 0-based rank. Playing: flips it into the round bank (all
    /// flipped: the control team wins); steal: the steal lands; resolved:
    /// just shows it.
    ShowFeudReveal {
        tile: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// A wrong answer: a strike (the third hands the other team a steal), or
    /// during the steal "STEAL MISSED" (the control team keeps the bank).
    ShowFeudStrike {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// Hand control to `team` (faceoff or playing).
    ShowFeudSetControl {
        team: FeudTeam,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// Back to the faceoff: clears the buzz, control and strikes.
    ShowFeudReopenBuzz {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// Resolved board: flip every remaining tile.
    ShowFeudRevealAll {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// Re-deal Gold/Coral from the connected seats (seeded shuffle).
    ShowFeudShuffleTeams {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// DER-77: send `team`'s buzzer rep back and hand the buzzer to its next
    /// teammate during the Feud faceoff.
    ShowFeudSwapRep {
        team: FeudTeam,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// DER-77 Personal Jeopardy: open a square (`category` column, `row` 0..3).
    ShowJeopardyPick {
        category: usize,
        row: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// The rep who buzzed was right (`true`: the clue's value to their team)
    /// or wrong (`false`: a rebound for the other team's rep, once).
    ShowJeopardyJudge {
        correct: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// "Reveal & Skip": nobody gets it; show the answer.
    ShowJeopardySkip {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// Back to the board (after the last square: the board's reveal).
    ShowJeopardyBack {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
    /// DER-79: open round `roundIndex` (0-based) of the current quiz act
    /// (Acts 1–3) right away, from its intro or any round.
    ShowJumpRound {
        round_index: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expect_version: Option<u64>,
    },
}

impl ShowGmCommand {
    /// Commands that may need a fresh deck built from the store.
    pub fn needs_deck(&self) -> bool {
        matches!(self, ShowGmCommand::ShowStart { .. } | ShowGmCommand::ShowJumpAct { .. })
    }

    /// The `version` this click was made against, for the pacing commands that carry one.
    pub fn expect_version(&self) -> Option<u64> {
        match self {
            ShowGmCommand::ShowNext { expect_version }
            | ShowGmCommand::ShowReveal { expect_version }
            | ShowGmCommand::ShowSkip { expect_version }
            | ShowGmCommand::ShowUnfreeze { expect_version }
            | ShowGmCommand::ShowForceLaunch { expect_version }
            | ShowGmCommand::ShowTimerExtend { expect_version, .. }
            | ShowGmCommand::ShowFeudReveal { expect_version, .. }
            | ShowGmCommand::ShowFeudStrike { expect_version }
            | ShowGmCommand::ShowFeudSetControl { expect_version, .. }
            | ShowGmCommand::ShowFeudReopenBuzz { expect_version }
            | ShowGmCommand::ShowFeudRevealAll { expect_version }
            | ShowGmCommand::ShowFeudShuffleTeams { expect_version }
            | ShowGmCommand::ShowFeudSwapRep { expect_version, .. }
            | ShowGmCommand::ShowJeopardyPick { expect_version, .. }
            | ShowGmCommand::ShowJeopardyJudge { expect_version, .. }
            | ShowGmCommand::ShowJeopardySkip { expect_version }
            | ShowGmCommand::ShowJeopardyBack { expect_version }
            | ShowGmCommand::ShowJumpRound { expect_version, .. }
            | ShowGmCommand::ShowStart { expect_version } => *expect_version,
            ShowGmCommand::ShowBingoAction { expect_version, .. } | ShowGmCommand::ShowTimerPause { expect_version, .. } => Some(*expect_version),
            ShowGmCommand::ShowJumpAct { .. }
            | ShowGmCommand::ShowResetLobby
            | ShowGmCommand::ShowSetAutoAdvance { .. }
            | ShowGmCommand::ShowCoopExcuse { .. } => None,
        }
    }

    /// Commands that begin a new run or leave it: they always bump `version`,
    /// so a click queued against the previous run can never apply to the next.
    fn starts_or_ends_run(&self) -> bool {
        matches!(self, ShowGmCommand::ShowStart { .. } | ShowGmCommand::ShowResetLobby | ShowGmCommand::ShowJumpAct { phase: ShowPhase::Lobby })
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
                | ShowGmCommand::ShowStart { .. }
                | ShowGmCommand::ShowResetLobby
                | ShowGmCommand::ShowForceLaunch { .. }
                | ShowGmCommand::ShowJumpRound { .. }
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
    pub caption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub freeze_at_sec: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowChoice {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<ShowMedia>,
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
    /// Who Wrote That?!: the anonymous quote (never its author).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    /// The seat a Goal Count Guess is about. That player sits it
    /// out (their phone shows a watch state; the server refuses their pick).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card_owner_seat_id: Option<String>,
    /// DER-110: the Act 3 phase this round belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<HotSeatPhase>,
    /// DER-110: this round opens its phase (the TV shows the phase's title card).
    #[serde(default, skip_serializing_if = "is_false")]
    pub phase_opens: bool,
    /// DER-109: a survey-results round: how many family members answered this
    /// question before the show (the question is not asked again).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub survey_respondents: Option<u32>,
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
    Date { #[serde(rename = "dayOfYear")] day_of_year: u16 },
    Choice {
        #[serde(rename = "choiceId")]
        choice_id: String,
    },
    Text,
}

/// Who a seat on a reveal was, kept once that seat has left the room.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealMember {
    pub name: String,
    pub avatar: AvatarConfig,
}

/// Built only for a revealed round, once, at the reveal.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealData {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correct_choice_id: Option<String>,
    /// DER-78: always absent (the Over/Under it served is gone).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correct_side: Option<OverUnderSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_value: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_date: Option<String>,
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
    /// Seats this reveal names (a pick, a write-in, points) that have since left the room: a guest's
    /// seat is gone from `players` once their phone goes, so the reveal keeps their name and face.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub departed_seats: BTreeMap<String, RevealMember>,
    /// DER-76 Read the Room / Spot the Minority: the exact pre-show split of
    /// the Would You Rather, both sides, with who picked each.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub survey_split: Option<Vec<SurveySplitSide>>,
    /// DER-109: the round opened straight to this reveal (nobody here could
    /// guess it), so the TV shows its phase's title card here instead.
    #[serde(default, skip_serializing_if = "is_false")]
    pub opened_to_reveal: bool,
}

/// One side of a pre-show Would You Rather split (revealed only).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SurveySplitSide {
    /// Read the Room: the matching choice (`c0` / `c1`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choice_id: Option<String>,
    pub label: String,
    pub count: u32,
    /// Whole percent; the two sides always add up to 100.
    pub percent: u32,
    pub members: Vec<SplitMember>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitMember {
    pub member_id: String,
    pub name: String,
}

impl RevealData {
    fn names(&self, seat: &str) -> bool {
        self.seat_picks.contains_key(seat)
            || self.points.contains_key(seat)
            || self.winner_seat_ids.iter().any(|s| s == seat)
            || self.text_answers.iter().any(|t| t.seat_id == seat)
    }
}

/// Shared orders: the one big control a squad works together.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ControlKind {
    /// Pull it down.
    Lever,
    /// Tap it.
    Button,
    /// Spin it one full turn.
    Crank,
    /// Hold it for 2 s (the phone times the hold).
    Hold,
    /// Pump it 5 times (the phone counts the pumps).
    Pump,
    /// Flip all 3 switches on.
    Switches,
    /// Slide the igniter all the way across.
    Slider,
}

pub const CONTROL_KINDS: [ControlKind; 7] = [
    ControlKind::Lever,
    ControlKind::Button,
    ControlKind::Crank,
    ControlKind::Hold,
    ControlKind::Pump,
    ControlKind::Switches,
    ControlKind::Slider,
];

/// Where one squad's task is. `Open`: waiting for every member to act;
/// `Sputter`: the last attempt fell out of sync (the funny miss beat), then
/// the same squad retries; `Success`: the cheer beat, then the squads reshuffle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SquadPhase {
    Open,
    Sputter,
    Success,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrderKind { Sequence, HoldUnlock, AllHands }

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SquadMember {
    pub control: ControlKind,
    pub holder: bool,
    pub seat_id: String,
    pub name: String,
    /// This member's action landed in the current attempt.
    pub acted: bool,
}

/// One squad's task. Public: the TV calls it, every phone in it lights up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoopSquad {
    pub order_kind: OrderKind,
    pub holding_lost: bool,
    /// Unique within the visit; a fresh id every time squads are dealt.
    pub id: String,
    pub control: ControlKind,
    pub members: Vec<SquadMember>,
    /// 1-based; a retry after a sputter is the next attempt of the SAME squad.
    pub attempt: u32,
    pub phase: SquadPhase,
    /// How far apart the members' actions may land (server clock):
    /// [`SYNC_WINDOW_FULL_MS`], or [`SYNC_WINDOW_COZY_MS`] in a Cozy show or
    /// when any member's phone is in Simple Mode. Fixed by the attempt's
    /// first action.
    pub window_ms: u64,
    /// Once the first member acted: how long the rest still have.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_left_ms: Option<u64>,
}

/// The fuel tank, the one state the TV, the GM remote and every phone
/// render from. It only ever moves forward:
/// `Filling` -> `Held` -> `Full`, or `Filling` -> `Full`.
/// - `Filling`: each shared order adds one sixth. A miss never changes fuel.
/// - `Held`: the fuel is all in but `waitingOn` still names a seat. Fuel and
///   the target are frozen; it leaves only for `Full`, once nobody is waited
///   on (they played, were excused, or dropped past the grace).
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

/// A seat the tank is still waiting on: it has not been in a successful
/// squad yet. Public: the TV and every phone show who still has to help.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoopWaiting {
    pub seat_id: String,
    pub name: String,
    /// The phone dropped; it stops blocking after [`SEAT_GRACE_MS`].
    #[serde(default, skip_serializing_if = "is_false")]
    pub offline: bool,
}

/// Act 4's public state. Nothing in it is secret: every viewer gets the same.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoopState {
    /// Exactly one shared order while seats are available.
    #[serde(rename = "orders")]
    pub squads: Vec<CoopSquad>,
    /// Which stage-1 visit this state belongs to. Stamped when the stage
    /// opens with the wall-clock millisecond it opened at (at least one past
    /// the previous visit), so it never repeats, not even across a server
    /// restart, and only changes when stage 1 is (re)entered. Switchboard
    /// inputs must echo it. `0` = not opened yet.
    #[serde(default)]
    pub mission_visit: u64,
    /// Fuel, 0-100: below 100 while `Filling`, 99 while `Held`, 100 once
    /// `Full` (which opens the vault after the beat).
    pub fuel: u8,
    pub fuel_target: u8,
    pub tasks_done: u32,
    pub tasks_missed: u32,
    /// How many successes fill the tank (scales with the room). Grows with
    /// late joiners only while `Filling`; frozen once `Held` or `Full`.
    pub tasks_to_fill: u32,
    /// Where the tank is (see [`TankState`]).
    #[serde(default)]
    pub tank: TankState,
    /// Who the tank is still waiting on, in join order (empty once `Full`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub waiting_on: Vec<CoopWaiting>,
    /// Deprecated pre-D-30 gauge names, kept equal to `fuel` for old readers.
    pub power: u8,
    pub stability: u8,
    /// D-26: the goal is met and the celebratory beat before the automatic
    /// advance (stage 1 -> vault) or launch (vault -> liftoff) is running.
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

/// Acts 1–3 and Act 5's Goal Count Guess: intro → open round → reveal → …
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizView {
    #[serde(default, skip_serializing_if = "is_false")]
    pub survey_mode: bool,
    pub step: ShowStep,
    pub round_index: usize,
    pub total_rounds: usize,
    /// Absent during `intro`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<ShowPrompt>,
    pub answered_seat_ids: Vec<String>,
    /// DER-109: an open survey-results round with someone sitting it out
    /// publishes how many answered INSTEAD of who (`answered_seat_ids` stays
    /// empty): the one seat missing from a full list would be the answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered_count: Option<usize>,
    /// Present only in a reveal step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reveal_data: Option<RevealData>,
    /// Act 5 only: how many Goal Bingo cards the act plays (0: the show skips to the Finale).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bingo_cards: Option<usize>,
    /// DER-76: the Family Feud board (a `family_feud` round only). Unflipped
    /// tiles carry no answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feud: Option<FeudBoardView>,
    /// DER-77: the Personal Jeopardy board (a `personal_jeopardy` round
    /// only). Never an unrevealed answer, nor who a clue is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jeopardy: Option<JeopardyPublicState>,
    /// Anonymous predictions, endings or survey answers. Authors appear at reveal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sentence: Option<SentencePublicState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub photo_meme: Option<PhotoMemeView>,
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
    #[serde(flatten)]
    pub credits: Credits,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Credits {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub superlatives: Vec<Superlative>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub highlights: Vec<Highlight>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lore: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Superlative {
    pub award: String,
    pub nominee_name: String,
    pub nominator_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nominator_member_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Highlight {
    pub text: String,
    pub author_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author_member_id: Option<String>,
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
    /// DER-111: present only while the server is walking a Goal Bingo card,
    /// counting down to its next stamp. Paused by `show-timer-pause` and the
    /// room-wide pause, like `advance_timer`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal_walk: Option<GoalWalkView>,
    /// D-26: seat -> current pick, ONLY while an Act 3 Hot Seat vote is open
    /// (the chibis run to their coaster at once). Receipts and Freeze Frame
    /// never carry it: their picks stay secret until the reveal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_picks: Option<BTreeMap<String, RevealSeatPick>>,
}

/// DER-111: the goal walk as the room sees it (which row is revealed next,
/// never what is in it).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalWalkView {
    /// The row (0 = top) the next step reveals.
    pub next_row: usize,
    /// Rows still to reveal, the next one included.
    pub left: usize,
    pub timer: RoundTimerView,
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
    Date { day_of_year: u16 },
    Choice { choice_id: String },
    Text { text: String },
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
    /// Every choice the reveal accepts as correct (Spot the
    /// Minority with two secret pickers has two), so the GM's live groups
    /// flag each one. `correct_choice_id` stays the first of them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub correct_choice_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correct_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual_value: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub survey_tally: Option<Vec<ChoiceTally>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub live_answers: Vec<LiveAnswer>,
    pub bingo_done_cells: Vec<usize>,
    pub next_hint: String,
    /// DER-76: the open Family Feud board's whole answer key (GM only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feud_board: Option<FeudHostBoard>,
    /// DER-77: the Personal Jeopardy answer key (GM only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jeopardy_board: Option<JeopardyHostBoard>,
    /// DER-79: every Finish the Sentence ending with its author (GM only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sentence_board: Option<SentenceHostBoard>,
    /// DER-79: the current quiz act's running order (the GM's jump strip).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rounds: Vec<RoundOutline>,
    /// DER-109: the seats the open survey-results round is about (they sit it out; GM only).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sitting_out: Vec<String>,
}

/// DER-123: the slice of the answer key the paired host phone (`/ws/host`)
/// judges with: the open Family Feud board's answers and points, and the open
/// Personal Jeopardy clue's correct response. Nothing else from [`HostCues`]
/// (no live answers, no tallies, no authors, no clue subjects, no media URLs):
/// the host reads it to rule on a spoken answer. Sent only to the host socket
/// ([`crate::lobby`]), never to the TV or a guest phone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostKey {
    /// The show version this key describes (a phone drops a key for another version).
    pub version: u64,
    pub phase: ShowPhase,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub round_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feud: Option<FeudHostBoard>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jeopardy: Option<HostJeopardyAnswer>,
}

/// DER-123: the open Jeopardy square and the response the host accepts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostJeopardyAnswer {
    pub category: usize,
    pub row: usize,
    pub value: u32,
    pub answer: String,
}

impl HostKey {
    /// The judging slice of `cues` (see [`HostKey`]).
    pub fn from_cues(cues: &HostCues) -> Self {
        let jeopardy = cues.jeopardy_board.as_ref().and_then(|b| {
            let (category, row) = (b.active_category?, b.active_row?);
            let clue = b.categories.get(category)?.clues.get(row)?;
            Some(HostJeopardyAnswer { category, row, value: clue.value, answer: clue.answer.clone() })
        });
        HostKey { version: cues.version, phase: cues.phase, round_id: cues.round_id.clone(), feud: cues.feud_board.clone(), jeopardy }
    }
}

/// DER-79: one round in the GM's "Jump to round" strip.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundOutline {
    pub index: usize,
    pub kind: RoundKind,
    pub title: String,
    /// DER-110: the Act 3 phase (absent in Acts 1–2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<HotSeatPhase>,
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
    /// DER-76: the Family Feud board's author cannot buzz in.
    AuthorLocked,
    /// DER-77: only the team's Face-Off rep can buzz in.
    NotRep,
    /// DER-79: nobody votes for their own Finish the Sentence ending.
    SelfVote,
    /// This seat joined during the all-in beat and watches this round.
    Spectating,
    /// This seat's phone left another seat holding the open round's ballot.
    JoinedLate,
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
            ShowError::AuthorLocked => "author_locked",
            ShowError::NotRep => "not_rep",
            ShowError::SelfVote => "self_vote",
            ShowError::Spectating => "spectating",
            ShowError::JoinedLate => "joined_late",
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
            ShowError::AuthorLocked => "This one's about you: sit back & watch".into(),
            ShowError::NotRep => "Your team's rep is at the buzzer: cheer them on!".into(),
            ShowError::SelfVote => "Nice try! Vote for someone else's ending".into(),
            ShowError::Spectating => "You joined mid-beat: watch this one, you're in next round!".into(),
            ShowError::JoinedLate => "You're in from the next round".into(),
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
    pub day_of_year: Option<u16>,
    pub choice_id: Option<String>,
    pub text: Option<String>,
}

/// Store data the deck is built from (copied before the room lock is taken).
#[derive(Debug, Clone, Default)]
pub struct DeckSource {
    pub jeopardy: Option<crate::jeopardy_board::Board>,
    /// `(id, name)` of every roster member.
    pub members: Vec<(String, String)>,
    pub media: Vec<SubmissionItem>,
    pub media_hashes: BTreeMap<String, String>,
    pub prompts: Vec<PromptSubmission>,
    pub survey_questions: Vec<SurveyQuestion>,
    pub survey_answers: Vec<SurveyAnswer>,
    pub chat_stats: Option<ChatStatsSummary>,
    pub bingo: Vec<BingoCardSource>,
    /// D-27 GM-approved Survey Says! / Who Wrote That?! rounds.
    pub feud: FeudBank,
    /// Member id -> nickname, blanked out of public Jeopardy clues.
    pub nicknames: BTreeMap<String, String>,
    /// D-27 tone: picks the fallback Hot Seat deck when the GM's is empty.
    pub spice: SpiceLevel,
    /// DER-76: the Family Feud boards this show plays (already picked:
    /// see [`crate::feud_boards::FeudBoardBook::show_boards`]).
    pub feud_boards: Vec<FeudBoard>,
    /// DER-79: the Finish the Sentence starters this show plays (already
    /// picked: see [`crate::sentence_starters::SentenceStarterBook::show_starters`]).
    pub sentence_starters: Vec<crate::sentence_starters::SentenceStarter>,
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
    /// A non-player attribution. Only the reveal names the speaker or nominee.
    TextMatch { answer: String },
    /// Points for agreeing with the room's live majority.
    Majority,
    /// Points for matching the family's pre-submitted survey majority
    /// (falls back to the live majority when nobody filled the survey).
    Survey { counts: Vec<u32>, custom: Vec<String> },
    /// D-27 Survey Says!: points for naming a #1 pre-show answer (`top`, plus
    /// any tied with it). `counts` align with the round's choices.
    Feud { top: String, counts: Vec<u32>, total: u32 },
    /// DER-76 Read the Room: points for the family's pre-show majority side
    /// (both sides on a tie). `counts` align with the two choices.
    ReadRoom { counts: Vec<u32>, split: Vec<SurveySplitSide> },
    /// DER-76 Spot the Minority: points for naming any of the choices that
    /// secretly picked the small side.
    Minority { correct: Vec<String>, split: Vec<SurveySplitSide> },
    /// DER-76 Family Feud board: ranked answers and the pitching member.
    /// `most_likely`: DER-77, built from a pregame Most Likely To question.
    Board { answers: Vec<FeudBoardAnswer>, author: Option<String>, most_likely: bool },
    /// DER-77 Personal Jeopardy: the categories and their clues.
    Jeopardy(Vec<jeopardy_play::JeopardyCategory>),
    /// DER-78 Goal Count Guess: the bracket holding the card's real count
    /// (`actual`) pays in full; the brackets either side of it (`close`) pay
    /// a "Close!" consolation.
    GoalCount { correct: String, close: Vec<String>, actual: u64 },
    /// An anonymous ballot, either written live or populated from survey responses.
    Sentence { truth: Option<String>, author_name: Option<String>, seed: u64, max_chars: usize, preloaded: Vec<(String, String, String)> },
    Meme { seed: u64 },
    Date2026 { day_of_year: u16, iso: String },
}

/// Round-robins `a` and `b`, so a big pool of one never crowds out the other.
fn interleave<T>(a: Vec<T>, b: Vec<T>) -> Vec<T> {
    let mut out = Vec::with_capacity(a.len() + b.len());
    let (mut a, mut b) = (a.into_iter(), b.into_iter());
    loop {
        let (x, y) = (a.next(), b.next());
        if x.is_none() && y.is_none() {
            return out;
        }
        out.extend(x);
        out.extend(y);
    }
}

#[derive(Debug, Clone, PartialEq)]
struct ChoiceRound {
    id: String,
    prompt_id: Option<String>,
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
    /// DER-109: the members this survey-results round is about (they know
    /// the answer): their phones sit it out and the server refuses their pick.
    /// Never public before the reveal.
    sit_out: Vec<String>,
    /// DER-109: how many family members answered this question before the
    /// show (`Some` only on a round built from those answers).
    respondents: Option<u32>,
}

impl ChoiceRound {
    /// DER-110: the Act 3 phase this round plays in (`None` outside Act 3).
    fn hot_seat_phase(&self) -> Option<HotSeatPhase> {
        Some(match self.kind {
            RoundKind::Wyr | RoundKind::Scenario | RoundKind::ReadTheRoom | RoundKind::SpotTheMinority => HotSeatPhase::WouldYouRather,
            RoundKind::OpenWall | RoundKind::FinishSentence | RoundKind::WhoWroteThat => HotSeatPhase::FinishSentence,
            RoundKind::MostLikely => HotSeatPhase::MostLikely,
            RoundKind::FamilyFeud if matches!(self.key, AnswerKey::Board { most_likely: true, .. }) => HotSeatPhase::MostLikely,
            RoundKind::FamilyFeud | RoundKind::SurveySays => HotSeatPhase::FamilyFeud,
            RoundKind::PersonalJeopardy => HotSeatPhase::PersonalJeopardy,
            RoundKind::ZoomRoulette | RoundKind::PhotoMeme | RoundKind::PhotoAward | RoundKind::PhotoOfTheYear
            | RoundKind::CaptionThis | RoundKind::FakeCaption | RoundKind::PhotoDate | RoundKind::WhoSubmitted | RoundKind::GuessCaption | RoundKind::FunnyPrompt | RoundKind::CrowdPick | RoundKind::FreezeFrame | RoundKind::GoalGuess => {
                return None
            }
        })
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
    /// DER-78: the goals on the card (every square but a free space or a
    /// blank one) and how many of them were crushed: the TV
    /// header's "N goals crushed".
    fn goal_tally(&self) -> (u64, u64) {
        let goals = self.cells.iter().filter(|c| !c.free_space && !c.text.trim().is_empty());
        let total = goals.clone().count() as u64;
        (goals.filter(|c| c.completed).count() as u64, total)
    }
}

/// DER-78: up to 4 count brackets that tile `0..=total` with no gap or
/// overlap (sizes differ by at most one, bigger brackets first), so every
/// possible count sits in exactly one. `total` 24 -> 0-6, 7-12, 13-18, 19-24.
fn goal_brackets(total: u64) -> Vec<(u64, u64)> {
    let values = total + 1;
    let n = values.min(GOAL_GUESS_BRACKETS as u64);
    let (base, extra) = (values / n, values % n);
    let mut lo = 0;
    (0..n)
        .map(|i| {
            let hi = lo + base + u64::from(i < extra) - 1;
            let b = (lo, hi);
            lo = hi + 1;
            b
        })
        .collect()
}

fn bracket_label(lo: u64, hi: u64) -> String {
    match (lo == hi, hi) {
        (true, 1) => "1 goal".into(),
        (true, n) => format!("{n} goals"),
        (false, _) => format!("{lo}–{hi} goals"),
    }
}

/// DER-78: "How many 2026 goals did Rose crush?", one bracket per choice
/// (in count order: the order says nothing about which one is right).
/// `None` when the card has no real goal (a single bracket would
/// give the answer away); that card is spotlighted without a guess.
fn goal_guess_round(card: &BingoCard, id: String) -> Option<ChoiceRound> {
    let (done, total) = card.goal_tally();
    let brackets = goal_brackets(total);
    if brackets.len() < 2 {
        return None;
    }
    let choices: Vec<ShowChoice> =
        brackets.iter().enumerate().map(|(i, (lo, hi))| ShowChoice { media: None, id: format!("c{i}"), label: bracket_label(*lo, *hi), member_id: None }).collect();
    let right = brackets.iter().position(|(lo, hi)| (*lo..=*hi).contains(&done)).unwrap_or(0);
    let close = [right.checked_sub(1), Some(right + 1)].into_iter().flatten().filter(|i| *i < choices.len()).map(|i| choices[i].id.clone()).collect();
    Some(ChoiceRound {
        prompt_id: None,
        id,
        kind: RoundKind::GoalGuess,
        title: format!("How many 2026 goals did {} crush?", card.name),
        body: Some("Lock in your guess before we stamp their live card!".into()),
        media: None,
        key: AnswerKey::GoalCount { correct: choices[right].id.clone(), close, actual: done },
        choices,
        allow_text: false,
        note: Some(format!("{} crushed {done} of {total} {}!", card.name, if total == 1 { "goal" } else { "goals" })),
        quote: None,
        sit_out: vec![],
        respondents: None,
    })
}

/// Everything one show run plays, built once at `show-start`. Round ids carry
/// only the public run number; every shuffle and line direction is seeded by
/// the run's secret nonce, so a round id says nothing about its answer.
#[derive(Debug, Clone, PartialEq)]
pub struct ShowDeck {
    credits: CreditPool,
    run: u64,
    members: Vec<(String, String)>,
    /// Include duplicate file aliases so a mid-show reassignment cannot expose them in Scrapbook.
    act1_photo_ids: BTreeSet<String>,
    photos: Vec<ShowChoice>,
    award_photos: Vec<ShowChoice>,
    meme_photos: Vec<ShowChoice>,
    receipts: Vec<ChoiceRound>,
    freeze: Vec<ChoiceRound>,
    hot_seat: Vec<ChoiceRound>,
    /// DER-78: one Goal Count Guess per Goal Bingo card (`goal_guess[i]` is
    /// about `bingo[i]`), played right before that card is stamped.
    /// `None` for a card with no real goal to guess.
    goal_guess: Vec<Option<ChoiceRound>>,
    bingo: Vec<BingoCard>,
    coop_seed: u64,
    /// D-30: picks Act 4's gadget name bank.
    spice: SpiceLevel,
    chatterbox: Option<(String, u64)>,
    night_owl: Option<(String, u64)>,
    /// Kept for older Forms import clients. All playable imports now play.
    pub act3_capped: Vec<CappedPool>,
}

/// An imported Act 3 pool (GM Studio's Google Forms import).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportPool {
    SurveySays,
    WhoWroteThat,
    MostLikely,
}

/// "N of M will play": an import pool the show's caps cut short.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CappedPool {
    pub pool: ImportPool,
    pub playing: usize,
    pub total: usize,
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
        .map(|(i, (label, member_id))| ShowChoice { media: None, id: format!("c{i}"), label, member_id })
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

#[cfg(test)]
fn photo_date(m: &SubmissionItem) -> Option<(u16, String)> {
    use chrono::Datelike;
    let iso = m.happened_at.as_deref()?;
    let date = chrono::NaiveDate::parse_from_str(iso, "%Y-%m-%d").ok()?;
    (m.kind == MediaKind::Photo && date.year() == 2026 && date.to_string() == iso).then(|| (date.ordinal() as u16, iso.to_owned()))
}

fn media_note(prefix: &str, name: &str, caption: &str) -> Option<String> {
    Some(if caption.is_empty() { format!("{prefix} {name}") } else { format!("{prefix} {name}: “{caption}”") })
}

fn date_points(diff: u16) -> i64 {
    match diff {
        0 => 1300,
        1..=120 => (i64::from(120 - diff) * 1000 / 120 / 50 * 50).max(50),
        _ => 0,
    }
}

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

/// Whole percents of `a` and `b` that always add up to 100 (`total > 0`).
#[cfg(test)]
fn split_percents(a: u32, b: u32) -> (u32, u32) {
    let p = share_percents(&[a, b]);
    (p[0], p[1])
}

/// Whole percents of `counts` that always add up to 100 (largest remainder;
/// an exact tie goes to the earlier side). All 0 when nobody answered.
fn share_percents(counts: &[u32]) -> Vec<u32> {
    let total: u64 = counts.iter().map(|c| u64::from(*c)).sum();
    if total == 0 {
        return vec![0; counts.len()];
    }
    let mut p: Vec<u64> = counts.iter().map(|c| u64::from(*c) * 100 / total).collect();
    let mut order: Vec<usize> = (0..counts.len()).collect();
    order.sort_by_key(|&i| (std::cmp::Reverse(u64::from(counts[i]) * 100 % total), i));
    let short = 100 - p.iter().sum::<u64>();
    for &i in order.iter().take(usize::try_from(short).unwrap_or(0)) {
        p[i] += 1;
    }
    p.into_iter().map(|x| u32::try_from(x).unwrap_or(100)).collect()
}

/// DER-76: a Would You Rather (DER-109: or a Wild Scenario's preset picks,
/// 2–6 sides) the family answered before the show. A strict minority of 1–2
/// on one side against a bigger side, with 2+ picks elsewhere, or the one
/// answer of a question only one person answered: Spot the Minority (odd one
/// out: vote WHO; they sit it out). Otherwise, ties included (a 2–2 split has
/// no minority): Read the Room (call the split: bet on the family's
/// majority; a tie awards every tied side). `None` (no picks) keeps the plain
/// live poll.
fn read_the_room(q: &SurveyQuestion, answers: &[&SurveyAnswer], members: &[(String, String)], id: String, seed: u64) -> Option<ChoiceRound> {
    let name_of = |a: &SurveyAnswer| members.iter().find(|(m, _)| *m == a.member_id).map_or_else(|| a.member_name.clone(), |(_, n)| n.clone());
    let mut seen = BTreeSet::new();
    let mut sides: Vec<Vec<SplitMember>> = vec![Vec::new(); q.choices.len()];
    for a in answers {
        let Some(side) = a.selected_choice.and_then(|i| sides.get_mut(usize::try_from(i).ok()?)) else { continue };
        if seen.insert(a.member_id.clone()) {
            side.push(SplitMember { member_id: a.member_id.clone(), name: clean_text(&name_of(a), 80) });
        }
    }
    let counts: Vec<u32> = sides.iter().map(|s| s.len() as u32).collect();
    let total: u32 = counts.iter().sum();
    if total == 0 || sides.len() < 2 {
        return None;
    }
    let percents = share_percents(&counts);
    let labels: Vec<String> = q.choices.iter().map(|c| clean_text(c, 280)).collect();
    let split = |choice_ids: Option<&[ShowChoice]>| -> Vec<SurveySplitSide> {
        sides
            .iter()
            .enumerate()
            .map(|(i, m)| SurveySplitSide {
                choice_id: choice_ids.and_then(|c| c.get(i)).map(|c| c.id.clone()),
                label: labels[i].clone(),
                count: counts[i],
                percent: percents[i],
                members: m.clone(),
            })
            .collect()
    };
    // The minority: the one smallest side anyone picked (DER-109: a lone answer, however it fell).
    let lone = total == 1;
    let smallest = counts.iter().filter(|c| **c > 0).min().copied().unwrap_or(0);
    let biggest = counts.iter().max().copied().unwrap_or(0);
    let minority = match positions_eq(&counts, smallest)[..] {
        [i] => Some(i),
        _ => None,
    };
    if let Some(minority) = minority {
        let small = &sides[minority];
        let big: Vec<SplitMember> = sides.iter().enumerate().filter(|(i, _)| *i != minority).flat_map(|(_, s)| s.clone()).collect();
        // The ballot needs a decoy beside the secret picker(s).
        let ballot_room = !big.is_empty() || members.iter().any(|(m, _)| small.iter().all(|s| s.member_id != *m));
        if ballot_room && (lone || (smallest < biggest && (1..=2).contains(&small.len()) && big.len() >= 2)) {
            // Ballot: the minority, then decoys (other pickers first, then the rest of the roster).
            let mut picks: Vec<ChoiceLabel> = small.iter().map(|m| (m.name.clone(), Some(m.member_id.clone()))).collect();
            let taken = |p: &[ChoiceLabel], id: &str| p.iter().any(|(_, m)| m.as_deref() == Some(id));
            for m in shuffled(big, seed) {
                if picks.len() < SPOT_CHOICES && !taken(&picks, &m.member_id) {
                    picks.push((m.name, Some(m.member_id)));
                }
            }
            for (mid, n) in shuffled(members.to_vec(), seed.rotate_left(11)) {
                if picks.len() < SPOT_CHOICES && !taken(&picks, &mid) {
                    picks.push((n, Some(mid)));
                }
            }
            let choices = make_choices(shuffled(picks, seed.rotate_left(29)));
            let correct: Vec<String> =
                choices.iter().filter(|c| small.iter().any(|m| Some(&m.member_id) == c.member_id.as_ref())).map(|c| c.id.clone()).collect();
            let n = small.len();
            let names: Vec<&str> = small.iter().map(|m| m.name.as_str()).collect();
            return Some(ChoiceRound {
                prompt_id: None,
                id,
                kind: RoundKind::SpotTheMinority,
                title: clean_text(&q.prompt, 280),
                body: Some(match lone {
                    true => format!("Someone in the family picked “{}”! Who was it?", labels[minority]),
                    false => format!("{n} {} secretly picked “{}”! Who was it?", if n == 1 { "person" } else { "people" }, labels[minority]),
                }),
                media: None,
                choices,
                allow_text: false,
                note: Some(format!("It was {}!", names.join(" & "))),
                key: AnswerKey::Minority { correct, split: split(None) },
                quote: None,
                sit_out: vec![],
                respondents: Some(total),
            });
        }
    }
    let choices = make_choices(labels.iter().map(|l| (l.clone(), None)).collect());
    let tops = positions_eq(&counts, biggest);
    let note = match tops[..] {
        [i] => format!("The family picked “{}” ({}%)", labels[i], percents[i]),
        _ if counts.len() == 2 => "Dead even: the family split 50/50!".to_string(),
        _ => format!("A tie at the top: {}!", tops.iter().map(|i| format!("“{}”", labels[*i])).collect::<Vec<_>>().join(" & ")),
    };
    Some(ChoiceRound {
        prompt_id: None,
        id,
        kind: RoundKind::ReadTheRoom,
        title: clean_text(&q.prompt, 280),
        body: Some("Read the Room! Which side did the family pick?".into()),
        media: None,
        allow_text: false,
        note: Some(note),
        key: AnswerKey::ReadRoom { counts: counts.clone(), split: split(Some(&choices)) },
        choices,
        quote: None,
        sit_out: vec![],
        respondents: Some(total),
    })
}

/// The indexes of `counts` equal to `n`.
fn positions_eq(counts: &[u32], n: u32) -> Vec<usize> {
    counts.iter().enumerate().filter(|(_, c)| **c == n).map(|(i, _)| i).collect()
}

/// The answers' share of 100 points (largest remainder; each at least 1),
/// in the counts' order.
fn board_points(counts: &[u32]) -> Vec<u32> {
    let total: u64 = counts.iter().map(|c| u64::from(*c)).sum();
    if total == 0 {
        return vec![0; counts.len()];
    }
    let budget = u64::from(crate::feud_boards::BOARD_POINTS_TOTAL);
    let mut points: Vec<u64> = counts.iter().map(|c| u64::from(*c) * budget / total).collect();
    let mut order: Vec<usize> = (0..counts.len()).collect();
    order.sort_by_key(|i| std::cmp::Reverse(u64::from(counts[*i]) * budget % total));
    let mut left = budget - points.iter().sum::<u64>();
    for i in order.iter().cycle().take(counts.len() * 2) {
        if left == 0 {
            break;
        }
        points[*i] += 1;
        left -= 1;
    }
    // Every answer on the board is worth something.
    for i in 0..points.len() {
        if points[i] == 0 {
            if let Some(big) = (0..points.len()).max_by_key(|j| points[*j]) {
                points[big] -= 1;
                points[i] = 1;
            }
        }
    }
    points.into_iter().map(|p| p as u32).collect()
}

/// DER-77: a Most Likely To question 2+ different people were named for
/// plays as a Family Feud board: the top 3 (or 2) names, worth their share of
/// the family's votes. Fewer than 2 names: `None` (the classic live vote).
fn most_likely_board(q: &SurveyQuestion, answers: &[&SurveyAnswer], members: &[(String, String)], id: String) -> Option<ChoiceRound> {
    // One vote per (voter, person), so an imported Forms ballot that
    // names two people counts for both, and naming one person twice counts once.
    let mut votes = BTreeSet::new();
    let mut tally: BTreeMap<&str, u32> = BTreeMap::new();
    for a in answers {
        let Some(t) = a.target_member_id.as_deref().filter(|t| members.iter().any(|(m, _)| m == t)) else { continue };
        if votes.insert((a.member_id.as_str(), t)) {
            *tally.entry(t).or_default() += 1;
        }
    }
    if tally.len() < 2 {
        return None;
    }
    let mut ranked: Vec<(&str, u32)> = tally.into_iter().collect();
    // Most votes first; ties by roster order.
    let pos = |id: &str| members.iter().position(|(m, _)| m == id).unwrap_or(usize::MAX);
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| pos(a.0).cmp(&pos(b.0))));
    ranked.truncate(3);
    let points = board_points(&ranked.iter().map(|(_, n)| *n).collect::<Vec<_>>());
    let mut board: Vec<FeudBoardAnswer> = ranked
        .iter()
        .zip(points)
        .map(|((id, _), points)| FeudBoardAnswer { label: members.iter().find(|(m, _)| m == id).map_or_else(String::new, |(_, n)| n.clone()), points })
        .collect();
    board.sort_by(|a, b| b.points.cmp(&a.points));
    Some(ChoiceRound {
        prompt_id: None,
        id,
        kind: RoundKind::FamilyFeud,
        title: clean_text(&q.prompt, 280),
        body: Some(format!("Top {} on the pregame survey", board.len())),
        media: None,
        choices: vec![],
        allow_text: false,
        key: AnswerKey::Board { answers: board, author: None, most_likely: true },
        note: Some("Most Likely To · Survey Says!".into()),
        quote: None,
        sit_out: vec![],
        respondents: Some(votes.iter().map(|(voter, _)| *voter).collect::<BTreeSet<_>>().len() as u32),
    })
}

/// The roster name of `id` (cleaned), or `fallback`.
fn roster_name(members: &[(String, String)], id: &str, fallback: &str) -> String {
    clean_text(members.iter().find(|(m, _)| m == id).map_or(fallback, |(_, n)| n.as_str()), 80)
}

/// DER-109: a Most Likely To the family answered but named only one person
/// for plays as call the split: "who did the family name?". The voters
/// know, so they sit it out. `None` without a vote for someone on the roster
/// (the live vote), with 2+ people named (a board), or with no decoy.
fn most_likely_verdict(q: &SurveyQuestion, answers: &[&SurveyAnswer], members: &[(String, String)], id: String, seed: u64) -> Option<ChoiceRound> {
    let known = |id: &str| members.iter().any(|(m, _)| m == id);
    let mut named: BTreeSet<&str> = BTreeSet::new();
    let mut seen = BTreeSet::new();
    let mut voters: Vec<SplitMember> = Vec::new();
    for a in answers {
        let Some(t) = a.target_member_id.as_deref().filter(|t| known(t)) else { continue };
        named.insert(t);
        if seen.insert(a.member_id.as_str()) {
            voters.push(SplitMember { member_id: a.member_id.clone(), name: roster_name(members, &a.member_id, &a.member_name) });
        }
    }
    let target = match named.into_iter().collect::<Vec<_>>()[..] {
        [t] => t,
        _ => return None,
    };
    let target_name = roster_name(members, target, "");
    let mut picks: Vec<ChoiceLabel> = vec![(target_name.clone(), Some(target.to_string()))];
    let decoys: Vec<ChoiceLabel> = members.iter().filter(|(m, _)| m != target).map(|(m, n)| (clean_text(n, 80), Some(m.clone()))).collect();
    picks.extend(shuffled(decoys, seed).into_iter().take(SPOT_CHOICES - 1));
    if picks.len() < 2 {
        return None;
    }
    let choices = make_choices(shuffled(picks, seed.rotate_left(13)));
    let correct = choice_id_where(&choices, |c| c.member_id.as_deref() == Some(target))?;
    let n = voters.len() as u32;
    Some(ChoiceRound {
        prompt_id: None,
        id,
        kind: RoundKind::MostLikely,
        title: clean_text(&q.prompt, 280),
        body: Some(match n {
            1 => "Someone answered this before the show. Who did they name?".into(),
            _ => format!("All {n} family members who answered named the same person! Who?"),
        }),
        media: None,
        allow_text: false,
        key: AnswerKey::Minority {
            correct: vec![correct.clone()],
            split: vec![SurveySplitSide { choice_id: Some(correct), label: target_name.clone(), count: n, percent: 100, members: voters.clone() }],
        },
        choices,
        note: Some(format!("The family named {target_name}!")),
        quote: None,
        sit_out: voters.into_iter().map(|v| v.member_id).collect(),
        respondents: Some(n),
    })
}

/// DER-109: whose answer is this? One free-text pregame answer (a Wild
/// Scenario write-in) on screen, and the family guesses who wrote it: the
/// author, other people who answered, then the rest of the roster. The author
/// sits it out. `None` without a write-in from someone on the roster.
fn whose_answer(q: &SurveyQuestion, answers: &[&SurveyAnswer], members: &[(String, String)], id: String, seed: u64) -> Option<ChoiceRound> {
    let known = |id: &str| members.iter().any(|(m, _)| m == id);
    let written: Vec<(&SurveyAnswer, String)> = answers
        .iter()
        .filter(|a| known(&a.member_id))
        .filter_map(|a| Some((*a, clean_text(a.custom_answer.as_deref()?, 280))))
        .filter(|(_, t)| !t.is_empty())
        .collect();
    let (pick, text) = written.get(usize::try_from(seed % written.len().max(1) as u64).unwrap_or(0))?;
    let author = pick.member_id.as_str();
    let author_name = roster_name(members, author, &pick.member_name);
    let respondents: BTreeSet<&str> = answers.iter().map(|a| a.member_id.as_str()).collect();
    let mut picks: Vec<ChoiceLabel> = vec![(author_name.clone(), Some(author.to_string()))];
    let others = |answered: bool| -> Vec<ChoiceLabel> {
        members
            .iter()
            .filter(|(m, _)| m != author && respondents.contains(m.as_str()) == answered)
            .map(|(m, n)| (clean_text(n, 80), Some(m.clone())))
            .collect()
    };
    for d in shuffled(others(true), seed.rotate_left(5)).into_iter().chain(shuffled(others(false), seed.rotate_left(19))) {
        if picks.len() < SPOT_CHOICES {
            picks.push(d);
        }
    }
    if picks.len() < 2 {
        return None;
    }
    let choices = make_choices(shuffled(picks, seed.rotate_left(31)));
    let correct = choice_id_where(&choices, |c| c.member_id.as_deref() == Some(author))?;
    Some(ChoiceRound {
        prompt_id: None,
        id,
        kind: RoundKind::WhoWroteThat,
        title: clean_text(&q.prompt, 280),
        body: Some("Someone wrote this in on the pregame survey. Whose answer is it?".into()),
        media: None,
        choices,
        allow_text: false,
        key: AnswerKey::Correct(correct),
        note: Some(format!("Written by {author_name}")),
        quote: Some(text.clone()),
        sit_out: vec![author.to_string()],
        respondents: Some(respondents.len() as u32),
    })
}

// Who Wrote That fills missing decoys from the roster, so only the
// author and one other member must be available.
fn playable_authors<'a>(bank: &'a crate::feud::FeudBank, members: &'a [(String, String)])
    -> impl Iterator<Item = (&'a crate::feud::WhoWroteThatRound, &'a str)> {
    bank.who_wrote_that.iter().filter_map(|q| {
        let (_, author) = members.iter().find(|(id, _)| *id == q.author_member_id)?;
        members.iter().any(|(id, _)| *id != q.author_member_id).then_some((q, author.as_str()))
    })
}

pub(crate) fn playable_surveys(bank: &crate::feud::FeudBank) -> impl Iterator<Item = &crate::feud::SurveySaysRound> {
    bank.survey_says.iter().filter(|q| q.answers.len() >= 2 && q.answers.iter().any(|a| a.count > 0))
}

pub(crate) fn playable_imported_feud_rounds(feud: &crate::feud::FeudBank, members: &[(String, String)]) -> usize {
    playable_authors(feud, members).count() + playable_surveys(feud).count()
}

fn prompt_non_player_name<'a>(p: &'a PromptSubmission, members: &[(String, String)]) -> Option<&'a str> {
    if !matches!(p.category, PromptCategory::Quote | PromptCategory::AwardNomination)
        || p.about_member_id.as_ref().is_some_and(|id| members.iter().any(|(m, _)| m == id))
    {
        return None;
    }
    p.about_name.as_deref().map(str::trim).filter(|name| !name.is_empty())
}

fn name_parts(name: &str) -> Vec<String> {
    std::iter::once(name.to_owned())
        .chain(name.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_owned))
        .collect()
}

fn caption_key(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

fn normalized_guess(text: &str) -> String {
    text.to_lowercase().replace(|c: char| !c.is_alphanumeric() && !c.is_whitespace(), "")
        .split_whitespace().collect::<Vec<_>>().join(" ")
}

fn prompt_subject<'a>(p: &'a PromptSubmission, members: &[(String, String)]) -> &'a str {
    if matches!(p.category, PromptCategory::Quote | PromptCategory::AwardNomination) {
        if let Some(id) = &p.about_member_id {
            if members.iter().any(|(m, _)| m == id) {
                return id;
            }
        }
    }
    &p.member_id
}

fn is_freeze(m: &SubmissionItem) -> bool {
    m.kind == MediaKind::Video && (m.assigned_act == AssignedAct::FreezeFrame
        || (m.assigned_act == AssignedAct::Unassigned && m.freeze_at_sec.is_some()))
}

// Keep first-seen member order and store order within each member's queue.
fn round_robin<'a, T: 'a>(items: impl Iterator<Item = &'a T>, member: impl Fn(&T) -> &str) -> Vec<&'a T> {
    let mut indices = BTreeMap::new();
    let mut queues: Vec<std::collections::VecDeque<&T>> = Vec::new();
    for item in items {
        let index = *indices.entry(member(item)).or_insert_with(|| {
            queues.push(Default::default());
            queues.len() - 1
        });
        queues[index].push_back(item);
    }
    let mut out = Vec::new();
    while !queues.is_empty() {
        out.extend(queues.iter_mut().filter_map(|q| q.pop_front()));
        queues.retain(|q| !q.is_empty());
    }
    out
}

enum Receipt<'a> {
    Media(&'a SubmissionItem),
    Prompt(&'a PromptSubmission),
}

fn plan_receipts<'a>(media: &'a [SubmissionItem], prompts: &'a [PromptSubmission]) -> Vec<Receipt<'a>> {
    let media = |act| media.iter().filter(move |m| m.status != SubmissionStatus::Rejected && m.assigned_act == act && !is_freeze(m));
    let prompts = |act| prompts.iter().filter(move |p| p.status != SubmissionStatus::Rejected && p.assigned_act == act
        && p.category != PromptCategory::InsideJoke && (act != AssignedAct::Unassigned || p.category == PromptCategory::Quote));
    let plan: Vec<_> = media(AssignedAct::Receipts).map(Receipt::Media)
        .chain(prompts(AssignedAct::Receipts).map(Receipt::Prompt))
        .chain(round_robin(media(AssignedAct::Unassigned), |m| &m.member_id).into_iter().map(Receipt::Media))
        .collect();
    if plan.is_empty() {
        round_robin(prompts(AssignedAct::Unassigned), |p| &p.member_id).into_iter().map(Receipt::Prompt).collect()
    } else {
        plan
    }
}

fn receipt_photo_ids(plan: &[Receipt<'_>]) -> BTreeSet<String> {
    plan.iter().filter_map(|item| match item {
        Receipt::Media(m) if m.kind == MediaKind::Photo => Some(m.id.clone()),
        _ => None,
    }).collect()
}

pub(crate) fn selected_act1_photo_ids(media: &[SubmissionItem], prompts: &[PromptSubmission]) -> BTreeSet<String> {
    receipt_photo_ids(&plan_receipts(media, prompts))
}

pub(crate) fn scrapbook_photos<'a>(media: &'a [SubmissionItem], prompts: &[PromptSubmission]) -> Vec<&'a SubmissionItem> {
    let used = selected_act1_photo_ids(media, prompts);
    let photos = media.iter().filter(|m| m.kind == MediaKind::Photo && m.status != SubmissionStatus::Rejected
        && m.assigned_act != AssignedAct::Jeopardy && !used.contains(&m.id));
    photos.clone().filter(|m| m.assigned_act == AssignedAct::Scrapbook)
        .chain(round_robin(photos.filter(|m| m.assigned_act != AssignedAct::Scrapbook), |m| &m.member_id))
        .collect()
}

pub(crate) fn lore(prompts: &[PromptSubmission]) -> Vec<String> {
    prompts.iter().filter(|p| p.status == SubmissionStatus::Approved && p.category == PromptCategory::InsideJoke)
        .map(|p| p.answer_text.clone()).collect()
}

#[derive(Debug, Clone, Default, PartialEq)]
struct CreditPool {
    superlatives: Vec<(String, Superlative)>,
    highlights: Vec<(String, Highlight)>,
    lore: Vec<String>,
}

impl CreditPool {
    fn unplayed(&self, played: &BTreeSet<String>) -> Credits {
        Credits {
            superlatives: self.superlatives.iter().filter(|(id, _)| !played.contains(id)).map(|(_, s)| s.clone()).collect(),
            highlights: self.highlights.iter().filter(|(id, _)| !played.contains(id)).map(|(_, h)| h.clone()).collect(),
            lore: self.lore.clone(),
        }
    }
}

fn credits(src: &DeckSource) -> CreditPool {
    let mut credits = CreditPool { lore: lore(&src.prompts), ..Default::default() };
    for p in src.prompts.iter().filter(|p| p.status == SubmissionStatus::Approved) {
        let id = src.members.iter().find(|(id, _)| id == &p.member_id).map(|(id, _)| id.clone());
        let author = roster_name(&src.members, &p.member_id, &p.member_name);
        match p.category {
            PromptCategory::AwardNomination => {
                let nominee = prompt_non_player_name(p, &src.members).map(str::to_owned)
                    .unwrap_or_else(|| roster_name(&src.members, prompt_subject(p, &src.members), &p.member_name));
                credits.superlatives.push((p.id.clone(), Superlative {
                    award: p.answer_text.clone(), nominee_name: nominee, nominator_name: author, nominator_member_id: id,
                }));
            }
            PromptCategory::BragOrDisaster => credits.highlights.push((p.id.clone(), Highlight {
                text: p.answer_text.clone(), author_name: author, author_member_id: id,
            })),
            _ => {}
        }
    }
    credits
}

// The deck keeps submitters for scoring. Only the letter and photo go on the ballot.
fn photo_choices<'a>(pool: impl Iterator<Item = &'a ShowChoice>) -> Vec<ShowChoice> {
    let mut seen = BTreeSet::new();
    pool.filter(|c| c.media.as_ref().is_some_and(|m| seen.insert(&m.media_id))).take(4)
        .enumerate().map(|(i, c)| ShowChoice {
            id: format!("c{i}"), label: ["A", "B", "C", "D"][i].into(), ..c.clone()
        }).collect()
}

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
        let write_in = |p: &PromptSubmission, id: String, kind: RoundKind| {
            let name = prompt_non_player_name(p, &members)?;
            let parts = name_parts(name);
            let blank = |text: &str| jeopardy_play::redact(&clean_text(text, 280), &parts);
            let (question, mut note) = if p.category == PromptCategory::Quote {
                ("Who said this?", format!("Said by {name}"))
            } else {
                ("Who was nominated for this?", format!("Nominated: {name}"))
            };
            let receipts = kind == RoundKind::FunnyPrompt;
            if !receipts && p.category == PromptCategory::AwardNomination {
                note.push_str(&format!(" — by {}", roster_name(&members, &p.member_id, &p.member_name)));
            }
            if receipts {
                note.push_str(&format!(" (submitted by {})", p.member_name));
            }
            let context = blank(&p.prompt_text);
            let quote = blank(&p.answer_text);
            Some(ChoiceRound {
                prompt_id: Some(p.id.clone()),
                id, kind, title: if receipts || context.is_empty() { question.into() } else { context.clone() },
                body: receipts.then(|| format!("{context}\n“{quote}”")),
                quote: (!receipts).then_some(quote), media: None, choices: vec![], allow_text: true,
                key: AnswerKey::TextMatch { answer: name.into() }, note: Some(note), sit_out: vec![], respondents: None,
            })
        };
        let live_media: Vec<&SubmissionItem> = src.media.iter().filter(|m| m.status != SubmissionStatus::Rejected).collect();
        let media_of = |m: &SubmissionItem, freeze: bool| ShowMedia {
            media_id: m.id.clone(),
            kind: m.kind,
            url: m.media_url.clone(),
            caption: None,
            freeze_at_sec: if freeze { m.freeze_at_sec.filter(|s| s.is_finite() && *s >= 0.0) } else { None },
        };

        // Act 1: Receipts.
        let act1 = plan_receipts(&src.media, &src.prompts);
        let act1_photo_ids = receipt_photo_ids(&act1);
        let board = jeopardy_play::build_board(src, &members, &live_media, &act1_photo_ids, nonce);
        let reserved: BTreeSet<String> = board.iter().flat_map(|c| &c.clues).filter_map(|c| c.prompt_id.clone()).collect();
        // Keep the first slot for identical files, preferring a captioned copy.
        // Missing files have no digest and must not collapse into one another.
        let mut images: Vec<&SubmissionItem> = Vec::new();
        let mut slots = BTreeMap::new();
        for item in &act1 {
            let Receipt::Media(m) = item else { continue };
            if m.kind != MediaKind::Photo { continue; }
            if let Some(hash) = src.media_hashes.get(&m.id) {
                let slot = *slots.entry(hash).or_insert(images.len());
                if let Some(first) = images.get_mut(slot) {
                    if first.caption.trim().is_empty() && !m.caption.trim().is_empty() { *first = m; }
                    continue;
                }
            }
            images.push(m);
        }
        let photos: Vec<_> = images.iter().map(|m| {
            let text = clean_text(&m.caption, MAX_TEXT_ANSWER_CHARS);
            let media = ShowMedia { caption: (!text.is_empty()).then_some(text), ..media_of(m, false) };
            ShowChoice { media: Some(media), member_id: Some(m.member_id.clone()), id: String::new(), label: String::new() }
        }).collect();
        let award_count = photos.len().saturating_sub(2).clamp(1, 4);
        let mut award_photos = shuffled(photos.clone(), mix(nonce, "act1-photos"));
        let split = award_count * 4; let meme_photos = if split < award_photos.len() { award_photos.split_off(split) } else { Vec::new() };
        let mut receipts = Vec::new();
        let photo_round = |index, kind, title: &str, choices, key| ChoiceRound {
            id: rid("a1", index), kind, title: title.into(), choices, key, media: None, prompt_id: None,
            body: None, allow_text: false, note: None, quote: None, sit_out: vec![], respondents: None,
        };
        if photos.len() >= 2 {
            let awards = ["Best Album Cover of 2026", "Most Chaotic Energy", "Needs the Most Explanation", "Purest Wholesome Vibe"];
            for (i, title) in (0..award_count).zip(awards) {
                let start = i * 4 % award_photos.len();
                let choices = photo_choices(award_photos[start..].iter().chain(&award_photos[..start]));
                receipts.push(photo_round(receipts.len(), RoundKind::PhotoAward, title, choices, AnswerKey::Majority));
            }
            let prompts = ["When someone says “one more family photo”", "Me pretending I know what’s going on",
                "When the family group chat goes quiet", "POV: you’re about to make a questionable decision"];
            for (title, _) in prompts.into_iter().zip(photos.chunks_exact(2)) {
                let seed = mix(nonce, &rid("a1", receipts.len()));
                receipts.push(photo_round(receipts.len(), RoundKind::PhotoMeme, title, vec![], AnswerKey::Meme { seed }));
            }
            receipts.push(photo_round(receipts.len(), RoundKind::PhotoOfTheYear, "2026 Photo of the Year", photo_choices(award_photos.iter()), AnswerKey::Majority));
        }
        // A lone photo plays WhoSubmitted. With none, retain the prompt/video plan.
        let fallback = match images.as_slice() {
            [] => act1,
            [only] => vec![Receipt::Media(only)],
            _ => vec![],
        };
        for item in fallback {
            let id = rid("a1", receipts.len());
            let seed = mix(nonce, &id);
            let m = match item {
                Receipt::Media(m) => m,
                Receipt::Prompt(p) => {
                    if reserved.contains(&p.id) { continue; }
                    if let Some(round) = write_in(p, id.clone(), RoundKind::FunnyPrompt) {
                        receipts.push(round);
                        continue;
                    }
                    let subject = prompt_subject(p, &members);
                    let name = members.iter().find(|(id, _)| id == subject).map_or(&p.member_name, |(_, n)| n);
                    let (title, note) = match p.category {
                        PromptCategory::Quote if subject != p.member_id =>
                            ("Who said this?", format!("Said by {name} (submitted by {})", p.member_name)),
                        PromptCategory::AwardNomination if subject != p.member_id =>
                            ("Who was nominated for this?", format!("Nominated: {name} (by {})", p.member_name)),
                        _ => ("Who wrote this?", format!("Written by {}", p.member_name)),
                    };
                    let choices = member_choices(subject, name, seed);
                    let Some(correct) = choice_id_where(&choices, |c| c.member_id.as_deref() == Some(subject)) else { continue };
                    receipts.push(ChoiceRound {
                        prompt_id: Some(p.id.clone()),
                        id, kind: RoundKind::FunnyPrompt, title: title.into(),
                        body: Some(format!("{}\n“{}”", clean_text(&p.prompt_text, 280), clean_text(&p.answer_text, 280))),
                        media: None, choices, allow_text: false, key: AnswerKey::Correct(correct), note: Some(note),
                        quote: None, sit_out: vec![], respondents: None,
                    });
                    continue;
                }
            };
            let caption = clean_text(&m.caption, MAX_TEXT_ANSWER_CHARS);
            {
                let choices = member_choices(&m.member_id, &m.member_name, seed);
                let Some(correct) = choice_id_where(&choices, |c| c.member_id.as_deref() == Some(m.member_id.as_str())) else { continue };
                receipts.push(ChoiceRound {
                    prompt_id: None,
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
                    sit_out: vec![],
                    respondents: None,
                });
            }
        }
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
                    prompt_id: None,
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
                    sit_out: vec![],
                    respondents: None,
                });
            }
        }

        // Act 2: Freeze Frame.
        let mut freeze = Vec::new();
        for m in live_media.iter().copied().filter(|m| is_freeze(m)) {
            let id = rid("a2", freeze.len());
            let seed = mix(nonce, &id);
            let caption = clean_text(&m.caption, MAX_TEXT_ANSWER_CHARS);
            let key = AnswerKey::Sentence { truth: None, author_name: None, seed, max_chars: MAX_TEXT_ANSWER_CHARS, preloaded: vec![] };
            freeze.push(ChoiceRound {
                prompt_id: None,
                id,
                kind: RoundKind::FreezeFrame,
                title: m.trivia_prompt.as_deref().map(|t| clean_text(t, 280)).filter(|t| !t.is_empty()).unwrap_or_else(|| "What happens next?".into()),
                body: None,
                media: Some(media_of(m, true)),
                choices: vec![],
                allow_text: false,
                key,
                note: media_note("Clip from", &m.member_name, &caption),
                quote: None,
                sit_out: vec![],
                respondents: None,
            });
        }
        let no_clips = freeze.is_empty();
        if no_clips {
            for (i, (title, body)) in FALLBACK_SCENES.iter().enumerate() {
                let id = rid("a2", i);
                let seed = mix(nonce, &id);
                freeze.push(ChoiceRound {
                    prompt_id: None,
                    id,
                    kind: RoundKind::FreezeFrame,
                    title: (*title).into(),
                    body: Some((*body).into()),
                    media: None,
                    choices: vec![],
                    allow_text: false,
                    key: AnswerKey::Sentence { truth: None, author_name: None, seed, max_chars: MAX_TEXT_ANSWER_CHARS, preloaded: vec![] },
                    note: Some("Roll the imaginary tape!".into()),
                    quote: None,
                    sit_out: vec![],
                    respondents: None,
                });
            }
        }

        // With no clips, pre-answered WYR and Open Wall play in Act 2.
        let split_questions = |qs: &[SurveyQuestion], survey: &mut Vec<ChoiceRound>| -> Vec<ChoiceRound> {
            let mut out = Vec::new();
            for q in qs {
                if q.kind == SurveyQuestionKind::Open { continue; }
                let answers: Vec<&SurveyAnswer> = src.survey_answers.iter().filter(|a| a.question_id == q.id).collect();
                // DER-109: a question the family answered before the show is
                // never asked again: it plays as a results round.
                // DER-77: Wild Scenarios no longer play as their own rounds
                // (their answers still feed Personal Jeopardy's Survey Secrets);
                // DER-109: a write-in plays as "whose answer is this?"; preset
                // picks alone, as odd one out or call the split (like a Would You Rather).
                if q.kind == SurveyQuestionKind::Scenario {
                    let whose = whose_answer(q, &answers, &members, rid("a3", out.len()), mix(nonce, &format!("whose:{}", q.id)));
                    out.extend(whose.or_else(|| read_the_room(q, &answers, &members, rid("a3", out.len()), mix(nonce, &format!("scenario:{}", q.id)))));
                    continue;
                }
                // DER-77: a Most Likely To the family answered (2+ people named)
                // plays as a Family Feud board of its top picks; DER-109: one
                // person named, as the family's verdict.
                if q.kind == SurveyQuestionKind::MostLikely {
                    let poll_id = rid("a3", out.len());
                    let verdict = || most_likely_verdict(q, &answers, &members, poll_id.clone(), mix(nonce, &format!("verdict:{}", q.id)));
                    if let Some(r) = most_likely_board(q, &answers, &members, poll_id.clone()).or_else(verdict) {
                        out.push(r);
                        continue;
                    }
                }
                // DER-76: a Would You Rather the family already answered plays
                // as Spot the Minority or Read the Room instead of a live poll
                // (DER-109: from its first answer).
                if q.kind == SurveyQuestionKind::Wyr && q.choices.len() == 2 {
                    if let Some(r) = read_the_room(q, &answers, &members, rid("a3", out.len()), mix(nonce, &format!("wyr:{}", q.id))) {
                        if no_clips { survey.push(r); } else { out.push(r); }
                        continue;
                    }
                }
                let (kind, labels, counts): (RoundKind, Vec<ChoiceLabel>, Vec<u32>) = match q.kind {
                    SurveyQuestionKind::Open => continue,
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
                    prompt_id: None,
                    id: rid("a3", out.len()),
                    kind,
                    title: q.prompt.clone(),
                    body: None,
                    media: None,
                    choices: make_choices(labels),
                    allow_text: false,
                    key: AnswerKey::Survey { counts, custom },
                    note: None,
                    quote: None,
                    sit_out: vec![],
                    respondents: None,
                });
            }
            out
        };
        // D-27: imported Family Feud rounds, interleaved with the survey deck.
        let name_of_member = |id: &str| members.iter().find(|(m, _)| m == id).map(|(_, n)| n.clone());
        let mut who_wrote: Vec<ChoiceRound> = Vec::new();
        for p in src.prompts.iter().filter(|p| p.status == SubmissionStatus::Approved && p.assigned_act == AssignedAct::HotSeat
            && p.category != PromptCategory::InsideJoke) {
            if reserved.contains(&p.id) { continue; }
            let quote = clean_text(&p.answer_text, 280);
            if quote.is_empty() {
                continue;
            }
            if let Some(round) = write_in(p, String::new(), RoundKind::WhoWroteThat) {
                who_wrote.push(round);
                continue;
            }
            let subject = prompt_subject(p, &members);
            let Some(name) = name_of_member(subject) else { continue };
            let (label, note) = match p.category {
                PromptCategory::Quote => ("Funny Quote", format!("Said by {name}")),
                PromptCategory::AwardNomination => ("Award Nomination", format!("Nominated: {name} — by {}", roster_name(&members, &p.member_id, &p.member_name))),
                PromptCategory::BragOrDisaster => ("Brag or Disaster", format!("Written by {name}")),
                PromptCategory::InsideJoke => ("Inside Joke", format!("Written by {name}")),
            };
            let title = clean_text(&p.prompt_text, 280);
            let choices = member_choices(subject, &name, mix(nonce, &format!("prompt:{}", p.id)));
            let Some(correct) = choice_id_where(&choices, |c| c.member_id.as_deref() == Some(subject)) else { continue };
            who_wrote.push(ChoiceRound {
                prompt_id: Some(p.id.clone()),
                id: String::new(), kind: RoundKind::WhoWroteThat, title: if title.is_empty() { label.into() } else { title },
                body: None, media: None, choices, allow_text: false, key: AnswerKey::Correct(correct),
                note: Some(note), quote: Some(quote), sit_out: vec![], respondents: None,
            });
        }
        for (q, author) in playable_authors(&src.feud, &members) {
            let seed = mix(nonce, &format!("wwt:{}", q.id));
            let mut picks: Vec<ChoiceLabel> = vec![(author.to_owned(), Some(q.author_member_id.clone()))];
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
            let choices = make_choices(shuffled(picks, seed.rotate_left(23)));
            let Some(correct) = choice_id_where(&choices, |c| c.member_id.as_deref() == Some(q.author_member_id.as_str())) else { continue };
            who_wrote.push(ChoiceRound {
                prompt_id: None,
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
                sit_out: vec![],
                respondents: None,
            });
        }
        let mut survey_says: Vec<ChoiceRound> = Vec::new();
        for q in playable_surveys(&src.feud) {
            let mut ranked: Vec<&crate::feud::SurveySaysAnswer> = q.answers.iter().collect();
            ranked.sort_by(|a, b| b.count.cmp(&a.count));
            ranked.truncate(SURVEY_SAYS_CHOICES);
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
                prompt_id: None,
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
                sit_out: vec![],
                respondents: None,
            });
        }
        let mut survey = Vec::new();
        let mut hot_from = |qs: &[SurveyQuestion]| split_questions(qs, &mut survey);
        let mut classic = hot_from(&src.survey_questions);
        let mut open_walls = Vec::new();
        for q in src.survey_questions.iter().filter(|q| q.kind == SurveyQuestionKind::Open) {
            let mut seen = BTreeSet::new();
            let preloaded: Vec<_> = src.survey_answers.iter().filter(|a| a.question_id == q.id).filter_map(|a| {
                let name = name_of_member(&a.member_id)?;
                let text = clean_text(a.custom_answer.as_deref()?, MAX_TEXT_ANSWER_CHARS);
                (!text.is_empty() && seen.insert(&a.member_id)).then(|| (a.member_id.clone(), name, text))
            }).collect();
            if preloaded.len() < 2 { continue; }
            open_walls.push(ChoiceRound {
                prompt_id: None,
                id: rid("a3", open_walls.len()), kind: RoundKind::OpenWall, title: clean_text(&q.prompt, 280),
                body: None, media: None, choices: vec![], allow_text: false, respondents: Some(preloaded.len() as u32),
                key: AnswerKey::Sentence { truth: None, author_name: None, seed: mix(nonce, &format!("open:{}", q.id)), max_chars: MAX_TEXT_ANSWER_CHARS, preloaded },
                note: None, quote: None, sit_out: vec![],
            });
        }
        // Keep an import if the local question did not collect enough answers to play.
        survey_says.retain(|round| !open_walls.iter().any(|wall| wall.title.eq_ignore_ascii_case(&round.title)));
        // Approved pitches and explicit GM boards only.
        let pitched: Vec<ChoiceRound> = src
            .feud_boards
            .iter()
            .filter(|b| !src.survey_questions.iter().any(|q| q.kind == SurveyQuestionKind::Open
                && (q.id == b.id || q.prompt.trim().eq_ignore_ascii_case(b.prompt.trim()))))
            .filter_map(|b| crate::feud_boards::playable_board(b).map(|pa| (b, pa)))
            .map(|(b, (prompt, answers))| {
                let author = b.author_member_id.as_deref().and_then(|a| name_of_member(a).map(|n| (a.to_string(), n)));
                ChoiceRound {
                    prompt_id: None,
                    id: String::new(),
                    kind: RoundKind::FamilyFeud,
                    title: prompt,
                    body: Some(format!("Top {} answers on the board", answers.len())),
                    media: None,
                    choices: vec![],
                    allow_text: false,
                    note: author.as_ref().map(|(_, n)| format!("Pitched by {n}")),
                    key: AnswerKey::Board {
                        answers,
                        author: author.map(|(id, _)| id),
                        most_likely: false,
                    },
                    quote: None,
                    sit_out: vec![],
                    respondents: None,
                }
            })
            .collect();
        // DER-79: Finish the Sentence rounds.
        let sentences: Vec<ChoiceRound> = src
            .sentence_starters
            .iter()
            .filter_map(|s| crate::sentence_starters::playable_starter(&s.text).map(|text| (s, text)))
            .map(|(s, text)| {
                let author_name = s.author_member_id.as_deref().and_then(name_of_member);
                ChoiceRound {
                    prompt_id: None,
                    id: String::new(),
                    kind: RoundKind::FinishSentence,
                    title: text,
                    body: None,
                    media: None,
                    choices: vec![],
                    allow_text: false,
                    note: author_name.as_ref().map(|n| format!("Submitted by {n}")),
                    key: AnswerKey::Sentence { truth: None, author_name, max_chars: MAX_SENTENCE_ENDING_CHARS, preloaded: vec![], seed: mix(nonce, &format!("sentence:{}", s.id)) },
                    quote: None,
                    sit_out: vec![],
                    respondents: None,
                }
            })
            .collect();
        // DER-181: the starter deck only fills an Act 3 with nothing else to play,
        // so a GM who cleared the survey never gets its questions back mid-show.
        if survey.is_empty() && open_walls.is_empty() && classic.is_empty() && who_wrote.is_empty() && survey_says.is_empty() && pitched.is_empty() && sentences.is_empty() {
            let preset = match src.spice {
                SpiceLevel::Cozy => SurveyPresetId::Clean,
                SpiceLevel::Unhinged => SurveyPresetId::Unhinged,
            };
            classic = split_questions(&crate::survey::preset(preset), &mut survey);
        }
        // DER-77: a Most Likely To the family answered is a Family Feud board.
        let (ml_boards, classic): (Vec<ChoiceRound>, Vec<ChoiceRound>) = classic.into_iter().partition(|r| r.kind == RoundKind::FamilyFeud);
        // DER-110: every round plays, grouped into phases: all Would You Rather,
        // then Finish the Sentence (with the whose-answer rounds), then Most
        // Likely To, then the Family Feud boards; Personal Jeopardy last.
        let (written, classic): (Vec<ChoiceRound>, Vec<ChoiceRound>) = classic.into_iter().partition(|r| r.kind == RoundKind::WhoWroteThat);
        let (ml_live, wyr): (Vec<ChoiceRound>, Vec<ChoiceRound>) =
            classic.into_iter().partition(|r| r.hot_seat_phase() == Some(HotSeatPhase::MostLikely));
        let mut hot_seat = wyr;
        hot_seat.extend(interleave(sentences, interleave(written, who_wrote)));
        if no_clips && (!survey.is_empty() || !open_walls.is_empty()) {
            survey.extend(open_walls);
            freeze = survey;
            for (i, r) in freeze.iter_mut().enumerate() { r.id = rid("a2", i); }
        } else {
            hot_seat.extend(open_walls);
        }
        hot_seat.extend(interleave(ml_live, ml_boards));
        hot_seat.extend(interleave(pitched, survey_says));
        hot_seat.sort_by_key(ChoiceRound::hot_seat_phase);
        // Family Lore Showdown ends on one Personal Jeopardy board.
        hot_seat.push(ChoiceRound {
            prompt_id: None,
            id: String::new(),
            kind: RoundKind::PersonalJeopardy,
            title: "Personal Jeopardy".into(),
            body: Some("How well do you know the family?".into()),
            media: None,
            choices: vec![],
            allow_text: false,
            key: AnswerKey::Jeopardy(board),
            note: None,
            quote: None,
            sit_out: vec![],
            respondents: None,
        });
        for (i, r) in hot_seat.iter_mut().enumerate() {
            r.id = rid("a3", i);
        }

        let name_of = |id: &str| members.iter().find(|(m, _)| m == id).map(|(_, n)| n.clone());
        let bingo: Vec<BingoCard> = src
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
        // DER-78 Act 5: a Goal Count Guess before every Goal Bingo card (none
        // without cards, so an empty deck still skips to the Finale).
        let goal_guess = bingo.iter().enumerate().map(|(i, c)| goal_guess_round(c, rid("a5", i))).collect::<Vec<_>>();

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
            credits: credits(src),
            act1_photo_ids,
            photos,
            award_photos,
            meme_photos,
            receipts,
            freeze,
            hot_seat,
            goal_guess,
            bingo,
            coop_seed: mix(nonce, "coop"),
            spice: src.spice,
            chatterbox: top(|p| p.message_count),
            night_owl: top(|p| p.night_owl_messages),
            act3_capped: vec![],
        }
    }

    /// An allowlist projection. Arbitrary titles can contain quotes, captions or answers.
    pub(crate) fn lineup(&self) -> serde_json::Value {
        use serde_json::json;
        let act = |title: &str, rounds: Vec<serde_json::Value>| json!({
            "title": title, "roundCount": rounds.len(), "rounds": rounds,
        });
        let quiz = |rounds: &[ChoiceRound]| rounds.iter().map(|r| {
            let title = match r.kind {
                RoundKind::WhoWroteThat => "Who said it? / Who got roasted?",
                RoundKind::FinishSentence => "Finish the Sentence",
                RoundKind::FreezeFrame => "What happens next?",
                RoundKind::FunnyPrompt => "Who wrote it?",
                _ => &r.title,
            };
            json!({"kind": r.kind, "title": title})
        }).collect();
        json!({"acts": [
            act("Act 1 · Receipts!", quiz(&self.receipts)),
            act(if self.survey_mode() { "Act 2 · Unhinged Survey" } else { "Act 2 · Freeze Frame!" }, quiz(&self.freeze)),
            act("Act 3 · Save 2026!", vec![json!({"kind": "switchboard", "title": "Switchboard"}), json!({"kind": "vault", "title": "Rocket Launch"})]),
            act("Act 4 · Family Lore Showdown", quiz(&self.hot_seat)),
            act("Act 5 · Goal Bingo", self.bingo.iter().map(|_| json!({"kind": "bingo", "title": "Goal Bingo"})).collect()),
            act("Finale", vec![json!({"kind": "podium", "title": "Superlatives & Highlights"})]),
        ]})
    }

    fn survey_mode(&self) -> bool {
        self.freeze.first().is_some_and(|r| r.kind != RoundKind::FreezeFrame)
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
    Date2026(u16),
    Choice(String),
    Text(String),
}

impl AnswerValue {
    fn view(&self) -> AnswerView {
        match self {
            AnswerValue::Choice(c) => AnswerView::Choice { choice_id: c.clone() },
            AnswerValue::Date2026(day) => AnswerView::Date { day_of_year: *day },
            AnswerValue::Text(t) => AnswerView::Text { text: t.clone() },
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

#[derive(Debug, Clone, PartialEq)]
enum RoundStep {
    Open,
    /// Frozen at the reveal: exactly what was shown and awarded.
    Revealed(Box<RevealData>),
}

#[derive(Debug, Clone, PartialEq)]
struct RoundState {
    index: usize,
    /// Public id of THIS visit to the round (`…#v2` when the GM replays it).
    round_id: String,
    step: RoundStep,
    answers: BTreeMap<String, Answer>,
    next_order: u32,
    /// DER-76: a Family Feud board's live play (`family_feud` rounds only).
    feud: Option<FeudPlay>,
    /// DER-77: the Personal Jeopardy board's live play.
    jeopardy: Option<JeopardyPlay>,
    /// DER-79: a Finish the Sentence round's live play.
    sentence: Option<Box<SentencePlay>>,
    /// DER-110: this visit starts a new Act 3 phase (the round played before it was another phase).
    phase_opens: bool,
    /// Accepted answers of seats that left for good while the round was
    /// open: scoring still pays them (CLAUDE.md rule A), nothing else shows them.
    departed: BTreeMap<String, Answer>,
    /// DER-109: seats sitting a secret survey-results round out that tapped
    /// their decoy "lock in": counted like an answer, scored and shown never.
    decoys: BTreeSet<String>,
    /// Seats a phone joined after it left another seat holding a ballot in
    /// this visit: they answer from the next round (a guest who taps Switch
    /// and rejoins would otherwise vote twice: the kept ballot still pays).
    late: BTreeSet<String>,
    /// Device key -> the seat it left while that seat held a ballot (an
    /// answer, a kept departed answer or a decoy) or sat this round out.
    left_with_ballot: BTreeMap<String, String>,
}

impl RoundState {
    /// A host-paced round (Family Feud, Personal Jeopardy, Finish the
    /// Sentence): untimed, no auto-advance, its own scoring.
    fn hosted(&self) -> bool {
        self.feud.is_some() || self.jeopardy.is_some() || self.sentence.is_some()
    }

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
    /// Every recorded answer, a departed seat's too (rule A: it still pays, so the reveal shows it).
    fn recorded(&self) -> impl Iterator<Item = (&String, &Answer)> {
        self.departed.iter().chain(&self.answers)
    }
    fn seat_picks(&self) -> BTreeMap<String, RevealSeatPick> {
        self.recorded()
            .map(|(s, a)| {
                let pick = match &a.value {
                    AnswerValue::Choice(c) => RevealSeatPick::Choice { choice_id: c.clone() },
                    AnswerValue::Text(_) => RevealSeatPick::Text,
                    AnswerValue::Date2026(day) => RevealSeatPick::Date { day_of_year: *day },
                };
                (s.clone(), pick)
            })
            .collect()
    }
    fn live_answers(&self) -> Vec<LiveAnswer> {
        self.recorded().map(|(s, a)| LiveAnswer { seat_id: s.clone(), answer: a.value.view() }).collect()
    }
}

#[derive(Debug, Clone, PartialEq)]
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

/// One seat's part in a stage-1 visit.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Crew {
    name: String,
    /// When it first joined this visit (the waiting list follows it).
    joined: usize,
    /// It has been in a successful squad.
    played: bool,
    /// When the engine first found this seat gone (`None` while connected).
    offline_since: Option<i64>,
    /// Its grace ran out while it was gone: no longer a wake (cleared when it comes back).
    grace_spent: bool,
    /// The GM let this seat off: it no longer blocks and is dealt no squad.
    excused: bool,
    /// The host removed this seat from the room (a kick): it no longer
    /// blocks, with no seat grace to wait out. Cleared when it comes back.
    removed: bool,
    /// When it was last dealt into a squad (`None`: never): longest-resting goes first.
    last_dealt: Option<i64>,
    /// It never pressed in a squad that was reshuffled for it: until then it
    /// is dealt after everyone else (never left out). Its next press clears it.
    quiet_until: Option<i64>,
}

impl Crew {
    /// Still holding the tank back at `now`.
    fn blocks(&self, now: i64) -> bool {
        !self.excused && !self.removed && !self.played && self.offline_since.is_none_or(|t| now.saturating_sub(t) < SEAT_GRACE_MS)
    }
}

/// One squad as the engine stores it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Squad {
    kind: OrderKind,
    controls: Vec<ControlKind>,
    holders: usize,
    holding_lost: bool,
    id: String,
    control: ControlKind,
    /// Fixed for the squad's life: a member who leaves dissolves it.
    members: Vec<String>,
    attempt: u32,
    phase: SquadPhase,
    /// This attempt's actions: seat -> server ms. One entry per phone.
    acted: BTreeMap<String, i64>,
    /// The attempt's window, fixed by its first action.
    window_ms: Option<u64>,
    /// When the sputter or cheer beat ends.
    until: Option<i64>,
    dealt_at: i64,
    /// The members who did not press at all in the previous attempt.
    no_show: BTreeSet<String>,
}

impl Squad {
    fn first_at(&self) -> Option<i64> {
        self.acted.values().copied().min()
    }
    /// The last server ms an action still counts in this attempt.
    fn deadline(&self) -> Option<i64> {
        Some(self.first_at()?.saturating_add(i64::try_from(self.window_ms?).unwrap_or(i64::MAX)))
    }
}

/// One public order. Only All Hands has a first-press deadline.
/// Keep the crew across deals so a late arrival can hold the tank at 99%.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct SharedOrders {
    squads: Vec<Squad>,
    /// Thousandths of a percent ([`FUEL_FULL`] = 100%), so `100 / n` adds up exactly.
    fuel_milli: u32,
    done: u32,
    missed: u32,
    to_fill: u32,
    seq: u64,
    rng: u64,
    /// A Cozy show plays with the long window.
    cozy: bool,
    /// Seats whose phone is in Simple Mode (the long window for their squad);
    /// a copy of [`ShowEngine`]'s, kept in step by [`ShowEngine::sync_simple`].
    simple: BTreeSet<String>,
    /// See [`CoopState::mission_visit`]; stamped by [`ShowEngine::gm`] once the stage opens.
    visit: u64,
    /// Every seat seen this visit, and its part so far.
    crew: BTreeMap<String, Crew>,
    /// The seats still holding the tank back, in join order (see [`Self::refresh_waiting`]).
    waiting: Vec<String>,
    /// Filling -> Held -> Full (latched); see [`Self::step_tank`].
    tank: TankState,
    /// DER-75: the controls not yet dealt this cycle, shuffled, each at most
    /// once, so every control is dealt before any repeats (see
    /// [`Self::draw_control`]).
    bag: Vec<ControlKind>,
    /// The control dealt last, never dealt again next while another is free.
    last_control: Option<ControlKind>,
}

/// Full tank, in thousandths of a percent.
pub const FUEL_FULL: u32 = 100_000;
/// How far apart a squad's actions may land in Full (Unhinged, no Simple phone).
pub const SYNC_WINDOW_FULL_MS: u64 = 2_500;
/// The window in a Cozy show, or for a squad with a phone in Simple Mode.
pub const SYNC_WINDOW_COZY_MS: u64 = 3_500;
/// The funny miss beat before the same squad retries.
pub const SPUTTER_MS: i64 = 1_500;
/// The cheer beat before the squads reshuffle.
pub const CHEER_MS: i64 = 1_500;
/// A squad that has not succeeded this long after it was dealt is reshuffled
/// once it is between attempts (nobody mid-tap), so a quiet phone never
/// strands its partner. A squad whose same member did not press at all in
/// two attempts running is reshuffled after the second sputter.
pub const SQUAD_STALE_MS: i64 = 20_000;
/// A dropped phone keeps holding the tank back this long, then the room plays on without it.
pub const SEAT_GRACE_MS: i64 = 20_000;
/// The most squads working at once.
pub const MAX_SQUADS: usize = 1;
pub const MASH_CONTROL: &str = "mash";

pub fn tasks_to_fill(_: usize) -> u32 { 6 }

pub fn squad_size(seats: usize) -> usize { seats.min(4) }

pub fn squad_count(seats: usize) -> usize { usize::from(seats > 0) }

fn vault_target(seats: usize) -> u32 {
    (20 * seats.max(1) as u32).min(200)
}

impl SharedOrders {
    fn new(seed: u64, spice: SpiceLevel) -> Self {
        SharedOrders { rng: seed, cozy: spice == SpiceLevel::Cozy, ..Default::default() }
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

    /// Draw every gadget once per cycle, avoiding adjacent repeats at the seam.
    fn draw_control(&mut self) -> ControlKind {
        if self.bag.is_empty() {
            let mut bag = CONTROL_KINDS.to_vec();
            self.shuffle(&mut bag);
            if bag.last() == self.last_control.as_ref() {
                bag.swap(0, CONTROL_KINDS.len() - 1);
            }
            self.bag = bag;
        }
        let control = self.bag.pop().expect("refilled control bag");
        self.last_control = Some(control);
        control
    }

    /// The window a squad of `members` gets now.
    fn window_for(&self, members: &[String]) -> u64 {
        match self.cozy || members.iter().any(|m| self.simple.contains(m)) {
            true => SYNC_WINDOW_COZY_MS,
            false => SYNC_WINDOW_FULL_MS,
        }
    }

    /// Moves the tank forward, never back. `Filling` with the fuel all in
    /// becomes `Held` while someone is still waited on, else `Full`; `Held`
    /// becomes `Full` once nobody is. Run after anything that adds fuel or
    /// changes `waiting`. `true` when it moved.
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
        true
    }

    /// Notes who is connected at `now`: newcomers join the crew, a
    /// seat that left is stamped offline (once), one that came back is not.
    fn track(&mut self, seats: &[SeatRef], now: i64) -> bool {
        let mut changed = false;
        for s in seats {
            let joined = self.crew.len();
            let c = self.crew.entry(s.id.clone()).or_insert_with(|| Crew {
                name: s.name.clone(),
                joined,
                played: false,
                offline_since: None,
                grace_spent: false,
                excused: false,
                removed: false,
                last_dealt: None,
                quiet_until: None,
            });
            changed |= c.name != s.name || c.offline_since.is_some();
            c.name.clone_from(&s.name);
            c.offline_since = None;
            c.grace_spent = false;
            c.removed = false;
        }
        for (id, c) in &mut self.crew {
            if c.offline_since.is_none() && !seats.iter().any(|s| &s.id == id) {
                c.offline_since = Some(now);
                changed = true;
            }
            // A spent grace is processed here, so it never stays the next wake.
            c.grace_spent = c.offline_since.is_some_and(|t| now.saturating_sub(t) >= SEAT_GRACE_MS);
        }
        changed
    }

    /// Recomputes who still holds the tank back at `now`. `true` when that changed.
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

    /// The seats that play: connected and not excused by the GM.
    fn active(&self, seats: &[SeatRef]) -> Vec<SeatRef> {
        seats.iter().filter(|s| !self.crew.get(&s.id).is_some_and(|c| c.excused)).cloned().collect()
    }

    /// The GM stops waiting on `seat`. `None` when it never played this visit.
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

    /// Opens the stage: the first squads are dealt at once.
    fn start(&mut self, seats: &[SeatRef], now: i64) {
        self.to_fill = tasks_to_fill(self.active(seats).len());
        self.reconcile(seats, now);
    }

    /// Leaving the stage (the vault opened): nothing else is due.
    fn close(&mut self) {
        self.squads.clear();
    }

    /// Exactly when the engine next has something to do on its own: one past
    /// an attempt's window (the sputter), a beat ending, an idle squad going
    /// stale, or a dropped phone's grace running out. `None` once `Full`.
    fn wake_at(&self) -> Option<i64> {
        if self.full() {
            return None;
        }
        let squads = self.squads.iter().filter_map(|q| match q.phase {
            SquadPhase::Open => match q.deadline() {
                Some(d) => Some(d.saturating_add(1)),
                None if q.holding_lost => None,
                None => Some(q.dealt_at.saturating_add(SQUAD_STALE_MS)),
            },
            SquadPhase::Sputter | SquadPhase::Success => q.until,
        });
        let graces = self.crew.values().filter(|c| !c.excused && !c.played && !c.grace_spent).filter_map(|c| c.offline_since).map(|t| t.saturating_add(SEAT_GRACE_MS));
        squads.chain(graces).min()
    }

    /// Brings the stage in line with `seats` (connected, join order) at `now`:
    /// [`Self::settle`] then [`Self::deal`]. `true` when anything changed.
    fn reconcile(&mut self, seats: &[SeatRef], now: i64) -> bool {
        let settled = self.settle(seats, now);
        self.deal(seats, now) || settled
    }

    /// Everything [`Self::reconcile`] does short of dealing new squads:
    /// tracks the crew, dissolves a squad that lost a member (no miss, no
    /// penalty), closes every attempt whose window has passed (a sputter),
    /// ends finished beats (a sputter retries the same squad, a cheer frees
    /// its members), retires stale squads, grows the target with late
    /// joiners (only while `Filling`) and steps the tank. Closing late
    /// attempts first keeps the tally independent of whether the clock's tick
    /// or an action reached the engine first. Never deals a squad, so an
    /// action applied right after it can only land on a squad some phone has
    /// already been shown. Once `Full`, only the crew is tracked: the squads
    /// stay as the last frame showed them until the vault opens.
    fn settle(&mut self, seats: &[SeatRef], now: i64) -> bool {
        let mut changed = self.track(seats, now);
        if self.full() {
            return changed;
        }
        let active: BTreeSet<String> = self.active(seats).into_iter().map(|s| s.id).collect();
        let before = self.squads.len();
        self.squads.retain(|q| q.phase == SquadPhase::Success || q.members.iter().all(|m| active.contains(m)));
        changed |= self.squads.len() != before;
        // Retired squads: (members, the ones that never pressed in the last attempt).
        let mut stale: Vec<(Vec<String>, Vec<String>)> = vec![];
        let mut i = 0;
        while i < self.squads.len() {
            let q = &mut self.squads[i];
            if q.phase == SquadPhase::Open && q.deadline().is_some_and(|d| now > d) {
                q.phase = SquadPhase::Sputter;
                q.until = Some(now.saturating_add(SPUTTER_MS));
                self.missed += 1;
                changed = true;
            }
            let q = &mut self.squads[i];
            let over = q.until.is_some_and(|u| u <= now);
            let old = now.saturating_sub(q.dealt_at) >= SQUAD_STALE_MS;
            // The same member never pressed in this attempt or the last: they are not there.
            let absent = q.members.iter().any(|m| !q.acted.contains_key(m) && q.no_show.contains(m));
            let retire = match q.phase {
                SquadPhase::Success => over,
                SquadPhase::Sputter => over && (old || absent),
                SquadPhase::Open => !q.holding_lost && q.deadline().is_none() && old,
            };
            if retire {
                let q = self.squads.remove(i);
                if q.phase != SquadPhase::Success {
                    let quiet = q.members.iter().filter(|m| !q.acted.contains_key(*m)).cloned().collect();
                    stale.push((q.members, quiet));
                }
                changed = true;
                continue;
            }
            if q.phase == SquadPhase::Sputter && over {
                q.no_show = q.members.iter().filter(|m| !q.acted.contains_key(*m)).cloned().collect();
                q.attempt += 1;
                q.phase = SquadPhase::Open;
                q.acted.clear();
                q.window_ms = None;
                q.until = None;
                changed = true;
            }
            i += 1;
        }
        for (members, quiet) in stale {
            for m in &members {
                if let Some(c) = self.crew.get_mut(m) {
                    if quiet.contains(m) {
                        c.quiet_until = Some(now.saturating_add(SQUAD_STALE_MS));
                    }
                }
            }
        }
        // The target grows with late joiners and never shrinks: every success added at least
        // 1/target of the tank, so a room that meets the target always has its fuel in.
        // Frozen once the fuel is in (`Held`): the TV never asks for more than it got.
        let to_fill = tasks_to_fill(active.len());
        if self.tank == TankState::Filling && to_fill > self.to_fill {
            self.to_fill = to_fill;
            changed = true;
        }
        changed |= self.refresh_waiting(now);
        changed | self.step_tank()
    }

    /// Deal only after settling the old order. Longest-resting seats go
    /// first, except for phones that just sat out a stalled attempt.
    fn deal(&mut self, seats: &[SeatRef], now: i64) -> bool {
        if self.full() || !self.squads.is_empty() {
            return false;
        }
        let active = self.active(seats);
        if active.is_empty() {
            return false;
        }
        let kind = match (active.len(), self.seq % 3) {
            (0 | 1, _) | (_, 1) => OrderKind::Sequence,
            (_, 2) => OrderKind::HoldUnlock,
            _ => OrderKind::AllHands,
        };
        let size = if kind == OrderKind::AllHands { active.len() } else { squad_size(active.len()) };
        let mut pool: Vec<_> = active.iter().map(|s| s.id.clone()).collect();
        if active.len() > 4 { self.shuffle(&mut pool); }
        pool.sort_by_key(|id| self.crew.get(id).map(|c| (c.quiet_until.is_some_and(|t| t > now), c.last_dealt, c.played)));
        let members: Vec<_> = pool.into_iter().take(size).collect();
        let holders = if kind == OrderKind::HoldUnlock { size / 2 } else { 0 };
        let controls: Vec<_> = (0..size).map(|i| {
            if i < holders { ControlKind::Hold }
            else if kind == OrderKind::AllHands { ControlKind::Button }
            else { self.draw_control() }
        }).collect();
        let control = controls[0];
        // An all-room turn must not erase the rotation of smaller orders.
        if kind != OrderKind::AllHands {
            for m in &members {
                if let Some(c) = self.crew.get_mut(m) {
                    c.last_dealt = Some(now);
                }
            }
        }
        self.seq += 1;
        self.squads.push(Squad {
            kind,
            controls,
            holders,
            holding_lost: false,
            id: format!("q{}", self.seq),
            control,
            members,
            attempt: 1,
            phase: SquadPhase::Open,
            acted: BTreeMap::new(),
            window_ms: None,
            until: None,
            dealt_at: now,
            no_show: BTreeSet::new(),
        });
        true
    }

    /// `seat` works its squad's control. Called between [`Self::settle`] and
    /// [`Self::deal`], so an attempt whose window has passed is already a
    /// sputter. Anything that cannot count is ignored without an error: an
    /// unknown or retired squad, another (or no) attempt, a seat outside the squad,
    /// a beat, or a second tap from a phone that already acted (one phone is
    /// one member). The first action fixes the window; the last member's
    /// action within it is a success: fuel (while `Filling`), every member
    /// played, the cheer beat. Returns the members to credit on a success.
    fn act(&mut self, seat: &str, squad: &str, attempt: Option<u32>, down: bool, now: i64) -> Option<Vec<String>> {
        if self.full() {
            return None;
        }
        let i = self.squads.iter().position(|q| q.id == squad)?;
        let window = self.window_for(&self.squads[i].members);
        let q = &mut self.squads[i];
        let index = q.members.iter().position(|m| m == seat)?;
        if q.phase != SquadPhase::Open || attempt != Some(q.attempt) { return None; }
        if !down {
            if index >= q.holders { return None; }
            q.acted.remove(seat)?;
            q.holding_lost = true;
            return Some(vec![]);
        }
        if q.acted.contains_key(seat)
            || (q.kind == OrderKind::Sequence && index != q.acted.len())
            || (index >= q.holders && q.members[..q.holders].iter().any(|m| !q.acted.contains_key(m))) {
            return None;
        }
        if q.kind == OrderKind::AllHands && q.acted.is_empty() {
            q.window_ms = Some(window);
        }
        if q.kind != OrderKind::AllHands { q.dealt_at = now; }
        q.acted.insert(seat.to_string(), now);
        if q.members[..q.holders].iter().all(|m| q.acted.contains_key(m)) {
            q.holding_lost = false;
        }
        if let Some(c) = self.crew.get_mut(seat) {
            c.quiet_until = None;
        }
        if q.acted.len() < q.members.len() {
            return Some(vec![]);
        }
        q.phase = SquadPhase::Success;
        q.until = Some(now.saturating_add(CHEER_MS));
        let members = q.members.clone();
        self.done += 1;
        if self.tank == TankState::Filling {
            self.fuel_milli = self.fuel_milli.saturating_add(FUEL_FULL.div_ceil(self.to_fill.max(1))).min(FUEL_FULL);
        }
        for m in &members {
            if let Some(c) = self.crew.get_mut(m) {
                c.played = true;
            }
        }
        self.refresh_waiting(now);
        self.step_tank();
        Some(members)
    }

    fn view(&self, now: Option<i64>) -> Vec<CoopSquad> {
        let name = |id: &String| self.crew.get(id).map_or_else(|| id.clone(), |c| c.name.clone());
        self.squads
            .iter()
            .map(|q| CoopSquad {
                id: q.id.clone(),
                control: q.control,
                order_kind: q.kind.clone(),
                holding_lost: q.holding_lost,
                members: q.members.iter().enumerate().map(|(i,m)| SquadMember { control: q.controls[i], holder: i < q.holders, seat_id: m.clone(), name: name(m), acted: q.acted.contains_key(m) }).collect(),
                attempt: q.attempt,
                phase: q.phase,
                window_ms: q.window_ms.unwrap_or_else(|| self.window_for(&q.members)),
                window_left_ms: match (q.phase, q.deadline()) {
                    (SquadPhase::Open, Some(d)) => Some(now.map_or(q.window_ms.unwrap_or(0), |n| u64::try_from(d.saturating_sub(n)).unwrap_or(0))),
                    _ => None,
                },
            })
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Coop {
    step: CoopStep,
    mission: SharedOrders,
    switchboard_forced: bool,
    vault_charge: u32,
    vault_target: u32,
    launch_forced: bool,
    contributors: BTreeSet<String>,
    /// D-26: when the celebratory beat ends and the act advances by itself
    /// (stage 1 -> vault, or vault -> launch). `None` = goal not met.
    advance_at: Option<i64>,
}

impl Coop {
    fn new(seed: u64, seats: &[SeatRef], spice: SpiceLevel) -> Self {
        Coop {
            step: CoopStep::Intro,
            mission: SharedOrders::new(seed, spice),
            switchboard_forced: false,
            vault_charge: 0,
            vault_target: vault_target(seats.len()),
            launch_forced: false,
            contributors: BTreeSet::new(),
            advance_at: None,
        }
    }
    /// Intro -> Shared orders: the first squads are called at once.
    fn open_mission(&mut self, seats: &[SeatRef], now_ms: i64) {
        self.step = CoopStep::Switchboard;
        self.mission.start(seats, now_ms);
    }
    /// Stage 1 -> vault (by the GM, or by the D-26 auto-advance at a full tank).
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
    /// The current step's goal is met (tank full / vault charged).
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
    /// The next time stage 1 needs a tick (windows, beats, stale squads, graces).
    fn wake_at(&self) -> Option<i64> {
        (self.step == CoopStep::Switchboard).then(|| self.mission.wake_at()).flatten()
    }
    fn view(&self, now: Option<i64>) -> CoopState {
        let m = &self.mission;
        let fuel = m.fuel();
        CoopState {
            squads: m.view(now),
            mission_visit: m.visit,
            fuel,
            fuel_target: 100,
            tasks_done: m.done,
            tasks_missed: m.missed,
            tasks_to_fill: m.to_fill,
            tank: m.tank,
            waiting_on: m
                .waiting
                .iter()
                .filter_map(|id| m.crew.get(id).map(|c| (id, c)))
                .map(|(id, c)| CoopWaiting { seat_id: id.clone(), name: c.name.clone(), offline: c.offline_since.is_some() })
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

/// DER-111: the goal walk's next step: row `row` of card `card`, with `left`
/// rows (this one included) still to reveal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct WalkStep {
    card: usize,
    row: usize,
    left: usize,
}

/// The squares of row `row` on a card of `len` squares.
fn walk_row(row: usize, len: usize) -> std::ops::Range<usize> {
    (row * BINGO_ROW).min(len)..((row + 1) * BINGO_ROW).min(len)
}

/// DER-111: the walk reveals rows top to bottom and passes over a row with
/// nothing left to show: every goal in it already shown by hand (its FREE
/// square shows anyway, so it never keeps a row open). Every other row gets
/// its beat, an untouched all-free-space row too (the TV's small puff).
fn next_walk_row(card: Option<&BingoCard>, revealed: Option<&BTreeSet<usize>>) -> Option<WalkStep> {
    let card = card?;
    let open = |row: usize| {
        let squares = walk_row(row, card.cells.len());
        let all_free = squares.clone().all(|i| card.cells[i].free_space);
        squares.filter(|i| all_free || !card.cells[*i].free_space).any(|i| !revealed.is_some_and(|r| r.contains(&i)))
    };
    let mut rows = (0..card.cells.len().div_ceil(BINGO_ROW)).filter(|r| open(*r));
    let row = rows.next()?;
    Some(WalkStep { card: 0, row, left: 1 + rows.count() })
}

/// The goal walk timer's id: a new card or a new row restarts the countdown.
fn walk_id(step: &WalkStep) -> String {
    format!("walk:{}:{}", step.card, step.row)
}

#[derive(Debug, Clone, PartialEq)]
enum Act5Stage {
    Intro,
    /// DER-78: the Goal Count Guess about card `index`, before it is stamped.
    GoalGuess(RoundState),
    Bingo(BingoSpot),
}

#[derive(Debug, Clone, PartialEq)]
struct Finale {
    credits: Credits,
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
    award_winners: BTreeMap<usize, ShowChoice>,
    meme_seat_seen: BTreeMap<String, BTreeSet<String>>,
    meme_ballot_used: BTreeSet<String>,
    meme_winner_used: BTreeSet<String>,
    /// Revealed prompt rounds and opened Jeopardy clues, across skips and revisits.
    played_prompts: BTreeSet<String>,
    /// How many times each deck round has been opened (for visit round ids).
    visits: BTreeMap<String, u32>,
    names: BTreeMap<String, String>,
    stats: BTreeMap<String, SeatStats>,
    /// Most-Likely-To votes (live + survey) received, by member id.
    hot_seat_votes: BTreeMap<String, i64>,
    /// Revealed cells per bingo card index.
    bingo_revealed: BTreeMap<usize, BTreeSet<usize>>,
    /// Goal Bingo cards that have reached their spotlight, i.e.
    /// whose guess was revealed or skipped (or that have none). Only these
    /// can be shown or stamped; any other card plays its guess first.
    bingo_played: BTreeSet<usize>,
    /// Set once the Finale has shown. Its Goal Bingo Crusher award gives
    /// the other counts away by elimination, so no later guess plays: each unplayed
    /// card goes straight to its spotlight. Already-scored guesses keep their points.
    bingo_guesses_spoiled: bool,
    /// Reactions per bingo card index.
    bingo_cheers: BTreeMap<usize, BTreeMap<ShowReaction, u32>>,
    /// DER-76 Family Feud: each seat's team (dealt at the first board).
    feud_teams: BTreeMap<String, FeudTeam>,
    /// DER-76: board points each team banked this run.
    feud_team_scores: FeudTeamScores,
    /// DER-76: `show-feud-shuffle-teams` count (seeds the next re-deal).
    feud_shuffles: u64,
    /// DER-77: each team's buzzer-rep rotation (Gold, Coral) across Act 3.
    rep_cursors: [usize; 2],
    /// Feud / Jeopardy boards left open and unscored (skip, jump),
    /// by deck round id. A revisit resumes them, so a tile or square whose
    /// answer the room already saw can never pay again.
    parked_boards: BTreeMap<String, (Option<FeudPlay>, Option<JeopardyPlay>)>,
    /// Guests who left holding an unpaid Feud / Jeopardy credit (or an
    /// accepted answer in the open round), so that reveal can still draw them.
    departed: BTreeMap<String, RevealMember>,
    /// DER-110: the Act 3 phase of the round opened last (`None` after any
    /// other act's round or a new act), so a title card marks every change.
    last_phase: Option<HotSeatPhase>,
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
    /// DER-111: the countdown to the goal walk's next stamp (its `round_id`
    /// names the card and square, see [`walk_id`]).
    walk: Option<RoundTimer>,
    /// DER-124 review: the versions the goal walk's clock stepped through on
    /// its own, `(first, now)`: rows landing 0.7 s apart must not turn a Hold
    /// tapped mid-walk into a stale tap (see [`ShowEngine::walk_hold_survives`]).
    walk_auto: Option<(u64, u64)>,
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
    /// Seats whose phone is in Simple Mode (`show-play-mode`). Kept
    /// across acts and resets: it is the phone's setting, not the show's.
    simple_seats: BTreeSet<String>,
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
    // Rule A: an accepted answer pays its seat, even one that has since left for good.
    let answers: BTreeMap<&String, &Answer> = rs.recorded().collect();
    // The split counts every ballot it pays, so bars, faces and points agree (a seat that
    // rejoins is a late seat and cannot vote twice).
    let live = tally(&round.choices, |c| answers.values().filter(|a| a.value == AnswerValue::Choice(c.id.clone())).count() as u32);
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
        // Read the Room: the family's pre-show side(s) (a 50/50 tie pays both).
        AnswerKey::ReadRoom { counts, .. } => {
            let st = tally(&round.choices, |c| {
                round.choices.iter().position(|x| x.id == c.id).and_then(|i| counts.get(i)).copied().unwrap_or(0)
            });
            let m = majority_of(&st);
            (Some(st), vec![], m)
        }
        // Spot the Minority: every secret minority picker on the ballot.
        AnswerKey::Minority { correct, .. } => (None, vec![], correct.clone()),
        _ => (None, vec![], majority_of(&live)),
    };
    let survey_split = match &round.key {
        AnswerKey::ReadRoom { split, .. } | AnswerKey::Minority { split, .. } => Some(split.clone()),
        _ => None,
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
    let mut closest = u16::MAX;
    let mut date_winners = BTreeSet::new();
    for (&seat, a) in &answers {
        match &a.value {
            AnswerValue::Date2026(day) => {
                if let AnswerKey::Date2026 { day_of_year, .. } = &round.key {
                    let diff = day.abs_diff(*day_of_year);
                    let pts = date_points(diff);
                    if pts > 0 {
                        points.insert(seat.clone(), pts);
                        if diff < closest {
                            closest = diff;
                            date_winners.clear();
                        }
                        if diff == closest {
                            date_winners.insert(seat.clone());
                        }
                    }
                }
            }
            AnswerValue::Choice(c) => match &round.key {
                AnswerKey::Correct(k) if k == c => {
                    correct.insert(seat.clone());
                    *points.entry(seat.clone()).or_default() += points::CORRECT;
                }
                AnswerKey::Feud { .. } | AnswerKey::Minority { .. } if majority_ids.contains(c) => {
                    correct.insert(seat.clone());
                    *points.entry(seat.clone()).or_default() += points::CORRECT;
                }
                AnswerKey::GoalCount { correct: k, .. } if k == c => {
                    correct.insert(seat.clone());
                    *points.entry(seat.clone()).or_default() += points::GOAL_GUESS;
                }
                AnswerKey::GoalCount { close, .. } if close.contains(c) => {
                    *points.entry(seat.clone()).or_default() += points::GOAL_GUESS_CLOSE;
                }
                AnswerKey::Majority | AnswerKey::Survey { .. } | AnswerKey::ReadRoom { .. } if majority_ids.contains(c) => {
                    majority.insert(seat.clone());
                    *points.entry(seat.clone()).or_default() += points::MAJORITY;
                }
                _ => {}
            },
            AnswerValue::Text(t) => {
                text_answers.push(TextAnswer { seat_id: seat.clone(), text: t.clone() });
                let matched = matches!(&round.key, AnswerKey::TextMatch { answer } if {
                    let guess = normalized_guess(t);
                    !guess.is_empty() && guess == normalized_guess(answer)
                });
                let award = if matched {
                    correct.insert(seat.clone());
                    points::CORRECT
                } else {
                    points::PARTICIPATION
                };
                *points.entry(seat.clone()).or_default() += award;
            }
        }
    }
    let winners: BTreeSet<String> = correct.union(&majority).cloned().chain(date_winners).collect();
    let award = matches!(round.kind, RoundKind::PhotoAward | RoundKind::PhotoOfTheYear);
    if award {
        for c in round.choices.iter().filter(|c| majority_ids.contains(&c.id)) {
            if let Some(id) = &c.member_id {
                *points.entry(id.clone()).or_default() += points::PHOTO_SUBMITTER;
            }
        }
    }
    if let Some((seat, _)) = answers.iter().filter(|(s, _)| correct.contains(**s) || (award && majority.contains(**s))).min_by_key(|(_, a)| a.order) {
        *points.entry((*seat).clone()).or_default() += points::FASTEST_BONUS;
    }
    let fastest = answers.iter().min_by_key(|(_, a)| a.order).map(|(s, _)| (*s).clone());
    let mut hot_seat_votes = BTreeMap::new();
    if let (RoundKind::MostLikely, AnswerKey::Minority { split, .. }) = (round.kind, &round.key) {
        // DER-109: the family's verdict: tonight's picks are guesses, not votes.
        for side in split {
            let named = round.choices.iter().find(|c| side.choice_id.as_ref() == Some(&c.id)).and_then(|c| c.member_id.clone());
            if let (Some(m), true) = (named, side.count > 0) {
                hot_seat_votes.insert(m, i64::from(side.count));
            }
        }
    } else if round.kind == RoundKind::MostLikely {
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
        AnswerKey::Correct(k) | AnswerKey::Feud { top: k, .. } | AnswerKey::GoalCount { correct: k, .. } => Some(k.clone()),
        AnswerKey::Minority { correct, .. } => correct.first().cloned(),
        _ => None,
    };
    let note = match (round.kind, majority_ids.first()) {
        (RoundKind::MostLikely, Some(m)) if !matches!(round.key, AnswerKey::Minority { .. }) => round.choices.iter().find(|c| &c.id == m).map(|c| format!("{} is in the Hot Seat!", c.label)),
        _ => round.note.clone(),
    };
    Scored {
        reveal: RevealData {
            correct_choice_id,
            correct_side: None,
            actual_value: match &round.key {
                AnswerKey::GoalCount { actual, .. } => Some(*actual),
                AnswerKey::Date2026 { day_of_year, .. } => Some(u64::from(*day_of_year)),
                _ => None,
            },
            actual_date: match &round.key { AnswerKey::Date2026 { iso, .. } => Some(iso.clone()), _ => None },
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
            departed_seats: BTreeMap::new(),
            survey_split,
            opened_to_reveal: false,
        },
        correct,
        majority,
        fastest,
        hot_seat_votes,
    }
}

fn choice_prompt(r: &ChoiceRound, round_id: &str) -> ShowPrompt {
    ShowPrompt {
        round_id: round_id.to_string(),
        kind: r.kind,
        title: r.title.clone(),
        body: r.body.clone(),
        media: r.media.clone(),
        choices: r.choices.iter().cloned().map(|mut c| {
            if c.media.is_some() { c.member_id = None; }
            c
        }).collect(),
        allow_text: r.allow_text,
        quote: r.quote.clone(),
        card_owner_seat_id: None,
        phase: None,
        phase_opens: false,
        survey_respondents: r.respondents,
    }
}

/// DER-110: an Act 3 prompt carries its phase, and whether this visit opens it.
fn hot_seat_prompt(rounds: &[ChoiceRound], rs: &RoundState) -> Option<ShowPrompt> {
    let r = rounds.get(rs.index)?;
    Some(ShowPrompt { phase: r.hot_seat_phase(), phase_opens: rs.phase_opens, ..choice_prompt(r, &rs.round_id) })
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
            award_winners: BTreeMap::new(),
            meme_seat_seen: BTreeMap::new(),
            meme_ballot_used: BTreeSet::new(),
            meme_winner_used: BTreeSet::new(),
            played_prompts: BTreeSet::new(),
            visits: BTreeMap::new(),
            names: BTreeMap::new(),
            stats: BTreeMap::new(),
            hot_seat_votes: BTreeMap::new(),
            bingo_revealed: BTreeMap::new(),
            bingo_played: BTreeSet::new(),
            bingo_guesses_spoiled: false,
            bingo_cheers: BTreeMap::new(),
            feud_teams: BTreeMap::new(),
            feud_team_scores: FeudTeamScores::default(),
            feud_shuffles: 0,
            rep_cursors: [0; 2],
            parked_boards: BTreeMap::new(),
            departed: BTreeMap::new(),
            last_phase: None,
        }
    }

    /// `seat` holds an unpaid credit on the board on screen or a parked one.
    fn holds_board_credit(&self, seat: &str) -> bool {
        let on_stage = match &self.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) if rs.is_open() => (rs.feud.as_ref(), rs.jeopardy.as_ref()),
            _ => (None, None),
        };
        std::iter::once(on_stage)
            .chain(self.parked_boards.values().map(|(f, j)| (f.as_ref(), j.as_ref())))
            .any(|(f, j)| f.is_some_and(|f| f.credits.names(seat)) || j.is_some_and(|j| j.scores.contains_key(seat)))
    }

    /// The departed seats among a board reveal's `points`, for the TV.
    fn departed_of<'a>(&self, seats: impl IntoIterator<Item = &'a String>) -> BTreeMap<String, RevealMember> {
        seats.into_iter().filter_map(|s| self.departed.get(s).map(|m| (s.clone(), m.clone()))).collect()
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
        RoundState {
            index,
            round_id,
            step: RoundStep::Open,
            answers: BTreeMap::new(),
            next_order: 0,
            feud: None,
            jeopardy: None,
            sentence: None,
            phase_opens: false,
            departed: BTreeMap::new(),
            decoys: BTreeSet::new(),
            late: BTreeSet::new(),
            left_with_ballot: BTreeMap::new(),
        }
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

    /// Keeps the open, unscored Feud / Jeopardy board on stage (if
    /// any) for its next visit; called before the stage moves elsewhere.
    fn park_board(&mut self) {
        let Stage::Quiz(act, QuizStage::Round(rs)) = &self.stage else { return };
        if !rs.is_open() || (rs.feud.is_none() && rs.jeopardy.is_none()) {
            return;
        }
        let Some(base) = self.deck.quiz_rounds(*act).get(rs.index).map(|r| r.id.clone()) else { return };
        if self.scored.contains(&base) {
            return;
        }
        let feud = rs.feud.clone().map(|mut f| {
            f.park();
            f
        });
        let jeopardy = rs.jeopardy.clone().map(|mut j| {
            j.park();
            j
        });
        self.parked_boards.insert(base, (feud, jeopardy));
    }

    /// Enters `phase` at its first step.
    fn enter(&mut self, phase: ShowPhase, ctx: &ShowCtx, lobby: &LobbyStats) {
        self.park_board();
        self.last_phase = None;
        self.stage = match phase {
            ShowPhase::Lobby | ShowPhase::Act1Receipts => Stage::Quiz(QuizAct::Receipts, QuizStage::Intro),
            ShowPhase::Act2FreezeFrame => Stage::Quiz(QuizAct::Freeze, QuizStage::Intro),
            ShowPhase::Act3HotSeat => Stage::Quiz(QuizAct::HotSeat, QuizStage::Intro),
            ShowPhase::Act4Save2026 => Stage::Coop(Coop::new(self.deck.coop_seed, ctx.seats, self.deck.spice)),
            ShowPhase::Act5WrappedBingo => Stage::Act5(Act5Stage::Intro),
            ShowPhase::FinaleAwards => {
                // The Goal Bingo Crusher award publishes the top count, which gives the rest
                // away by elimination, so any guess still to play is skipped if the show returns to Act 5.
                self.bingo_guesses_spoiled = true;
                Stage::Finale(self.finale(ctx.now_ms, lobby))
            }
        };
    }

    /// DER-78: the first Goal Bingo card yet to play (its guess,
    /// or its spotlight if it has no guess), or the Finale once every card
    /// has played (at once with no cards). Next never jumps past a
    /// card whose guess has not been revealed or skipped.
    fn next_card_or_finale(&mut self, ctx: &ShowCtx, lobby: &LobbyStats) {
        match (0..self.deck.bingo.len()).find(|i| !self.bingo_played.contains(i)) {
            Some(card) => self.open_card(card),
            None => self.enter(ShowPhase::FinaleAwards, ctx, lobby),
        }
    }

    /// Shows card `card`: its Goal Count Guess while that is still to
    /// play, else its Goal Bingo spotlight. A card's cells are never public
    /// before its guess is revealed or skipped.
    fn open_card(&mut self, card: usize) {
        match self.deck.goal_guess.get(card).and_then(Option::as_ref).map(|r| r.id.clone()) {
            Some(base) if !self.bingo_played.contains(&card) && !self.bingo_guesses_spoiled => {
                let rs = self.open_round(card, &base);
                self.stage = Stage::Act5(Act5Stage::GoalGuess(rs));
            }
            _ => self.spotlight_card(card),
        }
    }

    /// DER-78: card `card`'s Goal Bingo spotlight (right after its guess is
    /// revealed or skipped); from now on the card counts as played.
    fn spotlight_card(&mut self, card: usize) {
        if card < self.deck.bingo.len() {
            self.bingo_played.insert(card);
            self.stage = Stage::Act5(Act5Stage::Bingo(BingoSpot { card, spotlight: None }));
        }
    }

    /// The TV header's "guess i of n": guesses only (a card with no
    /// real goal has none).
    fn goal_guess_count(&self, before: usize) -> usize {
        self.deck.goal_guess.iter().take(before).flatten().count()
    }

    /// Opens round `index` of the current quiz act, or the next act if done.
    fn quiz_round_or_next(&mut self, act: QuizAct, index: usize, ctx: &ShowCtx, lobby: &LobbyStats) {
        self.park_board();
        if let Some((base, kind, phase)) = self.deck.quiz_rounds(act).get(index).map(|r| (r.id.clone(), r.kind, r.hot_seat_phase())) {
            let mut rs = self.open_round(index, &base);
            // DER-110: the title card follows the round played before, not the deck's neighbour (the GM can jump).
            rs.phase_opens = phase.is_some() && phase != self.last_phase;
            self.last_phase = phase;
            let (feud, jeopardy) = self.parked_boards.remove(&base).unwrap_or_default();
            match kind {
                RoundKind::PhotoMeme => rs.sentence = Some(Box::default()),
                RoundKind::PhotoOfTheYear => {
                    self.deck.receipts[index].choices = photo_choices(self.award_winners.values()
                        .chain(&self.deck.award_photos).chain(&self.deck.photos));
                }
                RoundKind::FamilyFeud => rs.feud = Some(feud.unwrap_or_default()),
                RoundKind::PersonalJeopardy => rs.jeopardy = Some(jeopardy.unwrap_or_default()),
                RoundKind::CaptionThis | RoundKind::FakeCaption | RoundKind::FinishSentence | RoundKind::FreezeFrame | RoundKind::OpenWall => {
                    if let AnswerKey::Sentence { preloaded, seed, truth, .. } = &self.deck.quiz_rounds(act)[index].key {
                        for (id, name, _) in preloaded { self.names.insert(id.clone(), name.clone()); }
                        rs.sentence = Some(Box::new(if preloaded.is_empty() { SentencePlay::with_truth(truth.clone()) }
                            else { SentencePlay::from_preloaded(preloaded, *seed, ctx.now_ms) }));
                    }
                }
                _ => {}
            }
            if rs.feud.is_some() {
                self.deal_new_seats(ctx.seats);
            }
            self.stage = Stage::Quiz(act, QuizStage::Round(rs));
            if kind == RoundKind::PhotoMeme { self.ensure_meme_hands(ctx.seats); }
            // DER-77: the Face-Off reps for this board.
            self.refresh_picker(ctx.seats);
            self.refresh_reps(ctx.seats);
        } else {
            self.enter(act.phase().next_act(), ctx, lobby);
        }
    }

    /// The deck round behind the quiz round (or Goal Count Guess) on stage.
    fn round_def(&self, rs: &RoundState) -> Option<&ChoiceRound> {
        match &self.stage {
            Stage::Quiz(act, QuizStage::Round(_)) => self.deck.quiz_rounds(*act).get(rs.index),
            Stage::Act5(Act5Stage::GoalGuess(_)) => self.deck.goal_guess.get(rs.index).and_then(Option::as_ref),
            _ => None,
        }
    }

    /// Reveals the open round, scoring it once per run, and freezes what the
    /// room sees: `points` is exactly what this reveal added to `scores`.
    /// A no-op if nothing is open.
    fn reveal(&mut self) {
        // DER-76: a Family Feud board resolves (its own scoring) instead.
        if matches!(&self.stage, Stage::Quiz(_, QuizStage::Round(rs)) if rs.is_open() && rs.feud.is_some()) {
            self.feud_resolve_now();
            return;
        }
        // DER-77: so does Personal Jeopardy ("End Jeopardy").
        if matches!(&self.stage, Stage::Quiz(_, QuizStage::Round(rs)) if rs.is_open() && rs.jeopardy.is_some()) {
            self.jeopardy_resolve_now();
            return;
        }
        // DER-79: Finish the Sentence moves one stage (writing -> voting -> revealed).
        if self.sentence_open() {
            self.sentence_advance();
            return;
        }
        let scored = match &self.stage {
            Stage::Quiz(act, QuizStage::Round(rs)) if rs.is_open() => {
                self.deck.quiz_rounds(*act).get(rs.index).map(|r| {
                    self.played_prompts.extend(r.prompt_id.iter().cloned());
                    (r.id.clone(), score_choice(r, rs))
                })
            }
            Stage::Act5(Act5Stage::GoalGuess(rs)) if rs.is_open() => {
                self.deck.goal_guess.get(rs.index).and_then(Option::as_ref).map(|r| (r.id.clone(), score_choice(r, rs)))
            }
            _ => return,
        };
        let Some((id, s)) = scored else { return };
        let mut reveal = s.reveal.clone();
        // Every departed seat the reveal names: those it pays and those whose pick it shows.
        reveal.departed_seats.extend(self.departed_of(reveal.points.keys().chain(reveal.seat_picks.keys())));
        if let Stage::Quiz(QuizAct::Receipts, QuizStage::Round(rs)) = &self.stage {
            let round = &self.deck.receipts[rs.index];
            if round.kind == RoundKind::PhotoAward && !self.scored.contains(&id) {
                if let Some(winner) = round.choices.iter().find(|c| reveal.majority_choice_ids.contains(&c.id)) {
                    self.award_winners.insert(rs.index, winner.clone());
                }
            }
        }
        if !self.award(&id, &s) {
            reveal.points.clear();
            reveal.already_scored = true;
        }
        if let Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::GoalGuess(rs)) = &mut self.stage {
            rs.step = RoundStep::Revealed(Box::new(reveal));
        }
    }

    /// D-26: every seat's current pick while a Hot Seat opinion poll is open
    /// (the chibis sprint to their coaster at once). `None` on every other
    /// step, so Receipts and Freeze Frame picks stay secret until the reveal,
    /// and on D-27's scored secret-answer rounds (Who Wrote That?! / Survey
    /// Says!), where a visible pick would let later players copy it.
    fn live_vote(&self) -> Option<&RoundState> {
        let Stage::Quiz(QuizAct::HotSeat, QuizStage::Round(rs)) = &self.stage else { return None };
        let round = self.deck.hot_seat.get(rs.index)?;
        // Minority guesses stay private even when everyone gets a ballot.
        (rs.is_open() && round.sit_out.is_empty() && !matches!(round.key, AnswerKey::Minority { .. })
            && matches!(round.kind, RoundKind::Wyr | RoundKind::MostLikely | RoundKind::ReadTheRoom))
            .then_some(rs)
    }

    fn live_picks(&self) -> Option<BTreeMap<String, RevealSeatPick>> {
        self.live_vote().map(RoundState::seat_picks)
    }

    /// D-26: when Act 4's celebratory beat ends (goal met, auto-advance pending).
    fn coop_advance_at(&self) -> Option<i64> {
        match &self.stage {
            Stage::Coop(c) => c.advance_at,
            _ => None,
        }
    }

    /// When stage 1 next needs a tick (see [`SharedOrders::wake_at`]).
    fn coop_wake_at(&self) -> Option<i64> {
        match &self.stage {
            Stage::Coop(c) => c.wake_at(),
            _ => None,
        }
    }

    /// Stage 1's tank is `Full` (the GM cue moves on to the vault).
    fn coop_tank_full(&self) -> bool {
        matches!(&self.stage, Stage::Coop(c) if c.mission.full())
    }

    /// D-29: the visit id of a scored quiz round that is showing its reveal
    /// (Acts 1-3 and the Act 5 Goal Count Guess), i.e. where auto-advance runs.
    /// DER-76: never on a Family Feud board, whose host flips the rest by hand.
    fn scored_reveal(&self) -> Option<&str> {
        match &self.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::GoalGuess(rs)) if !rs.is_open() && !rs.hosted() => Some(&rs.round_id),
            _ => None,
        }
    }

    /// DER-109: the seats the open Act 3 survey-results round is about (they sit it out).
    fn sitting_out(&self) -> Vec<&str> {
        match &self.stage {
            Stage::Quiz(act, QuizStage::Round(rs)) if rs.is_open() => {
                self.deck.quiz_rounds(*act).get(rs.index).map(|r| r.sit_out.iter().map(String::as_str).collect()).unwrap_or_default()
            }
            _ => vec![],
        }
    }

    /// DER-109: the open survey-results round has nobody left to guess:
    /// every connected seat sits it out or is late (its phone left another seat's ballot).
    fn unguessable(&self, seats: &[SeatRef]) -> bool {
        let out = self.sitting_out();
        let late = self.live_round().map(|rs| &rs.late);
        !out.is_empty() && seats.iter().all(|s| out.contains(&s.id.as_str()) || late.is_some_and(|l| l.contains(&s.id)))
    }

    /// The open choice round (a quiz round or a Goal Count Guess).
    fn live_round(&self) -> Option<&RoundState> {
        match &self.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::GoalGuess(rs)) => Some(rs).filter(|rs| rs.is_open()),
            _ => None,
        }
    }

    /// The visit id of the round on screen, open or revealed.
    fn round_on_screen(&self) -> Option<&str> {
        match &self.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::GoalGuess(rs)) => Some(&rs.round_id),
            _ => None,
        }
    }

    /// The seat the open Goal Count Guess is about (it sits out).
    fn goal_guess_owner(&self) -> Option<&str> {
        match &self.stage {
            Stage::Act5(Act5Stage::GoalGuess(rs)) => self.deck.bingo.get(rs.index).and_then(|c| c.member_id.as_deref()),
            _ => None,
        }
    }

    /// The open round's visit id and whether it takes write-ins (D-24 timer
    /// length). DER-76: a Family Feud board is host-paced (untimed).
    fn timed_round(&self) -> Option<(&RoundState, bool)> {
        match &self.stage {
            Stage::Quiz(act, QuizStage::Round(rs)) if rs.is_open() && !rs.hosted() => Some((rs, self.deck.quiz_rounds(*act).get(rs.index).is_some_and(|r| r.allow_text))),
            Stage::Act5(Act5Stage::GoalGuess(rs)) if rs.is_open() => Some((rs, false)),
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
                CoopStep::Launched => self.enter(ShowPhase::Act4Save2026.next_act(), ctx, lobby),
            },
            Stage::Act5(Act5Stage::Intro) => match self.deck.bingo.is_empty() {
                true => self.enter(ShowPhase::FinaleAwards, ctx, lobby),
                // A replayed Act 5 (all cards played) starts on the first card.
                false => match (0..self.deck.bingo.len()).any(|i| !self.bingo_played.contains(&i)) {
                    true => self.next_card_or_finale(ctx, lobby),
                    false => self.open_card(0),
                },
            },
            Stage::Act5(Act5Stage::GoalGuess(rs)) => match rs.is_open() {
                true => self.reveal(),
                false => self.spotlight_card(rs.index),
            },
            Stage::Act5(Act5Stage::Bingo(_)) => self.next_card_or_finale(ctx, lobby),
            Stage::Finale(_) => {}
        }
    }

    fn skip(&mut self, ctx: &ShowCtx, lobby: &LobbyStats) {
        match self.stage.clone() {
            Stage::Quiz(act, QuizStage::Intro) => self.enter(act.phase().next_act(), ctx, lobby),
            Stage::Quiz(act, QuizStage::Round(rs)) => self.quiz_round_or_next(act, rs.index + 1, ctx, lobby),
            Stage::Coop(_) | Stage::Act5(Act5Stage::Intro) => self.enter(self.stage.phase().next_act(), ctx, lobby),
            // DER-78: skipping a guess still stamps its card.
            Stage::Act5(Act5Stage::GoalGuess(rs)) => self.spotlight_card(rs.index),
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
        Finale { awards, personal, credits: self.deck.credits.unplayed(&self.played_prompts) }
    }

    /// The view. `now` makes the sync windows' time left exact.
    fn view(&self, now: Option<i64>) -> ShowView {
        let answered = |rs: &RoundState| match &rs.sentence {
            Some(p) => p.answered(),
            None => rs.answers.keys().cloned().collect::<Vec<_>>(),
        };
        let secret = !self.sitting_out().is_empty();
        match &self.stage {
            Stage::Quiz(act, qs) => {
                let rounds = self.deck.quiz_rounds(*act);
                let survey_mode = matches!(act, QuizAct::Freeze) && self.deck.survey_mode();
                let v = match qs {
                    QuizStage::Intro => QuizView {
                        survey_mode,
                        step: ShowStep::Intro,
                        round_index: 0,
                        total_rounds: rounds.len(),
                        prompt: None,
                        answered_seat_ids: vec![],
                        answered_count: None,
                        reveal_data: None,
                        bingo_cards: None,
                        feud: None,
                        jeopardy: None,
                        photo_meme: None,
                        sentence: None,
                    },
                    QuizStage::Round(rs) => QuizView {
                        survey_mode,
                        step: if rs.is_open() { act.open_step() } else { act.reveal_step() },
                        round_index: rs.index,
                        total_rounds: rounds.len(),
                        prompt: match act {
                            QuizAct::HotSeat => hot_seat_prompt(rounds, rs),
                            _ => rounds.get(rs.index).map(|r| choice_prompt(r, &rs.round_id)),
                        },
                        answered_seat_ids: if secret { vec![] } else { answered(rs) },
                        answered_count: secret.then(|| rs.answers.len() + rs.decoys.len()),
                        reveal_data: rs.reveal_data(),
                        bingo_cards: None,
                        feud: rs.feud.as_ref().and_then(|p| rounds.get(rs.index).map(|r| self.feud_view(r, p))),
                        jeopardy: rs.jeopardy.as_ref().and_then(|p| rounds.get(rs.index).map(|r| self.jeopardy_view(r, p))),
                        photo_meme: rs.sentence.as_ref().filter(|_| rounds[rs.index].kind == RoundKind::PhotoMeme).map(|p| self.meme_view(&rounds[rs.index].key, p)),
                        sentence: rs.sentence.as_ref().filter(|_| rounds[rs.index].kind != RoundKind::PhotoMeme).map(|p| self.sentence_view(&rounds[rs.index].key, p)),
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
                    survey_mode: false,
                    step: ShowStep::Intro,
                    round_index: 0,
                    total_rounds: self.goal_guess_count(usize::MAX),
                    prompt: None,
                    answered_seat_ids: vec![],
                    answered_count: None,
                    reveal_data: None,
                    bingo_cards: Some(self.deck.bingo.len()),
                    feud: None,
                    jeopardy: None,
                    photo_meme: None,
                    sentence: None,
                }),
                Act5Stage::GoalGuess(rs) => Act5View::Quiz(QuizView {
                    survey_mode: false,
                    step: if rs.is_open() { ShowStep::GoalGuess } else { ShowStep::GoalGuessReveal },
                    round_index: self.goal_guess_count(rs.index),
                    total_rounds: self.goal_guess_count(usize::MAX),
                    prompt: self.deck.goal_guess.get(rs.index).and_then(Option::as_ref).map(|r| ShowPrompt {
                        card_owner_seat_id: self.deck.bingo.get(rs.index).and_then(|c| c.member_id.clone()),
                        ..choice_prompt(r, &rs.round_id)
                    }),
                    answered_seat_ids: answered(rs),
                    answered_count: None,
                    reveal_data: rs.reveal_data(),
                    bingo_cards: Some(self.deck.bingo.len()),
                    feud: None,
                    jeopardy: None,
                    photo_meme: None,
                    sentence: None,
                }),
                Act5Stage::Bingo(spot) => Act5View::Bingo(BingoView { step: ShowStep::BingoSpotlight, bingo_spotlight: self.spotlight(spot) }),
            }),
            Stage::Finale(f) => ShowView::FinaleAwards(FinaleView {
                step: ShowStep::Podium,
                awards: f.awards.clone(),
                personal_awards: f.personal.clone(),
                credits: f.credits.clone(),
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

    /// The member controls route through the guess of any card yet
    /// to play (`open_card`), so they can never show or stamp it early.
    fn bingo(&mut self, action: &BingoAction) -> Result<(), ShowError> {
        let Stage::Act5(Act5Stage::Bingo(spot)) = &mut self.stage else { return Err(ShowError::WrongStep) };
        let n = self.deck.bingo.len();
        let cells = self.deck.bingo.get(spot.card).map_or(0, |c| c.cells.len());
        match action {
            BingoAction::NextMember => {
                let card = (spot.card + 1) % n.max(1);
                self.open_card(card);
            }
            BingoAction::SelectMember { member_id } => {
                let i = self.deck.bingo.iter().position(|c| c.member_id.as_deref() == Some(member_id.as_str())).ok_or(ShowError::UnknownMember)?;
                if i != spot.card {
                    self.open_card(i);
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
            BingoAction::StampNext => {
                let card = spot.card;
                if let Some(next) = next_walk_row(self.deck.bingo.get(card), self.bingo_revealed.get(&card)) {
                    // A whole row lands at once: no single square is spotlit.
                    spot.spotlight = None;
                    self.bingo_revealed.entry(card).or_default().extend(walk_row(next.row, cells));
                }
            }
        }
        Ok(())
    }

    /// DER-111: the open spotlight's next row to reveal, if any is left.
    fn walk_next(&self) -> Option<WalkStep> {
        let Stage::Act5(Act5Stage::Bingo(spot)) = &self.stage else { return None };
        next_walk_row(self.deck.bingo.get(spot.card), self.bingo_revealed.get(&spot.card)).map(|n| WalkStep { card: spot.card, ..n })
    }

    fn host_cues(&self, version: u64) -> HostCues {
        let view = self.view(None);
        let mut cues = HostCues {
            version,
            phase: view.phase(),
            step: view.step(),
            round_id: None,
            correct_choice_id: None,
            correct_choice_ids: vec![],
            correct_label: None,
            actual_value: None,
            survey_tally: None,
            note: None,
            live_answers: vec![],
            bingo_done_cells: vec![],
            next_hint: String::new(),
            feud_board: None,
            jeopardy_board: None,
            sentence_board: None,
            rounds: vec![],
            sitting_out: self.sitting_out().into_iter().map(String::from).collect(),
        };
        if let Stage::Quiz(act, _) = &self.stage {
            cues.rounds = self
                .deck
                .quiz_rounds(*act)
                .iter()
                .enumerate()
                .map(|(index, r)| RoundOutline { index, kind: r.kind, title: r.title.clone(), phase: r.hot_seat_phase() })
                .collect();
        }
        match &self.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::GoalGuess(rs)) => {
                cues.round_id = Some(rs.round_id.clone());
                if let Some(r) = self.round_def(rs) {
                    cues.note = r.note.clone();
                    match &r.key {
                        AnswerKey::Correct(k) | AnswerKey::Feud { top: k, .. } | AnswerKey::GoalCount { correct: k, .. } => {
                            cues.correct_choice_id = Some(k.clone());
                            cues.correct_choice_ids = vec![k.clone()];
                            cues.correct_label = r.choices.iter().find(|c| &c.id == k).map(|c| c.label.clone());
                            if let AnswerKey::GoalCount { actual, .. } = &r.key {
                                cues.actual_value = Some(*actual);
                            }
                        }
                        AnswerKey::Survey { .. } | AnswerKey::ReadRoom { .. } => cues.survey_tally = score_choice(r, rs).reveal.survey_tally,
                        AnswerKey::Minority { correct, .. } => {
                            cues.correct_choice_id = correct.first().cloned();
                            cues.correct_choice_ids = correct.clone();
                            let names: Vec<&str> = r.choices.iter().filter(|c| correct.contains(&c.id)).map(|c| c.label.as_str()).collect();
                            cues.correct_label = Some(names.join(" & "));
                        }
                        AnswerKey::Board { answers, .. } => {
                            cues.feud_board = rs.feud.as_ref().map(|p| FeudHostBoard { answers: answers.clone(), flipped: p.flipped.iter().copied().collect() });
                        }
                        AnswerKey::Jeopardy(_) => cues.jeopardy_board = rs.jeopardy.as_ref().map(|p| self.jeopardy_host_board(r, p)),
                        AnswerKey::Sentence { truth: Some(_), .. } if rs.is_open() => {}
                        AnswerKey::Sentence { .. } => cues.sentence_board = rs.sentence.as_ref().map(|p| self.sentence_host_board(p)),
                        AnswerKey::Date2026 { day_of_year, iso } => {
                            cues.actual_value = Some(u64::from(*day_of_year));
                            cues.correct_label = chrono::NaiveDate::parse_from_str(iso, "%Y-%m-%d").ok().map(|d| d.format("%b %-d, %Y").to_string());
                        }
                        AnswerKey::Meme { .. } | AnswerKey::Majority | AnswerKey::TextMatch { .. } => {}
                    }
                }
                cues.live_answers = rs.live_answers();
            }
            Stage::Coop(c) if c.step == CoopStep::Switchboard && c.mission.full() => {
                // The squads are done; the next beat is the vault charge.
                let m = &c.mission;
                cues.note = Some(format!(
                    "TANK FULL! {} of {} tasks done. The vault opens by itself in a moment: get everyone ready to mash LAUNCH 2026!",
                    m.done, m.to_fill
                ));
            }
            Stage::Coop(c) if c.step == CoopStep::Switchboard => {
                // Who is in which squad, and what they work.
                let m = &c.mission;
                let squads: Vec<String> = m
                    .view(None)
                    .iter()
                    .map(|q| format!("{} ({:?})", q.members.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join(" + "), q.order_kind).to_lowercase())
                    .collect();
                let mut note = format!("Fuel {}% ({} of {} tasks done, {} missed).", m.fuel(), m.done, m.to_fill, m.missed);
                if !squads.is_empty() {
                    note.push_str(&format!(" Order now: {}.", squads.join(", ")));
                }
                // Who the tank is still waiting on (the GM can excuse a quiet phone).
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
            (_, ShowStep::GoalGuessReveal) => "Next: stamp this Goal Bingo card live".into(),
            (_, s) if s.is_open() => "Next: reveal the answer".into(),
            (_, s) if s.is_reveal() => "Next: next round".into(),
            (_, ShowStep::Stage1Switchboard) if self.coop_tank_full() => "Tank full: the vault opens by itself, then everyone mashes to charge it".into(),
            (_, ShowStep::Stage1Switchboard) => "Complete the shared order (a full tank opens the vault by itself), or Next to skip".into(),
            (_, ShowStep::Stage2VaultLaunch) => "Launches by itself when charged; Force Launch to launch now".into(),
            (_, ShowStep::Launched) => "Next: Act 4".into(),
            (_, ShowStep::BingoSpotlight) => "Stamp or spotlight cells, then Next: the next card's goal guess".into(),
            (_, ShowStep::Podium) => "Next: back to the lobby".into(),
            _ => "Start the show".into(),
        };
        if let Stage::Quiz(_, QuizStage::Round(RoundState { feud: Some(p), .. })) = &self.stage {
            cues.next_hint = p.hint().into();
        }
        if let Stage::Quiz(_, QuizStage::Round(RoundState { jeopardy: Some(p), .. })) = &self.stage {
            cues.next_hint = p.hint().into();
        }
        if let Stage::Quiz(_, QuizStage::Round(rs @ RoundState { sentence: Some(p), .. })) = &self.stage {
            if rs.is_open() {
                cues.next_hint = if self.round_def(rs).is_some_and(|r| r.kind == RoundKind::PhotoMeme) {
                    if p.stage == SentenceStage::Writing { "Start the photo vote" } else { "Reveal the meme makers" }.into()
                } else { Run::sentence_hint(p) };
            }
        }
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

    /// A running show owns a frozen lineup independent of later GM moderation.
    pub fn active_deck_media_ids(&self) -> HashSet<String> {
        let mut ids = HashSet::new();
        let Some(run) = &self.run else { return ids };
        let deck = &run.deck;
        ids.extend(deck.act1_photo_ids.iter().cloned());
        for round in deck.receipts.iter().chain(&deck.freeze).chain(&deck.hot_seat) {
            if let Some(media) = &round.media {
                ids.insert(media.media_id.clone());
            }
            if let AnswerKey::Jeopardy(board) = &round.key {
                for clue in board.iter().flat_map(|category| &category.clues) {
                    if let Some(media) = &clue.media {
                        ids.insert(media.media_id.clone());
                    }
                }
            }
        }
        ids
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
            view: self.run.as_ref().map_or(ShowView::Lobby(IdleView { step: ShowStep::Idle }), |r| r.view(now_ms)),
            round_timer: self.timer.as_ref().map(|t| t.view(now_ms)),
            auto_advance: !self.auto_advance_off && !self.auto_advance_disabled,
            advance_timer: self.advance.as_ref().map(|t| t.view(now_ms)),
            goal_walk: self.walk.as_ref().zip(self.run.as_ref().and_then(Run::walk_next)).map(|(t, step)| GoalWalkView {
                next_row: step.row,
                left: step.left,
                timer: t.view(now_ms),
            }),
            live_picks: self.run.as_ref().and_then(Run::live_picks),
        }
    }

    /// D-24: when the room should next call [`ShowEngine::tick`] (`None`: no
    /// auto-reveal pending, e.g. paused or untimed).
    pub fn next_wake_ms(&self) -> Option<i64> {
        let coop = self.run.as_ref().and_then(Run::coop_advance_at);
        let orders = self.run.as_ref().and_then(Run::coop_wake_at);
        let sentence = self.run.as_ref().and_then(Run::sentence_due_at);
        let walk = self.walk.as_ref().and_then(RoundTimer::due_at);
        [self.timer.as_ref().and_then(RoundTimer::due_at), coop, orders, self.advance.as_ref().and_then(RoundTimer::due_at), sentence, walk].into_iter().flatten().min()
    }

    ///
    pub fn tick(&mut self, armed_at: Option<u64>, ctx: &ShowCtx) -> Outcome {
        if armed_at.is_some_and(|v| v != self.version) {
            return Outcome::Unchanged;
        }
        if self.run.as_ref().and_then(Run::coop_advance_at).is_some_and(|at| ctx.now_ms >= at) {
            return self.gm(&ShowGmCommand::ShowNext { expect_version: Some(self.version) }, None, ctx).unwrap_or(Outcome::Unchanged);
        }
        // DER-79: everyone wrote (or voted): Finish the Sentence moves on,
        // whoever is still connected (never a dead pause).
        if self.run.as_ref().and_then(Run::sentence_due_at).is_some_and(|at| ctx.now_ms >= at) {
            return self.gm(&ShowGmCommand::ShowNext { expect_version: Some(self.version) }, None, ctx).unwrap_or(Outcome::Unchanged);
        }
        // D-30: Mission Control expires and hands out orders on the clock. Like
        // player input, it never bumps `version`.
        if self.in_mission() {
            return self.seats_changed(ctx);
        }
        // DER-111: the goal walk's next stamp is due; same path as the GM's "Next goal".
        if self.walk.as_ref().is_some_and(|t| t.is_due(ctx.now_ms)) {
            let before = self.version;
            let stamp = ShowGmCommand::ShowBingoAction { action: BingoAction::StampNext, expect_version: before };
            let out = self.gm(&stamp, None, ctx).unwrap_or(Outcome::Unchanged);
            if self.version != before {
                // A run of the clock's own rows, unbroken by anything else.
                let first = self.walk_auto.filter(|(_, last)| *last == before).map_or(before, |(first, _)| first);
                self.walk_auto = Some((first, self.version));
            }
            return out;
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

    /// `show-play-mode`: `seat`'s phone switched to Simple (`true`) or
    /// Full. A squad with a Simple phone gets [`SYNC_WINDOW_COZY_MS`] from its
    /// next attempt (an attempt already under way keeps its window). Never
    /// bumps `version`; `Changed` when a squad's window on screen moved.
    pub fn set_play_mode(&mut self, seat: &str, simple: bool) -> Outcome {
        let before = self.in_mission().then(|| self.public_snapshot_at(0));
        let moved = match simple {
            true => self.simple_seats.insert(seat.to_string()),
            false => self.simple_seats.remove(seat),
        };
        self.sync_simple();
        match before {
            Some(b) if moved && b != self.public_snapshot_at(0) => Outcome::Changed,
            _ => Outcome::Unchanged,
        }
    }

    /// Hands stage 1 the engine's Simple Mode seats.
    fn sync_simple(&mut self) {
        if let Some(Run { stage: Stage::Coop(c), .. }) = self.run.as_mut() {
            c.mission.simple.clone_from(&self.simple_seats);
        }
    }

    fn in_mission(&self) -> bool {
        matches!(&self.run, Some(Run { stage: Stage::Coop(c), .. }) if c.step == CoopStep::Switchboard)
    }

    /// D-30: brings Mission Control in line with `ctx.seats` at `ctx.now_ms`
    /// (the clock's tick, and every join, leave, kick or dropped phone).
    /// Never bumps `version`. `Changed` when any phone's view moved.
    pub fn seats_changed(&mut self, ctx: &ShowCtx) -> Outcome {
        // DER-109: the last seat that could guess left: reveal now, not after the clock.
        if self.run.as_ref().is_some_and(|r| r.unguessable(ctx.seats)) {
            return self.gm(&ShowGmCommand::ShowReveal { expect_version: Some(self.version) }, None, ctx).unwrap_or(Outcome::Unchanged);
        }
        if !self.in_mission() {
            // DER-76: a phone that joins during a Family Feud board gets a team.
            // DER-77: a rep who drops hands the buzzer to a teammate.
            let dealt = match self.run.as_mut() {
                Some(r) if r.jeopardy_open() => r.refresh_picker(ctx.seats),
                Some(r) if r.feud_open() => {
                    let dealt = r.deal_new_seats(ctx.seats);
                    r.refresh_reps(ctx.seats) || dealt
                }
                _ => false,
            };
            // DER-79: the last seat still writing (or voting) left: everyone's in.
            let settled = match self.run.as_mut() {
                Some(r) if r.sentence_open() => {
                    let moved = r.sentence_settle(ctx);
                    r.ensure_meme_hands(ctx.seats) || moved
                }
                _ => false,
            };
            if dealt || settled {
                self.remember(ctx.seats);
                return Outcome::Changed;
            }
            return Outcome::Unchanged;
        }
        // Late joiners' names, for the GM's "Shouting now" cue.
        self.remember(ctx.seats);
        let Some(Run { stage: Stage::Coop(c), .. }) = self.run.as_mut() else { return Outcome::Unchanged };
        if c.step != CoopStep::Switchboard {
            return Outcome::Unchanged;
        }
        let moved = c.mission.reconcile(ctx.seats, ctx.now_ms);
        let beat = c.settle_advance(ctx.now_ms, ctx.timers.coop_advance_ms);
        if moved || beat {
            Outcome::Changed
        } else {
            Outcome::Unchanged
        }
    }

    pub fn arm_all_in(&mut self, ctx: &ShowCtx) -> Outcome {
        let Some(t) = self.timer.as_ref() else { return Outcome::Unchanged };
        if t.paused || t.all_in_at.is_some() || ctx.seats.is_empty() {
            return Outcome::Unchanged;
        }
        let all_in = self
            .run
            .as_ref()
            .and_then(Run::timed_round)
            .is_some_and(|(rs, _)| {
                // A Goal Count Guess does not wait on its card's owner (who cannot answer),
                // nor any round on a late seat (its phone left another seat's ballot).
                let owner = self.run.as_ref().and_then(Run::goal_guess_owner);
                // DER-109: a survey-results round waits on the seats sitting it out too (their
                // decoy lock-in), so the count never tells a guesser from a sit-out.
                let mut eligible = ctx.seats.iter().filter(|s| owner != Some(s.id.as_str()) && !rs.late.contains(&s.id)).peekable();
                rs.round_id == t.round_id && eligible.peek().is_some() && eligible.all(|s| rs.answers.contains_key(&s.id) || rs.decoys.contains(&s.id))
            });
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
        // DER-79: a Finish the Sentence stage that just opened sees who is here.
        if let Some(r) = self.run.as_mut().filter(|r| r.sentence_open()) {
            r.sentence_settle(ctx);
        }
        let open = self.run.as_ref().and_then(Run::timed_round).map(|(rs, text)| (rs.round_id.clone(), text));
        self.timer = match open {
            None => None,
            Some((id, _)) if self.timer.as_ref().is_some_and(|t| t.round_id == id) => self.timer.take(),
            Some((round_id, text)) => {
                let zoom = self.run.as_ref().is_some_and(|r| r.timed_round().and_then(|(rs, _)| r.round_def(rs)).is_some_and(|d| d.kind == RoundKind::ZoomRoulette));
                let ms = ctx.timers.round_ms(text);
                Some(RoundTimer::new(round_id, if zoom { ms.min(12_000) } else { ms }, ctx.now_ms))
            }
        };
        let revealed = self.run.as_ref().and_then(Run::scored_reveal).map(str::to_owned);
        let ms = ctx.timers.auto_advance_ms;
        self.advance = match revealed {
            Some(_) if self.auto_advance_off || ms == 0 => None,
            None => None,
            Some(id) if self.advance.as_ref().is_some_and(|t| t.round_id == id) => self.advance.take(),
            Some(id) => Some(RoundTimer { held: self.room_paused, ..RoundTimer::new(id, ms, ctx.now_ms) }),
        };
        // DER-111: an open Goal Bingo spotlight with goals left walks itself,
        // under the same Auto-advance switch (and `RR_REVEAL_ADVANCE_MS=0`).
        // A paused walk stays paused from one row to the next on its card.
        let step = self.run.as_ref().and_then(Run::walk_next);
        self.walk = match step {
            Some(_) if self.auto_advance_off || ms == 0 => None,
            None => None,
            Some(step) => {
                let id = walk_id(&step);
                let card = format!("walk:{}:", step.card);
                match self.walk.take() {
                    Some(t) if t.round_id == id => Some(t),
                    prev => {
                        let paused = prev.is_some_and(|t| t.paused && t.round_id.starts_with(&card));
                        let fresh = RoundTimer::new(id, GOAL_WALK_ROW_MS, ctx.now_ms);
                        Some(RoundTimer { held: self.room_paused, paused, ..fresh })
                    }
                }
            }
        };
    }

    /// D-29: the room-wide GM pause (`set-paused` on `/ws/gm`) also holds the
    /// reveal's auto-advance countdown. `Changed` (and a `version` bump, so a
    /// queued waker is stale) when a running advance countdown froze or resumed.
    pub fn set_room_paused(&mut self, paused: bool, now_ms: i64) -> Outcome {
        self.room_paused = paused;
        let mut moved = false;
        // DER-111: the goal walk holds too.
        for t in [self.advance.as_mut(), self.walk.as_mut()].into_iter().flatten().filter(|t| t.held != paused) {
            t.reanchor(now_ms);
            t.held = paused;
            moved = true;
        }
        if !moved {
            return Outcome::Unchanged;
        }
        self.version += 1;
        Outcome::Changed
    }

    /// `show-timer-pause` / `show-timer-extend`. `wrong_step` without a running countdown.
    /// D-29: on a scored reveal they act on the auto-advance countdown instead.
    fn timer_command(&mut self, cmd: &ShowGmCommand, now_ms: i64) -> Result<(), ShowError> {
        // DER-111: in a Goal Bingo spotlight they pause (or stretch) the goal walk.
        let t = self.timer.as_mut().or(self.advance.as_mut()).or(self.walk.as_mut()).ok_or(ShowError::WrongStep)?;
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
                correct_choice_ids: vec![],
                correct_label: None,
                actual_value: None,
                survey_tally: None,
                note: None,
                live_answers: vec![],
                bingo_done_cells: vec![],
                next_hint: "Start the show".into(),
                feud_board: None,
                jeopardy_board: None,
                sentence_board: None,
                rounds: vec![],
                sitting_out: vec![],
            },
        }
    }

    /// DER-124 review: a Hold (`show-timer-pause`, `paused: true`) tapped on a
    /// version the goal walk's clock has since stepped past still holds the
    /// walk, so one tap stops a walk in progress. Only when every version since
    /// the tap is one of the walk's own rows: anything else that moved the show
    /// (a GM command, a new card) still makes it stale. The version stays
    /// required; the server, not the page, decides.
    fn walk_hold_survives(&self, cmd: &ShowGmCommand, tapped: u64) -> bool {
        matches!(cmd, ShowGmCommand::ShowTimerPause { paused: true, .. })
            && self.timer.is_none()
            && self.advance.is_none()
            && self.walk.as_ref().is_some_and(|t| !t.paused)
            && self.walk_auto.is_some_and(|(first, last)| last == self.version && first <= tapped && tapped < last)
    }

    /// DER-123: the paired host phone's judging key ([`HostKey`]).
    pub fn host_key(&self) -> HostKey {
        HostKey::from_cues(&self.host_cues())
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

    pub fn gm(&mut self, cmd: &ShowGmCommand, deck: Option<&DeckSource>, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
        if cmd.expect_version().is_some_and(|e| e != self.version && !self.walk_hold_survives(cmd, e)) {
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
        // DER-109: a survey-results round nobody here can guess opens straight to its reveal
        // (DER-110: one this command opened still shows its phase's title card).
        let opened = self.run.as_ref().and_then(Run::round_on_screen) != before.run.as_ref().and_then(Run::round_on_screen);
        if let Some(r) = self.run.as_mut().filter(|r| r.unguessable(ctx.seats)) {
            r.reveal();
            if let Stage::Quiz(_, QuizStage::Round(RoundState { step: RoundStep::Revealed(rd), .. })) = &mut r.stage {
                rd.opened_to_reveal = opened;
            }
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
        self.sync_simple();
        // D-30: a freshly opened stage 1 gets a visit id that is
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
            ShowGmCommand::ShowStart { .. } => {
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
            ShowGmCommand::ShowBingoAction { action, .. } => run.bingo(action),
            ShowGmCommand::ShowFeudReveal { .. }
            | ShowGmCommand::ShowFeudStrike { .. }
            | ShowGmCommand::ShowFeudSetControl { .. }
            | ShowGmCommand::ShowFeudReopenBuzz { .. }
            | ShowGmCommand::ShowFeudRevealAll { .. }
            | ShowGmCommand::ShowFeudShuffleTeams { .. } => run.feud_command(cmd, ctx),
            ShowGmCommand::ShowFeudSwapRep { team, .. } => run.swap_rep(*team, ctx),
            ShowGmCommand::ShowJeopardyPick { .. }
            | ShowGmCommand::ShowJeopardyJudge { .. }
            | ShowGmCommand::ShowJeopardySkip { .. }
            | ShowGmCommand::ShowJeopardyBack { .. } => run.jeopardy_command(cmd, ctx),
            ShowGmCommand::ShowJumpRound { round_index, .. } => {
                let Stage::Quiz(act, _) = &run.stage else { return Err(ShowError::WrongStep) };
                let act = *act;
                if *round_index >= run.deck.quiz_rounds(act).len() {
                    return Err(ShowError::InvalidInput("No such round"));
                }
                run.quiz_round_or_next(act, *round_index, ctx, &lobby);
                Ok(())
            }
            ShowGmCommand::ShowCoopExcuse { seat_id } => match &mut run.stage {
                Stage::Coop(c) if c.step == CoopStep::Switchboard => {
                    c.mission.excuse(seat_id).ok_or(ShowError::InvalidInput("That player is not in Mission Control"))?;
                    c.mission.reconcile(ctx.seats, ctx.now_ms);
                    c.settle_advance(ctx.now_ms, ctx.timers.coop_advance_ms);
                    Ok(())
                }
                _ => Err(ShowError::WrongStep),
            },
            ShowGmCommand::ShowStart { .. }
            | ShowGmCommand::ShowJumpAct { .. }
            | ShowGmCommand::ShowResetLobby
            | ShowGmCommand::ShowTimerPause { .. }
            | ShowGmCommand::ShowTimerExtend { .. }
            | ShowGmCommand::ShowSetAutoAdvance { .. } => Ok(()),
        }
    }

    pub fn submit_answer(&mut self, seat: &SeatRef, round_id: &str, input: AnswerInput) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let text = input.text.as_deref().map(|t| clean_text(t, MAX_TEXT_ANSWER_CHARS + 1));
        let given = usize::from(input.choice_id.is_some()) + usize::from(text.is_some()) + usize::from(input.day_of_year.is_some());
        if given != 1 {
            return Err(ShowError::InvalidAnswer("Send exactly one of choiceId, text or dayOfYear"));
        }
        // D-26: a changed pick moves that chibi on every TV (not while the picks are secret).
        let live = run.live_vote().is_some();
        if run.live_round().is_some_and(|rs| rs.round_id == round_id && rs.late.contains(&seat.id)) {
            return Err(ShowError::JoinedLate);
        }
        let (rs, value) = match &mut run.stage {
            Stage::Quiz(act, QuizStage::Round(rs)) => {
                let round = run.deck.quiz_rounds(*act).get(rs.index).ok_or(ShowError::StaleRound)?;
                if rs.round_id != round_id {
                    return Err(ShowError::StaleRound);
                }
                // DER-109: a survey-results round's subject knows the answer: they sit it out.
                if round.sit_out.contains(&seat.id) {
                    return Err(ShowError::AuthorLocked);
                }
                let value = match (&input.choice_id, text) {
                    (None, None) if round.kind == RoundKind::PhotoDate => AnswerValue::Date2026(input.day_of_year.filter(|d| (1..=365).contains(d)).ok_or(ShowError::InvalidAnswer("Choose a day in 2026"))?),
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
            // DER-78: a Goal Count Guess takes one of its count brackets.
            Stage::Act5(Act5Stage::GoalGuess(rs)) => {
                let round = run.deck.goal_guess.get(rs.index).and_then(Option::as_ref).ok_or(ShowError::StaleRound)?;
                if rs.round_id != round_id {
                    return Err(ShowError::StaleRound);
                }
                // The card's owner knows the answer: they sit this one out.
                if run.deck.bingo.get(rs.index).and_then(|c| c.member_id.as_deref()) == Some(seat.id.as_str()) {
                    return Err(ShowError::AuthorLocked);
                }
                let value = match &input.choice_id {
                    Some(c) if round.choices.iter().any(|x| &x.id == c) => AnswerValue::Choice(c.clone()),
                    Some(_) => return Err(ShowError::InvalidAnswer("Unknown choice")),
                    None => return Err(ShowError::InvalidAnswer("Pick a goal count")),
                };
                (rs, value)
            }
            _ => return Err(ShowError::StaleRound),
        };
        if !rs.is_open() {
            return Err(ShowError::AnswersClosed);
        }
        let out = match rs.upsert(&seat.id, value) {
            Outcome::HostCuesOnly if live => Outcome::Changed,
            out => out,
        };
        run.names.insert(seat.id.clone(), seat.name.clone());
        Ok(out)
    }

    fn current_round_mut(&mut self) -> Option<&mut RoundState> {
        match &mut self.run.as_mut()?.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::GoalGuess(rs)) => Some(rs),
            _ => None,
        }
    }

    /// DER-109: `(seat, round id)` for each seated phone that sits out the
    /// open survey-results round (told privately; never in a public frame).
    pub fn sitting_out(&self, seats: &[SeatRef]) -> Vec<(String, String)> {
        let Some(run) = self.run.as_ref() else { return vec![] };
        let Stage::Quiz(_, QuizStage::Round(rs)) = &run.stage else { return vec![] };
        let out = run.sitting_out();
        seats.iter().filter(|s| out.contains(&s.id.as_str()) && !rs.late.contains(&s.id)).map(|s| (s.id.clone(), rs.round_id.clone())).collect()
    }

    /// DER-109: (seat, round id) of each connected seat that answered an open
    /// round whose seat ids are secret (see `QuizView::answered_count`): its
    /// phone hears its own lock-in privately, a reloaded one too.
    pub fn secret_ballots(&self, seats: &[SeatRef]) -> Vec<(String, String)> {
        let Some(run) = self.run.as_ref().filter(|r| !r.sitting_out().is_empty()) else { return vec![] };
        let Stage::Quiz(_, QuizStage::Round(rs)) = &run.stage else { return vec![] };
        seats.iter().filter(|s| rs.answers.contains_key(&s.id)).map(|s| (s.id.clone(), rs.round_id.clone())).collect()
    }

    /// DER-109: the decoy "lock in" of a seat sitting the open survey-results
    /// round out. It counts toward `answeredCount` and the all-in beat like a
    /// guess (so the count never tells them apart), and scores and shows nothing.
    pub fn sit_out_lock_in(&mut self, seat: &SeatRef, round_id: &str) -> Result<Outcome, ShowError> {
        let run = self.run.as_mut().ok_or(ShowError::NotRunning)?;
        let Stage::Quiz(act, QuizStage::Round(rs)) = &mut run.stage else { return Err(ShowError::StaleRound) };
        if rs.round_id != round_id {
            return Err(ShowError::StaleRound);
        }
        if !rs.is_open() {
            return Err(ShowError::AnswersClosed);
        }
        if rs.late.contains(&seat.id) {
            return Err(ShowError::JoinedLate);
        }
        if !run.deck.quiz_rounds(*act).get(rs.index).is_some_and(|r| r.sit_out.contains(&seat.id)) {
            return Err(ShowError::WrongStep);
        }
        Ok(if rs.decoys.insert(seat.id.clone()) { Outcome::Changed } else { Outcome::Unchanged })
    }

    /// The phone with `device_key` is leaving `seat`: if the seat holds a
    /// ballot in the open round (or sits it out), that phone answers this
    /// round from no other seat. Call before [`Self::forget_seat`].
    pub fn seat_left(&mut self, seat: &str, device_key: Option<&str>) {
        let Some(key) = device_key else { return };
        let Some(run) = self.run.as_mut() else { return };
        let sits_out = run.sitting_out().contains(&seat);
        let Some(rs) = (match &mut run.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::GoalGuess(rs)) => Some(rs),
            _ => None,
        })
        .filter(|rs| rs.is_open() && !rs.hosted()) else {
            return;
        };
        if sits_out || rs.answers.contains_key(seat) || rs.departed.contains_key(seat) || rs.decoys.contains(seat) {
            rs.left_with_ballot.insert(key.to_string(), seat.to_string());
        }
    }

    /// A phone with `device_key` took `seat`. If that phone left another seat
    /// holding a ballot in the open round, `seat` answers from the next round.
    /// A fresh phone (a late arrival, or one taking a seat over) plays this round.
    pub fn seat_joined(&mut self, seat: &str, device_key: Option<&str>) {
        let Some(key) = device_key else { return };
        if let Some(rs) = self.current_round_mut().filter(|rs| rs.is_open() && !rs.hosted()) {
            if rs.left_with_ballot.get(key).is_some_and(|left| left != seat) {
                rs.late.insert(seat.to_string());
            }
        }
    }

    /// `(seat, round id)` for each connected seat that joined the open round late.
    pub fn joined_late(&self, seats: &[SeatRef]) -> Vec<(String, String)> {
        let Some(rs) = self.run.as_ref().and_then(Run::live_round) else { return vec![] };
        seats.iter().filter(|s| rs.late.contains(&s.id)).map(|s| (s.id.clone(), rs.round_id.clone())).collect()
    }

    /// DER-109: whether `seat` tapped its decoy lock-in on the open round.
    pub fn sat_out_locked_in(&self, seat: &str) -> bool {
        self.run.as_ref().and_then(Run::live_round).is_some_and(|rs| rs.decoys.contains(seat))
    }

    /// This seat's answer to `round_id` while that visit is the current round.
    pub fn answer_of(&self, round_id: &str, seat: &str) -> Option<AnswerView> {
        let rs = match &self.run.as_ref()?.stage {
            Stage::Quiz(_, QuizStage::Round(rs)) | Stage::Act5(Act5Stage::GoalGuess(rs)) => rs,
            _ => return None,
        };
        if rs.round_id != round_id {
            return None;
        }
        // DER-79: your ending while writing, then your vote.
        if let Some(p) = &rs.sentence {
            return match p.stage {
                SentenceStage::Writing if self.run.as_ref()?.round_def(rs)?.kind == RoundKind::PhotoMeme =>
                    p.submitted(seat).map(|id| AnswerView::Choice { choice_id: id.to_string() }),
                SentenceStage::Writing => p.submitted(seat).map(|t| AnswerView::Text { text: t.to_string() }),
                SentenceStage::Voting | SentenceStage::Revealed => p.vote_of(seat).map(|e| AnswerView::Choice { choice_id: e.to_string() }),
            };
        }
        rs.answers.get(seat).map(|a| a.value.view())
    }

    /// A seat is leaving the room for good (a guest): if the reveal on screen names it, the reveal
    /// keeps `member` so every TV, a reloaded one too, still draws their name and face.
    pub fn remember_departed(&mut self, seat: &str, member: RevealMember) -> Outcome {
        // An unpaid board credit still pays them when that board ends.
        if let Some(r) = self.run.as_mut().filter(|r| r.holds_board_credit(seat)) {
            r.departed.insert(seat.to_string(), member.clone());
        }
        // ... and so does an accepted answer in the open round (see `forget_seat`).
        if self.current_round_mut().is_some_and(|rs| rs.is_open() && rs.answers.contains_key(seat)) {
            if let Some(r) = self.run.as_mut() {
                r.departed.insert(seat.to_string(), member.clone());
            }
        }
        match self.current_round_mut().map(|rs| &mut rs.step) {
            Some(RoundStep::Revealed(r)) if r.names(seat) => {
                r.departed_seats.insert(seat.to_string(), member);
                Outcome::Changed
            }
            _ => Outcome::Unchanged,
        }
    }

    /// The host removed `seat` from the room (a kick, not a dropped phone):
    /// nothing waits out a seat grace for it. Mission Control stops waiting on
    /// it at the next [`Self::seats_changed`] (the caller's, right after); the
    /// other acts already count connected seats only. Points it earned stay.
    pub fn seat_removed(&mut self, seat: &str) {
        if let Some(Run { stage: Stage::Coop(c), .. }) = self.run.as_mut() {
            if let Some(crew) = c.mission.crew.get_mut(seat) {
                crew.removed = true;
            }
        }
    }

    pub fn forget_seat(&mut self, seat: &str) -> Outcome {
        self.lobby.last_reaction_ms.remove(seat);
        // DER-76: a guest who left for good is off their Family Feud team.
        let teamed = self.run.as_mut().is_some_and(|r| r.feud_teams.remove(seat).is_some());
        if teamed && self.run.as_ref().is_some_and(|r| r.feud_open() || r.jeopardy_open()) {
            let _ = self.current_round_mut().filter(|rs| rs.is_open()).and_then(|rs| rs.answers.remove(seat));
            return Outcome::Changed;
        }
        // DER-79: their unfinished ending (or open vote) goes with them.
        if self.current_round_mut().filter(|rs| rs.is_open()).and_then(|rs| rs.sentence.as_mut()).is_some_and(|p| p.forget(seat)) {
            return Outcome::Changed;
        }
        // Rule A: an accepted answer still pays the seat that earned it at the reveal.
        let Some(rs) = self.current_round_mut().filter(|rs| rs.is_open()) else { return Outcome::Unchanged };
        rs.late.remove(seat);
        if rs.decoys.remove(seat) {
            return Outcome::Changed;
        }
        match rs.answers.remove(seat) {
            Some(a) => {
                rs.departed.insert(seat.to_string(), a);
                Outcome::Changed
            }
            None => Outcome::Unchanged,
        }
    }

    /// `show-coop-input`. `ctx.seats` are the currently connected seats.
    /// Stage 1: `control_id` is the squad the phone acted for and
    /// `attempt` the attempt it saw; the server stamps the action with its
    /// own clock and decides the sync (see [`SharedOrders::act`]). An action
    /// that cannot count (a retired squad, another attempt, a beat, a repeat
    /// tap) changes nothing and is no error. `visit` is the `missionVisit`
    /// the phone saw: required, and an action from another visit is
    /// `StaleRound` (squad ids restart every visit). D-26: meeting the goal
    /// (tank full, vault charged) starts the `coop_advance_ms` beat (public
    /// `advancing`); [`ShowEngine::tick`] then advances. Never bumps `version` itself.
    #[allow(clippy::too_many_arguments)]
    pub fn coop_input(&mut self, seat: &SeatRef, stage: CoopStageId, control_id: &str, value: CoopValue, visit: Option<u64>, attempt: Option<u32>, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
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
                if !matches!(value, CoopValue::Bool(_)) || (value == CoopValue::Bool(false) && c.mission.squads.iter().any(|q| q.id == control_id && !q.members[..q.holders].contains(&seat.id))) {
                    return Err(ShowError::InvalidInput("Send value true"));
                }
                // Only a clock tick can charge a timeout. Late input is inert
                // even if it races the scheduled tick.
                if c.mission.squads.iter().any(|q| q.phase == SquadPhase::Open && q.deadline().is_some_and(|d| ctx.now_ms > d)) {
                    return Ok(Outcome::Unchanged);
                }
                let swept = c.mission.settle(seats, ctx.now_ms);
                let acted = c.mission.act(&seat.id, control_id, attempt, value == CoopValue::Bool(true), ctx.now_ms);
                let mut joined = false;
                for id in acted.iter().flatten() {
                    joined |= c.contributors.insert(id.clone());
                }
                let served = c.mission.deal(seats, ctx.now_ms);
                if swept || acted.is_some() || joined || served {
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
    use crate::model::{PromptCategory, SubmissionItem, SurveyAnswer};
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
            happened_at: None,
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
            // DER-109: dee (never a seat here) answered, making a Spot the Minority round.
            survey_answers: vec![SurveyAnswer {
                question_id: "unhinged-01".into(),
                member_id: "dee".into(),
                member_name: "DEE".into(),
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

    /// A Goal Bingo action made on the version the GM is looking at.
    fn stamp(e: &mut ShowEngine, action: BingoAction, src: &DeckSource, seats: &[SeatRef]) -> Result<Outcome, ShowError> {
        let cmd = ShowGmCommand::ShowBingoAction { action, expect_version: e.version() };
        gm(e, cmd, src, seats)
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
            ["lobby", "act1_receipts", "act2_freeze_frame", "act4_save_2026", "act3_hot_seat", "act5_wrapped_bingo", "finale_awards"]
        );
        let phases: Vec<Value> = HotSeatPhase::ALL.iter().map(|p| serde_json::to_value(p).unwrap()).collect();
        assert_eq!(phases, ["would_you_rather", "finish_sentence", "most_likely", "family_feud", "personal_jeopardy"]);
        assert_eq!(serde_json::to_value(ShowStep::Stage1Switchboard).unwrap(), "stage1_switchboard");
        assert_eq!(serde_json::to_value(ShowStep::Stage2VaultLaunch).unwrap(), "stage2_vault_launch");
        assert_eq!(serde_json::to_value(ShowStep::UnfrozenReveal).unwrap(), "unfrozen_reveal");
        assert_eq!(serde_json::to_value(ShowReaction::GoalpostMove).unwrap(), "goalpost_move");
        let c: ShowRoomCommand = serde_json::from_value(json!({"type": "show-submit-answer", "roundId": "r", "choiceId": "c1"})).unwrap();
        assert!(matches!(c, ShowRoomCommand::ShowSubmitAnswer { choice_id: Some(_), text: None, .. }));
        let c: ShowRoomCommand = serde_json::from_value(json!({"type": "show-coop-input", "stage": "switchboard", "controlId": "x", "value": 3})).unwrap();
        assert!(matches!(c, ShowRoomCommand::ShowCoopInput { value: CoopValue::Number(_), .. }));
        let c: ShowGmCommand = serde_json::from_value(json!({"type": "show-bingo-action", "action": "spotlight_cell", "cellIndex": 3, "expectVersion": 4})).unwrap();
        assert!(matches!(c, ShowGmCommand::ShowBingoAction { action: BingoAction::SpotlightCell { cell_index: 3 }, expect_version: 4 }));
        let c: ShowGmCommand = serde_json::from_value(json!({"type": "show-bingo-action", "action": "select_member", "memberId": "ann", "expectVersion": 2})).unwrap();
        assert_eq!(serde_json::to_value(&c).unwrap(), json!({"type": "show-bingo-action", "action": "select_member", "memberId": "ann", "expectVersion": 2}));
        let c: ShowGmCommand = serde_json::from_value(json!({"type": "show-bingo-action", "action": "stamp_next", "expectVersion": 7})).unwrap();
        assert!(matches!(c, ShowGmCommand::ShowBingoAction { action: BingoAction::StampNext, expect_version: 7 }));
        // DER-111: a Goal Bingo tap names the version it was made on, or it doesn't parse.
        assert!(serde_json::from_value::<ShowGmCommand>(json!({"type": "show-bingo-action", "action": "stamp_all"})).is_err());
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
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[seat("ann")]).unwrap();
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
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &seats).unwrap();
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
            ShowStep::GoalGuess,
            ShowStep::GoalGuessReveal,
            ShowStep::BingoSpotlight,
            ShowStep::Podium,
        ] {
            assert!(seen.iter().any(|(_, s)| *s == step), "never saw {step:?}");
        }
    }

    #[test]
    fn act1_scoring_and_spoiler_safety() {
        let src = photo_source(1);
        let (a, b) = (seat("ann"), seat("bob"));
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[a.clone(), b.clone()]).unwrap();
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
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &seats).unwrap();
        let (mut reveals, mut replays) = (0, 0);
        for i in 0..400 {
            if e.phase() == ShowPhase::Lobby {
                break;
            }
            let open = e.public_snapshot().view.step().is_open();
            let hosted = |k: RoundKind| matches!(k, RoundKind::FamilyFeud | RoundKind::PersonalJeopardy);
            if let Some(p) = e.public_snapshot().view.quiz().and_then(|q| q.prompt.clone()).filter(|p| open && !hosted(p.kind)) {
                for (k, s) in seats.iter().enumerate() {
                    if p.kind == RoundKind::PhotoMeme {
                        if let Some((_, photos)) = e.meme_hand(&s.id) {
                            e.meme_pick(s, &p.round_id, &photos[0].media_id, &ctx(&seats)).unwrap();
                        } else {
                            let mine = e.sentence_mine(&seats);
                            let other = mine.iter().find(|(id, _, _)| id != &s.id).unwrap();
                            e.meme_vote(s, &p.round_id, &other.2, &ctx(&seats)).unwrap();
                        }
                        continue;
                    }
                    if let Some(play) = e.public_snapshot().view.quiz().and_then(|q| q.sentence.clone()) {
                        if play.stage == SentenceStage::Writing {
                            e.sentence_submit(s, &p.round_id, &s.name, &ctx(&seats)).unwrap();
                        } else {
                            let mine = e.sentence_mine(&seats);
                            let other = mine.iter().find(|(id, _, _)| id != &s.id).unwrap();
                            e.sentence_vote(s, &p.round_id, &other.2, &ctx(&seats)).unwrap();
                        }
                        continue;
                    }
                    let input = match (p.kind, p.choices.get((i + k) % p.choices.len().max(1))) {
                        (_, Some(c)) => AnswerInput { choice_id: Some(c.id.clone()), ..Default::default() },
                        (_, None) => AnswerInput { text: Some("x".into()), ..Default::default() },
                    };
                    // A Goal Count Guess's card owner sits it out.
                    if p.card_owner_seat_id.as_deref() != Some(s.id.as_str()) {
                        e.submit_answer(s, &p.round_id, input).unwrap();
                    }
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
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[]).unwrap();
        let v = e.version();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowNext { expect_version: Some(v) }, &src, &[]), Ok(Outcome::Changed));
        let after = e.public_snapshot();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowNext { expect_version: Some(v) }, &src, &[]), Err(ShowError::StaleVersion));
        assert_eq!(e.public_snapshot(), after);
    }

    fn caption_photos() -> DeckSource {
        let mut src = rich_source();
        src.media = ["Beach day", "Snow day", "Picnic", "Christmas dinner"].into_iter().enumerate()
            .map(|(i, text)| media(&format!("p{i}"), "ann", MediaKind::Photo, text, AssignedAct::Receipts, None)).collect();
        src
    }

    fn photo_source(n: usize) -> DeckSource {
        let mut src = rich_source();
        src.media = (0..n).map(|i| media(&format!("p{i}"), "ann", MediaKind::Photo,
            &format!("  real caption {i}  "), AssignedAct::Receipts, None)).collect();
        src
    }

    #[test]
    fn d40_awards_then_memes_then_four_winners() {
        let src = photo_source(37);
        let seats = [seat("bob")];
        let mut e = ShowEngine::with_seed(7);
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &seats).unwrap();
        let deck = &e.run.as_ref().unwrap().deck;
        use RoundKind::{PhotoAward, PhotoMeme, PhotoOfTheYear};
        assert_eq!(deck.receipts.iter().map(|r| r.kind).collect::<Vec<_>>(),
            [PhotoAward, PhotoAward, PhotoAward, PhotoAward, PhotoMeme, PhotoMeme, PhotoMeme, PhotoMeme, PhotoOfTheYear]);
        let ids = |pool: &[ShowChoice]| pool.iter().map(|c| c.media.as_ref().unwrap().media_id.clone()).collect::<BTreeSet<_>>();
        let awards = ids(&deck.award_photos);
        let memes = ids(&deck.meme_photos);
        assert_eq!((awards.len(), memes.len()), (16, 21));
        assert!(awards.is_disjoint(&memes));
        assert_eq!(awards.union(&memes).cloned().collect::<HashSet<_>>(), e.active_deck_media_ids());
        let mut displayed = BTreeSet::new();
        let mut winners = BTreeSet::new();
        for at in 0..4 {
            jump_round(&mut e, &src, &seats, at);
            assert_eq!(e.public_snapshot().round_timer.unwrap().total_ms, 45_000);
            let p = open_prompt(&e);
            assert_eq!(p.choices.len(), 4);
            for choice in &p.choices {
                let m = choice.media.as_ref().unwrap();
                assert!(displayed.insert(m.media_id.clone()));
                assert_eq!(m.caption, Some(format!("real caption {}", &m.media_id[1..])));
                assert!(choice.member_id.is_none());
            }
            let c = &p.choices[at];
            assert!(winners.insert(c.media.as_ref().unwrap().media_id.clone()));
            e.submit_answer(&seats[0], &p.round_id, AnswerInput { choice_id: Some(c.id.clone()), ..Default::default() }).unwrap();
            next(&mut e, &src, &seats);
            assert_eq!(open_prompt(&e).choices, p.choices);
        }
        assert_eq!(displayed, awards);
        jump_round(&mut e, &src, &seats, 8);
        assert_eq!(e.public_snapshot().round_timer.unwrap().total_ms, 45_000);
        let finalists = open_prompt(&e).choices;
        assert_eq!(ids(&finalists), winners);
        assert!(finalists.iter().all(|c| c.media.as_ref().unwrap().caption.is_some()));
        next(&mut e, &src, &seats);
        assert_eq!(open_prompt(&e).choices, finalists);
    }

    #[test]
    fn d40_duplicate_files_prefer_first_caption_and_keep_unknown_files() {
        let mut src = photo_source(5);
        src.media[0].caption = "   ".into();
        src.media[4].caption.clear();
        for m in &src.media[..3] { src.media_hashes.insert(m.id.clone(), "ab".repeat(32)); }
        let deck = ShowDeck::build(&src, 1, 7);
        let photos: Vec<_> = deck.photos.iter().map(|c| c.media.as_ref().unwrap()).collect();
        assert_eq!(photos.iter().map(|m| m.media_id.as_str()).collect::<Vec<_>>(), ["p1", "p3", "p4"]);
        assert_eq!(photos[0].caption.as_deref(), Some("real caption 1"));
        assert_eq!(photos[2].caption, None);
        src.media.truncate(3);
        let single = ShowDeck::build(&src, 1, 7);
        assert_eq!(single.receipts.len(), 1);
        assert_eq!(single.receipts[0].kind, RoundKind::WhoSubmitted);
        assert_eq!(single.receipts[0].media.as_ref().unwrap().media_id, "p1");
        let mut e = ShowEngine::with_seed(7);
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[]).unwrap();
        assert_eq!(e.active_deck_media_ids(), src.media.iter().map(|m| m.id.clone()).collect());
    }

    #[test]
    fn d40_deck_scales_and_winners_advance_even_after_skips() {
        let mut src = caption_photos();
        for n in 0usize..=20 {
            src.media = (0..n).map(|i| media(&format!("p{i}"), "ann", MediaKind::Photo, "secret", AssignedAct::Receipts, None)).collect();
            let deck = ShowDeck::build(&src, 1, 7);
            assert!(!deck.receipts.is_empty());
            for r in &deck.receipts {
                assert!(!r.allow_text);
                assert!(!choice_prompt(r, &r.id).choices.iter().any(|c| c.label == "secret"));
                match r.kind {
                    RoundKind::PhotoAward | RoundKind::PhotoOfTheYear => {
                        let ids: BTreeSet<_> = r.choices.iter().map(|c| &c.media.as_ref().unwrap().media_id).collect();
                        assert_eq!(ids.len(), n.min(4));
                    }
                    RoundKind::WhoSubmitted => assert_eq!(n, 1),
                    RoundKind::PhotoMeme | RoundKind::CrowdPick => {}
                    _ => panic!("unexpected kind {:?}", r.kind),
                }
            }
            if n == 0 { assert!(deck.receipts.iter().all(|r| r.kind == RoundKind::CrowdPick)); }
            if n == 1 { assert_eq!((deck.receipts.len(), deck.receipts[0].kind), (1, RoundKind::WhoSubmitted)); }
            if n >= 2 {
                let awards = (n - 2).clamp(1, 4);
                let memes = (n / 2).min(4);
                assert_eq!(deck.receipts.len(), awards + memes + 1);
                assert!(deck.receipts[..awards].iter().all(|r| r.kind == RoundKind::PhotoAward));
                assert!(deck.receipts[awards..awards + memes].iter().all(|r| r.kind == RoundKind::PhotoMeme));
                assert_eq!(deck.receipts.last().unwrap().kind, RoundKind::PhotoOfTheYear);
            }
        }
        let seats = [seat("bob")];
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &src, &seats).unwrap();
        let mut wins = vec![];
        for at in kind_at(&e, RoundKind::PhotoAward).into_iter().skip(1) {
            jump_round(&mut e, &src, &seats, at);
            let p = open_prompt(&e);
            let c = p.choices.iter().find(|c| !wins.contains(&c.media.clone().unwrap().media_id)).unwrap();
            wins.push(c.media.clone().unwrap().media_id);
            e.submit_answer(&seats[0], &p.round_id, AnswerInput { choice_id: Some(c.id.clone()), ..Default::default() }).unwrap();
            next(&mut e, &src, &seats);
            assert_eq!(reveal_data(&e).points["bob"], points::MAJORITY + points::FASTEST_BONUS);
            assert_eq!(reveal_data(&e).points["ann"], points::PHOTO_SUBMITTER);
        }
        let at = kind_at(&e, RoundKind::PhotoOfTheYear)[0];
        jump_round(&mut e, &src, &seats, at);
        let finalists: BTreeSet<_> = open_prompt(&e).choices.iter().map(|c| c.media.clone().unwrap().media_id).collect();
        assert_eq!(finalists.len(), 4);
        assert!(wins.iter().all(|id| finalists.contains(id)));
    }

    #[test]
    fn d40_frozen_meme_hands_spread_and_avoid_repeats_across_rounds() {
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        for n in [32, 37] {
            let src = photo_source(n);
            let mut e = ShowEngine::with_seed(7);
            gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &seats).unwrap();
            let pool: BTreeSet<_> = e.run.as_ref().unwrap().deck.meme_photos.iter()
                .map(|c| c.media.as_ref().unwrap().media_id.clone()).collect();
            let mut seen = BTreeSet::new();
            for at in 4..8 {
                jump_round(&mut e, &src, &seats[..3], at);
                assert!(e.public_snapshot().round_timer.is_none());
                let mut frozen = e.current_round_mut().unwrap().sentence.as_ref().unwrap().hands.clone();
                assert_eq!(frozen.len(), 3);
                assert_eq!(e.seats_changed(&ctx(&seats)), Outcome::Changed);
                let joined = &e.current_round_mut().unwrap().sentence.as_ref().unwrap().hands;
                frozen.insert("dee".into(), joined["dee"].clone());
                assert_eq!(&frozen, joined);
                e.seats_changed(&ctx(&seats[1..]));
                e.seats_changed(&ctx(&seats));
                let rid = round_id(&e);
                let mut used = BTreeSet::new();
                for s in &seats {
                    let (id, cards) = e.meme_hand(&s.id).unwrap();
                    assert_eq!(id, rid);
                    assert_eq!(cards, frozen[&s.id]);
                    assert_eq!(cards.len(), 4);
                    for m in &cards {
                        assert!(pool.contains(&m.media_id));
                        assert!(seen.insert((s.id.clone(), m.media_id.clone())));
                        used.insert(m.media_id.clone());
                    }
                    e.meme_pick(s, &rid, &cards[0].media_id, &ctx(&seats)).unwrap();
                }
                if at == 4 { assert_eq!(used.len(), 16); }
                next(&mut e, &src, &seats);
                let ballot = &e.run.as_ref().unwrap().meme_ballot_used;
                assert!(frozen.values().all(|cards| ballot.contains(&cards[0].media_id)));
                let ann = e.sentence_mine(&seats).into_iter().find(|row| row.0 == "ann").unwrap().2;
                e.meme_vote(&seats[1], &rid, &ann, &ctx(&seats)).unwrap();
                next(&mut e, &src, &seats);
                assert!(e.run.as_ref().unwrap().meme_winner_used.contains(&frozen["ann"][0].media_id));
            }
            assert_eq!(seen.len(), 64);
        }
    }

    #[test]
    fn d40_meme_deal_prefers_unused_then_uncrowned_then_winners_before_repeats() {
        let src = photo_source(22);
        let mut e = ShowEngine::with_seed(9);
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[]).unwrap();
        let run = e.run.as_mut().unwrap();
        let ids: Vec<_> = run.deck.meme_photos.iter().map(|c| c.media.as_ref().unwrap().media_id.clone()).collect();
        run.meme_ballot_used.extend(ids[1..4].iter().cloned());
        run.meme_winner_used.insert(ids[3].clone());
        run.meme_seat_seen.insert("ann".into(), ids[4..].iter().cloned().collect());
        jump_round(&mut e, &src, &[], 4);
        let fallback = e.meme_hand("ann").unwrap();
        assert_eq!(e.meme_hand("ann").unwrap(), fallback);
        e.seats_changed(&ctx(&[seat("ann")]));
        let deal = e.meme_hand("ann").unwrap();
        assert_eq!(deal, fallback);
        assert_eq!(deal.1[0].media_id, ids[0]);
        assert_eq!(deal.1[3].media_id, ids[3]);
        assert!(deal.1[1..3].iter().all(|m| ids[1..3].contains(&m.media_id)));
        jump_round(&mut e, &src, &[seat("ann")], 4);
        let replay = e.meme_hand("ann").unwrap().1;
        assert_eq!(replay.iter().map(|m| &m.media_id).collect::<BTreeSet<_>>().len(), 4);
        assert!(replay.iter().all(|m| ids.contains(&m.media_id)));
    }

    #[test]
    fn d39_meme_private_hands_anonymous_vote_and_solo_auto_reveal() {
        let src = caption_photos();
        let players = [seat("ann"), seat("bob")];
        for seats in [&players[..1], &players[..]] {
            let mut e = ShowEngine::default();
            gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &src, seats).unwrap();
            let at = kind_at(&e, RoundKind::PhotoMeme)[0];
            jump_round(&mut e, &src, seats, at);
            let id = round_id(&e);
            for s in seats {
                let (_, hand) = e.meme_hand(&s.id).unwrap();
                assert!(hand.iter().all(|m| m.caption.is_some()));
                assert_eq!(hand.iter().map(|m| &m.media_id).collect::<BTreeSet<_>>().len(), 4);
                assert!(e.sentence_submit(s, &id, "fake", &ctx(seats)).is_err());
                assert!(e.meme_pick(s, &id, "foreign", &ctx(seats)).is_err());
                e.meme_pick(s, &id, &hand[0].media_id, &ctx(seats)).unwrap();
                assert_eq!(json!(e.public_snapshot())["photoMeme"]["entries"], json!([]));
            }
            e.tick(None, &ShowCtx { now_ms: e.next_wake_ms().unwrap(), ..ctx(seats) });
            if seats.len() > 1 {
                let frame = json!(e.public_snapshot());
                let vote = &frame["photoMeme"];
                assert_eq!(vote["stage"], "voting");
                for entry in vote["entries"].as_array().unwrap() {
                    assert!(entry["media"].get("caption").is_none());
                    assert!(entry.get("seatId").is_none() && entry.get("name").is_none());
                }
                let own = &e.sentence_mine(seats)[0].2;
                assert_eq!(e.meme_vote(&seats[0], &id, own, &ctx(seats)), Err(ShowError::SelfVote));
                e.meme_vote(&seats[1], &id, own, &ctx(seats)).unwrap();
                next(&mut e, &src, seats);
                assert_eq!(reveal_data(&e).points["ann"], points::SENTENCE_CROWN + points::SENTENCE_VOTE);
            }
            let frame = json!(e.public_snapshot());
            assert_eq!(frame["photoMeme"]["stage"], "revealed");
            assert!(frame["photoMeme"]["entries"].as_array().unwrap().iter().all(|e| e["media"]["caption"].is_string()));
            assert_eq!(frame["photoMeme"]["entries"].as_array().unwrap().len(), seats.len());
            assert!(frame["photoMeme"]["entries"][0]["seatId"].is_string());
        }
    }

    fn legacy_caption(e: &mut ShowEngine, kind: RoundKind, truth: &str) {
        let deck = &mut e.run.as_mut().unwrap().deck;
        let r = &mut deck.receipts[3];
        r.media = deck.photos[3].media.clone();
        r.media.as_mut().unwrap().caption = None;
        r.kind = kind;
        r.choices.clear();
        r.allow_text = true;
        r.key = AnswerKey::Sentence { truth: (kind == RoundKind::FakeCaption).then(|| truth.into()), author_name: None, seed: 7, max_chars: MAX_TEXT_ANSWER_CHARS, preloaded: vec![] };
    }

    #[test]
    fn d38_fake_caption_requires_a_fake() {
        let src = caption_photos();
        let seats = [seat("ann"), seat("bob")];
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &src, &seats).unwrap();
        legacy_caption(&mut e, RoundKind::FakeCaption, "Christmas dinner");
        jump_round(&mut e, &src, &seats, 3);
        let rid = round_id(&e);
        for text in ["Christmas dinner", "  CHRISTMAS  dinner ", "Christmas\ndinner"] {
            assert!(matches!(e.sentence_submit(&seats[0], &rid, text, &ctx(&seats)), Err(ShowError::InvalidAnswer(_))));
        }
        e.sentence_submit(&seats[0], &rid, "Christmas brunch", &ctx(&seats)).unwrap();
        next(&mut e, &src, &seats);
        let frame = json!(e.public_snapshot());
        assert_eq!(frame.to_string().matches("Christmas dinner").count(), 1);
        assert!(frame.to_string().contains("Christmas brunch"));
    }

    #[test]
    fn d38_import_cannot_repeat_an_open_wall() {
        let mut src = wyr_source(&[("ann", 0), ("bob", 1)]);
        src.feud = imports(0, 2);
        src.survey_questions[0].kind = SurveyQuestionKind::Open;
        src.survey_questions[0].prompt = "Name something you pack".into();
        src.survey_questions[0].choices.clear();
        src.feud.survey_says[0].prompt = " Name something you pack ".into();
        for (a, text) in src.survey_answers.iter_mut().zip(["Shoes", "Socks"]) {
            a.selected_choice = None;
            a.custom_answer = Some(text.into());
        }
        let deck = ShowDeck::build(&src, 1, 7);
        assert_eq!(deck.freeze[0].kind, RoundKind::OpenWall);
        let imports: Vec<_> = deck.hot_seat.iter().filter(|r| r.kind == RoundKind::SurveySays).map(|r| r.title.as_str()).collect();
        assert_eq!(imports, ["Name thing 1"]);
        src.survey_answers.pop();
        let short = ShowDeck::build(&src, 1, 7);
        assert_eq!(short.hot_seat.iter().filter(|r| r.kind == RoundKind::SurveySays).count(), 2);
    }

    fn custom_grid() -> crate::jeopardy_board::Board {
        serde_json::from_value(json!({"categories": vec![json!({
            "title":"Travel", "clues": vec![json!({"clue":"Who visited New\nYork with Mary   Jane?",
                "answer":"New York", "nominatorName":"Mary Jane"}); 3]
        }); 3]})).unwrap()
    }

    #[test]
    fn d38_redacts_multiline_custom_clues_before_display() {
        let src = DeckSource { jeopardy: Some(custom_grid()), members: members(), ..Default::default() };
        let mut e = to_jeopardy(&src, &[]);
        gm(&mut e, jpick(0, 0), &src, &[]).unwrap();
        let text = jeo(&e).active.unwrap().clue;
        assert!(text.contains("Who visited"));
        assert!(!text.contains("York") && !text.contains("Jane"), "{text}");
        gm(&mut e, JSKIP, &src, &[]).unwrap();
        assert_eq!(jeo(&e).revealed_answer.as_deref(), Some("New York"));
        assert_eq!(jeo(&e).nominator_name.as_deref(), Some("Mary Jane"));
    }

    #[test]
    fn d38_skipped_award_and_unopened_clue_reach_finale() {
        let mut src = wyr_source(&[("ann", 0), ("bob", 1)]);
        let mut award = quote("award", "ann", PromptCategory::AwardNomination, "Award", "MVP");
        award.assigned_act = AssignedAct::HotSeat;
        src.prompts = vec![award, quote("brag", "ann", PromptCategory::BragOrDisaster, "", "Finished a marathon")];
        let mut board = custom_grid();
        board.categories[0].clues[0].prompt_id = Some("brag".into());
        src.jeopardy = Some(board);
        let seats = [seat("ann"), seat("bob")];
        let mut e = open_act3(&src, &seats);
        assert_eq!(open_prompt(&e).kind, RoundKind::WhoWroteThat);
        gm(&mut e, ShowGmCommand::ShowSkip { expect_version: None }, &src, &seats).unwrap();
        assert_eq!(jeo(&e).clues_left, 9);
        next(&mut e, &src, &seats);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards }, &src, &seats).unwrap();
        let frame = json!(e.public_snapshot());
        assert_eq!(frame["superlatives"][0]["award"], "MVP");
        assert_eq!(frame["highlights"][0]["text"], "Finished a marathon");
    }

    #[test]
    fn d38_unlinked_clue_does_not_claim_an_unrelated_award() {
        let mut board = custom_grid();
        board.categories[0].clues[0].clue = "Who won the NBA MVP award?".into();
        let src = DeckSource { jeopardy: Some(board), members: members(),
            prompts: vec![quote("award", "ann", PromptCategory::AwardNomination, "", "MVP")], ..Default::default() };
        let mut e = to_jeopardy(&src, &[]);
        gm(&mut e, jpick(0, 0), &src, &[]).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards }, &src, &[]).unwrap();
        assert_eq!(json!(e.public_snapshot())["superlatives"][0]["award"], "MVP");
    }

    #[test]
    fn d38_photo_rotation_and_anonymous_caption_scoring() {
        let seats = [seat("ann"), seat("bob"), seat("cy")];
        let mut src = rich_source();
        src.media = (0..30).map(|i| {
            let mut m = media(&format!("p{i}"), "ann", MediaKind::Photo, &format!("real caption {i}"), AssignedAct::Receipts, None);
            m.happened_at = Some("2026-04-02".into());
            m
        }).collect();
        let deck = ShowDeck::build(&src, 1, 7);
        assert_eq!(deck.receipts.len(), 9);
        assert!(!deck.lineup().to_string().contains("real caption"));
        for (kind, count) in [(RoundKind::ZoomRoulette, 0), (RoundKind::PhotoMeme, 4), (RoundKind::PhotoAward, 4), (RoundKind::PhotoOfTheYear, 1)] {
            assert_eq!(deck.receipts.iter().filter(|r| r.kind == kind).count(), count);
        }
        for kind in [RoundKind::CaptionThis, RoundKind::FakeCaption] {
            let mut e = ShowEngine::with_seed(7);
            gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &src, &seats).unwrap();
            legacy_caption(&mut e, kind, "real caption 3");
            let at = 3;
            for replay in [false, true] {
                jump_round(&mut e, &src, &seats, at);
                let rid = round_id(&e);
                assert!(open_prompt(&e).media.is_some());
                for seat in &seats { e.sentence_submit(seat, &rid, &format!("writing {}", seat.id), &ctx(&seats)).unwrap(); }
                let writing = json!(e.public_snapshot());
                assert_eq!(writing["sentence"]["stage"], "writing");
                assert!(!writing.to_string().contains("real caption"));
                next(&mut e, &src, &seats);
                let vote = json!(e.public_snapshot());
                let ballot = vote["sentence"]["entries"].as_array().unwrap();
                let fake = kind == RoundKind::FakeCaption;
                assert_eq!(ballot.len(), 3 + usize::from(fake));
                assert!(ballot.iter().all(|entry| entry.as_object().unwrap().len() == 3));
                assert_eq!(vote.to_string().matches("real caption").count(), usize::from(fake));
                assert!(!vote.to_string().contains("truth"));
                let mine = e.sentence_mine(&seats);
                assert_eq!(mine.len(), 3);
                assert_eq!(e.sentence_vote(&seats[0], &rid, &mine[0].2, &ctx(&seats)), Err(ShowError::SelfVote));
                let truth = ballot.iter().find(|x| x["text"].as_str().unwrap().starts_with("real caption"));
                let pick = truth.map_or(mine[1].2.as_str(), |x| x["id"].as_str().unwrap());
                e.sentence_vote(&seats[0], &rid, pick, &ctx(&seats)).unwrap();
                for seat in &seats[1..] { e.sentence_vote(seat, &rid, &mine[0].2, &ctx(&seats)).unwrap(); }
                next(&mut e, &src, &seats);
                let shown = e.public_snapshot().view.quiz().unwrap().sentence.clone().unwrap();
                assert_eq!(shown.stage, SentenceStage::Revealed);
                assert_eq!(reveal_data(&e).already_scored, replay);
                assert_eq!(shown.entries.iter().filter(|x| x.name.is_some()).count(), 3);
                let ann = shown.entries.iter().find(|x| x.seat_id.as_deref() == Some("ann")).unwrap();
                if fake {
                    assert_eq!(shown.entries.iter().filter(|x| x.real_caption).count(), 1);
                    assert_eq!(ann.voter_names, ["BOB", "CY"]);
                    assert_eq!(e.scores()["ann"], points::CORRECT + 2 * points::SENTENCE_VOTE);
                } else {
                    assert!(ann.crowned);
                    assert_eq!(e.scores()["ann"], points::SENTENCE_CROWN + 2 * points::SENTENCE_VOTE);
                }
            }
        }
    }

    #[test]
    fn d38_custom_board_secrets_and_single_home_credits() {
        let mut src = wyr_source(&[("ann", 0), ("bob", 1)]);
        let mut award = quote("award", "ann", PromptCategory::AwardNomination, "Award", "Best dance");
        award.about_member_id = Some("bob".into());
        award.assigned_act = AssignedAct::HotSeat;
        let mut other = award.clone();
        other.id = "other".into();
        other.answer_text = "Pie champ".into();
        other.assigned_act = AssignedAct::Unassigned;
        src.prompts = vec![award, other,
            quote("brag", "cy", PromptCategory::BragOrDisaster, "", "Baked bread"),
            quote("played", "dee", PromptCategory::BragOrDisaster, "", "Dropped it"),
            quote("joke", "bob", PromptCategory::InsideJoke, "", "  Verbatim!  "),
        ];
        let mut board: crate::jeopardy_board::Board = serde_json::from_value(json!({"categories": vec![json!({
            "title":"Tiny Menaces", "clues": vec![json!({"clue": "Who did it?", "answer":"Secret answer",
            "subjectMemberId":"bob", "nominatorName":"Secret author"}); 4]
        }); 4]})).unwrap();
        board.categories[3].clues[3].prompt_id = Some("played".into());
        src.jeopardy = Some(board);
        let deck = ShowDeck::build(&src, 1, 7);
        assert!(deck.survey_mode());
        assert_eq!(deck.freeze.len(), 1);
        assert_eq!(deck.freeze[0].kind, RoundKind::ReadTheRoom);
        assert_eq!(deck.hot_seat.len(), 2);
        assert!(!deck.lineup().to_string().contains("Secret"));
        let seats = [seat("ann"), seat("bob")];
        let mut with_clip = src.clone();
        with_clip.media.push(media("clip", "ann", MediaKind::Video, "video", AssignedAct::FreezeFrame, Some(3.0)));
        let video = ShowDeck::build(&with_clip, 1, 7);
        assert_eq!(video.freeze[0].kind, RoundKind::FreezeFrame);
        assert_eq!(video.hot_seat[0].kind, RoundKind::ReadTheRoom);
        let mut e = open_act3(&src, &seats);
        assert!(!json!(e.public_snapshot()).to_string().contains(" — by "));
        next(&mut e, &src, &seats);
        assert_eq!(reveal_data(&e).note.as_deref(), Some("Nominated: BOB — by ANN"));
        next(&mut e, &src, &seats);
        assert_eq!(jeo(&e).clues_left, 16);
        for cmd in [None, Some(jpick(3, 3))] {
            if let Some(cmd) = cmd { gm(&mut e, cmd, &src, &seats).unwrap(); }
            let frame = json!(e.public_snapshot()).to_string();
            for key in ["Secret", "nominatorName", "subjectMemberId", "revealedAnswer"] { assert!(!frame.contains(key)); }
        }
        assert_eq!(jeo(&e).active.unwrap().value, 800);
        gm(&mut e, JSKIP, &src, &seats).unwrap();
        assert_eq!(jeo(&e).nominator_name.as_deref(), Some("Secret author"));
        assert_eq!(jeo(&e).revealed_answer.as_deref(), Some("Secret answer"));
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards }, &src, &seats).unwrap();
        let finale = json!(e.public_snapshot());
        assert_eq!(finale["superlatives"], json!([{"award":"Pie champ","nomineeName":"BOB","nominatorName":"ANN","nominatorMemberId":"ann"}]));
        assert_eq!(finale["highlights"], json!([{"text":"Baked bread","authorName":"CY","authorMemberId":"cy"}]));
        assert_eq!(finale["lore"], json!(["  Verbatim!  "]));
    }

    #[test]
    fn timeline_dates_are_private_and_score_by_distance_once() {
        let mut src = rich_source();
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        for invalid in ["2026-02-29", "2025-12-31", "2026-1-1"] {
            src.media[0].happened_at = Some(invalid.into());
            assert!(photo_date(&src.media[0]).is_none());
        }
        src.media[0].happened_at = Some("2026-07-01".into());
        let mut e = ShowEngine::default();
        for replay in [false, true] {
            gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &src, &seats).unwrap();
            let r = &mut e.run.as_mut().unwrap().deck.receipts[0];
            let (day_of_year, iso) = photo_date(&src.media[0]).unwrap();
            r.kind = RoundKind::PhotoDate;
            r.choices.clear();
            r.key = AnswerKey::Date2026 { day_of_year, iso };
            next(&mut e, &src, &seats);
            let rid = round_id(&e);
            let public = serde_json::to_string(&e.public_snapshot()).unwrap();
            assert!(!public.contains("Beach day") && !public.contains("2026-07-01"));
            assert_eq!(e.host_cues().actual_value, Some(182));
            let day = |n| AnswerInput { day_of_year: Some(n), ..Default::default() };
            for bad in [day(0), day(366), AnswerInput { choice_id: Some("c0".into()), ..day(1) }, AnswerInput { text: Some("date".into()), ..Default::default() }] {
                assert!(e.submit_answer(&seats[0], &rid, bad).is_err());
            }
            for (seat, guess) in seats.iter().zip([182, 181, 62, 61]) {
                e.submit_answer(seat, &rid, day(guess)).unwrap();
            }
            next(&mut e, &src, &seats);
            let rd = reveal_data(&e);
            assert_eq!(rd.actual_date.as_deref(), Some("2026-07-01"));
            assert_eq!(rd.already_scored, replay);
            assert_eq!(rd.winner_seat_ids, ["ann"]);
            assert!(e.run.as_ref().unwrap().stats.values().all(|stats| stats.majority == 0));
            assert_eq!(rd.seat_picks["dee"], RevealSeatPick::Date { day_of_year: 61 });
            assert_eq!((e.scores()["ann"], e.scores()["bob"], e.scores()["cy"]), (1300, 950, 50));
            assert_eq!(e.scores().get("dee").copied().unwrap_or_default(), 0);
            next(&mut e, &src, &seats);
            assert!(e.submit_answer(&seats[0], &round_id(&e), day(1)).is_err());
        }
    }

    #[test]
    fn eighteen_question_deck_keeps_all_walls_and_names_offline_authors() {
        let mut src = DeckSource { members: members(), survey_questions: wyr_polls(3), ..Default::default() };
        for i in 0..15 {
            let id = format!("q{i}");
            let kind = if i < 7 { SurveyQuestionKind::MostLikely } else { SurveyQuestionKind::Open };
            src.survey_questions.push(SurveyQuestion { id: id.clone(), kind, prompt: format!("Question {i}?"), choices: vec![], allow_custom_answer: false });
            for (author, target) in [("ann", "bob"), ("dee", "cy")] {
                let mut answer = ml_answer(&id, author, target);
                if i >= 7 {
                    answer.target_member_id = None;
                    answer.custom_answer = Some(format!("answer {target}"));
                }
                src.survey_answers.push(answer);
            }
        }
        let deck = ShowDeck::build(&src, 1, 9);
        assert!(deck.survey_mode());
        assert_eq!(deck.freeze.len(), 8);
        assert!(deck.freeze.iter().all(|r| r.kind == RoundKind::OpenWall));
        assert!(!deck.hot_seat.iter().any(|r| r.kind == RoundKind::OpenWall));
        src.media.push(media("clip", "ann", MediaKind::Video, "clip", AssignedAct::FreezeFrame, Some(2.0)));
        let deck = ShowDeck::build(&src, 1, 9);
        assert!(!deck.survey_mode());
        let count = |kind| deck.hot_seat.iter().filter(|r| r.kind == kind).count();
        assert_eq!((count(RoundKind::Wyr), count(RoundKind::FamilyFeud), count(RoundKind::OpenWall), deck.hot_seat.len()), (3, 7, 8, 19));
        let seats = [seat("ann")];
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        for replay in [false, true] {
            gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: 3, expect_version: None }, &src, &seats).unwrap();
            let rid = round_id(&e);
            let play = e.public_snapshot().view.quiz().unwrap().sentence.clone().unwrap();
            assert_eq!(play.stage, SentenceStage::Voting);
            assert!(play.entries.iter().all(|entry| entry.name.is_none() && entry.seat_id.is_none()));
            let mine = &e.sentence_mine(&seats)[0].2;
            assert_eq!(e.sentence_vote(&seats[0], &rid, mine, &ctx(&seats)), Err(ShowError::SelfVote));
            let other = play.entries.iter().find(|entry| entry.id != *mine).unwrap();
            e.sentence_vote(&seats[0], &rid, &other.id, &ctx(&seats)).unwrap();
            next(&mut e, &src, &seats);
            let play = e.public_snapshot().view.quiz().unwrap().sentence.clone().unwrap();
            assert!(play.entries.iter().any(|entry| entry.name.as_deref() == Some("DEE") && entry.crowned));
            assert_eq!(reveal_data(&e).already_scored, replay);
            assert_eq!(e.scores()["dee"], 500);
        }
        src.survey_answers.retain(|a| a.member_id == "ann");
        src.survey_answers.extend(src.survey_answers.clone());
        assert!(!ShowDeck::build(&src, 1, 9).hot_seat.iter().any(|r| r.kind == RoundKind::OpenWall));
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
        assert!(!p.allow_text && p.choices.is_empty());
        let text = serde_json::to_string(&s).unwrap();
        assert!(!text.contains("Clip from"), "{text}");
        let rid = p.round_id;
        let seats = [a.clone(), seat("bob")];
        assert!(e.sentence_submit(&a, &rid, &"x".repeat(141), &ctx(&seats)).is_err());
        e.sentence_submit(&a, &rid, &"x".repeat(140), &ctx(&seats)).unwrap();
        e.sentence_submit(&seats[1], &rid, "splash", &ctx(&seats)).unwrap();
        gm(&mut e, ShowGmCommand::ShowUnfreeze { expect_version: None }, &src, &seats).unwrap();
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Frozen);
        let mine = e.sentence_mine(&seats);
        let id = &mine[0].2;
        assert_eq!(e.sentence_vote(&a, &rid, id, &ctx(&seats)), Err(ShowError::SelfVote));
        e.sentence_vote(&seats[1], &rid, id, &ctx(&seats)).unwrap();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowUnfreeze { expect_version: None }, &src, &[]), Ok(Outcome::Changed));
        let s = e.public_snapshot();
        assert_eq!(s.view.step(), ShowStep::UnfrozenReveal);
        let rd = s.view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!(rd.text_answers.len(), 2);
        assert!(rd.note.unwrap().contains("He fell in the pool"));
        assert_eq!(s.scores.get("ann"), Some(&500));
    }

    #[test]
    fn hot_seat_reveals_survey_tallies_and_custom_answers() {
        let mut src = rich_source();
        src.survey_questions = vec![
            // A 3-way Would You Rather stays a live poll (Read the Room needs exactly 2 sides).
            SurveyQuestion { id: "q1".into(), kind: SurveyQuestionKind::Wyr, prompt: "A, B or C?".into(), choices: vec!["A".into(), "B".into(), "C".into()], allow_custom_answer: true },
            // DER-109: a Wild Scenario write-in plays as "whose answer is this?", never re-asked.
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
            ans("q1", "cy", Some(0), Some("Befriend them"), None),
            ans("q2", "ann", None, Some("Run AND hide"), None),
            ans("q3", "ann", None, None, Some("dee")),
            ans("q3", "bob", None, None, Some("dee")),
        ];
        let (a, b, c) = (seat("ann"), seat("bob"), seat("cy"));
        // DER-109: guessers are connected (a survey round nobody here can guess reveals at once).
        let here = [a.clone(), b.clone(), c.clone()];
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &here).unwrap();
        let kinds: Vec<RoundKind> = e.run.as_ref().unwrap().deck.hot_seat.iter().map(|r| r.kind).collect();
        assert_eq!(kinds, vec![RoundKind::Wyr, RoundKind::WhoWroteThat, RoundKind::MostLikely, RoundKind::PersonalJeopardy]);
        next(&mut e, &src, &here);
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Vote);
        let text = serde_json::to_string(&e.public_snapshot()).unwrap();
        assert!(!text.contains("surveyTally"), "{text}");
        assert_eq!(e.host_cues().survey_tally.unwrap().iter().map(|t| t.count).collect::<Vec<_>>(), vec![1, 2, 0]);
        let rid = round_id(&e);
        e.submit_answer(&a, &rid, AnswerInput { choice_id: Some("c1".into()), ..Default::default() }).unwrap();
        e.submit_answer(&b, &rid, AnswerInput { choice_id: Some("c0".into()), ..Default::default() }).unwrap();
        assert!(e.submit_answer(&b, &rid, AnswerInput { text: Some("Bake them cookies".into()), ..Default::default() }).is_err(), "no write-ins in Act 3");
        next(&mut e, &src, &here);
        let rd = e.public_snapshot().view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!(rd.majority_choice_ids, vec!["c1"], "Side B won the survey");
        assert_eq!(rd.survey_tally.unwrap()[1].count, 2);
        assert_eq!(rd.winner_seat_ids, vec!["ann"]);
        assert_eq!(rd.custom_answers, vec!["Befriend them"], "write-ins from the survey are revealed anonymously");
        assert!(!serde_json::to_string(&e.public_snapshot()).unwrap().contains("secret roast"), "notes stay private");
        // Whose answer is this? Ann wrote it in, so Ann sits it out; Bob calls it.
        next(&mut e, &src, &here);
        let p = e.public_snapshot().view.quiz().unwrap().prompt.clone().unwrap();
        assert_eq!((p.kind, p.quote.as_deref(), p.survey_respondents), (RoundKind::WhoWroteThat, Some("Run AND hide"), Some(1)));
        let ann = p.choices.iter().find(|c| c.member_id.as_deref() == Some("ann")).unwrap().id.clone();
        assert_eq!(e.submit_answer(&a, &p.round_id, AnswerInput { choice_id: Some(ann.clone()), ..Default::default() }), Err(ShowError::AuthorLocked));
        e.submit_answer(&b, &p.round_id, AnswerInput { choice_id: Some(ann.clone()), ..Default::default() }).unwrap();
        next(&mut e, &src, &here);
        let rd = e.public_snapshot().view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!((rd.correct_choice_id.as_deref(), rd.note.as_deref()), (Some(ann.as_str()), Some("Written by ANN")));
        assert_eq!(rd.winner_seat_ids, vec!["bob"]);
        // The family's verdict: both people who answered named Dee, so both sit it out.
        next(&mut e, &src, &here);
        let p = e.public_snapshot().view.quiz().unwrap().prompt.clone().unwrap();
        assert_eq!((p.kind, p.survey_respondents), (RoundKind::MostLikely, Some(2)));
        assert_eq!(p.body.as_deref(), Some("All 2 family members who answered named the same person! Who?"));
        let dee = p.choices.iter().find(|c| c.member_id.as_deref() == Some("dee")).unwrap().id.clone();
        for s in [&a, &b] {
            assert_eq!(e.submit_answer(s, &p.round_id, AnswerInput { choice_id: Some(dee.clone()), ..Default::default() }), Err(ShowError::AuthorLocked));
        }
        e.submit_answer(&c, &p.round_id, AnswerInput { choice_id: Some(dee.clone()), ..Default::default() }).unwrap();
        next(&mut e, &src, &here);
        let rd = e.public_snapshot().view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!(rd.correct_choice_id.as_deref(), Some(dee.as_str()));
        assert_eq!(rd.note.as_deref(), Some("The family named DEE!"));
        assert_eq!(rd.winner_seat_ids, vec!["cy"]);
        // Finale: Dee is the Hot Seat Magnet (the 2 survey votes; Cy's pick was a guess).
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards }, &src, &here).unwrap();
        let ShowView::FinaleAwards(f) = e.public_snapshot().view else { panic!() };
        let magnet = f.awards.iter().find(|a| a.id == AwardId::HotSeatMagnet).unwrap();
        assert_eq!((magnet.winners[0].seat_id.as_deref(), magnet.winners[0].value), (Some("dee"), 2));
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
        // Every squad syncs: the tank fills.
        d112_fill(&mut e, &seats, 1_000, &[]);
        let q = mission(&e).squads[0].id.clone();
        assert_eq!(e.coop_now(&a, CoopStageId::Switchboard, &q, CoopValue::Bool(true), &ctx(&seats)), Ok(Outcome::Unchanged), "input after a full tank is a harmless no-op");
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
        assert_eq!(e.phase(), ShowPhase::Act3HotSeat);
    }

    /// Act 5's intro and Goal Count Guess views say how many goal cards the act plays, so no screen
    /// promises a Goal Bingo round the show will skip (an empty deck goes straight from the intro to the Finale).
    #[test]
    fn act5_views_count_goal_cards() {
        let act5_quiz = |e: &ShowEngine| match e.public_snapshot().view {
            ShowView::Act5WrappedBingo(Act5View::Quiz(v)) => v,
            v => panic!("{v:?}"),
        };
        let mut src = rich_source();
        let cards = src.bingo.len();
        assert!(cards > 0);
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        let v = act5_quiz(&e);
        assert_eq!((v.step, v.bingo_cards), (ShowStep::Intro, Some(cards)));
        assert!(serde_json::to_string(&e.public_snapshot()).unwrap().contains(&format!("\"bingoCards\":{cards}")));
        next(&mut e, &src, &[]);
        let v = act5_quiz(&e);
        assert_eq!((v.step, v.bingo_cards, v.total_rounds), (ShowStep::GoalGuess, Some(cards), cards), "one guess per card, and the count for the header");

        // DER-78: no cards, no guesses: the intro's Next goes straight to the Finale.
        src.bingo.clear();
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        assert_eq!((act5_quiz(&e).bingo_cards, act5_quiz(&e).total_rounds), (Some(0), 0));
        assert!(serde_json::to_string(&e.public_snapshot()).unwrap().contains("\"bingoCards\":0"));
        next(&mut e, &src, &[]);
        assert_eq!(e.phase(), ShowPhase::FinaleAwards, "no cards: no guess and no spotlight");

        // Acts 1–3 never carry the field.
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &src, &[]).unwrap();
        assert!(!serde_json::to_string(&e.public_snapshot()).unwrap().contains("bingoCards"));
    }

    /// DER-78: Act 5 plays a Goal Count Guess before each Goal Bingo card (chat stats no longer feed an
    /// Over/Under), then stamps that very card.
    #[test]
    fn act5_goal_guess_then_bingo_spotlight() {
        let mut src = rich_source();
        src.chat_stats = Some(serde_json::from_value(json!({
            "sourceFormat": "whatsapp", "parsedAt": "x", "yearFilter": 2026, "totalMessages": 100, "totalWords": 500,
            "totalMediaMentions": 3, "busiestDay": null, "topEmojis": [],
            "participants": [{"name": "Ann", "messageCount": 80, "mediaCount": 1, "wordCount": 400, "topEmojis": [], "nightOwlMessages": 0, "longestStreakDays": 3},
                             {"name": "Bob", "messageCount": 20, "mediaCount": 2, "wordCount": 100, "topEmojis": [], "nightOwlMessages": 7, "longestStreakDays": 1}],
            "suggestedOverUnder": [{"id": "ou1", "question": "How many messages?", "answer": 100, "unit": "messages"}]
        })).unwrap());
        let (a, b, c) = (seat("ann"), seat("bob"), seat("cy"));
        let mut e = ShowEngine::default();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        let s = e.public_snapshot();
        assert_eq!(s.view.step(), ShowStep::GoalGuess);
        let p = s.view.quiz().unwrap().prompt.clone().unwrap();
        assert_eq!((p.kind, p.title.as_str()), (RoundKind::GoalGuess, "How many 2026 goals did ANN crush?"));
        assert_eq!(p.body.as_deref(), Some("Lock in your guess before we stamp their live card!"));
        // ANN's card: 24 goals around the free centre, 4 crushed.
        let labels: Vec<&str> = p.choices.iter().map(|c| c.label.as_str()).collect();
        assert_eq!(labels, ["0–6 goals", "7–12 goals", "13–18 goals", "19–24 goals"]);
        let json = serde_json::to_string(&s).unwrap();
        assert!(!json.contains("actualValue") && !json.contains("crushed 4") && !json.contains("Over"), "{json}");
        let cues = e.host_cues();
        assert_eq!((cues.correct_choice_id.as_deref(), cues.actual_value, cues.correct_label.as_deref()), (Some("c0"), Some(4), Some("0–6 goals")));
        let pick = |id: &str| AnswerInput { choice_id: Some(id.into()), ..Default::default() };
        assert_eq!(e.submit_answer(&a, &p.round_id, pick("c0")), Err(ShowError::AuthorLocked), "PR #160: ANN sits out her own card");
        e.submit_answer(&c, &p.round_id, pick("c0")).unwrap();
        e.submit_answer(&b, &p.round_id, pick("c1")).unwrap();
        e.submit_answer(&a, &p.round_id, pick("c3")).unwrap_err();
        assert!(e.submit_answer(&b, &p.round_id, AnswerInput { text: Some("4".into()), ..Default::default() }).is_err(), "brackets only");
        assert!(e.submit_answer(&b, &p.round_id, pick("c9")).is_err());
        next(&mut e, &src, &[]);
        let s = e.public_snapshot();
        assert_eq!(s.view.step(), ShowStep::GoalGuessReveal);
        let rd = s.view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!((rd.actual_value, rd.correct_choice_id.as_deref(), rd.note.as_deref()), (Some(4), Some("c0"), Some("ANN crushed 4 of 24 goals!")));
        assert_eq!(rd.winner_seat_ids, vec!["cy"]);
        let want: BTreeMap<String, i64> = [("cy".into(), points::GOAL_GUESS + points::FASTEST_BONUS), ("bob".into(), points::GOAL_GUESS_CLOSE)].into();
        assert_eq!(rd.points, want, "exact bracket + fastest, the next bracket over is Close!, far off pays nothing");
        assert_eq!((rd.correct_side, rd.side_tally), (None, None));
        // The reveal leads straight into ANN's live card.
        next(&mut e, &src, &[]);
        assert_eq!(e.public_snapshot().view.step(), ShowStep::BingoSpotlight);
        let bingo = |e: &ShowEngine| match e.public_snapshot().view {
            ShowView::Act5WrappedBingo(Act5View::Bingo(b)) => b.bingo_spotlight,
            v => panic!("{v:?}"),
        };
        let spot = bingo(&e);
        assert_eq!((spot.member_name.as_str(), spot.total_members, spot.cells.len()), ("ANN", 2, 25));
        assert!(spot.cells.iter().all(|c| c.state == BingoCellState::Hidden), "done-ness is hidden until stamped");
        assert_eq!(e.host_cues().bingo_done_cells, vec![0, 6, 18, 24]);
        assert_eq!(stamp(&mut e, BingoAction::SpotlightCell { cell_index: 6 }, &src, &[]), Ok(Outcome::Changed));
        assert_eq!(stamp(&mut e, BingoAction::SpotlightCell { cell_index: 6 }, &src, &[]), Ok(Outcome::Unchanged));
        assert_eq!(stamp(&mut e, BingoAction::SpotlightCell { cell_index: 25 }, &src, &[]), Err(ShowError::BadCell));
        let spot = bingo(&e);
        assert_eq!((spot.spotlight_cell, spot.cells[6].state, spot.cells[0].state), (Some(6), BingoCellState::Done, BingoCellState::Hidden));
        assert_eq!(spot.revealed_lines, 0);
        stamp(&mut e, BingoAction::StampAll, &src, &[]).unwrap();
        let spot = bingo(&e);
        assert_eq!(spot.revealed_lines, 1, "the main diagonal");
        assert_eq!(spot.cells[1].state, BingoCellState::NotDone);
        // Cheers land on the spotlighted card.
        let ev = e.react(&b, ShowReaction::CrushedIt, 10_000).unwrap();
        assert_eq!(ev.target_member_id.as_deref(), Some("ann"));
        assert!(e.react(&b, ShowReaction::CrushedIt, 10_100).is_none(), "cooldown");
        e.react(&a, ShowReaction::GoalpostMove, 10_100).unwrap();
        assert_eq!(bingo(&e).reactions.get(&ShowReaction::CrushedIt), Some(&1));
        assert_eq!(stamp(&mut e, BingoAction::SelectMember { member_id: "zed".into() }, &src, &[]), Err(ShowError::UnknownMember));
        // BOB's card has not played: selecting him opens his guess (25 goals, no free space: 1 crushed).
        stamp(&mut e, BingoAction::SelectMember { member_id: "bob".into() }, &src, &[]).unwrap();
        let p = e.public_snapshot().view.quiz().unwrap().prompt.clone().unwrap();
        assert_eq!(p.title, "How many 2026 goals did BOB crush?");
        assert_eq!(p.choices.iter().map(|c| c.label.as_str()).collect::<Vec<_>>(), ["0–6 goals", "7–13 goals", "14–19 goals", "20–25 goals"]);
        gm(&mut e, ShowGmCommand::ShowSkip { expect_version: None }, &src, &[]).unwrap();
        assert_eq!(bingo(&e).member_name, "BOB", "skipping a guess still stamps its card");
        stamp(&mut e, BingoAction::NextMember, &src, &[]).unwrap();
        assert_eq!(bingo(&e).member_name, "ANN", "next_member wraps around");
        assert_eq!(bingo(&e).cells[6].state, BingoCellState::Done, "stamps persist per card");
        next(&mut e, &src, &[]);
        assert_eq!(e.phase(), ShowPhase::FinaleAwards);
        let ShowView::FinaleAwards(f) = e.public_snapshot().view else { panic!() };
        let get = |id: AwardId| f.awards.iter().find(|a| a.id == id).unwrap().winners[0].clone();
        assert_eq!(get(AwardId::Chatterbox).seat_id.as_deref(), Some("ann"), "chat names map to members");
        assert_eq!(get(AwardId::NightOwl).name, "Bob");
        assert_eq!((get(AwardId::BingoCrusher).seat_id.as_deref(), get(AwardId::BingoCrusher).value), (Some("ann"), 4), "the free center is not a crushed goal");
        assert_eq!(get(AwardId::CrowdFavorite).seat_id.as_deref(), Some("ann"));
        assert_eq!(get(AwardId::Champion).seat_id.as_deref(), Some("cy"), "CY nailed the guess about ANN");
    }

    /// DER-111: Act 5 up to ANN's Goal Bingo spotlight at `now` 0 (guess, reveal, card).
    fn act5_spotlight(src: &DeckSource, timers: TimerConfig) -> ShowEngine {
        let mut e = ShowEngine::with_seed(1);
        let at0 = ShowCtx { seats: &[], now_ms: 0, timers };
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, Some(src), &at0).unwrap();
        for _ in 0..3 {
            e.gm(&ShowGmCommand::ShowNext { expect_version: Some(e.version()) }, Some(src), &at0).unwrap();
        }
        assert_eq!(e.public_snapshot().view.step(), ShowStep::BingoSpotlight);
        e
    }

    fn spotlight_of(e: &ShowEngine) -> BingoSpotlight {
        match e.public_snapshot().view {
            ShowView::Act5WrappedBingo(Act5View::Bingo(b)) => b.bingo_spotlight,
            v => panic!("{v:?}"),
        }
    }

    /// DER-111: once a card's spotlight opens the server reveals it by itself, one row at a time
    /// top to bottom (five steps), `GOAL_WALK_ROW_MS` apart. Every step is the version-guarded
    /// "Next row", and the card ends up exactly as Stamp All would leave it.
    #[test]
    fn der111_goal_walk_reveals_the_card_row_by_row_on_the_clock() {
        let src = rich_source();
        let timers = TimerConfig::default();
        let mut e = act5_spotlight(&src, timers);
        let w = e.public_snapshot_at(0).goal_walk.expect("the walk starts with the spotlight");
        assert_eq!((w.next_row, w.left, w.timer.total_ms, w.timer.paused), (0, 5, GOAL_WALK_ROW_MS, false));
        assert!(spotlight_of(&e).cells.iter().all(|c| c.state == BingoCellState::Hidden), "nothing shown before the first beat");
        let row = GOAL_WALK_ROW_MS as i64;
        assert_eq!(e.next_wake_ms(), Some(row));
        let at = |now: i64| ShowCtx { seats: &[], now_ms: now, timers };
        assert_eq!(e.tick(None, &at(row - 1)), Outcome::Unchanged);
        let (mut now, mut delays, mut shown) = (0_i64, vec![], vec![]);
        while let Some(due) = e.next_wake_ms() {
            let v = e.version();
            assert_eq!(e.tick(Some(v), &at(due)), Outcome::Changed);
            assert_eq!(e.version(), v + 1, "each row moves the version, so a queued GM tap goes stale");
            let spot = spotlight_of(&e);
            assert_eq!(spot.spotlight_cell, None, "a row lands as one, with no single square spotlit");
            shown.push(spot.cells.iter().filter(|c| c.state != BingoCellState::Hidden).map(|c| c.index).collect::<Vec<_>>());
            delays.push(due - now);
            now = due;
        }
        let want: Vec<Vec<usize>> = (1..=5).map(|r| (0..r * 5).collect()).collect();
        assert_eq!(shown, want, "top row to bottom row, a whole row per step");
        assert_eq!(delays, vec![row; 5], "a brisk fixed pace");
        let mut all = act5_spotlight(&src, timers);
        let v = all.version();
        all.gm(&ShowGmCommand::ShowBingoAction { action: BingoAction::StampAll, expect_version: v }, None, &at(0)).unwrap();
        assert_eq!(spotlight_of(&e).cells, spotlight_of(&all).cells, "the walk shows what the cards say, no more");
        assert_eq!(spotlight_of(&e).revealed_lines, spotlight_of(&all).revealed_lines);
        assert!(e.public_snapshot().goal_walk.is_none() && e.next_wake_ms().is_none(), "the walk ends with the card; Next stays the GM's");
        assert_eq!(e.public_snapshot().view.step(), ShowStep::BingoSpotlight);
    }

    /// DER-111: a row of free spaces only still gets its beat (the TV's small puff); it is not skipped.
    #[test]
    fn der111_goal_walk_gives_an_all_free_row_its_beat() {
        let mut src = rich_source();
        for card in &mut src.bingo {
            for cell in card.cells.iter_mut().take(BINGO_ROW) {
                cell.free_space = true;
            }
        }
        let timers = TimerConfig::default();
        let at = |now: i64| ShowCtx { seats: &[], now_ms: now, timers };
        let mut e = act5_spotlight(&src, timers);
        let w = e.public_snapshot_at(0).goal_walk.unwrap();
        assert_eq!((w.next_row, w.left), (0, 5), "the free row is on the walk");
        let mut shown = vec![];
        while let Some(due) = e.next_wake_ms() {
            let v = e.version();
            assert_eq!(e.tick(Some(v), &at(due)), Outcome::Changed);
            shown.push(spotlight_of(&e).cells.iter().filter(|c| c.state != BingoCellState::Hidden).map(|c| c.index).collect::<Vec<_>>());
        }
        let want: Vec<Vec<usize>> = (1..=5).map(|r| (0..r * 5).collect()).collect();
        assert_eq!(shown, want, "row 0 (all free) lands first, then the rest");
    }

    /// Fix round 2: a mixed row whose goals the host already spotlit by hand gets no second beat for its
    /// FREE square (an untouched all-free row still gets one, above).
    #[test]
    fn goal_walk_skips_a_row_whose_goals_were_all_shown_by_hand() {
        let mut src = rich_source();
        for card in &mut src.bingo {
            card.cells[12].free_space = true;
        }
        let timers = TimerConfig::default();
        let at = |now: i64| ShowCtx { seats: &[], now_ms: now, timers };
        let mut e = act5_spotlight(&src, timers);
        for cell_index in [10, 11, 13, 14] {
            let v = e.version();
            e.gm(&ShowGmCommand::ShowBingoAction { action: BingoAction::SpotlightCell { cell_index }, expect_version: v }, None, &at(0)).unwrap();
        }
        let mut rows = vec![];
        while let Some(due) = e.next_wake_ms() {
            rows.push(e.public_snapshot_at(due).goal_walk.unwrap().next_row);
            let v = e.version();
            assert_eq!(e.tick(Some(v), &at(due)), Outcome::Changed);
        }
        assert_eq!(rows, vec![0, 1, 3, 4], "row 2 was already shown by hand");
    }

    /// DER-111: pause (the GM's and the room's) holds the walk; "Next row" reveals one now and a
    /// double tap of it reveals one; Stamp All is the skip to the end.
    #[test]
    fn der111_goal_walk_pauses_and_the_gm_can_step_or_skip_it() {
        let src = rich_source();
        let timers = TimerConfig::default();
        let at = |now: i64| ShowCtx { seats: &[], now_ms: now, timers };
        let row = GOAL_WALK_ROW_MS as i64;
        let mut e = act5_spotlight(&src, timers);
        let v = e.version();
        e.gm(&ShowGmCommand::ShowTimerPause { paused: true, expect_version: v }, None, &at(500)).unwrap();
        assert_eq!(e.next_wake_ms(), None);
        assert_eq!(e.tick(None, &at(999_999)), Outcome::Unchanged, "a paused walk reveals nothing");
        let w = e.public_snapshot_at(999_999).goal_walk.unwrap();
        assert_eq!((w.next_row, w.timer.remaining_ms, w.timer.paused), (0, GOAL_WALK_ROW_MS - 500, true));
        let v = e.version();
        let next = ShowGmCommand::ShowBingoAction { action: BingoAction::StampNext, expect_version: v };
        assert_eq!(e.gm(&next, None, &at(1_000)), Ok(Outcome::Changed));
        assert_eq!(e.gm(&next, None, &at(1_100)), Err(ShowError::StaleVersion), "the double tap reveals once");
        let spot = spotlight_of(&e);
        assert_eq!((spot.cells[0].state, spot.cells[1].state, spot.cells[5].state), (BingoCellState::Done, BingoCellState::NotDone, BingoCellState::Hidden));
        let w = e.public_snapshot_at(2_000).goal_walk.unwrap();
        assert_eq!((w.next_row, w.left, w.timer.paused), (1, 4, true), "still paused on the next row");
        let v = e.version();
        e.gm(&ShowGmCommand::ShowTimerPause { paused: false, expect_version: v }, None, &at(5_000)).unwrap();
        assert_eq!(e.next_wake_ms(), Some(5_000 + row), "a fresh beat for the new row");
        // The room-wide pause holds it too.
        assert_eq!(e.set_room_paused(true, 5_300), Outcome::Changed);
        assert_eq!(e.tick(None, &at(999_999)), Outcome::Unchanged);
        assert!(e.public_snapshot().goal_walk.unwrap().timer.paused);
        assert_eq!(e.set_room_paused(false, 6_300), Outcome::Changed);
        assert_eq!(e.next_wake_ms(), Some(5_000 + row + 1_000), "held for the second the room was paused");
        // Skip to the end.
        let v = e.version();
        assert_eq!(e.gm(&ShowGmCommand::ShowBingoAction { action: BingoAction::StampAll, expect_version: v }, None, &at(6_500)), Ok(Outcome::Changed));
        assert!(e.public_snapshot().goal_walk.is_none() && e.next_wake_ms().is_none());
        assert!(spotlight_of(&e).cells.iter().all(|c| c.state != BingoCellState::Hidden));
        let v = e.version();
        assert_eq!(e.gm(&ShowGmCommand::ShowBingoAction { action: BingoAction::StampNext, expect_version: v }, None, &at(8_000)), Ok(Outcome::Unchanged), "nothing left to reveal");
    }

    /// DER-124 review: rows land 0.7 s apart, so a Hold tapped while a row lands carries the
    /// version just before it. One tap still stops the walk: a Hold is stale only when
    /// something other than the walk's own rows moved the show since the tap.
    #[test]
    fn der124_one_hold_tap_stops_a_walk_already_underway() {
        let src = rich_source();
        let timers = TimerConfig::default();
        let at = |now: i64| ShowCtx { seats: &[], now_ms: now, timers };
        let row = GOAL_WALK_ROW_MS as i64;
        let hold = |v: u64| ShowGmCommand::ShowTimerPause { paused: true, expect_version: v };
        let mut e = act5_spotlight(&src, timers);
        let tapped = e.version();
        // Two rows land on the clock between the tap and its arrival.
        for n in 1..=2 {
            let v = e.version();
            assert_eq!(e.tick(Some(v), &at(row * n)), Outcome::Changed);
        }
        assert_eq!(e.version(), tapped + 2);
        assert_eq!(e.gm(&hold(tapped), None, &at(row * 2 + 50)), Ok(Outcome::Changed), "the tap holds the walk");
        let w = e.public_snapshot_at(row * 2 + 50).goal_walk.unwrap();
        assert_eq!((w.next_row, w.timer.paused), (2, true));
        assert_eq!(e.tick(None, &at(999_999)), Outcome::Unchanged, "held: no third row");
        // Resume is not excused: it needs the version the page shows now.
        assert_eq!(e.gm(&ShowGmCommand::ShowTimerPause { paused: false, expect_version: tapped }, None, &at(999_999)), Err(ShowError::StaleVersion));

        // Anything else that moved the show in between still makes the tap stale.
        let mut e = act5_spotlight(&src, timers);
        let tapped = e.version();
        assert_eq!(e.tick(Some(tapped), &at(row)), Outcome::Changed);
        let v = e.version();
        e.gm(&ShowGmCommand::ShowBingoAction { action: BingoAction::StampNext, expect_version: v }, None, &at(row + 10)).unwrap();
        assert_eq!(e.gm(&hold(tapped), None, &at(row + 20)), Err(ShowError::StaleVersion), "the GM's own Next Row came between");
        assert_eq!(e.gm(&hold(e.version() + 1), None, &at(row + 20)), Err(ShowError::StaleVersion), "a version from the future");
        // ... and only a Hold is excused, never another command on an old version.
        let mut e = act5_spotlight(&src, timers);
        let tapped = e.version();
        assert_eq!(e.tick(Some(tapped), &at(row)), Outcome::Changed);
        let next = ShowGmCommand::ShowBingoAction { action: BingoAction::StampNext, expect_version: tapped };
        assert_eq!(e.gm(&next, None, &at(row + 10)), Err(ShowError::StaleVersion), "Next Row on the old version would double-step");
    }

    /// DER-111: the walk runs under the Auto-advance switch: off (or `RR_REVEAL_ADVANCE_MS=0`) the GM
    /// reveals by hand; on again, it picks up at the next row with something left to show.
    #[test]
    fn der111_goal_walk_follows_the_auto_advance_switch() {
        let src = rich_source();
        let timers = TimerConfig::default();
        let at = |now: i64| ShowCtx { seats: &[], now_ms: now, timers };
        let mut e = act5_spotlight(&src, timers);
        e.gm(&ShowGmCommand::ShowSetAutoAdvance { enabled: false }, None, &at(1_000)).unwrap();
        assert!(e.public_snapshot().goal_walk.is_none() && e.next_wake_ms().is_none());
        for cell_index in 0..5 {
            let v = e.version();
            e.gm(&ShowGmCommand::ShowBingoAction { action: BingoAction::SpotlightCell { cell_index }, expect_version: v }, None, &at(1_500)).unwrap();
        }
        e.gm(&ShowGmCommand::ShowSetAutoAdvance { enabled: true }, None, &at(2_000)).unwrap();
        let w = e.public_snapshot_at(2_000).goal_walk.unwrap();
        assert_eq!((w.next_row, w.left), (1, 4), "a row shown by hand is not walked again");
        assert_eq!(e.next_wake_ms(), Some(2_000 + GOAL_WALK_ROW_MS as i64));
        let off = act5_spotlight(&src, TimerConfig { auto_advance_ms: 0, ..timers });
        assert!(off.public_snapshot().goal_walk.is_none() && off.next_wake_ms().is_none());
    }

    #[test]
    fn finale_awards_use_lobby_stats_and_give_everyone_a_badge() {
        let src = DeckSource { members: members(), ..Default::default() };
        let (a, b, c) = (seat("ann"), seat("bob"), seat("cy"));
        let mut e = ShowEngine::default();
        e.record_emote(&b, LobbyEmoteKind::Toot);
        e.record_emote(&b, LobbyEmoteKind::MegaRip);
        e.record_emote(&a, LobbyEmoteKind::Honk);
        for _ in 0..3 {
            e.record_emote(&a, LobbyEmoteKind::Tomato);
        }
        e.record_hat(&c, ToyHatId::Crown, 0);
        e.record_hat(&a, ToyHatId::Crown, 0);
        e.record_hat(&a, ToyHatId::Chef, 500);
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[a.clone(), b.clone(), c.clone()]).unwrap();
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
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[]).unwrap();
        let deck = &e.run.as_ref().unwrap().deck;
        assert_eq!(deck.receipts.len(), 3);
        assert!(deck.receipts.iter().all(|r| r.kind == RoundKind::CrowdPick && r.choices.len() == 4));
        assert_eq!(deck.freeze.len(), 2);
        assert!(!deck.hot_seat.is_empty(), "falls back to the Unhinged preset (most-likely skipped without a roster)");
        assert!(deck.hot_seat.iter().all(|r| r.kind != RoundKind::MostLikely));
        assert!(deck.goal_guess.is_empty() && deck.bingo.is_empty(), "DER-78: no cards, no Goal Count Guess");
        // Walk the whole show with every command at every step.
        let mut steps = 0;
        while e.phase() != ShowPhase::Lobby {
            for cmd in [
                ShowGmCommand::ShowReveal { expect_version: None },
                ShowGmCommand::ShowUnfreeze { expect_version: None },
                ShowGmCommand::ShowForceLaunch { expect_version: None },
            ] {
                let _ = e.gm(&cmd, None, &ctx(&[]));
            }
            let _ = e.gm(&ShowGmCommand::ShowBingoAction { action: BingoAction::StampAll, expect_version: e.version() }, None, &ctx(&[]));
            next(&mut e, &src, &[]);
            steps += 1;
            assert!(steps < 200);
        }
        // Garbage bingo files are ignored.
        for bad in [&b"not json"[..], b"{}", b"[1,2]", b"{\"cards\": [{\"cells\": []}]}", b"{\"cards\": [{\"cells\": [7, null]}]}", b"{\"cards\": {\"x\": 3}}"] {
            assert!(parse_bingo(bad).is_empty());
        }
        assert_eq!(gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &src, &[]), Ok(Outcome::Changed));
        assert_eq!(e.gm(&ShowGmCommand::ShowStart { expect_version: None }, None, &ctx(&[])), Err(ShowError::DeckUnavailable));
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
        assert_eq!(kinds, vec![RoundKind::PhotoAward, RoundKind::PhotoMeme, RoundKind::PhotoOfTheYear]);
        assert!(deck.receipts.iter().all(|r| r.choices.iter().enumerate().all(|(i, c)| c.id == format!("c{i}"))));
        assert_eq!(deck.freeze.len(), 1);
        assert_eq!(deck.freeze[0].media.as_ref().unwrap().media_id, "v1");
        // Deterministic per (run, nonce).
        assert_eq!(ShowDeck::build(&src, 7, 99), deck);
    }

    /// The public round id (`r1-a1-0`) is the same in every run #1, so the
    /// right slot must come from the secret nonce.
    #[test]
    fn round_ids_never_predict_the_answer() {
        let mut src = rich_source();
        src.media.remove(1); // A single photo has a correct submitter choice.
        src.chat_stats = Some(serde_json::from_value(json!({
            "sourceFormat": "whatsapp", "parsedAt": "x", "yearFilter": 2026, "totalMessages": 100, "totalWords": 500,
            "totalMediaMentions": 3, "busiestDay": null, "topEmojis": [], "participants": [],
            "suggestedOverUnder": [{"id": "ou1", "question": "How many messages?", "answer": 1000, "unit": "messages"}]
        })).unwrap());
        let decks: Vec<ShowDeck> = (0..32).map(|nonce| ShowDeck::build(&src, 1, nonce)).collect();
        assert!(decks.iter().all(|d| d.receipts[0].id == "r1-a1-0" && d.goal_guess[0].as_ref().unwrap().id == "r1-a5-0"));
        let slots: BTreeSet<String> = decks
            .iter()
            .filter_map(|d| match &d.receipts[0].key {
                AnswerKey::Correct(c) => Some(c.clone()),
                _ => None,
            })
            .collect();
        assert!(slots.len() > 1, "same round id, same slot every time: {slots:?}");
        assert!(decks.iter().all(|d| d.freeze[0].choices.is_empty()));
        // Production engines draw the nonce from the OS: same id, varying slot.
        let live: BTreeSet<Option<String>> = (0..24)
            .map(|_| {
                let mut e = ShowEngine::default();
                gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[]).unwrap();
                next(&mut e, &src, &[]);
                assert_eq!(round_id(&e), "r1-a1-0");
                e.host_cues().correct_choice_id
            })
            .collect();
        assert!(live.len() > 1, "{live:?}");
        // Seeded engines are reproducible (tests and the explorer).
        let seeded = |seed| {
            let mut e = ShowEngine::with_seed(seed);
            gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[]).unwrap();
            e.run.unwrap().deck
        };
        assert_eq!(seeded(5), seeded(5));
    }

    #[test]
    fn fastest_correct_goes_by_the_latest_edit() {
        let src = photo_source(1);
        let (a, b) = (seat("ann"), seat("bob"));
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[]).unwrap();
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

    /// Two remotes both showing START SHOW (the laptop's /gm and
    /// the paired phone): the late tap carries the lobby's version and bounces
    /// instead of replacing the run the first tap started.
    #[test]
    fn pr164_a_late_versioned_start_never_replaces_a_live_run() {
        let src = rich_source();
        let mut e = ShowEngine::with_seed(1);
        let lobby = e.version();
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: Some(lobby) }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        let (phase, v) = (e.phase(), e.version());
        assert_eq!(gm(&mut e, ShowGmCommand::ShowStart { expect_version: Some(lobby) }, &src, &[]), Err(ShowError::StaleVersion));
        assert_eq!((e.phase(), e.version()), (phase, v), "the run goes on");
        // An unversioned Start still restarts on purpose (as before).
        assert_eq!(gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[]), Ok(Outcome::Changed));
        let wire: ShowGmCommand = serde_json::from_value(json!({"type": "show-start", "expectVersion": 3})).unwrap();
        assert!(matches!(wire, ShowGmCommand::ShowStart { expect_version: Some(3) }));
        assert_eq!(serde_json::to_value(ShowGmCommand::ShowStart { expect_version: None }).unwrap(), json!({"type": "show-start"}));
    }

    #[test]
    fn start_and_reset_always_bump_version_and_stale_clicks_bounce() {
        let src = rich_source();
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[]).unwrap();
        let v1 = e.version();
        // Restarting from Act 1 intro looks identical, but it is a new run.
        assert_eq!(gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[]), Ok(Outcome::Changed));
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
    fn huge_chat_counts_keep_awards_exact() {
        let mut src = rich_source();
        src.chat_stats = Some(serde_json::from_value(json!({
            "sourceFormat": "whatsapp", "parsedAt": "x", "yearFilter": 2026, "totalMessages": 1, "totalWords": 1,
            "totalMediaMentions": 0, "busiestDay": null, "topEmojis": [],
            "participants": [{"name": "Ann", "messageCount": u64::MAX, "mediaCount": 0, "wordCount": 0, "topEmojis": [], "nightOwlMessages": u64::MAX - 1, "longestStreakDays": 0}],
            "suggestedOverUnder": [{"id": "ou1", "question": "Big?", "answer": u64::MAX, "unit": "x"}, {"id": "ou2", "question": "Odd?", "answer": (1u64 << 53) + 1, "unit": "x"}]
        })).unwrap());
        // DER-78: chat stats never reach Act 5 any more (its guesses are the Goal Bingo cards).
        let deck = ShowDeck::build(&src, 1, 0);
        assert_eq!(deck.goal_guess.len(), deck.bingo.len());
        assert!(deck.goal_guess.iter().flatten().all(|r| r.kind == RoundKind::GoalGuess && !r.title.contains("Big?")));
        let mut e = ShowEngine::with_seed(2);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards }, &src, &[]).unwrap();
        let ShowView::FinaleAwards(f) = e.public_snapshot().view else { panic!() };
        let chatter = f.awards.iter().find(|a| a.id == AwardId::Chatterbox).unwrap();
        assert_eq!(chatter.winners[0].value, MAX_SAFE_COUNT as i64);
    }

    /// DER-78: the Goal Count Guess brackets tile `0..=total` (every count in exactly one of at most 4,
    /// in order, sizes within one of each other), whatever the card holds.
    #[test]
    fn goal_brackets_tile_every_possible_count() {
        for total in 0..=40u64 {
            let b = goal_brackets(total);
            assert_eq!(b.len() as u64, (total + 1).min(4), "{total}: {b:?}");
            assert_eq!((b[0].0, b[b.len() - 1].1), (0, total), "{total}: {b:?}");
            assert!(b.windows(2).all(|w| w[1].0 == w[0].1 + 1), "contiguous, no overlap: {b:?}");
            let sizes: Vec<u64> = b.iter().map(|(lo, hi)| hi - lo + 1).collect();
            assert!(sizes.iter().max().unwrap() - sizes.iter().min().unwrap() <= 1, "{sizes:?}");
            for n in 0..=total {
                assert_eq!(b.iter().filter(|(lo, hi)| (*lo..=*hi).contains(&n)).count(), 1, "{n} of {total}");
            }
        }
        assert_eq!(goal_brackets(24), [(0, 6), (7, 12), (13, 18), (19, 24)]);
        assert_eq!(goal_brackets(2).iter().map(|(lo, hi)| bracket_label(*lo, *hi)).collect::<Vec<_>>(), ["0 goals", "1 goal", "2 goals"]);
    }

    /// DER-78: a card with every goal crushed: the top bracket wins and only its neighbour is Close!.
    #[test]
    fn goal_guess_on_a_crushed_card() {
        let cells = (0..25).map(|i| BingoCellSource { text: format!("g{i}"), completed: i != 12, free_space: i == 12 }).collect();
        let card = BingoCard { member_id: Some("ann".into()), name: "Ann".into(), cells };
        let r = goal_guess_round(&card, "r1-a5-0".into()).unwrap();
        assert_eq!(r.key, AnswerKey::GoalCount { correct: "c3".into(), close: vec!["c2".into()], actual: 24 });
        assert_eq!(r.note.as_deref(), Some("Ann crushed 24 of 24 goals!"));
    }

    /// The card's owner sits out the guess about their own card: the server refuses their
    /// pick (no points, no fastest bonus), the prompt names them so their phone shows a watch state, and
    /// "everyone answered" does not wait for them.
    #[test]
    fn card_owner_sits_out_their_own_goal_guess() {
        let src = rich_source();
        let (a, b) = (seat("ann"), seat("bob"));
        let seats = [a.clone(), b.clone()];
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &seats).unwrap();
        next(&mut e, &src, &seats);
        let p = e.public_snapshot().view.quiz().unwrap().prompt.clone().unwrap();
        assert_eq!((p.title.as_str(), p.card_owner_seat_id.as_deref()), ("How many 2026 goals did ANN crush?", Some("ann")));
        let pick = |id: &str| AnswerInput { choice_id: Some(id.into()), ..Default::default() };
        assert_eq!(e.submit_answer(&a, &p.round_id, pick("c0")), Err(ShowError::AuthorLocked));
        assert!(ShowError::AuthorLocked.message().contains("about you"));
        e.submit_answer(&b, &p.round_id, pick("c0")).unwrap();
        assert_eq!(e.arm_all_in(&ctx_at(&seats, 2_000)), Outcome::Changed, "the owner is not waited on");
        next(&mut e, &src, &seats);
        let rd = e.public_snapshot().view.quiz().unwrap().reveal_data.clone().unwrap();
        assert_eq!(rd.points, [("bob".to_string(), points::GOAL_GUESS + points::FASTEST_BONUS)].into());
        // Alone with their own card, nobody can answer: the clock runs out instead of an "all in".
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[a.clone()]).unwrap();
        next(&mut e, &src, &[a.clone()]);
        assert_eq!(e.arm_all_in(&ctx_at(&[a.clone()], 2_000)), Outcome::Unchanged);
    }

    fn act5_bingo_member(e: &ShowEngine) -> Option<String> {
        match e.public_snapshot().view {
            ShowView::Act5WrappedBingo(Act5View::Bingo(b)) => Some(b.bingo_spotlight.member_name),
            _ => None,
        }
    }

    /// The per-card loop is strict. From a spotlight, the member controls route through the
    /// guess of any card that has yet to play (its cells cannot be stamped before then), and Next always
    /// plays every remaining guess before the Finale.
    #[test]
    fn member_controls_never_skip_or_spoil_an_unplayed_guess() {
        let src = rich_source();
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        next(&mut e, &src, &[]); // ANN's guess
        next(&mut e, &src, &[]); // reveal
        next(&mut e, &src, &[]); // ANN's card
        assert_eq!(act5_bingo_member(&e).as_deref(), Some("ANN"));
        stamp(&mut e, BingoAction::NextMember, &src, &[]).unwrap();
        assert_eq!(e.public_snapshot().view.step(), ShowStep::GoalGuess, "BOB's guess first, not his card");
        assert_eq!(e.public_snapshot().view.quiz().unwrap().prompt.clone().unwrap().title, "How many 2026 goals did BOB crush?");
        assert_eq!(stamp(&mut e, BingoAction::StampAll, &src, &[]), Err(ShowError::WrongStep));
        // SelectMember routes the same way.
        let mut e2 = ShowEngine::with_seed(1);
        gm(&mut e2, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        for _ in 0..3 {
            next(&mut e2, &src, &[]);
        }
        stamp(&mut e2, BingoAction::SelectMember { member_id: "bob".into() }, &src, &[]).unwrap();
        assert_eq!(e2.public_snapshot().view.step(), ShowStep::GoalGuess);
        // BOB's guess reveals, then his card; now both played, the controls move between cards freely.
        next(&mut e, &src, &[]);
        next(&mut e, &src, &[]);
        assert_eq!(act5_bingo_member(&e).as_deref(), Some("BOB"));
        stamp(&mut e, BingoAction::NextMember, &src, &[]).unwrap();
        assert_eq!(act5_bingo_member(&e).as_deref(), Some("ANN"), "played cards cycle");
        next(&mut e, &src, &[]);
        assert_eq!(e.phase(), ShowPhase::FinaleAwards, "every card played");
        // Next from a spotlight never jumps past an unplayed card, wherever the GM wandered.
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        gm(&mut e, ShowGmCommand::ShowSkip { expect_version: None }, &src, &[]).unwrap();
        assert_eq!(act5_bingo_member(&e).as_deref(), Some("ANN"), "an explicit skip still stamps the card");
        next(&mut e, &src, &[]);
        assert_eq!(e.public_snapshot().view.step(), ShowStep::GoalGuess);
    }

    /// The Finale's Goal Bingo Crusher award publishes the top count, which gives
    /// the rest away by elimination, so after the Finale no unplayed guess plays or scores back in Act 5:
    /// each remaining card goes straight to its spotlight, in order, then the Finale.
    #[test]
    fn finale_spends_every_unplayed_guess() {
        let src = rich_source();
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        next(&mut e, &src, &[]); // ANN's guess opens
        let rid = round_id(&e);
        let right = e.host_cues().correct_choice_id.unwrap();
        e.submit_answer(&seat("bob"), &rid, AnswerInput { choice_id: Some(right), ..Default::default() }).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards }, &src, &[]).unwrap();
        let ShowView::FinaleAwards(f) = e.public_snapshot().view else { panic!() };
        let crusher = f.awards.iter().find(|a| a.id == AwardId::BingoCrusher).unwrap();
        assert_eq!(crusher.winners[0].seat_id.as_deref(), Some("ann"), "ANN's count is public now");
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        assert_eq!(act5_bingo_member(&e).as_deref(), Some("ANN"), "ANN's spoiled guess never replays");
        next(&mut e, &src, &[]);
        assert_eq!(act5_bingo_member(&e).as_deref(), Some("BOB"), "nor does BOB's, deducible by elimination");
        next(&mut e, &src, &[]);
        assert_eq!(e.phase(), ShowPhase::FinaleAwards);
        assert!(e.scores().values().all(|p| *p == 0), "no points for a spoiled guess: {:?}", e.scores());
    }

    /// A guess revealed before the Finale keeps its points back in Act 5.
    #[test]
    fn finale_keeps_a_revealed_guess_score() {
        let src = rich_source();
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        next(&mut e, &src, &[]); // ANN's guess opens
        let rid = round_id(&e);
        let right = e.host_cues().correct_choice_id.unwrap();
        e.submit_answer(&seat("bob"), &rid, AnswerInput { choice_id: Some(right), ..Default::default() }).unwrap();
        next(&mut e, &src, &[]); // reveal
        let bob = e.scores().get("bob").copied().unwrap_or(0);
        assert!(bob > 0);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::FinaleAwards }, &src, &[]).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        assert_eq!(act5_bingo_member(&e).as_deref(), Some("ANN"), "her spotlight, no replayed guess");
        next(&mut e, &src, &[]);
        assert_eq!(act5_bingo_member(&e).as_deref(), Some("BOB"), "BOB's guess is spoiled");
        assert_eq!(e.scores().get("bob").copied(), Some(bob), "the revealed guess keeps its points");
    }

    /// Blank squares are not goals, and a card with no real goal plays no guess (its only
    /// bracket would give the answer away) but is still spotlighted.
    #[test]
    fn sparse_cards_count_real_goals_and_skip_a_giveaway_guess() {
        let blank = |i: usize| BingoCellSource { text: if i == 3 { "learn guitar".into() } else { "  ".into() }, completed: i == 3, free_space: false };
        let mut cells: Vec<BingoCellSource> = (0..25).map(blank).collect();
        cells[12] = BingoCellSource { text: "FREE".into(), completed: true, free_space: true };
        let card = BingoCard { member_id: Some("ann".into()), name: "Ann".into(), cells };
        assert_eq!(card.goal_tally(), (1, 1));
        let r = goal_guess_round(&card, "r1-a5-0".into()).unwrap();
        assert_eq!(r.choices.iter().map(|c| c.label.as_str()).collect::<Vec<_>>(), ["0 goals", "1 goal"]);
        assert_eq!(r.note.as_deref(), Some("Ann crushed 1 of 1 goal!"));
        let free_only = BingoCard { member_id: Some("bob".into()), name: "Bob".into(), cells: vec![BingoCellSource { text: "FREE".into(), completed: true, free_space: true }] };
        assert_eq!(goal_guess_round(&free_only, "r1-a5-1".into()), None);
        // In the show: BOB's free-only card goes straight to its spotlight after ANN's.
        let mut src = rich_source();
        src.bingo[1].cells = vec![BingoCellSource { text: "FREE".into(), completed: true, free_space: true }];
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        assert_eq!(e.public_snapshot().view.quiz().unwrap().total_rounds, 1, "one guess plays");
        for _ in 0..3 {
            next(&mut e, &src, &[]);
        }
        assert_eq!(act5_bingo_member(&e).as_deref(), Some("BOB"));
        next(&mut e, &src, &[]);
        assert_eq!(e.phase(), ShowPhase::FinaleAwards);
    }

    /// The ballot leaves the open round's public list; rule A: it still pays
    /// at the reveal (see `a_departed_guests_accepted_answer_still_pays_at_the_reveal`).
    #[test]
    fn forgetting_a_departed_seat_hides_its_open_ballot() {
        let src = rich_source();
        // ANN owns the first card, so CY answers it.
        let (a, g) = (seat("cy"), seat("guest-1"));
        let mut e = ShowEngine::with_seed(1);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act5WrappedBingo }, &src, &[]).unwrap();
        next(&mut e, &src, &[]);
        let rid = round_id(&e);
        let pick = |c: &str| AnswerInput { choice_id: Some(c.into()), ..Default::default() };
        e.submit_answer(&a, &rid, pick("c1")).unwrap();
        e.submit_answer(&g, &rid, pick("c1")).unwrap();
        assert_eq!(e.forget_seat("guest-1"), Outcome::Changed);
        assert_eq!(e.forget_seat("guest-1"), Outcome::Unchanged);
        assert_eq!(e.public_snapshot().view.quiz().unwrap().answered_seat_ids, vec!["cy"]);
        // After the reveal a departed guest's points stay.
        e.submit_answer(&g, &rid, pick(&e.host_cues().correct_choice_id.unwrap())).unwrap();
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
        stamp(&mut e, BingoAction::StampAll, &src, &[]).unwrap();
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
        gm(&mut e, ShowGmCommand::ShowStart { expect_version: None }, &src, &[]).unwrap();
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
        let pv = e.version();
        gm(&mut e, ShowGmCommand::ShowTimerPause { paused: true, expect_version: pv }, 4_000).unwrap();
        assert_eq!(e.next_wake_ms(), None);
        assert_eq!(e.tick(None, &at(999_999)), Outcome::Unchanged, "paused reveal advanced anyway");
        let t = e.public_snapshot_at(999_999).advance_timer.unwrap();
        assert_eq!((t.remaining_ms, t.paused), (4_000, true));
        // +15s works here too; resume, then it fires through the Next path.
        gm(&mut e, ShowGmCommand::ShowTimerExtend { add_ms: 15_000, expect_version: None }, 5_000).unwrap();
        let pv = e.version();
        gm(&mut e, ShowGmCommand::ShowTimerPause { paused: false, expect_version: pv }, 5_000).unwrap();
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

        // A delayed UNVERSIONED Next (sent while the GM looked at the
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
        assert_eq!(gm(&mut e, ShowGmCommand::ShowTimerPause { paused: true, expect_version: fresh_v }, 7_300), Ok(Outcome::Changed));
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
        let pv = e.version();
        gm_at(&mut e, ShowGmCommand::ShowTimerPause { paused: true, expect_version: pv }, 5_000).unwrap();
        assert_eq!(e.public_snapshot_at(50_000).round_timer.unwrap().remaining_ms, 6_000);
        assert_eq!(e.next_wake_ms(), None);
        let pv = e.version();
        assert_eq!(gm_at(&mut e, ShowGmCommand::ShowTimerPause { paused: true, expect_version: pv }, 6_000).unwrap(), Outcome::Unchanged);
        gm_at(&mut e, ShowGmCommand::ShowTimerExtend { add_ms: 999_999, expect_version: None }, 6_000).unwrap();
        let t = e.public_snapshot().round_timer.unwrap();
        assert_eq!((t.remaining_ms, t.total_ms), (126_000, 126_000));
        // All answers while paused: no beat until resume.
        let rid = round_id(&e);
        for s in &seats {
            e.submit_answer(s, &rid, AnswerInput { choice_id: Some("c0".into()), ..Default::default() }).unwrap();
        }
        assert_eq!(e.arm_all_in(&ctx_at(&seats, 7_000)), Outcome::Unchanged);
        let pv = e.version();
        gm_at(&mut e, ShowGmCommand::ShowTimerPause { paused: false, expect_version: pv }, 8_000).unwrap();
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

    /// `+15s` always moves the deadline and broadcasts (even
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

    /// The last answer with 200ms left still gets the whole beat.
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

    /// During "ALL IN!" the GM can still Pause (holds the reveal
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
        assert_eq!(gm(&mut e, ShowGmCommand::ShowTimerPause { paused: true, expect_version: v }, 10_500), Ok(Outcome::Changed));
        let t = e.public_snapshot_at(10_500).round_timer.unwrap();
        assert!(t.paused && !t.all_in, "{t:?}");
        assert_eq!(e.next_wake_ms(), None);
        assert_eq!(e.tick(None, &at(9_999_999)), Outcome::Unchanged, "paused beat revealed anyway");
        let v = e.version();
        assert_eq!(gm(&mut e, ShowGmCommand::ShowTimerPause { paused: false, expect_version: v }, 100_000), Ok(Outcome::Changed));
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

    /// A phone's press on the frame it just saw: `coop_input` stamped with the
    /// live `missionVisit` and the squad's live attempt (what `Save2026PlayView` sends).
    trait CoopNow {
        fn coop_now(&mut self, seat: &SeatRef, stage: CoopStageId, control_id: &str, value: CoopValue, ctx: &ShowCtx) -> Result<Outcome, ShowError>;
    }

    impl CoopNow for ShowEngine {
        fn coop_now(&mut self, seat: &SeatRef, stage: CoopStageId, control_id: &str, value: CoopValue, ctx: &ShowCtx) -> Result<Outcome, ShowError> {
            let (visit, attempt) = match self.run.as_ref().map(|r| &r.stage) {
                Some(Stage::Coop(c)) => (Some(c.mission.visit), c.mission.squads.iter().find(|q| q.id == control_id).map(|q| q.attempt)),
                _ => (None, None),
            };
            self.coop_input(seat, stage, control_id, value, visit, attempt, ctx)
        }
    }

    fn coop_view(e: &ShowEngine) -> (ShowStep, CoopState) {
        let ShowView::Act4Save2026(v) = e.public_snapshot().view else { panic!("not in Act 4") };
        (v.step, v.coop_state)
    }

    fn mission(e: &ShowEngine) -> &SharedOrders {
        match &e.run.as_ref().expect("running").stage {
            Stage::Coop(c) => &c.mission,
            _ => panic!("not in Act 4"),
        }
    }

    /// Act 4 stage 1 (Shared orders) open at `now_ms` 0 with `seats` connected.
    fn d112_open(src: &DeckSource, seats: &[SeatRef], seed: u64) -> ShowEngine {
        let mut e = ShowEngine::with_seed(seed);
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, Some(src), &ctx_at(seats, 0)).unwrap();
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(src), &ctx_at(seats, 0)).unwrap();
        assert_eq!(coop_view(&e).0, ShowStep::Stage1Switchboard);
        e
    }

    fn d112_seats(n: usize) -> Vec<SeatRef> {
        (0..n).map(|i| seat(&format!("p{i}"))).collect()
    }

    /// `who` presses for `squad` on the frame it sees (the live visit and attempt).
    fn d112_act(e: &mut ShowEngine, who: &str, squad: &str, seats: &[SeatRef], now: i64) -> Result<Outcome, ShowError> {
        let attempt = mission(e).squads.iter().find(|q| q.id == squad).map(|q| q.attempt);
        let me = seats.iter().find(|s| s.id == who).cloned().unwrap_or_else(|| seat(who));
        let visit = Some(mission(e).visit);
        e.coop_input(&me, CoopStageId::Switchboard, squad, CoopValue::Bool(true), visit, attempt, &ctx_at(seats, now))
    }

    /// Every open squad with nobody from `idle` in it syncs at `now`. Returns how many succeeded.
    fn d112_win_all(e: &mut ShowEngine, seats: &[SeatRef], now: i64, idle: &[&str]) -> usize {
        let open: Vec<Squad> = mission(e).squads.iter().filter(|q| q.phase == SquadPhase::Open).cloned().collect();
        let mut won = 0;
        for q in open {
            for m in q.members.iter().filter(|m| !idle.contains(&m.as_str())) {
                d112_act(e, m, &q.id, seats, now).unwrap();
            }
            won += usize::from(mission(e).squads.iter().any(|x| x.id == q.id && x.phase == SquadPhase::Success));
        }
        won
    }

    /// Plays stage 1 (nobody in `idle` ever acts) until the tank leaves
    /// `Filling` (`Full`, or `Held` with someone idle). Returns the time.
    fn d112_fill(e: &mut ShowEngine, seats: &[SeatRef], mut now: i64, idle: &[&str]) -> i64 {
        for _ in 0..2_000 {
            now += CHEER_MS;
            e.tick(None, &ctx_at(seats, now));
            d112_win_all(e, seats, now, idle);
            if mission(e).tank != TankState::Filling {
                return now;
            }
        }
        panic!("the tank never filled");
    }

    /// While the tank is `Held`, the room plays on without `idle` until only
    /// `idle` is waited on (a quiet phone may have kept a partner from a
    /// success before the fuel was in). Never launches meanwhile.
    fn d112_hold_on(e: &mut ShowEngine, seats: &[SeatRef], mut now: i64, idle: &[&str]) -> i64 {
        for _ in 0..400 {
            let (_, s) = coop_view(e);
            assert_eq!((s.tank, s.fuel, s.advancing), (TankState::Held, 99, false), "{s:?}");
            if s.waiting_on.iter().all(|w| idle.contains(&w.seat_id.as_str())) {
                return now;
            }
            now += CHEER_MS;
            e.tick(None, &ctx_at(seats, now));
            d112_win_all(e, seats, now, idle);
        }
        panic!("the held room never played everyone else in");
    }

    /// One squad per phone, members distinct and still playing, no stranger's press.
    fn d112_squads_ok(m: &SharedOrders, seats: &[SeatRef]) {
        let active: Vec<String> = m.active(seats).into_iter().map(|s| s.id).collect();
        let mut seen = BTreeSet::new();
        for q in &m.squads {
            for id in &q.members {
                assert!(seen.insert(id.clone()), "{id} is in two squads: {:?}", m.squads);
                if q.phase != SquadPhase::Success && !m.full() {
                    assert!(active.contains(id), "{id} is not playing but is in {q:?}");
                }
            }
            assert!(q.acted.keys().all(|a| q.members.contains(a)), "a stranger acted in {q:?}");
        }
        // A room that shrank keeps its extra squads until they end; never more than the cap.
        assert!(m.squads.len() <= MAX_SQUADS, "{} squads", m.squads.len());
    }

    #[test]
    fn solo_relay_finishes_in_six_orders() {
        let seats = d112_seats(1);
        let mut e = d112_open(&rich_source(), &seats, 3);
        for i in 0..6 {
            e.tick(None, &ctx_at(&seats, i * CHEER_MS));
            let q = &mission(&e).squads[0];
            assert_eq!(q.kind, OrderKind::Sequence);
            assert_eq!(q.members.len(), 1);
            assert_eq!(d112_win_all(&mut e,&seats,i*CHEER_MS,&[]), 1);
        }
        assert_eq!(mission(&e).fuel(), 100);
    }

    #[test]
    fn relay_and_hold_rotate_before_repeating() {
        let seats = d112_seats(12);
        let mut e = d112_open(&rich_source(), &seats, 12);
        d112_win_all(&mut e,&seats,0,&[]);
        e.tick(None,&ctx_at(&seats,CHEER_MS));
        let relay = mission(&e).squads[0].members.clone();
        d112_win_all(&mut e,&seats,CHEER_MS,&[]);
        e.tick(None,&ctx_at(&seats,2*CHEER_MS));
        assert!(mission(&e).squads[0].members.iter().all(|id| !relay.contains(id)));
    }

    #[test]
    fn holder_disconnect_redeals_solo_without_a_miss() {
        let seats = d112_seats(2);
        let mut e = d112_open(&rich_source(), &seats, 2);
        for i in 0..2 {
            d112_win_all(&mut e,&seats,i*CHEER_MS,&[]);
            e.tick(None,&ctx_at(&seats,(i+1)*CHEER_MS));
        }
        let q = mission(&e).squads[0].clone();
        assert_eq!(q.kind,OrderKind::HoldUnlock);
        d112_act(&mut e,&q.members[0],&q.id,&seats,2*CHEER_MS).unwrap();
        let rest: Vec<_> = seats.into_iter().filter(|s| s.id != q.members[0]).collect();
        e.seats_changed(&ctx_at(&rest,2*CHEER_MS+1));
        assert_eq!(mission(&e).squads[0].kind,OrderKind::Sequence);
        assert_eq!(d112_win_all(&mut e,&rest,2*CHEER_MS+2,&[]),1);
        assert_eq!(mission(&e).missed,0);
    }

    #[test]
    fn shared_order_for_twelve() {
        let e = d112_open(&rich_source(), &d112_seats(12), 42);
        assert_eq!(coop_view(&e).1.squads.len(), 1);
    }

    #[test]
    fn d112_squads_scale_from_1_to_28_phones() {
        assert_eq!(tasks_to_fill(12), 6);
        let src = rich_source();
        for n in 1..=28 {
            let seats = d112_seats(n);
            let e = d112_open(&src, &seats, n as u64);
            let m = mission(&e);
            assert_eq!(m.squads.len(), squad_count(n), "{n} phones");
            assert!(m.squads.iter().all(|q| q.members.len() == n && q.attempt == 1 && q.phase == SquadPhase::Open), "{n}: {:?}", m.squads);
            let kinds: BTreeSet<ControlKind> = m.squads.iter().map(|q| q.control).collect();
            assert_eq!(kinds.len(), m.squads.len(), "{n}: squads share a control while another is free");
            d112_squads_ok(m, &seats);
        }
    }

    /// Acceptance 1: actions spread over exactly the window succeed, one
    /// millisecond more is a sputter; Full is 2.5 s, Cozy 3.5 s. The server's
    /// clock decides: the wake fires one past the window.
    #[test]
    fn d112_the_window_accepts_its_own_length_and_rejects_one_more() {
        for (spice, window) in [(SpiceLevel::Unhinged, SYNC_WINDOW_FULL_MS), (SpiceLevel::Cozy, SYNC_WINDOW_COZY_MS)] {
            let src = DeckSource { spice, ..rich_source() };
            let seats = d112_seats(2);
            let w = i64::try_from(window).unwrap();
            let mut e = d112_open(&src, &seats, 4);
            let q = mission(&e).squads[0].clone();
            assert_eq!(coop_view(&e).1.squads[0].window_ms, window, "{spice:?}");
            assert_eq!(e.next_wake_ms(), Some(SQUAD_STALE_MS));
            assert_eq!(d112_act(&mut e, &q.members[0], &q.id, &seats, 1_000), Ok(Outcome::Changed));
            assert_eq!(e.next_wake_ms(), Some(1_000 + w + 1), "{spice:?}: wakes one past the window");
            assert_eq!(coop_view(&e).1.squads[0].window_left_ms, Some(window), "{spice:?}");
            assert_eq!(d112_act(&mut e, &q.members[1], &q.id, &seats, 1_000 + w), Ok(Outcome::Changed));
            let s = coop_view(&e).1;
            assert_eq!((s.squads[0].phase, s.tasks_done, s.tasks_missed), (SquadPhase::Success, 1, 0), "{spice:?}");
            let fuel = s.fuel;
            assert!(fuel > 0);
            // The cheer ends: the slot is dealt again (a fresh squad).
            let t = 1_000 + w + CHEER_MS;
            assert_eq!(e.next_wake_ms(), Some(t));
            e.tick(None, &ctx_at(&seats, t));
            let mut e = d112_open(&src, &seats, 5);
            let q2 = mission(&e).squads[0].clone();
            assert!(q2.phase == SquadPhase::Open, "{q2:?}");
            // One millisecond too late.
            d112_act(&mut e, &q2.members[0], &q2.id, &seats, t + 10).unwrap();
            assert_eq!(e.tick(None, &ctx_at(&seats, t + 10 + w + 1)), Outcome::Changed);
            let s = coop_view(&e).1;
            assert_eq!((s.squads[0].phase, s.tasks_done, s.tasks_missed, s.fuel), (SquadPhase::Sputter, 0, 1, 0), "{spice:?}");
            assert_eq!(d112_act(&mut e, &q2.members[1], &q2.id, &seats, t + 10 + w + 1), Ok(Outcome::Unchanged), "a press during the sputter counts for nothing");
            // The same squad retries.
            e.tick(None, &ctx_at(&seats, t + 10 + w + 1 + SPUTTER_MS));
            let q3 = mission(&e).squads[0].clone();
            assert_eq!((q3.id.as_str(), q3.attempt, q3.phase, q3.acted.len()), (q2.id.as_str(), 2, SquadPhase::Open, 0));
        }
    }

    /// A late action and the clock's tick reaching the engine in either
    /// order give the same tally: the window is closed before the action lands.
    #[test]
    fn d112_a_late_action_is_a_miss_whether_or_not_the_tick_came_first() {
        let src = rich_source();
        let seats = d112_seats(2);
        let mut tallies = vec![];
        for tick_first in [false, true] {
            let mut e = d112_open(&src, &seats, 4);
            let q = mission(&e).squads[0].clone();
            d112_act(&mut e, &q.members[0], &q.id, &seats, 100).unwrap();
            let late = 100 + i64::try_from(SYNC_WINDOW_FULL_MS).unwrap() + 1;
            if tick_first {
                e.tick(None, &ctx_at(&seats, late));
            }
            d112_act(&mut e, &q.members[1], &q.id, &seats, late).unwrap();
            if !tick_first {
                assert_eq!(mission(&e).missed, 0);
                e.tick(None, &ctx_at(&seats, late));
            }
            let s = coop_view(&e).1;
            tallies.push((s.tasks_done, s.tasks_missed, s.fuel, s.squads[0].phase));
        }
        assert_eq!(tallies, vec![(0, 1, 0, SquadPhase::Sputter); 2]);
    }

    /// Acceptance 1: a phone is one member however often it taps; a
    /// stranger, another attempt, a retired squad and a beat count for
    /// nothing, and none of them is an error. Only `true` is a press.
    #[test]
    fn d112_repeats_strangers_and_stale_presses_never_count() {
        let src = rich_source();
        let seats = d112_seats(2);
        let mut e = d112_open(&src, &seats, 8);
        let q = mission(&e).squads[0].clone();

        let (a, b) = (q.members[0].clone(), q.members[1].clone());
        assert_eq!(d112_act(&mut e, &a, &q.id, &seats, 10), Ok(Outcome::Changed));
        for t in [20, 30, 40] {
            assert_eq!(d112_act(&mut e, &a, &q.id, &seats, t), Ok(Outcome::Unchanged), "a repeat tap");
        }
        assert_eq!(d112_act(&mut e, "outside", &q.id, &seats, 50), Ok(Outcome::Unchanged), "a stranger");
        let visit = Some(mission(&e).visit);
        let me = seats.iter().find(|s| s.id == b).unwrap().clone();
        let press = |e: &mut ShowEngine, id: &str, attempt: Option<u32>, value: CoopValue| e.coop_input(&me, CoopStageId::Switchboard, id, value, visit, attempt, &ctx_at(&seats, 60));
        assert_eq!(press(&mut e, &q.id, Some(2), CoopValue::Bool(true)), Ok(Outcome::Unchanged), "another attempt");
        assert_eq!(press(&mut e, "q999", Some(1), CoopValue::Bool(true)), Ok(Outcome::Unchanged), "a retired squad");
        assert_eq!(press(&mut e, &q.id, Some(1), CoopValue::Number(1.0)), Err(ShowError::InvalidInput("Send value true")));
        assert_eq!(press(&mut e, &q.id, Some(1), CoopValue::Bool(false)), Err(ShowError::InvalidInput("Send value true")));
        let live = mission(&e).squads.iter().find(|x| x.id == q.id).unwrap().clone();
        assert_eq!((live.acted.len(), live.phase, mission(&e).done), (1, SquadPhase::Open, 0), "{live:?}");
        assert_eq!(press(&mut e, &q.id, Some(1), CoopValue::Bool(true)), Ok(Outcome::Changed), "the partner's real press");
        assert_eq!(mission(&e).done, 1);
        assert_eq!(press(&mut e, &q.id, Some(1), CoopValue::Bool(true)), Ok(Outcome::Unchanged), "during the cheer");
        assert_eq!(mission(&e).done, 1, "a success counts once");
    }

    /// Re-check: a retry press that omits `attempt` never counts,
    /// so a client cannot dodge the attempt check by leaving it out (a press
    /// queued during attempt 1 would otherwise land in attempt 2).
    #[test]
    fn d112_a_press_without_its_attempt_never_counts_on_a_retry() {
        let src = rich_source();
        let seats = d112_seats(2);
        let mut e = d112_open(&src, &seats, 4);
        let q = mission(&e).squads[0].clone();
        let (a, b) = (q.members[0].clone(), q.members[1].clone());
        d112_act(&mut e, &a, &q.id, &seats, 0).unwrap();
        e.tick(None, &ctx_at(&seats, 3_000));
        assert_eq!(mission(&e).squads[0].phase, SquadPhase::Sputter);
        e.tick(None, &ctx_at(&seats, 3_000 + SPUTTER_MS));
        let retry = mission(&e).squads[0].clone();
        assert_eq!((retry.id.as_str(), retry.attempt, retry.phase), (q.id.as_str(), 2, SquadPhase::Open));
        let visit = Some(mission(&e).visit);
        let now = 3_100 + SPUTTER_MS;
        let me = seats.iter().find(|s| s.id == b).unwrap().clone();
        let bare = e.coop_input(&me, CoopStageId::Switchboard, &q.id, CoopValue::Bool(true), visit, None, &ctx_at(&seats, now));
        assert_eq!(bare, Ok(Outcome::Unchanged), "no attempt: ignored");
        assert_eq!(d112_act(&mut e, &a, &q.id, &seats, now + 10), Ok(Outcome::Changed));
        let m = mission(&e);
        assert_eq!((m.done, m.squads[0].acted.len(), m.squads[0].phase), (0, 1, SquadPhase::Open), "{:?}", m.squads[0]);
    }

    /// A phone switched to Simple gives its squad the long window from
    /// the next attempt; an attempt already under way keeps its own.
    #[test]
    fn d112_a_simple_phone_gets_the_long_window_from_the_next_attempt() {
        let src = rich_source();
        let seats = d112_seats(2);
        let mut e = d112_open(&src, &seats, 4);
        let q = mission(&e).squads[0].clone();
        assert_eq!(e.set_play_mode("p1", true), Outcome::Changed, "the TV shows the longer window");
        assert_eq!(e.set_play_mode("p1", true), Outcome::Unchanged);
        assert_eq!(coop_view(&e).1.squads[0].window_ms, SYNC_WINDOW_COZY_MS);
        assert_eq!(e.set_play_mode("p1", false), Outcome::Changed);
        d112_act(&mut e, &q.members[0], &q.id, &seats, 0).unwrap();
        assert_eq!(e.set_play_mode("p1", true), Outcome::Unchanged, "under way: the window is fixed");
        assert_eq!(coop_view(&e).1.squads[0].window_ms, SYNC_WINDOW_FULL_MS);
        e.tick(None, &ctx_at(&seats, 3_000));
        assert_eq!(mission(&e).squads[0].phase, SquadPhase::Sputter, "3 s is too slow in Full");
        e.tick(None, &ctx_at(&seats, 3_000 + SPUTTER_MS));
        assert_eq!(coop_view(&e).1.squads[0].window_ms, SYNC_WINDOW_COZY_MS, "the retry gets the long window");
        // Set before Act 4 even starts: the engine remembers the phone's mode.
        let mut e = ShowEngine::with_seed(4);
        assert_eq!(e.set_play_mode("p0", true), Outcome::Unchanged, "no show running: nothing on screen moved");
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, Some(&src), &ctx_at(&seats, 0)).unwrap();
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx_at(&seats, 0)).unwrap();
        assert_eq!(coop_view(&e).1.squads[0].window_ms, SYNC_WINDOW_COZY_MS);
    }

    /// Acceptance 1: a member who drops dissolves the squad at once (no
    /// miss, no penalty, the partner's press is dropped) and the slot is
    /// dealt from whoever is free, so the room never waits on an empty chair.
    #[test]
    fn d112_a_leaver_dissolves_the_squad_without_a_miss_and_the_slot_is_redealt() {
        let src = rich_source();
        let seats = d112_seats(5);
        let mut e = d112_open(&src, &seats, 11);
        let q = mission(&e).squads[0].clone();
        d112_act(&mut e, &q.members[1], &q.id, &seats, 100).unwrap();
        let rest: Vec<SeatRef> = seats.iter().filter(|s| s.id != q.members[0]).cloned().collect();
        assert_eq!(e.seats_changed(&ctx_at(&rest, 200)), Outcome::Changed);
        let m = mission(&e);
        assert!(!m.squads.iter().any(|x| x.id == q.id), "{:?}", m.squads);
        assert_eq!((m.missed, m.done), (0, 0));
        assert_eq!(m.squads.len(), squad_count(4), "the slot is dealt again from the free phones");
        assert!(m.squads.iter().all(|x| !x.members.contains(&q.members[0])));
        d112_squads_ok(m, &rest);
        // The partner's old press is gone with the squad: it never counts.
        assert_eq!(d112_act(&mut e, &q.members[1], &q.id, &rest, 300), Ok(Outcome::Unchanged));
        // The dropped phone comes back and is dealt in again later.
        let t = d112_fill(&mut e, &seats, 400, &[]);
        assert_eq!(mission(&e).tank, TankState::Full, "full at {t}");
    }

    /// A squad that never syncs is reshuffled after [`SQUAD_STALE_MS`]
    /// (between attempts), and the stale pairing is not dealt again while
    /// someone else is free, so a quiet phone never strands its partner.
    #[test]
    fn d112_a_stale_squad_reshuffles_without_repeating_the_pairing() {
        let src = rich_source();
        let seats = d112_seats(3);
        let mut e = d112_open(&src, &seats, 2);
        let q = mission(&e).squads[0].clone();
        // Nobody presses: it goes stale, exactly on time.
        assert_eq!(e.next_wake_ms(), Some(SQUAD_STALE_MS));
        e.tick(None, &ctx_at(&seats, SQUAD_STALE_MS - 1));
        assert!(mission(&e).squads.iter().any(|x| x.id == q.id));
        e.tick(None, &ctx_at(&seats, SQUAD_STALE_MS));
        assert!(!mission(&e).squads.iter().any(|x| x.id == q.id), "never reshuffled");
        let fresh = mission(&e).squads[0].clone();
        assert_eq!(fresh.kind, OrderKind::Sequence);
        assert_eq!(mission(&e).missed, 0, "nobody pressed: no miss");
        // A member who never presses in two attempts running: reshuffled after the second sputter.
        let mut e = d112_open(&src, &seats, 2);
        let q = mission(&e).squads[0].clone();
        let mut t = 0;
        for attempt in 1..=2 {
            assert_eq!(mission(&e).squads[0].attempt, attempt);
            d112_act(&mut e, &q.members[0], &q.id, &seats, t).unwrap();
            t += i64::try_from(SYNC_WINDOW_FULL_MS).unwrap() + 1;
            e.tick(None, &ctx_at(&seats, t));
            t += SPUTTER_MS;
            e.tick(None, &ctx_at(&seats, t));
        }
        let fresh = mission(&e).squads[0].clone();
        assert_ne!(fresh.id, q.id, "{fresh:?}");
        assert_eq!(fresh.kind, OrderKind::Sequence);
        assert_eq!(mission(&e).missed, 2);
        // A squad mid-sputter is never cut short: it finishes the beat first.
        let mut e = d112_open(&src, &seats, 2);
        let q = mission(&e).squads[0].clone();
        d112_act(&mut e, &q.members[0], &q.id, &seats, SQUAD_STALE_MS - 100).unwrap();
        e.tick(None, &ctx_at(&seats, SQUAD_STALE_MS + 3_000));
        let x = mission(&e).squads.iter().find(|x| x.id == q.id).expect("still there");
        assert_eq!(x.phase, SquadPhase::Sputter);
        e.tick(None, &ctx_at(&seats, SQUAD_STALE_MS + 3_000 + SPUTTER_MS));
        assert!(!mission(&e).squads.iter().any(|x| x.id == q.id), "retired after its sputter");
    }

    /// Squads reshuffle after every success; a resting phone goes in first.
    #[test]
    fn d112_squads_reshuffle_after_every_success() {
        let src = rich_source();
        let seats = d112_seats(3);
        let mut e = d112_open(&src, &seats, 5);
        let mut t = 0;
        // Five of the six tasks (the sixth fills the tank and the squads stay put).
        for _ in 0..5 {
            let q = mission(&e).squads[0].clone();
            let resting: Vec<String> = seats.iter().map(|s| s.id.clone()).filter(|id| !q.members.contains(id)).collect();
            t += 100;
            assert_eq!(d112_win_all(&mut e, &seats, t, &[]), 1);
            t += CHEER_MS;
            e.tick(None, &ctx_at(&seats, t));
            let next = mission(&e).squads[0].clone();
            assert_ne!(next.id, q.id);
            assert!(resting.iter().all(|r| next.members.contains(r)), "{resting:?} rested but {next:?}");
        }
    }

    /// DER-75: the bag deals all seven controls before any repeats, and a
    /// refilled bag never opens with the control dealt last.
    #[test]
    fn der75_the_bag_deals_every_control_before_any_repeats() {
        let all: BTreeSet<ControlKind> = CONTROL_KINDS.into_iter().collect();
        assert_eq!(all.len(), 7);
        for seed in 0..200 {
            let mut m = SharedOrders::new(seed, SpiceLevel::Unhinged);
            let dealt: Vec<ControlKind> = (0..70).map(|_| m.draw_control()).collect();
            for round in dealt.chunks(7) {
                assert_eq!(round.iter().copied().collect::<BTreeSet<_>>(), all, "seed {seed}: {dealt:?}");
            }
            assert!(dealt.windows(2).all(|w| w[0] != w[1]), "seed {seed}: the same control twice running: {dealt:?}");
        }
    }

    #[test]
    fn sequence_then_hold_preserves_completed_parts() {
        let seats = d112_seats(12);
        let mut e = d112_open(&rich_source(), &seats, 9);
        assert_eq!(d112_win_all(&mut e,&seats,0,&[]),1);
        e.tick(None,&ctx_at(&seats,CHEER_MS));
        let q = mission(&e).squads[0].clone();
        assert_eq!((q.kind,q.members.len()),(OrderKind::Sequence,4));
        for i in [1,0,3] { d112_act(&mut e,&q.members[i],&q.id,&seats,CHEER_MS).unwrap(); }
        assert_eq!(mission(&e).squads[0].acted.len(),1);
        assert_eq!(d112_win_all(&mut e,&seats,CHEER_MS,&[]),1);
        let t = 2*CHEER_MS;
        e.tick(None,&ctx_at(&seats,t));
        let q = mission(&e).squads[0].clone();
        assert_eq!(q.kind,OrderKind::HoldUnlock);
        assert_eq!(q.holders, 2);
        for i in [0,1,2] { d112_act(&mut e,&q.members[i],&q.id,&seats,t).unwrap(); }
        let holder = seats.iter().find(|s| s.id==q.members[0]).unwrap();
        e.coop_now(holder,CoopStageId::Switchboard,&q.id,CoopValue::Bool(false),&ctx_at(&seats,t)).unwrap();
        assert!(coop_view(&e).1.squads[0].holding_lost);
        let t = t + SQUAD_STALE_MS + 1;
        e.tick(None, &ctx_at(&seats,t));
        assert_eq!(mission(&e).squads[0].id,q.id);
        assert_eq!(d112_act(&mut e,&q.members[3],&q.id,&seats,t),Ok(Outcome::Unchanged));
        for i in [0,3] { d112_act(&mut e,&q.members[i],&q.id,&seats,t).unwrap(); }
        assert_eq!((mission(&e).done,mission(&e).missed),(3,0));
    }

    /// DER-75: all seven controls go over the wire in snake_case and back.
    #[test]
    fn der75_every_control_kind_round_trips() {
        let names: Vec<String> = CONTROL_KINDS.iter().map(|k| serde_json::to_string(k).unwrap()).collect();
        assert_eq!(names, ["\"lever\"", "\"button\"", "\"crank\"", "\"hold\"", "\"pump\"", "\"switches\"", "\"slider\""]);
        for (k, name) in CONTROL_KINDS.iter().zip(&names) {
            assert_eq!(serde_json::from_str::<ControlKind>(name).unwrap(), *k);
        }
    }

    /// Every success pours in one even chunk (a 1/`to_fill` share,
    /// rounded up so the last one lands on 100%), a filling tank never shows
    /// 100%, and the last success fills it.
    #[test]
    fn d112_each_success_adds_one_even_chunk_of_fuel() {
        let src = rich_source();
        let seats = d112_seats(3);
        let mut e = d112_open(&src, &seats, 9);
        assert_eq!((coop_view(&e).1.fuel, mission(&e).to_fill), (0, 6));
        let mut seen = vec![];
        let mut t = 0;
        while mission(&e).tank == TankState::Filling {
            t += 100;
            assert_eq!(d112_win_all(&mut e, &seats, t, &[]), 1);
            seen.push(coop_view(&e).1.fuel);
            t += CHEER_MS;
            e.tick(None, &ctx_at(&seats, t));
        }
        assert_eq!(seen, vec![16, 33, 50, 66, 83, 100], "one 16.67% chunk per success");
        assert_eq!((mission(&e).tank, coop_view(&e).1.tasks_done), (TankState::Full, 6));
    }

    /// A miss costs nothing, however many in a row: the same squad
    /// (same id, members and control) retries with the next attempt, the miss
    /// is counted, and the fuel stays put until it lands. The members take
    /// turns being late (one who skips two attempts running is treated as
    /// gone and the squad reshuffles).
    #[test]
    fn d112_misses_never_cost_fuel_and_the_same_squad_retries_until_it_lands() {
        let src = rich_source();
        let seats = d112_seats(2);
        let mut e = d112_open(&src, &seats, 11);
        let q = mission(&e).squads[0].clone();
        let w = i64::try_from(SYNC_WINDOW_FULL_MS).unwrap();
        let mut t = 1_000;
        for miss in 1..=3u32 {
            d112_act(&mut e, &q.members[miss as usize % 2], &q.id, &seats, t).unwrap();
            t += w + 1;
            e.tick(None, &ctx_at(&seats, t));
            let s = coop_view(&e).1;
            assert_eq!((s.squads[0].phase, s.tasks_missed, s.tasks_done, s.fuel), (SquadPhase::Sputter, miss, 0, 0), "miss {miss}");
            t += SPUTTER_MS;
            e.tick(None, &ctx_at(&seats, t));
            let r = mission(&e).squads[0].clone();
            assert_eq!((r.id.as_str(), &r.members, r.control, r.attempt, r.phase), (q.id.as_str(), &q.members, q.control, miss + 1, SquadPhase::Open), "retry {miss}");
            t += 500;
        }
        for m in &q.members {
            d112_act(&mut e, m, &q.id, &seats, t).unwrap();
        }
        let s = coop_view(&e).1;
        assert_eq!((s.squads[0].phase, s.tasks_missed, s.tasks_done), (SquadPhase::Success, 3, 1));
        assert!(s.fuel > 0, "the fourth try still pours a full chunk");
    }

    /// A success credits exactly its members: they leave the
    /// waiting list, a resting phone stays on it.
    #[test]
    fn d112_a_success_credits_exactly_its_members() {
        let src = rich_source();
        let seats = d112_seats(2);
        let mut e = d112_open(&src, &seats, 13);
        let q = mission(&e).squads[0].clone();
        let waiting = |e: &ShowEngine| coop_view(e).1.waiting_on.into_iter().map(|w| w.seat_id).collect::<BTreeSet<_>>();
        assert_eq!(waiting(&e).len(), 2, "nobody has played yet");
        d112_act(&mut e, &q.members[0], &q.id, &seats, 100).unwrap();
        assert_eq!(waiting(&e).len(), 2, "one press is not a success");
        d112_act(&mut e, &q.members[1], &q.id, &seats, 200).unwrap();
        let resting: BTreeSet<String> = seats.iter().map(|s| s.id.clone()).filter(|id| !q.members.contains(id)).collect();
        assert_eq!(waiting(&e), resting);
    }

    /// Acceptance 1: the tank waits at 99% (no launch) for a phone
    /// that never plays, and fills once it has been in a successful squad.
    #[test]
    fn d112_the_tank_waits_at_99_for_a_phone_that_never_plays() {
        let src = rich_source();
        let seats = d112_seats(12);
        let mut e = d112_open(&src, &seats, 6);
        let t = d112_fill(&mut e, &seats, 0, &["p3"]);
        assert!(coop_view(&e).1.waiting_on.iter().any(|w| w.seat_id == "p3"));
        // Held: the rest keep playing (anyone p3 kept from a success gets a turn), never launching.
        let t = d112_hold_on(&mut e, &seats, t, &["p3"]);
        assert_eq!(coop_view(&e).1.waiting_on, vec![CoopWaiting { seat_id: "p3".into(), name: "P3".into(), offline: false }]);
        // A phone joining a held tank never grows its target (it is waited on instead).
        let mut more = seats.clone();
        more.push(seat("late"));
        e.seats_changed(&ctx_at(&more, t + 1));
        assert_eq!((mission(&e).tank, mission(&e).to_fill), (TankState::Held, tasks_to_fill(5)), "a late joiner grew a held tank's target");
        e.seats_changed(&ctx_at(&seats, t + 2));
        e.tick(None, &ctx_at(&seats, t + 60_000));
        assert_eq!(mission(&e).tank, TankState::Held, "the room keeps playing while held");
        let done = mission(&e).done;
        let t = d112_fill(&mut e, &seats, t + 60_000, &[]);
        let (_, s) = coop_view(&e);
        assert_eq!((s.tank, s.fuel, s.advancing, s.waiting_on.len()), (TankState::Full, 100, true, 0), "at {t}");
        assert!(s.tasks_done > done && s.tasks_to_fill == tasks_to_fill(5), "the target froze when held: {s:?}");
    }

    /// A dropped phone stops blocking after the grace; the GM can excuse a
    /// quiet one at once. Either way the room plays on and launches.
    #[test]
    fn d112_a_dropped_or_excused_phone_stops_blocking() {
        let src = rich_source();
        for excuse in [false, true] {
            let seats = d112_seats(12);
            let mut e = d112_open(&src, &seats, 9);
            let t = d112_fill(&mut e, &seats, 0, &["p2"]);
            let t = d112_hold_on(&mut e, &seats, t, &["p2"]);
            assert_eq!(mission(&e).waiting, vec!["p2".to_string()]);
            let rest: Vec<SeatRef> = seats.iter().filter(|s| s.id != "p2").cloned().collect();
            if excuse {
                assert_eq!(e.gm(&ShowGmCommand::ShowCoopExcuse { seat_id: "p2".into() }, None, &ctx_at(&seats, t + 10)), Ok(Outcome::Changed));
                assert_eq!(mission(&e).tank, TankState::Full);
            } else {
                e.seats_changed(&ctx_at(&rest, t + 10));
                assert!(coop_view(&e).1.waiting_on[0].offline);
                e.tick(None, &ctx_at(&rest, t + 10 + SEAT_GRACE_MS - 1));
                assert_eq!(mission(&e).tank, TankState::Held, "still inside the grace");
                e.tick(None, &ctx_at(&rest, t + 10 + SEAT_GRACE_MS));
                assert_eq!(mission(&e).tank, TankState::Full);
            }
            assert!(coop_view(&e).1.advancing);
        }
        let seats = d112_seats(2);
        let mut e = d112_open(&src, &seats, 9);
        assert_eq!(e.gm(&ShowGmCommand::ShowCoopExcuse { seat_id: "nobody".into() }, None, &ctx_at(&seats, 10)), Err(ShowError::InvalidInput("That player is not in Mission Control")));
    }

    /// A phone that drops before it plays while the tank is still
    /// filling must not leave its spent grace as the next wake. Otherwise the
    /// room re-arms a 0 ms waker on every tick that changes nothing.
    #[test]
    fn d112_a_spent_grace_is_never_the_next_wake() {
        let src = rich_source();
        let seats = d112_seats(4);
        let mut e = d112_open(&src, &seats, 9);
        let rest: Vec<SeatRef> = seats.iter().filter(|s| s.id != "p2").cloned().collect();
        e.seats_changed(&ctx_at(&rest, 100));
        assert_eq!(mission(&e).tank, TankState::Filling);
        let spent = 100 + SEAT_GRACE_MS;
        assert!(e.next_wake_ms().is_some_and(|w| w <= spent));
        // The grace runs out with the tank still filling: nothing visible changes.
        let mut now = spent;
        e.tick(None, &ctx_at(&rest, now));
        for _ in 0..50 {
            let wake = e.next_wake_ms();
            assert!(wake.is_none_or(|w| w > now), "a {now} ms tick left an expired wake {wake:?} (0 ms re-arm loop)");
            let Some(w) = wake else { break };
            now = w;
            e.tick(None, &ctx_at(&rest, now));
        }
        // Back online and gone again: a fresh grace is a real wake once more.
        e.seats_changed(&ctx_at(&seats, now + 1));
        e.seats_changed(&ctx_at(&rest, now + 2));
        if !mission(&e).crew["p2"].played && !mission(&e).full() {
            assert!(e.next_wake_ms().is_some_and(|w| w <= now + 2 + SEAT_GRACE_MS));
        }
    }

    /// Late joiners are dealt in and grow the target while `Filling`;
    /// one joining once the tank is `Full` is not waited on.
    #[test]
    fn d112_late_joiners_are_dealt_in_and_the_target_follows_the_seats() {
        let src = rich_source();
        let seats = d112_seats(6);
        let mut e = d112_open(&src, &seats[..2], 3);
        assert_eq!(mission(&e).to_fill, tasks_to_fill(2));
        e.seats_changed(&ctx_at(&seats, 100));
        assert_eq!(mission(&e).to_fill, tasks_to_fill(6));
        assert_eq!(mission(&e).squads.len(), 1, "newcomers share the next order");
        let t = d112_fill(&mut e, &seats, 200, &[]);
        assert!(seats.iter().all(|s| mission(&e).crew[&s.id].played), "everyone played before full (at {t})");
        let mut more = seats.clone();
        more.push(seat("late"));
        e.seats_changed(&ctx_at(&more, t + 10));
        let s = coop_view(&e).1;
        assert_eq!((s.tank, s.waiting_on.len(), s.tasks_to_fill), (TankState::Full, 0, tasks_to_fill(6)));
    }

    /// The tank's invariants hold on a seeded random walk of
    /// presses (on time, late, repeated, by strangers), ticks, leaves,
    /// rejoins, Simple switches and GM excuses.
    #[test]
    fn d112_invariants_hold_on_a_random_walk() {
        let src = rich_source();
        for seed in 0..40u64 {
            let all = d112_seats(12);
            let mut rng = SharedOrders::new(seed ^ 0xabc, SpiceLevel::Unhinged);
            let mut online: Vec<SeatRef> = all[..8].to_vec();
            let mut e = d112_open(&src, &online, seed);
            let (mut now, mut fuel, mut tank, mut done, mut missed) = (0i64, 0u8, TankState::Filling, 0, 0);
            for _ in 0..600 {
                now += rng.below(900) as i64;
                match rng.below(20) {
                    0 if online.len() > 1 => {
                        online.remove(rng.below(online.len()));
                        e.seats_changed(&ctx_at(&online, now));
                    }
                    1 => {
                        let s = all[rng.below(all.len())].clone();
                        if !online.contains(&s) {
                            online.push(s);
                            e.seats_changed(&ctx_at(&online, now));
                        }
                    }
                    2 => {
                        let id = all[rng.below(all.len())].id.clone();
                        e.set_play_mode(&id, rng.below(2) == 0);
                    }
                    3 if rng.below(10) == 0 => {
                        let id = all[rng.below(all.len())].id.clone();
                        let _ = e.gm(&ShowGmCommand::ShowCoopExcuse { seat_id: id }, None, &ctx_at(&online, now));
                    }
                    4..=7 => {
                        e.tick(None, &ctx_at(&online, now));
                    }
                    _ => {
                        let squads = mission(&e).squads.clone();
                        if let Some(q) = squads.get(rng.below(squads.len().max(1))) {
                            let who = match rng.below(8) {
                                0 => all[rng.below(all.len())].id.clone(),
                                _ => q.members[rng.below(q.members.len())].clone(),
                            };
                            if online.iter().any(|s| s.id == who) {
                                assert!(d112_act(&mut e, &who, &q.id, &online, now).is_ok());
                            }
                        }
                    }
                }
                if coop_view(&e).0 != ShowStep::Stage1Switchboard {
                    break;
                }
                let m = mission(&e);
                let s = coop_view(&e).1;
                assert!(s.fuel >= fuel, "seed {seed}: fuel went down {fuel} -> {}", s.fuel);
                assert!(tank_rank(m.tank) >= tank_rank(tank), "seed {seed}: the tank went back");
                assert!(s.tasks_done >= done && s.tasks_missed >= missed);
                if s.tasks_done == done && m.tank == tank {
                    assert_eq!(s.fuel, fuel, "seed {seed}: fuel moved without a success");
                }
                match m.tank {
                    TankState::Filling => assert!(m.fuel_milli < FUEL_FULL && s.fuel < 100),
                    TankState::Held => assert!(m.fuel_milli == FUEL_FULL && s.fuel == 99 && !m.waiting.is_empty() && !s.advancing),
                    TankState::Full => {
                        assert!(s.fuel == 100 && m.waiting.is_empty() && s.advancing);
                        // Checked as it fills: a phone joining after that is never waited on.
                        for (id, c) in m.crew.iter().filter(|_| tank != TankState::Full) {
                            assert!(c.played || c.excused || c.offline_since.is_some_and(|t| now - t >= SEAT_GRACE_MS), "seed {seed}: full while {id} never played: {c:?}");
                        }
                    }
                }
                d112_squads_ok(m, &online);
                (fuel, tank, done, missed) = (s.fuel, m.tank, s.tasks_done, s.tasks_missed);
            }
        }
    }

    fn tank_rank(t: TankState) -> u8 {
        match t {
            TankState::Filling => 0,
            TankState::Held => 1,
            TankState::Full => 2,
        }
    }

    /// Act 4's state is public, camelCase, with snake_case enums.
    #[test]
    fn d112_coop_state_is_public_and_camel_case() {
        let src = rich_source();
        let seats = d112_seats(2);
        let mut e = d112_open(&src, &seats, 4);
        let q = mission(&e).squads[0].clone();
        d112_act(&mut e, &q.members[0], &q.id, &seats, 0).unwrap();
        let v = serde_json::to_value(coop_view(&e).1).unwrap();
        let sq = &v["orders"][0];
        assert_eq!(sq["id"], q.id);
        assert!(["lever", "button", "crank", "hold", "pump", "switches", "slider"].contains(&sq["control"].as_str().unwrap()), "{sq}");
        assert_eq!((sq["attempt"].clone(), sq["phase"].clone(), sq["windowMs"].clone()), (json!(1), json!("open"), json!(2500)));
        assert_eq!(sq["members"][0], json!({"control":"button","holder":false,"seatId": q.members[0], "name": q.members[0].to_uppercase(), "acted": true}));
        for key in ["tasksDone", "tasksMissed", "tasksToFill", "missionVisit", "fuel", "tank", "waitingOn"] {
            assert!(v.get(key).is_some(), "{key}: {v}");
        }
        for gone in ["gadgets", "squads", "ordersDone", "recentOrders"] {
            assert!(v.get(gone).is_none(), "{gone} is gone: {v}");
        }
        let input: ShowRoomCommand = serde_json::from_value(json!({"type": "show-coop-input", "stage": "switchboard", "controlId": "q1", "value": true, "missionVisit": 5, "attempt": 2})).unwrap();
        assert!(matches!(input, ShowRoomCommand::ShowCoopInput { attempt: Some(2), mission_visit: Some(5), .. }));
        let mode: ShowRoomCommand = serde_json::from_value(json!({"type": "show-play-mode", "simple": true})).unwrap();
        assert!(matches!(mode, ShowRoomCommand::ShowPlayMode { simple: true }));
    }

    /// The GM's cue names the squads and who the tank waits on.
    #[test]
    fn d112_gm_cues_name_the_squads() {
        let src = rich_source();
        let seats = d112_seats(2);
        let e = d112_open(&src, &seats, 4);
        let cues = e.host_cues();
        let note = cues.note.unwrap();
        assert!(note.contains("Order now: p0 + p1") || note.contains("Order now: p1 + p0"), "{note}");
        assert!(note.contains("Waiting on: P0, P1."), "{note}");
        assert!(cues.next_hint.contains("shared order"), "{}", cues.next_hint);
    }

    /// With 10 phones held for one quiet seat, excusing it
    /// fills the tank; from that frame the GM's cue is the tank-full / vault
    /// charge cue, never "Order now".
    #[test]
    fn d112_gm_cue_switches_to_tank_full_when_the_last_wait_is_excused() {
        let src = rich_source();
        let seats = d112_seats(10);
        let mut e = d112_open(&src, &seats, 11);
        let mut t = d112_fill(&mut e, &seats, 0, &["p7"]);
        assert_eq!(mission(&e).tank, TankState::Held);
        // Everyone but p7 presses in every open squad (p7's partners too), so only p7 is left waited on.
        for _ in 0..400 {
            if mission(&e).waiting == ["p7".to_string()] {
                break;
            }
            t += CHEER_MS;
            e.tick(None, &ctx_at(&seats, t));
            let open: Vec<Squad> = mission(&e).squads.iter().filter(|q| q.phase == SquadPhase::Open).cloned().collect();
            for q in open {
                for m in q.members.iter().filter(|m| *m != "p7") {
                    d112_act(&mut e, m, &q.id, &seats, t).unwrap();
                }
            }
        }
        assert_eq!((mission(&e).tank, mission(&e).waiting.clone()), (TankState::Held, vec!["p7".to_string()]));
        let held = e.host_cues();
        assert!(held.note.as_deref().is_some_and(|n| n.contains("Waiting on: P7.")), "{:?}", held.note);
        assert_eq!(e.gm(&ShowGmCommand::ShowCoopExcuse { seat_id: "p7".into() }, None, &ctx_at(&seats, t + 10)), Ok(Outcome::Changed));
        assert_eq!(mission(&e).tank, TankState::Full);
        let cues = e.host_cues();
        let note = cues.note.unwrap_or_default();
        assert!(!note.contains("Order now"), "TANK FULL still cues squads: {note}");
        assert!(note.contains("TANK FULL") && note.contains("vault"), "{note}");
        assert!(cues.next_hint.contains("vault") && !cues.next_hint.contains("sync up"), "{}", cues.next_hint);
    }

    /// D-26: a full tank opens the vault after the beat, never as "forced";
    /// a GM skip mid-stage counts as forced.
    #[test]
    fn d112_full_tank_auto_advances_after_the_beat_and_a_skip_is_forced() {
        let src = rich_source();
        let seats = d112_seats(3);
        let mut e = d112_open(&src, &seats, 1);
        let t = d112_fill(&mut e, &seats, 0, &[]);
        let armed = e.version();
        assert_eq!(e.next_wake_ms(), Some(t + 1_200));
        assert_eq!(e.tick(Some(armed), &ctx_at(&seats, t + 1_200)), Outcome::Changed);
        let (step, s) = coop_view(&e);
        assert_eq!(step, ShowStep::Stage2VaultLaunch);
        assert!(s.switchboard_cleared && !s.switchboard_forced && s.squads.is_empty());
        let mut e = d112_open(&src, &seats, 1);
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx_at(&seats, 10)).unwrap();
        let (step, s) = coop_view(&e);
        assert_eq!(step, ShowStep::Stage2VaultLaunch);
        assert!(s.switchboard_cleared && s.switchboard_forced);
    }

    #[test]
    fn d26_charged_vault_auto_launches_once_and_force_launch_wins_the_race() {
        let src = rich_source();
        let seats = [seat("ann")];
        for force_first in [false, true] {
            let mut e = d112_open(&src, &seats, 9);
            let t = d112_fill(&mut e, &seats, 0, &[]);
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
            if phase == ShowPhase::Act2FreezeFrame {
                e.sentence_submit(&a, &rid, "splash", &ctx(&seats)).unwrap();
            } else {
                let choice = e.public_snapshot().view.quiz().unwrap().prompt.clone().unwrap().choices[0].id.clone();
                e.submit_answer(&a, &rid, AnswerInput { choice_id: Some(choice), ..Default::default() }).unwrap();
            }
            assert!(e.public_snapshot().live_picks.is_none(), "{phase:?}");
            assert!(!serde_json::to_string(&e.public_snapshot()).unwrap().contains("livePicks"));
        }
        // A live poll (DER-109: an answered question would play as a results round).
        let src = DeckSource { survey_answers: vec![], ..src };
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
        for _ in 0..4 {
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
                RoundKind::Wyr | RoundKind::MostLikely => {
                    assert_eq!(live.unwrap()["ann"], RevealSeatPick::Choice { choice_id: c0 }, "{:?}", p.kind);
                }
                k => panic!("unexpected Hot Seat kind {k:?}"),
            }
            seen.insert(format!("{:?}", p.kind));
            next(&mut e, &src, &seats);
            assert!(e.public_snapshot().live_picks.is_none(), "reveal");
        }
        assert_eq!(seen.len(), 4, "every Hot Seat kind was exercised: {seen:?}");
        // DER-77: Personal Jeopardy closes the act, with no live picks either.
        next(&mut e, &src, &seats);
        assert_eq!(open_prompt(&e).kind, RoundKind::PersonalJeopardy);
        assert!(e.public_snapshot().live_picks.is_none());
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
        assert_eq!(kinds, [RoundKind::Wyr, RoundKind::WhoWroteThat, RoundKind::MostLikely, RoundKind::SurveySays, RoundKind::PersonalJeopardy], "no Wild Scenario round");
        let ids: Vec<&str> = deck.hot_seat.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["r1-a3-0", "r1-a3-1", "r1-a3-2", "r1-a3-3", "r1-a3-4"]);
        // A full survey deck still leaves room for the imported rounds.
        src.survey_questions = (0..20)
            .map(|i| SurveyQuestion { id: format!("w{i}"), kind: SurveyQuestionKind::Wyr, prompt: format!("Q{i}?"), choices: vec!["A".into(), "B".into()], allow_custom_answer: false })
            .collect();
        let deck = ShowDeck::build(&src, 1, 42);
        assert_eq!(deck.hot_seat.len(), 20 + 2 + 1, "twenty local questions, both imports and Jeopardy");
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

    /// DER-181: one custom Family Feud board or Finish the Sentence starter is
    /// enough for Act 3; the starter survey deck stays out. An unplayable one is not.
    #[test]
    fn der181_custom_boards_or_starters_keep_the_starter_survey_out() {
        let starter = |text: &str| crate::sentence_starters::SentenceStarter { text: text.into(), ..crate::sentence_starters::builtin_starters()[0].clone() };
        let base = || DeckSource { members: members(), ..Default::default() };
        let kinds = |src: &DeckSource| ShowDeck::build(src, 1, 7).hot_seat.iter().map(|r| r.kind).collect::<Vec<_>>();
        let boards = DeckSource { feud_boards: vec![board("b1", None)], ..base() };
        assert_eq!(kinds(&boards), [RoundKind::FamilyFeud, RoundKind::PersonalJeopardy]);
        let starters = DeckSource { sentence_starters: vec![starter("The dog ran off with ____")], ..base() };
        assert_eq!(kinds(&starters), [RoundKind::FinishSentence, RoundKind::PersonalJeopardy]);
        let junk = DeckSource { sentence_starters: vec![starter("short")], ..base() };
        assert_eq!(kinds(&junk), kinds(&base()), "nothing playable: the starter deck fills in");
        assert!(kinds(&base()).len() > 2);
    }

    #[test]
    fn d27_fix6_survey_says_survives_a_big_who_wrote_that_pool() {
        use crate::feud::WhoWroteThatRound;
        let mut src = feud_source();
        src.feud.who_wrote_that = (0..10)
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
        assert_eq!(count(RoundKind::WhoWroteThat), 10, "every import plays");
        assert!(in_phase_order(&deck), "DER-110: quotes in Finish the Sentence, Survey Says! with the boards");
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

    /// `missionVisit` names one stage-1 visit. It
    /// survives a GM toggle that bumps `version` mid-stage (same squads) and
    /// changes, never repeating, when the stage reopens.
    #[test]
    fn d30_recheck_the_mission_visit_changes_only_when_the_stage_opens() {
        let src = rich_source();
        let seats = [seat("ann"), seat("bob")];
        let timers = TimerConfig { auto_advance_ms: 7_000, ..ctx_at(&seats, 0).timers };
        let at = |now: i64| ShowCtx { seats: &seats, now_ms: now, timers };
        let mut e = d112_open(&src, &seats, 3);
        let opened = coop_view(&e).1.mission_visit;
        assert!(opened > 0, "named when it opens");
        let opened_at = e.version();
        let squads = mission(&e).squads.clone();
        assert_eq!(e.gm(&ShowGmCommand::ShowSetAutoAdvance { enabled: false }, Some(&src), &at(10)), Ok(Outcome::Changed));
        assert_eq!(e.version(), opened_at + 1, "the toggle bumps the version");
        assert_eq!(coop_view(&e).1.mission_visit, opened, "but it is still the same visit");
        assert_eq!(mission(&e).squads, squads, "with the same squads");
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &at(2_000)).unwrap();
        assert_eq!(coop_view(&e).0, ShowStep::Stage2VaultLaunch);
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, Some(&src), &at(2_100)).unwrap();
        assert_eq!(coop_view(&e).1.mission_visit, 0, "not opened yet");
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &at(2_200)).unwrap();
        let (step, again) = coop_view(&e);
        assert_eq!(step, ShowStep::Stage1Switchboard);
        assert!(again.mission_visit > opened, "a reopened stage is a new visit");
    }

    /// Squad ids restart every visit, so a press
    /// made in one visit and delivered in the next is refused, never counted.
    #[test]
    fn d30_recheck3_a_delayed_press_never_lands_in_a_later_visit() {
        let src = rich_source();
        let seats = d112_seats(2);
        let mut e = d112_open(&src, &seats, 0);
        let first = mission(&e).visit;
        let q = mission(&e).squads[0].clone();
        d112_act(&mut e, &q.members[0], &q.id, &seats, 10).unwrap();
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx_at(&seats, 2_000)).unwrap();
        e.gm(&ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act4Save2026 }, Some(&src), &ctx_at(&seats, 2_100)).unwrap();
        e.gm(&ShowGmCommand::ShowNext { expect_version: None }, Some(&src), &ctx_at(&seats, 2_200)).unwrap();
        let second = mission(&e).visit;
        assert_ne!(first, second);
        let again = mission(&e).squads[0].clone();
        assert_eq!(again.id, q.id, "the reviewer's case: the same squad id");
        let me = seats.iter().find(|s| s.id == q.members[1]).unwrap().clone();
        let late = e.coop_input(&me, CoopStageId::Switchboard, &q.id, CoopValue::Bool(true), Some(first), Some(1), &ctx_at(&seats, 2_210));
        assert_eq!(late, Err(ShowError::StaleRound));
        let bare = e.coop_input(&me, CoopStageId::Switchboard, &q.id, CoopValue::Bool(true), None, Some(1), &ctx_at(&seats, 2_210));
        assert_eq!(bare, Err(ShowError::InvalidInput("Send the missionVisit you saw")));
        let s = coop_view(&e).1;
        assert_eq!((s.fuel, s.tasks_done, s.tasks_missed), (0, 0, 0));
        assert!(s.squads[0].members.iter().all(|m| !m.acted), "the new visit starts clean");
    }

    /// `missionVisit` never repeats across a restart.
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
    // -----------------------------------------------------------------------
    // DER-76: Read the Room / Spot the Minority / Family Feud boards
    // -----------------------------------------------------------------------

    fn wyr_source(picks: &[(&str, u32)]) -> DeckSource {
        let q = SurveyQuestion { id: "w1".into(), kind: SurveyQuestionKind::Wyr, prompt: "Beach or snow?".into(), choices: vec!["Beach".into(), "Snow".into()], allow_custom_answer: false };
        DeckSource {
            members: ["ann", "bob", "cy", "dee", "eve", "fay"].iter().map(|m| (m.to_string(), m.to_uppercase())).collect(),
            survey_questions: vec![q],
            survey_answers: picks
                .iter()
                .map(|(m, c)| SurveyAnswer {
                    question_id: "w1".into(),
                    member_id: (*m).into(),
                    member_name: m.to_uppercase(),
                    selected_choice: Some(*c),
                    custom_answer: None,
                    target_member_id: None,
                    note: None,
                    updated_at: "x".into(),
                })
                .collect(),
            ..Default::default()
        }
    }

    fn open_survey(src: &DeckSource, seats: &[SeatRef]) -> ShowEngine {
        let mut e = ShowEngine::with_seed(7);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act2FreezeFrame }, src, seats).unwrap();
        next(&mut e, src, seats);
        e
    }

    fn open_act3(src: &DeckSource, seats: &[SeatRef]) -> ShowEngine {
        let mut e = ShowEngine::with_seed(7);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, src, seats).unwrap();
        next(&mut e, src, seats);
        e
    }

    #[test]
    fn der109_a_surveyed_question_is_never_asked_live() {
        // Nobody answered: the live poll, as before.
        assert_eq!(open_prompt(&open_act3(&wyr_source(&[]), &[])).kind, RoundKind::Wyr);
        // One answer (the room DER-109 was filed from): the family guesses who, the question is never re-asked.
        let src = wyr_source(&[("ann", 0)]);
        let kinds: Vec<RoundKind> = ShowDeck::build(&src, 1, 7).hot_seat.iter().map(|r| r.kind).collect();
        assert!(!kinds.contains(&RoundKind::Wyr), "{kinds:?}");
        let seats = [seat("ann"), seat("bob"), seat("cy")];
        let mut e = open_survey(&src, &seats);
        let p = open_prompt(&e);
        assert_eq!((p.kind, p.survey_respondents), (RoundKind::SpotTheMinority, Some(1)));
        assert_eq!(p.body.as_deref(), Some("Someone in the family picked “Beach”! Who was it?"));
        assert!(e.sitting_out(&seats).is_empty());
        assert_eq!(p.choices.len(), 4);
        let ann = p.choices.iter().find(|c| c.member_id.as_deref() == Some("ann")).unwrap().id.clone();
        let pick = AnswerInput { choice_id: Some(ann.clone()), ..Default::default() };
        assert_eq!(e.sit_out_lock_in(&seats[0], &p.round_id), Err(ShowError::WrongStep));
        e.submit_answer(&seats[1], &p.round_id, pick.clone()).unwrap();
        assert_eq!(e.arm_all_in(&ctx(&seats)), Outcome::Unchanged, "Cy still to answer");
        e.submit_answer(&seats[2], &p.round_id, pick.clone()).unwrap();
        assert_eq!(e.arm_all_in(&ctx(&seats)), Outcome::Unchanged, "wait for Ann's real vote");
        let other = p.choices.iter().find(|c| c.id != ann).unwrap();
        e.submit_answer(&seats[0], &p.round_id, AnswerInput { choice_id: Some(other.id.clone()), ..Default::default() }).unwrap();
        assert!(e.public_snapshot().live_picks.is_none());
        assert_eq!(e.submit_answer(&seats[0], &p.round_id, pick), Ok(Outcome::HostCuesOnly));
        assert!(e.public_snapshot().live_picks.is_none());
        assert_eq!(e.arm_all_in(&ctx(&seats)), Outcome::Changed);
        next(&mut e, &src, &seats);
        let rd = reveal_data(&e);
        assert_eq!(rd.majority_choice_ids, vec![ann]);
        assert_eq!(rd.winner_seat_ids, vec!["ann", "bob", "cy"]);
        assert_eq!(rd.points["ann"], points::CORRECT);
        assert!(rd.seat_picks.contains_key("ann"));
        assert!(e.sitting_out(&seats).is_empty(), "nobody sits out a reveal");
    }

    /// PR #173 review: a Wild Scenario answered with preset picks and no
    /// write-in is a results round too (odd one out or call the split, the
    /// Would You Rather rules over every side), never dropped.
    #[test]
    fn der109_scenario_picks_without_a_write_in_play_as_results_rounds() {
        let scenario = |id: &str| SurveyQuestion {
            id: id.into(),
            kind: SurveyQuestionKind::Scenario,
            prompt: format!("Zombies at the reunion ({id})"),
            choices: vec!["Hide".into(), "Run".into(), "Fight".into()],
            allow_custom_answer: true,
        };
        let answer = |q: &str, m: &str, c: u32| SurveyAnswer {
            question_id: q.into(),
            member_id: m.into(),
            member_name: m.to_uppercase(),
            selected_choice: Some(c),
            custom_answer: None,
            target_member_id: None,
            note: None,
            updated_at: "x".into(),
        };
        let src = DeckSource {
            members: ["ann", "bob", "cy", "dee", "eve", "fay"].iter().map(|m| (m.to_string(), m.to_uppercase())).collect(),
            survey_questions: vec![scenario("s1"), scenario("s2"), scenario("s3")],
            survey_answers: vec![
                // s1: one pick, nothing written in.
                answer("s1", "ann", 2),
                // s2: 2-2-1: Fay is the odd one out.
                answer("s2", "ann", 0),
                answer("s2", "bob", 0),
                answer("s2", "cy", 1),
                answer("s2", "dee", 1),
                answer("s2", "fay", 2),
                // s3: 2-2-0: no minority, so call the split (a tie at the top).
                answer("s3", "ann", 0),
                answer("s3", "bob", 0),
                answer("s3", "cy", 1),
                answer("s3", "dee", 1),
            ],
            ..Default::default()
        };
        let seats = [seat("bob"), seat("eve")];
        let mut e = open_act3(&src, &seats);
        let rounds: Vec<(RoundKind, Vec<String>, Option<u32>)> = e.run.as_ref().unwrap().deck.hot_seat.iter().map(|r| (r.kind, r.sit_out.clone(), r.respondents)).collect();
        assert_eq!(
            rounds[..3],
            [
                (RoundKind::SpotTheMinority, vec![], Some(1)),
                (RoundKind::SpotTheMinority, vec![], Some(5)),
                (RoundKind::ReadTheRoom, vec![], Some(4)),
            ]
        );
        assert_eq!(open_prompt(&e).body.as_deref(), Some("Someone in the family picked “Fight”! Who was it?"));
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: 2, expect_version: None }, &src, &seats).unwrap();
        let p = open_prompt(&e);
        assert_eq!(p.choices.iter().map(|c| c.label.as_str()).collect::<Vec<_>>(), ["Hide", "Run", "Fight"]);
        pick(&mut e, &seats[1], &p.choices[0].id);
        next(&mut e, &src, &seats);
        let rd = reveal_data(&e);
        assert_eq!(rd.note.as_deref(), Some("A tie at the top: “Hide” & “Run”!"));
        assert_eq!(rd.majority_choice_ids, vec![p.choices[0].id.clone(), p.choices[1].id.clone()]);
        assert_eq!(rd.survey_split.unwrap().iter().map(|s| (s.count, s.percent)).collect::<Vec<_>>(), [(2, 50), (2, 50), (0, 0)]);
        assert_eq!(rd.points.get("eve"), Some(&points::MAJORITY));
        assert_eq!(share_percents(&[1, 1, 1]), [34, 33, 33]);
        assert_eq!(share_percents(&[1, 7]), [13, 87], "as the two-sided split always rounded");
    }

    /// PR #173 review: eligibility is decided against the seats connected.
    /// Nobody here can guess: the round opens straight to the split, no
    /// points. The last one who could guess leaves: the reveal comes now,
    /// not after the 45 s clock.
    #[test]
    fn der109_a_round_nobody_here_can_guess_goes_straight_to_its_reveal() {
        let mut src = wyr_source(&[]);
        src.survey_questions[0].kind = SurveyQuestionKind::MostLikely;
        src.survey_answers = vec![ml_answer("w1", "ann", "bob")];
        let only_ann = [seat("ann")];
        let e = open_act3(&src, &only_ann);
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Reveal, "Ann is the only voter and the only one here");
        let rd = reveal_data(&e);
        assert!(rd.points.is_empty() && rd.winner_seat_ids.is_empty(), "{rd:?}");
        assert!(rd.survey_split.is_some(), "the split still shows");
        // DER-110: it opened its phase, so the TV shows the title card on this reveal.
        assert!(rd.opened_to_reveal && open_prompt(&e).phase_opens, "{rd:?}");
        // Bob is the one guesser here, and he walks away mid-round.
        let both = [seat("ann"), seat("bob")];
        let mut e = open_act3(&src, &both);
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Vote);
        let v = e.version();
        assert_eq!(e.seats_changed(&ctx(&only_ann)), Outcome::Changed);
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Reveal);
        assert!(e.version() > v, "a GM click queued against the open round is now stale");
        assert!(reveal_data(&e).points.is_empty());
        assert!(!reveal_data(&e).opened_to_reveal, "the vote (and its title card) showed first");
        // A live poll (nobody sits it out) still waits for the room.
        assert_eq!(open_act3(&wyr_source(&[]), &[]).public_snapshot().view.step(), ShowStep::Vote);
    }

    /// PR #173 review (rule A): a guest guesses right, then leaves for good
    /// while Cy is still deciding. The accepted answer still pays at the
    /// reveal, and the reveal keeps the guest's name and face.
    #[test]
    fn a_departed_guests_accepted_answer_still_pays_at_the_reveal() {
        let src = wyr_source(&[("ann", 1), ("bob", 0), ("cy", 0), ("dee", 0)]);
        let (gus, cy) = (seat("guest-1"), seat("cy"));
        let mut e = open_survey(&src, &[gus.clone(), cy.clone()]);
        let p = open_prompt(&e);
        let ann = p.choices.iter().find(|c| c.member_id.as_deref() == Some("ann")).unwrap().id.clone();
        pick(&mut e, &gus, &ann);
        let face = RevealMember { name: "GUS".into(), avatar: serde_json::from_value(json!({"bodyColor": "sky", "hat": "beanie"})).unwrap() };
        e.remember_departed("guest-1", face.clone());
        e.seat_left("guest-1", Some("gus-phone"));
        assert_eq!(e.forget_seat("guest-1"), Outcome::Changed);
        e.seats_changed(&ctx(std::slice::from_ref(&cy)));
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Frozen, "Cy is still deciding");
        // PR #173: a phone that arrives now plays this round ...
        let (fresh, cy_phone) = (seat("guest-3"), "cy-phone");
        e.seat_joined("guest-3", Some("fresh-phone"));
        e.seat_joined("cy", Some(cy_phone));
        assert_eq!(e.joined_late(&[cy.clone(), fresh.clone()]), vec![], "a late arrival is no double vote");
        // ... but the guest's own phone, back under a new seat, answers from the next round.
        let gus2 = seat("guest-2");
        e.seat_joined("guest-2", Some("gus-phone"));
        let again = AnswerInput { choice_id: Some(ann.clone()), ..Default::default() };
        assert_eq!(e.submit_answer(&gus2, &p.round_id, again), Err(ShowError::JoinedLate));
        assert_eq!(e.joined_late(&[cy.clone(), gus2.clone()]), vec![("guest-2".to_string(), p.round_id.clone())]);
        pick(&mut e, &cy, &ann);
        assert_eq!(e.arm_all_in(&ctx(&[cy.clone(), gus2.clone()])), Outcome::Changed, "a late seat is not waited on");
        next(&mut e, &src, &[cy.clone(), gus2]);
        let rd = reveal_data(&e);
        assert_eq!(rd.tally.iter().map(|t| t.count).sum::<u32>(), 2, "the split counts the ballot it pays: {:?}", rd.tally);
        assert_eq!(rd.points.get("guest-1"), Some(&(points::CORRECT + points::FASTEST_BONUS)), "{rd:?}");
        assert_eq!(rd.winner_seat_ids, vec!["cy", "guest-1"]);
        assert_eq!(rd.departed_seats.get("guest-1"), Some(&face));
        assert!(rd.seat_picks.contains_key("guest-1"), "the reveal shows the pick it pays: {:?}", rd.seat_picks);
        assert_eq!(e.scores().get("guest-1"), Some(&(points::CORRECT + points::FASTEST_BONUS)));
    }

    #[test]
    fn der76_spot_the_minority_votes_who_and_reveals_the_split() {
        let src = wyr_source(&[("ann", 1), ("bob", 0), ("cy", 0), ("dee", 0)]);
        let seats = [seat("bob"), seat("cy"), seat("eve")];
        let mut e = open_survey(&src, &seats);
        let p = open_prompt(&e);
        assert_eq!(p.kind, RoundKind::SpotTheMinority);
        assert_eq!(p.title, "Beach or snow?");
        assert_eq!(p.body.as_deref(), Some("1 person secretly picked “Snow”! Who was it?"));
        assert_eq!(p.choices.len(), SPOT_CHOICES);
        assert!(p.choices.iter().any(|c| c.member_id.as_deref() == Some("ann")));
        let public = serde_json::to_string(&e.public_snapshot()).unwrap();
        assert!(!public.contains("surveySplit") && !public.contains("It was"), "{public}");
        // Even with no sit-outs, the votes are private.
        assert!(e.public_snapshot().live_picks.is_none(), "no one can copy a guess");
        let ann = p.choices.iter().find(|c| c.member_id.as_deref() == Some("ann")).unwrap().id.clone();
        let wrong = p.choices.iter().find(|c| c.id != ann).unwrap().id.clone();
        assert_eq!(e.host_cues().correct_label.as_deref(), Some("ANN"));
        pick(&mut e, &seats[0], &ann);
        pick(&mut e, &seats[1], &wrong);
        pick(&mut e, &seats[2], &ann);
        next(&mut e, &src, &seats);
        let rd = reveal_data(&e);
        assert_eq!(rd.points.get("bob"), Some(&(points::CORRECT + points::FASTEST_BONUS)));
        assert_eq!(rd.points.get("eve"), Some(&points::CORRECT));
        assert!(!rd.points.contains_key("cy"));
        assert_eq!(rd.majority_choice_ids, vec![ann]);
        let split = rd.survey_split.unwrap();
        assert_eq!((split[0].label.as_str(), split[0].count, split[0].percent), ("Beach", 3, 75));
        assert_eq!((split[1].label.as_str(), split[1].count, split[1].percent), ("Snow", 1, 25));
        assert_eq!(split[1].members, vec![SplitMember { member_id: "ann".into(), name: "ANN".into() }]);
        assert_eq!(rd.note.as_deref(), Some("It was ANN!"));
        // Two in the minority: both are right answers.
        let src = wyr_source(&[("ann", 1), ("eve", 1), ("bob", 0), ("cy", 0), ("dee", 0)]);
        let e = open_survey(&src, &[]);
        let p = open_prompt(&e);
        assert_eq!(p.body.as_deref(), Some("2 people secretly picked “Snow”! Who was it?"));
        assert_eq!(e.host_cues().correct_label.map(|l| l.split(" & ").count()), Some(2));
    }

    #[test]
    fn der76_read_the_room_pays_the_majority_and_both_sides_on_a_tie() {
        // 3 vs 3: no minority of 1-2, a dead tie pays both sides.
        let src = wyr_source(&[("ann", 0), ("bob", 0), ("cy", 0), ("dee", 1), ("eve", 1), ("fay", 1)]);
        let seats = [seat("ann"), seat("bob")];
        let mut e = open_survey(&src, &seats);
        let p = open_prompt(&e);
        assert_eq!(p.kind, RoundKind::ReadTheRoom);
        assert_eq!(p.choices.iter().map(|c| c.label.as_str()).collect::<Vec<_>>(), ["Beach", "Snow"]);
        pick(&mut e, &seats[0], "c0");
        pick(&mut e, &seats[1], "c1");
        next(&mut e, &src, &seats);
        let rd = reveal_data(&e);
        assert_eq!(rd.points.get("ann"), Some(&points::MAJORITY));
        assert_eq!(rd.points.get("bob"), Some(&points::MAJORITY));
        assert_eq!(rd.note.as_deref(), Some("Dead even: the family split 50/50!"));
        let split = rd.survey_split.unwrap();
        assert_eq!((split[0].percent, split[1].percent, split[0].choice_id.as_deref()), (50, 50, Some("c0")));
        // 1 vs 1: two answers but no majority of 2+, so a bet, not a who-dunnit.
        let e = open_survey(&wyr_source(&[("ann", 0), ("bob", 1)]), &[]);
        assert_eq!(open_prompt(&e).kind, RoundKind::ReadTheRoom);
        // 4 vs 2 (3 is not a minority of 1-2... 2 is): Spot the Minority.
        let e = open_survey(&wyr_source(&[("ann", 0), ("bob", 0), ("cy", 0), ("dee", 0), ("eve", 1), ("fay", 1)]), &[]);
        assert_eq!(open_prompt(&e).kind, RoundKind::SpotTheMinority);
        // 1 vs 2: 67% / 33% always sum to 100.
        assert_eq!(split_percents(2, 1), (67, 33));
        assert_eq!(split_percents(1, 2), (33, 67));
    }

    /// Two secret minority pickers are two right answers, so
    /// the GM cues carry both ids and the live groups can flag both correct.
    #[test]
    fn der76_codex_gm_cues_carry_every_minority_choice() {
        let src = wyr_source(&[("ann", 1), ("eve", 1), ("bob", 0), ("cy", 0), ("dee", 0)]);
        let seats = [seat("bob"), seat("cy"), seat("fay")];
        let mut e = open_survey(&src, &seats);
        let p = open_prompt(&e);
        assert_eq!(p.kind, RoundKind::SpotTheMinority);
        let id_of = |m: &str| p.choices.iter().find(|c| c.member_id.as_deref() == Some(m)).unwrap().id.clone();
        let (ann, eve) = (id_of("ann"), id_of("eve"));
        let cues = e.host_cues();
        let want: BTreeSet<String> = [ann.clone(), eve.clone()].into();
        assert_eq!(cues.correct_choice_ids.iter().cloned().collect::<BTreeSet<_>>(), want);
        assert!(cues.correct_choice_id.as_ref().is_some_and(|c| want.contains(c)));
        let json = serde_json::to_value(&cues).unwrap();
        assert_eq!(json["correctChoiceIds"].as_array().map(Vec::len), Some(2));
        // Both live picks are right answers: both score at the reveal.
        let wrong = p.choices.iter().find(|c| c.id != ann && c.id != eve).unwrap().id.clone();
        pick(&mut e, &seats[0], &ann);
        pick(&mut e, &seats[1], &eve);
        pick(&mut e, &seats[2], &wrong);
        let live: BTreeSet<String> = e
            .host_cues()
            .live_answers
            .iter()
            .filter_map(|a| match &a.answer {
                AnswerView::Choice { choice_id } => Some(choice_id.clone()),
                _ => None,
            })
            .filter(|c| want.contains(c))
            .collect();
        assert_eq!(live, want, "both minority picks are live and accepted as correct");
        next(&mut e, &src, &seats);
        let rd = reveal_data(&e);
        assert!(rd.points.contains_key("bob") && rd.points.contains_key("cy") && !rd.points.contains_key("fay"));
        // A single-answer round keeps one id; a Read the Room bet carries none.
        let e = open_survey(&wyr_source(&[("ann", 0), ("bob", 0), ("cy", 1), ("dee", 1)]), &[]);
        assert!(e.host_cues().correct_choice_ids.is_empty());
        assert!(!serde_json::to_string(&e.host_cues()).unwrap().contains("correctChoiceIds"));
    }

    /// A 2–2 WYR split has no strict minority, so it is a
    /// Read the Room bet (both sides pay), never a Spot the Minority ballot.
    #[test]
    fn der76_codex_two_two_tie_is_read_the_room_and_pays_both_sides() {
        let src = wyr_source(&[("ann", 0), ("bob", 0), ("cy", 1), ("dee", 1)]);
        let seats = [seat("eve"), seat("fay")];
        let mut e = open_survey(&src, &seats);
        let p = open_prompt(&e);
        assert_eq!(p.kind, RoundKind::ReadTheRoom, "a 2-2 tie is no minority");
        assert_eq!(p.choices.iter().map(|c| c.label.as_str()).collect::<Vec<_>>(), ["Beach", "Snow"]);
        assert!(p.choices.iter().all(|c| c.member_id.is_none()), "a side bet, not a who-dunnit ballot");
        pick(&mut e, &seats[0], "c0");
        pick(&mut e, &seats[1], "c1");
        next(&mut e, &src, &seats);
        let rd = reveal_data(&e);
        assert_eq!(rd.majority_choice_ids, vec!["c0".to_string(), "c1".to_string()], "both choices win a tie");
        assert_eq!(rd.points.get("eve"), Some(&points::MAJORITY));
        assert_eq!(rd.points.get("fay"), Some(&points::MAJORITY));
        assert_eq!(rd.note.as_deref(), Some("Dead even: the family split 50/50!"));
        let split = rd.survey_split.unwrap();
        assert_eq!((split[0].count, split[1].count, split[0].percent, split[1].percent), (2, 2, 50, 50));
        // A strict 1-2 minority against 2 or more is still Spot the Minority; 1-1 and 2-2 never are.
        for (picks, kind) in [
            (&[("ann", 0), ("bob", 1)][..], RoundKind::ReadTheRoom),
            (&[("ann", 0), ("bob", 0), ("cy", 1), ("dee", 1)][..], RoundKind::ReadTheRoom),
            (&[("ann", 0), ("bob", 0), ("cy", 1)][..], RoundKind::SpotTheMinority),
            (&[("ann", 0), ("bob", 0), ("cy", 0), ("dee", 1), ("eve", 1)][..], RoundKind::SpotTheMinority),
        ] {
            assert_eq!(open_prompt(&open_survey(&wyr_source(picks), &[])).kind, kind, "{picks:?}");
        }
    }

    fn board(id: &str, author: Option<&str>) -> FeudBoard {
        FeudBoard {
            id: id.into(),
            prompt: format!("Name something {id}"),
            answers: [("Alpha", 40), ("Bravo", 30), ("Charlie", 20), ("Delta", 10)]
                .iter()
                .map(|(l, p)| FeudBoardAnswer { label: (*l).into(), points: *p })
                .collect(),
            source: crate::feud_boards::FeudBoardSource::Player,
            spice: None,
            author_member_id: author.map(Into::into),
            approved: true,
            updated_at: None,
        }
    }

    /// Act 3 with one Family Feud board, spread into the act.
    fn feud_board_source() -> DeckSource {
        DeckSource {
            members: members(),
            survey_questions: crate::survey::preset(SurveyPresetId::Unhinged),
            feud_boards: vec![board("b1", Some("dee"))],
            ..Default::default()
        }
    }

    fn feud_view(e: &ShowEngine) -> FeudBoardView {
        e.public_snapshot().view.quiz().and_then(|q| q.feud.clone()).expect("a Family Feud board")
    }

    // For the two- to four-player rep and scoring fixtures, this seed deals
    // Ann and Cy to Gold, Bob and Dee to Coral.
    const TEAM_FIXTURE_SEED: u64 = 66;

    fn to_board(src: &DeckSource, seats: &[SeatRef]) -> ShowEngine {
        to_board_seeded(src, seats, TEAM_FIXTURE_SEED)
    }

    fn to_board_seeded(src: &DeckSource, seats: &[SeatRef], seed: u64) -> ShowEngine {
        let mut e = ShowEngine::with_seed(seed);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, src, seats).unwrap();
        let at = e.host_cues().rounds.iter().position(|r| r.kind == RoundKind::FamilyFeud).expect("a board in Act 3");
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: at, expect_version: None }, src, seats).unwrap();
        assert_eq!(open_prompt(&e).kind, RoundKind::FamilyFeud);
        e
    }

    fn feud(e: &mut ShowEngine, cmd: ShowGmCommand, src: &DeckSource, seats: &[SeatRef]) -> Result<Outcome, ShowError> {
        gm(e, cmd, src, seats)
    }

    fn flip(t: usize) -> ShowGmCommand {
        ShowGmCommand::ShowFeudReveal { tile: t, expect_version: None }
    }

    const STRIKE: ShowGmCommand = ShowGmCommand::ShowFeudStrike { expect_version: None };

    fn starter(id: &str, text: &str, author: Option<&str>) -> crate::sentence_starters::SentenceStarter {
        crate::sentence_starters::SentenceStarter {
            id: id.into(),
            text: text.into(),
            source: crate::sentence_starters::StarterSource::Player,
            spice: None,
            author_member_id: author.map(Into::into),
            approved: true,
            updated_at: None,
        }
    }

    /// DER-110: Act 3 plays its phases in order (no phase comes back) and
    /// ends on Personal Jeopardy.
    fn in_phase_order(deck: &ShowDeck) -> bool {
        let r = &deck.hot_seat;
        r.windows(2).all(|w| w[0].hot_seat_phase() <= w[1].hot_seat_phase()) && r.last().map(|r| r.kind) == Some(RoundKind::PersonalJeopardy)
    }

    fn wyr_polls(n: usize) -> Vec<SurveyQuestion> {
        (0..n)
            .map(|i| SurveyQuestion { id: format!("w{i}"), kind: SurveyQuestionKind::Wyr, prompt: format!("Q{i}?"), choices: vec!["A".into(), "B".into(), "C".into()], allow_custom_answer: false })
            .collect()
    }

    fn imports(who_wrote: usize, survey_says: usize) -> FeudBank {
        let mut bank = feud_bank();
        let (ww, ss) = (bank.who_wrote_that[0].clone(), bank.survey_says[0].clone());
        bank.who_wrote_that = (0..who_wrote).map(|i| crate::feud::WhoWroteThatRound { id: format!("wwt-{i}"), quote: format!("Quote {i}"), ..ww.clone() }).collect();
        bank.survey_says = (0..survey_says).map(|i| crate::feud::SurveySaysRound { id: format!("ss-{i}"), prompt: format!("Name thing {i}"), ..ss.clone() }).collect();
        bank
    }

    #[test]
    fn der110_act3_plays_every_round_phase_by_phase_with_jeopardy_last() {
        let mut src = DeckSource {
            members: members(),
            survey_questions: wyr_polls(2),
            feud_boards: vec![board("b1", None), board("b2", None), board("b3", None), board("b4", None)],
            sentence_starters: vec![starter("s1", "My 2026 toxic trait was ____", Some("ann")), starter("s2", "Never trust a cousin who ____", None), starter("s3", "Grandma would faint if ____", None)],
            ..Default::default()
        };
        use RoundKind::{FamilyFeud as F, FinishSentence as S, PersonalJeopardy as J, Wyr as W};
        let kinds = |src: &DeckSource| ShowDeck::build(src, 1, 9).hot_seat.iter().map(|r| r.kind).collect::<Vec<_>>();
        // The full default deck: 2 polls, 3 starters, 4 boards, then Jeopardy = 10 rounds,
        // all Would You Rather, then Finish the Sentence, then Family Feud.
        assert_eq!(kinds(&src), [W, W, S, S, S, F, F, F, F, J]);
        let deck = ShowDeck::build(&src, 1, 9);
        let s1 = deck.hot_seat.iter().find(|r| r.title == "My 2026 toxic trait was ____").unwrap();
        assert_eq!(s1.note.as_deref(), Some("Submitted by ANN"));
        assert_eq!(deck.hot_seat.iter().filter(|r| r.kind == S).nth(1).unwrap().note, None, "a starter nobody on the roster pitched");
        // All twelve polls play.
        src.survey_questions = wyr_polls(12);
        let k = kinds(&src);
        assert_eq!(k.len(), 12 + 3 + 4 + 1);
        assert!(in_phase_order(&ShowDeck::build(&src, 1, 9)), "{k:?}");
        // Whatever the mix, no phase comes back.
        for polls in 0..=12 {
            for starters in 0..=3 {
                for boards in 0..=4 {
                    let src = DeckSource {
                        members: members(),
                        survey_questions: wyr_polls(polls),
                        feud_boards: (0..boards).map(|i| board(&format!("b{i}"), None)).collect(),
                        sentence_starters: src.sentence_starters.iter().take(starters).cloned().collect(),
                        ..Default::default()
                    };
                    let deck = ShowDeck::build(&src, 1, 9);
                    assert!(in_phase_order(&deck), "{polls}/{starters}/{boards}: {:?}", kinds(&src));
                    if polls > 0 {
                        assert_eq!(deck.hot_seat.len(), polls + starters + boards + 1);
                    }
                }
            }
        }
        // No starters: four boards still play, Jeopardy last.
        src.sentence_starters.clear();
        src.survey_questions = wyr_polls(2);
        assert_eq!(kinds(&src), [W, W, F, F, F, F, J]);
        // A short deck: whatever there is, Jeopardy still last.
        let src = DeckSource { survey_questions: vec![], feud_boards: vec![board("b1", None)], members: members(), ..Default::default() };
        let deck = ShowDeck::build(&src, 1, 9);
        assert_eq!(deck.hot_seat.iter().filter(|r| r.kind == RoundKind::FamilyFeud).count(), 1);
        assert_eq!(deck.hot_seat.last().map(|r| r.kind), Some(RoundKind::PersonalJeopardy));
        // An unplayable stored board (2 answers) is skipped.
        let mut junk = board("j", None);
        junk.answers.truncate(2);
        let src = DeckSource { feud_boards: vec![junk], members: members(), ..Default::default() };
        assert!(ShowDeck::build(&src, 1, 9).hot_seat.iter().all(|r| r.kind != RoundKind::FamilyFeud));
    }

    /// DER-110: the TV opens each phase with a title card (`phaseOpens` on
    /// its first round only), and the GM's round list names every round's phase.
    #[test]
    fn der110_each_phase_opens_once_and_the_gm_list_names_it() {
        let src = DeckSource {
            members: members(),
            survey_questions: wyr_polls(2),
            feud_boards: vec![board("b1", None), board("b2", None)],
            sentence_starters: vec![starter("s1", "Never trust a cousin who ____", None)],
            ..Default::default()
        };
        let mut e = ShowEngine::with_seed(3);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &[]).unwrap();
        let outline: Vec<Option<HotSeatPhase>> = e.host_cues().rounds.iter().map(|r| r.phase).collect();
        use HotSeatPhase::{FamilyFeud as F, FinishSentence as S, PersonalJeopardy as J, WouldYouRather as W};
        assert_eq!(outline, [Some(W), Some(W), Some(S), Some(F), Some(F), Some(J)]);
        let mut opened = Vec::new();
        for (index, phase) in outline.iter().enumerate() {
            gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: index, expect_version: None }, &src, &[]).unwrap();
            let p = open_prompt(&e);
            assert_eq!(p.phase, *phase);
            if p.phase_opens {
                opened.push(p.phase.unwrap());
            }
        }
        assert_eq!(opened, [W, S, F, J], "one title card per phase, in order");
        let text = serde_json::to_string(&e.public_snapshot()).unwrap();
        assert!(text.contains("\"phase\":\"personal_jeopardy\""), "{text}");
        // Acts 1 and 2 carry no phase.
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &rich_source(), &[]).unwrap();
        next(&mut e, &rich_source(), &[]);
        assert_eq!((open_prompt(&e).phase, open_prompt(&e).phase_opens), (None, false));
        assert!(e.host_cues().rounds.iter().all(|r| r.phase.is_none()));
    }

    /// PR #173 review: the title card follows the round played before, not
    /// the deck's neighbour, so a GM jump across phases still shows it.
    #[test]
    fn der110_the_title_card_follows_the_round_played_before() {
        let src = DeckSource {
            members: members(),
            survey_questions: wyr_polls(2),
            feud_boards: vec![board("b1", None), board("b2", None)],
            sentence_starters: vec![starter("s1", "Never trust a cousin who ____", None)],
            ..Default::default()
        };
        let mut e = ShowEngine::with_seed(3);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &[]).unwrap();
        // [W, W, S, F, F, J]
        let mut opens = |at: usize| {
            gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: at, expect_version: None }, &src, &[]).unwrap();
            open_prompt(&e).phase_opens
        };
        assert!(opens(0), "the act's first round");
        assert!(opens(4), "Would You Rather -> the second Feud board");
        assert!(!opens(4), "a replay, same phase");
        assert!(!opens(3), "back a board, same phase");
        assert!(opens(1), "back to the second Would You Rather");
        assert!(!opens(0));
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act1Receipts }, &rich_source(), &[]).unwrap();
        next(&mut e, &rich_source(), &[]);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &[]).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: 1, expect_version: None }, &src, &[]).unwrap();
        assert!(open_prompt(&e).phase_opens, "coming back from another act");
    }

    #[test]
    fn deck_keeps_every_import_pool() {
        let mut questions = Vec::new();
        let mut answers = Vec::new();
        for i in 0..8 {
            let id = format!("forms-ml-{i}");
            questions.push(SurveyQuestion { id: id.clone(), kind: SurveyQuestionKind::MostLikely, prompt: format!("Most likely to {i}?"), choices: vec![], allow_custom_answer: false });
            answers.extend([ml_answer(&id, "ann", "dee"), ml_answer(&id, "bob", "dee"), ml_answer(&id, "cy", "bob")]);
        }
        let src = DeckSource { members: members(), survey_questions: questions, survey_answers: answers, feud: imports(0, 8), ..Default::default() };
        let deck = ShowDeck::build(&src, 1, 9);
        assert_eq!(deck.hot_seat.len(), 8 + 8 + 1);
        assert!(deck.act3_capped.is_empty());
        let src = DeckSource { members: members(), feud: imports(6, 6), ..Default::default() };
        let deck = ShowDeck::build(&src, 1, 9);
        assert_eq!(deck.hot_seat.len(), 6 + 6 + 1);
        assert!(deck.act3_capped.is_empty());
        let src = DeckSource { members: members(), feud: imports(1, 2), ..Default::default() };
        assert!(ShowDeck::build(&src, 1, 9).act3_capped.is_empty());
    }

    #[test]
    fn deck_keeps_all_most_likely_verdicts() {
        let polls = |n: usize| -> (Vec<SurveyQuestion>, Vec<SurveyAnswer>) {
            let qs = (0..n)
                .map(|i| SurveyQuestion { id: format!("forms-ml-{i:016x}"), kind: SurveyQuestionKind::MostLikely, prompt: format!("Most likely to {i}?"), choices: vec![], allow_custom_answer: false })
                .collect();
            let answers = (0..n).flat_map(|i| [ml_answer(&format!("forms-ml-{i:016x}"), "ann", "dee"), ml_answer(&format!("forms-ml-{i:016x}"), "bob", "dee")]).collect();
            (qs, answers)
        };
        let (survey_questions, survey_answers) = polls(16);
        let src = DeckSource { members: members(), survey_questions, survey_answers, feud: imports(0, 8), ..Default::default() };
        let deck = ShowDeck::build(&src, 1, 9);
        let live = deck.hot_seat.iter().filter(|r| r.kind == RoundKind::MostLikely).count();
        assert_eq!(live, 16);
        assert!(deck.act3_capped.is_empty());
        let (survey_questions, survey_answers) = polls(3);
        let src = DeckSource { members: members(), survey_questions, survey_answers, feud: imports(0, 8), ..Default::default() };
        assert!(ShowDeck::build(&src, 1, 9).act3_capped.is_empty());
    }

    #[test]
    fn five_answered_most_likely_questions_play_five_boards() {
        let mut survey_questions = Vec::new();
        let mut survey_answers = Vec::new();
        for i in 0..5 {
            let id = format!("forms-ml-{i:016x}");
            survey_questions.push(SurveyQuestion { id: id.clone(), kind: SurveyQuestionKind::MostLikely, prompt: format!("Most likely to {i}?"), choices: vec![], allow_custom_answer: false });
            survey_answers.extend([ml_answer(&id, "ann", "dee"), ml_answer(&id, "bob", "dee"), ml_answer(&id, "cy", "bob")]);
        }
        let src = DeckSource { members: members(), survey_questions, survey_answers, ..Default::default() };
        let deck = ShowDeck::build(&src, 1, 9);
        let boards = deck.hot_seat.iter().filter(|r| r.kind == RoundKind::FamilyFeud).count();
        assert_eq!(boards, 5);
        assert!(deck.act3_capped.is_empty());
        assert_eq!(deck.hot_seat.last().map(|r| r.kind), Some(RoundKind::PersonalJeopardy), "Jeopardy still closes Act 3");
        let phases: Vec<_> = deck.hot_seat.iter().map(ChoiceRound::hot_seat_phase).collect();
        assert!(phases.windows(2).all(|w| w[0] <= w[1]), "phase order unchanged: {phases:?}");
    }

    #[test]
    fn local_and_imported_most_likely_questions_all_play() {
        let q = |id: &str| SurveyQuestion { id: id.into(), kind: SurveyQuestionKind::MostLikely, prompt: format!("Most likely to {id}?"), choices: vec![], allow_custom_answer: false };
        let answered = |id: &str| [ml_answer(id, "ann", "dee"), ml_answer(id, "bob", "dee"), ml_answer(id, "cy", "bob")];
        let csv = |i: u64| format!("forms-ml-{i:016x}");
        // Two local answered boards first, then
        // three CSV answered, one local unanswered and one CSV unanswered.
        let ids = ["local-ml-a".to_string(), "local-ml-b".to_string(), csv(1), csv(2), csv(3), "local-ml-open".to_string(), csv(4)];
        let survey_questions = ids.iter().map(|id| q(id)).collect();
        let survey_answers = ids[..5].iter().flat_map(|id| answered(id)).collect();
        let src = DeckSource { members: members(), survey_questions, survey_answers, ..Default::default() };
        let deck = ShowDeck::build(&src, 1, 9);
        let boards = deck.hot_seat.iter().filter(|r| r.kind == RoundKind::FamilyFeud).count();
        assert_eq!(boards, 5);
        assert_eq!(deck.hot_seat.iter().filter(|r| r.kind == RoundKind::MostLikely).count(), 2);
        assert!(deck.act3_capped.is_empty());
        assert!(deck.hot_seat.iter().all(|r| !r.id.starts_with(crate::forms_csv::MOST_LIKELY_ID_PREFIX)), "import ids are renumbered");
    }

    #[test]
    fn der79_every_enabled_import_plays_alongside_classics_starters_and_boards() {
        use RoundKind::{PersonalJeopardy as J, SurveySays as SS, WhoWroteThat as WW};
        let mut src = DeckSource {
            members: members(),
            survey_questions: wyr_polls(2),
            feud: imports(1, 4),
            feud_boards: vec![board("b1", None), board("b2", None), board("b3", None)],
            sentence_starters: vec![starter("s1", "My 2026 toxic trait was ____", None), starter("s2", "Never trust a cousin who ____", None)],
            ..Default::default()
        };
        let kinds = |src: &DeckSource| ShowDeck::build(src, 1, 9).hot_seat.iter().map(|r| r.kind).collect::<Vec<_>>();
        let count = |k: &[RoundKind], want: RoundKind| k.iter().filter(|x| **x == want).count();
        let k = kinds(&src);
        assert_eq!((count(&k, WW), count(&k, SS), count(&k, RoundKind::Wyr)), (1, 4, 2), "every import and classic plays: {k:?}");
        assert_eq!(k.len(), 1 + 4 + 2 + 2 + 3 + 1);
        assert!(in_phase_order(&ShowDeck::build(&src, 1, 9)), "{k:?}");
        assert_eq!(k.last(), Some(&J));
        // Only Survey Says! imports, no classics: all of them.
        src.survey_questions.clear();
        src.feud = imports(0, 5);
        assert_eq!(count(&kinds(&src), SS), 5);
        src.feud = imports(10, 10);
        let k = kinds(&src);
        assert_eq!((count(&k, WW), count(&k, SS)), (10, 10));
        src.survey_questions = wyr_polls(20);
        let k = kinds(&src);
        assert_eq!(count(&k, RoundKind::Wyr), 20);
        assert_eq!((count(&k, WW), count(&k, SS)), (10, 10));
        assert!(in_phase_order(&ShowDeck::build(&src, 1, 9)), "{k:?}");
        // An imported Most Likely To the family answered plays even behind 20 classics
        src.survey_questions.push(SurveyQuestion { id: "forms-ml-1".into(), kind: SurveyQuestionKind::MostLikely, prompt: "Most likely to nap?".into(), choices: vec![], allow_custom_answer: false });
        src.survey_answers = vec![ml_answer("forms-ml-1", "ann", "dee"), ml_answer("forms-ml-1", "bob", "dee"), ml_answer("forms-ml-1", "cy", "bob")];
        let deck = ShowDeck::build(&src, 1, 9);
        let ml = deck.hot_seat.iter().filter(|r| matches!(r.key, AnswerKey::Board { most_likely: true, .. })).count();
        let k: Vec<RoundKind> = deck.hot_seat.iter().map(|r| r.kind).collect();
        assert_eq!(ml, 1, "the imported Most Likely To plays: {k:?}");
        assert_eq!(count(&k, RoundKind::Wyr) + ml + count(&k, WW) + count(&k, SS), 41);
        assert!(in_phase_order(&deck), "{k:?}");
    }

    #[test]
    fn der76_boards_play_together_after_the_polls() {
        // DER-77: 12 live polls (the Unhinged preset's Wild Scenarios no longer play).
        let polls = (0..12)
            .map(|i| SurveyQuestion { id: format!("w{i}"), kind: SurveyQuestionKind::Wyr, prompt: format!("Q{i}?"), choices: vec!["A".into(), "B".into(), "C".into()], allow_custom_answer: false })
            .collect();
        let src = DeckSource {
            members: members(),
            survey_questions: polls,
            feud_boards: vec![board("b1", None), board("b2", None), board("b3", None), board("b4", None)],
            ..Default::default()
        };
        let deck = ShowDeck::build(&src, 1, 9);
        let at: Vec<usize> = deck.hot_seat.iter().enumerate().filter(|(_, r)| r.kind == RoundKind::FamilyFeud).map(|(i, _)| i).collect();
        assert_eq!(at, [12, 13, 14, 15], "all four boards follow twelve polls");
        assert_eq!(deck.hot_seat.last().map(|r| r.kind), Some(RoundKind::PersonalJeopardy), "Jeopardy still closes the act");
        // A short deck: boards go to the end.
        let src = DeckSource { survey_questions: vec![], feud_boards: vec![board("b1", None)], members: members(), ..Default::default() };
        let deck = ShowDeck::build(&src, 1, 9);
        assert_eq!(deck.hot_seat.iter().filter(|r| r.kind == RoundKind::FamilyFeud).count(), 1);
        // An unplayable stored board (2 answers) is skipped.
        let mut junk = board("j", None);
        junk.answers.truncate(2);
        let src = DeckSource { feud_boards: vec![junk], members: members(), ..Default::default() };
        assert!(ShowDeck::build(&src, 1, 9).hot_seat.iter().all(|r| r.kind != RoundKind::FamilyFeud));
    }

    #[test]
    fn der76_feud_board_faceoff_strikes_and_steal() {
        let src = feud_board_source();
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = to_board(&src, &seats);
        let v = feud_view(&e);
        assert_eq!(v.stage, FeudStage::Faceoff);
        assert_eq!(v.teams, FeudTeams { gold: vec!["ann".into(), "cy".into()], coral: vec!["bob".into(), "dee".into()] });
        assert_eq!(v.author_seat_id.as_deref(), Some("dee"));
        assert_eq!(v.tiles.len(), 4);
        let public = serde_json::to_string(&e.public_snapshot()).unwrap();
        assert!(!public.contains("Alpha") && !public.contains("Delta"), "unflipped answers leak: {public}");
        let s = e.public_snapshot();
        assert!(s.round_timer.is_none() && s.live_picks.is_none(), "a board is host-paced with no live picks");
        assert_eq!(e.host_cues().feud_board.unwrap().answers[0].label, "Alpha");
        // Flipping before anyone has control is refused.
        assert!(feud(&mut e, flip(0), &src, &seats).is_err());
        // The author is locked out; a stale round is refused; buzzes never bump the version.
        let rid = round_id(&e);
        let v0 = e.version();
        assert_eq!(e.feud_buzz(&seats[3], &rid, &ctx(&seats)), Err(ShowError::AuthorLocked));
        assert_eq!(e.feud_buzz(&seats[1], "nope", &ctx(&seats)), Err(ShowError::StaleRound));
        assert_eq!(e.feud_buzz(&seats[1], &rid, &ctx(&seats)), Ok(Outcome::Changed));
        assert_eq!(e.feud_buzz(&seats[0], &rid, &ctx(&seats)), Ok(Outcome::Unchanged), "second buzz is too slow");
        assert_eq!(e.version(), v0);
        let v = feud_view(&e);
        assert_eq!((v.stage, v.control_team, v.buzzed_seat_id.as_deref()), (FeudStage::Playing, Some(FeudTeam::Coral), Some("bob")));
        // Coral flips #2 (30) then strikes out; Gold steals with #1 (40): bank 70.
        feud(&mut e, flip(1), &src, &seats).unwrap();
        assert_eq!(feud(&mut e, flip(1), &src, &seats).unwrap(), Outcome::Unchanged, "a flipped tile stays flipped");
        assert_eq!(feud_view(&e).round_bank, 30);
        for _ in 0..3 {
            feud(&mut e, STRIKE.clone(), &src, &seats).unwrap();
        }
        assert_eq!((feud_view(&e).stage, feud_view(&e).strikes), (FeudStage::Steal, 3));
        assert!(feud(&mut e, ShowGmCommand::ShowFeudSetControl { team: FeudTeam::Gold, expect_version: None }, &src, &seats).is_err());
        feud(&mut e, flip(0), &src, &seats).unwrap();
        let v = feud_view(&e);
        assert_eq!((v.stage, v.winner_team, v.round_bank), (FeudStage::Resolved, Some(FeudTeam::Gold), 70));
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Reveal);
        let rd = reveal_data(&e);
        let each = 70 * FEUD_POINT_SCALE;
        assert_eq!(rd.points, [("ann".to_string(), each), ("cy".to_string(), each)].into());
        assert_eq!(e.scores().get("ann"), Some(&each));
        assert_eq!(v.team_scores, FeudTeamScores { gold: 70, coral: 0 });
        assert!(e.public_snapshot().advance_timer.is_none(), "a board never auto-advances");
        // Reveal Remaining flips the rest without moving the bank or the scores.
        feud(&mut e, ShowGmCommand::ShowFeudRevealAll { expect_version: None }, &src, &seats).unwrap();
        let v = feud_view(&e);
        assert!(v.tiles.iter().all(|t| t.revealed && t.label.is_some()));
        assert_eq!((v.round_bank, e.scores().get("ann")), (70, Some(&each)));
        next(&mut e, &src, &seats);
        assert_ne!(open_prompt(&e).kind, RoundKind::FamilyFeud);
    }

    #[test]
    fn der76_feud_board_clear_steal_missed_and_forced_resolve() {
        let src = feud_board_source();
        let seats = [seat("ann"), seat("bob")];
        // Clearing the board: the control team wins it all.
        let mut e = to_board(&src, &seats);
        feud(&mut e, ShowGmCommand::ShowFeudSetControl { team: FeudTeam::Gold, expect_version: None }, &src, &seats).unwrap();
        for t in 0..4 {
            feud(&mut e, flip(t), &src, &seats).unwrap();
        }
        assert_eq!(feud_view(&e).winner_team, Some(FeudTeam::Gold));
        assert_eq!(reveal_data(&e).points.get("ann"), Some(&(100 * FEUD_POINT_SCALE)));
        // Steal missed: the control team keeps its bank.
        let mut e = to_board(&src, &seats);
        let rid = round_id(&e);
        e.feud_buzz(&seats[1], &rid, &ctx(&seats)).unwrap();
        feud(&mut e, flip(3), &src, &seats).unwrap();
        for _ in 0..4 {
            feud(&mut e, STRIKE.clone(), &src, &seats).unwrap();
        }
        let v = feud_view(&e);
        assert_eq!((v.winner_team, v.steal_missed), (Some(FeudTeam::Coral), true));
        assert_eq!(reveal_data(&e).points.get("bob"), Some(&(10 * FEUD_POINT_SCALE)));
        // GM Next on an unfinished board: control keeps what it banked; nobody banked = no points.
        let mut e = to_board(&src, &seats);
        next(&mut e, &src, &seats);
        let rd = reveal_data(&e);
        assert!(rd.points.is_empty() && feud_view(&e).winner_team.is_none());
        assert_eq!(rd.note.as_deref(), Some("Nobody banked this board"));
        // Re-open the buzzer: back to the faceoff, strikes cleared, flips kept.
        let mut e = to_board(&src, &seats);
        let rid = round_id(&e);
        e.feud_buzz(&seats[0], &rid, &ctx(&seats)).unwrap();
        feud(&mut e, flip(2), &src, &seats).unwrap();
        feud(&mut e, STRIKE.clone(), &src, &seats).unwrap();
        feud(&mut e, ShowGmCommand::ShowFeudReopenBuzz { expect_version: None }, &src, &seats).unwrap();
        let v = feud_view(&e);
        assert_eq!((v.stage, v.strikes, v.control_team, v.round_bank), (FeudStage::Faceoff, 0, None, 20));
        assert!(feud(&mut e, ShowGmCommand::ShowFeudRevealAll { expect_version: None }, &src, &seats).is_err(), "only after it resolves");
    }

    #[test]
    fn der221_feud_initial_deal_varies_by_run_and_preserves_seats_until_shuffle() {
        let src = feud_board_source();
        let seats = d112_seats(8);
        let initial = &seats[..7];
        let mut splits = BTreeSet::new();
        for seed in 1..=8 {
            let mut e = to_board_seeded(&src, initial, seed);
            let mut teams = feud_view(&e).teams;
            assert_eq!((teams.gold.len(), teams.coral.len()), (4, 3));
            assert_eq!(teams, feud_view(&to_board_seeded(&src, initial, seed)).teams);
            splits.insert(teams.gold.clone());

            assert_eq!(e.seats_changed(&ctx(&seats)), Outcome::Changed);
            teams.coral.push(seats[7].id.clone());
            assert_eq!(feud_view(&e).teams, teams, "only the newcomer joins Coral");
        }
        assert!(splits.len() > 2, "expected more than alternating join order, got {splits:?}");

        let mut e = to_board_seeded(&src, &seats, 1);
        let before = feud_view(&e).teams;
        feud(&mut e, SHUFFLE, &src, &seats).unwrap();
        assert_ne!(feud_view(&e).teams, before, "the first GM shuffle uses a fresh deal");
    }

    #[test]
    fn der76_feud_teams_deal_late_joiners_and_shuffle_deterministically() {
        let src = feud_board_source();
        let seats = [seat("ann"), seat("bob"), seat("cy")];
        let mut e = to_board(&src, &seats);
        let more = [seat("ann"), seat("bob"), seat("cy"), seat("dee"), seat("eve")];
        assert_eq!(e.seats_changed(&ctx(&more)), Outcome::Changed);
        let t = feud_view(&e).teams;
        assert_eq!((t.gold.len(), t.coral.len()), (3, 2));
        let shuffled_teams = || {
            let mut e = to_board(&src, &more);
            feud(&mut e, ShowGmCommand::ShowFeudShuffleTeams { expect_version: None }, &src, &more).unwrap();
            feud_view(&e).teams
        };
        let t = shuffled_teams();
        assert_eq!(t, shuffled_teams(), "seeded by the run, so reproducible");
        assert_eq!(t.gold.len() + t.coral.len(), 5);
        // A guest who leaves for good drops off their team.
        assert_eq!(e.forget_seat("eve"), Outcome::Changed);
        assert!(!feud_view(&e).teams.coral.contains(&"eve".to_string()) && !feud_view(&e).teams.gold.contains(&"eve".to_string()));
        // Shuffle is refused off a board.
        let mut e = ShowEngine::with_seed(3);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        assert_eq!(feud(&mut e, ShowGmCommand::ShowFeudShuffleTeams { expect_version: None }, &src, &seats), Err(ShowError::WrongStep));
        assert_eq!(e.feud_buzz(&seats[0], "x", &ctx(&seats)), Err(ShowError::WrongStep));
    }

    /// A hand-edited board with oversized points is skipped
    /// when the deck is built (the slot plays a classic round instead), and
    /// bank math saturates rather than overflowing.
    #[test]
    fn der76_codex_oversized_hand_edited_board_never_enters_the_show() {
        let mut huge = board("huge", Some("dee"));
        for a in &mut huge.answers {
            a.points = u32::MAX;
        }
        let src = DeckSource { feud_boards: vec![huge], ..feud_board_source() };
        let seats = [seat("ann"), seat("bob")];
        let mut e = ShowEngine::with_seed(3);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        for _ in 0..30 {
            if e.public_snapshot().view.phase() != ShowPhase::Act3HotSeat {
                break;
            }
            if let Some(q) = e.public_snapshot().view.quiz() {
                assert!(q.feud.is_none(), "an oversized board reached the show");
                assert!(q.prompt.as_ref().is_none_or(|p| p.kind != RoundKind::FamilyFeud));
            }
            next(&mut e, &src, &seats);
        }
        // The same board at a legal 40/30/20/10 plays as the 3rd round.
        let e = to_board(&feud_board_source(), &seats);
        assert_eq!(feud_view(&e).tiles.len(), 4);
    }

    /// Teams shuffle only at the Face-off. Once a team has
    /// control (playing), a steal is on, or the board resolved, a shuffle
    /// would move seats that earned the bank in play, so it is refused and the
    /// teams stay put.
    #[test]
    fn der76_codex_feud_shuffle_only_during_faceoff() {
        let src = feud_board_source();
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee"), seat("eve")];
        let shuffle = ShowGmCommand::ShowFeudShuffleTeams { expect_version: None };
        let refused = Err(ShowError::InvalidInput("Teams shuffle only during the Face-off"));
        // Face-off: the shuffle deals new teams.
        let mut e = to_board(&src, &seats);
        assert_eq!(feud_view(&e).stage, FeudStage::Faceoff);
        let before = e.version();
        feud(&mut e, shuffle.clone(), &src, &seats).unwrap();
        assert!(e.version() > before, "a Face-off shuffle is a real change");
        // Playing: a rep's buzz gives their team control and a flip banks points.
        let rid = round_id(&e);
        let rep = feud_view(&e).faceoff_gold_seat_id.expect("the shuffled Gold team has a rep");
        e.feud_buzz(&seat(&rep), &rid, &ctx(&seats)).unwrap();
        feud(&mut e, flip(0), &src, &seats).unwrap();
        let v = feud_view(&e);
        assert_eq!((v.stage, v.round_bank), (FeudStage::Playing, 40));
        let (teams, version) = (v.teams.clone(), e.version());
        assert_eq!(feud(&mut e, shuffle.clone(), &src, &seats), refused);
        assert_eq!((feud_view(&e).teams, e.version()), (teams.clone(), version), "playing: nobody moves");
        // Steal: three strikes hand the other team one guess.
        for _ in 0..3 {
            feud(&mut e, STRIKE.clone(), &src, &seats).unwrap();
        }
        assert_eq!(feud_view(&e).stage, FeudStage::Steal);
        let version = e.version();
        assert_eq!(feud(&mut e, shuffle.clone(), &src, &seats), refused);
        assert_eq!((feud_view(&e).teams, e.version()), (teams.clone(), version), "steal: nobody moves");
        // Resolved: the steal misses, the control team keeps the bank.
        feud(&mut e, STRIKE.clone(), &src, &seats).unwrap();
        assert_eq!(feud_view(&e).stage, FeudStage::Resolved);
        assert_eq!(feud(&mut e, shuffle, &src, &seats), refused);
        assert_eq!(feud_view(&e).teams, teams, "resolved: nobody moves");
    }

    /// The deck plays the board as `validate_board`
    /// normalized it. `"A" + 59 spaces + "B"` validates as `"A B"`; the raw
    /// string truncated to 60 chars would have collided with `"A"`.
    #[test]
    fn der76_codex_feud_deck_uses_normalized_answers() {
        let mut b = board("b1", None);
        b.prompt = "  Name
something  ".into();
        b.answers = [(format!("A{}B", " ".repeat(59)), 50), ("A".to_string(), 30), ("C".to_string(), 20)]
            .into_iter()
            .map(|(label, points)| FeudBoardAnswer { label, points })
            .collect();
        let src = DeckSource { feud_boards: vec![b], ..feud_board_source() };
        let seats = [seat("ann"), seat("bob")];
        let mut e = to_board(&src, &seats);
        assert_eq!(open_prompt(&e).title, "Name something");
        feud(&mut e, ShowGmCommand::ShowFeudSetControl { team: FeudTeam::Gold, expect_version: None }, &src, &seats).unwrap();
        feud(&mut e, flip(0), &src, &seats).unwrap();
        feud(&mut e, flip(1), &src, &seats).unwrap();
        let labels: Vec<Option<String>> = feud_view(&e).tiles.iter().map(|t| t.label.clone()).collect();
        assert_eq!(labels, vec![Some("A B".into()), Some("A".into()), None]);
    }

    /// Re-opening the buzzer returns to the Face-off but
    /// keeps the bank, so a shuffle there is still refused.
    #[test]
    fn der76_codex_feud_shuffle_refused_after_reopen_with_bank() {
        let src = feud_board_source();
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let shuffle = ShowGmCommand::ShowFeudShuffleTeams { expect_version: None };
        let mut e = to_board(&src, &seats);
        let rid = round_id(&e);
        e.feud_buzz(&seats[0], &rid, &ctx(&seats)).unwrap();
        feud(&mut e, flip(0), &src, &seats).unwrap();
        feud(&mut e, ShowGmCommand::ShowFeudReopenBuzz { expect_version: None }, &src, &seats).unwrap();
        let v = feud_view(&e);
        assert_eq!((v.stage, v.round_bank), (FeudStage::Faceoff, 40));
        let (teams, version) = (v.teams.clone(), e.version());
        assert_eq!(feud(&mut e, shuffle, &src, &seats), Err(ShowError::InvalidInput("Teams shuffle only during the Face-off")));
        assert_eq!((feud_view(&e).teams, e.version()), (teams, version), "reopened with a bank: nobody moves");
    }

    #[test]
    fn der76_feud_replay_pays_once_and_wire_names_are_stable() {
        let src = feud_board_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = to_board(&src, &seats);
        feud(&mut e, ShowGmCommand::ShowFeudSetControl { team: FeudTeam::Coral, expect_version: None }, &src, &seats).unwrap();
        feud(&mut e, flip(0), &src, &seats).unwrap();
        next(&mut e, &src, &seats);
        assert_eq!(e.scores().get("bob"), Some(&(40 * FEUD_POINT_SCALE)));
        // Jump back to the board: a v2 visit that pays nothing.
        let at = e.host_cues().rounds.iter().position(|r| r.kind == RoundKind::FamilyFeud).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: at, expect_version: None }, &src, &seats).unwrap();
        assert!(round_id(&e).ends_with("#v2"));
        feud(&mut e, ShowGmCommand::ShowFeudSetControl { team: FeudTeam::Coral, expect_version: None }, &src, &seats).unwrap();
        feud(&mut e, flip(0), &src, &seats).unwrap();
        next(&mut e, &src, &seats);
        assert!(reveal_data(&e).already_scored);
        assert_eq!(e.scores().get("bob"), Some(&(40 * FEUD_POINT_SCALE)));
        assert_eq!(feud_view(&e).team_scores.coral, 40);
        for (k, w) in [(RoundKind::ReadTheRoom, "read_the_room"), (RoundKind::SpotTheMinority, "spot_the_minority"), (RoundKind::FamilyFeud, "family_feud")] {
            assert_eq!(serde_json::to_value(k).unwrap(), w);
        }
        let cmd: ShowGmCommand = serde_json::from_value(json!({"type": "show-feud-reveal", "tile": 2, "expectVersion": 4})).unwrap();
        assert!(matches!(cmd, ShowGmCommand::ShowFeudReveal { tile: 2, expect_version: Some(4) }));
        let cmd: ShowGmCommand = serde_json::from_value(json!({"type": "show-feud-set-control", "team": "coral"})).unwrap();
        assert!(matches!(cmd, ShowGmCommand::ShowFeudSetControl { team: FeudTeam::Coral, .. }));
        let buzz: ShowRoomCommand = serde_json::from_value(json!({"type": "show-feud-buzz", "roundId": "r1-a3-2"})).unwrap();
        assert!(matches!(buzz, ShowRoomCommand::ShowFeudBuzz { .. }));
        assert_eq!(ShowError::AuthorLocked.code(), "author_locked");
        let v = serde_json::to_value(feud_view(&e)).unwrap();
        for key in ["stage", "tiles", "strikes", "roundBank", "teams", "teamScores", "authorSeatId", "controlTeam", "winnerTeam"] {
            assert!(v.get(key).is_some(), "missing {key}: {v}");
        }
    }

    // -----------------------------------------------------------------------
    // DER-77: Most Likely To boards, rotating buzzer reps, Personal Jeopardy
    // -----------------------------------------------------------------------

    /// GM Next until an open round matches `want` (at most 80 clicks).
    fn advance_to(e: &mut ShowEngine, src: &DeckSource, seats: &[SeatRef], want: impl Fn(&ShowPrompt) -> bool) {
        for _ in 0..80 {
            next(e, src, seats);
            let s = e.public_snapshot();
            if s.view.step().is_open() && s.view.quiz().and_then(|q| q.prompt.as_ref()).is_some_and(&want) {
                return;
            }
        }
        panic!("never reached the wanted round");
    }

    fn ml_answer(q: &str, voter: &str, target: &str) -> SurveyAnswer {
        SurveyAnswer {
            question_id: q.into(),
            member_id: voter.into(),
            member_name: voter.to_uppercase(),
            selected_choice: None,
            custom_answer: None,
            target_member_id: Some(target.into()),
            note: None,
            updated_at: "x".into(),
        }
    }

    #[test]
    fn der77_board_points_share_100_by_largest_remainder() {
        for counts in [vec![1, 1, 1], vec![2, 1], vec![5, 3, 1], vec![500, 1, 1], vec![7, 7]] {
            let p = board_points(&counts);
            assert_eq!(p.iter().sum::<u32>(), 100, "{counts:?} -> {p:?}");
            assert!(p.iter().all(|x| *x >= 1), "{counts:?} -> {p:?}");
            assert!(p.windows(2).all(|w| w[0] >= w[1]), "{counts:?} -> {p:?} keeps the vote order");
        }
        assert_eq!(board_points(&[1, 1, 1]), vec![34, 33, 33]);
        assert_eq!(board_points(&[2, 1]), vec![67, 33]);
        assert_eq!(board_points(&[5, 3, 1]), vec![56, 33, 11]);
    }

    #[test]
    fn der77_most_likely_survey_plays_as_a_top_three_feud_board() {
        let mut src = feud_source();
        src.feud = FeudBank::default();
        src.survey_questions = vec![
            SurveyQuestion { id: "ml".into(), kind: SurveyQuestionKind::MostLikely, prompt: "Most likely to nap?".into(), choices: vec![], allow_custom_answer: false },
            SurveyQuestion { id: "solo".into(), kind: SurveyQuestionKind::MostLikely, prompt: "Most likely to cry?".into(), choices: vec![], allow_custom_answer: false },
        ];
        src.survey_answers = vec![
            ml_answer("ml", "ann", "dee"),
            ml_answer("ml", "bob", "dee"),
            ml_answer("ml", "cy", "bob"),
            ml_answer("ml", "dee", "cy"),
            ml_answer("ml", "dee", "ann"), // A ballot naming a second person counts for both
            ml_answer("ml", "dee", "cy"),  // ...but never twice for the same person
            ml_answer("ml", "eve", "zed"), // strangers never count
            ml_answer("solo", "ann", "bob"),
            ml_answer("solo", "cy", "bob"),
        ];
        let deck = ShowDeck::build(&src, 1, 7);
        let kinds: Vec<RoundKind> = deck.hot_seat.iter().map(|r| r.kind).collect();
        assert_eq!(kinds, [RoundKind::MostLikely, RoundKind::FamilyFeud, RoundKind::PersonalJeopardy], "only one name: the classic live vote");
        let AnswerKey::Board { answers, author, most_likely } = &deck.hot_seat[1].key else { panic!("a board") };
        assert!(*most_likely && author.is_none());
        let board: Vec<(&str, u32)> = answers.iter().map(|a| (a.label.as_str(), a.points)).collect();
        assert_eq!(board, [("DEE", 50), ("ANN", 25), ("BOB", 25)]);
        // On screen: a normal Feud board tagged as a Most Likely To survey.
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = ShowEngine::with_seed(3);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: 1, expect_version: None }, &src, &seats).unwrap();
        let v = feud_view(&e);
        assert_eq!(v.source, Some(FeudBoardOrigin::MostLikely));
        assert_eq!(v.tiles.len(), 3);
        let wire = serde_json::to_string(&e.public_snapshot()).unwrap();
        assert!(wire.contains("\"source\":\"most_likely\""), "{wire}");
        assert!(!wire.contains("\"label\""), "unflipped names stay hidden: {wire}");
        assert_eq!(e.host_cues().feud_board.unwrap().answers[0].label, "DEE");
    }

    #[test]
    fn der77_only_the_face_off_reps_buzz_and_the_gm_can_swap_them() {
        let src = feud_board_source();
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = to_board(&src, &seats);
        let v = feud_view(&e);
        // Gold: ann, cy. Coral: bob, dee (dee pitched the board, so never reps it).
        assert_eq!((v.faceoff_gold_seat_id.as_deref(), v.faceoff_coral_seat_id.as_deref()), (Some("ann"), Some("bob")));
        let wire = serde_json::to_string(&e.public_snapshot()).unwrap();
        assert!(wire.contains("\"faceoffGoldSeatId\":\"ann\"") && wire.contains("\"faceoffCoralSeatId\":\"bob\""), "{wire}");
        let rid = round_id(&e);
        let v0 = e.version();
        assert_eq!(e.feud_buzz(&seats[2], &rid, &ctx(&seats)), Err(ShowError::NotRep));
        assert_eq!(e.feud_buzz(&seats[3], &rid, &ctx(&seats)), Err(ShowError::AuthorLocked));
        assert_eq!(ShowError::NotRep.code(), "not_rep");
        // Swap Rep: Gold's buzzer goes to cy; Coral has nobody else (dee wrote it).
        let swap = |team| ShowGmCommand::ShowFeudSwapRep { team, expect_version: None };
        feud(&mut e, swap(FeudTeam::Gold), &src, &seats).unwrap();
        assert_eq!(feud_view(&e).faceoff_gold_seat_id.as_deref(), Some("cy"));
        assert!(feud(&mut e, swap(FeudTeam::Coral), &src, &seats).is_err());
        assert_eq!(feud_view(&e).faceoff_coral_seat_id.as_deref(), Some("bob"));
        assert!(e.version() > v0, "a swap is a GM change");
        assert_eq!(e.feud_buzz(&seats[0], &rid, &ctx(&seats)), Err(ShowError::NotRep), "ann handed the buzzer over");
        // The rep drops: the buzzer passes to a teammate who is still here.
        let left = [seat("ann"), seat("bob"), seat("dee")];
        assert_eq!(e.seats_changed(&ctx(&left)), Outcome::Changed);
        assert_eq!(feud_view(&e).faceoff_gold_seat_id.as_deref(), Some("ann"));
        // Buzz: control to the rep's team; buzzes never bump the version.
        let v1 = e.version();
        assert_eq!(e.feud_buzz(&seats[1], &rid, &ctx(&left)), Ok(Outcome::Changed));
        let v = feud_view(&e);
        assert_eq!((v.stage, v.control_team, v.buzzed_seat_id.as_deref()), (FeudStage::Playing, Some(FeudTeam::Coral), Some("bob")));
        assert_eq!(e.version(), v1);
        // After the Face-Off there is nothing to swap.
        assert!(feud(&mut e, swap(FeudTeam::Gold), &src, &left).is_err());
    }

    #[test]
    fn der77_reps_rotate_across_act_3_and_a_solo_author_can_buzz() {
        let src = DeckSource {
            members: members(),
            survey_questions: crate::survey::preset(SurveyPresetId::Unhinged),
            feud_boards: vec![board("b1", None), board("b2", None)],
            ..Default::default()
        };
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = ShowEngine::with_seed(TEAM_FIXTURE_SEED);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        let reps = |e: &ShowEngine| {
            let v = feud_view(e);
            (v.faceoff_gold_seat_id, v.faceoff_coral_seat_id)
        };
        advance_to(&mut e, &src, &seats, |p| p.kind == RoundKind::FamilyFeud);
        assert_eq!(reps(&e), (Some("ann".into()), Some("bob".into())));
        advance_to(&mut e, &src, &seats, |p| p.kind == RoundKind::FamilyFeud);
        assert_eq!(reps(&e), (Some("cy".into()), Some("dee".into())), "everyone gets a turn");
        advance_to(&mut e, &src, &seats, |p| p.kind == RoundKind::PersonalJeopardy);
        gm(&mut e, ShowGmCommand::ShowJeopardyPick { category: 0, row: 0, expect_version: None }, &src, &seats).unwrap();
        let j = e.public_snapshot().view.quiz().and_then(|q| q.jeopardy.clone()).unwrap();
        assert!(j.tried_seat_ids.is_empty() && j.cooldown_seat_id.is_none());
        // A playtest with one phone: the author is the only possible rep.
        let solo = [seat("dee")];
        let mut e = to_board(&feud_board_source(), &solo);
        assert_eq!(feud_view(&e).faceoff_gold_seat_id.as_deref(), Some("dee"));
        let rid = round_id(&e);
        assert_eq!(e.feud_buzz(&solo[0], &rid, &ctx(&solo)), Ok(Outcome::Changed));
    }

    fn quote(id: &str, member: &str, category: PromptCategory, prompt: &str, answer: &str) -> PromptSubmission {
        PromptSubmission {
            id: id.into(),
            member_id: member.into(),
            member_name: member.to_uppercase(),
            category,
            prompt_text: prompt.into(),
            answer_text: answer.into(),
            about_member_id: None,
            about_name: None,
            status: SubmissionStatus::Approved,
            assigned_act: AssignedAct::Unassigned,
            created_at: "x".into(),
        }
    }

    #[test]
    fn unassigned_prompts_only_fill_empty_receipts() {
        let p = quote("p", "ann", PromptCategory::Quote, "Dinner", "Pie!");
        let mut src = DeckSource { members: members(), prompts: (0..15).map(|i| PromptSubmission {
            id: format!("p{i}"), ..p.clone()
        }).collect(), ..Default::default() };
        src.media.push(media("v", "ann", MediaKind::Video, "", AssignedAct::Unassigned, Some(2.0)));
        src.media.push(media("m", "ann", MediaKind::Photo, "", AssignedAct::Unassigned, None));
        assert_eq!(ShowDeck::build(&src, 1, 1).receipts.len(), 1);
        src.media[1].status = SubmissionStatus::Rejected;
        // D-38 reserves each selected prompt for just one home. With a custom
        // grid of unrelated clues, every unassigned prompt remains available.
        src.jeopardy = Some(serde_json::from_value(json!({"categories": vec![json!({
            "title":"Family", "clues":vec![json!({"clue":"A different question","answer":"Other"}); 3]
        }); 3]})).unwrap());
        assert_eq!(ShowDeck::build(&src, 1, 1).receipts.len(), 15);
        src.prompts[0].assigned_act = AssignedAct::Receipts;
        assert_eq!(ShowDeck::build(&src, 1, 1).receipts.len(), 1);
        src.prompts[0].status = SubmissionStatus::Rejected;
        assert_eq!(ShowDeck::build(&src, 1, 1).receipts.len(), 14);
    }

    #[test]
    fn non_player_guesses_are_private_and_pay_the_fastest_match() {
        let seats = [seat("ann"), seat("bob"), seat("cy")];
        for (act, phase, kind) in [
            (AssignedAct::Receipts, ShowPhase::Act1Receipts, RoundKind::FunnyPrompt),
            (AssignedAct::HotSeat, ShowPhase::Act3HotSeat, RoundKind::WhoWroteThat),
        ] {
            for (category, prefix) in [(PromptCategory::Quote, "Said by"), (PromptCategory::AwardNomination, "Nominated:")] {
                let mut p = quote("p", "ann", category, "Éva at dinner", "More pie, Moon!");
                p.about_name = Some("Éva Moon".into());
                p.assigned_act = act;
                let src = DeckSource { members: members(), prompts: vec![p], ..Default::default() };
                let mut e = ShowEngine::with_seed(7);
                gm(&mut e, ShowGmCommand::ShowJumpAct { phase }, &src, &seats).unwrap();
                next(&mut e, &src, &seats);
                let p = open_prompt(&e);
                assert_eq!(p.kind, kind);
                assert!(p.allow_text && p.choices.is_empty() && e.sitting_out(&seats).is_empty());
                let text = |s: &str| AnswerInput { text: Some(s.into()), ..Default::default() };
                for bad in [" ", &"💡".repeat(141)] {
                    assert!(matches!(e.submit_answer(&seats[0], &p.round_id, text(bad)), Err(ShowError::InvalidAnswer(_))));
                }
                for (seat, guess) in seats.iter().zip(["Wrong", " ÉVA…   moon!🎉", "éva Moon"]) {
                    e.submit_answer(seat, &p.round_id, text(guess)).unwrap();
                    let public = json!(e.public_snapshot()).to_string();
                    for secret in ["Éva", "Moon", "Wrong", "aboutName", "livePicks", "textAnswers"] {
                        assert!(!public.contains(secret), "{public}");
                    }
                }
                next(&mut e, &src, &seats);
                let rd = reveal_data(&e);
                assert_eq!(rd.points["ann"], points::PARTICIPATION);
                assert_eq!(rd.points["bob"], points::CORRECT + points::FASTEST_BONUS);
                assert_eq!(rd.points["cy"], points::CORRECT);
                assert_eq!(rd.winner_seat_ids, ["bob", "cy"]);
                assert_eq!(rd.text_answers.len(), 3);
                assert!(rd.text_answers.iter().any(|t| t.text == "Wrong"));
                let suffix = if act == AssignedAct::Receipts { " (submitted by ANN)" } else if category == PromptCategory::AwardNomination { " — by ANN" } else { "" };
                assert_eq!(rd.note.unwrap(), format!("{prefix} Éva Moon{suffix}"));
            }
        }
    }

    #[test]
    fn jeopardy_blanks_non_player_names_without_naming_a_seat() {
        let mut src = jeopardy_source();
        for category in [PromptCategory::Quote, PromptCategory::AwardNomination] {
            let mut p = quote("p", "gone", category, "LILA at dinner", "Hi, Frost!");
            p.about_name = Some("Lila Frost".into());
            p.assigned_act = AssignedAct::Jeopardy;
            src.prompts.push(p);
        }
        let board = jeopardy_play::build_board(&src, &src.members, &[], &BTreeSet::new(), 7);
        for title in ["Who Said It?", "2026 Receipts"] {
            let clue = &board.iter().find(|c| c.title == title).unwrap().clues[0];
            assert_eq!(clue.subject, None);
            assert!(clue.answer.starts_with("Lila Frost"));
            assert!(!clue.clue.contains("LILA") && !clue.clue.contains("Frost"));
        }
    }

    #[test]
    fn curation_reserves_receipts_rotates_members_and_keeps_scrapbook_separate() {
        let mut src = DeckSource { members: members(), ..Default::default() };
        let mut p = quote("q", "ann", PromptCategory::Quote, "Dinner", "More pie");
        p.assigned_act = AssignedAct::Receipts;
        p.about_member_id = Some("bob".into());
        src.prompts.push(p.clone());
        for i in 0..11 {
            src.media.push(media(&format!("a{i}"), "ann", MediaKind::Photo, "", AssignedAct::Unassigned, None));
        }
        for (id, act) in [("b", AssignedAct::Unassigned), ("first", AssignedAct::Receipts),
            ("only", AssignedAct::Scrapbook), ("priority", AssignedAct::Jeopardy)] {
            src.media.push(media(id, "bob", MediaKind::Photo, "", act, None));
        }
        let deck = ShowDeck::build(&src, 1, 9);
        assert_eq!(deck.receipts.len(), 9);
        let ids: Vec<_> = deck.photos.iter().filter_map(|r| r.media.as_ref().map(|m| m.media_id.as_str())).collect();
        assert_eq!(ids, ["first", "a0", "b", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "a10"]);
        let mut fallback = src.clone();
        fallback.media.clear();
        let deck = ShowDeck::build(&fallback, 1, 9);
        assert_eq!(deck.receipts[0].title, "Who said this?");
        assert_eq!(deck.receipts[0].note.as_deref(), Some("Said by BOB (submitted by ANN)"));
        let reel = scrapbook_photos(&src.media, &src.prompts);
        assert_eq!(reel.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["only"]);
        fallback.prompts[0].category = PromptCategory::AwardNomination;
        let deck = ShowDeck::build(&fallback, 1, 9);
        assert_eq!(deck.receipts[0].note.as_deref(), Some("Nominated: BOB (by ANN)"));
        p.about_member_id = Some("gone".into());
        assert_eq!(prompt_subject(&p, &src.members), "ann");
        p.about_member_id = Some("bob".into());
        p.category = PromptCategory::InsideJoke;
        assert_eq!(prompt_subject(&p, &src.members), "ann");
    }

    #[test]
    fn routed_quotes_precede_imports_without_inflating_import_counts() {
        let mut p = quote("q", "ann", PromptCategory::Quote, "Dinner", "  More pie  ");
        p.assigned_act = AssignedAct::HotSeat;
        p.about_member_id = Some("bob".into());
        let src = DeckSource { members: members(), feud: imports(5, 5), prompts: vec![
            PromptSubmission { status: SubmissionStatus::Rejected, ..p.clone() },
            PromptSubmission { answer_text: "  ".into(), ..p.clone() }, p,
        ], ..Default::default() };
        let deck = ShowDeck::build(&src, 1, 9);
        let r = &deck.hot_seat[0];
        assert_eq!(r.kind, RoundKind::WhoWroteThat);
        assert_eq!(r.quote.as_deref(), Some("More pie"));
        assert_eq!(r.note.as_deref(), Some("Said by BOB"));
        assert_eq!(r.choices.len(), 4);
        let AnswerKey::Correct(correct) = &r.key else { panic!() };
        assert_eq!(r.choices.iter().find(|c| &c.id == correct).unwrap().member_id.as_deref(), Some("bob"));
        assert!(deck.act3_capped.is_empty());
        assert_eq!(deck.hot_seat.iter().filter(|r| r.kind == RoundKind::WhoWroteThat).count(), 6);
    }

    #[test]
    fn jeopardy_priority_survives_shuffle_and_only_reuses_photos_when_short() {
        let mut src = jeopardy_source();
        for category in [PromptCategory::Quote, PromptCategory::AwardNomination] {
            let mut p = quote("pick", "ann", category, "GM pick", "Best pie");
            p.assigned_act = AssignedAct::Jeopardy;
            p.about_member_id = Some("bob".into());
            src.prompts.push(p);
        }
        for (id, act) in [("only", AssignedAct::Scrapbook), ("priority", AssignedAct::Jeopardy),
                          ("extra", AssignedAct::Unassigned), ("last", AssignedAct::Unassigned)] {
            src.media.push(media(id, "ann", MediaKind::Photo, "", act, None));
        }
        let used = BTreeSet::from(["m1".into(), "m2".into()]);
        for short in [false, true] {
            if short { src.media.pop(); }
            let live = src.media.iter().collect::<Vec<_>>();
            for seed in 0..16 {
                let board = jeopardy_play::build_board(&src, &src.members, &live, &used, seed);
                for i in [0, 2] {
                    let clue = &board[i].clues[0];
                    assert!(clue.clue.contains("GM pick"));
                    assert_eq!(clue.subject.as_deref(), Some("bob"));
                }
                let ids: Vec<_> = board[1].clues.iter().map(|c| c.media.as_ref().unwrap().media_id.as_str()).collect();
                assert_eq!(ids[0], "priority");
                assert!(!ids.contains(&"only"));
                assert_eq!(ids.iter().filter(|id| used.contains(**id)).count(), usize::from(short));
            }
        }
    }

    /// Quotes from ann, bob and cy; three receipts; two photos (a grab bag).
    fn jeopardy_source() -> DeckSource {
        DeckSource {
            members: members(),
            media: vec![
                media("m1", "ann", MediaKind::Photo, "Beach day", AssignedAct::Receipts, None),
                media("m2", "bob", MediaKind::Photo, "Burnt turkey", AssignedAct::Unassigned, None),
            ],
            prompts: vec![
                quote("p1", "ann", PromptCategory::Quote, "At dinner", "Pass the zucchini, Kevin"),
                quote("p2", "bob", PromptCategory::Quote, "", "I am the captain now"),
                quote("p3", "cy", PromptCategory::Quote, "On the boat", "Where are the snacks"),
                quote("p4", "dee", PromptCategory::BragOrDisaster, "Worst moment", "DEE set the toaster on fire twice"),
                quote("p5", "ann", PromptCategory::BragOrDisaster, "Disaster", "The llama incident"),
                quote("p6", "cy", PromptCategory::AwardNomination, "Award", "Best nap of 2026"),
            ],
            ..Default::default()
        }
    }

    #[test]
    fn der77_jeopardy_board_is_built_from_submissions_with_built_in_fallbacks() {
        let members = members();
        let src = jeopardy_source();
        let live: Vec<&SubmissionItem> = src.media.iter().collect();
        let board = jeopardy_play::build_board(&src, &members, &live, &BTreeSet::new(), 5);
        let titles: Vec<&str> = board.iter().map(|c| c.title.as_str()).collect();
        assert_eq!(titles, ["Who Said It?", "2026 Receipts", "Family Grab Bag"]);
        for c in &board {
            assert_eq!(c.clues.iter().map(|k| k.value).collect::<Vec<_>>(), JEOPARDY_VALUES[..3], "{}", c.title);
        }
        let who: BTreeSet<_> = board[0].clues.iter().filter_map(|k| k.subject.as_deref()).collect();
        assert_eq!(who, BTreeSet::from(["ann", "bob", "cy"]), "a different member on each row");
        assert!(board[0].clues.iter().all(|k| ["ANN", "BOB", "CY"].contains(&k.answer.as_str())));
        let toaster = board[1].clues.iter().find(|k| k.subject.as_deref() == Some("dee")).unwrap();
        assert!(!toaster.clue.contains("DEE") && toaster.clue.contains("___"), "names are blanked out: {}", toaster.clue);
        assert!(toaster.answer.starts_with("DEE"), "{}", toaster.answer);
        let photos: Vec<_> = board[2].clues.iter().filter(|k| k.media.is_some()).collect();
        assert_eq!(photos.len(), 2, "both photos land in the grab bag");
        assert!(photos.iter().all(|k| k.media.as_ref().unwrap().url.starts_with("/api/gm/media/")));
        assert_eq!(board[2].clues.iter().filter(|k| k.subject.is_none()).count(), 1, "one built-in clue tops it up");
        // Nothing submitted: a full 3x3 of built-in categories.
        let empty = DeckSource { members: members.clone(), ..Default::default() };
        let board = jeopardy_play::build_board(&empty, &members, &[], &BTreeSet::new(), 5);
        let titles: Vec<&str> = board.iter().map(|c| c.title.as_str()).collect();
        assert_eq!(titles, ["Game Night 101", "Rewind Rumble Lore", "Holiday Chaos"]);
        assert!(board.iter().all(|c| c.clues.len() == 3 && c.clues.iter().all(|k| k.subject.is_none() && !k.answer.is_empty())));
        // Every category full: four of them, never more.
        let mut full = jeopardy_source();
        full.media.push(media("m3", "cy", MediaKind::Photo, "Snow fort", AssignedAct::Unassigned, None));
        full.survey_questions = vec![SurveyQuestion { id: "s".into(), kind: SurveyQuestionKind::Scenario, prompt: "Zombies?".into(), choices: vec!["Run".into(), "Hide".into()], allow_custom_answer: true }];
        let pick = |m: &str, c: Option<u32>, custom: Option<&str>| SurveyAnswer { selected_choice: c, custom_answer: custom.map(Into::into), target_member_id: None, ..ml_answer("s", m, "") };
        full.survey_answers = vec![pick("ann", Some(0), Some("Bake them cookies")), pick("bob", Some(1), None), pick("cy", Some(1), Some("Hide in the fridge")), pick("dee", Some(1), Some("Join them"))];
        let live: Vec<&SubmissionItem> = full.media.iter().collect();
        let board = jeopardy_play::build_board(&full, &members, &live, &BTreeSet::new(), 5);
        let titles: Vec<&str> = board.iter().map(|c| c.title.as_str()).collect();
        assert_eq!(titles, ["Who Said It?", "Photo Receipts", "2026 Receipts"]);
        assert!(board.iter().flat_map(|c| &c.clues).all(|k| k.subject.is_some()));
        // The deck always ends Act 3 on it.
        assert_eq!(ShowDeck::build(&src, 1, 5).hot_seat.last().map(|r| r.kind), Some(RoundKind::PersonalJeopardy));
    }

    fn jeo(e: &ShowEngine) -> JeopardyPublicState {
        e.public_snapshot().view.quiz().and_then(|q| q.jeopardy.clone()).expect("the Jeopardy board")
    }

    fn to_jeopardy(src: &DeckSource, seats: &[SeatRef]) -> ShowEngine {
        let mut e = ShowEngine::with_seed(11);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, src, seats).unwrap();
        advance_to(&mut e, src, seats, |p| p.kind == RoundKind::PersonalJeopardy);
        e
    }

    /// A rep's buzz, tagged with the open clue's `clueSeq` (as the phone sends it).
    fn jbuzz(e: &mut ShowEngine, s: &SeatRef, rid: &str, seats: &[SeatRef]) -> Result<Outcome, ShowError> {
        let seq = jeo(e).active.map_or(0, |a| a.clue_seq);
        e.jeopardy_buzz(s, rid, seq, &ctx(seats))
    }

    fn jpick(c: usize, r: usize) -> ShowGmCommand {
        ShowGmCommand::ShowJeopardyPick { category: c, row: r, expect_version: None }
    }

    fn judge(correct: bool) -> ShowGmCommand {
        ShowGmCommand::ShowJeopardyJudge { correct, expect_version: None }
    }

    const JBACK: ShowGmCommand = ShowGmCommand::ShowJeopardyBack { expect_version: None };
    const JSKIP: ShowGmCommand = ShowGmCommand::ShowJeopardySkip { expect_version: None };

    #[test]
    fn der77_jeopardy_never_leaks_an_answer_or_who_a_clue_is_about() {
        let src = jeopardy_source();
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = to_jeopardy(&src, &seats);
        let s = e.public_snapshot();
        assert!(s.round_timer.is_none() && s.live_picks.is_none(), "host-paced");
        let j = jeo(&e);
        assert_eq!((j.phase, j.clues_left, j.picking_seat_id.as_deref()), (JeopardyPhase::Board, 9, Some("ann")));
        assert_eq!(j.categories[0].clues.iter().map(|c| c.value).collect::<Vec<_>>(), JEOPARDY_VALUES[..3]);
        let host = e.host_cues().jeopardy_board.unwrap();
        assert_eq!(host.categories.len(), 3);
        let secret = |e: &ShowEngine| serde_json::to_string(&e.public_snapshot()).unwrap();
        for wire in [secret(&e)] {
            assert!(!wire.contains("zucchini") && !wire.contains("\"answer\"") && !wire.contains("subject"), "{wire}");
        }
        gm(&mut e, jpick(0, 0), &src, &seats).unwrap();
        let clue = &e.host_cues().jeopardy_board.unwrap().categories[0].clues[0];
        let subject = clue.subject_seat_id.clone().unwrap();
        let wire = secret(&e);
        assert!(wire.contains(&clue.clue.replace('“', "").replace('”', "")[..4]), "the clue itself is public");
        assert!(!wire.contains("\"answer\"") && !wire.contains("subject") && !wire.contains("revealedAnswer"), "{wire}");
        assert_eq!(e.jeopardy_subject(&seats).map(|(s, ..)| s), Some(subject.clone()), "only the subject's phone is told");
        let j = jeo(&e);
        assert_eq!(j.phase, JeopardyPhase::Clue);
        assert!(j.tried_seat_ids.is_empty());
        let rid = round_id(&e);
        let v0 = e.version();
        assert_eq!(jbuzz(&mut e, &seat(&subject), &rid, &seats), Err(ShowError::AuthorLocked));
        for other in seats.iter().filter(|s| s.id != subject) {
            assert_eq!(jbuzz(&mut e.clone(), other, &rid, &seats), Ok(Outcome::Changed));
        }
        assert_eq!(jbuzz(&mut e, &seats[0], "stale", &seats), Err(ShowError::StaleRound));
        assert_eq!(e.version(), v0);
        // Reveal & Skip: now (and only now) the answer is public.
        gm(&mut e, JSKIP, &src, &seats).unwrap();
        let j = jeo(&e);
        assert_eq!((j.phase, j.revealed_answer.as_deref()), (JeopardyPhase::Revealed, Some(clue.answer.as_str())));
        assert_eq!(e.jeopardy_subject(&seats), None);
        gm(&mut e, JBACK, &src, &seats).unwrap();
        let j = jeo(&e);
        assert_eq!((j.phase, j.revealed_answer, j.clues_left), (JeopardyPhase::Board, None, 8));
        assert!(j.categories[0].clues[0].solved && j.categories[0].clues[0].winner_seat_id.is_none());
        assert!(gm(&mut e, jpick(0, 0), &src, &seats).is_err(), "a done square stays shut");
    }

    #[test]
    fn der183_import_count_matches_deck_for_invalid_and_excess_imports() {
        let mut src = DeckSource { members: members(), feud: imports(2, 4), ..Default::default() };
        src.feud.who_wrote_that[0].author_member_id = "departed".into();
        src.feud.survey_says[0].answers.truncate(1);
        for answer in &mut src.feud.survey_says[1].answers {
            answer.count = 0;
        }
        let check = |src: &DeckSource, want| {
            let deck = ShowDeck::build(src, 1, 9);
            let played = deck.hot_seat.iter().filter(|r| matches!(r.kind, RoundKind::WhoWroteThat | RoundKind::SurveySays)).count();
            assert_eq!(played, want);
            assert_eq!(playable_imported_feud_rounds(&src.feud, &src.members), played);
        };
        check(&src, 3);
        src.members.truncate(1);
        check(&src, 2);
        src.feud = imports(0, 12);
        check(&src, 12);
    }

    #[tokio::test]
    async fn der183_overview_matches_combined_budget() {
        let mut src = DeckSource {
            members: (0..10).map(|i| (format!("m{i}"), format!("Player {i}"))).collect(),
            survey_questions: wyr_polls(6),
            feud: imports(0, 8),
            ..Default::default()
        };
        for q in &mut src.survey_questions {
            q.choices.truncate(2);
        }
        for id in ["forms-ml-1", "forms-ml-2"] {
            src.survey_questions.push(SurveyQuestion { id: id.into(), kind: SurveyQuestionKind::MostLikely, prompt: id.into(), choices: vec![], allow_custom_answer: false });
            src.survey_answers.extend([ml_answer(id, "m0", "m1"), ml_answer(id, "m1", "m2")]);
        }
        let deck = ShowDeck::build(&src, 1, 9);
        let count = |kind| deck.hot_seat.iter().filter(|r| r.kind == kind).count();
        let imported = count(RoundKind::SurveySays);
        assert_eq!(playable_imported_feud_rounds(&src.feud, &src.members), imported);
        assert_eq!((count(RoundKind::Wyr), imported, count(RoundKind::FamilyFeud)), (6, 8, 2));
        let dir = tempfile::tempdir().unwrap();
        let state = crate::AppState::new(crate::Config::new(dir.path().join("local"))).unwrap();
        let mut store = state.store.lock().await;
        store.members = src.members.iter().map(|(id, name)| serde_json::from_value(json!({
            "id":id, "name":name, "bodyColor":"lavender", "hat":"party", "createdAt":""
        })).unwrap()).collect();
        store.feud = src.feud;
        store.survey_questions = src.survey_questions;
        store.survey_answers = src.survey_answers;
        let overview = crate::gm::build_overview(&state, &store);
        assert_eq!(json!(overview)["importedHotSeatRounds"], imported);
    }

    #[test]
    fn der183_only_playable_questions_use_slots() {
        let mut src = DeckSource {
            members: (0..10).map(|i| (format!("m{i}"), format!("Player {i}"))).collect(),
            survey_questions: crate::survey::preset(SurveyPresetId::Unhinged),
            ..Default::default()
        };
        let deck = ShowDeck::build(&src, 1, 9);
        assert_eq!(deck.hot_seat.len(), 7 + 1);
        let scenario = src.survey_questions.iter().find(|q| q.kind == SurveyQuestionKind::Scenario).unwrap().clone();
        src.survey_questions = vec![scenario; 6];
        src.survey_questions.extend(wyr_polls(1));
        let deck = ShowDeck::build(&src, 1, 9);
        assert_eq!(deck.hot_seat.len(), 2);
        assert_eq!(deck.hot_seat[0].title, src.survey_questions[6].prompt);
        src.survey_questions.clear();
        for id in ["a", "b", "c", "d", "e"] {
            src.survey_questions.push(SurveyQuestion { id: id.into(), kind: SurveyQuestionKind::MostLikely, prompt: id.into(), choices: vec![], allow_custom_answer: false });
            src.survey_answers.extend([ml_answer(id, "m0", "m1"), ml_answer(id, "m1", "m2")]);
        }
        src.survey_questions.extend(wyr_polls(4));
        let deck = ShowDeck::build(&src, 1, 9);
        assert_eq!(deck.hot_seat.iter().filter(|r| r.kind == RoundKind::FamilyFeud).count(), 5);
        assert_eq!(deck.hot_seat.iter().filter(|r| r.kind == RoundKind::Wyr).count(), 4);
    }

    #[test]
    fn der183_act_order() {
        use ShowPhase::*;
        let order = [Lobby, Act1Receipts, Act2FreezeFrame, Act4Save2026, Act3HotSeat, Act5WrappedBingo, FinaleAwards];
        assert_eq!(ShowPhase::ALL, order);
        for pair in order.windows(2) {
            assert_eq!(pair[0].next_act(), pair[1]);
        }
    }

    #[test]
    fn uncapped_media_and_picker_departure() {
        let mut src = rich_source();
        for i in 0..12 {
            src.media.push(media(&format!("photo{i}"), "ann", MediaKind::Photo, "", AssignedAct::Receipts, None));
            src.media.push(media(&format!("video{i}"), "bob", MediaKind::Video, "", AssignedAct::FreezeFrame, Some(1.0)));
        }
        let deck = ShowDeck::build(&src, 1, 9);
        assert_eq!((deck.receipts.len(), deck.freeze.len()), (9, 13));
        let seats = [seat("ann"), seat("bob"), seat("cy")];
        let mut e = to_jeopardy(&src, &seats);
        guest_leaves(&mut e, "ann", &seats[1..]);
        assert_eq!(jeo(&e).picking_seat_id.as_deref(), Some("bob"));
        e.seats_changed(&ctx(&[]));
        assert!(jeo(&e).picking_seat_id.is_none());
        e.seats_changed(&ctx(&seats[1..2]));
        assert_eq!(jeo(&e).picking_seat_id.as_deref(), Some("bob"));
    }

    #[test]
    fn der183_player_pick_and_rotation() {
        let src = DeckSource { members: members(), ..Default::default() };
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = to_jeopardy(&src, &seats);
        let rid = round_id(&e);
        let v = e.version();
        let pick = |e: &mut ShowEngine, i, id: &str| e.jeopardy_player_pick(&seats[i], id, 0, 1, &ctx(&seats));
        assert_eq!(jeo(&e).picking_seat_id, Some(seats[0].id.clone()));
        assert!(pick(&mut e, 1, &rid).is_err());
        assert_eq!(pick(&mut e, 0, "old"), Err(ShowError::StaleRound));
        assert_eq!(pick(&mut e, 0, &rid), Ok(Outcome::Changed));
        assert_eq!(e.version(), v);
        assert!(pick(&mut e, 0, &rid).is_err());
        jbuzz(&mut e, &seats[0], &rid, &seats).unwrap();
        gm(&mut e, judge(true), &src, &seats).unwrap();
        gm(&mut e, JBACK, &src, &seats).unwrap();
        assert_eq!(jeo(&e).picking_seat_id, Some(seats[0].id.clone()));
        assert!(pick(&mut e, 2, &rid).is_err());
        gm(&mut e, jpick(1, 1), &src, &seats).unwrap();
        jbuzz(&mut e, &seats[2], &rid, &seats).unwrap();
        gm(&mut e, judge(true), &src, &seats).unwrap();
        gm(&mut e, JBACK, &src, &seats).unwrap();
        assert_eq!(jeo(&e).picking_seat_id, Some(seats[2].id.clone()));
        gm(&mut e, jpick(2, 1), &src, &seats).unwrap();
        gm(&mut e, JSKIP, &src, &seats).unwrap();
        gm(&mut e, JBACK, &src, &seats).unwrap();
        assert_eq!(jeo(&e).picking_seat_id, Some(seats[2].id.clone()));
        e.seats_changed(&ctx(&seats[2..]));
        assert_eq!(jeo(&e).picking_seat_id, Some(seats[2].id.clone()));
        e.seats_changed(&ctx(&seats[..1]));
        assert_eq!(jeo(&e).picking_seat_id, Some(seats[0].id.clone()));
        e.seats_changed(&ctx(&seats));
        assert_eq!(jeo(&e).picking_seat_id, Some(seats[0].id.clone()), "GM picks counted twice for cy");
    }

    #[test]
    fn der77_jeopardy_buzz_judge_rebound_and_pay_once() {
        let src = DeckSource { members: members(), ..Default::default() };
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = to_jeopardy(&src, &seats);
        let rid = round_id(&e);
        let v = e.version();
        gm(&mut e, jpick(0, 1), &src, &seats).unwrap();
        assert!(gm(&mut e, judge(true), &src, &seats).is_err());
        assert_eq!(jbuzz(&mut e, &seats[3], &rid, &seats), Ok(Outcome::Changed));
        assert_eq!(jbuzz(&mut e, &seats[0], &rid, &seats), Ok(Outcome::Unchanged));
        assert_eq!(e.version(), v + 1);
        assert_eq!(jeo(&e).buzzed_seat_id.as_deref(), Some("dee"));
        gm(&mut e, judge(true), &src, &seats).unwrap();
        assert_eq!(jeo(&e).categories[0].clues[1].winner_seat_id.as_deref(), Some("dee"));
        gm(&mut e, JBACK, &src, &seats).unwrap();
        gm(&mut e, jpick(1, 0), &src, &seats).unwrap();
        for s in &seats[..3] {
            assert_eq!(jeo(&e).phase, JeopardyPhase::Clue);
            assert!(jbuzz(&mut e, &seats[3], &rid, &seats).is_err());
            jbuzz(&mut e, s, &rid, &seats).unwrap();
            gm(&mut e, judge(false), &src, &seats).unwrap();
            assert!(jeo(&e).tried_seat_ids.contains(&s.id));
            assert!(jbuzz(&mut e, s, &rid, &seats).is_err());
            assert_eq!(jeo(&e).player_scores[&s.id], -200);
        }
        assert!(jeo(&e).cooldown_seat_id.is_none());
        jbuzz(&mut e, &seats[3], &rid, &seats).unwrap();
        gm(&mut e, judge(true), &src, &seats).unwrap();
        assert!(e.scores().values().all(|v| *v == 0));
        next(&mut e, &src, &seats);
        let total = e.scores();
        assert_eq!(jeo(&e).phase, JeopardyPhase::Done);
        assert_eq!(total["dee"], 600);
        assert_eq!(total["ann"], -200);
        assert_eq!(reveal_data(&e).points, jeo(&e).player_scores);
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        let at = kind_at(&e, RoundKind::PersonalJeopardy)[0];
        jump_round(&mut e, &src, &seats, at);
        jwin(&mut e, &src, &seats, 0, 0, 0);
        next(&mut e, &src, &seats);
        assert!(reveal_data(&e).already_scored && reveal_data(&e).points.is_empty());
        assert_eq!(e.scores(), total);
    }

    /// A board whose answers were exposed on an earlier visit
    /// (Reveal & Skip, or a flipped tile) cannot pay for them on a revisit.
    #[test]
    fn pr164_a_revisited_jeopardy_board_keeps_its_exposed_squares() {
        let src = DeckSource { members: members(), ..Default::default() };
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = to_jeopardy(&src, &seats);
        let at = e.host_cues().rounds.iter().position(|r| r.kind == RoundKind::PersonalJeopardy).unwrap();
        // Gold wins one square, then a second square is Reveal & Skipped (its answer is now public).
        gm(&mut e, jpick(1, 0), &src, &seats).unwrap();
        let won = i64::from(jeo(&e).active.unwrap().value);
        let rid = round_id(&e);
        let gold = seats[0].id.clone();
        jbuzz(&mut e, &seat(&gold), &rid, &seats).unwrap();
        gm(&mut e, judge(true), &src, &seats).unwrap();
        gm(&mut e, JBACK, &src, &seats).unwrap();
        gm(&mut e, jpick(0, 1), &src, &seats).unwrap();
        gm(&mut e, JSKIP, &src, &seats).unwrap();
        // Jump to the previous round, then reopen Jeopardy.
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: at - 1, expect_version: None }, &src, &seats).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: at, expect_version: None }, &src, &seats).unwrap();
        assert!(round_id(&e).ends_with("#v2"));
        let j = jeo(&e);
        assert_eq!(j.phase, JeopardyPhase::Board);
        assert!(j.categories[0].clues[1].solved, "the skipped square stays done");
        assert!(j.categories[1].clues[0].solved, "the won square stays done");
        assert_eq!(j.player_scores[&gold], won, "the first visit carries over");
        assert!(gm(&mut e, jpick(0, 1), &src, &seats).is_err(), "an exposed square never plays again");
        // Also via Jump to Act (back to Act 2, then Act 3 again).
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act2FreezeFrame }, &src, &seats).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: at, expect_version: None }, &src, &seats).unwrap();
        assert!(jeo(&e).categories[0].clues[1].solved);
        // Ending it pays once, the first visit's square included.
        next(&mut e, &src, &seats);
        assert_eq!(reveal_data(&e).points.get(&gold), Some(&won));
    }

    #[test]
    fn pr164_a_revisited_feud_board_keeps_its_flipped_tiles_and_bank() {
        let src = feud_board_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = to_board(&src, &seats);
        let at = e.host_cues().rounds.iter().position(|r| r.kind == RoundKind::FamilyFeud).unwrap();
        // A rep buzzes in (their team takes control) and a tile is flipped.
        let v = feud_view(&e);
        let rep = v.faceoff_coral_seat_id.clone().or(v.faceoff_gold_seat_id.clone()).expect("a rep");
        let rid = round_id(&e);
        e.feud_buzz(&seat(&rep), &rid, &ctx(&seats)).unwrap();
        let control = feud_view(&e).control_team;
        assert!(control.is_some());
        feud(&mut e, flip(0), &src, &seats).unwrap();
        // Skip away (unscored), then come back.
        gm(&mut e, ShowGmCommand::ShowSkip { expect_version: None }, &src, &seats).unwrap();
        gm(&mut e, ShowGmCommand::ShowJumpRound { round_index: at, expect_version: None }, &src, &seats).unwrap();
        let v = feud_view(&e);
        assert!(v.tiles[0].revealed, "a flipped tile stays flipped");
        assert_eq!((v.round_bank, v.control_team), (40, control));
        // The buzz belonged to the visit that ended (the formal show model: a board author's solo buzz must not
        // reappear on a later visit, when the room is no longer just them).
        assert_eq!(v.buzzed_seat_id, None);
        assert_eq!(feud(&mut e, flip(0), &src, &seats).unwrap(), Outcome::Unchanged, "no second payout for an exposed tile");
        next(&mut e, &src, &seats);
        assert_eq!(e.scores().get(&rep), Some(&(40 * FEUD_POINT_SCALE)), "the bank pays once");
    }

    const SHUFFLE: ShowGmCommand = ShowGmCommand::ShowFeudShuffleTeams { expect_version: None };

    /// Teams shuffle on a fresh Feud Face-Off even while a parked
    /// Feud or Jeopardy board holds points (round 2 refused that; round 3
    /// credits points to players as they are earned, so a shuffle can no
    /// longer move them). Never on an open Jeopardy board, as on master.
    #[test]
    fn pr164_a_shuffle_beside_a_parked_feud_bank_leaves_the_bank_with_its_bankers() {
        let src = DeckSource { feud_boards: vec![board("b1", Some("dee")), board("b2", None)], ..feud_board_source() };
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = to_board(&src, &seats);
        let boards = kind_at(&e, RoundKind::FamilyFeud);
        let (first, second) = (boards[0], boards[1]);
        let jat = kind_at(&e, RoundKind::PersonalJeopardy)[0];
        jump_round(&mut e, &src, &seats, jat);
        assert_eq!(feud(&mut e, SHUFFLE, &src, &seats), Err(ShowError::WrongStep), "never on Jeopardy");
        // The first board banks a tile for Gold, then is parked.
        jump_round(&mut e, &src, &seats, first);
        let bankers = feud_view(&e).teams.gold;
        feud(&mut e, ShowGmCommand::ShowFeudSetControl { team: FeudTeam::Gold, expect_version: None }, &src, &seats).unwrap();
        feud(&mut e, flip(0), &src, &seats).unwrap();
        jump_round(&mut e, &src, &seats, second);
        assert_eq!(feud_view(&e).stage, FeudStage::Faceoff);
        for _ in 0..8 {
            if feud_view(&e).teams.gold != bankers {
                break;
            }
            feud(&mut e, SHUFFLE, &src, &seats).unwrap();
        }
        assert_ne!(feud_view(&e).teams.gold, bankers, "the shuffle really moved Gold");
        // Ended: the players who banked the tile are paid, whatever Gold is now.
        jump_round(&mut e, &src, &seats, first);
        next(&mut e, &src, &seats);
        let each = 40 * FEUD_POINT_SCALE;
        assert_eq!(reveal_data(&e).points, bankers.iter().map(|s| (s.clone(), each)).collect::<BTreeMap<_, _>>());
    }

    // -----------------------------------------------------------------------
    // unpaid board points belong to the players who earned
    // them, recorded when they are earned, whatever the roster does next.
    // -----------------------------------------------------------------------

    fn jwin(e: &mut ShowEngine, src: &DeckSource, seats: &[SeatRef], player: usize, c: usize, r: usize) -> i64 {
        gm(e, jpick(c, r), src, seats).unwrap();
        let j = jeo(e);
        let value = i64::from(j.active.unwrap().value);
        let rep = seats[player].id.clone();
        let rid = round_id(e);
        jbuzz(e, &seat(&rep), &rid, seats).unwrap();
        gm(e, judge(true), src, seats).unwrap();
        gm(e, JBACK, src, seats).unwrap();
        value
    }

    /// A guest leaves for good, as the lobby's `vacate` reports it: the show
    /// forgets the seat, then sees the room without it.
    fn guest_leaves(e: &mut ShowEngine, id: &str, left: &[SeatRef]) {
        e.forget_seat(id);
        e.seats_changed(&ctx(left));
    }

    fn jump_round(e: &mut ShowEngine, src: &DeckSource, seats: &[SeatRef], at: usize) {
        gm(e, ShowGmCommand::ShowJumpRound { round_index: at, expect_version: None }, src, seats).unwrap();
    }

    fn kind_at(e: &ShowEngine, kind: RoundKind) -> Vec<usize> {
        e.host_cues().rounds.iter().enumerate().filter(|(_, r)| r.kind == kind).map(|(i, _)| i).collect()
    }

    /// The re-check's repro: Gold's guest wins a clue, leaves, and a new
    /// guest is dealt onto Gold before the board ends (on screen, or parked
    /// on another board meanwhile). The earner keeps the points (a departed
    /// guest keeps their score, as everywhere in the show); the newcomer
    /// gets nothing for a clue played before they arrived.
    #[test]
    fn pr164_r3_a_guest_replaced_mid_jeopardy_never_takes_the_earners_points() {
        let src = feud_board_source();
        let (ga, gb, bob) = (seat("guest-a"), seat("guest-b"), seat("bob"));
        for parked in [false, true] {
            let seats = [ga.clone(), bob.clone()];
            let mut e = to_jeopardy(&src, &seats);
            let (jat, fat) = (kind_at(&e, RoundKind::PersonalJeopardy)[0], kind_at(&e, RoundKind::FamilyFeud)[0]);
            assert_eq!(jeo(&e).picking_seat_id.as_deref(), Some("guest-a"));
            let won = jwin(&mut e, &src, &seats, 0, 0, 0);
            if parked {
                jump_round(&mut e, &src, &seats, fat);
            }
            guest_leaves(&mut e, "guest-a", std::slice::from_ref(&bob));
            let after = [bob.clone(), gb.clone()];
            e.seats_changed(&ctx(&after));
            if parked {
                jump_round(&mut e, &src, &after, jat);
            }
            let j = jeo(&e);
            assert!(!j.player_scores.contains_key("guest-b"));
            assert_eq!(j.player_scores["guest-a"], won);
            next(&mut e, &src, &after);
            let rd = reveal_data(&e);
            assert_eq!(rd.points, BTreeMap::from([("guest-a".to_string(), won)]), "parked={parked}");
            assert_eq!(e.scores().get("guest-a"), Some(&won));
            assert_eq!(e.scores().get("guest-b"), None);
        }
    }

    #[test]
    fn pr164_r3_a_parked_feud_bank_pays_the_players_who_banked_it() {
        let src = DeckSource { feud_boards: vec![board("b1", Some("dee")), board("b2", None)], ..feud_board_source() };
        let (ga, gb, bob) = (seat("guest-a"), seat("guest-b"), seat("bob"));
        let seats = [ga.clone(), bob.clone()];
        let mut e = to_board(&src, &seats);
        let boards = kind_at(&e, RoundKind::FamilyFeud);
        feud(&mut e, ShowGmCommand::ShowFeudSetControl { team: FeudTeam::Gold, expect_version: None }, &src, &seats).unwrap();
        feud(&mut e, flip(0), &src, &seats).unwrap();
        jump_round(&mut e, &src, &seats, boards[1]);
        guest_leaves(&mut e, "guest-a", std::slice::from_ref(&bob));
        let after = [bob.clone(), gb.clone()];
        e.seats_changed(&ctx(&after));
        assert_eq!(feud_view(&e).teams.gold, vec!["guest-b".to_string()]);
        jump_round(&mut e, &src, &after, boards[0]);
        assert_eq!(feud_view(&e).round_bank, 40);
        next(&mut e, &src, &after);
        let each = 40 * FEUD_POINT_SCALE;
        assert_eq!(reveal_data(&e).points, BTreeMap::from([("guest-a".to_string(), each)]));
        assert_eq!(feud_view(&e).team_scores, FeudTeamScores { gold: 40, coral: 0 });
        assert_eq!(e.scores().get("guest-b"), None);
    }

    /// A newcomer earns only what their team banks after they join.
    #[test]
    fn pr164_r3_a_mid_board_joiner_earns_only_what_is_banked_after_joining() {
        let src = feud_board_source();
        let (ann, bob, gc) = (seat("ann"), seat("bob"), seat("guest-c"));
        // Jeopardy.
        let seats = [ann.clone(), bob.clone()];
        let mut e = to_jeopardy(&src, &seats);
        let v1 = jwin(&mut e, &src, &seats, 0, 0, 0);
        let three = [ann.clone(), bob.clone(), gc.clone()];
        e.seats_changed(&ctx(&three));
        assert!(!jeo(&e).player_scores.contains_key("guest-c"));
        let v2 = jwin(&mut e, &src, &three, 2, 1, 0);
        next(&mut e, &src, &three);
        assert_eq!(reveal_data(&e).points, BTreeMap::from([("ann".to_string(), v1), ("guest-c".to_string(), v2)]));
        assert_eq!(jeo(&e).player_scores, reveal_data(&e).points);
        // Feud: the bank is the sum of the tiles each player's team flipped while they were on it.
        let mut e = to_board(&src, &seats);
        feud(&mut e, ShowGmCommand::ShowFeudSetControl { team: FeudTeam::Gold, expect_version: None }, &src, &seats).unwrap();
        feud(&mut e, flip(0), &src, &seats).unwrap();
        e.seats_changed(&ctx(&three));
        assert_eq!(feud_view(&e).teams.gold, vec!["ann".to_string(), "guest-c".to_string()]);
        feud(&mut e, flip(1), &src, &three).unwrap();
        next(&mut e, &src, &three);
        let rd = reveal_data(&e);
        assert_eq!(rd.points, BTreeMap::from([("ann".to_string(), 70 * FEUD_POINT_SCALE), ("guest-c".to_string(), 30 * FEUD_POINT_SCALE)]));
        assert_eq!(feud_view(&e).team_scores, FeudTeamScores { gold: 70, coral: 0 });
    }

    /// Teams shuffle on a fresh Face-Off while a parked Jeopardy board holds
    /// points: those points stay with the players who won them, and later
    /// clues pay the new teams.
    #[test]
    fn pr164_r3_a_shuffle_mid_board_never_moves_earned_points() {
        let src = feud_board_source();
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee"), seat("eve"), seat("fay")];
        let mut e = to_jeopardy(&src, &seats);
        let (jat, fat) = (kind_at(&e, RoundKind::PersonalJeopardy)[0], kind_at(&e, RoundKind::FamilyFeud)[0]);
        let gold_before = e.run.as_ref().unwrap().teams_view().gold;
        let v1 = jwin(&mut e, &src, &seats, 0, 0, 0);
        jump_round(&mut e, &src, &seats, fat);
        // Shuffle until Gold's roster really changed.
        for _ in 0..8 {
            if feud_view(&e).teams.gold != gold_before {
                break;
            }
            feud(&mut e, SHUFFLE, &src, &seats).unwrap();
        }
        let gold_after = feud_view(&e).teams.gold;
        assert_ne!(gold_after, gold_before);
        jump_round(&mut e, &src, &seats, jat);
        assert_eq!(jeo(&e).picking_seat_id.as_deref(), Some("ann"));
        let v2 = jwin(&mut e, &src, &seats, 1, 1, 0);
        next(&mut e, &src, &seats);
        let want = BTreeMap::from([("ann".to_string(), v1), ("bob".to_string(), v2)]);
        assert_eq!(reveal_data(&e).points, want);
        assert_eq!(jeo(&e).player_scores, want);
    }

    // -----------------------------------------------------------------------
    // a Feud pot belongs to whoever earned it. Only a
    // successful steal moves it; control taps, a re-opened buzzer and a
    // missed steal never do, and settlement never asks who is in control.
    // -----------------------------------------------------------------------

    fn set_control(e: &mut ShowEngine, team: FeudTeam, src: &DeckSource, seats: &[SeatRef]) {
        feud(e, ShowGmCommand::ShowFeudSetControl { team, expect_version: None }, src, seats).unwrap();
    }

    const REOPEN: ShowGmCommand = ShowGmCommand::ShowFeudReopenBuzz { expect_version: None };

    /// The review's repro: Gold (Alex) flips 40, Alex leaves, Blair takes the
    /// open Gold place, the GM taps Coral then Gold (a corrected mis-tap) and
    /// ends the board. Alex earned it; Blair arrived after.
    #[test]
    fn pr164_r4_control_tapped_away_and_back_leaves_the_pot_with_its_earner() {
        let src = feud_board_source();
        let (alex, blair, bob) = (seat("guest-alex"), seat("guest-blair"), seat("bob"));
        let seats = [alex.clone(), bob.clone()];
        let mut e = to_board(&src, &seats);
        assert_eq!(feud_view(&e).teams.gold, vec!["guest-alex".to_string()]);
        set_control(&mut e, FeudTeam::Gold, &src, &seats);
        feud(&mut e, flip(0), &src, &seats).unwrap();
        guest_leaves(&mut e, "guest-alex", std::slice::from_ref(&bob));
        let after = [bob.clone(), blair.clone()];
        e.seats_changed(&ctx(&after));
        assert_eq!(feud_view(&e).teams.gold, vec!["guest-blair".to_string()]);
        set_control(&mut e, FeudTeam::Coral, &src, &after);
        set_control(&mut e, FeudTeam::Gold, &src, &after);
        next(&mut e, &src, &after);
        let each = 40 * FEUD_POINT_SCALE;
        assert_eq!(reveal_data(&e).points, BTreeMap::from([("guest-alex".to_string(), each)]));
        assert_eq!(feud_view(&e).winner_team, Some(FeudTeam::Gold));
        assert_eq!(e.scores().get("guest-alex"), Some(&each));
        assert_eq!(e.scores().get("guest-blair"), None);
    }

    /// A control tap mid-board is not a transfer: each team keeps the tiles
    /// it flipped while it had control, and the board's winner is the team
    /// that owns the larger share.
    #[test]
    fn pr164_r4_a_control_tap_mid_board_splits_the_pot_by_who_flipped() {
        let src = feud_board_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = to_board(&src, &seats);
        set_control(&mut e, FeudTeam::Gold, &src, &seats);
        feud(&mut e, flip(0), &src, &seats).unwrap();
        set_control(&mut e, FeudTeam::Coral, &src, &seats);
        feud(&mut e, flip(1), &src, &seats).unwrap();
        assert_eq!(feud_view(&e).round_bank, 70);
        next(&mut e, &src, &seats);
        let v = feud_view(&e);
        assert_eq!(reveal_data(&e).points, BTreeMap::from([("ann".to_string(), 400), ("bob".to_string(), 300)]));
        assert_eq!(v.winner_team, Some(FeudTeam::Gold), "the larger share wins the board");
        assert_eq!(v.team_scores, FeudTeamScores { gold: 40, coral: 30 });
        assert_eq!(reveal_data(&e).note.as_deref(), Some("Team Gold banks 40 points! Team Coral banks 30."));
    }

    /// The review's second repro: Gold flips 40, the GM re-opens the buzzer
    /// and ends the board before anyone buzzes. The 40 the TV shows is paid.
    #[test]
    fn pr164_r4_ending_with_the_buzzer_reopened_pays_the_bank() {
        let src = feud_board_source();
        let seats = [seat("ann"), seat("bob")];
        let mut e = to_board(&src, &seats);
        set_control(&mut e, FeudTeam::Gold, &src, &seats);
        feud(&mut e, flip(0), &src, &seats).unwrap();
        feud(&mut e, REOPEN, &src, &seats).unwrap();
        assert_eq!((feud_view(&e).control_team, feud_view(&e).round_bank), (None, 40));
        next(&mut e, &src, &seats);
        let v = feud_view(&e);
        assert_eq!(reveal_data(&e).points, BTreeMap::from([("ann".to_string(), 400)]));
        assert_eq!((v.winner_team, v.team_scores), (Some(FeudTeam::Gold), FeudTeamScores { gold: 40, coral: 0 }));
        assert_eq!(reveal_data(&e).note.as_deref(), Some("Team Gold banks 40 points!"));
    }

    /// Re-open, then the other team buzzes in: the buzz wins control, not the
    /// tiles Gold already flipped. A successful steal is the only transfer,
    /// to the stealing team's players at that moment; a missed steal is none.
    #[test]
    fn pr164_r4_only_a_successful_steal_moves_the_pot() {
        let src = feud_board_source();
        let (alex, blair, bob) = (seat("guest-alex"), seat("guest-blair"), seat("bob"));
        // Re-open, Coral buzzes and strikes out, Gold misses the steal: Gold keeps its 40.
        let seats = [alex.clone(), bob.clone()];
        let mut e = to_board(&src, &seats);
        set_control(&mut e, FeudTeam::Gold, &src, &seats);
        feud(&mut e, flip(0), &src, &seats).unwrap();
        feud(&mut e, REOPEN, &src, &seats).unwrap();
        let rid = round_id(&e);
        e.feud_buzz(&bob, &rid, &ctx(&seats)).unwrap();
        assert_eq!(feud_view(&e).control_team, Some(FeudTeam::Coral));
        for _ in 0..4 {
            feud(&mut e, STRIKE.clone(), &src, &seats).unwrap();
        }
        assert!(feud_view(&e).steal_missed);
        assert_eq!(reveal_data(&e).points, BTreeMap::from([("guest-alex".to_string(), 400)]));
        assert_eq!(feud_view(&e).winner_team, Some(FeudTeam::Gold));
        // Gold flips 40 and strikes out; Alex leaves, Blair takes the open Gold
        // place, and Coral (Bob) steals with 30: Bob takes all 70.
        let mut e = to_board(&src, &seats);
        set_control(&mut e, FeudTeam::Gold, &src, &seats);
        feud(&mut e, flip(0), &src, &seats).unwrap();
        for _ in 0..3 {
            feud(&mut e, STRIKE.clone(), &src, &seats).unwrap();
        }
        guest_leaves(&mut e, "guest-alex", std::slice::from_ref(&bob));
        let after = [bob.clone(), blair.clone()];
        e.seats_changed(&ctx(&after));
        feud(&mut e, flip(1), &src, &after).unwrap();
        assert_eq!(reveal_data(&e).points, BTreeMap::from([("bob".to_string(), 700)]));
        assert_eq!(feud_view(&e).winner_team, Some(FeudTeam::Coral));
        assert_eq!(feud_view(&e).team_scores, FeudTeamScores { gold: 0, coral: 70 });
        // Missed steal after a replacement: the departed earner is still paid.
        let mut e = to_board(&src, &seats);
        set_control(&mut e, FeudTeam::Gold, &src, &seats);
        feud(&mut e, flip(0), &src, &seats).unwrap();
        guest_leaves(&mut e, "guest-alex", std::slice::from_ref(&bob));
        e.seats_changed(&ctx(&after));
        for _ in 0..4 {
            feud(&mut e, STRIKE.clone(), &src, &after).unwrap();
        }
        assert_eq!(reveal_data(&e).points, BTreeMap::from([("guest-alex".to_string(), 400)]));
    }

    /// The property test's oracle for one board, written from the stated
    /// rules alone (it never reads `control`, `winnerTeam` or the engine's
    /// pot): every credit as it was earned (the team, the points, the players
    /// the TV showed on that team then). Only two things move points:
    /// earning (a flipped tile or a won clue) and a successful Feud steal,
    /// which hands the whole pot to the stealing team's players at that moment.
    #[derive(Debug, Default)]
    struct Ledger {
        credits: Vec<(FeudTeam, i64, Vec<String>)>,
    }

    impl Ledger {
        fn earn(&mut self, team: FeudTeam, points: i64, on_team: &[String]) {
            if points != 0 {
                self.credits.push((team, points, on_team.to_vec()));
            }
        }
        fn steal(&mut self, thief: FeudTeam, tile: i64, on_team: &[String]) {
            let pot = self.credits.iter().map(|c| c.1).sum::<i64>() + tile;
            self.credits.clear();
            self.earn(thief, pot, on_team);
        }
        fn totals(&self) -> FeudTeamScores {
            let mut t = FeudTeamScores::default();
            for (team, p, _) in &self.credits {
                t.add(*team, *p);
            }
            t
        }
        fn pay(&self, scale: i64) -> BTreeMap<String, i64> {
            let mut out: BTreeMap<String, i64> = BTreeMap::new();
            for (_, p, players) in &self.credits {
                for s in players {
                    *out.entry(s.clone()).or_default() += p * scale;
                }
            }
            out.retain(|_, p| *p != 0);
            out
        }
        /// The board's winner: the team owning the larger share; on a tie the
        /// team that earned last; an empty pot has none.
        fn winner(&self) -> Option<FeudTeam> {
            let t = self.totals();
            match t.gold.cmp(&t.coral) {
                std::cmp::Ordering::Greater => Some(FeudTeam::Gold),
                std::cmp::Ordering::Less => Some(FeudTeam::Coral),
                std::cmp::Ordering::Equal => self.credits.last().map(|c| c.0),
            }
        }
    }

    fn on_team(t: &FeudTeams, team: FeudTeam) -> Vec<String> {
        match team {
            FeudTeam::Gold => t.gold.clone(),
            FeudTeam::Coral => t.coral.clone(),
        }
    }

    /// Property: for random sequences of earn / leave / join / drop /
    /// shuffle / jump away / return / settle across two Feud boards and
    /// Personal Jeopardy, every board pays each player exactly the points
    /// banked while that player was on the earning team.
    #[test]
    fn pr164_r3_property_each_player_is_paid_exactly_what_they_earned_on_the_team() {
        let src = DeckSource { feud_boards: vec![board("b1", None), board("b2", None)], ..feud_board_source() };
        let (mut earned_any, mut churned) = (0, 0);
        // Coverage: control taps / buzzes / re-opens with a pot on the
        // board, boards that ended with the buzzer re-opened, split pots, steals.
        let (mut moved_control_over_pot, mut ended_reopened_with_pot, mut split_pots, mut steals) = (0, 0, 0, 0);
        for case in 0..400u64 {
            let mut rng = mix(0x5eed_0164, &case.to_string()) | 1;
            let mut roll = |n: usize| -> usize {
                rng ^= rng << 13;
                rng ^= rng >> 7;
                rng ^= rng << 17;
                (rng % n as u64) as usize
            };
            let roster: Vec<SeatRef> = ["ann", "bob", "cy", "dee"].map(seat).to_vec();
            let mut seats = roster.clone();
            let mut guests = 0;
            // Straight to Jeopardy: every board is still unplayed (a replay pays nothing).
            let mut e = ShowEngine::with_seed(case);
            gm(&mut e, ShowGmCommand::ShowJumpAct { phase: ShowPhase::Act3HotSeat }, &src, &seats).unwrap();
            let jat = kind_at(&e, RoundKind::PersonalJeopardy)[0];
            jump_round(&mut e, &src, &seats, jat);
            let feuds = kind_at(&e, RoundKind::FamilyFeud);
            let boards: Vec<usize> = feuds.iter().copied().chain([jat]).collect();
            let mut cur = jat;
            let mut owed: BTreeMap<usize, Ledger> = BTreeMap::new();
            let mut feud_banked = FeudTeamScores::default();
            let mut settled: BTreeSet<usize> = BTreeSet::new();
            let mut paid: BTreeMap<String, i64> = BTreeMap::new();
            let mut log: Vec<String> = Vec::new();
            for _ in 0..60 {
                let open = e.public_snapshot().view.step() != ShowStep::Reveal;
                let op = roll(10);
                log.push(format!("op{op}@{cur}"));
                match op {
                    // Earn (or, on a Feud board, a control change / steal).
                    0..=3 if open && cur == jat => {
                        let j = jeo(&e);
                        let free: Vec<(usize, usize)> = j
                            .categories
                            .iter()
                            .enumerate()
                            .flat_map(|(c, col)| col.clues.iter().enumerate().filter(|(_, k)| !k.solved).map(move |(r, _)| (c, r)))
                            .collect();
                        let (c, r) = free[roll(free.len())];
                        gm(&mut e, jpick(c, r), &src, &seats).unwrap();
                        let team = if roll(2) == 0 { FeudTeam::Gold } else { FeudTeam::Coral };
                        let j = jeo(&e);
                        let rep = seats.iter().find(|s| Some(&s.id) != j.cooldown_seat_id.as_ref() && Some(&s.id) != open_subject(&e).as_ref()).map(|s| s.id.clone());
                        if let Some(rep) = rep {
                            let rid = round_id(&e);
                            jbuzz(&mut e, &seat(&rep), &rid, &seats).unwrap();
                            let value = i64::from(j.active.unwrap().value);
                            owed.entry(cur).or_default().earn(team, value, &[rep]);
                            gm(&mut e, judge(true), &src, &seats).unwrap();
                            earned_any += 1;
                        } else {
                            gm(&mut e, JSKIP, &src, &seats).unwrap();
                        }
                        gm(&mut e, JBACK, &src, &seats).unwrap();
                    }
                    // Feud: control taps, buzzes, re-opens, strikes and missed
                    // steals touch no oracle state; a flip earns for the team
                    // the TV shows naming answers; a steal that lands takes all.
                    0..=3 if open => {
                        let v = feud_view(&e);
                        let pot = owed.entry(cur).or_default();
                        let team = if roll(2) == 0 { FeudTeam::Gold } else { FeudTeam::Coral };
                        let op = roll(8);
                        if !pot.credits.is_empty() && matches!((v.stage, op), (FeudStage::Faceoff, _) | (FeudStage::Playing, 0..=1) | (FeudStage::Steal, 1)) {
                            moved_control_over_pot += 1;
                        }
                        match (v.stage, op) {
                            (FeudStage::Faceoff, 0..=3) => {
                                let rep = if team == FeudTeam::Gold { v.faceoff_gold_seat_id.clone() } else { v.faceoff_coral_seat_id.clone() };
                                log.push(format!("buzz {team:?}"));
                                if let Some(rep) = rep {
                                    let rid = round_id(&e);
                                    let _ = e.feud_buzz(&seat(&rep), &rid, &ctx(&seats));
                                }
                            }
                            (FeudStage::Faceoff, _) | (FeudStage::Playing, 0) => {
                                log.push(format!("tap {team:?}"));
                                feud(&mut e, ShowGmCommand::ShowFeudSetControl { team, expect_version: None }, &src, &seats).unwrap();
                            }
                            (FeudStage::Playing | FeudStage::Steal, 1) => {
                                log.push("reopen".into());
                                feud(&mut e, REOPEN, &src, &seats).unwrap();
                            }
                            (FeudStage::Playing, 2) => {
                                log.push("strike out".into());
                                while feud_view(&e).stage == FeudStage::Playing {
                                    feud(&mut e, STRIKE.clone(), &src, &seats).unwrap();
                                }
                            }
                            (FeudStage::Steal, 2..=3) => {
                                log.push("steal missed".into());
                                feud(&mut e, STRIKE.clone(), &src, &seats).unwrap();
                            }
                            (FeudStage::Playing | FeudStage::Steal, _) => {
                                let hidden: Vec<usize> = v.tiles.iter().filter(|t| !t.revealed).map(|t| t.rank - 1).collect();
                                let tile = hidden[roll(hidden.len())];
                                let points = i64::from(e.host_cues().feud_board.unwrap().answers[tile].points);
                                // The team naming answers is the one the TV shows in
                                // control; on a steal, the other one.
                                let naming = v.control_team.expect("a team is naming answers");
                                if v.stage == FeudStage::Steal {
                                    steals += 1;
                                    log.push(format!("steal {points}"));
                                    pot.steal(naming.other(), points, &on_team(&v.teams, naming.other()));
                                } else {
                                    log.push(format!("flip {points} {naming:?}"));
                                    pot.earn(naming, points, &on_team(&v.teams, naming));
                                }
                                feud(&mut e, flip(tile), &src, &seats).unwrap();
                                earned_any += 1;
                            }
                            (FeudStage::Resolved, _) => {}
                        }
                    }
                    // A guest leaves for good.
                    4 => {
                        let gone: Vec<usize> = (0..seats.len()).filter(|i| seats[*i].id.starts_with("guest-")).collect();
                        if let Some(&i) = gone.get(roll(gone.len().max(1))) {
                            let id = seats.remove(i).id;
                            guest_leaves(&mut e, &id, &seats);
                            churned += 1;
                        }
                    }
                    // A new guest joins (dealt to the smaller team while a board is up).
                    5 => {
                        guests += 1;
                        seats.push(seat(&format!("guest-{guests}")));
                        e.seats_changed(&ctx(&seats));
                    }
                    // A family phone drops, or comes back (it keeps its seat and team).
                    6 => {
                        let r = &roster[roll(roster.len())];
                        match seats.iter().position(|s| s.id == r.id) {
                            Some(i) if seats.len() > 2 => {
                                seats.remove(i);
                            }
                            Some(_) => {}
                            None => seats.push(r.clone()),
                        }
                        e.seats_changed(&ctx(&seats));
                    }
                    // Shuffle on a Feud Face-Off (the only place it is offered).
                    7 if open && cur != jat => {
                        let _ = feud(&mut e, SHUFFLE, &src, &seats);
                    }
                    // Jump away to another unfinished board (or back).
                    8 => {
                        let to: Vec<usize> = boards.iter().copied().filter(|b| *b != cur && !settled.contains(b)).collect();
                        if let Some(&b) = to.get(roll(to.len().max(1))) {
                            jump_round(&mut e, &src, &seats, b);
                            cur = b;
                        }
                    }
                    // End the board on screen (whatever the buzzer is doing).
                    9 if open => {
                        if cur != jat && feud_view(&e).stage == FeudStage::Faceoff && owed.get(&cur).is_some_and(|p| !p.credits.is_empty()) {
                            ended_reopened_with_pot += 1;
                        }
                        next(&mut e, &src, &seats);
                    }
                    _ => {}
                }
                // A board that just ended pays exactly what its oracle owes.
                if !settled.contains(&cur) && matches!(e.public_snapshot().view.step(), ShowStep::Reveal) {
                    settled.insert(cur);
                    let pot = owed.remove(&cur).unwrap_or_default();
                    let want = pot.pay(if cur == jat { 1 } else { FEUD_POINT_SCALE });
                    assert_eq!(reveal_data(&e).points, want, "case {case}: {log:?}");
                    if cur == jat {
                        assert_eq!(jeo(&e).player_scores, want, "case {case}: {log:?}");
                    } else {
                        let v = feud_view(&e);
                        assert_eq!(v.winner_team, pot.winner(), "case {case}: {log:?}");
                        let t = pot.totals();
                        if t.gold > 0 && t.coral > 0 {
                            split_pots += 1;
                        }
                        let earners = v.earners.clone().expect("a resolved board names its earners");
                        for team in [FeudTeam::Gold, FeudTeam::Coral] {
                            let named: BTreeSet<String> = pot.credits.iter().filter(|c| c.0 == team).flat_map(|c| c.2.iter().cloned()).collect();
                            assert_eq!(on_team(&earners, team).into_iter().collect::<BTreeSet<_>>(), named, "case {case}: {log:?}");
                        }
                        feud_banked.add(FeudTeam::Gold, t.gold);
                        feud_banked.add(FeudTeam::Coral, t.coral);
                        assert_eq!(v.team_scores, feud_banked, "case {case}: {log:?}");
                    }
                    for (s, p) in want {
                        *paid.entry(s).or_default() += p;
                    }
                }
                // The board on screen shows exactly the oracle's team totals.
                if !settled.contains(&cur) {
                    let pot = owed.get(&cur);
                    let want = pot.map_or(FeudTeamScores::default(), Ledger::totals);
                    if cur == jat {
                        assert_eq!(jeo(&e).player_scores, pot.map_or_else(BTreeMap::new, |p| p.pay(1)), "case {case}: {log:?}");
                    } else {
                        assert_eq!(i64::from(feud_view(&e).round_bank), want.gold + want.coral, "case {case}: {log:?}");
                        assert_eq!(feud_view(&e).pot_by_team, want, "case {case}: {log:?}");
                    }
                }
            }
            let scores: BTreeMap<String, i64> = e.scores().into_iter().filter(|(_, v)| *v != 0).collect();
            assert_eq!(scores, paid, "case {case}: {log:?}");
        }
        assert!(earned_any > 1000 && churned > 100, "the sequences exercise earning ({earned_any}) and guest churn ({churned})");
        eprintln!("pr164 property coverage: control moved over a pot {moved_control_over_pot}, ended re-opened with a pot {ended_reopened_with_pot}, split pots {split_pots}, steals {steals}");
        assert!(
            moved_control_over_pot > 200 && ended_reopened_with_pot > 10 && split_pots > 10 && steals > 20,
            "the sequences exercise control over a pot ({moved_control_over_pot}), ending re-opened ({ended_reopened_with_pot}), split pots ({split_pots}) and steals ({steals})"
        );
    }

    #[test]
    fn der77_the_last_square_ends_the_board() {
        let src = DeckSource { members: members(), ..Default::default() };
        let seats = [seat("ann"), seat("bob")];
        let mut e = to_jeopardy(&src, &seats);
        let cats = jeo(&e).categories.len();
        for c in 0..cats {
            for r in 0..3 {
                gm(&mut e, jpick(c, r), &src, &seats).unwrap();
                gm(&mut e, JSKIP, &src, &seats).unwrap();
                assert!(gm(&mut e, JSKIP, &src, &seats).is_err(), "already revealed");
                gm(&mut e, JBACK, &src, &seats).unwrap();
            }
        }
        assert_eq!(e.public_snapshot().view.step(), ShowStep::Reveal, "the last Back to Board reveals the board");
        let rd = reveal_data(&e);
        assert!(rd.points.is_empty() && rd.winner_seat_ids.is_empty());
        assert_eq!(rd.note.as_deref(), Some("No points on the board this time"));
        assert_eq!(e.host_cues().next_hint, "Next: on to Act 5");
        next(&mut e, &src, &seats);
        assert_eq!(e.phase(), ShowPhase::Act5WrappedBingo);
    }

    #[test]
    fn der77_jeopardy_wire_names() {
        let cmd: ShowGmCommand = serde_json::from_value(json!({"type": "show-jeopardy-pick", "category": 1, "row": 2, "expectVersion": 4})).unwrap();
        assert!(matches!(cmd, ShowGmCommand::ShowJeopardyPick { category: 1, row: 2, expect_version: Some(4) }));
        assert_eq!(cmd.expect_version(), Some(4));
        for t in ["show-jeopardy-skip", "show-jeopardy-back"] {
            assert!(serde_json::from_value::<ShowGmCommand>(json!({"type": t})).is_ok(), "{t}");
        }
        assert!(serde_json::from_value::<ShowGmCommand>(json!({"type": "show-jeopardy-judge", "correct": true})).is_ok());
        assert!(serde_json::from_value::<ShowGmCommand>(json!({"type": "show-feud-swap-rep", "team": "coral"})).is_ok());
        let room: ShowRoomCommand = serde_json::from_value(json!({"type": "show-jeopardy-buzz", "roundId": "r1-a3-9", "clueSeq": 3})).unwrap();
        assert!(matches!(room, ShowRoomCommand::ShowJeopardyBuzz { clue_seq: 3, .. }));
        assert!(serde_json::from_value::<ShowRoomCommand>(json!({"type": "show-jeopardy-buzz", "roundId": "r1-a3-9"})).is_err(), "a buzz names its clue");
        assert!(serde_json::from_value::<ShowRoomCommand>(json!({"type": "show-jeopardy-pick", "category": 0, "row": 0})).is_err(), "GM only");
        assert_eq!(serde_json::to_value(RoundKind::PersonalJeopardy).unwrap(), "personal_jeopardy");
        assert_eq!(serde_json::to_value(JeopardyPhase::Clue).unwrap(), "clue");
    }


    // -----------------------------------------------------------------------
    // Jeopardy privacy, 1-per-team rooms, rebounds,
    // clue-bound buzzes, multi-target Most Likely ballots, Unicode redaction
    // -----------------------------------------------------------------------

    /// The open clue's subject per the GM's key.
    fn open_subject(e: &ShowEngine) -> Option<String> {
        let h = e.host_cues().jeopardy_board?;
        h.categories.get(h.active_category?)?.clues.get(h.active_row?)?.subject_seat_id.clone()
    }

    /// The first square whose clue is about `who` (GM key), as (category, row).
    fn square_about(e: &ShowEngine, who: &str) -> (usize, usize) {
        let h = e.host_cues().jeopardy_board.unwrap();
        h.categories
            .iter()
            .enumerate()
            .find_map(|(c, cat)| cat.clues.iter().position(|k| k.subject_seat_id.as_deref() == Some(who)).map(|r| (c, r)))
            .unwrap_or_else(|| panic!("no clue about {who}"))
    }

    #[test]
    fn pr158_public_clue_text_never_names_its_answer() {
        let members: Vec<(String, String)> =
            [("ann", "Ann Marie"), ("bob", "BOB"), ("cy", "CY"), ("dee", "DEE"), ("eve", "İa"), ("fay", "SS")].iter().map(|(i, n)| (i.to_string(), n.to_string())).collect();
        let mut src = DeckSource {
            members: members.clone(),
            nicknames: BTreeMap::from([("ann".to_string(), "Nanners".to_string())]),
            prompts: vec![
                quote("p1", "ann", PromptCategory::Quote, "When ANN MARIE burned dinner", "Nanners never cooks again, says Marie"),
                quote("p2", "bob", PromptCategory::Quote, "Bob's birthday", "I am the captain now, bob out"),
                quote("p3", "cy", PromptCategory::Quote, "", "Where are the snacks"),
                quote("p4", "dee", PromptCategory::BragOrDisaster, "Dee's worst moment", "dee set the toaster on fire: İaİK ß SS"),
                quote("p5", "ann", PromptCategory::InsideJoke, "Ann's joke", "The llama incident (ask Nanners)"),
                quote("p6", "cy", PromptCategory::AwardNomination, "Award for Cy", "Best nap of 2026"),
            ],
            ..Default::default()
        };
        src.feud.who_wrote_that = vec![crate::feud::WhoWroteThatRound {
            id: "w1".into(),
            prompt: "Who said it?".into(),
            quote: "Marie hid the remote".into(),
            author_member_id: "ann".into(),
            decoy_member_ids: vec![],
        }];
        src.survey_questions = vec![SurveyQuestion {
            id: "z".into(),
            kind: SurveyQuestionKind::Scenario,
            prompt: "Zombies! What does Cy do?".into(),
            choices: vec!["Run".into(), "Hide".into()],
            allow_custom_answer: true,
        }];
        let pick = |m: &str, c: u32, custom: Option<&str>| SurveyAnswer { selected_choice: Some(c), custom_answer: custom.map(Into::into), target_member_id: None, ..ml_answer("z", m, "") };
        src.survey_answers = vec![pick("cy", 0, Some("cy hides in the fridge")), pick("bob", 1, None), pick("dee", 1, None)];
        let names = |id: &str| -> Vec<&str> {
            match id {
                "ann" => vec!["ann marie", "ann", "marie", "nanners"],
                "bob" => vec!["bob"],
                "cy" => vec!["cy"],
                _ => vec!["dee"],
            }
        };
        let words = |t: &str| t.to_lowercase().split(|c: char| !c.is_alphanumeric()).map(str::to_string).collect::<Vec<_>>();
        let named = |text: &str, id: &str| {
            let w = words(text);
            names(id).iter().any(|n| {
                let n: Vec<String> = words(n);
                w.windows(n.len()).any(|x| x == n.as_slice())
            })
        };
        let board = jeopardy_play::build_board(&src, &members, &[], &BTreeSet::new(), 5);
        let mut about = 0;
        for k in board.iter().flat_map(|c| &c.clues) {
            let Some(id) = k.subject.as_deref() else { continue };
            about += 1;
            assert!(!named(&k.clue, id), "the clue names its answer {id}: {}", k.clue);
            assert!(k.clue.contains("___") || !["ann", "bob", "dee"].contains(&id) || k.clue.contains("snacks"), "{}", k.clue);
        }
        assert!(about >= 6, "every submitted clue checked ({about})");
        // On screen: the clue about ann is blanked on the TV and every phone, whole on the GM's key.
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = to_jeopardy(&src, &seats);
        let h = e.host_cues().jeopardy_board.unwrap();
        let (c, r) = h
            .categories
            .iter()
            .enumerate()
            .find_map(|(c, cat)| cat.clues.iter().position(|k| k.subject_seat_id.as_deref() == Some("ann") && k.clue.contains("never cooks")).map(|r| (c, r)))
            .expect("ann's quote is on the board");
        gm(&mut e, jpick(c, r), &src, &seats).unwrap();
        let j = jeo(&e);
        let clue = j.active.as_ref().unwrap().clue.clone();
        assert_eq!(clue, "“___ never cooks again, says ___” (When ___ burned dinner)");
        let wire = serde_json::to_string(&e.public_snapshot()).unwrap();
        for n in ["Ann Marie", "ANN MARIE", "Nanners", "Marie"] {
            assert!(!wire.contains(n), "{n} leaked to the room: {wire}");
        }
        let key = &e.host_cues().jeopardy_board.unwrap().categories[c].clues[r];
        assert_eq!((key.answer.as_str(), key.subject_name.as_deref()), ("Ann Marie", Some("Ann Marie")), "the GM's key keeps the answer");
    }

    #[test]
    fn pr158_redaction_is_unicode_safe() {
        let r = |text: &str, names: &[&str]| jeopardy_play::redact(text, &names.iter().map(|n| n.to_string()).collect::<Vec<_>>());
        // `İ` lowercases to two chars and the Kelvin sign to `k`: no panic, valid UTF-8.
        assert_eq!(r("İaİK", &["İa"]), "İaİK", "not a whole word");
        assert_eq!(r("İa İK", &["İa"]), "___ İK");
        assert_eq!(r("İaİK", &["İaİk"]), "___");
        assert_eq!(r("\u{212A}EVIN said hi", &["Kevin"]), "___ said hi");
        for (text, names) in [("ß STRASSE ss", &["ß", "SS"][..]), ("İİİ", &["İ", "İİ"]), ("ẞ", &["ß"]), ("", &["x"]), ("ab", &[""])] {
            let out = r(text, names);
            assert!(std::str::from_utf8(out.as_bytes()).is_ok(), "{text:?} -> {out:?}");
        }
        assert_eq!(r("ß STRASSE ss", &["SS"]), "ß STRASSE ___");
        assert_eq!(r("Annual report from Ann's desk", &["Ann"]), "Annual report from ___'s desk", "whole words only");
        assert_eq!(r("Jo Ann and Ann", &["Jo Ann", "Ann"]), "___ and ___", "the longest name first");
    }

    #[test]
    fn pr158_one_per_team_room_never_empties_a_rep_slot() {
        let src = jeopardy_source();
        // 1-vs-1: ann is Gold, bob is Coral.
        let seats = [seat("ann"), seat("bob")];
        let mut e = to_jeopardy(&src, &seats);
        let at = square_about(&e, "ann");
        gm(&mut e, jpick(at.0, at.1), &src, &seats).unwrap();
        assert_eq!(open_subject(&e).as_deref(), Some("ann"));
        assert!(jeo(&e).tried_seat_ids.is_empty());
        assert_eq!(e.jeopardy_subject(&seats), None, "no lockout notice when the subject is their team's only phone");
        let wire = serde_json::to_string(&e.public_snapshot()).unwrap();
        assert!(!wire.contains("subject") && !wire.contains("\"answer\""), "{wire}");
        let rid = round_id(&e);
        assert_eq!(jbuzz(&mut e, &seats[0], &rid, &seats), Ok(Outcome::Changed), "the subject plays for their team");
        // A teammate joins Gold: from the next clue about ann, she sits it out again.
        gm(&mut e, judge(true), &src, &seats).unwrap();
        gm(&mut e, JBACK, &src, &seats).unwrap();
        let four = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = to_jeopardy(&src, &four);
        let at = square_about(&e, "ann");
        gm(&mut e, jpick(at.0, at.1), &src, &four).unwrap();
        assert_eq!(e.jeopardy_subject(&four[..3]).unwrap().0, "ann");
        assert_eq!(e.jeopardy_subject(&four).map(|(s, ..)| s).as_deref(), Some("ann"));
        let rid = round_id(&e);
        assert_eq!(jbuzz(&mut e, &four[0], &rid, &four), Err(ShowError::AuthorLocked));
    }

    #[test]
    fn pr158_a_solo_player_buzzes_on_their_own_board_and_clue() {
        // Family Feud: dee wrote the board and is the only phone.
        let solo = [seat("dee")];
        let mut e = to_board(&feud_board_source(), &solo);
        assert_eq!(feud_view(&e).faceoff_gold_seat_id.as_deref(), Some("dee"));
        let rid = round_id(&e);
        assert_eq!(e.feud_buzz(&solo[0], &rid, &ctx(&solo)), Ok(Outcome::Changed));
        assert_eq!(feud_view(&e).stage, FeudStage::Playing);
        // Personal Jeopardy: a clue about ann, with ann alone in the room.
        let src = jeopardy_source();
        let solo = [seat("ann")];
        let mut e = to_jeopardy(&src, &solo);
        let at = square_about(&e, "ann");
        gm(&mut e, jpick(at.0, at.1), &src, &solo).unwrap();
        assert!(jeo(&e).cooldown_seat_id.is_none());
        assert_eq!(e.jeopardy_subject(&solo), None);
        let rid = round_id(&e);
        assert_eq!(jbuzz(&mut e, &solo[0], &rid, &solo), Ok(Outcome::Changed));
        assert_eq!(jeo(&e).phase, JeopardyPhase::Answering);
    }

    #[test]
    fn d39_cooldown_lifts_when_only_two_remain() {
        let src = DeckSource::default();
        let seats = [seat("ann"), seat("bob"), seat("cy")];
        let mut e = to_jeopardy(&src, &seats);
        jwin(&mut e, &src, &seats, 0, 0, 0);
        let rid = round_id(&e);
        gm(&mut e, jpick(0, 1), &src, &seats).unwrap();
        assert_eq!(jeo(&e).cooldown_seat_id.as_deref(), Some("ann"));
        e.seats_changed(&ctx(&seats[..2]));
        assert!(jeo(&e).cooldown_seat_id.is_none());
        jbuzz(&mut e, &seats[0], &rid, &seats[..2]).unwrap();
        gm(&mut e, judge(false), &src, &seats[..2]).unwrap();
        assert!(jbuzz(&mut e, &seats[2], &rid, &seats[..2]).is_err());
        jbuzz(&mut e, &seats[1], &rid, &seats[..2]).unwrap();
    }

    #[test]
    fn pr158_one_char_nickname_is_redacted() {
        let members = vec![("ann".to_string(), "Ann Able".to_string())];
        let nicks = BTreeMap::from([("ann".to_string(), "Q".to_string())]);
        let words = jeopardy_play::name_words("ann", &members, &nicks);
        assert!(words.iter().any(|w| w == "Q"), "{words:?}");
        assert_eq!(jeopardy_play::redact("Q and Ann took the scenic route", &words), "___ and ___ took the scenic route");
        assert_eq!(jeopardy_play::redact("Q took the quick route", &words), "___ took the quick route");
    }

    #[test]
    fn d39_when_everyone_misses_the_previous_picker_keeps_control() {
        let src = DeckSource::default();
        let seats = [seat("ann"), seat("bob")];
        let mut e = to_jeopardy(&src, &seats);
        let rid = round_id(&e);
        gm(&mut e, jpick(0, 0), &src, &seats).unwrap();
        for s in &seats {
            jbuzz(&mut e, s, &rid, &seats).unwrap();
            gm(&mut e, judge(false), &src, &seats).unwrap();
        }
        assert_eq!(jeo(&e).phase, JeopardyPhase::Revealed);
        assert_eq!(jeo(&e).last_result.unwrap().winner_seat_id, None);
        gm(&mut e, JBACK, &src, &seats).unwrap();
        assert_eq!(jeo(&e).picking_seat_id.as_deref(), Some("ann"));
    }

    #[test]
    fn pr158_a_buzz_for_a_skipped_clue_never_claims_the_next() {
        let src = DeckSource { members: members(), ..Default::default() };
        let seats = [seat("ann"), seat("bob"), seat("cy"), seat("dee")];
        let mut e = to_jeopardy(&src, &seats);
        let rid = round_id(&e);
        gm(&mut e, jpick(0, 0), &src, &seats).unwrap();
        let a = jeo(&e).active.unwrap().clue_seq;
        gm(&mut e, JSKIP, &src, &seats).unwrap();
        gm(&mut e, JBACK, &src, &seats).unwrap();
        gm(&mut e, jpick(0, 1), &src, &seats).unwrap();
        let b = jeo(&e).active.unwrap().clue_seq;
        assert!(b > a);
        let wire = serde_json::to_string(&e.public_snapshot()).unwrap();
        assert!(wire.contains(&format!("\"clueSeq\":{b}")), "{wire}");
        let gold = seats[0].clone();
        assert_eq!(e.jeopardy_buzz(&gold, &rid, a, &ctx(&seats)), Err(ShowError::StaleRound), "the delayed buzz from clue A");
        assert_eq!(jeo(&e).phase, JeopardyPhase::Clue);
        assert_eq!(e.jeopardy_buzz(&gold, &rid, b, &ctx(&seats)), Ok(Outcome::Changed));
        assert_eq!(jeo(&e).buzzed_seat_id.as_deref(), Some(gold.id.as_str()));
    }

    #[test]
    fn pr158_most_likely_feud_counts_every_person_a_ballot_names() {
        let mut src = feud_source();
        src.feud = FeudBank::default();
        src.survey_questions =
            vec![SurveyQuestion { id: "ml".into(), kind: SurveyQuestionKind::MostLikely, prompt: "Most likely to nap?".into(), choices: vec![], allow_custom_answer: false }];
        // An imported Forms ballot from ann names bob AND cy; her repeat for bob counts once.
        src.survey_answers = vec![ml_answer("ml", "ann", "bob"), ml_answer("ml", "ann", "cy"), ml_answer("ml", "ann", "bob"), ml_answer("ml", "dee", "cy")];
        let deck = ShowDeck::build(&src, 1, 7);
        let AnswerKey::Board { answers, most_likely: true, .. } = &deck.hot_seat[0].key else { panic!("a Most Likely board") };
        let board: Vec<(&str, u32)> = answers.iter().map(|a| (a.label.as_str(), a.points)).collect();
        assert_eq!(board, [("CY", 67), ("BOB", 33)]);
    }
}
