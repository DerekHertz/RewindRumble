import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createFetchTransport } from "../api/client";
import { gmAccessRefused, goToGmPairPage, GM_PAIR_PAGE, isGmUnpaired, resetGmPairRedirectForTests } from "./gmPairRedirect";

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
});
