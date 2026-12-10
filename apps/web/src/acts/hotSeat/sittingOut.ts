/**
 * DER-109: the private `show-sitting-out` notice ("this survey-results round is about you"), kept outside React. The
 * server sends it only to the phone(s) of the member a round is about (the secret minority, a write-in's author, the
 * family's voters), and it can land before or after the `show-state` frame that opens the round, so `/play` stores the
 * latest one here and the vote view swaps the choices for a sit-out card. Keyed by the seat it reached: a phone that
 * switches seats never shows another seat's notice. The server refuses that seat's answer either way (`author_locked`).
 */
import { useSyncExternalStore } from "react";

type Stored = { seatId: string; roundId: string };

let latest: Stored | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

/** Stores the notice for the seat this phone holds (`null`: no seat, so nothing to store). */
export function noteSittingOut(seatId: string | null | undefined, msg: { roundId: string }): void {
  if (!seatId) return;
  if (latest && latest.seatId === seatId && latest.roundId === msg.roundId) return;
  latest = { seatId, roundId: msg.roundId };
  emit();
}

export function clearSittingOut(): void {
  if (latest === null) return;
  latest = null;
  emit();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const snapshot = () => latest;

/** Whether the server told this seat it sits round `roundId` out. */
export function useSittingOut(seatId: string, roundId: string): boolean {
  const stored = useSyncExternalStore(subscribe, snapshot, snapshot);
  return stored !== null && stored.seatId === seatId && stored.roundId === roundId;
}
