import { describe, expect, it } from "vitest";
import { autoAdvance, photoMonth, SCRAPBOOK_INTERVAL, stepPhoto } from "./scrapbookMath";

describe("Lobby Scrapbook", () => {
  it("wraps both ways and handles an empty or shortened reel", () => {
    expect(stepPhoto(0, -1, 3)).toBe(2);
    expect(stepPhoto(2, 1, 3)).toBe(0);
    expect(stepPhoto(4, 0, 3)).toBe(1);
    expect(stepPhoto(0, 1, 0)).toBe(0);
  });
  it("uses calendar months even west of UTC", () => {
    expect(photoMonth("2026-03-01")).toBe("Mar 2026");
    expect(photoMonth("2026-02-29")).toBeNull();
    expect(photoMonth()).toBeNull();
  });
  it("stops the timer for reduced motion, pause, or a single photo", () => {
    expect(SCRAPBOOK_INTERVAL).toBe(6500);
    expect(autoAdvance(2, false, false)).toBe(true);
    expect(autoAdvance(2, false, true)).toBe(false);
    expect(autoAdvance(2, true, false)).toBe(false);
    expect(autoAdvance(1, false, false)).toBe(false);
  });
});
