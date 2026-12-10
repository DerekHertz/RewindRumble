/**
 * DER-109: the private `show-sitting-out` notice ("this survey-results round is about you"), kept outside React. The
 * server sends it only to the phone(s) of the member a round is about (the secret minority, a write-in's author, the
 * family's voters), and it can land before or after the `show-state` frame that opens the round, so `/play` stores the
 * latest one here and the vote view swaps the choices for a sit-out card with a decoy "lock in" (it counts like a
 * guess, so the room's count never tells them apart). Keyed by the seat it reached: a phone that switches seats never
 * shows another seat's notice. The server refuses that seat's answer either way (`author_locked`).
 *
 * PR #173: the private `show-joined-late` notice lives here too (a seat whose phone left another seat holding the
 * open round's ballot answers from the next round; the server refuses it `joined_late`).
 */
import { useSyncExternalStore } from "react";

type Notice = { seatId: string; roundId: string };
type Stored = { sitOut: (Notice & { lockedIn: boolean }) | null; late: Notice | null };

let latest: Stored = { sitOut: null, late: null };
const listeners = new Set<() => void>();

function set(next: Stored) {
  latest = next;
  for (const fn of listeners) fn();
}

/** Stores the notice for the seat this phone holds (`null`: no seat, so nothing to store). */
export function noteSittingOut(seatId: string | null | undefined, msg: { roundId: string; lockedIn?: boolean }): void {
  if (!seatId) return;
  const lockedIn = msg.lockedIn === true;
  const s = latest.sitOut;
  if (s && s.seatId === seatId && s.roundId === msg.roundId && s.lockedIn === lockedIn) return;
  set({ ...latest, sitOut: { seatId, roundId: msg.roundId, lockedIn } });
}

/** Stores `show-joined-late` for the seat this phone holds. */
export function noteJoinedLate(seatId: string | null | undefined, msg: { roundId: string }): void {
  if (!seatId) return;
  const l = latest.late;
  if (l && l.seatId === seatId && l.roundId === msg.roundId) return;
  set({ ...latest, late: { seatId, roundId: msg.roundId } });
}

export function clearSittingOut(): void {
  if (latest.sitOut === null && latest.late === null) return;
  set({ sitOut: null, late: null });
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const snapshot = () => latest;

const matches = (n: Notice | null, seatId: string, roundId: string | null | undefined) => n !== null && n.seatId === seatId && n.roundId === roundId;

/** Whether the server told this seat it sits round `roundId` out. */
export function useSittingOut(seatId: string, roundId: string): boolean {
  return matches(useSyncExternalStore(subscribe, snapshot, snapshot).sitOut, seatId, roundId);
}

/** Whether the server confirmed this sit-out seat's decoy lock-in on round `roundId`. */
export function useSitOutLockedIn(seatId: string, roundId: string): boolean {
  const s = useSyncExternalStore(subscribe, snapshot, snapshot).sitOut;
  return s !== null && matches(s, seatId, roundId) && s.lockedIn;
}

/** The round id the server told this seat it joined late (answers from the next round), if any. */
export function useJoinedLate(seatId: string | null | undefined): string | null {
  const l = useSyncExternalStore(subscribe, snapshot, snapshot).late;
  return seatId && l && l.seatId === seatId ? l.roundId : null;
}

/** The decoy lock-in a sit-out phone sends. */
export function sitOutLockIn(roundId: string): { type: "show-sit-out-lock-in"; roundId: string } {
  return { type: "show-sit-out-lock-in", roundId };
}
