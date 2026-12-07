/**
 * D-29 answer rugs (#96): where each round's answer rugs lie on the deck, the big letter on each, and the standing
 * slots the crowd fills. Pure math in screen-ground terms (`r` screen-right, `n` toward the camera; see
 * `choreo.ts`), shared by every act set and sized to the deck tier: two big side-by-side rugs for 2 choices and
 * Over / Under (UNDER left, OVER right, like the Act 5 scale), a 2×2 A/B/C/D grid for 3–4 and a 3×2 grid for 5–6.
 *
 * Each answer is one rug (`bed`) with its label painted in a panel (`lane`) on its front-left corner. On the iso TV
 * a chibi's billboard covers the floor BEHIND its feet, its ~1.9-wide head 4–8 units back, so no slot of any rug
 * stands in front of a label within `LANE_CLEAR` (a head's half-width) of it: the crowd fills the rug behind its
 * label and beside it, and the grid's labels line up in columns.
 *
 * DER-18: every rug, its fringe and the gold band ringing the top pick lie wholly on the planks with margin on every
 * tier (`rugBounds`); nothing is clipped at the deck's edge. The right column sits further back than the left so
 * its front rug's corner clears the deck's front-right edge.
 *
 * Bigger deck tiers grow toward screen-left (`tierShift`): the left column (and the furniture along the back-left
 * edge, `defs.ts`) moves with the deck's edge, the rugs widen and the gaps between them open up.
 */
import { BASE_DECK, type DeckLayout } from "../Island";
import type { DestKey, MarkerSpec } from "./cue";
import { rn, type XZ } from "./choreo";

/** A screen-aligned rectangle on the ground, in (r, n). */
export interface RnRect {
  readonly r0: number;
  readonly r1: number;
  readonly n0: number;
  readonly n1: number;
}

/** One answer rug: the label panel on its front-left (`lane`), the whole rug (`bed`) and the box its label's ink fills. */
export interface PadShape {
  readonly lane: RnRect;
  readonly bed: RnRect;
  readonly label: RnRect;
}

/** Nothing on the floor paints past `r + n = PAD_CLIP` (the deck's front-right edge is at 7.49, its plank lip a little inside). */
export const PAD_CLIP = 7.1;
/** Slots stay at `r + n ≤ SLOT_CLIP`: inside the director's `onDeck(…, 0.7)` (6.505) with a hair to spare. */
export const SLOT_CLIP = 6.45;
/** Slot pitch across (r) and in depth (n): roomy for a chibi capsule (0.84 wide) and over `MIN_SPOT_GAP`. */
export const SLOT_PITCH_R = 0.95;
export const SLOT_PITCH_N = 1.0;
/** No slot stands within this of a label's side, in front of it: a chibi's head is ~1.9 wide, centred on its feet. */
export const LANE_CLEAR = 0.9;
/** The rare 5–6 grid has no room for a full head's clearance: its crowds may graze a neighbour's letter edge. */
const SIX_CLEAR = 0.6;
/** The narrowest aisle between two rugs on any layout and tier: a chibi stands in it without touching either. */
export const RUG_GAP = 0.9;
/** A rug keeps its slots this far inside its painted edge. */
export const BED_INSET = 0.45;
/** The label's ink box sits this far inside its panel. */
export const LABEL_INSET = 0.06;
/**
 * A label panel's depth. DER-18: letters lie flat on the deck at their true proportions (no stretch along the view
 * depth), so a letter as wide as its panel only needs this much depth.
 */
export const LABEL_DEPTH = 1.6;
/**
 * A lettered (grid) label panel's width on the base deck: the widest that still leaves two crowd columns beside it
 * (on C and D, below A's and B's letters). Bigger tiers widen it by `LABEL_GROW` per unit of `tierShift`.
 */
const LABEL_W = 1.22;
const SIX_LABEL_W = 1.3;
const LABEL_GROW = 0.07;

/** DER-18: a rug's corner radius, its ink hem's width and the gold top-pick band ringing it just outside the hem. */
export const RUG_RADIUS = 0.38;
export const RUG_HEM = 0.16;
export const RIM_WIDTH = 0.28;
/** The gold band's centreline sits this far outside the rug's edge (clear of the hem), its outer edge at `RUG_RIM`. */
export const RIM_OFFSET = RUG_HEM / 2 + RIM_WIDTH / 2 + 0.01;
export const RUG_RIM = RIM_OFFSET + RIM_WIDTH / 2;
/** Every painted rug edge, gold band included, stays this far inside the plank deck (island units). */
export const RUG_DECK_MARGIN = 0.3;

interface PadDef {
  lane: RnRect;
  bed: RnRect;
  /** This layout's `LANE_CLEAR`. */
  clear: number;
}

const rect = (r0: number, r1: number, n0: number, n1: number): RnRect => ({ r0, r1, n0, n1 });
const inset = (q: RnRect, d: number): RnRect => rect(q.r0 + d, q.r1 - d, q.n0 + d, q.n1 - d);

/**
 * How far `deck`'s back-left edge sits screen-left of the base deck's at a fixed depth (0 on the base tier, about
 * −2.2 and −4.5 on the bigger ones): tiers grow from the fixed back-right corner toward −x and +z.
 */
export function tierShift(deck: Pick<DeckLayout, "bounds"> = BASE_DECK): number {
  return (deck.bounds.x0 - BASE_DECK.bounds.x0) * Math.SQRT2;
}

/**
 * DER-18: where a rug's bed corners may go on `deck`, in screen-ground diagonals (`u = r + n` runs from the deck's
 * back-left edge to its front-right one, `v = n − r` from its back-right edge to its front-left one). A bed corner
 * at these limits puts the rounded outer edge of its gold band exactly `RUG_DECK_MARGIN` inside the planks.
 */
export function rugBounds(deck: Pick<DeckLayout, "bounds">): { uMin: number; uMax: number; vMin: number; vMax: number } {
  const S = Math.SQRT2;
  const round = RUG_RADIUS + RUG_RIM;
  const m = RUG_DECK_MARGIN * S + 2 * RUG_RIM - (2 - S) * round + 0.01;
  const b = deck.bounds;
  return { uMin: b.x0 * S + m, uMax: b.x1 * S - m, vMin: b.z0 * S + m, vMax: b.z1 * S - m };
}

/** How far back a rug may reach: in front of the props along the back edges of every round set. */
const BACK_ROW = -3.8;
/** The right edge (r) of the crates and cabinets behind the left column: a rug reaching left past it sits further forward. */
const CRATES_R = -3.0;
/** A 2×2 grid rug's depth (four crowd rows) and a 3×2 grid rug's (three). */
const GRID_DEPTH = 3.9;
const SIX_DEPTH = 3.4;
/** The two-rug layout's shared front edge. */
const TWO_FRONT = 3.6;

/** The answer area's screen-right span on `deck`: the left rugs start at its back-left edge, the right ones stop at the act card. */
function span(deck: Pick<DeckLayout, "bounds">): { left: number; right: number; k: number } {
  const k = -tierShift(deck);
  // The tier cameras slide left as they widen, so the act card's edge creeps left over the back-right rugs.
  return { left: -6.1 - k, right: 3.25 - k * 0.067, k };
}

/** A rug with its label panel `lw` wide on its front-left, `ld` deep. */
const rug = (r0: number, r1: number, n0: number, n1: number, lw: number, ld = LABEL_DEPTH, clear = LANE_CLEAR): PadDef => ({
  lane: rect(r0, r0 + lw, n1 - ld, n1),
  bed: rect(r0, r1, n0, n1),
  clear,
});

const layouts = new Map<string, readonly PadDef[]>();

/**
 * The rug layout for `count` lettered choices on `deck`'s tier (one shared instance per tier and size). DER-18: every
 * rug, its fringe and its gold band lie wholly on the planks. The deck is a diamond on screen, so the left column
 * hugs the back-left furniture and the right column's rugs reach right only as far as both of the deck's right
 * edges allow: the back-right edge for the back rug, the front-right edge for the front one.
 */
export function padLayout(count: number, deck: Pick<DeckLayout, "bounds"> = BASE_DECK): readonly PadDef[] {
  const size = count <= 2 ? 2 : count <= 4 ? 4 : 6;
  const key = `${size}@${deck.bounds.x0}`;
  const hit = layouts.get(key);
  if (hit) return hit;
  const { left, right, k } = span(deck);
  const { uMin, uMax, vMin } = rugBounds(deck);
  // The left column's back edge: as far back as the back-left deck edge allows at its left end.
  const a0 = Math.max(BACK_ROW, uMin - left);
  /** The right end of a rug spanning `n0`..`n1` at the deck's right edges and the act card. */
  const rightEnd = (n0: number, n1: number) => Math.min(right, n0 - vMin, uMax - n1);
  let out: PadDef[];
  if (size === 2) {
    // Two big rugs, side by side across a wide aisle, each label a full-width banner across its front.
    const gap = 1.4 + k * 0.5;
    const n0 = TWO_FRONT - 7.2;
    const r1 = rightEnd(n0, TWO_FRONT);
    const w = (r1 - left - gap) / 2;
    out = [rug(left, left + w, a0, TWO_FRONT, w), rug(r1 - w, r1, n0, TWO_FRONT, w)];
  } else if (size === 4) {
    // A/B on the back row, C/D in front, read like a page; the right column sits back as far as the back
    // furniture allows so D's front-right corner clears the deck's front-right edge.
    const d = GRID_DEPTH;
    const rowsL = [a0, a0 + d + RUG_GAP];
    const rowsR = [BACK_ROW, BACK_ROW + d + RUG_GAP];
    const r1 = Math.min(rightEnd(rowsR[0]!, rowsR[0]! + d), rightEnd(rowsR[1]!, rowsR[1]! + d));
    const w = (r1 - left - RUG_GAP) / 2;
    const lw = LABEL_W + k * LABEL_GROW;
    const L = (i: number) => rug(left, left + w, rowsL[i]!, rowsL[i]! + d, lw);
    // Once B reaches left past the back crates (the biggest tier), its back edge steps forward to clear them.
    const pull = Math.max(0, CRATES_R - (r1 - w)) * 0.5;
    const R = (i: number) => rug(r1 - w, r1, rowsR[i]! + (i === 0 ? pull : 0), rowsR[i]! + d, lw);
    out = [L(0), R(0), L(1), R(1)];
  } else {
    // A/B/C over D/E/F: three narrower columns (the right one on the right column's rows), shallower rugs.
    const d = SIX_DEPTH;
    const gap = RUG_GAP + k * 0.2;
    const rowsL = [a0, a0 + d + RUG_GAP];
    const rowsR = [BACK_ROW, BACK_ROW + d + RUG_GAP];
    const r1 = Math.min(rightEnd(rowsR[0]!, rowsR[0]! + d), rightEnd(rowsR[1]!, rowsR[1]! + d));
    const w = (r1 - left - gap * 2) / 3;
    const col = (c: number, i: number) => {
      const rows = c === 2 ? rowsR : rowsL;
      const r0 = left + c * (w + gap);
      return rug(r0, r0 + w, rows[i]!, rows[i]! + d, SIX_LABEL_W + k * LABEL_GROW, LABEL_DEPTH, SIX_CLEAR);
    };
    out = [col(0, 0), col(1, 0), col(2, 0), col(0, 1), col(1, 1), col(2, 1)];
  }
  layouts.set(key, out);
  return out;
}

/**
 * Every slot of a rug, best first: the front row first (the crowd builds toward the viewer), then nearest the
 * label. Slots in front of ANY label (`lanes`) are dropped, as are slots past the deck's front-right edge.
 */
export function padSlots(def: PadDef, lanes: readonly RnRect[]): Array<[r: number, n: number]> {
  const out: Array<[number, number]> = [];
  const b = def.bed;
  const lc = (def.lane.r0 + def.lane.r1) / 2;
  const ok = (r: number, n: number) => r + n <= SLOT_CLIP + 1e-9 && !lanes.some((l) => blocks(l, r, n, def.clear));
  for (let n = b.n0 + BED_INSET; n <= b.n1 - BED_INSET + 1e-9; n += SLOT_PITCH_N) {
    // Rows beside the label start a head's clearance right of it; rows behind it span the whole rug. Each row's
    // columns run from its left end or back from the rug's right edge, whichever stands more chibis.
    const from = n > def.lane.n0 ? Math.max(b.r0 + BED_INSET, def.lane.r1 + def.clear) : b.r0 + BED_INSET;
    const to = b.r1 - BED_INSET;
    const cols = Math.floor((to - from) / SLOT_PITCH_R + 1e-9) + 1;
    const row = (r0: number) => Array.from({ length: Math.max(0, cols) }, (_, k): [number, number] => [+(r0 + k * SLOT_PITCH_R).toFixed(3), +n.toFixed(3)]).filter(([r, m]) => ok(r, m));
    const left = row(from);
    const right = row(to - (cols - 1) * SLOT_PITCH_R);
    out.push(...(right.length > left.length ? right : left));
  }
  return out.sort((a, b2) => b2[1] - a[1] || Math.abs(a[0] - lc) - Math.abs(b2[0] - lc) || a[0] - b2[0]);
}

/** True when a chibi standing at (r, n) would hide part of label `l` (it stands in front of it, too close aside). */
export function blocks(l: RnRect, r: number, n: number, clear = LANE_CLEAR): boolean {
  return n > l.n0 && r > l.r0 - clear + 1e-9 && r < l.r1 + clear - 1e-9;
}

export interface MarkerPlan {
  /** Each destination's centre (spill origin when its slots are full). */
  centers: Partial<Record<DestKey, XZ>>;
  /** Each rug's standing slots, best first (island x, z). */
  slots: Partial<Record<DestKey, readonly XZ[]>>;
  /** Each lettered destination's rug. */
  pads: Partial<Record<DestKey, PadShape>>;
}

/**
 * The round's floor plan on `deck`'s tier: lettered choices (or Over / Under) on rugs in phone order, the write-in
 * at the set's MacBook spot (`textSpot`, rings only). Under takes the left rug, Over the right one.
 */
export function markerPlan(markers: readonly MarkerSpec[], textSpot: XZ, deck: Pick<DeckLayout, "bounds"> = BASE_DECK): MarkerPlan {
  const plan: MarkerPlan = { centers: {}, slots: {}, pads: {} };
  const keys: DestKey[] = markers.filter((m) => m.key.startsWith("choice:")).map((m) => m.key);
  if (markers.some((m) => m.key === "side:over")) keys.push("side:under", "side:over");
  const layout = padLayout(keys.length, deck);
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
