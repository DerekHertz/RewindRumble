import { describe, expect, it } from "vitest";
import { MAX_RTT_MS, MISSED_PONG_LIMIT, netBadge, percentile, RttTracker, RTT_WINDOW, wantsNetDetail } from "./heartbeat";

/** #132: the phone heartbeat's round-trip bookkeeping, with no socket or DOM. */
describe("RttTracker", () => {
  it("a pong matching the ping in flight reports its round trip", () => {
    const t = new RttTracker();
    expect(t.view()).toBeNull();
    t.sent(1_000);
    expect(t.pong(1_000, 1_048)).toEqual({ ms: 48, p50: 48, p95: 48, samples: 1 });
    expect(t.view()?.ms).toBe(48);
  });

  it("ignores stale, duplicate and unmatched pongs", () => {
    const t = new RttTracker();
    expect(t.pong(5, 10)).toBeNull(); // nothing in flight
    t.sent(1_000);
    t.sent(6_000); // the first is now stale
    expect(t.pong(1_000, 6_030)).toBeNull();
    expect(t.view()).toBeNull();
    expect(t.pong(6_000, 6_040)?.ms).toBe(40);
    expect(t.pong(6_000, 6_090)).toBeNull(); // a duplicate of an answered ping
    expect(t.pong(Number.NaN, 7_000)).toBeNull();
    expect(t.view()?.samples).toBe(1);
  });

  it("keeps rolling p50/p95 over the last RTT_WINDOW samples", () => {
    const t = new RttTracker();
    for (let i = 1; i <= 20; i++) {
      t.sent(i * 5_000);
      t.pong(i * 5_000, i * 5_000 + i * 10);
    }
    // 10..200 ms: nearest rank.
    expect(t.view()).toEqual({ ms: 200, p50: 100, p95: 190, samples: 20 });
    for (let i = 21; i <= 20 + RTT_WINDOW; i++) {
      t.sent(i * 5_000);
      t.pong(i * 5_000, i * 5_000 + 30);
    }
    expect(t.view()).toEqual({ ms: 30, p50: 30, p95: 30, samples: RTT_WINDOW });
  });

  it("counts the pings sent since the last frame of any kind", () => {
    const t = new RttTracker();
    t.sent(0);
    expect(t.unanswered).toBe(1);
    t.sent(5_000);
    expect(t.unanswered).toBe(2);
    // #132 round 1: game traffic proves the socket is alive, even with a ping still in flight.
    t.heard();
    expect(t.unanswered).toBe(0);
    for (let i = 2; i <= MISSED_PONG_LIMIT + 1; i++) t.sent(i * 5_000);
    expect(t.unanswered).toBe(MISSED_PONG_LIMIT);
    t.pong((MISSED_PONG_LIMIT + 1) * 5_000, (MISSED_PONG_LIMIT + 1) * 5_000 + 20);
    expect(t.unanswered).toBe(0);
  });

  it("a pong slower than MAX_RTT_MS is no sample (a suspended tab), but still answers its ping", () => {
    const t = new RttTracker();
    t.sent(5_000);
    expect(t.pong(5_000, 5_000 + MAX_RTT_MS + 1)).toBeNull();
    expect(t.view()).toBeNull();
    expect(t.unanswered).toBe(0);
    t.sent(40_000);
    expect(t.pong(40_000, 40_000 + MAX_RTT_MS)?.ms).toBe(MAX_RTT_MS);
  });

  it("measures from the precise send time, matching on the integer id the server echoes", () => {
    const t = new RttTracker();
    t.sent(5_000, 5_000.123456789);
    expect(t.pong(5_000.123456789, 5_042)).toBeNull();
    expect(t.pong(5_000, 5_042.987654321)?.ms).toBeCloseTo(42.864197532, 6);
  });

  it("resumed forgets the ping in flight and the count, but keeps the samples", () => {
    const t = new RttTracker();
    t.sent(0);
    t.pong(0, 50);
    t.sent(5_000);
    t.sent(10_000);
    t.resumed();
    expect(t.unanswered).toBe(0);
    expect(t.pong(10_000, 40_010)).toBeNull();
    expect(t.view()?.ms).toBe(50);
  });

  it("reset forgets the samples and the ping in flight (no stale ms after a reconnect)", () => {
    const t = new RttTracker();
    t.sent(0);
    t.pong(0, 50);
    t.sent(5_000);
    t.reset();
    expect(t.view()).toBeNull();
    expect(t.unanswered).toBe(0);
    expect(t.pong(5_000, 5_030)).toBeNull();
  });
});

describe("percentile", () => {
  it("is nearest-rank on unsorted input", () => {
    expect(percentile([], 50)).toBeNaN();
    expect(percentile([30, 10, 20], 50)).toBe(20);
    expect(percentile([30, 10, 20], 95)).toBe(30);
    expect(percentile([7], 95)).toBe(7);
  });
});

describe("netBadge", () => {
  const rtt = { ms: 47.6, p50: 44.2, p95: 71, samples: 5 };
  it("shows 📶 NN ms while live, Live before the first pong and Reconnecting otherwise", () => {
    expect(netBadge("live", rtt, false)).toEqual({ text: "📶 48 ms", detail: null, off: false });
    expect(netBadge("live", null, false)).toEqual({ text: "● Live", detail: null, off: false });
    expect(netBadge("reconnecting", rtt, false)).toEqual({ text: "○ Reconnecting", detail: null, off: true });
    expect(netBadge("connecting", null, true)).toEqual({ text: "○ Reconnecting", detail: null, off: true });
  });
  it("adds p50/p95 with ?net=1", () => {
    expect(netBadge("live", rtt, true)).toEqual({ text: "📶 48 ms", detail: "p50 44 · p95 71", off: false });
    expect(netBadge("live", null, true).detail).toBeNull();
  });
});

describe("wantsNetDetail", () => {
  it("is on only for net=1", () => {
    expect(wantsNetDetail("?room=ABCDEFGH&net=1")).toBe(true);
    expect(wantsNetDetail("?net=0")).toBe(false);
    expect(wantsNetDetail("")).toBe(false);
  });
});
