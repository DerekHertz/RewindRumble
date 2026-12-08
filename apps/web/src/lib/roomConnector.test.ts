import { describe, expect, it } from "vitest";
import type { LobbySnapshot } from "@rewind-rumble/protocol";
import { KICK_REASON_CODE_ROTATED } from "@rewind-rumble/protocol";
import { browserWake, guestJoinMessage, playPage, rejoinMessage, PROBE_TIMEOUT_MS, RATE_LIMITED_MESSAGE, STALL_MS, startRoomConnection, type ConnectorSocket, type WakeKind } from "./roomConnector";
import { MISSED_PONG_LIMIT, PING_INTERVAL_MS, type RttView } from "../play/heartbeat";
import { RoomInfoError } from "./roomInfo";

/**
 * #137 round 1: a phone on the public link (`?room=<code>`) must never hammer the guest listener with an
 * out-of-date code — every wrong try counts against the whole household's WAN IP — and a seated phone whose
 * link went stale must show "out of date" instead of "Reconnecting" forever.
 */

class FakeSocket implements ConnectorSocket {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  sent: string[] = [];
  close() {
    this.closed = true;
  }
  send(data: string) {
    this.sent.push(data);
  }
  pings() {
    return this.sent.map((t) => JSON.parse(t) as { type: string; ts: number }).filter((m) => m.type === "ping");
  }
  open() {
    this.onopen?.();
  }
  frame(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop() {
    this.onclose?.();
  }
}

const ROOM = { joinUrl: "", players: [], rosterChoices: [] } as unknown as LobbySnapshot;

/** `firstReplies` answer the probes made while starting (the first one is sent synchronously). */
function rig(code: string | null, firstReplies: (() => Promise<LobbySnapshot>)[] = [], opts: { heartbeat?: boolean } = {}) {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number; cancelled?: boolean }[] = [];
  const fetches: (string | null)[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const rtts: (RttView | null)[] = [];
  const replies: (() => Promise<LobbySnapshot>)[] = [...firstReplies];
  const seen = { status: [] as string[], errors: [] as (string | null)[], expired: 0, first: 0, blocked: [] as boolean[] };
  /** `now` is the monotonic clock; `sleep` is how far the wall clock has run ahead of it (Android deep sleep). */
  const clock = { now: 0, sleep: 0 };
  let wake: ((kind: WakeKind) => void) | null = null;
  const conn = startRoomConnection({
    code,
    heartbeat: opts.heartbeat,
    onRtt: (v) => void rtts.push(v),
    now: () => clock.now,
    wallNow: () => clock.now + clock.sleep,
    subscribeWake: (fn) => {
      wake = fn;
      return () => {
        wake = null;
      };
    },
    onBlocked: (b) => void seen.blocked.push(b),
    fetchInfo: (c, signal) => {
      fetches.push(c);
      signals.push(signal);
      const next = replies.shift();
      return next ? next() : Promise.resolve(ROOM);
    },
    openSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    setTimer: (fn, ms) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      const entry = t as (typeof timers)[number];
      entry.cancelled = true;
      const i = timers.indexOf(entry);
      if (i >= 0) timers.splice(i, 1);
    },
    onFirstInfo: () => void seen.first++,
    onSocket: () => {},
    onOpen: () => {},
    onMessage: () => {},
    onStatus: (s) => void seen.status.push(s),
    onError: (e) => void seen.errors.push(e),
    onExpired: () => void seen.expired++,
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  /** Runs every pending timer once (in order), then lets promises settle. */
  const tick = async () => {
    const due = timers.splice(0);
    for (const t of due) if (!t.cancelled) t.fn();
    await flush();
  };
  const fire = (kind: WakeKind) => wake?.(kind);
  return { sockets, timers, fetches, signals, rtts, replies, seen, conn, clock, fire, flush, tick };
}

const stale = () => Promise.reject(new RoomInfoError(403, null));

describe("room connection (guest phone on the public link)", () => {
  it("a seated phone that drops and comes back to a stale code shows out-of-date and stops for good", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    expect(r.fetches).toHaveLength(1);
    expect(r.sockets).toHaveLength(1);
    r.sockets[0]!.open();
    expect(r.seen.status.at(-1)).toBe("live");

    // Wi-Fi blip while the GM rotates the code: the kick never arrives, the socket just drops.
    r.replies.push(stale);
    r.sockets[0]!.drop();
    expect(r.seen.status.at(-1)).toBe("reconnecting");
    await r.tick(); // backoff, then ONE probe of the old code
    expect(r.fetches).toHaveLength(2);
    expect(r.seen.expired).toBe(1);
    expect(r.seen.errors.at(-1)).toMatch(/out of date/i);
    // Stopped: no socket with the old code, no further probes, however long we wait.
    for (let i = 0; i < 10; i++) await r.tick();
    expect(r.sockets).toHaveLength(1);
    expect(r.fetches).toHaveLength(2);
    expect(r.timers).toHaveLength(0);
    // And the page shows the out-of-date screen even though the phone was seated.
    expect(playPage({ seated: true, linkExpired: true })).toBe("expired");
  });

  it("after a server restart each phone sends exactly one request with its old code, even if the server was down a while", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    r.sockets[0]!.drop();
    // Server still down: probes fail at the network level (no request reached it).
    r.replies.push(() => Promise.reject(new TypeError("fetch failed")), () => Promise.reject(new TypeError("fetch failed")));
    await r.tick();
    await r.tick();
    expect(r.sockets).toHaveLength(1); // never opened a socket on an unverified code
    // Server is back (new code after the restart): one 403, then nothing.
    r.replies.push(stale);
    const before = r.fetches.length;
    await r.tick();
    expect(r.fetches.length - before).toBe(1);
    for (let i = 0; i < 5; i++) await r.tick();
    expect(r.fetches.length - before).toBe(1);
    expect(r.sockets).toHaveLength(1);
    expect(r.seen.expired).toBe(1);
  });

  it("a stale code on first load opens no socket at all (one request, not two)", async () => {
    const r = rig("ABCDEFGH", [stale]);
    await r.flush();
    for (let i = 0; i < 5; i++) await r.tick();
    expect(r.fetches).toHaveLength(1);
    expect(r.sockets).toHaveLength(0);
    expect(r.seen.expired).toBe(1);
  });

  it("the rotation kick expires the link at once, with zero further requests", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    r.sockets[0]!.frame({ type: "kicked", reason: KICK_REASON_CODE_ROTATED });
    r.sockets[0]!.drop();
    for (let i = 0; i < 5; i++) await r.tick();
    expect(r.seen.expired).toBe(1);
    expect(r.fetches).toHaveLength(1);
    expect(r.sockets).toHaveLength(1);
  });

  it("a rate limit waits out Retry-After before the next single probe", async () => {
    const r = rig("ABCDEFGH", [() => Promise.reject(new RoomInfoError(429, "30"))]);
    await r.flush();
    expect(r.sockets).toHaveLength(0);
    expect(r.timers.map((t) => t.ms)).toEqual([30_000]);
    await r.tick();
    expect(r.fetches).toHaveLength(2);
    expect(r.sockets).toHaveLength(1);
  });

  it("a GM kick (not a rotation) still reconnects", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    r.sockets[0]!.frame({ type: "kicked", reason: "Removed by Game Master" });
    r.sockets[0]!.drop();
    await r.tick();
    expect(r.seen.expired).toBe(0);
    expect(r.sockets).toHaveLength(2);
  });
});

describe("room connection: half-open socket after a rotation (#137 round 2)", () => {
  /** Seated on the public link, then the Wi-Fi drops without a close frame while the GM rotates the code. */
  async function halfOpen() {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    r.sockets[0]!.frame({ type: "seat-assigned", memberId: "grandma-rose", name: "Grandma", isGuest: false });
    expect(r.seen.status.at(-1)).toBe("live");
    r.replies.push(() => Promise.reject(new RoomInfoError(403, null)));
    return r;
  }
  const stopped = async (r: Awaited<ReturnType<typeof halfOpen>>) => {
    expect(r.sockets[0]!.closed).toBe(true);
    expect(r.seen.expired).toBe(1);
    expect(r.seen.errors.at(-1)).toMatch(/out of date/i);
    expect(playPage({ seated: true, linkExpired: true })).toBe("expired");
    const fetches = r.fetches.length;
    for (let i = 0; i < 5; i++) await r.tick();
    expect(r.fetches).toHaveLength(fetches);
    expect(r.sockets).toHaveLength(1);
    expect(r.timers).toHaveLength(0);
  };

  it("the browser coming back online probes the code, closes the dead socket and shows out-of-date", async () => {
    const r = await halfOpen();
    r.fire("online");
    await r.flush();
    expect(r.fetches).toHaveLength(2);
    await stopped(r);
  });

  it("returning to the page after a silent spell probes the code too", async () => {
    const r = await halfOpen();
    r.clock.now += 10_000;
    r.fire("visible");
    await r.flush();
    expect(r.fetches).toHaveLength(2);
    await stopped(r);
  });

  it("unlocking an Android phone re-checks the code even though performance.now() froze in sleep (#132 round 1)", async () => {
    const r = await halfOpen();
    r.clock.sleep += 10_000; // the monotonic clock did not move; the wall clock did
    r.fire("visible");
    await r.flush();
    expect(r.fetches).toHaveLength(2);
    await stopped(r);
  });

  it("a socket that stays silent is probed by the stall watchdog", async () => {
    const r = await halfOpen();
    r.clock.now += STALL_MS;
    await r.tick();
    expect(r.fetches).toHaveLength(2);
    await stopped(r);
  });

  it("a healthy socket is left alone: a quick glance back sends nothing, a valid code keeps it open", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    r.clock.now += 1_000;
    r.fire("visible");
    await r.flush();
    expect(r.fetches).toHaveLength(1);
    r.fire("online");
    await r.flush();
    expect(r.fetches).toHaveLength(2);
    expect(r.sockets[0]!.closed).toBe(false);
    expect(r.seen.expired).toBe(0);
  });

  it("browserWake reports `online` and a return to visible, and unsubscribes", () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: "hidden" as DocumentVisibilityState });
    const seen: WakeKind[] = [];
    const off = browserWake(win, doc)((k) => seen.push(k));
    doc.dispatchEvent(new Event("visibilitychange"));
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("online"));
    expect(seen).toEqual(["visible", "online"]);
    off();
    win.dispatchEvent(new Event("online"));
    expect(seen).toHaveLength(2);
  });
});

describe("room connection: rate limit cap (#137 round 2)", () => {
  const limited = () => Promise.reject(new RoomInfoError(429, "30"));

  it("stops background retries after 2 consecutive 429s and waits for the player to tap retry", async () => {
    const r = rig("ABCDEFGH", [limited]);
    await r.flush();
    r.replies.push(limited);
    await r.tick();
    expect(r.fetches).toHaveLength(2);
    expect(r.timers).toHaveLength(0);
    expect(r.seen.errors.at(-1)).toBe(RATE_LIMITED_MESSAGE);
    expect(r.seen.blocked.at(-1)).toBe(true);
    for (let i = 0; i < 5; i++) await r.tick();
    expect(r.fetches).toHaveLength(2);
    expect(r.sockets).toHaveLength(0);
    // Tap retry: one probe, and once it passes the socket opens.
    r.conn.retry();
    await r.flush();
    expect(r.fetches).toHaveLength(3);
    expect(r.seen.blocked.at(-1)).toBe(false);
    expect(r.sockets).toHaveLength(1);
  });

  it("a 429 followed by a pass resets the count", async () => {
    const r = rig("ABCDEFGH", [limited]);
    await r.flush();
    await r.tick(); // passes: socket opens
    r.sockets[0]!.open();
    r.sockets[0]!.drop();
    r.replies.push(limited);
    await r.tick();
    expect(r.timers.map((t) => t.ms)).toContain(30_000);
    expect(r.seen.blocked).not.toContain(true);
  });
});

describe("room connection (home Wi-Fi, no code)", () => {
  it("keeps master's behaviour: info and socket at once, reconnect with backoff, never 'expired'", async () => {
    const r = rig(null);
    await r.flush();
    expect(r.fetches).toEqual([null]);
    expect(r.sockets).toHaveLength(1);
    r.sockets[0]!.drop();
    await r.tick();
    expect(r.sockets).toHaveLength(2);
    expect(r.fetches).toHaveLength(1);
    expect(r.seen.expired).toBe(0);
  });
});

describe("play page", () => {
  it("an expired link wins over the seat and the picker", () => {
    expect(playPage({ seated: true, linkExpired: true })).toBe("expired");
    expect(playPage({ seated: false, linkExpired: true })).toBe("expired");
    expect(playPage({ seated: true, linkExpired: false })).toBe("controller");
    expect(playPage({ seated: false, linkExpired: false })).toBe("picker");
    expect(playPage({ seated: true, linkExpired: false, blocked: true })).toBe("blocked");
    expect(playPage({ seated: true, linkExpired: true, blocked: true })).toBe("expired");
  });
});

describe("room connection: heartbeat (#132)", () => {
  /** A phone seated on a live socket with the heartbeat on. */
  async function live(code: string | null = "ABCDEFGH") {
    const r = rig(code, [], { heartbeat: true });
    await r.flush();
    r.sockets[0]!.open();
    return r;
  }
  const pingTimers = (r: Awaited<ReturnType<typeof live>>) => r.timers.filter((t) => t.ms === PING_INTERVAL_MS);

  it("pings every 5 s while open, and a matching pong reports the round trip", async () => {
    const r = await live();
    expect(pingTimers(r)).toHaveLength(1);
    expect(r.sockets[0]!.pings()).toHaveLength(0);
    r.clock.now = 5_000;
    await r.tick();
    expect(r.sockets[0]!.pings()).toEqual([{ type: "ping", ts: 5_000 }]);
    r.clock.now = 5_042;
    r.sockets[0]!.frame({ type: "pong", ts: 5_000 });
    expect(r.rtts.at(-1)).toEqual({ ms: 42, p50: 42, p95: 42, samples: 1 });
    r.clock.now = 10_000;
    await r.tick();
    expect(r.sockets[0]!.pings()).toHaveLength(2);
    r.clock.now = 10_070;
    r.sockets[0]!.frame({ type: "pong", ts: 10_000 });
    expect(r.rtts.at(-1)).toEqual({ ms: 70, p50: 42, p95: 70, samples: 2 });
  });

  it("ignores a pong that answers no ping in flight", async () => {
    const r = await live();
    r.clock.now = 5_000;
    await r.tick();
    const before = r.rtts.length;
    r.sockets[0]!.frame({ type: "pong", ts: 1 });
    r.sockets[0]!.frame({ type: "pong", ts: "5000" });
    expect(r.rtts).toHaveLength(before);
  });

  it("sends no ping while closed or reconnecting, and a reconnect starts from no number", async () => {
    const r = await live();
    r.clock.now = 5_000;
    await r.tick();
    r.clock.now = 5_030;
    r.sockets[0]!.frame({ type: "pong", ts: 5_000 });
    expect(r.rtts.at(-1)?.ms).toBe(30);

    r.sockets[0]!.drop();
    expect(r.rtts.at(-1)).toBeNull();
    expect(pingTimers(r)).toHaveLength(0);
    // Backoff, probe, a new socket that has not opened yet: nothing is pinged.
    for (let i = 0; i < 4; i++) {
      r.clock.now += 5_000;
      await r.tick();
    }
    expect(r.sockets).toHaveLength(2);
    expect(r.sockets[0]!.pings()).toHaveLength(1);
    expect(r.sockets[1]!.pings()).toHaveLength(0);
    // A late pong from the old socket shows nothing.
    r.sockets[0]!.frame({ type: "pong", ts: 5_000 });
    expect(r.rtts.at(-1)).toBeNull();

    r.sockets[1]!.open();
    expect(r.rtts.at(-1)).toBeNull();
    r.clock.now += 5_000;
    await r.tick();
    expect(r.sockets[1]!.pings()).toHaveLength(1);
    expect(r.sockets[0]!.pings()).toHaveLength(1);
  });

  it("stops pinging once disposed or expired", async () => {
    const r = await live();
    r.conn.dispose();
    for (let i = 0; i < 3; i++) await r.tick();
    expect(r.sockets[0]!.pings()).toHaveLength(0);
    const e = await live();
    e.sockets[0]!.frame({ type: "kicked", reason: KICK_REASON_CODE_ROTATED });
    for (let i = 0; i < 3; i++) await e.tick();
    expect(e.sockets[0]!.pings()).toHaveLength(0);
  });

  it("a half-open socket is dropped after missed pongs, then the code is re-checked before a new socket", async () => {
    const r = await live();
    for (let i = 1; i <= MISSED_PONG_LIMIT; i++) {
      r.clock.now = i * PING_INTERVAL_MS;
      await r.tick();
    }
    expect(r.sockets[0]!.closed).toBe(false);
    r.clock.now = (MISSED_PONG_LIMIT + 1) * PING_INTERVAL_MS;
    await r.tick(); // the third interval finds two pings unanswered
    expect(r.sockets[0]!.closed).toBe(true);
    expect(r.seen.status.at(-1)).toBe("reconnecting");
    expect(r.rtts.at(-1)).toBeNull();
    expect(r.sockets[0]!.pings()).toHaveLength(MISSED_PONG_LIMIT);
    // The browser's own close event, whenever it comes, schedules nothing more.
    const timers = r.timers.length;
    r.sockets[0]!.drop();
    expect(r.timers).toHaveLength(timers);
    await r.tick(); // backoff -> one probe -> a new socket
    expect(r.fetches).toHaveLength(2);
    expect(r.sockets).toHaveLength(2);
  });

  it("any frame counts as a sign of life", async () => {
    const r = await live();
    for (let i = 1; i <= 6; i++) {
      r.clock.now = i * PING_INTERVAL_MS;
      await r.tick();
      r.sockets[0]!.frame({ type: "player-jump", memberId: "x" });
    }
    expect(r.sockets[0]!.closed).toBe(false);
  });

  it("game traffic between pings keeps the socket: it drops only after 2 full intervals with no frame (#132 round 1)", async () => {
    const r = await live();
    r.clock.now = 5_000;
    await r.tick(); // ping 1
    r.clock.now = 8_000;
    r.sockets[0]!.frame({ type: "player-jump", memberId: "x" });
    r.clock.now = 10_000;
    await r.tick(); // ping 2: the first since the frame
    r.clock.now = 15_000;
    await r.tick(); // pongs are slow, but only one ping has gone unanswered since the frame
    expect(r.sockets[0]!.closed).toBe(false);
    expect(r.sockets[0]!.pings()).toHaveLength(3);
    r.clock.now = 20_000;
    await r.tick(); // two whole intervals of silence: half-open
    expect(r.sockets[0]!.closed).toBe(true);
    expect(r.seen.status.at(-1)).toBe("reconnecting");
  });

  it("resuming from a ~30 s tab suspension keeps a healthy socket and pings afresh (#132 round 1)", async () => {
    const r = await live();
    r.clock.now = 5_000;
    await r.tick();
    r.clock.now = 10_000;
    await r.tick();
    // Suspended: both pongs are queued behind the overdue heartbeat tick, which runs first at 40 s.
    r.clock.now = 40_000;
    await r.tick();
    expect(r.sockets[0]!.closed).toBe(false);
    expect(r.sockets[0]!.pings().at(-1)).toEqual({ type: "ping", ts: 40_000 });
    r.sockets[0]!.frame({ type: "pong", ts: 5_000 });
    r.sockets[0]!.frame({ type: "pong", ts: 10_000 });
    expect(r.rtts.filter((v) => v !== null)).toHaveLength(0); // no 30,000 ms spike
    r.clock.now = 40_045;
    r.sockets[0]!.frame({ type: "pong", ts: 40_000 });
    expect(r.rtts.at(-1)).toEqual({ ms: 45, p50: 45, p95: 45, samples: 1 });
    r.clock.now = 45_000;
    await r.tick();
    expect(r.sockets[0]!.closed).toBe(false);
  });

  it("an Android deep sleep (wall clock ran, monotonic froze) is a resume too", async () => {
    const r = await live();
    r.clock.now = 5_000;
    await r.tick();
    r.clock.now = 10_000;
    await r.tick();
    r.clock.sleep = 30_000;
    r.clock.now = 15_000;
    await r.tick();
    expect(r.sockets[0]!.closed).toBe(false);
    expect(r.sockets[0]!.pings()).toHaveLength(3);
  });

  it("a pong that lands after a ~30 s suspension records no 30,000 ms round trip", async () => {
    const r = await live();
    r.clock.now = 5_000;
    await r.tick();
    r.clock.now = 35_000; // the pong callback runs before the overdue tick
    r.sockets[0]!.frame({ type: "pong", ts: 5_000 });
    expect(r.rtts.filter((v) => v !== null)).toHaveLength(0);
    expect(r.sockets[0]!.closed).toBe(false);
  });

  it("a pong after an Android sleep (monotonic froze, wall clock ran 30 s) records no bogus round trip (#132 round 2)", async () => {
    const r = await live();
    r.clock.now = 5_000;
    await r.tick();
    r.clock.sleep = 30_000; // asleep: performance.now() barely moved
    r.clock.now = 5_040;
    r.sockets[0]!.frame({ type: "pong", ts: 5_000 }); // runs before the overdue tick
    expect(r.rtts.filter((v) => v !== null)).toHaveLength(0);
    // The next fresh ping still measures normally.
    r.clock.now = 10_000;
    await r.tick();
    r.clock.now = 10_050;
    r.sockets[0]!.frame({ type: "pong", ts: 10_000 });
    expect(r.rtts.at(-1)?.ms).toBe(50);
  });

  it("a backward wall-clock step never drops a real pong (#132 round 2)", async () => {
    const r = await live();
    r.clock.now = 5_000;
    await r.tick();
    r.clock.sleep = -60_000;
    r.clock.now = 5_060;
    r.sockets[0]!.frame({ type: "pong", ts: 5_000 });
    expect(r.rtts.at(-1)?.ms).toBe(60);
  });

  it("pings carry integer milliseconds, so the server's echo always matches (#132 round 1)", async () => {
    const r = await live();
    r.clock.now = 5_000.123456789;
    await r.tick();
    const ts = r.sockets[0]!.pings()[0]!.ts;
    expect(Number.isInteger(ts)).toBe(true);
    r.clock.now = 5_042.987654321;
    r.sockets[0]!.frame({ type: "pong", ts });
    expect(r.rtts.at(-1)?.ms).toBeCloseTo(42.864197532, 6);
  });

  it("home Wi-Fi phones get the heartbeat too, and a dead socket reconnects at once", async () => {
    const r = await live(null);
    for (let i = 1; i <= MISSED_PONG_LIMIT + 1; i++) {
      r.clock.now = i * PING_INTERVAL_MS;
      await r.tick();
    }
    expect(r.sockets[0]!.closed).toBe(true);
    await r.tick();
    expect(r.sockets).toHaveLength(2);
  });

  it("is off unless asked for (TV and GM sockets)", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    for (let i = 0; i < 3; i++) await r.tick();
    expect(r.sockets[0]!.sent).toHaveLength(0);
    expect(r.rtts).toHaveLength(0);
  });
});

describe("room connection: hung probes and Retry-After (#132, PR #137 B2)", () => {
  const hung = () => new Promise<LobbySnapshot>(() => {});

  it("a hung liveness probe is aborted after PROBE_TIMEOUT_MS and never blocks the next one", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    r.replies.push(hung);
    r.fire("online");
    await r.flush();
    expect(r.fetches).toHaveLength(2);
    expect(r.timers.map((t) => t.ms)).toContain(PROBE_TIMEOUT_MS);
    r.fire("online"); // still in flight: not doubled up
    await r.flush();
    expect(r.fetches).toHaveLength(2);
    r.clock.now += PROBE_TIMEOUT_MS;
    await r.tick();
    expect(r.signals[1]!.aborted).toBe(true);
    expect(r.seen.expired).toBe(0);
    expect(r.sockets[0]!.closed).toBe(false);
    r.fire("online");
    await r.flush();
    expect(r.fetches).toHaveLength(3);
  });

  it("a hung first probe times out and is retried with backoff", async () => {
    const r = rig("ABCDEFGH", [hung]);
    await r.flush();
    expect(r.sockets).toHaveLength(0);
    await r.tick(); // the timeout fires
    expect(r.signals[0]!.aborted).toBe(true);
    expect(r.seen.errors.at(-1)).toMatch(/retrying/i);
    await r.tick(); // backoff -> the second probe passes
    expect(r.fetches).toHaveLength(2);
    expect(r.sockets).toHaveLength(1);
  });

  it("an answered probe clears its timeout", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    expect(r.timers).toHaveLength(0);
    expect(r.signals[0]!.aborted).toBe(false);
  });

  it("a 429 on a liveness probe pauses probing for Retry-After", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    r.replies.push(() => Promise.reject(new RoomInfoError(429, "60")));
    r.fire("online");
    await r.flush();
    expect(r.fetches).toHaveLength(2);
    r.clock.now += 10_000;
    r.fire("online");
    r.fire("visible");
    r.clock.now += STALL_MS;
    await r.tick(); // the stall watchdog too
    expect(r.fetches).toHaveLength(2);
    r.clock.now = 60_000 + 1;
    r.fire("online");
    await r.flush();
    expect(r.fetches).toHaveLength(3);
  });

  it("a socket that drops inside a Retry-After pause waits it out before probing", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    r.replies.push(() => Promise.reject(new RoomInfoError(429, "30")));
    r.fire("online");
    await r.flush();
    r.clock.now = 1_000;
    r.sockets[0]!.drop();
    expect(r.timers.map((t) => t.ms)).toEqual([29_000]);
  });

  it("a 429 that lands after the socket dropped still delays the reconnect probe (#132 round 1)", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    let answer!: (e: unknown) => void;
    r.replies.push(() => new Promise<LobbySnapshot>((_, reject) => (answer = reject)));
    r.fire("online"); // a wake probe goes out
    await r.flush();
    expect(r.fetches).toHaveLength(2);
    r.clock.now = 100;
    r.sockets[0]!.drop(); // the reconnect probe is scheduled after the 300 ms backoff
    expect(r.timers.map((t) => t.ms)).toEqual([PROBE_TIMEOUT_MS, 300]); // the wake probe's timeout, the backoff
    r.clock.now = 200;
    answer(new RoomInfoError(429, "30"));
    await r.flush();
    // The 300 ms backoff probe (due at 400 ms) is pushed back to the end of the Retry-After.
    expect(r.timers.map((t) => t.ms)).toEqual([30_000]);
    expect(r.fetches).toHaveLength(2);
    r.clock.now = 30_200;
    await r.tick();
    expect(r.fetches).toHaveLength(3);
    expect(r.sockets).toHaveLength(2);
  });

  /** Runs only the pending timer of `ms` (the others, e.g. a probe's timeout, stay pending). */
  const runOnly = async (r: ReturnType<typeof rig>, ms: number) => {
    const i = r.timers.findIndex((t) => t.ms === ms);
    expect(i).toBeGreaterThanOrEqual(0);
    const [t] = r.timers.splice(i, 1);
    t!.fn();
    await r.flush();
  };
  const probeTimers = (r: ReturnType<typeof rig>) => r.timers.filter((t) => t.ms !== PROBE_TIMEOUT_MS).map((t) => t.ms);

  it("a late wake 429 also holds back the retry after an in-flight reconnect probe fails (#132 round 2)", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    let wakeAnswer!: (e: unknown) => void;
    let reconnectAnswer!: (e: unknown) => void;
    r.replies.push(() => new Promise<LobbySnapshot>((_, reject) => (wakeAnswer = reject)));
    r.replies.push(() => new Promise<LobbySnapshot>((_, reject) => (reconnectAnswer = reject)));
    r.fire("online"); // the wake probe goes out
    await r.flush();
    r.clock.now = 100;
    r.sockets[0]!.drop(); // backoff 300 ms
    r.clock.now = 400;
    await runOnly(r, 300); // the reconnect probe goes out too
    expect(r.fetches).toHaveLength(3);
    r.clock.now = 500;
    wakeAnswer(new RoomInfoError(429, "30")); // quiet until 30.5 s
    await r.flush();
    r.clock.now = 600;
    reconnectAnswer(new TypeError("Failed to fetch")); // the reconnect probe fails on its own
    await r.flush();
    // Not the 700 ms backoff (1.3 s): the next probe waits out the Retry-After.
    expect(probeTimers(r)).toEqual([29_900]);
  });

  it("a backward wall-clock step never stretches a Retry-After (#132 round 2)", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    r.replies.push(() => Promise.reject(new RoomInfoError(429, "30")));
    r.fire("online");
    await r.flush();
    r.clock.sleep = -59_000; // NTP pulls the wall clock back 59 s
    r.clock.now = 1_000;
    r.sockets[0]!.drop();
    expect(probeTimers(r)).toEqual([29_000]); // not 88,000
  });

  it("a backward wall-clock step never blocks liveness probes past Retry-After (#132 round 2)", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    r.replies.push(() => Promise.reject(new RoomInfoError(429, "30")));
    r.fire("online");
    await r.flush();
    expect(r.fetches).toHaveLength(2);
    r.clock.sleep = -59_000;
    r.clock.now = 30_001;
    r.fire("online");
    await r.flush();
    expect(r.fetches).toHaveLength(3);
  });

  it("a backward wall-clock step never skips the wake re-check (#132 round 2)", async () => {
    const r = rig("ABCDEFGH");
    await r.flush();
    r.sockets[0]!.open();
    r.clock.sleep = -60_000; // the wall clock jumped back; 10 s really passed
    r.clock.now = 10_000;
    r.fire("visible");
    await r.flush();
    expect(r.fetches).toHaveLength(2);
  });

  it("dispose aborts a probe in flight", async () => {
    const r = rig("ABCDEFGH", [hung]);
    await r.flush();
    r.conn.dispose();
    expect(r.signals[0]!.aborted).toBe(true);
    expect(r.timers).toHaveLength(0);
  });
});

describe("PR #161: a phone coming back after a blip", () => {
  it("re-joins its own seat: a roster seat by id, a guest naming its seat so the grace hands it back", () => {
    const key = "k".repeat(20);
    expect(rejoinMessage({ memberId: "m-ann", isGuest: false }, null, key)).toEqual({ type: "join-seat", memberId: "m-ann", deviceKey: key });
    expect(rejoinMessage({ memberId: "g-1", isGuest: true }, { name: " Gus ", color: "mint", hat: "none" }, key)).toEqual({
      type: "join-guest",
      name: "Gus",
      bodyColor: "mint",
      hat: "none",
      memberId: "g-1",
      deviceKey: key,
    });
    expect(rejoinMessage(null, { name: "Gus" }, key)).toBeNull();
  });

  it("a guest's first join already carries the device key its reconnect will offer (round 3)", () => {
    const key = "k".repeat(20);
    const first = guestJoinMessage({ name: " Gus ", color: "mint", hat: "none" }, key);
    expect(first).toEqual({ type: "join-guest", name: "Gus", bodyColor: "mint", hat: "none", deviceKey: key });
    expect(first).not.toHaveProperty("memberId");
    const again = rejoinMessage({ memberId: "g-1", isGuest: true }, { name: "Gus", color: "mint", hat: "none" }, key);
    expect(again).toMatchObject({ memberId: "g-1", deviceKey: key });
  });
});
