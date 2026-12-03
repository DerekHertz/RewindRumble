/**
 * D-22 reveal choreography, as pure math: where each round's floor markers sit, the several landing spots
 * around each one, and which spot every answering seat runs to. Positions are island-local (x, z) on the deck.
 *
 * Screen terms: `r` runs screen-right and `n` toward the camera on the ground plane (iso 45°), so a marker row
 * at constant `n` reads as a straight row across the TV.
 */
import type { DestKey, MarkerSpec, RevealCue } from "./cue";

export type XZ = readonly [x: number, z: number];

const S = Math.SQRT1_2;
/** Screen (right, near) on the ground → island (x, z). */
export const rn = (r: number, n: number): XZ => [(r + n) * S, (n - r) * S];
/** Island (x, z) → screen (right, near) on the ground. */
export const toRn = (x: number, z: number): XZ => [(x - z) * S, (x + z) * S];

/** A row of round markers: centred across `[r0, r1]` at depth `n`, at most `step` apart. */
export interface MarkerRow {
  n: number;
  r0: number;
  r1: number;
  step: number;
}

/** Centres of `count` markers spread along a row, left to right in phone order. */
export function rowCenters(row: MarkerRow, count: number): XZ[] {
  if (count <= 0) return [];
  const step = count === 1 ? 0 : Math.min(row.step, (row.r1 - row.r0) / (count - 1));
  const mid = (row.r0 + row.r1) / 2;
  return Array.from({ length: count }, (_, i) => rn(mid + (i - (count - 1) / 2) * step, row.n));
}

/** Distance between neighbouring landing spots: two capsules (0.42) plus breathing room. */
export const SLOT_GAP = 0.95;

/**
 * The `i`-th landing spot around a marker centre: the centre, then rings of 6, 12, 18… spaced `SLOT_GAP`,
 * each ring starting on its camera-facing side so a crowd builds toward the viewer, never behind furniture.
 */
export function slotAround(center: XZ, i: number, gap = SLOT_GAP): XZ {
  if (i === 0) return center;
  let ring = 1;
  let first = 1;
  while (i >= first + ring * 6) {
    first += ring * 6;
    ring += 1;
  }
  const k = i - first;
  const count = ring * 6;
  // Alternate either side of "toward camera" (screen-down) so early arrivals stay in front.
  const side = k % 2 === 0 ? 1 : -1;
  const a = Math.PI / 2 + side * Math.ceil(k / 2) * ((Math.PI * 2) / count);
  const [r0, n0] = toRn(center[0], center[1]);
  return rn(r0 + Math.cos(a) * ring * gap, n0 + Math.sin(a) * ring * gap);
}

export interface ScatterTarget {
  seat: string;
  dest: DestKey;
  at: XZ;
}

/** Minimum centre-to-centre distance between ANY two landing spots (a capsule is 0.84 wide). */
export const MIN_SPOT_GAP = 0.9;

/** Ring slots tried around a marker before spilling onto the open deck around it. */
const RING_TRIES = 90;
/** Spill candidates (a sunflower spiral around the marker) after the rings. */
const SPILL_TRIES = 900;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** The `k`-th spill candidate: a sunflower spiral outward from `center`, dense enough to fill any gap. */
function spillAround(center: XZ, k: number): XZ {
  const r = 0.42 * Math.sqrt(k + 1);
  const a = k * GOLDEN_ANGLE;
  return [center[0] + Math.cos(a) * r, center[1] + Math.sin(a) * r];
}

/**
 * The first free landing spot around `center`, trying ring slots from `from` on, then spilling outward; `next` is
 * where the next search on this marker should resume. `null` when even the spill finds no room.
 */
function findSpot(center: XZ, from: number, free: (at: XZ) => boolean): { at: XZ | null; next: number } {
  let i = from;
  for (let tries = 0; tries < RING_TRIES; tries++, i++) {
    const s = slotAround(center, i);
    if (free(s)) return { at: s, next: i + 1 };
  }
  for (let k = 0; k < SPILL_TRIES; k++) {
    const s = spillAround(center, k);
    if (free(s)) return { at: s, next: i + 1 };
  }
  return { at: null, next: i + 1 };
}

/**
 * Every answering seat's landing spot. Seats are assigned in sorted order, so a TV that renders the settled
 * state on reload puts everyone exactly where a live TV ran them. Picks with no marker are skipped; `open`
 * rejects spots off the deck or inside furniture. Every spot clears every other spot (any marker) by
 * `MIN_SPOT_GAP`: a lopsided vote rings outward, then spills onto open deck around its marker.
 */
export function planScatter(
  reveal: Pick<RevealCue, "picks">,
  centers: Partial<Record<DestKey, XZ>>,
  open: (x: number, z: number) => boolean = () => true,
): ScatterTarget[] {
  const used = new Map<DestKey, number>();
  const out: ScatterTarget[] = [];
  const free = (at: XZ) => open(at[0], at[1]) && out.every((t) => Math.hypot(t.at[0] - at[0], t.at[1] - at[1]) >= MIN_SPOT_GAP);
  for (const seat of Object.keys(reveal.picks).sort()) {
    const dest = reveal.picks[seat]!;
    const center = centers[dest];
    if (!center) continue;
    const { at, next } = findSpot(center, used.get(dest) ?? 0, free);
    used.set(dest, next);
    // A deck too packed to fit everyone (never at 28 seats): stand on the marker rather than nowhere.
    out.push({ seat, dest, at: at ?? center });
  }
  return out;
}

/**
 * D-26 Hot Seat live picks: spots handed out in arrival order. Seats already standing at a coaster keep their
 * spot; each seat in `moved` (its pick appeared or changed) gets the first free spot around its new marker, clear
 * of everyone else's by `MIN_SPOT_GAP`. Seats no longer in `picks` give their spot up. Returns every seat's spot
 * and the moved seats' new targets (the only ones that sprint).
 */
export function assignLiveSpots(
  held: ReadonlyMap<string, ScatterTarget>,
  picks: Readonly<Record<string, DestKey>>,
  moved: readonly string[],
  centers: Partial<Record<DestKey, XZ>>,
  open: (x: number, z: number) => boolean = () => true,
): { held: Map<string, ScatterTarget>; targets: ScatterTarget[] } {
  const movedSet = new Set(moved);
  const next = new Map<string, ScatterTarget>();
  for (const [seat, t] of held) if (!movedSet.has(seat) && picks[seat] === t.dest) next.set(seat, t);
  const targets: ScatterTarget[] = [];
  for (const seat of moved) {
    const dest = picks[seat];
    const center = dest ? centers[dest] : undefined;
    if (!dest || !center) continue;
    const free = (at: XZ) => {
      if (!open(at[0], at[1])) return false;
      for (const t of next.values()) if (Math.hypot(t.at[0] - at[0], t.at[1] - at[1]) < MIN_SPOT_GAP) return false;
      return true;
    };
    const t: ScatterTarget = { seat, dest, at: findSpot(center, 0, free).at ?? center };
    next.set(seat, t);
    targets.push(t);
  }
  return { held: next, targets };
}

/** Marker centre per destination: choices along the set's row, Over/Under on its stations, write-ins at the MacBook. */
export function markerCenters(
  markers: readonly MarkerSpec[],
  layout: { row: MarkerRow; textSpot: XZ; sides?: { over: XZ; under: XZ } },
): Partial<Record<DestKey, XZ>> {
  const out: Partial<Record<DestKey, XZ>> = {};
  const choices = markers.filter((m) => m.key.startsWith("choice:"));
  rowCenters(layout.row, choices.length).forEach((c, i) => (out[choices[i]!.key] = c));
  for (const m of markers) {
    if (m.key === "text") out.text = layout.textSpot;
    else if (m.key === "side:over") out["side:over"] = layout.sides?.over ?? rowCenters(layout.row, 2)[1];
    else if (m.key === "side:under") out["side:under"] = layout.sides?.under ?? rowCenters(layout.row, 2)[0];
  }
  return out;
}

/** Auto-run steering toward `target`: unit-capped stick that eases in over the last `ease` units. */
export function steerToward(from: XZ, target: XZ, ease = 0.9): { x: number; z: number; dist: number } {
  const dx = target[0] - from[0];
  const dz = target[1] - from[1];
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-6) return { x: 0, z: 0, dist: 0 };
  const k = Math.min(1, dist / ease) / dist;
  return { x: dx * k, z: dz * k, dist };
}

/** A body's linear velocity. */
export interface Vel {
  x: number;
  y: number;
  z: number;
}

/**
 * One frame of ground steering: eases horizontal velocity toward `stick × speed` by `k` (0..1) and passes the
 * vertical velocity through untouched. Feed it the velocity read AFTER any hop this frame (a stuck auto-run jumps
 * just before steering): a velocity read earlier would write the pre-jump `vy` back and erase the take-off.
 */
export function steerVelocity(v: Vel, stick: { x: number; z: number }, speed: number, k: number): Vel {
  return { x: v.x + (stick.x * speed - v.x) * k, y: v.y, z: v.z + (stick.z * speed - v.z) * k };
}

/** An auto-run ends at this distance from its spot (or on any manual move / jump). */
export const ARRIVE_DIST = 0.3;
/**
 * An auto-run only arrives once the body has settled: a `|vy|` above this means it is still landing (or still
 * falling onto a podium whose top the ground ray already reaches), and stopping steering then lets it drift.
 */
export const ARRIVE_VY = 0.8;
/** An auto-run gives up after this long (wedged behind a crowd or a couch). */
export const AUTO_RUN_MS = 6500;

/** No progress toward the spot for this long: hop (over a cushion, a toy, a pile of cousins). */
const STUCK_MS = 650;

/**
 * A run onto a raised spot (the Winner's Podium): it only counts as arrived once the runner stands at least
 * `top - CLIMB_SLACK` high, and it hops (an enthusiastic boing) whenever it is within `reach` of the podium's
 * `center` but still below the top.
 */
export interface Climb {
  /** The runner's current feet height. */
  y: () => number;
  top: number;
  center: XZ;
  reach: number;
}
export const CLIMB_SLACK = 0.12;
/** Minimum time between climb hops: one ground jump and its landing. */
export const CLIMB_HOP_MS = 520;

/**
 * One chibi's reveal auto-run: steer toward `target` until it arrives, times out, or the player takes over
 * (any manual move or jump calls `stop`). Pure, so the interrupt rules are unit-testable.
 */
export class AutoRun {
  target: XZ | null = null;
  private until = 0;
  private best = Infinity;
  private bestAt = 0;
  private climb: Climb | null = null;
  private hopAt = -Infinity;

  get active(): boolean {
    return this.target !== null;
  }

  start(target: XZ, now: number, ms = AUTO_RUN_MS, climb?: Climb): void {
    this.target = target;
    this.until = now + ms;
    this.best = Infinity;
    this.bestAt = now;
    this.climb = climb ?? null;
    this.hopAt = -Infinity;
  }

  stop(): void {
    this.target = null;
    this.climb = null;
  }

  /**
   * The stick for this frame, or null once the run is over (and it stops itself). `stuck` asks for a hop. A run
   * only arrives `grounded` and settled (`|vy| <= ARRIVE_VY`: mid-hop, or still dropping the last few cm onto its
   * spot, it keeps steering, or the carry would sail past it) and, on a climb, only once its feet rest on the top.
   */
  step(from: XZ, now: number, grounded = true, vy = 0): { x: number; z: number; dist: number; stuck: boolean } | null {
    if (!this.target) return null;
    const s = steerToward(from, this.target);
    const c = this.climb;
    const low = c !== null && c.y() < c.top - CLIMB_SLACK;
    const settled = grounded && Math.abs(vy) <= ARRIVE_VY;
    if ((settled && s.dist < ARRIVE_DIST && !low) || now > this.until) {
      this.stop();
      return null;
    }
    if (s.dist < this.best - 0.25) {
      this.best = s.dist;
      this.bestAt = now;
    }
    let stuck = now - this.bestAt > STUCK_MS;
    if (stuck) this.bestAt = now;
    if (low && Math.hypot(from[0] - c.center[0], from[1] - c.center[1]) <= c.reach && now - this.hopAt >= CLIMB_HOP_MS) {
      this.hopAt = now;
      stuck = true;
    }
    return { ...s, stuck };
  }
}
