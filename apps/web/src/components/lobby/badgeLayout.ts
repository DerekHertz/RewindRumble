/**
 * D-29 TV name-badge declutter: a 2D screen-space anti-overlap pass for `.rr-tv-badge`. Each badge has a natural
 * centre (its chibi's head, projected) and a cached size; the pass nudges badges apart (up and sideways, into a
 * compact cluster) so no two overlap, none hides under a TV panel and every name stays fully on screen. Pure and allocation-light: the scene
 * runs it every frame and only writes CSS `translate` offsets (no React state, no layout reads).
 *
 * Slots are sticky (review 2 of #56): a name read across a living room should almost never move. A badge keeps its
 * offset (its slot) until that slot is really blocked, and comes home lazily. Placing a slot needs `BADGE_GAP` of
 * breathing room; evicting one needs a true overlap. That asymmetry is the hysteresis: heads bobbing a few px
 * never move a badge, only a real collision does, and then only the badge that yields.
 */

export interface BadgeBox {
  id: string;
  /** Natural centre (CSS px). */
  x: number;
  y: number;
  /** Size (CSS px). */
  w: number;
  h: number;
}

export interface Offset {
  dx: number;
  dy: number;
}

/** The scene's clock and the pass's memory of when each displaced badge first saw a better slot free. */
export interface BadgeClock {
  /** Now (ms). */
  now: number;
  /** Per badge: since when (ms) a slot cheaper than its own has stayed free. The pass owns it. */
  since: Map<string, number>;
}

/** Breathing room between two badges (CSS px). */
export const BADGE_GAP = 3;
/** Minimum gap from the screen's edges (CSS px). */
export const BADGE_EDGE = 6;
/** A displaced badge moves back toward home only once a cheaper slot has stayed free this long (ms). */
export const RETURN_DWELL_MS = 400;
/**
 * A slot must be at least this much cheaper to be worth moving back to (cost units ≈ px): a badge nudged a few px
 * by a bobbing neighbour stays put rather than trading back and forth with it.
 */
const RETURN_MIN_GAIN = 8;
/** Moving down covers the chibi's own face, so it costs more than moving up. */
const DOWN_COST = 3;
/** Sideways is cheaper than up per px (badges are wide and short): crowds cluster instead of towering. */
const SIDE_COST = 0.55;
/** How many badge-heights a badge may climb. */
const MAX_STACK = 6;
/** Sideways steps tried, in badge widths. */
const SIDE_STEPS = [0, -0.5, 0.5, -1, 1, -1.5, 1.5];

/** A screen rect (CSS px): a badge, or a TV panel badges must not hide under. */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Overlap area of two rects, each grown by half the gap: what placing a new slot must keep at 0. */
function overlap(a: Rect, b: Rect): number {
  const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + BADGE_GAP;
  const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + BADGE_GAP;
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

/** True when two rects really overlap (no gap padding): what evicts a badge from its slot. */
function collides(a: Rect, b: Rect): boolean {
  return Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) && Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);
}

const cost = (o: Offset) => Math.abs(o.dx) * SIDE_COST + (o.dy > 0 ? o.dy * DOWN_COST : -o.dy);
const rectOf = (b: BadgeBox, o: Offset): Rect => ({ x0: b.x + o.dx - b.w / 2, y0: b.y + o.dy - b.h / 2, x1: b.x + o.dx + b.w / 2, y1: b.y + o.dy + b.h / 2 });

/** Clamp an offset so the badge sits fully inside the view (with `BADGE_EDGE`). */
function clampOn(b: BadgeBox, o: Offset, vw: number, vh: number): Offset {
  const hw = b.w / 2 + BADGE_EDGE;
  const hh = b.h / 2 + BADGE_EDGE;
  const cx = Math.min(Math.max(b.x + o.dx, hw), Math.max(hw, vw - hw));
  const cy = Math.min(Math.max(b.y + o.dy, hh), Math.max(hh, vh - hh));
  return { dx: cx - b.x, dy: cy - b.y };
}

/** A badge's candidate slots, cheapest first: up a stack, sideways, and down only as a last resort. */
function candidates(b: BadgeBox): Offset[] {
  const out: Offset[] = [];
  const stepY = b.h + BADGE_GAP;
  for (let k = 0; k <= MAX_STACK; k++)
    for (const f of SIDE_STEPS) {
      out.push({ dx: f * (b.w + BADGE_GAP), dy: -k * stepY });
      // Down only as a last resort (it covers the face): a head under a top panel has to drop below it.
      if (k >= 1 && k <= 3) out.push({ dx: f * (b.w + BADGE_GAP), dy: k * stepY + (k > 1 ? BADGE_GAP : 0) });
    }
  return out.sort((p, q) => cost(p) - cost(q));
}

/**
 * Target offsets for every badge, given last frame's (`prev`).
 *
 * 1. Keep: in priority order (nearest the camera, i.e. lowest on screen, first), each badge keeps its slot (pulled
 *    back on screen by the smallest step if it drifted off) unless it really overlaps a TV `panel` or a badge
 *    already kept.
 * 2. Re-solve only the evicted badges (and new ones), in the same order, around the kept ones as fixed obstacles.
 *    An evicted badge takes the smallest step that clears what it hit by `BADGE_GAP`; failing that (and for a new
 *    badge), the cheapest slot that is on screen and clear of everything by `BADGE_GAP`, or, when nothing is clear,
 *    the least-overlapping.
 * 3. Return lazily: a displaced badge moves to the cheapest clear slot (its home, or nearer it) only once a slot
 *    `RETURN_MIN_GAIN` cheaper has stayed clear for `RETURN_DWELL_MS` (`clock`); without a clock, at once.
 */
export function layoutBadges(
  boxes: readonly BadgeBox[],
  vw: number,
  vh: number,
  prev: ReadonlyMap<string, Offset> = new Map(),
  panels: readonly Rect[] = [],
  clock?: BadgeClock,
): Map<string, Offset> {
  const order = [...boxes].sort((a, b) => b.y - a.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const out = new Map<string, Offset>();
  const rects = new Map<string, Rect>();
  const evicted: BadgeBox[] = [];
  for (const b of order) {
    const was = prev.get(b.id);
    const o = was && clampOn(b, was, vw, vh);
    const r = o && rectOf(b, o);
    if (!o || !r || panels.some((p) => collides(r, p)) || [...rects.values()].some((p) => collides(r, p))) {
      evicted.push(b);
      continue;
    }
    out.set(b.id, o);
    rects.set(b.id, r);
  }
  /** Gap-padded overlap of `b` at `o` with every panel and every other badge placed so far. */
  const hit = (b: BadgeBox, o: Offset) => {
    const r = rectOf(b, o);
    let s = 0;
    for (const p of panels) s += overlap(r, p);
    for (const [id, p] of rects) if (id !== b.id) s += overlap(r, p);
    return s;
  };
  /**
   * The smallest step that clears an evicted badge's old slot `was`: just past (by `BADGE_GAP`) one edge of
   * something it now touches, or null (a new badge, or no single step is clear).
   */
  const nudge = (b: BadgeBox, was: Offset | undefined): Offset | null => {
    if (!was) return null;
    const o0 = clampOn(b, was, vw, vh);
    const r = rectOf(b, o0);
    let best: Offset | null = null;
    let step = Infinity;
    for (const p of [...panels, ...rects.values()]) {
      if (overlap(r, p) === 0) continue;
      for (const c of [
        { dx: o0.dx, dy: o0.dy - (r.y1 - p.y0 + BADGE_GAP) },
        { dx: o0.dx, dy: o0.dy + (p.y1 - r.y0 + BADGE_GAP) },
        { dx: o0.dx - (r.x1 - p.x0 + BADGE_GAP), dy: o0.dy },
        { dx: o0.dx + (p.x1 - r.x0 + BADGE_GAP), dy: o0.dy },
      ]) {
        const o = clampOn(b, c, vw, vh);
        const d = Math.hypot(o.dx - o0.dx, o.dy - o0.dy) + (o.dy > o0.dy ? 1e-6 : 0);
        if (d < step && hit(b, o) === 0) {
          best = o;
          step = d;
        }
      }
    }
    return best;
  };
  for (const b of evicted) {
    let pick = nudge(b, prev.get(b.id));
    let fallback = { o: { dx: 0, dy: 0 }, area: Infinity };
    for (const c of pick ? [] : candidates(b)) {
      const o = clampOn(b, c, vw, vh);
      const area = hit(b, o);
      if (area === 0) {
        pick = o;
        break;
      }
      if (area < fallback.area) fallback = { o, area };
    }
    pick ??= fallback.o;
    out.set(b.id, pick);
    rects.set(b.id, rectOf(b, pick));
  }
  for (const b of order) {
    const o = out.get(b.id)!;
    let better: Offset | null = null;
    if (o.dx !== 0 || o.dy !== 0) {
      const bar = cost(o) - RETURN_MIN_GAIN;
      for (const c of candidates(b)) {
        if (cost(c) >= bar) break;
        const t = clampOn(b, c, vw, vh);
        if (cost(t) < bar && hit(b, t) === 0) {
          better = t;
          break;
        }
      }
    }
    if (!better) {
      clock?.since.delete(b.id);
      continue;
    }
    if (clock) {
      const t0 = clock.since.get(b.id);
      if (t0 === undefined) clock.since.set(b.id, clock.now);
      if (t0 === undefined || clock.now - t0 < RETURN_DWELL_MS) continue;
      clock.since.delete(b.id);
    }
    out.set(b.id, better);
    rects.set(b.id, rectOf(b, better));
  }
  if (clock) for (const id of clock.since.keys()) if (!out.has(id)) clock.since.delete(id);
  return out;
}

/** Worst pairwise overlap (px, the smaller side of the intersection) among badges at the given offsets. */
export function worstOverlap(boxes: readonly BadgeBox[], offsets: ReadonlyMap<string, Offset>): number {
  let worst = 0;
  const rs = boxes.map((b) => {
    const o = offsets.get(b.id) ?? { dx: 0, dy: 0 };
    return { x0: b.x + o.dx - b.w / 2, y0: b.y + o.dy - b.h / 2, x1: b.x + o.dx + b.w / 2, y1: b.y + o.dy + b.h / 2 };
  });
  for (let i = 0; i < rs.length; i++)
    for (let j = i + 1; j < rs.length; j++) {
      const a = rs[i]!;
      const c = rs[j]!;
      const ox = Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0);
      const oy = Math.min(a.y1, c.y1) - Math.max(a.y0, c.y0);
      if (ox > 0 && oy > 0) worst = Math.max(worst, Math.min(ox, oy));
    }
  return worst;
}

/** Eases `cur` toward `to` by `k` (0..1); `k = 1` snaps (reduced motion). Returns true when it moved. */
export function easeOffset(cur: Offset, to: Offset, k: number): boolean {
  const dx = (to.dx - cur.dx) * k;
  const dy = (to.dy - cur.dy) * k;
  if (Math.abs(to.dx - cur.dx) < 0.25 && Math.abs(to.dy - cur.dy) < 0.25) {
    const moved = cur.dx !== to.dx || cur.dy !== to.dy;
    cur.dx = to.dx;
    cur.dy = to.dy;
    return moved;
  }
  cur.dx += dx;
  cur.dy += dy;
  return true;
}
