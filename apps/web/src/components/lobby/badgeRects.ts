/**
 * The badge declutter's pairwise primitives (`badgeLayout.ts`): every badge-vs-badge and badge-vs-panel test goes
 * through `overlap` or `collides`. They live in their own module so the cost test (`badgeLayout.cost.test.ts`) can
 * count every pairwise test without any counter in the shipped pass.
 */

/** Breathing room between two badges (CSS px). */
export const BADGE_GAP = 3;

/** A screen rect (CSS px): a badge, or a TV panel badges must not hide under. */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Overlap area of two rects, each grown by half the gap: what placing a new slot must keep at 0. */
export function overlap(a: Rect, b: Rect): number {
  const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + BADGE_GAP;
  const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + BADGE_GAP;
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

/** True when two rects really overlap (no gap padding): what evicts a badge from its slot. */
export function collides(a: Rect, b: Rect): boolean {
  return Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) && Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);
}
