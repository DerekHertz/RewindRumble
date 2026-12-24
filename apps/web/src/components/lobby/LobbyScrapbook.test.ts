import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startReel } from "./LobbyScrapbook";
import { autoAdvance, SCRAPBOOK_INTERVAL } from "./scrapbookMath";

const photos = ["a", "b", "c", "d"].map((id) => ({ id, url: "/api/room/media/" + id + "/file", caption: id }));
const decode = vi.fn<() => Promise<void>>();
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("Image", class { decode = decode; });
  decode.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob() })));
  let id = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:" + id++);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("warms two at a time, waits a full interval after decode and reuses slide one on the next loop", async () => {
  const display = vi.fn();
  let ready!: () => void;
  const hold = () => new Promise<void>((resolve) => { ready = resolve; });
  decode.mockImplementationOnce(hold).mockImplementationOnce(hold);
  const reel = startReel(photos, display);
  reel.play(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  await tick(SCRAPBOOK_INTERVAL);
  expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual(photos.map((p) => p.url + "?w=1600"));
  expect(display).not.toHaveBeenCalled();
  ready();
  await tick(SCRAPBOOK_INTERVAL - 1);
  expect(display).toHaveBeenCalledExactlyOnceWith({ displayedIndex: 0, src: "blob:0" });
  expect(decode).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(decode).toHaveBeenCalledTimes(2);
  await tick(2000);
  expect(display).toHaveBeenCalledTimes(1);
  ready();
  await tick(3 * SCRAPBOOK_INTERVAL);
  expect(display.mock.calls.map(([slide]) => slide.src)).toEqual(["blob:0", "blob:1", "blob:2", "blob:3", "blob:0"]);
  expect(fetch).toHaveBeenCalledTimes(4);
  reel.dispose();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(4);
  await tick(2 * SCRAPBOOK_INTERVAL);
  expect(display).toHaveBeenCalledTimes(5);
});

it("ignores stale decodes and keeps manual navigation available while paused or reduced", async () => {
  const display = vi.fn();
  let late!: () => void;
  decode.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }));
  const reel = startReel(photos, display);
  reel.play(autoAdvance(4, true, false));
  await tick();
  reel.step(-1);
  await tick(2 * SCRAPBOOK_INTERVAL);
  late();
  await tick();
  expect(display).toHaveBeenCalledExactlyOnceWith({ displayedIndex: 3, src: "blob:3" });
  reel.play(autoAdvance(4, false, true));
  reel.step(1);
  await tick(2 * SCRAPBOOK_INTERVAL);
  expect(display).toHaveBeenCalledTimes(2);
  expect(display).toHaveBeenLastCalledWith({ displayedIndex: 0, src: "blob:0" });
  reel.dispose();
});

it("recovers from a hung decode and a broken slide", async () => {
  const display = vi.fn();
  decode.mockImplementationOnce(() => new Promise(() => {})).mockRejectedValueOnce(new Error("bad image"));
  const reel = startReel(photos, display);
  reel.play(true);
  await tick(12000 + 2 * SCRAPBOOK_INTERVAL);
  expect(display).toHaveBeenCalledExactlyOnceWith({ displayedIndex: 2, src: "blob:2" });
  reel.dispose();
});
