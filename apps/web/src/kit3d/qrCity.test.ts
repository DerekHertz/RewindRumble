import { describe, expect, it } from "vitest";
import { isFinderModule, qrMatrix } from "../lib/lobbyMath";
import { decorScale, FACE_SWAP_AT, planTowers, SNAP_SECONDS, towerScale } from "./qrCity";

describe("planTowers", () => {
  const m = qrMatrix("http://192.168.1.20:5173/play?room=RR26");

  it("raises a tidy downtown that never covers finder squares or timing lines", () => {
    const towers = planTowers(m);
    expect(towers.length).toBeGreaterThan(4);
    for (const t of towers) {
      for (let r = t.row; r < t.row + t.span; r++) {
        for (let c = t.col; c < t.col + t.span; c++) {
          expect(r).toBeLessThan(m.size);
          expect(c).toBeLessThan(m.size);
          expect(isFinderModule(m.size, r, c)).toBe(false);
          expect(r === 6 || c === 6).toBe(false);
        }
      }
      expect(t.height).toBeGreaterThanOrEqual(2);
    }
  });

  it("clusters right of centre in the upper half (the reference's skyline corner)", () => {
    const towers = planTowers(m);
    const meanCol = towers.reduce((s, t) => s + t.col, 0) / towers.length / m.size;
    const meanRow = towers.reduce((s, t) => s + t.row, 0) / towers.length / m.size;
    expect(meanCol).toBeGreaterThan(0.6);
    expect(meanRow).toBeLessThan(0.55);
  });

  it("is deterministic for the same join URL", () => {
    expect(planTowers(m)).toEqual(planTowers(qrMatrix("http://192.168.1.20:5173/play?room=RR26")));
  });
});

describe("snap morph curves", () => {
  it("retracts towers fully before the slab lands and pops decor first", () => {
    expect(towerScale(0)).toBe(1);
    expect(towerScale(0.75)).toBe(0);
    expect(towerScale(1)).toBe(0);
    expect(decorScale(0)).toBe(1);
    expect(decorScale(0.55)).toBe(0);
    expect(decorScale(0.3)).toBeLessThan(towerScale(0.3));
  });
});

describe("snap timing", () => {
  it("is a snappy 0.45s morph that swaps to the square code only after the skyline is flush", () => {
    expect(SNAP_SECONDS).toBe(0.45);
    expect(towerScale(FACE_SWAP_AT)).toBe(0);
    expect(decorScale(FACE_SWAP_AT)).toBe(0);
    expect(FACE_SWAP_AT).toBeLessThan(1);
  });
});
