/**
 * Pure Act 4 rules shared by the TV stage and the phone view. Mirrors the server's D-30 Mission Control
 * (`crates/server/src/show.rs`, `MissionControl`) so the phone only offers moves the server accepts.
 */
import type {
  CoopGadget,
  CoopOrder,
  CoopOrderResult,
  CoopState,
  CoopTank,
  CoopWaiting,
  GadgetKind,
  LobbyPlayer,
  LobbySnapshot,
  ShowRoomClientMessage,
} from "@rewind-rumble/protocol";

export { clampDial, DIAL_MAX, DIAL_MIN } from "./gestures";

/** Gadgets on a Simple Mode phone (D-19): the server never targets more than 2 per phone at once. */
export const SIMPLE_GADGETS = 2;

export function gadgetsOf(state: CoopState): CoopGadget[] {
  return state.gadgets ?? [];
}

export function ordersOf(state: CoopState): CoopOrder[] {
  return state.orders ?? [];
}

/** Fuel 0-100 (pre-D-30 fixtures only carry `power`). */
export function fuelOf(state: CoopState): number {
  return Math.min(100, Math.max(0, Math.round(state.fuel ?? state.power)));
}

/**
 * The live order that wants gadget `gadgetId` right now (the server never has two on one gadget), as its
 * owner's phone sees it. `need` is the count it asks for, known only when this phone also holds the order
 * (one phone alone); an owner on another phone just sees that it is wanted and the countdown.
 */
export interface GadgetOrder {
  id: string;
  remainingMs: number;
  need?: number;
}

export function gadgetOrder(state: CoopState, gadgetId: string): GadgetOrder | undefined {
  const o = ordersOf(state).find((o) => o.gadgetId === gadgetId);
  return o ? { id: o.id, remainingMs: o.remainingMs, need: o.want?.count } : undefined;
}

/** The order this phone shouts (its text reaches this phone only). */
export function heldOrder(state: CoopState, seatId: string): CoopOrder | undefined {
  return ordersOf(state).find((o) => o.shownToSeatId === seatId && o.text);
}

/** Gadget ids on this phone that someone is shouting about right now (the owner never sees the text). */
export function wantedGadgetIds(state: CoopState, seatId: string): Set<string> {
  return new Set(ordersOf(state).filter((o) => o.ownerSeatId === seatId).map((o) => o.gadgetId));
}

/**
 * This phone's gadgets, in the server's order. Simple Mode shows only `SIMPLE_GADGETS` of them: wanted ones
 * first (the server caps those at 2 per phone), then the first slots, so a wanted gadget is always on screen.
 */
export function gadgetsForSeat(state: CoopState, seatId: string, simple: boolean): CoopGadget[] {
  const mine = gadgetsOf(state).filter((g) => g.seatId === seatId);
  if (!simple || mine.length <= SIMPLE_GADGETS) return mine;
  const wanted = wantedGadgetIds(state, seatId);
  const pick = [...mine.filter((g) => wanted.has(g.id)), ...mine.filter((g) => !wanted.has(g.id))].slice(0, SIMPLE_GADGETS);
  return mine.filter((g) => pick.includes(g));
}

/**
 * #95: the seats Mission Control still waits on before the tank can fill (every seat shouts one order someone
 * else does, and works one of its own gadgets for someone else's order). Empty once everyone has.
 */
export function waitingOn(state: CoopState): CoopWaiting[] {
  return state.waitingOn ?? [];
}

/** This seat's entry in `waitingOn`, if the rocket still needs it. */
export function myWait(state: CoopState, seatId: string): CoopWaiting | undefined {
  return waitingOn(state).find((w) => w.seatId === seatId);
}

/** The phone's one-line "your part" nudge for a seat the rocket is still waiting on. */
export function needYouLine(w: Pick<CoopWaiting, "needsShout" | "needsWork">): string {
  if (w.needsShout && w.needsWork) return "Rocket needs YOU: shout an order AND work a gadget!";
  if (w.needsShout) return "Rocket needs YOU: shout your order out loud!";
  return "Rocket needs YOU: work your gadget when it wobbles!";
}

/** "Waiting on: Derek, Nana Bot" (the first `max` names, then "+N more"); empty when no one is missing. */
export function waitingLine(state: CoopState, max = 3): string {
  const names = waitingOn(state).map((w) => w.name);
  if (names.length === 0) return "";
  const shown = names.slice(0, max).join(", ");
  return `Waiting on: ${shown}${names.length > max ? ` +${names.length - max} more` : ""}`;
}

/**
 * #98: the server's tank state, the one thing every tank cue (TV, phones, GM) reads. A pre-#98 server sends none:
 * its celebratory beat means full, anything else filling.
 */
export function tankOf(state: CoopState): CoopTank {
  return state.tank ?? (state.advancing ? "full" : "filling");
}

/** The fuel is all in but the tank is held (frozen at 99%) for the seats in `waitingOn`. */
export function heldForCrew(state: CoopState): boolean {
  return tankOf(state) === "held";
}

/**
 * A move on `gadget`, scoped to the Mission Control visit (`coopState.missionVisit`) it was made in and the
 * live order it was made for (`null`: none). The server completes only that order, so a move for an order
 * that has since ended never scores the gadget's next one. `seq`: a dial's send number (other gadgets have none).
 */
export function gadgetInput(gadget: Pick<CoopGadget, "id">, value: boolean | number, missionVisit: number, orderId: string | null, seq?: number): ShowRoomClientMessage {
  const move = { type: "show-coop-input", stage: "switchboard", controlId: gadget.id, value, missionVisit, orderId } as const;
  return seq === undefined ? move : { ...move, seq };
}

export const MASH_INPUT: ShowRoomClientMessage = { type: "show-coop-input", stage: "vault", controlId: "mash", value: true };

/** How each gadget is worked (its plate on the phone). */
export const GADGET_HOW: Record<GadgetKind, string> = {
  crank: "Spin the handle",
  lever: "Pull it down",
  big_button: "Hold 2 seconds",
  squeeze: "Tap to squeeze",
  dial: "Turn to a number",
  wire: "Drag the plug in",
};

/** Every Mission Control gadget kind (`GADGET_HOW` is keyed by all of them, so the build catches a new one). */
export const GADGET_KINDS = Object.keys(GADGET_HOW) as GadgetKind[];

/**
 * The wire's plate: "Drag the plug in" while its plug shows, or how to plug in without it on a card too short for
 * the plug (tapping a socket plugs it in).
 */
export function wireHow(plugShown: boolean): string {
  return plugShown ? GADGET_HOW.wire : "Tap a color to plug in";
}

/** The TV ticker's past tense ("Hal YANKED the Fancy Mitten!"). */
export const GADGET_DONE: Record<GadgetKind, string> = {
  crank: "CRANKED",
  lever: "YANKED",
  big_button: "HELD DOWN",
  squeeze: "SQUEEZED",
  dial: "TUNED",
  wire: "PLUGGED IN",
};

export const WIRE_HEX: Readonly<Record<string, string>> = {
  red: "#ff5c58",
  blue: "#3aa6ff",
  yellow: "#ffd147",
  green: "#2cd18a",
};

export function wireHex(color: string): string {
  return WIRE_HEX[color] ?? "#c9c4dd";
}

/** Whole seconds left on an order (12, 11, … 1, 0). */
export function orderSeconds(order: Pick<CoopOrder, "remainingMs">): number {
  return Math.max(0, Math.ceil(order.remainingMs / 1000));
}

/** Fraction of the order's time still left (0-1), for the countdown fuse. */
export function orderLeft(order: Pick<CoopOrder, "remainingMs" | "totalMs">): number {
  return order.totalMs > 0 ? Math.min(1, Math.max(0, order.remainingMs / order.totalMs)) : 0;
}

/** Splits "Uncle Dave: CRANK THE TURBO NOODLE 3 TIMES!" into who and what for the order card. */
export function splitOrder(text: string): { who: string; what: string } {
  const i = text.indexOf(": ");
  return i < 0 ? { who: "", what: text } : { who: text.slice(0, i), what: text.slice(i + 2) };
}

/** The holder is also the owner: one phone, so there is nobody to shout at. */
export function isSoloOrder(order: Pick<CoopOrder, "ownerSeatId" | "shownToSeatId">): boolean {
  return order.ownerSeatId === order.shownToSeatId;
}

/** How long a phone's NAILED IT! / FIZZLED… flash stays up. */
export const OUTCOME_FLASH_MS = 1500;

/** A finished order this phone was part of, for its NAILED IT! / FIZZLED… flash. */
export interface OrderOutcome {
  id: string;
  done: boolean;
  /** `holder`: it was on this phone's order card; `owner`: it was this phone's gadget (both: one phone). */
  role: "holder" | "owner";
  gadgetLabel: string;
}

/**
 * Finished orders in this frame's `recentOrders` that `seen` (every id an earlier frame of the same
 * Mission Control visit carried) has not had yet and that this seat held or owned, newest first. Order
 * ids restart every visit, so `seen` must be reset when `missionVisit` changes.
 */
export function freshOutcomes(recent: readonly CoopOrderResult[] | undefined, seen: ReadonlySet<string>, seatId: string): OrderOutcome[] {
  return (recent ?? [])
    .filter((r) => !seen.has(r.id) && (r.ownerSeatId === seatId || r.shownToSeatId === seatId))
    .map((r) => ({ id: r.id, done: r.done, role: r.ownerSeatId === seatId ? "owner" : "holder", gadgetLabel: r.gadgetLabel }));
}

/** The flash's big word and its one plain line. */
export function outcomeCopy(o: OrderOutcome): { word: string; line: string } {
  if (o.done) return { word: "NAILED IT!", line: o.role === "owner" ? `You did the ${o.gadgetLabel}!` : `The ${o.gadgetLabel} got done!` };
  return { word: "FIZZLED…", line: o.role === "owner" ? `Your ${o.gadgetLabel} ran out of time.` : `Too slow for the ${o.gadgetLabel}.` };
}

/** At most one miss honk this often, so a struggling room is not drowned in honks (cheers are never held back). */
export const MISS_HONK_GAP_MS = 3000;

/** A new miss may honk at `now`: no honk yet, or the last one was at least `MISS_HONK_GAP_MS` ago. */
export function missHonkDue(lastHonkAt: number | null, now: number): boolean {
  return lastHonkAt === null || now - lastHonkAt >= MISS_HONK_GAP_MS;
}

/** One TV ticker line for a finished order. */
export function tickerLine(r: CoopOrderResult, name: (seatId: string) => string): string {
  return r.done ? `${name(r.ownerSeatId)} ${GADGET_DONE[r.kind]} the ${r.gadgetLabel}!` : `${name(r.ownerSeatId)}'s ${r.gadgetLabel} fizzled…`;
}

export function percent(n: number, of: number): number {
  return of > 0 ? Math.round(Math.min(1, Math.max(0, n / of)) * 100) : 0;
}

export function vaultPercent(state: CoopState): number {
  return percent(state.vaultCharge, state.vaultTarget);
}

export function wasForced(state: CoopState): boolean {
  return state.switchboardForced || state.launchForced;
}

/** No point values: a replayed Act 4 grants none, and `CoopState` does not say whether this is a replay. */
export function bonusLine(state: CoopState): string {
  return wasForced(state) ? "Forced launch — half bonus awarded!" : "Team vault bonus awarded!";
}

export function findPlayer(snapshot: LobbySnapshot, seatId: string | undefined): LobbyPlayer | undefined {
  return seatId ? snapshot.players.find((p) => p.memberId === seatId) : undefined;
}

export function seatName(snapshot: LobbySnapshot, seatId: string | undefined, membersById?: Record<string, { name: string }>): string {
  if (!seatId) return "Anyone";
  return findPlayer(snapshot, seatId)?.name ?? membersById?.[seatId]?.name ?? "Someone";
}
