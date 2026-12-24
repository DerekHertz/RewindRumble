import { afterEach, describe, expect, it, vi } from "vitest";
import { displayPhotoUrl, PhotoCache } from "./photoCache";

const room = "/api/room/media/x/file";
const gm = "/api/gm/media/x/file";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function browser() {
  vi.stubGlobal("window", globalThis);
  let id = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:" + id++);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async () => new Response("photo")));
}

describe("displayPhotoUrl", () => {
  it("targets only room and GM files, replacing widths without changing the protocol URL", () => {
    expect(displayPhotoUrl(room)).toBe(room + "?w=1600");
    expect(displayPhotoUrl(gm + "?v=2#preview", 480)).toBe(gm + "?v=2&w=480#preview");
    expect(displayPhotoUrl(room + "?w=480&w=960", 960)).toBe(room + "?w=960");
    for (const path of ["data:image/png,x", "blob:42", "https://other" + room, "/demo/a", "/api/submit/t/media/x/file", room + "/more", "/api/gm/media/x"]) {
      expect(displayPhotoUrl(path)).toBe(path);
    }
  });
});

describe("PhotoCache", () => {
  it("deduplicates pending fetches, evicts the oldest of 61 and disposes exactly once", async () => {
    browser();
    const cache = new PhotoCache();
    const a = cache.prefetch(room);
    expect(cache.prefetch(displayPhotoUrl(room))).toBe(a);
    expect(await a).toBe("blob:0");
    expect(await cache.prefetch(room)).toBe("blob:0");
    expect(fetch).toHaveBeenCalledExactlyOnceWith(room + "?w=1600", expect.objectContaining({ cache: "no-store" }));
    for (let i = 1; i <= 60; i++) await cache.prefetch(room + "?id=" + i);
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:0");
    cache.dispose();
    cache.dispose();
    expect(new Set(vi.mocked(URL.revokeObjectURL).mock.calls.flat()).size).toBe(61);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(61);
  });

  it("falls back without a browser, object URLs, or a successful response", async () => {
    const cache = new PhotoCache();
    const original = displayPhotoUrl(room);
    expect(await cache.prefetch(room)).toBe(original);
    browser();
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response("", { status: 404 }));
    expect(await cache.prefetch(room)).toBe(original);
    expect(await cache.prefetch(room)).toBe(original);
    vi.stubGlobal("URL", {});
    expect(await cache.prefetch(room)).toBe(original);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("aborts active requests and ignores late results and queued work on disposal", async () => {
    browser();
    const cache = new PhotoCache();
    const requests = [room, gm, room + "?v=2"].map((url) => cache.prefetch(url));
    cache.dispose();
    expect(await Promise.all(requests)).toEqual([room + "?w=1600", gm + "?w=1600", room + "?v=2&w=1600"]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
