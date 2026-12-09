import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createFetchTransport } from "../api/client";
import type { LobbySnapshot } from "@rewind-rumble/protocol";
import { gmAccessRefused, gmPairingWatch, goToGmPairPage, GM_PAIR_PAGE, isGmUnpaired, resetGmPairRedirectForTests } from "./gmPairRedirect";
import { startRoomConnection, type ConnectorSocket } from "./roomConnector";

function answer(status: number, body: unknown) {
  return async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("DER-86: unpaired or revoked GM tabs go to the pair page", () => {
  afterEach(() => {
    resetGmPairRedirectForTests();
    vi.unstubAllGlobals();
  });

  it("only the gm_device_unpaired 403 counts", () => {
    expect(isGmUnpaired(403, "gm_device_unpaired")).toBe(true);
    expect(isGmUnpaired(403, "forbidden")).toBe(false);
    expect(isGmUnpaired(401, "gm_device_unpaired")).toBe(false);
  });

  it("a GM API refusal does a full navigation to /gm, once", async () => {
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { assign } });
    const transport = createFetchTransport("", answer(403, { error: "This device isn't paired", code: "gm_device_unpaired" }));
    await expect(transport({ method: "GET", path: "/api/gm/overview" })).rejects.toBeInstanceOf(ApiError);
    await expect(transport({ method: "POST", path: "/api/gm/room-code/rotate" })).rejects.toBeInstanceOf(ApiError);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(GM_PAIR_PAGE);
  });

  it("other errors stay on the page", async () => {
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { assign } });
    for (const [status, code] of [[403, "forbidden"], [404, "not_found"], [500, "internal"]] as const) {
      const transport = createFetchTransport("", answer(status, { error: "x", code }));
      await expect(transport({ method: "GET", path: "/api/gm/overview" })).rejects.toBeInstanceOf(ApiError);
    }
    expect(assign).not.toHaveBeenCalled();
  });

  it("a refused GM socket asks the API whether this device is unpaired", async () => {
    expect(await gmAccessRefused(answer(403, { code: "gm_device_unpaired" }) as typeof fetch)).toBe(true);
    expect(await gmAccessRefused(answer(200, { code: "ABCD" }) as typeof fetch)).toBe(false);
    expect(await gmAccessRefused(answer(403, { code: "forbidden" }) as typeof fetch)).toBe(false);
    expect(await gmAccessRefused((async () => Promise.reject(new Error("offline"))) as typeof fetch)).toBe(false);
  });

  it("goToGmPairPage is a no-op without a browser", () => {
    expect(goToGmPairPage(undefined)).toBe(false);
  });

  /**
   * PR #165: a tablet already showing "reconnecting" (Wi-Fi off) that is revoked, or whose pairing runs out,
   * gets a refused `/ws/gm` on every retry once Wi-Fi is back. Each failed reconnect re-checks the pairing,
   * so it lands on the pair page instead of retrying forever. The laptop's own tab never probes or leaves.
   */
  function gmTab(hostname: string, answers: boolean[]) {
    const sockets: { onopen: (() => void) | null; onclose: (() => void) | null }[] = [];
    const timers: (() => void)[] = [];
    const probes: number[] = [];
    const assign = vi.fn();
    const onDrop = gmPairingWatch({
      hostname,
      probe: async () => {
        probes.push(probes.length);
        return answers.shift() ?? false;
      },
      leave: () => goToGmPairPage({ assign }),
    });
    startRoomConnection({
      code: null,
      fetchInfo: async () => ({ joinUrl: "", players: [], rosterChoices: [] }) as unknown as LobbySnapshot,
      openSocket: () => {
        const s: ConnectorSocket = { onopen: null, onmessage: null, onclose: null, onerror: null, close: () => {}, send: () => {} };
        sockets.push(s);
        return s;
      },
      setTimer: (fn) => void timers.push(fn),
      clearTimer: () => {},
      onFirstInfo: () => {},
      onSocket: () => {},
      onOpen: () => {},
      onMessage: () => {},
      onStatus: () => {},
      onError: () => {},
      onExpired: () => {},
      onDropped: onDrop,
    });
    const flush = () => new Promise((r) => setTimeout(r, 0));
    /** The newest socket is refused (or drops), then the backoff timer fires the next attempt. */
    const refuse = async () => {
      sockets.at(-1)!.onclose?.();
      await flush();
      timers.splice(0).forEach((fn) => fn());
    };
    return { sockets, probes, assign, refuse, flush };
  }

  it("a GM tab already reconnecting re-checks its pairing on every failed reconnect and goes to the pair page", async () => {
    // Offline (probe fails: stay), still offline, then back on Wi-Fi and revoked.
    const tab = gmTab("192.168.1.10", [false, false, true]);
    tab.sockets[0]!.onopen?.();
    await tab.refuse(); // Wi-Fi drops
    await tab.refuse(); // a reconnect, refused
    expect(tab.assign).not.toHaveBeenCalled();
    await tab.refuse(); // Wi-Fi back: refused again, now unpaired
    expect(tab.probes).toHaveLength(3);
    expect(tab.assign).toHaveBeenCalledTimes(1);
    expect(tab.assign).toHaveBeenCalledWith(GM_PAIR_PAGE);
    await tab.refuse();
    expect(tab.assign).toHaveBeenCalledTimes(1);
  });

  it("the laptop's own localhost tab never probes or leaves", async () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      resetGmPairRedirectForTests();
      const tab = gmTab(host, [true, true, true]);
      await tab.refuse();
      await tab.refuse();
      expect(tab.probes, host).toHaveLength(0);
      expect(tab.assign, host).not.toHaveBeenCalled();
    }
  });
});
