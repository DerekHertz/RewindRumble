import { describe, expect, it } from "vitest";
import type { LobbySnapshot } from "@rewind-rumble/protocol";
import { KICK_REASON_CODE_ROTATED } from "@rewind-rumble/protocol";
import { playPage, startRoomConnection, type ConnectorSocket } from "./roomConnector";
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
  close() {
    this.closed = true;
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
function rig(code: string | null, firstReplies: (() => Promise<LobbySnapshot>)[] = []) {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const fetches: (string | null)[] = [];
  const replies: (() => Promise<LobbySnapshot>)[] = [...firstReplies];
  const seen = { status: [] as string[], errors: [] as (string | null)[], expired: 0, first: 0 };
  const dispose = startRoomConnection({
    code,
    fetchInfo: (c) => {
      fetches.push(c);
      const next = replies.shift();
      return next ? next() : Promise.resolve(ROOM);
    },
    openSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimer: () => {},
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
    for (const t of due) t.fn();
    await flush();
  };
  return { sockets, timers, fetches, replies, seen, dispose, flush, tick };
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
  });
});
