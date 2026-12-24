
import type { AvatarConfig, MediaKind } from "./index";

export type ShowPhase =
  | "lobby"
  | "act1_receipts"
  | "act2_freeze_frame"
  | "act3_hot_seat"
  | "act4_save_2026"
  | "act5_wrapped_bingo"
  | "finale_awards";

export type CoopStageId = "switchboard" | "vault";
export type ShowReaction = "crushed_it" | "next_year" | "goalpost_move" | "applause";

/**
 * D-27 Act 3 (Hot Seat) Family Feud kinds:
 * - `who_wrote_that`: guess the author from family members, or type a name for a
 *   non-player. The reveal gives the correct choice or names the person in its note.
 * - `survey_says`: the top 4 clustered pre-show answers, vote counts hidden;
 *   the reveal adds `correctChoiceId` (#1 answer), `surveyCounts`, `surveyTotal`.
 */
export type FeudRoundKind = "who_wrote_that" | "survey_says";

/**
 * DER-76 Act 3 kinds:
 * - `spot_the_minority`: a Would You Rather where only 1–2 people picked one
 *   side before the show. Everyone guesses from the same family ballot with picks hidden.
 * - `read_the_room`: a Would You Rather with a real split; players bet on
 *   the side the family picked (choices `c0`/`c1` = the two sides).
 * - `family_feud`: a host-paced Family Feud board (`QuizView.feud`): no
 *   choices, no countdown, no `livePicks`; the two Face-Off reps buzz in with `show-feud-buzz`.
 * The first two reveal `RevealData.surveySplit`.
 *
 * DER-77: `personal_jeopardy` closes Act 3: one host-paced board of clues about the family
 * (`QuizView.jeopardy`); the two reps buzz with `show-jeopardy-buzz`. `scenario` is never
 * scheduled any more (kept so old fixtures still parse).
 *
 * DER-79: `finish_sentence`: everyone finishes a starter sentence on their phone
 * (`show-sentence-submit`), then votes for the funniest ending (`show-sentence-vote`);
 * host-paced, its state in `QuizView.sentence`.
 */
export type ReadTheRoomKind = "read_the_room" | "spot_the_minority";

export type RoundKind =
  | "who_submitted"
  | "guess_caption"
  | "caption_this"
  | "fake_caption"
  | "funny_prompt"
  | "crowd_pick"
  | "photo_date"
  | "open_wall"
  | "freeze_frame"
  | "wyr"
  | "scenario"
  | "most_likely"
  /** DER-78 Act 5: "How many 2026 goals did [Name] crush?" Up to 4 count-bracket choices before that card is stamped. */
  | "goal_guess"
  | FeudRoundKind
  | ReadTheRoomKind
  | "family_feud"
  | "personal_jeopardy"
  | "finish_sentence";

/** Every `ShowPrompt.kind` the server can send (same as `RoundKind` since D-27 Track Q2). */
export type ShowRoundKind = RoundKind;

/**
 * DER-110: Act 3 plays in phases, in this order, one kind at a time. Survey
 * results rounds join their kind's phase (Spot the Minority / Read the Room:
 * Would You Rather; whose answer is this: Finish the Sentence; the family's
 * verdict and Most Likely To boards: Most Likely To).
 */
export type HotSeatPhase = "would_you_rather" | "finish_sentence" | "most_likely" | "family_feud" | "personal_jeopardy";

export const HOT_SEAT_PHASES: readonly HotSeatPhase[] = [
  "would_you_rather",
  "finish_sentence",
  "most_likely",
  "family_feud",
  "personal_jeopardy",
];

/** The phase title on the TV's phase card and in the GM's round list. */
export const HOT_SEAT_PHASE_TITLES: Record<HotSeatPhase, string> = {
  would_you_rather: "Would You Rather",
  finish_sentence: "Finish the Sentence",
  most_likely: "Most Likely To",
  family_feud: "Family Feud",
  personal_jeopardy: "Personal Jeopardy",
};

// ---------------------------------------------------------------------------
// Client → server
// ---------------------------------------------------------------------------

export type ShowAnswerPayload =
  | { choiceId: string; text?: never; dayOfYear?: never }
  | { dayOfYear: number; choiceId?: never; text?: never }
  | { text: string; choiceId?: never; dayOfYear?: never };

/**
 * Player show messages on `/ws/room` (seated sockets only; otherwise `not_seated`).
 * `roundId` names one visit to a round (a replayed round gets `…#v2`); an
 * answer for an earlier visit is `stale_round`. Re-submitting before the
 * reveal replaces the answer privately (ack + GM cues, no `show-state`) —
 * except a Hot Seat vote, whose `livePicks` re-broadcast (D-26); after it:
 * `answers_closed`.
 */
export type ShowRoomClientMessage =
  | ({ type: "show-submit-answer"; roundId: string } & ShowAnswerPayload)
  /**
   * Shared Orders: this phone's member of squad `controlId` (a `CoopSquad.id`) did its one action
   * (lever pulled, button tapped, crank spun, pad held for 2 s, pumped 5 times, 3 switches flipped or slider slid;
   * the phone times and counts the gesture), so
   * Send true on completion or safety-pad down, false on safety-pad release. `missionVisit` is the `coopState.missionVisit` and `attempt` the squad's
   * `attempt` of the frame it acted on. Squad ids restart every visit, so an action from another visit is
   * `stale_round` (a missing `missionVisit` is `invalid_input`); one for another (or a missing) attempt, an ended squad,
   * or a squad this seat is not in counts for nothing (no error, no miss). A refused action's `error` reply
   * echoes this `missionVisit` (see `RoomServerMessage`).
   */
  | { type: "show-coop-input"; stage: "switchboard"; controlId: string; value: boolean; missionVisit: number; attempt: number }
  | { type: "show-coop-input"; stage: "vault"; controlId: "mash"; value: true | number }
  /**
   * This phone is in Simple Mode (`true`) or Full (`false`). Send it when the phone takes its seat and
   * on every switch, any time in the show; a squad with a Simple phone gets the longer sync window. Never
   * changes `version`.
   */
  | { type: "show-play-mode"; simple: boolean }
  | { type: "show-react"; reaction: ShowReaction }
  /**
   * DER-76: hit the Family Feud buzzer on the open board (`roundId` of its prompt). Only
   * the faceoff takes a buzz (later ones change nothing); the board's author gets
   * `author_locked`. DER-77: only the two Face-Off reps may buzz (`not_rep`). Never
   * changes `version`.
   */
  | { type: "show-feud-buzz"; roundId: string }
  /**
   * DER-77: buzz on the open Personal Jeopardy clue. Only the two reps may (`not_rep`);
   * the member the clue is about gets `author_locked` (unless they hold their team's rep
   * slot: alone on their team, they play it); a later buzz changes nothing. `clueSeq` is
   * the open clue's (`JeopardyActiveClue.clueSeq`): a buzz for another clue is
   * `stale_round`, so a late buzz from a skipped clue never claims the next one. Never
   * changes `version`.
   */
  | { type: "show-jeopardy-player-pick"; roundId: string; category: number; row: number }
  | { type: "show-jeopardy-buzz"; roundId: string; clueSeq: number }
  /**
   * Write or revise a prediction or ending within the given maxChars while the
   * round is `writing`. Answered with `show-answer-accepted` (`{ kind: "text" }`). Never
   * changes `version`.
   */
  | { type: "show-sentence-submit"; roundId: string; text: string }
  /**
   * Vote for one entry on the ballot while `voting` (a later vote replaces it).
   * Your own entry is `self_vote`. Answered with `show-answer-accepted` (`{ kind: "choice" }`).
   */
  | { type: "show-sentence-vote"; roundId: string; entryId: string }
  /**
   * DER-109: a phone sitting a survey-results round out (`show-sitting-out`) taps its decoy
   * "lock in". It counts toward `answeredCount` and the all-in beat like a guess, so the count
   * never tells a guesser from a sit-out; it scores nothing and records no pick. Answered with
   * `show-sitting-out` (`lockedIn: true`). Never changes `version`.
   */
  | { type: "show-sit-out-lock-in"; roundId: string };

export type BingoAction =
  | { action: "next_member" }
  | { action: "select_member"; memberId: string }
  /** Reveals every square (DER-111: also "skip to the end" of the goal walk). */
  | { action: "stamp_all" }
  | { action: "spotlight_cell"; cellIndex: number }
  /** DER-111: reveal the goal walk's next row now. Does nothing once the card is all shown. */
  | { action: "stamp_next" };

export type ShowGmClientMessage =
  /**
   * With `expectVersion`, the start only applies while the show is still at that version (a late tap
   * from a second remote can't replace a run that already started). Without it, a start (re)starts the show.
   */
  | { type: "show-start"; expectVersion?: number }
  | { type: "show-jump-act"; phase: ShowPhase }
  /** `expectVersion`: refused (`stale_version`) unless the show is still at that version — double-click safe. */
  | { type: "show-next"; expectVersion: number }
  | { type: "show-reveal"; expectVersion: number }
  | { type: "show-skip"; expectVersion: number }
  | { type: "show-unfreeze"; expectVersion: number }
  /** Send `expectVersion` so a double tap skips the switchboard OR launches the vault, never both. */
  | { type: "show-force-launch"; expectVersion: number }
  /** DER-108: versioned, so a double tap (or a tap racing the goal walk) reveals once. */
  | ({ type: "show-bingo-action"; expectVersion: number } & BingoAction)
  | { type: "show-reset-lobby" }
  /** D-24: freeze (`true`) / resume (`false`) the open round's countdown. `wrong_step` when untimed. */
  | { type: "show-timer-pause"; paused: boolean; expectVersion: number }
  /** D-24: add time to the open round (server clamps to 1s–2min per click, 10 min on the clock). */
  | { type: "show-timer-extend"; addMs: number; expectVersion: number }
  /**
   * D-29: turn the post-reveal auto-advance on/off (default on). `/ws/gm`
   * ONLY — `/ws/room` refuses it with `invalid_message`.
   */
  | { type: "show-set-auto-advance"; enabled: boolean }
  /**
   * Mission Control stops waiting on this seat (a phone that went quiet);
   * it is dealt into no more squads this visit. `invalid_input` for a seat that never
   * played this visit, `wrong_step` outside Mission Control.
   */
  | { type: "show-coop-excuse"; seatId: string }
  /**
   * DER-76 Family Feud board (Act 3 `family_feud` round): flip tile `tile` (0-based rank),
   * charge a strike, hand control to a team, re-open the buzzer, reveal the rest after it
   * resolves, or reshuffle Gold/Coral. `wrong_step` off a board.
   */
  | { type: "show-feud-reveal"; tile: number; expectVersion: number }
  | { type: "show-feud-strike"; expectVersion: number }
  | { type: "show-feud-set-control"; team: FeudTeam; expectVersion: number }
  | { type: "show-feud-reopen-buzz"; expectVersion: number }
  | { type: "show-feud-reveal-all"; expectVersion: number }
  | { type: "show-feud-shuffle-teams"; expectVersion: number }
  /**
   * DER-77 "🔄 Swap Rep": `team`'s buzzer passes to its next eligible teammate (Feud
   * Face-Off, or a Jeopardy clue before anyone buzzed). `invalid_input` otherwise.
   */
  | { type: "show-feud-swap-rep"; team: FeudTeam; expectVersion: number }
  /** DER-77 Personal Jeopardy: open square (`category` column, `row` 0–2 = 200/400/600). */
  | { type: "show-jeopardy-pick"; category: number; row: number; expectVersion: number }
  /** The rep who buzzed was right (value to their team) or wrong (one rebound for the other team). */
  | { type: "show-jeopardy-judge"; correct: boolean; expectVersion: number }
  /** "⏭️ Reveal & Skip": nobody gets it; the answer goes public. */
  | { type: "show-jeopardy-skip"; expectVersion: number }
  /** Back to the board (after the last square, this reveals the board). End Jeopardy = `show-next`. */
  | { type: "show-jeopardy-back"; expectVersion: number }
  /**
   * DER-79: open round `roundIndex` (0-based, `HostCues.rounds`) of the current quiz act
   * (Acts 1–3) right away. `invalid_input` past the end, `wrong_step` outside Acts 1–3.
   */
  | { type: "show-jump-round"; roundIndex: number; expectVersion: number };

// ---------------------------------------------------------------------------
// DER-79 Finish the Sentence
// ---------------------------------------------------------------------------

export type SentenceStage = "writing" | "voting" | "revealed";

/** One ending on the ballot. Who wrote it (and the votes) appear only once revealed. */
export interface SentenceEntryView {
  realCaption?: boolean;
  voterNames?: string[];
  /** Opaque (`e0`, `e1`, …), dealt in a secret shuffle when voting opens. */
  id: string;
  /** 1-based ballot number. */
  number: number;
  text: string;
  seatId?: string;
  name?: string;
  votes?: number;
  crowned?: true;
}

/** `QuizView.sentence` on a `finish_sentence`, `open_wall` or `freeze_frame` round. */
export interface SentencePublicState {
  maxChars?: number;
  stage: SentenceStage;
  /** "Submitted by [Name]": who pitched the starter (absent for a built-in). */
  starterBy?: string;
  submittedSeatIds: string[];
  votedSeatIds: string[];
  /** Seats that joined during the all-in beat: they watch this round (absent when none). */
  spectatorSeatIds?: string[];
  /** Empty while writing; anonymous while voting; signed once revealed. */
  entries: SentenceEntryView[];
  /** Everyone's in: the round moves on by itself in a moment. */
  allIn?: true;
}

/** GM only: every ending with its author and votes so far. */
export interface SentenceHostEntry {
  id?: string;
  seatId: string;
  name: string;
  text: string;
  votes: number;
}

export interface SentenceHostBoard {
  stage: SentenceStage;
  entries: SentenceHostEntry[];
}

/** DER-79: one round in the GM's "Jump to round" strip. */
export interface RoundOutline {
  index: number;
  kind: RoundKind;
  title: string;
  /** DER-110: the Act 3 phase (absent in Acts 1–2). */
  phase?: HotSeatPhase;
}

/** Points: per vote an ending gets, and the crown bonus for the most-voted. */
export const SENTENCE_VOTE_POINTS = 200;
export const SENTENCE_CROWN_POINTS = 300;
export const MAX_SENTENCE_ENDING_CHARS = 100;

// ---------------------------------------------------------------------------
// DER-76 Family Feud boards
// ---------------------------------------------------------------------------

export type FeudTeam = "gold" | "coral";
/** faceoff → (buzz / set control) → playing → (3 strikes) → steal → resolved. */
export type FeudStage = "faceoff" | "playing" | "steal" | "resolved";
/** Board points × this = each winning-team member's score. */
export const FEUD_POINT_SCALE = 10;
export const FEUD_STRIKES = 3;

/** One answer slot; `label`/`points` only once flipped. */
export interface FeudTile {
  /** 1-based (the number on the tile). */
  rank: number;
  revealed: boolean;
  label?: string;
  points?: number;
}

/** The public board (`QuizView.feud` on a `family_feud` round). */
export interface FeudBoardView {
  stage: FeudStage;
  tiles: FeudTile[];
  strikes: number;
  /** Board points flipped so far. */
  roundBank: number;
  controlTeam?: FeudTeam;
  buzzedSeatId?: string;
  /** Who pitched it: their buzzer is locked. */
  authorSeatId?: string;
  authorName?: string;
  winnerTeam?: FeudTeam;
  stealMissed?: true;
  teams: { gold: string[]; coral: string[] };
  /** Board points each team banked this run. */
  teamScores: { gold: number; coral: number };
  /**
   * This board's pot by the team that owns it (sums to `roundBank`). Only a successful steal moves
   * banked points, so both are non-zero when each team flipped tiles while it had control.
   */
  potByTeam?: { gold: number; coral: number };
  /** Resolved boards: the seats each team's share is paid to (departed earners in `departedSeats`). */
  earners?: { gold: string[]; coral: string[] };
  /** DER-77: the Face-Off reps: only they can buzz (they rotate every board). */
  faceoffGoldSeatId?: string;
  faceoffCoralSeatId?: string;
  /** DER-77: `most_likely` = built from a pregame Most Likely To question. Absent: a pitched board. */
  source?: "most_likely";
}

/** `/ws/gm` only: the whole answer key of the board on screen. */
export interface FeudHostBoard {
  answers: Array<{ label: string; points: number }>;
  /** 0-based ranks already flipped. */
  flipped: number[];
}

// ---------------------------------------------------------------------------
// DER-77 Personal Jeopardy
// ---------------------------------------------------------------------------

/** Clue values by row. */
export const JEOPARDY_VALUES = [200, 400, 600, 800] as const;

/**
 * board → (pick) → clue → (rep buzz) → answering → (correct) → revealed → (back) → board
 * answering → (wrong) → rebound (other team's rep) → revealed; clue → (skip) → revealed;
 * `done`: the board's reveal.
 */
export type JeopardyPhase = "board" | "clue" | "answering" | "rebound" | "revealed" | "done";

export interface JeopardySquare {
  value: number;
  solved: boolean;
  /** Who answered it (absent: nobody did). */
  winnerTeam?: FeudTeam;
}

export interface JeopardyColumn {
  title: string;
  clues: JeopardySquare[];
}

/** The open clue as the room sees it (never its answer, nor who it is about). */
export interface JeopardyActiveClue {
  category: number;
  row: number;
  categoryTitle: string;
  value: number;
  clue: string;
  /** Photo Receipts: the photo on the TV. */
  media?: ShowMedia;
  /** This opening of the clue (counts up with every pick); a phone tags its `show-jeopardy-buzz` with it. */
  clueSeq: number;
}

export interface JeopardyResult {
  winnerTeam?: FeudTeam;
  seatId?: string;
  value: number;
}

/** The public board (`QuizView.jeopardy` on a `personal_jeopardy` round). */
export interface JeopardyPublicState {
  phase: JeopardyPhase;
  categories: JeopardyColumn[];
  /** Whose pick it is (the last team to answer right; Gold first). */
  pickingTeam: FeudTeam;
  pickingSeatId?: string;
  active?: JeopardyActiveClue;
  /** The reps while a clue is up (absent: that team has nobody eligible). */
  faceoffGoldSeatId?: string;
  faceoffCoralSeatId?: string;
  buzzedSeatId?: string;
  buzzedTeam?: FeudTeam;
  /** Teams that already missed the open clue. */
  triedTeams?: FeudTeam[];
  /** Only once the clue is over (`revealed`). */
  revealedAnswer?: string;
  nominatorName?: string;
  lastResult?: JeopardyResult;
  cluesLeft: number;
  teams: { gold: string[]; coral: string[] };
  /** Jeopardy points each team won on this board. */
  teamScores: { gold: number; coral: number };
}

export interface JeopardyHostClue {
  value: number;
  clue: string;
  answer: string;
  subjectSeatId?: string;
  subjectName?: string;
  media?: ShowMedia;
  solved: boolean;
}

/** `/ws/gm` only: the whole Personal Jeopardy answer key. */
export interface JeopardyHostBoard {
  categories: Array<{ title: string; clues: JeopardyHostClue[] }>;
  activeCategory?: number;
  activeRow?: number;
}

// ---------------------------------------------------------------------------
// Public (spoiler-safe) show state
// ---------------------------------------------------------------------------

export interface ShowMedia {
  mediaId: string;
  kind: MediaKind;
  /** GM-listener URL (`/api/gm/media/:id/file`); carries no member id. */
  url: string;
  /** Freeze Frame: pause point in seconds. */
  freezeAtSec?: number;
}

export interface ShowChoice {
  /** Opaque `c0`, `c1`, … assigned after a seeded shuffle. */
  id: string;
  label: string;
  /** Set when the choice is a family member (avatar). */
  memberId?: string;
}

/** What players see while a round is open. Never contains the answer. */
export interface ShowPrompt {
  roundId: string;
  /** Hot Seat rounds may carry a `FeudRoundKind` (D-27). */
  kind: RoundKind;
  title: string;
  body?: string;
  media?: ShowMedia;
  choices: ShowChoice[];
  allowText: boolean;
  /** D-27 Who Wrote That?!: the anonymous quote (never its author). */
  quote?: string;
  /** Goal Count Guess: the seat whose card it is. They sit it out (`author_locked`). */
  cardOwnerSeatId?: string;
  /** DER-110: the Act 3 phase this round belongs to (absent in Acts 1–2). */
  phase?: HotSeatPhase;
  /** DER-110: true on the first round of a phase: the TV shows the phase title card first. */
  phaseOpens?: boolean;
  /**
   * DER-109: a survey-results round (the question was answered before the show and is
   * never re-asked): how many family members answered it. Whoever the round is about
   * sits it out; only their phone is told (`show-sitting-out`).
   */
  surveyRespondents?: number;
}

export interface ChoiceTally {
  choiceId: string;
  label: string;
  count: number;
}

/** Where one seat's final accepted answer sends its chibi at the reveal (D-22). */
export type RevealSeatPick =
  | { kind: "date"; dayOfYear: number }
  | { kind: "choice"; choiceId: string }
  | { kind: "text" };

/** DER-76: one side of the family's pre-show Would You Rather split (Read the Room / Spot the Minority). */
export interface SurveySplitSide {
  /** Read the Room: the matching choice (`c0` / `c1`). */
  choiceId?: string;
  label: string;
  count: number;
  /** Whole percent; the sides add up to 100. */
  percent: number;
  members: Array<{ memberId: string; name: string }>;
}

/** Who a seat on a reveal was, kept once that seat left the room (a guest's seat is gone from `players`). */
export interface RevealMember {
  name: string;
  avatar: AvatarConfig;
}

export interface RevealData {
  actualDate?: string;
  correctChoiceId?: string;
  /** DER-78 Goal Count Guess: the card's real crushed-goal count. */
  actualValue?: number;
  note?: string;
  /** Live votes from the room. */
  tally: ChoiceTally[];
  /** Hot Seat: the family's pre-submitted Unhinged Survey answers (Side A/B counts). */
  surveyTally?: ChoiceTally[];
  /** Anonymous custom scenario answers from the survey. */
  customAnswers: string[];
  textAnswers: Array<{ seatId: string; text: string }>;
  /** Majority pick(s); on a Most-Likely-To card, the Hot Seat winner. */
  majorityChoiceIds: string[];
  winnerSeatIds: string[];
  /** Exactly what this reveal added to `scores` (`{}` on a replayed round). */
  points: Record<string, number>;
  /** The round was already scored earlier this run (the GM jumped back). */
  alreadyScored?: true;
  /** Seat id → final accepted pick for this round visit; abstainers and spectators are absent. */
  seatPicks: Record<string, RevealSeatPick>;
  /** D-27 Survey Says!: choice id → pre-show respondents who gave that answer. */
  surveyCounts?: Record<string, number>;
  /** D-27 Survey Says!: how many people answered the prompt ("7 OF 9 SAID: PASSPORT!"). */
  surveyTotal?: number;
  /** Seats this reveal names that have since left the room, so the TV still draws their name and face. */
  departedSeats?: Record<string, RevealMember>;
  /** DER-76 Read the Room / Spot the Minority: the pre-show split, side A then side B. */
  surveySplit?: SurveySplitSide[];
  /**
   * DER-109: the round opened straight to this reveal (nobody here could guess it), so the TV
   * shows its phase's title card (`prompt.phaseOpens`) on the reveal instead.
   */
  openedToReveal?: true;
}

/** Acts 1–3 and Act 5's Goal Count Guess: `intro` → open round → reveal → next round … */
export type QuizView<Open extends string, Reveal extends string> =
  | { step: "intro"; roundIndex: number; totalRounds: number; answeredSeatIds: string[] }
  | {
      step: Open;
      roundIndex: number;
      totalRounds: number;
      prompt: ShowPrompt;
      answeredSeatIds: string[];
      /** Set instead of `answeredSeatIds` while a seat secretly sits the round out (Act 3 results rounds): who answered would give away who sits out, so only the count is public. */
      answeredCount?: number;
      feud?: FeudBoardView;
      jeopardy?: JeopardyPublicState;
      sentence?: SentencePublicState;
    }
  | {
      step: Reveal;
      roundIndex: number;
      totalRounds: number;
      prompt: ShowPrompt;
      answeredSeatIds: string[];
      revealData: RevealData;
      feud?: FeudBoardView;
      jeopardy?: JeopardyPublicState;
      sentence?: SentencePublicState;
    };

/** @deprecated D-30: stage 1 is Mission Control (`CoopState.gadgets` / `orders`); kept for old fixtures. */
export interface CoopControl {
  id: string;
  label: string;
  kind: "switch" | "dial";
  value: boolean | number;
  assignedSeatId?: string;
  target?: boolean | number;
  onTarget?: boolean;
}

/** @deprecated D-30: never sent. */
export type CoopMeter = "power" | "stability";

/** @deprecated D-30: never sent (the D-26 coupled switchboard). */
export type CoopRuleSpec =
  | { kind: "switches_on"; count: number }
  | { kind: "pair"; a: string; b: string; same: boolean }
  | { kind: "dial_sum"; a: string; b: string; total: number; boostBy: string; boost: number }
  | { kind: "dial_relation"; a: string; b: string; relation: "half" | "less"; by: number };

/** @deprecated D-30: never sent. */
export type CoopRule = CoopRuleSpec & { id: string; meter: CoopMeter; satisfied: boolean; current?: number };

/**
 * Shared Orders: the one big control a squad works together. `hold`: keep a finger on the pad for 2 s.
 * DER-75: `pump`: pump it 5 times; `switches`: flip all 3 switches on; `slider`: slide the igniter all the way across.
 */
export type ControlKind = "lever" | "button" | "crank" | "hold" | "pump" | "switches" | "slider";

/**
 * Where one squad's task is.
 * - `open`: waiting for every member to act within `windowMs` of the first action.
 * - `sputter`: the attempt fell out of sync (the funny miss beat); the same squad then retries as `attempt + 1`.
 * - `success`: the cheer beat (a fuel chunk); then the squads reshuffle.
 */
export type SquadPhase = "open" | "sputter" | "success";

export interface SquadMember {
  control: ControlKind;
  holder: boolean;
  seatId: string;
  name: string;
  /** This member's action landed in the current attempt. */
  acted: boolean;
}

/** One squad's task. Public: the TV calls it out and every phone in it lights up. */
export interface CoopSquad {
  orderKind: "sequence" | "hold_unlock" | "all_hands";
  holdingLost: boolean;
  /** Unique within the visit; a fresh id every time squads are dealt. */
  id: string;
  control: ControlKind;
  members: SquadMember[];
  /** 1-based; a retry after a sputter is the next attempt of the SAME squad. */
  attempt: number;
  phase: SquadPhase;
  /**
   * How far apart the members' actions may land (server clock): 2500 ms, or 3500 ms in a Cozy show or when
   * any member's phone is in Simple Mode. Fixed by the attempt's first action.
   */
  windowMs: number;
  /** Once the first member acted (while `open`): how long the rest still have. */
  windowLeftMs?: number;
}

/** A seat the tank is still waiting on: it has not been in a successful squad yet. */
export interface CoopWaiting {
  seatId: string;
  name: string;
  /** The phone dropped; it stops blocking after a short grace (20 s). */
  offline?: boolean;
}

/**
 * Mission Control's fuel tank. It only moves forward: `filling` -> `held` -> `full` (or straight to `full`).
 * - `filling`: each squad success adds a chunk, `tasksToFill` grows with late joiners; a miss never moves the fuel.
 * - `held`: the fuel is in but `waitingOn` still names someone; fuel (99) and `tasksToFill` are frozen. It leaves only for `full`, once nobody is waited on.
 * - `full`: latched at 100; nothing changes and nobody is waited on.
 * The TV, the GM remote and the phones render their tank cues from this alone.
 */
export type CoopTank = "filling" | "held" | "full";

export interface CoopState {
  /** One public order while the crew is playing. */
  orders: CoopSquad[];
  /**
   * Which Mission Control visit this state belongs to: the wall-clock ms the
   * stage opened at (at least one past the previous visit). It changes only
   * when Mission Control is (re)entered and never repeats, not even across a
   * server restart (a GM toggle that bumps `version` mid-stage leaves it
   * alone), so per-visit bookkeeping keys on it and switchboard inputs echo
   * it. `0`: not opened yet.
   */
  missionVisit: number;
  /** 0-100; each squad success adds 100 / `tasksToFill` (only while `tank` is `filling`). */
  fuel: number;
  fuelTarget: 100;
  tasksDone: number;
  tasksMissed: number;
  /** Successes that fill the tank (2 per player, 6-24). Frozen once `tank` leaves `filling`. */
  tasksToFill: number;
  /** Where the tank is (see {@link CoopTank}). */
  tank: CoopTank;
  /**
   * Who the tank is still waiting on, in join order (absent = nobody).
   * Once the fuel is in, the tank is `held` until it is empty.
   */
  waitingOn?: CoopWaiting[];
  /** @deprecated D-30: never sent; see `gadgets`. */
  controls?: CoopControl[];
  /** @deprecated D-30: never sent. */
  rules?: CoopRule[];
  /** @deprecated D-30: equals `fuel` (old screens and the GM chip). */
  power: number;
  /** @deprecated D-30: equals `fuel`. */
  stability: number;
  /**
   * D-26: the goal is met (stage 1: a full tank; vault: charged) and the
   * `RR_COOP_ADVANCE_DELAY_MS` beat (default 1.2s) before the server advances
   * or launches by itself is running.
   */
  advancing?: true;
  switchboardCleared: boolean;
  switchboardForced: boolean;
  vaultCharge: number;
  vaultTarget: number;
  vaultCharged: boolean;
  launched: boolean;
  launchForced: boolean;
  contributorSeatIds: string[];
}

export type BingoCellState = "hidden" | "done" | "not_done";

export interface BingoSpotlight {
  memberIndex: number;
  totalMembers: number;
  memberId?: string;
  memberName: string;
  cells: Array<{ index: number; text: string; state: BingoCellState; freeSpace?: true }>;
  spotlightCell?: number;
  /** Complete rows/columns/diagonals: every cell revealed done or a free space. */
  revealedLines: number;
  reactions: Partial<Record<ShowReaction, number>>;
}

export type AwardId =
  | "champion"
  | "receipts_detective"
  | "fastest_finger"
  | "hive_mind"
  | "hot_seat_magnet"
  | "button_masher"
  | "toot_monarch"
  | "crown_keeper"
  | "chatterbox"
  | "night_owl"
  | "bingo_crusher"
  | "crowd_favorite"
  | "survivor";

export interface Award {
  id: AwardId;
  title: string;
  blurb: string;
  /** `place` 1 = gold; ties share a place. `seatId` is absent for chat names with no matching member. */
  winners: Array<{ seatId?: string; name: string; value: number; place: number }>;
}

export interface PersonalAward {
  awardId: AwardId;
  title: string;
  blurb: string;
}

export type ShowView =
  | { phase: "lobby"; step: "idle" }
  | ({ phase: "act1_receipts" } & QuizView<"prompt", "reveal">)
  | ({ phase: "act2_freeze_frame"; surveyMode?: boolean } & QuizView<"frozen", "unfrozen_reveal">)
  | ({ phase: "act3_hot_seat" } & QuizView<"vote", "reveal">)
  | { phase: "act4_save_2026"; step: "intro" | "stage1_switchboard" | "stage2_vault_launch" | "launched"; coopState: CoopState }
  | ({
      phase: "act5_wrapped_bingo";
      /**
       * How many Goal Bingo cards the act plays; 0: the show skips straight to the Finale.
       * DER-78: each card gets one Goal Count Guess (`goal_guess` → `goal_guess_reveal`) right before
       * its `bingo_spotlight`, so `totalRounds` equals this.
       */
      bingoCards?: number;
    } & QuizView<"goal_guess", "goal_guess_reveal">)
  | { phase: "act5_wrapped_bingo"; step: "bingo_spotlight"; bingoSpotlight: BingoSpotlight }
  | { phase: "finale_awards"; step: "podium"; awards: Award[]; personalAwards: Record<string, PersonalAward>;
      superlatives?: { award: string; nomineeName: string; nominatorName: string; nominatorMemberId?: string }[];
      highlights?: { text: string; authorName: string; authorMemberId?: string }[];
      lore?: string[];
    };

/**
 * D-24 authoritative round countdown (open quiz rounds only: Acts 1–3 and
 * Act 5 Goal Count Guess; 45s choice, 60s write-in). `remainingMs` is exact as of
 * the frame; the server re-sends it only on change (open, pause/resume,
 * extend, all-in, reveal), so clients interpolate down while `!paused`.
 * When every connected seat has answered, `allIn` marks the 1.5s
 * "Everyone's in!" beat before the server reveals by itself (the same
 * version-guarded path as `show-reveal`); it also reveals at 0.
 */
export interface RoundTimer {
  totalMs: number;
  remainingMs: number;
  paused: boolean;
  allIn?: true;
}

/** D-29 post-reveal countdown to the automatic `show-next` (never `allIn`). */
export interface AdvanceTimer {
  totalMs: number;
  remainingMs: number;
  paused: boolean;
}

/** In `LobbySnapshot.showState` (join/reconnect, `/api/room/info`) and every `show-state` broadcast. */
export type ShowStateSnapshot = ShowView & {
  /** Bumps on every host transition (incl. D-24 pause/extend and auto-reveal), never on player input. Echo it as `expectVersion`. */
  version: number;
  /** Points by seat (member id). */
  scores: Record<string, number>;
  /** D-24: present only while a quiz round is open. */
  roundTimer?: RoundTimer;
  autoAdvance?: boolean;
  /**
   * D-29: present only while a scored quiz reveal (`act1_receipts/reveal`,
   * `act2_freeze_frame/unfrozen_reveal`, `act3_hot_seat/reveal`,
   * `act5_wrapped_bingo/goal_guess_reveal`) counts down to the automatic
   * `show-next` (env `RR_REVEAL_ADVANCE_MS`, default 7s). `show-timer-pause`
   * / `show-timer-extend` act on it during the reveal; the room-wide pause
   * holds it too. Interpolate like `roundTimer`.
   */
  advanceTimer?: AdvanceTimer;
  /**
   * DER-111: present only while the server walks an Act 5 card (the Goal Bingo spotlight right after
   * its Goal Count Guess), revealing one row at a time, top to bottom. Follows the Auto-advance switch;
   * `show-timer-pause` and the room-wide pause hold it; `stamp_next` / `stamp_all` step or skip it.
   */
  goalWalk?: GoalWalk;
  livePicks?: Record<string, RevealSeatPick>;
};

/** DER-111: the goal walk's countdown to its next row (never what the row holds). */
export interface GoalWalk {
  /** The row (0 = top) the next step reveals. */
  nextRow: number;
  /** Rows still to reveal, the next one included. */
  left: number;
  timer: AdvanceTimer;
}

export type ShowStep = ShowView["step"];

export type AnswerView =
  | { kind: "date"; dayOfYear: number }
  | { kind: "choice"; choiceId: string }
  | { kind: "text"; text: string };

/**
 * DER-123: `/ws/host` only (the paired host phone): the judging slice of `HostCues`, so the host can rule on a
 * spoken answer from the couch. The open Family Feud board's answers and points, and the open Personal Jeopardy
 * clue's response; nothing else (no live answers, tallies, clue subjects or authors). Never on `/ws/room`.
 */
export interface HostKey {
  /** The show version this key describes. */
  version: number;
  phase: ShowPhase;
  roundId?: string;
  feud?: FeudHostBoard;
  jeopardy?: { category: number; row: number; value: number; answer: string };
}

/** `/ws/gm` only: the answer key for the host before the reveal. */
export interface HostCues {
  version: number;
  phase: ShowPhase;
  step: ShowStep;
  roundId?: string;
  correctChoiceId?: string;
  /** Every choice the reveal accepts as correct (Spot the Minority with two secret pickers has two). */
  correctChoiceIds?: string[];
  correctLabel?: string;
  actualValue?: number;
  surveyTally?: ChoiceTally[];
  note?: string;
  liveAnswers: Array<{ seatId: string; answer: AnswerView }>;
  /** Goal Bingo: indices of achieved cells on the spotlighted card. */
  bingoDoneCells: number[];
  nextHint: string;
  /** DER-76: the board's full answer key while a Family Feud round is up. */
  feudBoard?: FeudHostBoard;
  /** DER-77: the Personal Jeopardy answer key (and who each clue is about). */
  jeopardyBoard?: JeopardyHostBoard;
  /** DER-79: every Finish the Sentence ending with its author (GM only). */
  sentenceBoard?: SentenceHostBoard;
  /** DER-79: the current quiz act's running order (the "Jump to round" strip). */
  rounds?: RoundOutline[];
  /** DER-109: the seats the open survey-results round is about (they sit it out; GM only). */
  sittingOut?: string[];
}

export type ShowServerMessage =
  | { type: "show-state"; show: ShowStateSnapshot; rev: number }
  /** Sent ONLY to `/ws/gm` sockets (on connect and on every show change). */
  | { type: "show-host-cues"; cues: HostCues; rev: number }
  /** DER-123: sent ONLY to the paired host phone's `/ws/host` socket (on connect and on every show change). */
  | { type: "show-host-key"; key: HostKey; rev: number }
  | { type: "show-reaction"; memberId: string; name: string; reaction: ShowReaction; targetMemberId: string | null }
  /** Direct to the answering socket. */
  | { type: "show-answer-accepted"; roundId: string; answer: AnswerView }
  /**
   * DER-77: direct to the phone of the member the open Jeopardy clue is about (square
   * `category`/`row` of round `roundId`), so only they see "That's about you". Never broadcast.
   */
  | { type: "show-jeopardy-subject"; roundId: string; category: number; row: number }
  /** DER-79: direct to a phone while Finish the Sentence is voting: its own ballot entry ("Your entry"). */
  | { type: "show-sentence-mine"; roundId: string; entryId: string }
  /**
   * DER-109: direct to the phone of a member an Act 3 survey-results round is about (the
   * author of a write-in, the family's voters): they sit `roundId` out
   * (their answer is refused `author_locked`). `lockedIn`: the phone tapped its decoy lock-in
   * (`show-sit-out-lock-in`). Never broadcast.
   */
  | { type: "show-sitting-out"; roundId: string; lockedIn: boolean }
  /**
   * Direct to the phone of a seat that joined (or another phone took over) after `roundId`
   * opened: it answers from the next round (its answer is refused `joined_late`). Never broadcast.
   */
  | { type: "show-joined-late"; roundId: string };

/** Error codes a show command can be answered with (`{ type: "error", code, message }`). */
export type ShowErrorCode =
  | "show_not_running"
  | "deck_unavailable"
  | "stale_version"
  | "wrong_step"
  | "stale_round"
  | "answers_closed"
  | "invalid_answer"
  | "invalid_input"
  | "not_your_control"
  | "unknown_member"
  | "bad_cell"
  | "not_seated"
  | "invalid_message"
  /** DER-76: the board's author tried to buzz in (DER-77: or the Jeopardy clue's subject). */
  | "author_locked"
  /** DER-77: only the team's Face-Off rep can buzz in. */
  | "not_rep"
  /** DER-79: nobody votes for their own Finish the Sentence ending. */
  | "self_vote"
  /** Joined during the all-in beat; watching this round. */
  | "spectating"
  /** This phone left another seat holding the open round's ballot: this seat answers from the next round. */
  | "joined_late";

export interface ShowLineup {
  acts: { title: string; roundCount: number; rounds: { kind: string; title: string }[] }[];
}

export interface CustomClue {
  clue: string;
  answer: string;
  subjectMemberId?: string;
  nominatorName?: string;
  mediaId?: string;
  promptId?: string;
}

export interface CustomBoard {
  categories: { title: string; clues: CustomClue[] }[];
}
