/**
 * Pure planning for the QR slab's skyline: which dark modules rise into towers (one tidy downtown in the
 * upper-right cluster, never the finder squares or timing lines), plus the snap morph curves.
 */
import { clamp01, easeInOutCubic, hash01, isFinderModule, type QrMatrix } from "../lib/lobbyMath";

export interface Tower {
  /** Top-left module of the building's footprint. */
  row: number;
  col: number;
  /** Footprint in modules (square). */
  span: number;
  /** Height in module units. */
  height: number;
  /** Cream body with ink windows (true) or ink body with cream windows. */
  cream: boolean;
}

/** Downtown centre as a fraction of the module grid (row, col): right of centre, upper half. */
const DOWNTOWN: readonly [number, number] = [0.4, 0.8];

/**
 * Skyline cap. Long join URLs mean denser QR versions and more candidate blocks; uncapped, the decorative
 * towers (60 triangles each: four stacked boxes plus an ink hull) push `/tv` over its 25k-triangle budget.
 */
export const MAX_TOWERS = 24;

/** `maxTowers` defaults to the budget cap; tests pass Infinity to inspect the uncapped plan. */
export function planTowers(m: QrMatrix, maxTowers: number = MAX_TOWERS): Tower[] {
  const n = m.size;
  const out: Tower[] = [];
  const S = 2;
  // One chunky building per 2×2 block of modules that is mostly ink, densest around downtown.
  for (let row = 0; row + S <= n; row += S) {
    for (let col = 0; col + S <= n; col += S) {
      let dark = 0;
      let blocked = false;
      for (let r = row; r < row + S; r++) {
        for (let c = col; c < col + S; c++) {
          if (isFinderModule(n, r, c) || r === 6 || c === 6) blocked = true;
          if (m.dark[r * n + c]) dark++;
        }
      }
      if (blocked || dark < 2) continue;
      const dr = (row + 1) / n - DOWNTOWN[0];
      const dc = (col + 1) / n - DOWNTOWN[1];
      const dist = Math.sqrt(dr * dr * 1.3 + dc * dc * 2.2);
      if (dist > 0.34) continue;
      const density = 1 - dist / 0.34;
      const seed = hash01(row + 3, col + 11);
      if (seed > 0.35 + density * 0.7) continue;
      const height = 2 + density * 14 * (0.4 + seed * 0.75);
      out.push({ row, col, span: S, height: Math.round(height), cream: hash01(col + 5, row + 2) > 0.45 });
    }
  }
  if (out.length <= maxTowers) return out;
  // Keep the tallest (the downtown core), tie-broken by grid position, then restore row-major order.
  const keep = new Set(
    [...out]
      .sort((a, b) => b.height - a.height || a.row - b.row || a.col - b.col)
      .slice(0, maxTowers),
  );
  return out.filter((t) => keep.has(t));
}

/** Morph seconds for the Snap QR Flat toggle. */
export const SNAP_SECONDS = 0.45;

export function slabEase(t: number): number {
  return easeInOutCubic(t);
}

/** Morph progress at which the comic face swaps to the canonical square code (slab is ~square to camera). */
export const FACE_SWAP_AT = 0.84;

/** Towers are fully retracted by 75% of the morph. */
export function towerScale(t: number): number {
  return 1 - easeInOutCubic(clamp01(t / 0.75));
}

/** Trees, dice and stars pop away in the first 55%. */
export function decorScale(t: number): number {
  return 1 - easeInOutCubic(clamp01(t / 0.55));
}
