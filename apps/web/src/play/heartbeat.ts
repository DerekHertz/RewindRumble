/**
 * #132: the phone's `/ws/room` heartbeat, without a socket or a DOM. `roomConnector.ts` sends a
 * `{"type":"ping","ts"}` every `PING_INTERVAL_MS` while its socket is open; the server echoes the `ts` back in
 * a `pong`. Only the pong for the ping still in flight counts, so a late pong from an earlier ping or an
 * earlier socket never shows a wrong number.
 */
import type { RoomStatus } from "../lib/roomConnector";

export const PING_INTERVAL_MS = 5_000;
/**
 * Pings in a row with no answer (and no other frame) before the socket counts as half-open: about 10 s of
 * silence instead of waiting for the OS to give up on a dead socket.
 */
export const MISSED_PONG_LIMIT = 2;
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
  private inFlight: number | null = null;
  private samples: number[] = [];
  /** Pings sent while the previous one was still unanswered, since the last sign of life. */
  missed = 0;

  /** Pings with no answer and no other frame since: the one in flight plus the ones before it. */
  get unanswered(): number {
    return this.missed + (this.inFlight === null ? 0 : 1);
  }

  /** A ping with this `ts` just went out. */
  sent(ts: number): void {
    if (this.inFlight !== null) this.missed += 1;
    this.inFlight = ts;
  }

  /** Any frame arrived: the socket is alive. */
  heard(): void {
    this.missed = 0;
  }

  /** A `pong` for `ts` arrived at `now`: the new view, or `null` when it answers no ping in flight. */
  pong(ts: number, now: number): RttView | null {
    if (this.inFlight === null || ts !== this.inFlight) return null;
    this.inFlight = null;
    this.missed = 0;
    this.samples.push(Math.max(0, now - ts));
    if (this.samples.length > RTT_WINDOW) this.samples.shift();
    return this.view();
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
    this.missed = 0;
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
