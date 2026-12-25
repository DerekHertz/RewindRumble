import { describe, expect, it, vi } from "vitest";
import { clampCrop, computeCropRect, hasWebGL } from "./toyFace";

it("retries unavailable and throwing WebGL probes, releases the context and caches only success", () => {
  const loseContext = vi.fn();
  const getExtension = vi.fn().mockReturnValue({ loseContext });
  const getContext = vi.fn()
    .mockReturnValueOnce(null).mockReturnValueOnce(null)
    .mockImplementationOnce(() => { throw new Error("GPU unavailable"); })
    .mockReturnValue({ getExtension });
  const createElement = vi.fn(() => ({ getContext }));
  vi.stubGlobal("document", { createElement });
  try {
    expect(hasWebGL()).toBe(false);
    expect(hasWebGL()).toBe(false);
    expect(hasWebGL()).toBe(true);
    expect(getExtension).toHaveBeenCalledWith("WEBGL_lose_context");
    expect(loseContext).toHaveBeenCalledOnce();
    expect(hasWebGL()).toBe(true);
    expect(createElement).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
  }
});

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
