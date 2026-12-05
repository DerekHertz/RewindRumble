import { describe, expect, it } from "vitest";
import { BADGE_EDGE, easeOffset, layoutBadges, worstOverlap, type BadgeBox, type Offset } from "./badgeLayout";

const NAMES = ["Grandma Rose", "Grandpa Hal", "Mom Claire", "Dad Dave", "Aunt Maya", "Uncle Leo", "Cousin Sam", "Cousin Zoe"];
/** ~8.6 px per character of the 15 px Fredoka badge, plus padding and border. */
const box = (id: string, x: number, y: number, scale = 1): BadgeBox => ({ id, x, y, w: (id.length * 8.6 + 26) * scale, h: 25 * scale });

/** 8 chibis on one pad at 1280×720 (the front-right 2×2 pad's slots, heads ~140 px above the feet). */
function crowd(scale = 1): BadgeBox[] {
  const slots: Array<[number, number]> = [[0.95, 5.3], [0.95, 4.35], [1.95, 4.35], [0.95, 3.4], [1.95, 3.4], [2.95, 3.4], [0.95, 2.45], [1.95, 2.45]];
  return slots.map(([r, n], i) => box(NAMES[i]!, (438 + 33.4 * r) * scale, (430.6 + 16.7 * n - 139) * scale, scale));
}

function onScreen(boxes: BadgeBox[], offs: Map<string, Offset>, vw: number, vh: number) {
  for (const b of boxes) {
    const o = offs.get(b.id)!;
    expect(b.x + o.dx - b.w / 2).toBeGreaterThanOrEqual(0);
    expect(b.y + o.dy - b.h / 2).toBeGreaterThanOrEqual(0);
    expect(b.x + o.dx + b.w / 2).toBeLessThanOrEqual(vw);
    expect(b.y + o.dy + b.h / 2).toBeLessThanOrEqual(vh);
  }
}

describe("D-29 TV badge declutter", () => {
  it("8 badges on one pad: they start badly overlapped and end ≤ 2 px apart, all fully on screen (1280×720 and 1920×1080)", () => {
    for (const [scale, vw, vh] of [
      [1, 1280, 720],
      [1.5, 1920, 1080],
    ] as const) {
      const boxes = crowd(scale);
      expect(worstOverlap(boxes, new Map())).toBeGreaterThan(10);
      const offs = layoutBadges(boxes, vw, vh);
      expect(worstOverlap(boxes, offs)).toBeLessThanOrEqual(2);
      onScreen(boxes, offs, vw, vh);
    }
  });

  it("a lone badge (and badges already apart) stay exactly where they are", () => {
    const solo = [box("Ana", 300, 200)];
    expect(layoutBadges(solo, 1280, 720).get("Ana")).toEqual({ dx: 0, dy: 0 });
    const apart = [box("Ana", 300, 200), box("Ben", 600, 200)];
    for (const o of layoutBadges(apart, 1280, 720).values()) expect(o).toEqual({ dx: 0, dy: 0 });
  });

  it("badges never hide under a TV panel (the act card, the header): they move clear of it", () => {
    const card = { x0: 625, y0: 120, x1: 1225, y1: 600 };
    const header = { x0: 30, y0: 25, x1: 500, y1: 125 };
    // (Ids are unique, as the scene's seat ids are: the crowd already has a "Grandpa Hal".)
    const boxes = [box("Grandpa Joe", 640, 300), box("Uncle Leo", 300, 110), ...crowd()];
    const offs = layoutBadges(boxes, 1280, 720, new Map(), [card, header]);
    expect(worstOverlap(boxes, offs)).toBeLessThanOrEqual(2);
    for (const b of boxes) {
      const o = offs.get(b.id)!;
      const r = { x0: b.x + o.dx - b.w / 2, y0: b.y + o.dy - b.h / 2, x1: b.x + o.dx + b.w / 2, y1: b.y + o.dy + b.h / 2 };
      for (const p of [card, header]) expect(Math.min(r.x1, p.x1) <= Math.max(r.x0, p.x0) || Math.min(r.y1, p.y1) <= Math.max(r.y0, p.y0), b.id).toBe(true);
    }
  });

  it("badges past the frame's edge are pulled fully on screen", () => {
    const edge = [box("Grandma Rose", 10, 5), box("Cousin Zoe", 1275, 715)];
    const offs = layoutBadges(edge, 1280, 720);
    onScreen(edge, offs, 1280, 720);
    const a = offs.get("Grandma Rose")!;
    expect(edge[0]!.x + a.dx - edge[0]!.w / 2).toBeGreaterThanOrEqual(BADGE_EDGE - 1e-9);
  });

  it("is deterministic and stable: feeding the last layout back in keeps every badge put", () => {
    const boxes = crowd();
    const first = layoutBadges(boxes, 1280, 720);
    expect(layoutBadges([...boxes].reverse(), 1280, 720)).toEqual(first);
    const again = layoutBadges(boxes, 1280, 720, first);
    for (const [id, o] of first) expect(again.get(id)).toEqual(o);
    // A chibi drifting a few px doesn't reshuffle the stack.
    const nudged = boxes.map((b, i) => (i === 3 ? { ...b, x: b.x + 4 } : b));
    const after = layoutBadges(nudged, 1280, 720, first);
    for (const [id, o] of first) if (id !== boxes[3]!.id) expect(after.get(id)).toEqual(o);
  });

  /**
   * Work done inside `fn`, counted instead of timed (a wall-clock bound failed under PC load): every element any Map
   * iterator yields. The pass keeps placed badges in a Map, so each badge-vs-badge test walks it once per neighbour.
   */
  function pairVisits(fn: () => void): number {
    const proto = Map.prototype as unknown as Record<PropertyKey, (this: Map<unknown, unknown>) => Iterator<unknown>>;
    const keys = ["entries", "values", "keys", Symbol.iterator] as const;
    const saved = keys.map((k) => proto[k]!);
    let visits = 0;
    keys.forEach((k, i) => {
      proto[k] = function (this: Map<unknown, unknown>) {
        const it = saved[i]!.call(this);
        const counted = {
          next: () => {
            const r = it.next();
            if (!r.done) visits++;
            return r;
          },
          [Symbol.iterator]: () => counted,
        };
        return counted;
      };
    });
    try {
      fn();
    } finally {
      keys.forEach((k, i) => (proto[k] = saved[i]!));
    }
    return visits;
  }

  it("is cheap: 28 badges in one heap stay inside a fixed budget of badge-pair visits", () => {
    const boxes: BadgeBox[] = [];
    for (let i = 0; i < 28; i++) boxes.push(box(`Seat ${i} ${NAMES[i % 8]}`, 300 + (i % 7) * 30, 300 + Math.floor(i / 7) * 14));
    let prev = new Map<string, Offset>();
    const cold = pairVisits(() => (prev = layoutBadges(boxes, 1280, 720)));
    let warm = 0;
    for (let k = 0; k < 50; k++) warm += pairVisits(() => (prev = layoutBadges(boxes, 1280, 720, prev)));
    // Today ~35k cold and ~20k per warm frame. The floor proves the counter still sees the pairwise work; the ceilings
    // leave ~2x headroom, while one more O(n) factor (an O(n^3) pass) costs ~28x.
    expect(cold).toBeGreaterThan(5_000);
    expect(cold).toBeLessThan(70_000);
    expect(warm / 50).toBeLessThan(40_000);
    onScreen(boxes, prev, 1280, 720);
  });

  it("eases toward the target, and snaps when k = 1 (reduced motion: no glide)", () => {
    const cur = { dx: 0, dy: 0 };
    expect(easeOffset(cur, { dx: 0, dy: -40 }, 0.25)).toBe(true);
    expect(cur.dy).toBeCloseTo(-10);
    const still = { dx: 0, dy: 0 };
    easeOffset(still, { dx: 12, dy: -40 }, 1);
    expect(still).toEqual({ dx: 12, dy: -40 });
    expect(easeOffset(still, { dx: 12, dy: -40 }, 1)).toBe(false);
  });

  /**
   * Review 1 of #56, finding 2: two 120×28 badges at (400, 334) and (434, 333 ↔ 335). Run the scene's per-frame loop
   * (lay out with last frame's targets, ease toward them) while the second one bobs 2 px across the first's height.
   */
  function bob(k: number, frames = 180, settle = 60) {
    const a = { id: "a", x: 400, y: 334, w: 120, h: 28 };
    const cur = new Map([["a", { dx: 0, dy: 0 }], ["b", { dx: 0, dy: 0 }]]);
    let prev = new Map<string, Offset>();
    const lifted = new Set<string>();
    let worst = 0;
    for (let f = 0; f < frames; f++) {
      // b sits at 335 for the first second (the pair glides apart once), then bobs 335 ↔ 333 every frame.
      const boxes: BadgeBox[] = [a, { id: "b", x: 434, y: f < settle || f % 2 === 0 ? 335 : 333, w: 120, h: 28 }];
      prev = layoutBadges(boxes, 1280, 720, prev);
      for (const [id, o] of cur) easeOffset(o, prev.get(id)!, k);
      if (f < settle) continue;
      for (const [id, o] of prev) if (o.dy < 0) lifted.add(id);
      worst = Math.max(worst, worstOverlap(boxes, cur));
    }
    return { worst, lifted };
  }

  it("holds the stacking order while a neighbour bobs 2 px across it: no lift trading, no glide overlap at 60 fps", () => {
    const { worst, lifted } = bob(1 - Math.exp(-(1 / 60) * 14));
    expect(worst).toBe(0);
    expect([...lifted]).toHaveLength(1);
  });

  it("reduced motion (snap) holds the same order: one badge keeps the lift, every frame", () => {
    const { worst, lifted } = bob(1);
    expect([...lifted]).toHaveLength(1);
    expect(worst).toBe(0);
  });

  it("the order still flips once the neighbour really passes: a full badge height lower, it keeps its natural spot", () => {
    const a = { id: "a", x: 400, y: 334, w: 120, h: 28 };
    let prev = layoutBadges([a, { id: "b", x: 434, y: 335, w: 120, h: 28 }], 1280, 720);
    expect(prev.get("a")!.dy).toBeLessThan(0);
    for (let y = 335; y <= 380; y += 1) prev = layoutBadges([a, { id: "b", x: 434, y, w: 120, h: 28 }], 1280, 720, prev);
    // Far apart: both stand at their natural spots again.
    expect(prev.get("a")).toEqual({ dx: 0, dy: 0 });
    expect(prev.get("b")).toEqual({ dx: 0, dy: 0 });
    // Crossing back up past a by more than a badge height: b now yields.
    for (let y = 380; y >= 300; y -= 1) prev = layoutBadges([a, { id: "b", x: 434, y, w: 120, h: 28 }], 1280, 720, prev);
    expect(prev.get("a")).toEqual({ dx: 0, dy: 0 });
  });
});

/**
 * Review 2 of #56 (sticky slots): a TV badge keeps its slot until that slot is really blocked. These drive the
 * scene's per-frame loop (`layoutBadges` with last frame's targets and a 60 fps clock, easing toward them) and
 * count TARGET CHANGES: each one is a name visibly jumping (reduced motion) or gliding across the TV.
 */
describe("D-29 TV badge declutter: sticky slots (review 2 of #56)", () => {
  const FPS = 60;
  const GLIDE_K = 1 - Math.exp(-(1 / FPS) * 14);
  type Frame = (f: number) => BadgeBox[];

  /**
   * Runs `frames` frames. From frame `from` on it counts target changes, collision frames (last frame's targets at
   * this frame's anchors really overlap: no gap padding), the most badges changing in one frame, the worst on-screen
   * overlap and the biggest one-frame jump of a drawn badge.
   */
  function run(at: Frame, frames: number, k: number, from = 0, vw = 1280, vh = 720) {
    let prev = new Map<string, Offset>();
    const since = new Map<string, number>();
    const cur = new Map<string, Offset>();
    let changes = 0;
    let collisions = 0;
    let perFrame = 0;
    let worst = 0;
    let jump = 0;
    for (let f = 0; f < frames; f++) {
      const boxes = at(f);
      const collides = f > 0 && worstOverlap(boxes, prev) > 0;
      const next = layoutBadges(boxes, vw, vh, prev, [], { now: (f * 1000) / FPS, since });
      let changed = 0;
      for (const b of boxes) {
        const o = cur.get(b.id) ?? { dx: 0, dy: 0 };
        const before = { ...o };
        const to = next.get(b.id)!;
        easeOffset(o, to, k);
        cur.set(b.id, o);
        const was = prev.get(b.id);
        if (f < from) continue;
        jump = Math.max(jump, Math.hypot(o.dx - before.dx, o.dy - before.dy));
        if (was && (Math.abs(was.dx - to.dx) > 0.01 || Math.abs(was.dy - to.dy) > 0.01)) changed++;
      }
      if (f >= from) {
        changes += changed;
        perFrame = Math.max(perFrame, changed);
        if (collides) collisions++;
        worst = Math.max(worst, worstOverlap(boxes, cur));
      }
      prev = next;
    }
    return { changes, collisions, perFrame, worst, jump, last: prev };
  }

  /** The reviewer's sequence: a at (400, 334), b at (434, 335) for a second, then b bobs 333 ↔ 335 every frame. */
  const pair: Frame = (f) => [
    { id: "a", x: 400, y: 334, w: 120, h: 28 },
    { id: "b", x: 434, y: f < 60 || f % 2 === 0 ? 335 : 333, w: 120, h: 28 },
  ];

  it("(a) reviewer repro, settle at y = 335 then 333 ↔ 335 for 120 frames: 0 target changes, 0 overlap (glide and snap)", () => {
    for (const k of [GLIDE_K, 1]) {
      const r = run(pair, 180, k, 60);
      expect(r.changes, `k=${k}`).toBe(0);
      expect(r.worst, `k=${k}`).toBe(0);
      expect(r.jump, `k=${k}`).toBe(0);
      expect(r.last.get("a")!.dy).toBeLessThan(0);
      expect(r.last.get("b")).toEqual({ dx: 0, dy: 0 });
    }
  });

  /** Six crowd badges (one pad's front rows at 1280×720), each head bobbing ±`amp` px at its own rate and phase. */
  const bobbing =
    (amp: number): Frame =>
    (f) =>
      crowd()
        .slice(0, 6)
        .map((b, i) => ({ ...b, y: b.y + amp * Math.sin((2 * Math.PI * (0.9 + 0.23 * i) * f) / FPS + i * 1.7) }));

  it("(b) six badges each bobbing ±2 px for 9 s at 60 fps: a badge moves only on a real collision, one per collision", () => {
    for (const k of [GLIDE_K, 1]) {
      // One second to settle into the first layout (that glide is not churn), then 9 s of bobbing.
      const r = run(bobbing(2), 10 * FPS, k, FPS);
      const msg = `k=${k}: ${r.changes} changes, ${r.collisions} collisions, ${r.perFrame} per frame, overlap ${r.worst.toFixed(1)}, jump ${r.jump.toFixed(1)}`;
      expect(r.changes, msg).toBeLessThanOrEqual(r.collisions);
      expect(r.perFrame, msg).toBeLessThanOrEqual(1);
      expect(r.worst, msg).toBe(0);
      expect(r.jump, msg).toBe(0);
    }
  });

  it("heads bobbing ±6 px (into each other): each real collision moves one badge, by a small step", () => {
    for (const k of [GLIDE_K, 1]) {
      const r = run(bobbing(6), 10 * FPS, k, FPS);
      const msg = `k=${k}: ${r.changes} changes, ${r.collisions} collisions, ${r.perFrame} per frame, jump ${r.jump.toFixed(1)}`;
      expect(r.collisions, msg).toBeGreaterThan(0);
      expect(r.changes, msg).toBeLessThanOrEqual(r.collisions);
      expect(r.perFrame, msg).toBeLessThanOrEqual(1);
      // A nudge clears the badge it touched by the gap: a few px, never a jump up a whole stack.
      expect(r.jump, msg).toBeLessThanOrEqual(16);
    }
  });

  it("a badge walking through a settled crowd: one badge moves per collision, nobody overlaps", () => {
    const still = crowd().slice(0, 4);
    const walk: Frame = (f) => [...still, box("Walker Wu", 800 - f, still[1]!.y)];
    const r = run(walk, 480, 1, 1);
    const msg = `${r.changes} changes, ${r.collisions} collisions, ${r.perFrame} per frame`;
    expect(r.perFrame, msg).toBeLessThanOrEqual(1);
    // Each collision displaces one badge; each displaced badge comes home at most once after the walker passes.
    expect(r.changes, msg).toBeLessThanOrEqual(2 * r.collisions);
    expect(r.worst, msg).toBe(0);
  });

  it("a displaced badge returns home lazily: only once its spot has been clear (with the gap) for ~400 ms", () => {
    // b sits right under a (so a lifts), then walks off at frame 60 and stays away.
    const away: Frame = (f) => [
      { id: "a", x: 400, y: 334, w: 120, h: 28 },
      { id: "b", x: f < 60 ? 434 : 700, y: 335, w: 120, h: 28 },
    ];
    let prev = new Map<string, Offset>();
    const since = new Map<string, number>();
    let homeAt = -1;
    for (let f = 0; f < 120; f++) {
      prev = layoutBadges(away(f), 1280, 720, prev, [], { now: (f * 1000) / FPS, since });
      if (homeAt < 0 && prev.get("a")!.dy === 0 && f > 0) homeAt = f;
    }
    expect(homeAt).toBeGreaterThanOrEqual(60 + 0.4 * FPS - 1);
    expect(homeAt).toBeLessThanOrEqual(60 + 0.4 * FPS + 1);
    // Its spot flickering clear / blocked (b stepping in and out every 1/6 s) never brings it back.
    const flicker: Frame = (f) => [
      { id: "a", x: 400, y: 334, w: 120, h: 28 },
      { id: "b", x: 434, y: f < 60 || f % 20 >= 10 ? 335 : 365, w: 120, h: 28 },
    ];
    expect(run(flicker, 600, 1, 60).changes).toBe(0);
  });
});
