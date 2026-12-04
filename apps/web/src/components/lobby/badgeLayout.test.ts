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
    const boxes = [box("Grandpa Hal", 640, 300), box("Uncle Leo", 300, 110), ...crowd()];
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

  it("is cheap: 28 badges in one heap lay out well under a millisecond on average", () => {
    const boxes: BadgeBox[] = [];
    for (let i = 0; i < 28; i++) boxes.push(box(`Seat ${i} ${NAMES[i % 8]}`, 300 + (i % 7) * 30, 300 + Math.floor(i / 7) * 14));
    let prev = layoutBadges(boxes, 1280, 720);
    const t0 = performance.now();
    for (let k = 0; k < 50; k++) prev = layoutBadges(boxes, 1280, 720, prev);
    expect((performance.now() - t0) / 50).toBeLessThan(2);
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
