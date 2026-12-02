import { describe, expect, it } from "vitest";
import {
  advanceMorph,
  cooldownLabel,
  cooldownRemaining,
  decorScale,
  easeInOutCubic,
  emoteForPress,
  FLAT_HEIGHT,
  flatViewDistance,
  HAT_CYCLE,
  isDark,
  isFinderModule,
  longestRider,
  moduleCenter,
  moduleHeight,
  morphState,
  MoveThrottle,
  nextHat,
  pushFeed,
  qrDecor,
  qrMatrix,
  qrSvgPath,
  ringVector,
  updateRiders,
  clipSfx,
} from "./lobbyMath";

const JOIN = "http://192.168.1.20:3001/play";

describe("qrMatrix", () => {
  it("builds the real module matrix with the three finder squares", () => {
    const m = qrMatrix(JOIN);
    expect((m.size - 17) % 4).toBe(0);
    expect(m.dark).toHaveLength(m.size * m.size);
    // Finder pattern: dark 7×7 ring, light ring inside, dark 3×3 core.
    for (const [r0, c0] of [
      [0, 0],
      [0, m.size - 7],
      [m.size - 7, 0],
    ] as const) {
      for (let i = 0; i < 7; i++) {
        expect(isDark(m, r0, c0 + i)).toBe(true);
        expect(isDark(m, r0 + 6, c0 + i)).toBe(true);
        expect(isDark(m, r0 + i, c0)).toBe(true);
      }
      expect(isDark(m, r0 + 1, c0 + 1)).toBe(false);
      expect(isDark(m, r0 + 3, c0 + 3)).toBe(true);
    }
    // Timing pattern alternates along row 6.
    for (let c = 8; c < m.size - 8; c++) expect(isDark(m, 6, c)).toBe(c % 2 === 0);
  });

  it("is deterministic and changes with the URL", () => {
    expect(qrMatrix(JOIN)).toEqual(qrMatrix(JOIN));
    expect(qrMatrix(JOIN).dark).not.toEqual(qrMatrix("http://10.0.0.5:3001/play").dark);
  });

  it("isDark is false outside the matrix", () => {
    const m = qrMatrix(JOIN);
    expect(isDark(m, -1, 0)).toBe(false);
    expect(isDark(m, 0, m.size)).toBe(false);
  });

  it("finder detection covers exactly three 7×7 squares", () => {
    const size = 25;
    let n = 0;
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (isFinderModule(size, r, c)) n++;
    expect(n).toBe(3 * 49);
    expect(isFinderModule(size, size - 1, size - 1)).toBe(false);
  });

  it("SVG path has one square per dark module, offset by the quiet zone", () => {
    const m = qrMatrix(JOIN);
    const path = qrSvgPath(m);
    const darkCount = m.dark.filter(Boolean).length;
    expect(path.match(/h1v1h-1z/g)).toHaveLength(darkCount);
    expect(path.startsWith("M4 4")).toBe(true);
  });
});

describe("qrDecor", () => {
  it("decorates every dark module exactly once and keeps finders as plinths", () => {
    const m = qrMatrix(JOIN);
    const decor = qrDecor(m);
    expect(decor).toHaveLength(m.dark.filter(Boolean).length);
    expect(decor.every((d) => isDark(m, d.row, d.col))).toBe(true);
    expect(decor.filter((d) => d.kind === "finder").every((d) => isFinderModule(m.size, d.row, d.col))).toBe(true);
    const kinds = new Set(decor.map((d) => d.kind));
    for (const k of ["tower", "tree", "cube", "star"]) expect(kinds.has(k as never)).toBe(true);
    expect(qrDecor(m)).toEqual(decor);
  });

  it("module centres are symmetric about the slab centre with row 0 on top", () => {
    const [x0, y0] = moduleCenter(21, 0, 0, 1);
    const [x1, y1] = moduleCenter(21, 20, 20, 1);
    expect(x0).toBeCloseTo(-x1);
    expect(y0).toBeCloseTo(-y1);
    expect(y0).toBeGreaterThan(0);
  });
});

describe("morph math", () => {
  it("eases from 0 to 1 monotonically", () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5);
    let prev = -1;
    for (let t = 0; t <= 1; t += 0.05) {
      const v = easeInOutCubic(t);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    expect(easeInOutCubic(-2)).toBe(0);
    expect(easeInOutCubic(7)).toBe(1);
  });

  it("advances at a constant rate toward the target and clamps", () => {
    expect(advanceMorph(0, 1, 0.55, 1.1)).toBeCloseTo(0.5);
    expect(advanceMorph(0.9, 1, 1, 1.1)).toBe(1);
    expect(advanceMorph(0.2, 0, 1, 1.1)).toBe(0);
    expect(advanceMorph(0.5, 1, -1, 1.1)).toBe(0.5);
  });

  it("towers retract fully flush and trees/stars vanish before the slab lands", () => {
    expect(moduleHeight(3, 0)).toBe(3);
    expect(moduleHeight(3, 0.8)).toBeCloseTo(FLAT_HEIGHT);
    expect(moduleHeight(3, 1)).toBeCloseTo(FLAT_HEIGHT);
    expect(decorScale(0)).toBe(1);
    expect(decorScale(0.75)).toBe(0);
    expect(decorScale(1)).toBe(0);
    expect(moduleHeight(3, 0.3)).toBeGreaterThan(moduleHeight(3, 0.5));
  });

  it("reports chaos / morphing / flat", () => {
    expect(morphState(0)).toBe("chaos");
    expect(morphState(0.4)).toBe("morphing");
    expect(morphState(1)).toBe("flat");
  });

  it("places the flat slab so it fills the requested share of the screen", () => {
    const fov = 35;
    const d = flatViewDistance(fov, 16 / 9, 6, 0.66);
    const visibleH = 2 * d * Math.tan(((fov * Math.PI) / 180) / 2);
    expect(6 / visibleH).toBeCloseTo(0.66);
    // Portrait screens are limited by width instead.
    const dp = flatViewDistance(fov, 0.5, 6, 0.66);
    expect(dp).toBeGreaterThan(d);
    const visibleW = 2 * dp * Math.tan(((fov * Math.PI) / 180) / 2) * 0.5;
    expect(6 / visibleW).toBeCloseTo(0.66);
  });
});

describe("move ring", () => {
  it("maps drag offsets to a clamped unit vector with +y forward", () => {
    expect(ringVector(0, -50, 100)).toEqual({ x: 0, y: 0.5 });
    expect(ringVector(500, 0, 100)).toEqual({ x: 1, y: 0 });
    const diag = ringVector(300, 300, 100);
    expect(Math.hypot(diag.x, diag.y)).toBeCloseTo(1, 1);
    expect(diag.y).toBeLessThan(0);
    expect(ringVector(5, 5, 100)).toEqual({ x: 0, y: 0 });
    expect(ringVector(10, 10, 0)).toEqual({ x: 0, y: 0 });
  });

  it("throttles to ~20Hz, drops repeats and always sends the release", () => {
    const t = new MoveThrottle(50);
    expect(t.offer({ x: 0.5, y: 0 }, 0)).toEqual({ x: 0.5, y: 0 });
    expect(t.offer({ x: 0.6, y: 0 }, 20)).toBeNull();
    expect(t.offer({ x: 0.6, y: 0 }, 60)).toEqual({ x: 0.6, y: 0 });
    expect(t.offer({ x: 0.6, y: 0 }, 200)).toBeNull();
    expect(t.offer({ x: 3, y: -9 }, 300)).toEqual({ x: 1, y: -1 });
    expect(t.release(301)).toEqual({ x: 0, y: 0 });
    expect(t.release(400)).toBeNull();
  });
});

describe("cooldowns and buttons", () => {
  it("long press turns a toot into a mega rip", () => {
    expect(emoteForPress(100)).toBe("toot");
    expect(emoteForPress(449)).toBe("toot");
    expect(emoteForPress(450)).toBe("mega-rip");
  });

  it("counts down and labels the remaining time", () => {
    expect(cooldownRemaining(5000, 2600)).toBe(2400);
    expect(cooldownRemaining(1000, 2000)).toBe(0);
    expect(cooldownLabel(2400)).toBe("2.4s");
    expect(cooldownLabel(2401)).toBe("2.5s");
    expect(cooldownLabel(30)).toBe("0.1s");
    expect(cooldownLabel(0)).toBe("");
  });

  it("cycles through all 8 hats and wraps", () => {
    expect(HAT_CYCLE).toHaveLength(8);
    let h = HAT_CYCLE[0]!;
    const seen = new Set([h]);
    for (let i = 0; i < 8; i++) {
      h = nextHat(h);
      seen.add(h);
    }
    expect(seen.size).toBe(8);
    expect(nextHat("cat-ears")).toBe("none");
  });

  it("maps soundboard clips to recorded sounds", () => {
    expect(clipSfx("mega-rip")).toBe("rip");
    expect(clipSfx("rimshot")).toBe("rimshot");
  });
});

describe("TV feed and monarch", () => {
  it("keeps the newest 3 feed entries", () => {
    let feed = pushFeed([], { id: 1, text: "a" });
    for (let i = 2; i <= 5; i++) feed = pushFeed(feed, { id: i, text: String(i) });
    expect(feed.map((f) => f.id)).toEqual([5, 4, 3]);
  });

  it("crowns the longest current rider", () => {
    let riders = updateRiders(new Map(), ["a"], 1000);
    riders = updateRiders(riders, ["a", "b"], 2000);
    expect(longestRider(riders)).toBe("a");
    riders = updateRiders(riders, ["b"], 3000);
    expect(longestRider(riders)).toBe("b");
    expect(riders.get("b")).toBe(2000);
    expect(longestRider(updateRiders(riders, [], 4000))).toBeNull();
  });
});
