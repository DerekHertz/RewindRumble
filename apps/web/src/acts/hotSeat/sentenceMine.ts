/**
 * DER-79: the private `show-sentence-mine` notice (which ballot entry is this phone's own ending), kept outside React.
 * The server sends it only to the writer's phone, before or after the `show-state` frame that opens the vote, so `/play`
 * stores the latest one here and the voting view marks that entry "Your entry". Keyed by the seat it reached: a phone
 * that switches seats never shows another seat's entry.
 */
import { useSyncExternalStore } from "react";

export interface SentenceMine {
  roundId: string;
  entryId: string;
}

type Stored = SentenceMine & { seatId: string };

let latest: Stored | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

/** Stores the notice for the seat this phone holds (`null`: no seat, so nothing to store). */
export function noteSentenceMine(seatId: string | null | undefined, msg: SentenceMine): void {
  if (!seatId) return;
  if (latest && latest.seatId === seatId && latest.roundId === msg.roundId && latest.entryId === msg.entryId) return;
  latest = { seatId, roundId: msg.roundId, entryId: msg.entryId };
  emit();
}

export function clearSentenceMine(): void {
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

/** This seat's own entry id on round `roundId`, if the server said so. */
export function useSentenceMine(seatId: string, roundId: string): string | null {
  const stored = useSyncExternalStore(subscribe, snapshot, snapshot);
  return stored && stored.seatId === seatId && stored.roundId === roundId ? stored.entryId : null;
}
