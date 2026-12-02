/**
 * Pure Act 4 rules shared by the TV stage and the phone view. Mirrors the server's co-op engine
 * (`crates/server/src/show.rs`, `Coop` + `coop_input`) so the phone only offers moves the server accepts.
 */
import type { CoopControl, CoopState, LobbyPlayer, LobbySnapshot, ShowRoomClientMessage } from "@rewind-rumble/protocol";

export const DIAL_MIN = 0;
export const DIAL_MAX = 10;

export type ControlValue = CoopControl["value"];

/** A value this phone just sent, plus the server value it was tapped on top of. */
export interface Pending {
  base: ControlValue;
  value: ControlValue;
}
export type PendingMap = Readonly<Record<string, Pending>>;

/**
 * Forgets every guess whose control the server has since moved, for good: a later move back to `base`
 * (someone else flipping a shared switch) must not revive it. Returns `pending` itself if none moved.
 */
export function settlePending(pending: PendingMap, controls: CoopControl[]): PendingMap {
  const entries = Object.entries(pending);
  const live = entries.filter(([id, p]) => controls.some((c) => c.id === id && c.value === p.base));
  return live.length === entries.length ? pending : Object.fromEntries(live);
}

export function clampDial(n: number): number {
  if (!Number.isFinite(n)) return DIAL_MIN;
  return Math.min(DIAL_MAX, Math.max(DIAL_MIN, Math.round(n)));
}

export function findPlayer(snapshot: LobbySnapshot, seatId: string | undefined): LobbyPlayer | undefined {
  return seatId ? snapshot.players.find((p) => p.memberId === seatId) : undefined;
}

/** The server lets anyone flip a control once its owner's phone is gone (or it never had one). */
export function isOpenToAll(control: CoopControl, snapshot: LobbySnapshot): boolean {
  if (!control.assignedSeatId) return true;
  return !findPlayer(snapshot, control.assignedSeatId)?.connected;
}

export interface SeatControls {
  /** Controls assigned to this phone. */
  mine: CoopControl[];
  /** Unowned controls (owner disconnected or none) anyone may flip. */
  help: CoopControl[];
}

export function controlsForSeat(controls: CoopControl[], seatId: string, snapshot: LobbySnapshot): SeatControls {
  const mine: CoopControl[] = [];
  const help: CoopControl[] = [];
  for (const c of controls) {
    if (c.assignedSeatId === seatId) mine.push(c);
    else if (isOpenToAll(c, snapshot)) help.push(c);
  }
  return { mine, help };
}

export function switchInput(control: CoopControl, value: boolean): ShowRoomClientMessage {
  return { type: "show-coop-input", stage: "switchboard", controlId: control.id, value };
}

export function dialInput(control: CoopControl, value: number): ShowRoomClientMessage {
  return { type: "show-coop-input", stage: "switchboard", controlId: control.id, value: clampDial(value) };
}

export const MASH_INPUT: ShowRoomClientMessage = { type: "show-coop-input", stage: "vault", controlId: "mash", value: true };

export function formatControlValue(value: ControlValue): string {
  return typeof value === "boolean" ? (value ? "ON" : "OFF") : String(value);
}

/** Plain-English next move for Simple Mode, e.g. "Tap + until it hits 7". */
export function instructionFor(control: CoopControl, value: ControlValue): string {
  if (value === control.target) return "On target — leave it!";
  if (typeof control.target === "boolean") return `Tap to turn ${control.target ? "ON" : "OFF"}`;
  const current = typeof value === "number" ? value : DIAL_MIN;
  return current < control.target ? `Tap + until it hits ${control.target}` : `Tap − until it hits ${control.target}`;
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

export function seatName(snapshot: LobbySnapshot, seatId: string | undefined, membersById?: Record<string, { name: string }>): string {
  if (!seatId) return "Anyone";
  return findPlayer(snapshot, seatId)?.name ?? membersById?.[seatId]?.name ?? "Someone";
}
