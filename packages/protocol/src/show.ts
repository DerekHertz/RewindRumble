/**
 * Phase 3 & 4 live show contract (host-paced). Rust: `crates/server/src/show.rs`
 * (engine) and `crates/server/src/lobby.rs` (wiring). Served on `/ws/room` and
 * `/ws/gm` only (GM listener, port 3001); the submit port (3002) never mounts them.
 *
 * Rules the server enforces:
 * - Only `/ws/gm` changes the phase, step, `version` or scores. `/ws/room`
 *   cannot even parse a host command (`invalid_message`).
 * - Spoiler safety by construction: `ShowPrompt` has no answer field; answer
 *   keys exist only in `RevealData` (reveal steps) and in `show-host-cues`
 *   (sent to `/ws/gm` sockets only).
 * - Answers, scores and stats are keyed by seat (member id), so they survive
 *   a phone reconnecting and reclaiming its seat.
 * - Lobby play (`move`, `jump`, `emote`, `swap-hat`, GM `set-qr-snapped`)
 *   keeps working in every phase (D-18).
 */

import type { MediaKind } from "./index";

export type ShowPhase =
  | "lobby"
  | "act1_receipts"
  | "act2_freeze_frame"
  | "act3_hot_seat"
  | "act4_save_2026"
  | "act5_wrapped_bingo"
  | "finale_awards";

export type OverUnderSide = "over" | "under";
export type CoopStageId = "switchboard" | "vault";
export type ShowReaction = "crushed_it" | "next_year" | "goalpost_move" | "applause";

/**
 * D-27 Act 3 (Hot Seat) Family Feud kinds:
 * - `who_wrote_that`: an anonymous pre-show `quote`; the 4 choices are family
 *   members (author + 3 decoys). The author is only in `RevealData.correctChoiceId`.
 * - `survey_says`: the top 4 clustered pre-show answers, vote counts hidden;
 *   the reveal adds `correctChoiceId` (#1 answer), `surveyCounts`, `surveyTotal`.
 */
export type FeudRoundKind = "who_wrote_that" | "survey_says";

export type RoundKind =
  | "who_submitted"
  | "guess_caption"
  | "funny_prompt"
  | "crowd_pick"
  | "freeze_frame"
  | "wyr"
  | "scenario"
  | "most_likely"
  | "over_under"
  | FeudRoundKind;

/** Every `ShowPrompt.kind` the server can send (same as `RoundKind` since D-27 Track Q2). */
export type ShowRoundKind = RoundKind;

// ---------------------------------------------------------------------------
// Client → server
// ---------------------------------------------------------------------------

/**
 * Exactly one answer field (the server answers `invalid_answer` otherwise);
 * the `never` keys make the compiler refuse zero or two of them.
 */
export type ShowAnswerPayload =
  | { choiceId: string; text?: never; overUnder?: never }
  | { text: string; choiceId?: never; overUnder?: never }
  | { overUnder: OverUnderSide; choiceId?: never; text?: never };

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
   * D-30: `controlId` is a `CoopGadget.id` the phone owns (see `CoopGadget` for each kind's value).
   * `missionVisit` is the `coopState.missionVisit` of the frame the move was made on: gadget and order ids
   * restart every visit, so a move from another visit is `stale_round` (and a missing one `invalid_input`).
   * A refused move's `error` reply echoes this `missionVisit` (see `RoomServerMessage`).
   * `orderId` is the live order on this gadget the move was made for (`null`: none was showing; a crank or
   * squeeze total names the order its count belongs to). A move completes only the order it names, and only
   * while that order is still live on this gadget: one for an order that has ended is dropped quietly (no
   * error, no miss), so it can never score the gadget's next order.
   * `seq` (dial only; optional, so older clients still work): this phone's send number for the dial, higher
   * than any it sent before. The server applies a dial move only when `seq` is above the gadget's `dialAck`,
   * then reports it as the new `dialAck`; a lower or repeated `seq` changes nothing, so a late or re-sent value
   * never undoes a newer one.
   */
  | { type: "show-coop-input"; stage: "switchboard"; controlId: string; value: boolean | number; missionVisit: number; orderId: string | null; seq?: number }
  | { type: "show-coop-input"; stage: "vault"; controlId: "mash"; value: true | number }
  | { type: "show-react"; reaction: ShowReaction };

export type BingoAction =
  | { action: "next_member" }
  | { action: "select_member"; memberId: string }
  | { action: "stamp_all" }
  | { action: "spotlight_cell"; cellIndex: number };

/**
 * Host show commands, accepted ONLY on `/ws/gm`. `show-start` and
 * `show-reset-lobby` always bump `version`, so a click queued against the
 * previous run is refused.
 */
export type ShowGmClientMessage =
  | { type: "show-start" }
  | { type: "show-jump-act"; phase: ShowPhase }
  /** `expectVersion`: refused (`stale_version`) unless the show is still at that version — double-click safe. */
  | { type: "show-next"; expectVersion?: number }
  | { type: "show-reveal"; expectVersion?: number }
  | { type: "show-skip"; expectVersion?: number }
  | { type: "show-unfreeze"; expectVersion?: number }
  /** Send `expectVersion` so a double tap skips the switchboard OR launches the vault, never both. */
  | { type: "show-force-launch"; expectVersion?: number }
  | ({ type: "show-bingo-action" } & BingoAction)
  | { type: "show-reset-lobby" }
  /** D-24: freeze (`true`) / resume (`false`) the open round's countdown. `wrong_step` when untimed. */
  | { type: "show-timer-pause"; paused: boolean; expectVersion?: number }
  /** D-24: add time to the open round (server clamps to 1s–2min per click, 10 min on the clock). */
  | { type: "show-timer-extend"; addMs: number; expectVersion?: number }
  /**
   * D-29: turn the post-reveal auto-advance on/off (default on). `/ws/gm`
   * ONLY — `/ws/room` refuses it with `invalid_message`.
   */
  | { type: "show-set-auto-advance"; enabled: boolean }
  /**
   * #95: Mission Control stops waiting on this seat (a phone that went quiet);
   * it gets no more orders this visit. `invalid_input` for a seat that never
   * played this visit, `wrong_step` outside Mission Control.
   */
  | { type: "show-coop-excuse"; seatId: string };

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
  /** Over/Under: the line, always `n + 0.5`. */
  line?: number;
  unit?: string;
  /** D-27 Who Wrote That?!: the anonymous quote (never its author). */
  quote?: string;
}

export interface ChoiceTally {
  choiceId: string;
  label: string;
  count: number;
}

/** Where one seat's final accepted answer sends its chibi at the reveal (D-22). */
export type RevealSeatPick =
  | { kind: "choice"; choiceId: string }
  | { kind: "over_under"; side: OverUnderSide }
  | { kind: "text" };

export interface RevealData {
  correctChoiceId?: string;
  correctSide?: OverUnderSide;
  actualValue?: number;
  note?: string;
  /** Live votes from the room. */
  tally: ChoiceTally[];
  /** Hot Seat: the family's pre-submitted Unhinged Survey answers (Side A/B counts). */
  surveyTally?: ChoiceTally[];
  sideTally?: { over: number; under: number };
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
}

/** Acts 1–3 and Act 5's Over/Under: `intro` → open round → reveal → next round … */
export type QuizView<Open extends string, Reveal extends string> =
  | { step: "intro"; roundIndex: number; totalRounds: number; answeredSeatIds: string[] }
  | { step: Open; roundIndex: number; totalRounds: number; prompt: ShowPrompt; answeredSeatIds: string[] }
  | { step: Reveal; roundIndex: number; totalRounds: number; prompt: ShowPrompt; answeredSeatIds: string[]; revealData: RevealData };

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

/** D-30 Mission Control gadget kinds (one phone never has two of a kind). */
export type GadgetKind = "crank" | "lever" | "big_button" | "squeeze" | "dial" | "wire";

/**
 * D-30: a chunky gadget on one phone. Only its owner's phone receives it;
 * the TV never does. Input: `show-coop-input` stage `switchboard`,
 * `controlId` = `id` (crank: full turns; lever: `true`; big_button: `true`
 * after a 2s hold; squeeze: taps in the burst; dial: 0-10; wire: index into
 * `wireColors` the plug was dropped on).
 */
export interface CoopGadget {
  id: string;
  /** The owner; only this seat's phone renders it. */
  seatId: string;
  kind: GadgetKind;
  /** Goofy name from the Cozy / Unhinged bank, e.g. "Turbo Noodle". */
  label: string;
  /** Dial only: where it points now (0-10). */
  dialValue?: number;
  /**
   * Dial only: the highest `seq` the server has applied to this dial this visit (0: none yet). The phone shows
   * its own value until this reaches its latest send, then shows `dialValue`.
   */
  dialAck?: number;
  /** Wire only: this phone's socket colors, e.g. ["red","blue","green"]. */
  wireColors?: string[];
}

export interface OrderWant {
  kind: GadgetKind;
  /** crank: full turns; squeeze: taps. */
  count?: number;
  /** dial: 0-10. */
  value?: number;
  /** wire: the socket color. */
  color?: string;
}

/**
 * D-30: an order shouted from one phone (`shownToSeatId`) for another phone's
 * gadget (`ownerSeatId`; the same seat only when one phone is connected).
 * `text` / `want` reach ONLY the holder's phone: the owner's phone learns that
 * its gadget is wanted (and the countdown), the TV only who holds an order.
 */
export interface CoopOrder {
  id: string;
  gadgetId: string;
  /** Who must act. */
  ownerSeatId: string;
  /** Whose phone shows the text. */
  shownToSeatId: string;
  /** e.g. "Uncle Dave: CRANK THE TURBO NOODLE 3 TIMES!" (holder only). */
  text?: string;
  /** What counts as done (holder only). */
  want?: OrderWant;
  totalMs: number;
  remainingMs: number;
}

/** D-30: a finished order for the TV ticker (newest first). */
export interface CoopOrderResult {
  id: string;
  ownerSeatId: string;
  shownToSeatId: string;
  gadgetLabel: string;
  kind: GadgetKind;
  /** `false`: it ran out of time (a miss). */
  done: boolean;
}

/**
 * #95: a seat the tank is still waiting on. Every seat has to shout an order
 * that someone else then filled AND fill someone else's order on its own gadget.
 */
export interface CoopWaiting {
  seatId: string;
  name: string;
  /** Nobody has filled an order this seat held yet: it has to read one out loud. */
  needsShout: boolean;
  /** It has not filled someone else's order on its own gadget yet. */
  needsWork: boolean;
  /** The phone dropped; it stops blocking after a short grace (20 s). */
  offline?: boolean;
}

/**
 * #98: Mission Control's fuel tank. It only moves forward: `filling` -> `held` -> `full` (or straight to `full`).
 * - `filling`: done orders add fuel, a miss drains a little, `ordersToFill` grows with late joiners.
 * - `held`: the fuel is in but `waitingOn` still names someone; fuel (99) and `ordersToFill` are frozen and a miss
 *   drains nothing. It leaves only for `full`, once nobody is waited on.
 * - `full`: latched at 100; nothing changes and nobody is waited on.
 * The TV, the GM remote and the phones render their tank cues from this alone.
 */
export type CoopTank = "filling" | "held" | "full";

export interface CoopState {
  /**
   * D-30 Mission Control (stage 1). The server always sends these; they are
   * optional only for pre-D-30 fixtures. `gadgets` is this phone's own (empty
   * on the TV); `orders` are the live ones this viewer may see.
   */
  gadgets?: CoopGadget[];
  orders?: CoopOrder[];
  /**
   * Which Mission Control visit this state belongs to: the wall-clock ms the
   * stage opened at (at least one past the previous visit). It changes only
   * when Mission Control is (re)entered and never repeats, not even across a
   * server restart (a GM toggle that bumps `version` mid-stage leaves it
   * alone), so per-visit bookkeeping keys on it and switchboard inputs echo
   * it. `0`: not opened yet.
   */
  missionVisit?: number;
  /** 0-100; a done order adds 100 / `ordersToFill`, a miss takes 3 (both only while `tank` is `filling`). */
  fuel?: number;
  fuelTarget?: 100;
  ordersDone?: number;
  ordersMissed?: number;
  /** Done orders that fill the tank (about 6 at 1 seat, 12 at 10, 20 at 28). Frozen once `tank` leaves `filling`. */
  ordersToFill?: number;
  /** #98: where the tank is (see {@link CoopTank}). The server always sends it; absent only from a pre-#98 server. */
  tank?: CoopTank;
  /** The last few finished orders, newest first. */
  recentOrders?: CoopOrderResult[];
  /**
   * #95: who the tank is still waiting on, in join order (absent = nobody).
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
  /**
   * `state` (goal achieved?) is `hidden` until the GM stamps the card or
   * spotlights the cell. `freeSpace` is public layout: it always counts toward
   * a line and never as an achieved goal.
   */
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
  | ({ phase: "act2_freeze_frame" } & QuizView<"frozen", "unfrozen_reveal">)
  | ({ phase: "act3_hot_seat" } & QuizView<"vote", "reveal">)
  | { phase: "act4_save_2026"; step: "intro" | "stage1_switchboard" | "stage2_vault_launch" | "launched"; coopState: CoopState }
  | ({ phase: "act5_wrapped_bingo" } & QuizView<"over_under", "over_under_reveal">)
  | { phase: "act5_wrapped_bingo"; step: "bingo_spotlight"; bingoSpotlight: BingoSpotlight }
  | { phase: "finale_awards"; step: "podium"; awards: Award[]; personalAwards: Record<string, PersonalAward> };

/**
 * D-24 authoritative round countdown (open quiz rounds only: Acts 1–3 and
 * Act 5 Over/Under; 45s choice, 60s write-in). `remainingMs` is exact as of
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
  /**
   * D-29: the GM's Auto-advance toggle (server default `true`). Always sent by
   * current servers; treat a missing value as `true`.
   */
  autoAdvance?: boolean;
  /**
   * D-29: present only while a scored quiz reveal (`act1_receipts/reveal`,
   * `act2_freeze_frame/unfrozen_reveal`, `act3_hot_seat/reveal`,
   * `act5_wrapped_bingo/over_under_reveal`) counts down to the automatic
   * `show-next` (env `RR_REVEAL_ADVANCE_MS`, default 7s). `show-timer-pause`
   * / `show-timer-extend` act on it during the reveal; the room-wide pause
   * holds it too. Interpolate like `roundTimer`.
   */
  advanceTimer?: AdvanceTimer;
  /**
   * D-26: Hot Seat only, while a vote is open — seat id → current pick, re-sent
   * whenever a pick is submitted or changed so the TV can move chibis live.
   * Never present on Receipts or Freeze Frame (those stay blind until reveal).
   */
  livePicks?: Record<string, RevealSeatPick>;
};

export type ShowStep = ShowView["step"];

export type AnswerView =
  | { kind: "choice"; choiceId: string }
  | { kind: "text"; text: string }
  | { kind: "side"; side: OverUnderSide };

/** `/ws/gm` only: the answer key for the host before the reveal. */
export interface HostCues {
  version: number;
  phase: ShowPhase;
  step: ShowStep;
  roundId?: string;
  correctChoiceId?: string;
  correctLabel?: string;
  actualValue?: number;
  correctSide?: OverUnderSide;
  surveyTally?: ChoiceTally[];
  note?: string;
  liveAnswers: Array<{ seatId: string; answer: AnswerView }>;
  /** Goal Bingo: indices of achieved cells on the spotlighted card. */
  bingoDoneCells: number[];
  nextHint: string;
}

/**
 * `rev` (on `show-state`, `show-host-cues` and the lobby `snapshot`) is the
 * room revision: the server never sends a socket a full-state frame older
 * than one it already sent, and clients may drop any frame whose `rev` is
 * not newer than the last of its kind.
 */
export type ShowServerMessage =
  | { type: "show-state"; show: ShowStateSnapshot; rev: number }
  /** Sent ONLY to `/ws/gm` sockets (on connect and on every show change). */
  | { type: "show-host-cues"; cues: HostCues; rev: number }
  | { type: "show-reaction"; memberId: string; name: string; reaction: ShowReaction; targetMemberId: string | null }
  /** Direct to the answering socket. */
  | { type: "show-answer-accepted"; roundId: string; answer: AnswerView };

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
  | "invalid_message";
