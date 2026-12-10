import { describe, expect, it } from "vitest";
import type { RoomCodeInfo, TunnelStatus } from "@rewind-rumble/protocol";
import type { RoomCodeApi } from "./JoinCodePanel";
import { createRoomCodePoller } from "./roomCodePoller";

const off: TunnelStatus = { state: "off", publicUrl: null, detail: null, launches: 0 };
const info = (code: string): RoomCodeInfo => ({ code, joinUrl: `http://192.168.1.10:3001/play`, publicBaseUrl: null, guestPlayPath: `/play?room=${code}`, tunnel: off, roomVersion: 0 });

/** A room-code API whose GETs resolve only when the test says so, in any order, ignoring abort signals. */
function deferredApi() {
  const pending: { resolve: (i: RoomCodeInfo) => void; reject: (e: unknown) => void }[] = [];
  const api: RoomCodeApi = {
    get: () => new Promise<RoomCodeInfo>((resolve, reject) => pending.push({ resolve, reject })),
    rotate: () => Promise.reject(new Error("unused")),
  };
  return { api, pending };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("room-code poller (#133 round 1: a late poll never restores a retired join code)", () => {
  it("a poll that started before a rotation and lands after it is discarded", async () => {
    const { api, pending } = deferredApi();
    const seen: string[] = [];
    const p = createRoomCodePoller(api, { onInfo: (i) => seen.push(i.code), onError: () => {} });
    p.load(); // in flight with the OLD code
    p.set(info("NEWCODE1")); // the GM rotated
    pending[0].resolve(info("OLDCODE0")); // the stale poll lands late
    await flush();
    expect(seen).toEqual(["NEWCODE1"]);
    p.stop();
  });

  it("out-of-order poll answers: only the newest request may win", async () => {
    const { api, pending } = deferredApi();
    const seen: string[] = [];
    const p = createRoomCodePoller(api, { onInfo: (i) => seen.push(i.code), onError: () => {} });
    p.load();
    p.load();
    pending[1].resolve(info("NEWER"));
    await flush();
    pending[0].resolve(info("OLDER"));
    await flush();
    expect(seen).toEqual(["NEWER"]);
    p.stop();
  });

  it("nothing lands after stop (unmount), errors included", async () => {
    const { api, pending } = deferredApi();
    const seen: unknown[] = [];
    const p = createRoomCodePoller(api, { onInfo: (i) => seen.push(i), onError: (e) => seen.push(e) });
    p.load();
    p.load();
    p.stop();
    pending[0].resolve(info("LATE"));
    pending[1].reject(new Error("late failure"));
    await flush();
    expect(seen).toEqual([]);
  });

  it("a stale failure never replaces fresh info with an error", async () => {
    const { api, pending } = deferredApi();
    const errors: unknown[] = [];
    const p = createRoomCodePoller(api, { onInfo: () => {}, onError: (e) => errors.push(e) });
    p.load();
    p.set(info("ROTATED1"));
    pending[0].reject(new Error("old request failed"));
    await flush();
    expect(errors).toEqual([]);
    p.stop();
  });
});
