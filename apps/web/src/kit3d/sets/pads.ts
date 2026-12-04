/**
 * D-29 answer floor pads: where each round's lettered pads sit on the deck, the big letter on each, and the
 * standing slots the crowd fills. Pure math in screen-ground terms (`r` screen-right, `n` toward the camera; see
 * `choreo.ts`), shared by every act set: one layout for 2 choices (and Over / Under), one for 3–4 (A/B/C/D),
 * and a tighter fallback for 5–6.
 *
 * Each pad is a narrow letter LANE (its label, painted big) beside a standing BED (its slots). On the iso TV a
 * chibi's billboard covers the floor BEHIND its feet, its ~1.9-wide head 4–8 units back: so on the 2×2 grid the
 * front pads' crowds would hide the back pads' letters. Lanes therefore line up in columns and no slot of any pad
 * stands in front of a lane within `LANE_CLEAR` (a head's half-width) of it. The deck's front-right edge (`r + n`)
 * clips the front-right pad, which is why the right column sits a unit further back.
 */
import type { DestKey, MarkerSpec } from "./cue";
import { rn, type XZ } from "./choreo";

/** A screen-aligned rectangle on the ground, in (r, n). */
export interface RnRect {
  readonly r0: number;
  readonly r1: number;
  readonly n0: number;
  readonly n1: number;
}

/** One answer pad: its letter lane, its standing bed and the box its label's ink fills. */
export interface PadShape {
  readonly lane: RnRect;
  readonly bed: RnRect;
  readonly label: RnRect;
}

/** Pad paint stops at `r + n ≤ PAD_CLIP` (the deck's front-right edge is at 7.49, its plank lip a little inside). */
export const PAD_CLIP = 7.1;
/** Slots stay at `r + n ≤ SLOT_CLIP`: inside the director's `onDeck(…, 0.7)` (6.505) with a hair to spare. */
export const SLOT_CLIP = 6.45;
/** Least slot pitch across (r) and in depth (n): both clear a chibi capsule (0.84 wide) and `MIN_SPOT_GAP`. */
export const SLOT_PITCH_R = 0.9;
export const SLOT_PITCH_N = 0.95;
/** No slot stands within this of a lane's side, in front of it: a chibi's head is ~1.9 wide, centred on its feet. */
export const LANE_CLEAR = 0.9;
/** The rare 5–6 grid has no room for a full head's clearance: its crowds may graze a neighbour's letter edge. */
const SIX_CLEAR = 0.6;
/** A bed keeps its slots this far inside its painted edge. */
export const BED_INSET = 0.45;
/** The label's ink box sits this far inside its lane. */
export const LABEL_INSET = 0.06;

interface PadDef {
  lane: RnRect;
  bed: RnRect;
  cols: readonly number[];
  rows: readonly number[];
  /** This layout's `LANE_CLEAR`. */
  clear: number;
}

const rect = (r0: number, r1: number, n0: number, n1: number): RnRect => ({ r0, r1, n0, n1 });
const inset = (q: RnRect, d: number): RnRect => rect(q.r0 + d, q.r1 - d, q.n0 + d, q.n1 - d);

/** Slot rows from `n0` (the bed's back edge) on, `SLOT_PITCH_N` apart, while they fit inside the bed. */
function rowsOf(bed: RnRect): number[] {
  const out: number[] = [];
  for (let n = bed.n0 + BED_INSET; n <= bed.n1 - BED_INSET + 1e-9; n += SLOT_PITCH_N) out.push(+n.toFixed(3));
  return out;
}

function pad(lane: RnRect, bed: RnRect, cols: readonly number[], clear = LANE_CLEAR): PadDef {
  return { lane, bed, cols, rows: rowsOf(bed), clear };
}

// Columns. The left lane starts clear of Act 5's and the Finale's left-hand furniture (r < −5.5); each column's
// slots sit `LANE_CLEAR` clear of both lanes (3 columns just fit between them at `MIN_SPOT_GAP`); the right
// beds stop short of the TV act card at every deck tier (the grand tier's camera puts its edge at r ≈ 3.4).
const LEFT_LANE = { r0: -5.5, r1: -4.5 };
const LEFT_COLS = [-3.6, -2.695, -1.79];
const LEFT_BED = { r0: LEFT_LANE.r1, r1: -1.79 + BED_INSET };
const RIGHT_LANE = { r0: -0.88, r1: 0.12 };
const RIGHT_COLS = [1.02, 1.97, 2.92];
const RIGHT_BED = { r0: RIGHT_LANE.r1, r1: 3.35 };
// Rows. The left column starts in front of the sofas (n > −0.2); the right column starts a unit further back
// (nothing stands behind it there) so its front pad still holds a full crowd inside the front-right edge.
const LEFT_ROWS = [
  { n0: -0.2, n1: 2.9 },
  { n0: 3.05, n1: 6.15 },
];
const RIGHT_ROWS = [
  { n0: -1.2, n1: 1.9 },
  { n0: 2.0, n1: 5.1 },
];
/** The right column's beds: the front one runs down to the front-right edge, past its lane. */
const RIGHT_BED_ROWS = [
  { n0: -1.2, n1: 1.9 },
  { n0: 2.0, n1: 5.75 },
];

const L = (i: number) => rect(LEFT_LANE.r0, LEFT_LANE.r1, LEFT_ROWS[i]!.n0, LEFT_ROWS[i]!.n1);
const LB = (i: number) => rect(LEFT_BED.r0, LEFT_BED.r1, LEFT_ROWS[i]!.n0, LEFT_ROWS[i]!.n1);
const R = (i: number) => rect(RIGHT_LANE.r0, RIGHT_LANE.r1, RIGHT_ROWS[i]!.n0, RIGHT_ROWS[i]!.n1);
const RB = (i: number) => rect(RIGHT_BED.r0, RIGHT_BED.r1, RIGHT_BED_ROWS[i]!.n0, RIGHT_BED_ROWS[i]!.n1);

/**
 * Two choices (and Over / Under): two generous pads stacked back and front, each a wide label lane across the
 * left (room for OVER / UNDER) with its standing bed to the right.
 */
const TWO: readonly PadDef[] = [0, 1].map((i) => pad(rect(LEFT_LANE.r0, RIGHT_LANE.r1, LEFT_ROWS[i]!.n0, LEFT_ROWS[i]!.n1), RB(i), RIGHT_COLS));

/** Three or four choices: a 2×2 grid read like a page (A B / C D), each pad's letter tab on its left. */
const FOUR: readonly PadDef[] = [pad(L(0), LB(0), LEFT_COLS), pad(R(0), RB(0), RIGHT_COLS), pad(L(1), LB(1), LEFT_COLS), pad(R(1), RB(1), RIGHT_COLS)];

/**
 * Five or six choices (rare): a 3×2 grid of narrower pads. The front-right one is short (the deck's front edge),
 * so a big vote there spills onto open deck around it.
 */
const SIX: readonly PadDef[] = (() => {
  const cols = [
    { lane: [-5.5, -4.4], bed: [-3.8, -2.8], rows: LEFT_ROWS },
    { lane: [-2.2, -1.1], bed: [-0.5, 0.5], rows: LEFT_ROWS },
    { lane: [1.1, 2.2], bed: [2.8], rows: [{ n0: -1.2, n1: 1.6 }, { n0: 1.75, n1: 4.6 }] },
  ] as const;
  const out: PadDef[] = [];
  for (const k of [0, 1])
    for (const c of cols) {
      const row = c.rows[k]!;
      out.push(pad(rect(c.lane[0], c.lane[1], row.n0, row.n1), rect(c.lane[1], c.bed[c.bed.length - 1]! + BED_INSET, row.n0, row.n1), c.bed, SIX_CLEAR));
    }
  return out;
})();

/** The pad layout for `count` lettered choices. */
export function padLayout(count: number): readonly PadDef[] {
  return count <= 2 ? TWO : count <= 4 ? FOUR : SIX;
}

/**
 * Every slot of a pad, best first: the front row first (the crowd builds toward the viewer), then nearest the
 * letter. Slots in front of ANY lane (`lanes`) are dropped, as are slots past the deck's front-right edge.
 */
export function padSlots(def: PadDef, lanes: readonly RnRect[]): Array<[r: number, n: number]> {
  const out: Array<[number, number]> = [];
  const lc = (def.lane.r0 + def.lane.r1) / 2;
  for (const n of def.rows)
    for (const r of def.cols) {
      if (r + n > SLOT_CLIP + 1e-9) continue;
      if (lanes.some((l) => blocks(l, r, n, def.clear))) continue;
      out.push([r, n]);
    }
  return out.sort((a, b) => b[1] - a[1] || Math.abs(a[0] - lc) - Math.abs(b[0] - lc) || a[0] - b[0]);
}

/** True when a chibi standing at (r, n) would hide part of lane `l` (it stands in front of it, too close aside). */
export function blocks(l: RnRect, r: number, n: number, clear = LANE_CLEAR): boolean {
  return n > l.n0 && r > l.r0 - clear + 1e-9 && r < l.r1 + clear - 1e-9;
}

export interface MarkerPlan {
  /** Each destination's centre (spill origin when its slots are full). */
  centers: Partial<Record<DestKey, XZ>>;
  /** Each pad's standing slots, best first (island x, z). */
  slots: Partial<Record<DestKey, readonly XZ[]>>;
  /** Each lettered destination's pad. */
  pads: Partial<Record<DestKey, PadShape>>;
}

/**
 * The round's floor plan: lettered choices (or Over / Under) on pads in phone order, the write-in at the set's
 * MacBook spot (`textSpot`, rings only). Over takes the back pad, Under the front one.
 */
export function markerPlan(markers: readonly MarkerSpec[], textSpot: XZ): MarkerPlan {
  const plan: MarkerPlan = { centers: {}, slots: {}, pads: {} };
  const keys: DestKey[] = markers.filter((m) => m.key.startsWith("choice:")).map((m) => m.key);
  if (markers.some((m) => m.key === "side:over")) keys.push("side:over", "side:under");
  const layout = padLayout(keys.length);
  const lanes = layout.slice(0, keys.length).map((d) => d.lane);
  keys.forEach((key, i) => {
    const def = layout[i];
    if (!def) return;
    const slots = padSlots(def, lanes);
    plan.pads[key] = { lane: def.lane, bed: def.bed, label: inset(def.lane, LABEL_INSET) };
    plan.slots[key] = slots.map(([r, n]) => rn(r, n));
    const [r, n] = slots.reduce((s, p) => [s[0] + p[0] / slots.length, s[1] + p[1] / slots.length], [0, 0]);
    plan.centers[key] = slots.length ? rn(r, n) : rn((def.bed.r0 + def.bed.r1) / 2, (def.bed.n0 + def.bed.n1) / 2);
  });
  if (markers.some((m) => m.key === "text")) plan.centers.text = textSpot;
  return plan;
}

/** The corners of `q` clipped to `r + n ≤ clip` (a convex polygon, clockwise on screen). */
export function clipRect(q: RnRect, clip = PAD_CLIP): Array<[number, number]> {
  const pts: Array<[number, number]> = [
    [q.r0, q.n0],
    [q.r1, q.n0],
    [q.r1, q.n1],
    [q.r0, q.n1],
  ];
  const out: Array<[number, number]> = [];
  const inside = (p: [number, number]) => p[0] + p[1] <= clip;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    if (inside(a)) out.push(a);
    if (inside(a) !== inside(b)) {
      const t = (clip - a[0] - a[1]) / (b[0] - a[0] + b[1] - a[1]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}
