import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PHOTO_HOLD_MS, PhotoFrame, type PhotoState } from "./photoFrame";

describe("Finale family photo frame", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("press 1 → hold expires → press 2 → press 3: the frame opens every time", () => {
    const seen: PhotoState[] = [];
    const f = new PhotoFrame((s) => seen.push(s));
    f.press();
    expect(f.current).toEqual({ seq: 1, open: true });
    vi.advanceTimersByTime(PHOTO_HOLD_MS + 10);
    expect(f.current).toEqual({ seq: 1, open: false });
    // Well past the shutter's cooldown.
    vi.advanceTimersByTime(5000);
    f.press();
    expect(f.current).toEqual({ seq: 2, open: true });
    vi.advanceTimersByTime(PHOTO_HOLD_MS + 10);
    expect(f.current.open).toBe(false);
    f.press();
    expect(f.current).toEqual({ seq: 3, open: true });
    expect(seen.filter((s) => s.open).map((s) => s.seq)).toEqual([1, 2, 3]);
    f.dispose();
  });

  it("a press during the hold restarts it; dispose cancels the close", () => {
    const f = new PhotoFrame(() => {});
    f.press();
    vi.advanceTimersByTime(PHOTO_HOLD_MS - 100);
    f.press();
    vi.advanceTimersByTime(200);
    expect(f.current).toEqual({ seq: 2, open: true });
    f.dispose();
    vi.advanceTimersByTime(PHOTO_HOLD_MS * 2);
    expect(f.current.open).toBe(true);
  });
});
