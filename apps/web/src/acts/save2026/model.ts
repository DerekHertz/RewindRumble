/**
 * Pure Act 4 rules shared by the TV stage and the phone view. Mirrors the server's co-op engine
 * (`crates/server/src/show.rs`, `Coop` + `coop_input`) so the phone only offers moves the server accepts.
 */
import type { CoopControl, CoopRule, CoopState, LobbyPlayer, LobbySnapshot, ShowRoomClientMessage } from "@rewind-rumble/protocol";

export const DIAL_MIN = 0;
export const DIAL_MAX = 10;

export type ControlValue = CoopControl["value"];

/** A value this phone just sent, plus the server value it was tapped on top of. */
export interface Pending {
  base: ControlValue;
  value: ControlValue;
  /** `Date.now()` when it was sent; a guess the server never answers expires after `PENDING_TTL_MS`. */
  at: number;
}
export type PendingMap = Readonly<Record<string, Pending>>;

/** The server echoes a flip in well under a second; past this the guess was lost (socket dropped) or refused. */
export const PENDING_TTL_MS = 1500;

/**
 * Records a tap's guess, but only when the socket actually took the message: a tap while reconnecting
 * (`sent === false`) must never latch a value the server will not see.
 */
export function latchPending(pending: PendingMap, control: CoopControl, value: ControlValue, sent: boolean, now: number): PendingMap {
  if (!sent) return pending;
  return { ...pending, [control.id]: { base: control.value, value, at: now } };
}

/** Drops guesses older than `PENDING_TTL_MS` so the button converges on the server read-out. */
export function expirePending(pending: PendingMap, now: number): PendingMap {
  const entries = Object.entries(pending);
  const live = entries.filter(([, p]) => now - p.at < PENDING_TTL_MS);
  return live.length === entries.length ? pending : Object.fromEntries(live);
}

/** The value a control's card shows: this phone's unconfirmed guess, else the server's. */
export function displayValue(pending: PendingMap, control: CoopControl): ControlValue {
  return pending[control.id]?.value ?? control.value;
}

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

// ---------------------------------------------------------------------------
// D-26 coupled switchboard: team rules (TV clue cards), no per-control targets
// ---------------------------------------------------------------------------

export function rulesOf(state: CoopState): CoopRule[] {
  return state.rules ?? [];
}

function labelFor(controls: readonly CoopControl[], id: string): string {
  return controls.find((c) => c.id === id)?.label ?? id;
}

/** The clue card's headline, e.g. "Vibe Frequency + Chaos Damper = 11". */
export function ruleClue(rule: CoopRule, controls: readonly CoopControl[]): string {
  const name = (id: string) => labelFor(controls, id);
  switch (rule.kind) {
    case "switches_on":
      return `Exactly ${rule.count} switch${rule.count === 1 ? "" : "es"} ON`;
    case "pair":
      return rule.same ? `${name(rule.a)} and ${name(rule.b)} MATCH` : `${name(rule.a)} and ${name(rule.b)} are OPPOSITE`;
    case "dial_sum":
      return `${name(rule.a)} + ${name(rule.b)} = ${rule.total}`;
    case "dial_relation":
      return rule.relation === "half" ? `${name(rule.a)} is HALF of ${name(rule.b)}` : `${name(rule.a)} is ${rule.by} LESS than ${name(rule.b)}`;
  }
}

/** The clue card's twist line (the coupling), if any. */
export function ruleTwist(rule: CoopRule, controls: readonly CoopControl[]): string | undefined {
  if (rule.kind !== "dial_sum") return undefined;
  return `${labelFor(controls, rule.boostBy)} ON adds +${rule.boost} to ${labelFor(controls, rule.a)}`;
}

/** A `dial_sum` clue's boost when its relay is ON right now (e.g. "+2"), else undefined. */
export function ruleBoostNow(rule: CoopRule, controls: readonly CoopControl[]): string | undefined {
  if (rule.kind !== "dial_sum") return undefined;
  return controls.find((c) => c.id === rule.boostBy)?.value === true ? `+${rule.boost}` : undefined;
}

/** Live read-out for the card ("2 ON now", "sum is 9"); undefined for a pair. */
export function ruleNow(rule: CoopRule): string | undefined {
  if (rule.current === undefined) return undefined;
  switch (rule.kind) {
    case "switches_on":
      return `${rule.current} ON now`;
    case "dial_sum":
      return `sum is ${rule.current}`;
    default:
      return `now ${rule.current}`;
  }
}

/** Control ids a rule reads. */
export function ruleControlIds(rule: CoopRule, controls: readonly CoopControl[]): string[] {
  switch (rule.kind) {
    case "switches_on":
      return controls.filter((c) => c.kind === "switch").map((c) => c.id);
    case "pair":
    case "dial_relation":
      return [rule.a, rule.b];
    case "dial_sum":
      return [rule.a, rule.b, rule.boostBy];
  }
}

/** The clues that mention this control, for its phone card. */
export function rulesForControl(control: CoopControl, state: CoopState): CoopRule[] {
  return rulesOf(state).filter((r) => ruleControlIds(r, state.controls).includes(control.id));
}

export function rulesSolved(state: CoopState): number {
  return rulesOf(state).filter((r) => r.satisfied).length;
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
