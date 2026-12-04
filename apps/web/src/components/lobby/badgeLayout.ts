/**
 * D-29 TV name-badge declutter: a 2D screen-space anti-overlap pass for `.rr-tv-badge`. Each badge has a natural
 * centre (its chibi's head, projected) and a cached size; the pass nudges badges apart (up and sideways, into a
 * compact cluster) so no two overlap, none hides under a TV panel and every name stays fully on screen. Pure and allocation-light: the scene
 * runs it every frame and only writes CSS `translate` offsets (no React state, no layout reads).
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

/** Breathing room between two badges (CSS px). */
export const BADGE_GAP = 3;
/** Minimum gap from the screen's edges (CSS px). */
export const BADGE_EDGE = 6;
/** Keep the previous spot unless a new one is this much cheaper (px): no flicker between equal choices. */
const HYSTERESIS = 14;
/**
 * A badge that yielded last frame keeps yielding to a neighbour until that one is this much higher on screen (px):
 * the stacking order survives small depth / position crossings.
 */
const ORDER_HOLD = 12;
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

/** Overlap area of two rects, each grown by half the gap. */
function overlap(a: Rect, b: Rect): number {
  const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + BADGE_GAP;
  const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + BADGE_GAP;
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

const cost = (o: Offset) => Math.abs(o.dx) * SIDE_COST + (o.dy > 0 ? o.dy * DOWN_COST : -o.dy);

/** Clamp an offset so the badge sits fully inside the view (with `BADGE_EDGE`). */
function clampOn(b: BadgeBox, o: Offset, vw: number, vh: number): Offset {
  const hw = b.w / 2 + BADGE_EDGE;
  const hh = b.h / 2 + BADGE_EDGE;
  const cx = Math.min(Math.max(b.x + o.dx, hw), Math.max(hw, vw - hw));
  const cy = Math.min(Math.max(b.y + o.dy, hh), Math.max(hh, vh - hh));
  return { dx: cx - b.x, dy: cy - b.y };
}

/**
 * Target offsets for every badge. Badges nearest the camera (lowest on screen) keep their natural spot first;
 * each later one takes the cheapest candidate (its previous spot, if still clear and not much dearer) that is on
 * screen and clear of every badge already placed and every `panel`, or, when nothing is clear, the
 * least-overlapping.
 *
 * "Lowest" holds last frame's order (`prev`): a badge that yielded then (moved off its natural spot) ranks
 * `ORDER_HOLD` px higher, so it keeps yielding to a neighbour until the two really pass each other. Heads bobbing
 * a few px across each other never trade the stack every frame (a flicker, and a glide through each other).
 */
export function layoutBadges(
  boxes: readonly BadgeBox[],
  vw: number,
  vh: number,
  prev: ReadonlyMap<string, Offset> = new Map(),
  panels: readonly Rect[] = [],
): Map<string, Offset> {
  const rank = (b: BadgeBox) => {
    const was = prev.get(b.id);
    return was && (was.dx !== 0 || was.dy !== 0) ? b.y - ORDER_HOLD : b.y;
  };
  const order = [...boxes].sort((a, b) => rank(b) - rank(a) || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const placed: Rect[] = [...panels];
  const out = new Map<string, Offset>();
  const cand: Offset[] = [];
  for (const b of order) {
    cand.length = 0;
    const stepY = b.h + BADGE_GAP;
    for (let k = 0; k <= MAX_STACK; k++)
      for (const f of SIDE_STEPS) {
        cand.push({ dx: f * (b.w + BADGE_GAP), dy: -k * stepY });
        // Down only as a last resort (it covers the face): a head under a top panel has to drop below it.
        if (k >= 1 && k <= 3) cand.push({ dx: f * (b.w + BADGE_GAP), dy: k * stepY + (k > 1 ? BADGE_GAP : 0) });
      }
    cand.sort((p, q) => cost(p) - cost(q));
    const rectOf = (o: Offset): Rect => ({ x0: b.x + o.dx - b.w / 2, y0: b.y + o.dy - b.h / 2, x1: b.x + o.dx + b.w / 2, y1: b.y + o.dy + b.h / 2 });
    const hit = (o: Offset) => {
      const r = rectOf(o);
      let s = 0;
      for (const p of placed) s += overlap(r, p);
      return s;
    };
    let best: Offset | null = null;
    let fallback = { o: clampOn(b, cand[0]!, vw, vh), area: Infinity };
    for (const c of cand) {
      const o = clampOn(b, c, vw, vh);
      const area = hit(o);
      if (area === 0) {
        best = o;
        break;
      }
      if (area < fallback.area) fallback = { o, area };
    }
    const was = prev.get(b.id);
    if (was) {
      const o = clampOn(b, was, vw, vh);
      if (hit(o) === 0 && (!best || cost(o) <= cost(best) + HYSTERESIS)) best = o;
    }
    const pick = best ?? fallback.o;
    out.set(b.id, pick);
    placed.push(rectOf(pick));
  }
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
