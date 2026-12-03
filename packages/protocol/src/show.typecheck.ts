/**
 * Compile-time contract checks (run by `tsc --noEmit`; nothing here ships).
 * `show-submit-answer` must carry exactly one answer field, like the server.
 */
import type { ShowGmClientMessage, ShowRoomClientMessage, ShowStateSnapshot } from "./show";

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

// @ts-expect-error phones can never toggle the GM's auto-advance
export const roomAutoAdvance: ShowRoomClientMessage = { type: "show-set-auto-advance", enabled: false };

export const revealCountdown: Pick<ShowStateSnapshot, "autoAdvance" | "advanceTimer"> = {
  autoAdvance: true,
  advanceTimer: { totalMs: 7000, remainingMs: 6000, paused: false },
};
