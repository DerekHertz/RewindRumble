import { describe, expect, it, vi } from "vitest";
import { layoutBadges, type BadgeBox, type Offset } from "./badgeLayout";

// Cost of the D-29 badge pass, counted instead of timed (a wall-clock bound failed under PC load, #117): every
// pairwise test the pass makes, badge vs badge or badge vs panel, goes through `overlap` or `collides`
// (badgeRects.ts). Wrapping them here counts each call; the shipped pass carries no counter. Blind spot: overlap
// maths inlined in badgeLayout.ts (or run through any other comparator) bypasses the counter, so keep every pairwise
// test on these two functions.
const calls = vi.hoisted(() => ({ n: 0 }));
vi.mock("./badgeRects", async (importOriginal) => {
  const real = await importOriginal<typeof import("./badgeRects")>();
  return {
    ...real,
    overlap: (a: Parameters<typeof real.overlap>[0], b: Parameters<typeof real.overlap>[1]) => (calls.n++, real.overlap(a, b)),
    collides: (a: Parameters<typeof real.collides>[0], b: Parameters<typeof real.collides>[1]) => (calls.n++, real.collides(a, b)),
  };
});

const NAMES = ["Grandma Rose", "Grandpa Hal", "Mom Claire", "Dad Dave", "Aunt Maya", "Uncle Leo", "Cousin Sam", "Cousin Zoe"];
const box = (id: string, x: number, y: number): BadgeBox => ({ id, x, y, w: id.length * 8.6 + 26, h: 25 });
/** `n` badges in one heap at 1280×720 (7 across, 14 px rows): the most crowded the TV gets. */
const heap = (n: number): BadgeBox[] => Array.from({ length: n }, (_, i) => box(`Seat ${i} ${NAMES[i % 8]}`, 300 + (i % 7) * 30, 300 + Math.floor(i / 7) * 14));

/** Pairwise tests for one cold layout, then the average per warm frame (each frame starts from the last). */
function pairTests(boxes: BadgeBox[], frames: number): { cold: number; warm: number; last: Map<string, Offset> } {
  calls.n = 0;
  let last = layoutBadges(boxes, 1280, 720);
  const cold = calls.n;
  calls.n = 0;
  for (let k = 0; k < frames; k++) last = layoutBadges(boxes, 1280, 720, last);
  return { cold, warm: calls.n / frames, last };
}

// The counts are exact (a pure pass over fixed input), so the ceilings only leave room for deliberate tuning:
// today 28 badges cost 34,046 cold / 19,656 per warm frame, and 112 cost 909,658 / 862,339. One more O(n) factor
// with a small constant (re-checking every placed pair per badge, over an array or the Map alike) costs
// 44,630 / 30,240 and 1,605,850 / 1,558,531, and trips every ceiling. Re-measure before moving one.
describe("D-29 TV badge declutter: cost", () => {
  it("is cheap: 28 badges in one heap stay inside a fixed budget of pairwise overlap tests", () => {
    const { cold, warm, last } = pairTests(heap(28), 50);
    expect(cold).toBeGreaterThan(10_000); // the counter sees the pass's pairwise work
    expect(cold).toBeLessThan(40_000);
    expect(warm).toBeLessThan(24_000);
    for (const b of heap(28)) {
      const o = last.get(b.id)!;
      expect(b.x + o.dx - b.w / 2).toBeGreaterThanOrEqual(0);
      expect(b.y + o.dy + b.h / 2).toBeLessThanOrEqual(720);
    }
  });

  it("grows no faster than pairwise: 112 badges stay inside a budget a cubic pass blows", () => {
    const { cold, warm } = pairTests(heap(112), 10);
    expect(cold).toBeLessThan(1_200_000);
    expect(warm).toBeLessThan(1_150_000);
  });
});
