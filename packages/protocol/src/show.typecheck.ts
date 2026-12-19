/**
 * Compile-time contract checks (run by `tsc --noEmit`; nothing here ships).
 * `show-submit-answer` must carry exactly one answer field, like the server.
 */
import type { CoopSquad, CoopState, JeopardyActiveClue, ShowGmClientMessage, ShowRoomClientMessage, ShowStateSnapshot } from "./show";

export const answerShapes: ShowRoomClientMessage[] = [
  { type: "show-submit-answer", roundId: "r1-a1-0", choiceId: "c0" },
  { type: "show-submit-answer", roundId: "r1-a2-0#v2", text: "the dog did it" },
  { type: "show-submit-answer", roundId: "r1-a5-0", choiceId: "c2" },
];

// @ts-expect-error DER-78: Act 5's Over/Under is gone (a Goal Count Guess is a choice)
export const overUnder: ShowRoomClientMessage = { type: "show-submit-answer", roundId: "r1-a5-0", overUnder: "under" };

// @ts-expect-error no answer field at all
export const noAnswer: ShowRoomClientMessage = { type: "show-submit-answer", roundId: "r" };

// @ts-expect-error two answer fields
export const twoAnswers: ShowRoomClientMessage = { type: "show-submit-answer", roundId: "r", choiceId: "c0", text: "x" };

export const pacedClicks: ShowGmClientMessage[] = [
  { type: "show-force-launch", expectVersion: 7 },
  { type: "show-reveal", expectVersion: 7 },
  { type: "show-unfreeze", expectVersion: 7 },
];
// @ts-expect-error a paced host click names the show version it was made on (#159, #164: unversioned double taps)
export const unpacedClick: ShowGmClientMessage = { type: "show-force-launch" };

export const bingoClicks: ShowGmClientMessage[] = [
  { type: "show-bingo-action", action: "stamp_next", expectVersion: 7 },
  { type: "show-bingo-action", action: "spotlight_cell", cellIndex: 4, expectVersion: 7 },
];
// @ts-expect-error DER-108: a bingo stamp names the show version it was made on
export const unversionedStamp: ShowGmClientMessage = { type: "show-bingo-action", action: "stamp_all" };

// D-29: the auto-advance toggle is a host command only.
export const autoAdvanceToggle: ShowGmClientMessage = { type: "show-set-auto-advance", enabled: false };

// Excusing a quiet phone is a host command only.
export const excuse: ShowGmClientMessage = { type: "show-coop-excuse", seatId: "nana" };

// @ts-expect-error phones can never excuse anyone
export const roomExcuse: ShowRoomClientMessage = { type: "show-coop-excuse", seatId: "nana" };

// @ts-expect-error phones can never toggle the GM's auto-advance
export const roomAutoAdvance: ShowRoomClientMessage = { type: "show-set-auto-advance", enabled: false };

export const revealCountdown: Pick<ShowStateSnapshot, "autoAdvance" | "advanceTimer"> = {
  autoAdvance: true,
  advanceTimer: { totalMs: 7000, remainingMs: 6000, paused: false },
};

// One squad's task, the same for the TV and every phone.
export const squad: CoopSquad = {
  id: "q3", orderKind: "all_hands", holdingLost: false,
  control: "crank",
  members: [{ seatId: "nana", name: "Grandma", control: "button", holder: false, acted: true }, { seatId: "sam", name: "Sam", control: "button", holder: false, acted: false }],
  attempt: 2,
  phase: "open",
  windowMs: 3500,
  windowLeftMs: 1200,
};
export const missionControl: Pick<CoopState, "orders" | "fuel" | "fuelTarget" | "tasksDone" | "tasksToFill" | "tank"> = {
  orders: [squad],
  fuel: 42,
  fuelTarget: 100,
  tasksDone: 5,
  tasksToFill: 12,
  tank: "filling",
};
export const squadPress: ShowRoomClientMessage = { type: "show-coop-input", stage: "switchboard", controlId: "q3", value: true, missionVisit: 1_764_000_000_000, attempt: 2 };
export const playMode: ShowRoomClientMessage = { type: "show-play-mode", simple: true };
// @ts-expect-error a squad action names the Mission Control visit it was made in
export const unscopedPress: ShowRoomClientMessage = { type: "show-coop-input", stage: "switchboard", controlId: "q3", value: true, attempt: 2 };
// @ts-expect-error a squad action names the attempt it was made for
export const unattemptedPress: ShowRoomClientMessage = { type: "show-coop-input", stage: "switchboard", controlId: "q3", value: true, missionVisit: 1_764_000_000_000 };
// @ts-expect-error a squad action is always `true` (no crank counts or dial values any more)
export const crankCount: ShowRoomClientMessage = { type: "show-coop-input", stage: "switchboard", controlId: "q3", value: 3, missionVisit: 1_764_000_000_000, attempt: 2 };
// @ts-expect-error no such control kind
export const badKind: CoopSquad["control"] = "dial";
// @ts-expect-error the play mode is a phone message, not a host command
export const gmPlayMode: ShowGmClientMessage = { type: "show-play-mode", simple: true };

// DER-76: the Family Feud buzzer is a phone message; the board controls are host-only.
export const feudBuzz: ShowRoomClientMessage = { type: "show-feud-buzz", roundId: "r1-a3-2" };
export const feudHost: ShowGmClientMessage[] = [
  { type: "show-feud-reveal", tile: 0, expectVersion: 9 },
  { type: "show-feud-strike", expectVersion: 9 },
  { type: "show-feud-set-control", team: "coral", expectVersion: 9 },
  { type: "show-feud-reopen-buzz", expectVersion: 9 },
  { type: "show-feud-reveal-all", expectVersion: 9 },
  { type: "show-feud-shuffle-teams", expectVersion: 9 },
];
// @ts-expect-error phones can never flip a tile
export const roomFlip: ShowRoomClientMessage = { type: "show-feud-reveal", tile: 0 };
// @ts-expect-error only Gold and Coral
export const badTeam: ShowGmClientMessage = { type: "show-feud-set-control", team: "blue", expectVersion: 9 };

// DER-77: reps buzz from their phones; Swap Rep and the Jeopardy board are host-only.
export const jeopardyBuzz: ShowRoomClientMessage = { type: "show-jeopardy-buzz", roundId: "r1-a3-9", clueSeq: 3 };
// @ts-expect-error a Jeopardy buzz names the clue it was meant for
export const untaggedBuzz: ShowRoomClientMessage = { type: "show-jeopardy-buzz", roundId: "r1-a3-9" };
export const jeopardyHost: ShowGmClientMessage[] = [
  { type: "show-feud-swap-rep", team: "gold", expectVersion: 4 },
  { type: "show-jeopardy-pick", category: 1, row: 2, expectVersion: 4 },
  { type: "show-jeopardy-judge", correct: false, expectVersion: 4 },
  { type: "show-jeopardy-skip", expectVersion: 4 },
  { type: "show-jeopardy-back", expectVersion: 4 },
];
// @ts-expect-error phones can never open a square
export const roomPick: ShowRoomClientMessage = { type: "show-jeopardy-pick", category: 0, row: 0 };
// @ts-expect-error the public clue never carries its answer
export const leakyClue: JeopardyActiveClue = { category: 0, row: 0, categoryTitle: "Who Said It?", value: 200, clue: "…", clueSeq: 1, answer: "Ann" };

// DER-79: phones write and vote; only the GM can jump rounds.
export const sentencePlay: ShowRoomClientMessage[] = [
  { type: "show-sentence-submit", roundId: "r1-a3-1", text: "eats cereal with a fork" },
  { type: "show-sentence-vote", roundId: "r1-a3-1", entryId: "e2" },
];
export const jumpRound: ShowGmClientMessage = { type: "show-jump-round", roundIndex: 3, expectVersion: 9 };
// @ts-expect-error phones can never jump rounds
export const roomJump: ShowRoomClientMessage = { type: "show-jump-round", roundIndex: 0 };
// @ts-expect-error a vote names an entry
export const blankVote: ShowRoomClientMessage = { type: "show-sentence-vote", roundId: "r1-a3-1" };
