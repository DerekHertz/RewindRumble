import { describe, expect, it } from "vitest";
import {
  DEVICE_KEY_STORAGE,
  deviceKey,
  roomCodeFromSearch,
  roomRefusal,
  withoutGmSelfies,
  withRoomCode,
} from "./roomCode";

/** #131: phones that scanned the TV's QR through the public tunnel carry `?room=<code>`. */
describe("room join code (guest listener)", () => {
  it("reads the code from the page URL, upper-cased; anything else is no code", () => {
    expect(roomCodeFromSearch("?room=7k3m9qa2")).toBe("7K3M9QA2");
    expect(roomCodeFromSearch("?x=1&room=ABCDEFGH")).toBe("ABCDEFGH");
    expect(roomCodeFromSearch("?room=%20ABCDEFGH%20")).toBe("ABCDEFGH");
    for (const search of ["", "?room=", "?room=short", "?room=ABCDEFGHI", "?room=ABC%2FEFGH", "?invite=ABCDEFGH"]) {
      expect(roomCodeFromSearch(search), search).toBeNull();
    }
  });

  it("carries the code on the guest room routes only", () => {
    expect(withRoomCode("/api/room/info", "ABCDEFGH")).toBe("/api/room/info?room=ABCDEFGH");
    expect(withRoomCode("/ws/room?x=1", "ABCDEFGH")).toBe("/ws/room?x=1&room=ABCDEFGH");
    // On the LAN (no code) nothing changes, and /ws/gm never carries one.
    expect(withRoomCode("/ws/room", null)).toBe("/ws/room");
    expect(withRoomCode("/ws/gm", "ABCDEFGH")).toBe("/ws/gm");
  });

  it("a refused reconnect stops on a stale code and waits out a rate limit", () => {
    // 403 with a code: the GM rotated it (or the link is wrong) — stop, don't burn the family's attempts.
    expect(roomRefusal(403, null, true)).toEqual({ kind: "stale" });
    // 403 without a code is the LAN-only room seen through a tunnel: keep the old message.
    expect(roomRefusal(403, null, false)).toEqual({ kind: "forbidden" });
    expect(roomRefusal(429, "30", true)).toEqual({ kind: "wait", ms: 30_000 });
    expect(roomRefusal(429, null, true)).toEqual({ kind: "wait", ms: 60_000 });
    expect(roomRefusal(429, "nonsense", true)).toEqual({ kind: "wait", ms: 60_000 });
    expect(roomRefusal(200, null, true)).toEqual({ kind: "retry" });
    expect(roomRefusal(502, null, true)).toEqual({ kind: "retry" });
  });

  it("Retry-After as an HTTP-date waits until that date, and every wait is clamped (#132 round 1)", () => {
    const now = Date.parse("2026-12-05T12:00:00Z");
    const at = (ms: number) => new Date(now + ms).toUTCString();
    expect(roomRefusal(429, at(5 * 60_000), true, now)).toEqual({ kind: "wait", ms: 5 * 60_000 });
    // A date already past (clock skew): try again shortly, not never and not at once.
    expect(roomRefusal(429, at(-60_000), true, now)).toEqual({ kind: "wait", ms: 1_000 });
    // Never longer than the server's longest lockout (15 min), however far off the header says.
    expect(roomRefusal(429, at(24 * 3_600_000), true, now)).toEqual({ kind: "wait", ms: 15 * 60_000 });
    expect(roomRefusal(429, "999999", true, now)).toEqual({ kind: "wait", ms: 15 * 60_000 });
    expect(roomRefusal(429, " 30 ", true, now)).toEqual({ kind: "wait", ms: 30_000 });
    // Not a number, not a date: the default wait, never "retry at once".
    for (const junk of ["1.5", "-5", "nonsense", ""]) expect(roomRefusal(429, junk, true, now)).toEqual({ kind: "wait", ms: 60_000 });
  });

  it("Retry-After dates must be real HTTP-dates: junk falls back to the 60 s default, not a 1 s clamp (#132 round 2)", () => {
    const now = Date.parse("2026-12-05T12:00:00Z");
    // V8 reads these as dates in 2001 (or similar); none is an HTTP-date.
    for (const junk of ["Jan 1", "Friday", "Dec 2026", "2026-12-05T12:05:00Z", "12/05/2026", "Sat, 05 Dec 2026"])
      expect(roomRefusal(429, junk, true, now)).toEqual({ kind: "wait", ms: 60_000 });
    // A well-formed HTTP-date more than a day in the past is a broken clock, not a deadline.
    expect(roomRefusal(429, new Date(now - 2 * 86_400_000).toUTCString(), true, now)).toEqual({ kind: "wait", ms: 60_000 });
    // RFC 7231's IMF-fixdate and asctime forms still work.
    expect(roomRefusal(429, "Sat, 05 Dec 2026 12:00:30 GMT", true, now)).toEqual({ kind: "wait", ms: 30_000 });
    expect(roomRefusal(429, "Sat Dec  5 12:00:30 2026", true, now)).toEqual({ kind: "wait", ms: 30_000 });
  });

  it("each phone keeps one device key (what proves a reload is the same phone)", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const a = deviceKey(storage);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(store.get(DEVICE_KEY_STORAGE)).toBe(a);
    expect(deviceKey(storage)).toBe(a);
    // A tampered value is replaced, not sent.
    store.set(DEVICE_KEY_STORAGE, "nope");
    const b = deviceKey(storage);
    expect(b).toMatch(/^[0-9a-f]{32}$/);
    // Private mode (storage throws) still yields a key for this page's life.
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(deviceKey(broken)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("without any storage the key is still stable for the page's life (#137 round 1)", () => {
    const a = deviceKey(null);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(deviceKey(null)).toBe(a);
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    expect(deviceKey(broken)).toBe(a);
    // Storage that reads but silently drops writes (some private modes) behaves the same.
    const forgetful = { getItem: () => null, setItem: () => {} };
    expect(deviceKey(forgetful)).toBe(a);
  });

  it("guest phones get no GM-only selfie URLs (initials instead of a broken image), wherever they sit", () => {
    const room = {
      players: [{ memberId: "m1", avatar: { selfieUrl: "/api/gm/members/m1/selfie?v=1", hat: "none" } }],
      rosterChoices: [{ memberId: "m2", avatar: { selfieUrl: null } }],
      showState: { hotSeat: { target: { selfieUrl: "/api/gm/members/m1/selfie?v=2" } }, note: "/api/gm/x" },
      other: { selfieUrl: "https://cdn.example/x.png" },
    };
    const out = withoutGmSelfies(room);
    expect(out.players[0]!.avatar).toEqual({ selfieUrl: null, hat: "none" });
    expect(out.rosterChoices[0]!.avatar.selfieUrl).toBeNull();
    expect(out.showState.hotSeat.target.selfieUrl).toBeNull();
    expect(out.showState.note).toBe("/api/gm/x");
    expect(out.other.selfieUrl).toBe("https://cdn.example/x.png");
    expect(room.players[0]!.avatar.selfieUrl).toBe("/api/gm/members/m1/selfie?v=1");
  });

  it("DER-86: the room selfie route (GM listener only) is stripped for guest phones too", () => {
    const out = withoutGmSelfies({ avatar: { selfieUrl: "/api/room/selfie/m1?v=1" }, media: { url: "/api/room/media/x/file" } });
    expect(out.avatar.selfieUrl).toBeNull();
    expect(out.media.url).toBe("/api/room/media/x/file");
  });
});
