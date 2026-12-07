/**
 * Compile-time contract checks (run by `tsc --noEmit`; nothing here ships).
 * `show-submit-answer` must carry exactly one answer field, like the server.
 */
import type { CoopSquad, CoopState, ShowGmClientMessage, ShowRoomClientMessage, ShowStateSnapshot } from "./show";

export const answerShapes: ShowRoomClientMessage[] = [
  { type: "show-submit-answer", roundId: "r1-a1-0", choiceId: "c0" },
  { type: "show-submit-answer", roundId: "r1-a2-0#v2", text: "the dog did it" },
  { type: "show-submit-answer", roundId: "r1-a5-0", overUnder: "under" },
];

// @ts-expect-error no answer field at all
export const noAnswer: ShowRoomClientMessage = { type: "show-submit-answer", roundId: "r" };

// @ts-expect-error two answer fields
export const twoAnswers: ShowRoomClientMessage = { type: "show-submit-answer", roundId: "r", choiceId: "c0", text: "x" };

export const pacedClicks: ShowGmClientMessage[] = [
  { type: "show-force-launch", expectVersion: 7 },
  { type: "show-reveal", expectVersion: 7 },
  { type: "show-unfreeze", expectVersion: 7 },
  { type: "show-force-launch" },
];

// D-29: the auto-advance toggle is a host command only.
export const autoAdvanceToggle: ShowGmClientMessage = { type: "show-set-auto-advance", enabled: false };

// #95: excusing a quiet phone is a host command only.
export const excuse: ShowGmClientMessage = { type: "show-coop-excuse", seatId: "nana" };

// @ts-expect-error phones can never excuse anyone
export const roomExcuse: ShowRoomClientMessage = { type: "show-coop-excuse", seatId: "nana" };

// @ts-expect-error phones can never toggle the GM's auto-advance
export const roomAutoAdvance: ShowRoomClientMessage = { type: "show-set-auto-advance", enabled: false };

export const revealCountdown: Pick<ShowStateSnapshot, "autoAdvance" | "advanceTimer"> = {
  autoAdvance: true,
  advanceTimer: { totalMs: 7000, remainingMs: 6000, paused: false },
};

// #112: one squad's task, the same for the TV and every phone.
export const squad: CoopSquad = {
  id: "q3",
  control: "crank",
  members: [{ seatId: "nana", name: "Grandma", acted: true }, { seatId: "sam", name: "Sam", acted: false }],
  attempt: 2,
  phase: "open",
  windowMs: 3500,
  windowLeftMs: 1200,
};
export const missionControl: Pick<CoopState, "squads" | "fuel" | "fuelTarget" | "tasksDone" | "tasksToFill" | "tank"> = {
  squads: [squad],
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
