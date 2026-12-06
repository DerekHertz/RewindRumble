/**
 * #132: the phone's `/ws/room` heartbeat, without a socket or a DOM. `roomConnector.ts` sends a
 * `{"type":"ping","ts"}` every `PING_INTERVAL_MS` while its socket is open; the server echoes the `ts` back in
 * a `pong`. Only the pong for the ping still in flight counts, so a late pong from an earlier ping or an
 * earlier socket never shows a wrong number. `ts` is whole milliseconds, so the echo matches exactly.
 */
import type { RoomStatus } from "../lib/roomConnector";

export const PING_INTERVAL_MS = 5_000;
/**
 * Pings sent with no frame of any kind since: one more silent interval after this many and the socket counts
 * as half-open (2 full intervals, ~10 s, instead of waiting for the OS to give up on a dead socket).
 */
export const MISSED_PONG_LIMIT = 2;
/** A heartbeat tick this late (well over `PING_INTERVAL_MS`) means the page was suspended, not the socket dead. */
export const RESUME_GAP_MS = 12_000;
/** A round trip longer than this is a suspended tab's queued pong, not the network: never shown. */
export const MAX_RTT_MS = 10_000;
/** Round trips the rolling p50/p95 cover. */
export const RTT_WINDOW = 24;

export interface RttView {
  /** The newest round trip. */
  ms: number;
  p50: number;
  p95: number;
  samples: number;
}

/** Nearest-rank percentile (`NaN` for no samples). */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

export class RttTracker {
  /** The ping in flight: the `ts` it carries and the precise time it went out (monotonic, and wall clock). */
  private inFlight: { ts: number; at: number; wall: number | null } | null = null;
  private samples: number[] = [];
  /** Pings sent since the last frame of any kind (a pong, game traffic, anything). */
  unanswered = 0;

  /** A ping with this `ts` went out at `at` (defaults to `ts`), at wall-clock time `wall`. */
  sent(ts: number, at = ts, wall: number | null = null): void {
    this.unanswered += 1;
    this.inFlight = { ts, at, wall };
  }

  /** Any frame arrived: the socket is alive, whatever pings are still unanswered. */
  heard(): void {
    this.unanswered = 0;
  }

  /**
   * A `pong` for `ts` arrived at `now` (wall clock `wall`): the new view, or `null` when it answers no ping in
   * flight or took longer than `MAX_RTT_MS` on either clock (it still answers its ping). An Android phone's
   * monotonic clock stops while it sleeps, so a pong queued across the sleep looks quick on it; the wall clock
   * shows the sleep. A wall clock stepped back (NTP) reads as no time at all, never as a reason to drop a pong.
   */
  pong(ts: number, now: number, wall: number | null = null): RttView | null {
    if (this.inFlight === null || ts !== this.inFlight.ts) return null;
    const ms = Math.max(0, now - this.inFlight.at);
    const sentWall = this.inFlight.wall;
    const wallMs = wall === null || sentWall === null ? 0 : Math.max(0, wall - sentWall);
    this.inFlight = null;
    this.unanswered = 0;
    if (ms > MAX_RTT_MS || wallMs > MAX_RTT_MS) return null;
    this.samples.push(ms);
    if (this.samples.length > RTT_WINDOW) this.samples.shift();
    return this.view();
  }

  /** The page was suspended: a pong for anything sent before is no measure, and the silence was not the socket's. */
  resumed(): void {
    this.inFlight = null;
    this.unanswered = 0;
  }

  view(): RttView | null {
    const ms = this.samples.at(-1);
    if (ms === undefined) return null;
    return { ms, p50: percentile(this.samples, 50), p95: percentile(this.samples, 95), samples: this.samples.length };
  }

  /** A new or closed socket: nothing measured on the old one counts. */
  reset(): void {
    this.inFlight = null;
    this.samples = [];
    this.unanswered = 0;
  }
}

/** What the `/play` header badge says: `📶 NN ms` while live, plus p50/p95 with `?net=1`. */
export function netBadge(status: RoomStatus, rtt: RttView | null, detail: boolean): { text: string; detail: string | null; off: boolean } {
  if (status !== "live") return { text: "○ Reconnecting", detail: null, off: true };
  if (!rtt) return { text: "● Live", detail: null, off: false };
  return {
    text: `📶 ${Math.round(rtt.ms)} ms`,
    detail: detail ? `p50 ${Math.round(rtt.p50)} · p95 ${Math.round(rtt.p95)}` : null,
    off: false,
  };
}

/** `?net=1` in the page URL. */
export function wantsNetDetail(search: string): boolean {
  return new URLSearchParams(search).get("net") === "1";
}
