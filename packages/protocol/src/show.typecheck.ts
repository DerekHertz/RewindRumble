/**
 * Compile-time contract checks (run by `tsc --noEmit`; nothing here ships).
 * `show-submit-answer` must carry exactly one answer field, like the server.
 */
import type { CoopGadget, CoopOrder, CoopState, ShowGmClientMessage, ShowRoomClientMessage, ShowStateSnapshot } from "./show";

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

// D-30: the TV's copy of an order (no text / want) and the holder's copy both type-check.
export const tvOrder: CoopOrder = { id: "o1", gadgetId: "g3", ownerSeatId: "dave", shownToSeatId: "rose", totalMs: 12000, remainingMs: 9000 };
export const heldOrder: CoopOrder = {
  ...tvOrder,
  text: "Dave: CRANK THE TURBO NOODLE 3 TIMES!",
  want: { kind: "crank", count: 3 },
};
export const missionControl: Pick<CoopState, "gadgets" | "orders" | "fuel" | "fuelTarget"> = {
  gadgets: [{ id: "g3", seatId: "dave", kind: "wire", label: "Turbo Noodle", wireColors: ["red", "blue", "green"] }],
  orders: [heldOrder],
  fuel: 42,
  fuelTarget: 100,
};
export const crankTurns: ShowRoomClientMessage = { type: "show-coop-input", stage: "switchboard", controlId: "g3", value: 3, missionVisit: 1_764_000_000_000, orderId: "o2" };
export const dialSend: ShowRoomClientMessage = { type: "show-coop-input", stage: "switchboard", controlId: "g2", value: 6, missionVisit: 1_764_000_000_000, orderId: "o2", seq: 7 };
export const ackedDial: CoopGadget = { id: "g2", seatId: "dave", kind: "dial", label: "Wobbly Kazoo", dialValue: 6, dialAck: 7 };
export const noOrderShowing: ShowRoomClientMessage = { type: "show-coop-input", stage: "switchboard", controlId: "g3", value: true, missionVisit: 1_764_000_000_000, orderId: null };
// @ts-expect-error a switchboard move names the Mission Control visit it was made in
export const unscopedMove: ShowRoomClientMessage = { type: "show-coop-input", stage: "switchboard", controlId: "g3", value: 3, orderId: "o2" };
// @ts-expect-error a switchboard move names the order it was made for (or null)
export const unorderedMove: ShowRoomClientMessage = { type: "show-coop-input", stage: "switchboard", controlId: "g3", value: 3, missionVisit: 1_764_000_000_000 };
// @ts-expect-error no such gadget kind
export const badKind: CoopOrder["want"] = { kind: "trombone" };
