import { describe, expect, it } from "vitest";
import { clampCrop, computeCropRect } from "./toyFace";

describe("selfie crop math", () => {
  it("returns a centered square at zoom 1", () => {
    expect(computeCropRect(1000, 800, { x: 0.5, y: 0.5, zoom: 1 })).toEqual({ sx: 100, sy: 0, size: 800 });
  });

  it("shrinks the square when zooming and keeps it inside the photo", () => {
    const r = computeCropRect(1000, 800, { x: 0, y: 1, zoom: 2 });
    expect(r).toEqual({ sx: 0, sy: 400, size: 400 });
  });

  it("clamps crop centers and zoom to sane ranges", () => {
    const c = clampCrop(1000, 1000, { x: -3, y: 9, zoom: 99 });
    expect(c.zoom).toBe(3.5);
    expect(c.x).toBeCloseTo(1 / 7);
    expect(c.y).toBeCloseTo(1 - 1 / 7);
  });
});
