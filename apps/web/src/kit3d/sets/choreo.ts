/**
 * D-22 reveal choreography, as pure math: where each round's floor markers sit, the several landing spots
 * around each one, and which spot every answering seat runs to. Positions are island-local (x, z) on the deck.
 *
 * Screen terms: `r` runs screen-right and `n` toward the camera on the ground plane (iso 45°), so a line at
 * constant `n` reads as a straight row across the TV. Where the pads and their slots sit is `pads.ts` (D-29).
 */
import type { DestKey, RevealCue } from "./cue";
import type { Footprint } from "./kit";
import type { PadShape, RnRect } from "./pads";

export type XZ = readonly [x: number, z: number];

const S = Math.SQRT1_2;
/** Screen (right, near) on the ground → island (x, z). */
export const rn = (r: number, n: number): XZ => [(r + n) * S, (n - r) * S];
/** Island (x, z) → screen (right, near) on the ground. */
export const toRn = (x: number, z: number): XZ => [(x - z) * S, (x + z) * S];

/** Distance between neighbouring landing spots: two capsules (0.42) plus breathing room. */
export const SLOT_GAP = 0.95;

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

/** Each destination's pad slots, best first (D-29): tried before the rings around its centre. */
export type SlotMap = Partial<Record<DestKey, readonly XZ[]>>;
/** Each lettered destination's floor pad (D-29): the ground a crowd may NOT spill onto unless it is its own. */
export type PadMap = Partial<Record<DestKey, Pick<PadShape, "lane" | "bed">>>;

/** A chibi's capsule (0.42) plus a hair: how far a spot keeps off another answer's pad paint. */
export const PAD_KEEP_OUT = 0.45;

/** Distance from screen-ground (r, n) to a rect (0 inside it). */
function rectDist(q: RnRect, r: number, n: number): number {
  return Math.hypot(Math.max(q.r0 - r, 0, r - q.r1), Math.max(q.n0 - n, 0, n - q.n1));
}
function padDist(p: Pick<PadShape, "lane" | "bed">, r: number, n: number): number {
  return Math.min(rectDist(p.lane, r, n), rectDist(p.bed, r, n));
}

export function offOtherPads(pads: PadMap, dest: DestKey, at: XZ): boolean {
  const [r, n] = toRn(at[0], at[1]);
  for (const key in pads) if (key !== dest && padDist(pads[key as DestKey]!, r, n) < PAD_KEEP_OUT) return false;
  return true;
}

/**
 * True when `at` is a `dest` voter's own ground: off every other pad and, for a lettered answer, nearer its own
 * pad than any other. Overflow fills this first, so a crowd rings and spills around its OWN pad.
 */
export function onOwnGround(pads: PadMap, dest: DestKey, at: XZ): boolean {
  if (!offOtherPads(pads, dest, at)) return false;
  const own = pads[dest];
  if (!own) return true;
  const [r, n] = toRn(at[0], at[1]);
  const home = padDist(own, r, n);
  for (const key in pads) if (key !== dest && padDist(pads[key as DestKey]!, r, n) < home) return false;
  return true;
}

/** The fine overflow grid's pitch and reach past a pad's paint (screen-ground units). */
const GRID_STEP = 0.15;
const GRID_REACH = 3;

type Spot = { at: XZ; next: number };
const NO_SLOTS: readonly XZ[] = [];
const orders = new WeakMap<PadMap, Map<DestKey, { center: XZ; slots: readonly XZ[]; spots: Spot[] }>>();

/**
 * Where a `dest` voter overflows once its own ground is full by `spotCandidates`: every spot off the other pads, from
 * the spiral and from a fine grid over and around its own pad (the spiral is too sparse to find every pocket of own
 * ground), sorted by `groundLead` (own ground, lead ≤ 0, first, in that order), so the overflow crowds the border of
 * its own ground instead of the first gap the spiral finds. Cached per plan: every voter of a round shares it.
 */
function overflowOrder(center: XZ, slots: readonly XZ[], pads: PadMap, dest: DestKey): Spot[] {
  let byDest = orders.get(pads);
  if (!byDest) orders.set(pads, (byDest = new Map()));
  const hit = byDest.get(dest);
  if (hit && hit.center[0] === center[0] && hit.center[1] === center[1] && hit.slots === slots) return hit.spots;
  const all: Spot[] = [...spotCandidates(center, 0, slots)];
  const own = pads[dest];
  if (own) {
    const r0 = Math.min(own.lane.r0, own.bed.r0) - GRID_REACH;
    const r1 = Math.max(own.lane.r1, own.bed.r1) + GRID_REACH;
    const n0 = Math.min(own.lane.n0, own.bed.n0) - GRID_REACH;
    const n1 = Math.max(own.lane.n1, own.bed.n1) + GRID_REACH;
    const grid: XZ[] = [];
    for (let r = r0; r <= r1 + 1e-9; r += GRID_STEP) for (let n = n0; n <= n1 + 1e-9; n += GRID_STEP) grid.push(rn(r, n));
    const d = (q: XZ) => Math.hypot(q[0] - center[0], q[1] - center[1]);
    grid.sort((a, b) => d(a) - d(b));
    const next = RING_TRIES + 1;
    for (const at of grid) all.push({ at, next });
  }
  const keyed = all.filter((c) => offOtherPads(pads, dest, c.at)).map((c) => ({ c, k: Math.max(0, groundLead(pads, dest, c.at)) }));
  keyed.sort((a, b) => a.k - b.k);
  const spots = keyed.map((e) => e.c);
  byDest.set(dest, { center, slots, spots });
  return spots;
}

/**
 * How much nearer the closest other pad is to `at` than `dest`'s own pad (≤ 0 on its own ground). The overflow's
 * sort key once its own ground is full.
 */
function groundLead(pads: PadMap, dest: DestKey, at: XZ): number {
  const own = pads[dest];
  if (!own) return 0;
  const [r, n] = toRn(at[0], at[1]);
  let other = Infinity;
  for (const key in pads) if (key !== dest) other = Math.min(other, padDist(pads[key as DestKey]!, r, n));
  return padDist(own, r, n) - other;
}

/**
 * Every landing spot a destination offers, in the order they are tried: its pad slots, then ring slots around
 * `center` from `from` on, then a spill outward. `next` is where the next ring search on this marker resumes if
 * that spot is taken.
 */
export function* spotCandidates(center: XZ, from = 0, slots: readonly XZ[] = []): Generator<{ at: XZ; next: number }> {
  for (const s of slots) yield { at: s, next: from };
  let i = from;
  for (let tries = 0; tries < RING_TRIES; tries++, i++) yield { at: slotAround(center, i), next: i + 1 };
  for (let k = 0; k < SPILL_TRIES; k++) yield { at: spillAround(center, k), next: i + 1 };
}

/**
 * Every spot a live pick (`assignLiveSpots`) can hand a `dest` voter, in the order tried: its own-ground spots in
 * `spotCandidates` order, then `overflowOrder`. (The verify show journey checks live Hot Seat targets against it.)
 */
export function landingSpots(center: XZ, slots: readonly XZ[] = NO_SLOTS, pads: PadMap = {}, dest: DestKey): XZ[] {
  const own = [...spotCandidates(center, 0, slots)].filter((c) => onOwnGround(pads, dest, c.at)).map((c) => c.at);
  return [...own, ...overflowOrder(center, slots, pads, dest).map((c) => c.at)];
}

/**
 * The first free landing spot for a `dest` voter (`spotCandidates` order) on its own ground (`onOwnGround`); when
 * that is full (a big roster on a small pad), the first free spot in `overflowOrder`: off every other pad, least
 * nearer another pad than its own. `null` when even the spill finds no room.
 */
function findSpot(
  center: XZ,
  from: number,
  free: (at: XZ) => boolean,
  slots: readonly XZ[] = NO_SLOTS,
  pads: PadMap = {},
  dest?: DestKey,
): { at: XZ | null; next: number } {
  if (dest === undefined) {
    for (const c of spotCandidates(center, from, slots)) if (free(c.at)) return c;
  } else {
    for (const c of spotCandidates(center, from, slots)) if (onOwnGround(pads, dest, c.at) && free(c.at)) return c;
    // Own ground full (as far as the spiral sees): the first free spot in `overflowOrder`.
    for (const c of overflowOrder(center, slots, pads, dest)) if (free(c.at)) return c;
  }
  return { at: null, next: from + RING_TRIES + 1 };
}

export function planScatter(
  reveal: Pick<RevealCue, "picks">,
  centers: Partial<Record<DestKey, XZ>>,
  open: (x: number, z: number) => boolean = () => true,
  slots: SlotMap = {},
  pads: PadMap = {},
): ScatterTarget[] {
  const used = new Map<DestKey, number>();
  const out: ScatterTarget[] = [];
  for (const seat of Object.keys(reveal.picks).sort()) {
    const dest = reveal.picks[seat]!;
    const center = centers[dest];
    if (!center) continue;
    const free = (at: XZ) => open(at[0], at[1]) && out.every((t) => Math.hypot(t.at[0] - at[0], t.at[1] - at[1]) >= MIN_SPOT_GAP);
    const { at, next } = findSpot(center, used.get(dest) ?? 0, free, slots[dest], pads, dest);
    used.set(dest, next);
    // A deck too packed to fit everyone (never at 28 seats): stand on the marker rather than nowhere.
    out.push({ seat, dest, at: at ?? center });
  }
  return out;
}

/**
 * D-26 Hot Seat live picks: spots handed out in arrival order. Seats already standing on a pad keep their
 * spot; each seat in `moved` (its pick appeared or changed) gets the first free slot of its new pad, clear
 * of everyone else's by `MIN_SPOT_GAP`, around its own pad (`findSpot`). Seats no longer in `picks` give their
 * spot up. Returns every seat's spot and the moved seats' new targets (the only ones that sprint).
 */
export function assignLiveSpots(
  held: ReadonlyMap<string, ScatterTarget>,
  picks: Readonly<Record<string, DestKey>>,
  moved: readonly string[],
  centers: Partial<Record<DestKey, XZ>>,
  open: (x: number, z: number) => boolean = () => true,
  slots: SlotMap = {},
  pads: PadMap = {},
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
    const t: ScatterTarget = { seat, dest, at: findSpot(center, 0, free, slots[dest], pads, dest).at ?? center };
    next.set(seat, t);
    targets.push(t);
  }
  return { held: next, targets };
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

/** How far a routed run keeps its centre off a footprint: a chibi's capsule (0.42) plus a hair. */
export const ROUTE_CLEAR = 0.5;

/** True when the segment `a`→`b` never enters footprint `f` grown by `pad` (a slab test; grazing an edge is clear). */
function segmentClear(a: XZ, b: XZ, [fx, fz, hx, hz]: Footprint, pad: number): boolean {
  let t0 = 0;
  let t1 = 1;
  for (const [p, d, lo, hi] of [
    [a[0], b[0] - a[0], fx - hx - pad, fx + hx + pad],
    [a[1], b[1] - a[1], fz - hz - pad, fz + hz + pad],
  ] as const) {
    if (Math.abs(d) < 1e-9) {
      if (p <= lo || p >= hi) return true;
      continue;
    }
    const u = (lo - p) / d;
    const v = (hi - p) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
    if (t1 - t0 <= 1e-9) return true;
  }
  return false;
}

const inside = ([x, z]: XZ, [fx, fz, hx, hz]: Footprint, pad: number) => Math.abs(x - fx) < hx + pad && Math.abs(z - fz) < hz + pad;

/**
 * The waypoints of the shortest run from `from` to `to` that keeps `ROUTE_CLEAR` off every footprint in `around`,
 * turning only at their (grown) corners that `ok` accepts (on the deck): a visibility graph, searched with
 * Dijkstra. Empty when the straight line is already clear, or when no detour exists (the run hops instead). A
 * footprint the run starts or ends in (a chibi pressed against the couch) is ignored on the legs touching that end.
 */
export function routeAround(from: XZ, to: XZ, around: readonly Footprint[], ok: (x: number, z: number) => boolean = () => true): XZ[] {
  const corner = ROUTE_CLEAR + 0.05;
  const turns = around.flatMap(([fx, fz, hx, hz]) =>
    [-1, 1].flatMap((sx) => [-1, 1].map((sz): XZ => [fx + sx * (hx + corner), fz + sz * (hz + corner)])),
  );
  const nodes: XZ[] = [from, to, ...turns.filter((t) => ok(t[0], t[1]) && around.every((f) => !inside(t, f, ROUTE_CLEAR)))];
  const ends = [from, to].map((e) => around.filter((f) => inside(e, f, ROUTE_CLEAR)));
  const clear = (i: number, j: number) =>
    around.every((f) => (i < 2 && ends[i]!.includes(f)) || (j < 2 && ends[j]!.includes(f)) || segmentClear(nodes[i]!, nodes[j]!, f, ROUTE_CLEAR));
  if (clear(0, 1)) return [];
  const best = nodes.map(() => Infinity);
  const prev = nodes.map(() => -1);
  const done = nodes.map(() => false);
  best[0] = 0;
  for (;;) {
    let i = -1;
    for (let k = 0; k < nodes.length; k++) if (!done[k] && best[k]! < Infinity && (i < 0 || best[k]! < best[i]!)) i = k;
    if (i < 0) return [];
    if (i === 1) break;
    done[i] = true;
    for (let j = 1; j < nodes.length; j++) {
      if (done[j] || !clear(i, j)) continue;
      const d = best[i]! + Math.hypot(nodes[j]![0] - nodes[i]![0], nodes[j]![1] - nodes[i]![1]);
      if (d < best[j]!) {
        best[j] = d;
        prev[j] = i;
      }
    }
  }
  const via: XZ[] = [];
  for (let k = prev[1]!; k > 0; k = prev[k]!) via.unshift(nodes[k]!);
  return via;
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
/** A routed run counts a waypoint as passed (and turns for the next) within this distance of it. */
const VIA_PASS = 0.5;

/**
 * A chibi holding a Hot Seat spot (`AutoRun.start` with `hold`) walks back once something shoves it further than
 * this off the spot. Twice `ARRIVE_DIST`: the small nudge a settling neighbour gives never starts a run.
 */
export const HOME_SLACK = 0.6;
/** ...but only once it has stood still this long (nobody is pushing it any more). */
export const HOME_STILL_MS = 300;
/** Below this horizontal speed it stands still. */
const STILL_SPEED = 0.05;
/**
 * Walks back per held spot. The bound is what ends any shoving match: every steered move is a run, a spot gets at
 * most `1 + HOME_RETURNS` of them, and each ends within `AUTO_RUN_MS`.
 */
export const HOME_RETURNS = 3;

/**
 * One chibi's reveal auto-run: steer toward `target` until it arrives, times out, or the player takes over
 * (any manual move or jump calls `stop`). Pure, so the interrupt rules are unit-testable.
 */
export class AutoRun {
  target: XZ | null = null;
  /** The Hot Seat spot it holds (`start` with `hold`) and the walks back it has left; kept after it arrives. */
  private home: { at: XZ; returns: number; stillSince: number | null } | null = null;
  private until = 0;
  private best = Infinity;
  private bestAt = 0;
  private climb: Climb | null = null;
  private hopAt = -Infinity;
  private via: XZ[] = [];
  private pace = 1;

  get active(): boolean {
    return this.target !== null;
  }

  /** The spot it holds, if any (debug and tests). */
  get holding(): XZ | null {
    return this.home?.at ?? null;
  }

  /**
   * `route.via`: waypoints to pass first (full tilt, no easing in; see `routeAround`). `route.pace`: the stick's
   * length, as a multiple of a plain run (the champions' podium dash runs faster). `route.hold`: the spot is the
   * chibi's to keep (a Hot Seat live pick): shoved off it later, it walks back (`settle`). Any other run drops it.
   */
  start(target: XZ, now: number, ms = AUTO_RUN_MS, climb?: Climb, route: { via?: readonly XZ[]; pace?: number; hold?: boolean } = {}): void {
    this.home = route.hold ? { at: target, returns: HOME_RETURNS, stillSince: null } : null;
    this.run(target, now, ms, climb, route);
  }

  private run(target: XZ, now: number, ms = AUTO_RUN_MS, climb?: Climb, route: { via?: readonly XZ[]; pace?: number } = {}): void {
    this.target = target;
    this.until = now + ms;
    this.best = Infinity;
    this.bestAt = now;
    this.climb = climb ?? null;
    this.hopAt = -Infinity;
    this.via = [...(route.via ?? [])];
    this.pace = route.pace ?? 1;
  }

  /** The player takes over (or the scene moves the chibi): the run ends and any held spot is let go. */
  stop(): void {
    this.end();
    this.home = null;
  }

  /** Lets go of a held spot (the pick it was for is gone) without touching a run in progress. */
  release(): void {
    this.home = null;
  }

  private end(): void {
    this.target = null;
    this.climb = null;
    this.via = [];
  }

  /**
   * Called every frame no run is on and the stick is idle. Holding a spot, shoved more than `HOME_SLACK` off it, and
   * standing still on something for `HOME_STILL_MS`: it starts walking back (up to `HOME_RETURNS` times per spot).
   * `speed` is its horizontal speed.
   */
  settle(from: XZ, now: number, grounded: boolean, speed: number): void {
    const h = this.home;
    if (!h || this.target) return;
    const off = Math.hypot(from[0] - h.at[0], from[1] - h.at[1]) > HOME_SLACK;
    if (!off || !grounded || speed > STILL_SPEED || h.returns === 0) {
      h.stillSince = null;
      return;
    }
    h.stillSince ??= now;
    if (now - h.stillSince < HOME_STILL_MS) return;
    h.returns -= 1;
    h.stillSince = null;
    this.run(h.at, now);
  }

  /**
   * The stick for this frame, or null once the run is over (and it stops itself). `stuck` asks for a hop. A run
   * only arrives `grounded` and settled (`|vy| <= ARRIVE_VY`: mid-hop, or still dropping the last few cm onto its
   * spot, it keeps steering, or the carry would sail past it) and, on a climb, only once its feet rest on the top.
   * `dist` is to the next waypoint while any are left.
   */
  step(from: XZ, now: number, grounded = true, vy = 0): { x: number; z: number; dist: number; stuck: boolean } | null {
    if (!this.target) return null;
    while (this.via.length > 0 && Math.hypot(this.via[0]![0] - from[0], this.via[0]![1] - from[1]) < VIA_PASS) {
      this.via.shift();
      this.best = Infinity;
      this.bestAt = now;
    }
    const routing = this.via.length > 0;
    const s = routing ? steerToward(from, this.via[0]!, 1e-3) : steerToward(from, this.target);
    const c = this.climb;
    const low = c !== null && c.y() < c.top - CLIMB_SLACK;
    const settled = grounded && Math.abs(vy) <= ARRIVE_VY;
    if ((!routing && settled && s.dist < ARRIVE_DIST && !low) || now > this.until) {
      this.end();
      return null;
    }
    if (s.dist < this.best - 0.25) {
      this.best = s.dist;
      this.bestAt = now;
    }
    // Over its spot it is only settling: a hop there would chain into air jumps and never let it land.
    const over = !routing && s.dist < ARRIVE_DIST;
    let stuck = !over && now - this.bestAt > STUCK_MS;
    if (stuck || over) this.bestAt = now;
    if (low && Math.hypot(from[0] - c.center[0], from[1] - c.center[1]) <= c.reach && now - this.hopAt >= CLIMB_HOP_MS) {
      this.hopAt = now;
      stuck = true;
    }
    return { x: s.x * this.pace, z: s.z * this.pace, dist: s.dist, stuck };
  }
}
