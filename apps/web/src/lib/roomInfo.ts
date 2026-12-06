/**
 * `GET /api/room/info` and what a refusal means for the phone (#131). React-free, so the reconnect logic in
 * `roomConnector.ts` can be tested without a DOM.
 */
import type { LobbySnapshot } from "@rewind-rumble/protocol";
import { roomRefusal, withRoomCode } from "./roomCode";

/** A refused `/api/room/info`, with what the server said to do next. */
export class RoomInfoError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter: string | null,
  ) {
    super(status === 403 ? "forbidden" : status === 429 ? "rate_limited" : `HTTP ${status}`);
  }
}

export async function fetchRoomInfo(signal: AbortSignal | undefined, code: string | null): Promise<LobbySnapshot> {
  const res = await fetch(withRoomCode("/api/room/info", code), { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw new RoomInfoError(res.status, res.headers.get("retry-after"));
  return (await res.json()) as LobbySnapshot;
}

/** Shown when the join code in this phone's link no longer opens the room. */
export const STALE_LINK_MESSAGE = "This join link is out of date. Scan the QR code on the TV again.";

/** The page error for a refused first `/api/room/info`. */
export function roomInfoErrorText(e: unknown, hasCode: boolean): string {
  if (e instanceof RoomInfoError) {
    const r = roomRefusal(e.status, e.retryAfter, hasCode);
    if (r.kind === "stale") return STALE_LINK_MESSAGE;
    if (r.kind === "forbidden") return "The live room only works on this computer or your home Wi-Fi.";
    if (r.kind === "wait") return `Too many wrong join codes from this network. Try again in ${Math.ceil(r.ms / 1000)} seconds.`;
  }
  return "Can't reach the Rewind Rumble server yet — retrying…";
}
