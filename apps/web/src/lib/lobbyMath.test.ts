import { describe, expect, it } from "vitest";
import {
  blastOf,
  clampPropVelocity,
  PROP_MAX_RISE,
  PROP_MAX_SPEED_XZ,
  propBlastVelocity,
  tomatoLabel,
  cooldownLabel,
  cooldownRemaining,
  easeInOutCubic,
  emoteForPress,
  HAT_CYCLE,
  isDark,
  isFinderModule,
  longestRider,
  morphState,
  MoveThrottle,
  nextHat,
  pushFeed,
  qrMatrix,
  qrSvgPath,
  ringVector,
  updateRiders,
  clipSfx,
  FALL_GRAVITY_SCALE,
  FALL_SUPPORT_Y,
  fallGravityScale,
  fallSeconds,
  LOBBY_GRAVITY,
  parseControllerMode,
  POOF_Y,
  RESPAWN_Y,
  shouldPoof,
  SIMPLE_STEP_MS,
  stepRemainder,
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

  it("reports chaos / morphing / flat", () => {
    expect(morphState(0)).toBe("chaos");
    expect(morphState(0.4)).toBe("morphing");
    expect(morphState(1)).toBe("flat");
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
    expect(tomatoLabel(0)).toBe("🍅 TOMATO");
    expect(tomatoLabel(1399)).toBe("⏳ 1.4s");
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

describe("off-edge fall → POOF! → respawn", () => {
  it("only plummets with snappy cartoon gravity once off the deck and falling", () => {
    expect(fallGravityScale(0.24, -3)).toBe(1);
    expect(fallGravityScale(FALL_SUPPORT_Y + 0.01, -3)).toBe(1);
    expect(fallGravityScale(-0.5, -3)).toBe(FALL_GRAVITY_SCALE);
    // Still rising (a yeet arc dipping under the deck line) keeps normal gravity.
    expect(fallGravityScale(-0.5, 2)).toBe(1);
    expect(FALL_GRAVITY_SCALE).toBeGreaterThan(2);
  });

  it("poofs at a tight threshold just under the island and respawns well above the deck", () => {
    expect(shouldPoof(-2.3)).toBe(false);
    expect(shouldPoof(POOF_Y - 0.01)).toBe(true);
    expect(POOF_Y).toBeGreaterThan(-3);
    expect(RESPAWN_Y).toBeGreaterThan(3.5);
  });

  it("walking off the edge reaches the POOF! in a quick 0.35–0.6s, far faster than plain gravity", () => {
    const t = fallSeconds();
    expect(t).toBeGreaterThan(0.35);
    expect(t).toBeLessThan(0.6);
    // Same drop under plain world gravity takes noticeably longer (the old floaty fall).
    const plain = Math.sqrt((2 * (0.24 - POOF_Y)) / LOBBY_GRAVITY);
    expect(t).toBeLessThan(plain * 0.9);
  });
});

describe("Simple Mode controller", () => {
  it("defaults to the Full controller and only accepts the two known modes", () => {
    expect(parseControllerMode(null)).toBe("full");
    expect(parseControllerMode("simple")).toBe("simple");
    expect(parseControllerMode("full")).toBe("full");
    expect(parseControllerMode("SIMPLE")).toBe("full");
  });

  it("a brief arrow tap still walks for the minimum step; a long hold stops on release", () => {
    expect(stepRemainder(0)).toBe(SIMPLE_STEP_MS);
    expect(stepRemainder(100)).toBe(SIMPLE_STEP_MS - 100);
    expect(stepRemainder(SIMPLE_STEP_MS + 500)).toBe(0);
    expect(stepRemainder(-20)).toBe(SIMPLE_STEP_MS);
  });
});

describe("TOOT! / MEGA RIP blasts on loose props", () => {
  const heading = { x: 1, z: 0 };

  it("a single MEGA RIP still launches a nearby prop hard (the scatter stays fun)", () => {
    const v = propBlastVelocity({ x: 0, y: 0, z: 0 }, 1, 0, true, heading)!;
    expect(v.x).toBeGreaterThan(12);
    expect(v.y).toBeGreaterThan(8);
    expect(propBlastVelocity({ x: 0, y: 0, z: 0 }, blastOf(true).radius + 0.1, 0, true, heading)).toBeNull();
    expect(propBlastVelocity({ x: 0, y: 0, z: 0 }, 4, 0, false, heading)).toBeNull();
  });

  it("twelve simultaneous MEGA RIPs from every side cap a prop at 15 u/s across and 11 u/s up", () => {
    let v = { x: 0, y: 0, z: 0 };
    let peakXZ = 0;
    let peakUp = 0;
    for (let k = 0; k < 12; k++) {
      // Tooters ring the prop, mostly on one side so their pushes stack (the worst case: 107 u/s unclamped).
      const a = -0.3 + (k % 4) * 0.2;
      v = propBlastVelocity(v, Math.cos(a) * 0.6, Math.sin(a) * 0.6, true, heading)!;
      peakXZ = Math.max(peakXZ, Math.hypot(v.x, v.z));
      peakUp = Math.max(peakUp, v.y);
    }
    expect(peakXZ).toBeLessThanOrEqual(PROP_MAX_SPEED_XZ + 1e-9);
    expect(peakUp).toBeLessThanOrEqual(PROP_MAX_RISE);
    expect(peakXZ).toBeGreaterThan(PROP_MAX_SPEED_XZ - 0.5);
    expect(peakUp).toBe(PROP_MAX_RISE);
  });

  it("clamps keep direction and leave falls alone", () => {
    const c = clampPropVelocity({ x: 30, y: -40, z: 40 });
    expect(Math.hypot(c.x, c.z)).toBeCloseTo(PROP_MAX_SPEED_XZ);
    expect(c.x / c.z).toBeCloseTo(30 / 40);
    expect(c.y).toBe(-40);
    expect(clampPropVelocity({ x: 3, y: 4, z: 0 })).toEqual({ x: 3, y: 4, z: 0 });
  });
});
