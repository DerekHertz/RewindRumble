/**
 * DER-77: the private `show-jeopardy-subject` notice ("the open clue is about you"), kept outside React. The server
 * sends it only to the subject's phone, and it can land before or after the `show-state` frame that opens the clue, so
 * `/play` stores the latest one here and the Jeopardy view compares it with `jeopardy.active` (`isJeopardySubject`).
 * Keyed by the seat it reached: a phone that switches seats never shows another seat's notice.
 */
import { useSyncExternalStore } from "react";
import type { JeopardySubjectNotice } from "./model";

type Stored = JeopardySubjectNotice & { seatId: string };

let latest: Stored | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

/** Stores the notice for the seat this phone holds (`null`: no seat, so nothing to store). */
export function noteJeopardySubject(seatId: string | null | undefined, msg: JeopardySubjectNotice): void {
  if (!seatId) return;
  latest = { seatId, roundId: msg.roundId, category: msg.category, row: msg.row };
  emit();
}

export function clearJeopardySubject(): void {
  if (latest === null) return;
  latest = null;
  emit();
}

export function jeopardySubjectFor(seatId: string): JeopardySubjectNotice | null {
  return latest && latest.seatId === seatId ? latest : null;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const snapshot = () => latest;

/** The latest notice for `seatId` (re-renders when a new one lands). */
export function useJeopardySubject(seatId: string): JeopardySubjectNotice | null {
  const stored = useSyncExternalStore(subscribe, snapshot, snapshot);
  return stored && stored.seatId === seatId ? stored : null;
}
