/**
 * D-26 review (Codex): a sprinting champion must climb the Winner's Podium, not stall at its front lip.
 *
 * Steps the real Rapier engine (the build `@react-three/rapier` loads) with the scene's capsule, deck and
 * finale colliders, and drives the chibi with `LobbyChibi`'s per-frame order: physics step → read velocity →
 * ground ray → auto-run stick (hop when stuck; arrive only once grounded and settled) → steer.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { RapierContext } from "@react-three/rapier";
import { GRAVITY, JUMP_COOLDOWN_MS, JUMP_SPEED, RUN_SPEED, spendJump } from "../../components/lobby/layout";
import { fallGravityScale } from "../../lib/lobbyMath";
import { BASE_DECK, DECK_TIERS, DECK_TOP, deckLayout, onDeck, type DeckLayout } from "../Island";
import { groundGap, isGrounded, jumpResets, SUPPORT_BALL_RADIUS } from "../islandColliders";
import { ARRIVE_DIST, ARRIVE_VY, AutoRun, planScatter, ROUTE_CLEAR, routeAround, steerVelocity, type Vel, type XZ } from "./choreo";
import type { DestKey, MarkerSpec } from "./cue";
import { ARCH_POSTS, clearOf, CROWN_HOLD_MS, CROWN_PACE, CROWN_RUN_MS, crownPlan, crownRoute, PODIUM, PODIUM_REACH, SET_DEFS, setFootprints } from "./defs";
import { markerPlan } from "./pads";

type Rapier = RapierContext["rapier"];
let R: Rapier;

beforeAll(async () => {
  // `@dimforge/rapier3d-compat` is `@react-three/rapier`'s own dependency (not hoisted): resolve it from there.
  const fromR3r = createRequire(createRequire(import.meta.url).resolve("@react-three/rapier"));
  const mod = (await import(pathToFileURL(fromR3r.resolve("@dimforge/rapier3d-compat")).href)) as { default?: Rapier } & Rapier;
  R = mod.default ?? mod;
  await R.init();
});

describe("steerVelocity", () => {
  it("eases only the horizontal velocity; a same-frame take-off vy passes through", () => {
    const takeOff: Vel = { x: 0.1, y: JUMP_SPEED, z: -0.2 };
    const out = steerVelocity(takeOff, { x: -0.7, z: -0.7 }, RUN_SPEED, 0.15);
    expect(out.y).toBe(JUMP_SPEED);
    expect(out.x).toBeCloseTo(0.1 + (-0.7 * RUN_SPEED - 0.1) * 0.15);
    expect(out.z).toBeCloseTo(-0.2 + (-0.7 * RUN_SPEED + 0.2) * 0.15);
  });
});

describe("routeAround", () => {
  const box = [0, 0, 1, 2] as const;
  const clearOfBox = (a: XZ, b: XZ) => {
    for (let t = 0; t <= 1; t += 0.01) {
      const x = a[0] + (b[0] - a[0]) * t;
      const z = a[1] + (b[1] - a[1]) * t;
      if (Math.abs(x) < 1 + ROUTE_CLEAR - 1e-6 && Math.abs(z) < 2 + ROUTE_CLEAR - 1e-6) return false;
    }
    return true;
  };

  it("runs straight when nothing is in the way", () => {
    expect(routeAround([-4, 3], [4, 3], [box])).toEqual([]);
  });

  it("turns at the box's grown corners, every leg clear of it, the short way round", () => {
    const via = routeAround([-4, 0.5], [4, 0.5], [box]);
    expect(via.length).toBeGreaterThan(0);
    const legs = [[-4, 0.5] as XZ, ...via, [4, 0.5] as XZ];
    for (let i = 0; i + 1 < legs.length; i++) expect(clearOfBox(legs[i]!, legs[i + 1]!)).toBe(true);
    expect(via.every(([, z]) => z > 0)).toBe(true);
  });

  it("never turns where `ok` refuses (off the deck), and gives up (straight) when no way round is left", () => {
    const via = routeAround([-4, 0], [4, 0], [box], (_x, z) => z < 0);
    expect(via.every(([, z]) => z < 0)).toBe(true);
    expect(via.length).toBeGreaterThan(0);
    expect(routeAround([-4, 0], [4, 0], [box], () => false)).toEqual([]);
  });
});

describe("AutoRun routing", () => {
  it("passes its waypoints first at full pace, then eases in and arrives at the spot", () => {
    const run = new AutoRun();
    run.start([10, 0], 0, 5000, undefined, { via: [[0, 5]], pace: CROWN_PACE });
    const first = run.step([0, 0], 0)!;
    expect(first.x).toBeCloseTo(0);
    expect(first.z).toBeCloseTo(CROWN_PACE);
    // Through the waypoint, on to the spot; standing right on the waypoint never counts as arriving.
    const next = run.step([0, 4.8], 16)!;
    expect(Math.hypot(next.x, next.z)).toBeCloseTo(CROWN_PACE);
    expect(Math.atan2(next.z, next.x)).toBeCloseTo(Math.atan2(-4.8, 10));
    expect(run.step([10, 0], 32)).toBeNull();
  });

  it("over its spot but still landing, it never stuck-hops (a hop there chains into air jumps)", () => {
    const run = new AutoRun();
    run.start([0, 0], 0, 5000);
    for (let now = 0; now < 3000; now += 16) expect(run.step([0.1, 0], now, false, -3)!.stuck).toBe(false);
  });
});

/** Capsule [half-height, radius] and feet offset, as in `LobbyChibi`. */
/** Feet resting on a surface: what the ground ray reads for a capsule sitting on a collider. */
const CONTACT = 0.03;
const CAPSULE = [0.5, 0.42] as const;
const FEET = CAPSULE[0] + CAPSULE[1];
const DT = 1 / 60;

/** The scene's capsule chibi on the deck with the finale set up, and `LobbyChibi`'s ground ray, grounded and jump rules. */
function finaleWorld(x: number, y: number, z: number, deck: DeckLayout = BASE_DECK) {
  const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = DT;
  const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
  for (const [cx, cy, cz, hx, hy, hz] of deck.baseColliders) {
    world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(0.8), ground);
  }
  for (const [cx, cy, cz, hx, hy, hz] of SET_DEFS.finale_awards.build!(deck).colliders) {
    world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(0.8), ground);
  }
  const b = world.createRigidBody(
    R.RigidBodyDesc.dynamic().setTranslation(x, y, z).lockRotations().setLinearDamping(0.3).setCcdEnabled(true),
  );
  world.createCollider(R.ColliderDesc.capsule(CAPSULE[0], CAPSULE[1]).setTranslation(0, FEET, 0).setFriction(0.7).setRestitution(0.1), b);

  const ray = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  const castDown = (max: number) => groundGap(world, ray, b, max);
  const ball = new R.Ball(SUPPORT_BALL_RADIUS);
  /** `LobbyChibi`'s grounded flag, given this frame's `castDown(40)`. */
  const grounded = (gap: number | null) => isGrounded(world, ball, b, gap);
  let lastJump = -1e9;
  let airJumps = 0;
  let jumps = 0;
  const jump = (now: number) => {
    if (now - lastJump < JUMP_COOLDOWN_MS) return;
    const spent = spendJump(airJumps, jumpResets(world, ray, ball, b));
    if (spent === null) return;
    airJumps = spent;
    lastJump = now;
    jumps++;
    const v = b.linvel();
    b.setLinvel({ x: v.x, y: JUMP_SPEED, z: v.z }, true);
  };
  return { world, b, castDown, grounded, jump, jumps: () => jumps };
}

const podiumDist = (p: { x: number; z: number }) => Math.hypot(p.x - PODIUM.x, p.z - PODIUM.z);

/**
 * Sprints one champion from (`x`, `z`) toward its podium spot for `ms`, frame by frame like `LobbyChibi`.
 * `preFix` replays the reviewed build: steering wrote back the velocity read before this frame's hop, and the
 * run arrived (and stopped steering) mid-air, at a plain run's pace straight at the spot.
 */
function sprint(x: number, z: number, ms: number, preFix = false, deck: DeckLayout = BASE_DECK) {
  const { world, b, castDown, grounded: groundedAt, jump, jumps } = finaleWorld(x, DECK_TOP + 0.05, z, deck);
  const target = crownPlan(["champ"], 0).runs[0]!.at;
  const run = new AutoRun();
  // The director's dash: around the furniture, at the crown pace; arrive only up top, hop the steps near the podium.
  const sd = SET_DEFS.finale_awards;
  const route = preFix ? {} : { via: crownRoute([x, z], target, setFootprints(sd, sd.build!(deck), deck), deck), pace: CROWN_PACE };
  run.start(target, 0, CROWN_RUN_MS, { y: () => b.translation().y, top: PODIUM.top, center: [PODIUM.x, PODIUM.z], reach: PODIUM_REACH + 0.9 }, route);
  let topAt: number | null = null;
  let arrived: { at: number; vy: number; feet: number; gap: number | null } | null = null;
  for (let now = 0; now <= ms; now += DT * 1000) {
    world.step();
    const p = b.translation();
    const v = b.linvel();
    b.setGravityScale(fallGravityScale(p.y, v.y), true);
    const gap = castDown(40);
    const grounded = groundedAt(gap);
    const wasActive = run.active;
    const stick = run.step([p.x, p.z], now, preFix || grounded, preFix ? 0 : v.y);
    if (wasActive && !run.active && now <= CROWN_RUN_MS) arrived = { at: now, vy: v.y, feet: p.y, gap };
    if (stick) {
      if (stick.stuck) jump(now);
      if (Math.hypot(stick.x, stick.z) > 0.05) b.setLinvel(steerVelocity(preFix ? v : b.linvel(), stick, RUN_SPEED, Math.min(1, DT * 9)), true);
    }
    if (topAt === null && b.translation().y > PODIUM.top - 0.05) topAt = now;
  }
  const p = b.translation();
  const out = { y: p.y, dist: podiumDist(p), topAt, jumps: jumps(), arrived };
  world.free();
  return out;
}

describe("D-26 review: the champion's podium sprint (Rapier step)", () => {
  it("a champion idling at (1.10, 3.15) is standing on the podium top within the 3.5 s cue", () => {
    const r = sprint(1.1, 3.15, CROWN_HOLD_MS);
    expect(r.topAt).not.toBeNull();
    expect(r.topAt!).toBeLessThan(CROWN_HOLD_MS);
    expect(r.y).toBeGreaterThan(PODIUM.top - 0.05);
    expect(r.dist).toBeLessThan(PODIUM.r);
  });

  it("the tick the run reports arrival, the champion is resting on the podium top, not still falling onto it", () => {
    const r = sprint(1.1, 3.15, CROWN_HOLD_MS);
    expect(r.arrived).not.toBeNull();
    const { vy, feet, gap } = r.arrived!;
    expect(Math.abs(vy)).toBeLessThan(1.0);
    expect(gap).not.toBeNull();
    expect(gap!).toBeLessThan(CONTACT);
    expect(Math.abs(feet - PODIUM.top)).toBeLessThan(CONTACT);
  });

  it("guards the Codex repro: a chibi over its spot falling at 7.68 u/s with feet 0.094 above the top does not arrive", () => {
    // Pure rule: grounded by the ray's tolerance, over the spot, up top, but still dropping.
    const at = crownPlan(["champ"], 0).runs[0]!.at;
    const pure = new AutoRun();
    pure.start(at, 0, CROWN_RUN_MS, { y: () => PODIUM.top + 0.094, top: PODIUM.top, center: [PODIUM.x, PODIUM.z], reach: PODIUM_REACH + 0.9 });
    expect(pure.step(at, 100, true, -7.68)).not.toBeNull();
    expect(pure.active).toBe(true);
    expect(pure.step(at, 116, true, -ARRIVE_VY)).toBeNull();

    // Same moment in Rapier: the ground ray already reads "grounded", yet the run keeps steering until it lands.
    const { world, b, castDown } = finaleWorld(at[0], PODIUM.top + 1, at[1]);
    world.step(); // build the broad phase so the ground ray sees the podium, then pose the reviewed moment
    b.setTranslation({ x: at[0], y: PODIUM.top + 0.094, z: at[1] }, true);
    b.setLinvel({ x: 0, y: -7.68, z: 0 }, true);
    const run = new AutoRun();
    run.start(at, 0, CROWN_RUN_MS, { y: () => b.translation().y, top: PODIUM.top, center: [PODIUM.x, PODIUM.z], reach: PODIUM_REACH + 0.9 });
    const gap0 = castDown(40);
    expect(gap0).not.toBeNull();
    expect(gap0!).toBeLessThan(0.12);
    expect(run.step(at, 0, true, b.linvel().y)).not.toBeNull();
    let arrival: { vy: number; feet: number; gap: number | null } | null = null;
    for (let now = DT * 1000; now <= 1000 && run.active; now += DT * 1000) {
      world.step();
      const p = b.translation();
      const v = b.linvel();
      const gap = castDown(40);
      const stick = run.step([p.x, p.z], now, gap !== null && gap < 0.12, v.y);
      if (!stick) arrival = { vy: v.y, feet: p.y, gap };
      else if (Math.hypot(stick.x, stick.z) > 0.05) b.setLinvel(steerVelocity(b.linvel(), stick, RUN_SPEED, Math.min(1, DT * 9)), true);
    }
    expect(arrival).not.toBeNull();
    expect(Math.abs(arrival!.vy)).toBeLessThan(1.0);
    expect(arrival!.gap!).toBeLessThan(CONTACT);
    expect(Math.abs(arrival!.feet - PODIUM.top)).toBeLessThan(CONTACT);
    expect(podiumDist(b.translation())).toBeLessThan(PODIUM.r);
    expect(ARRIVE_DIST).toBeLessThan(PODIUM.r);
    world.free();
  });

  it("guards the repro: the reviewed build never gets onto the podium top and ends on the deck", () => {
    const r = sprint(1.1, 3.15, CROWN_HOLD_MS, true);
    expect(r.jumps).toBeGreaterThan(0);
    expect(r.topAt).toBeNull();
    expect(r.y).toBeLessThan(DECK_TOP + 0.1);
    expect(r.dist).toBeGreaterThan(PODIUM.r);
  });

  it("from the top, the stick walks a chibi off the podium in any direction (no lip snags it)", () => {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const { world, b } = finaleWorld(PODIUM.x, PODIUM.top + 0.05, PODIUM.z);
      for (let t = 0; t < 1500; t += DT * 1000) {
        world.step();
        b.setLinvel(steerVelocity(b.linvel(), { x: Math.cos(a), z: Math.sin(a) }, RUN_SPEED, Math.min(1, DT * 9)), true);
      }
      // Clear of the podium's base: off it, not hung on its step.
      expect(podiumDist(b.translation()), `heading ${i}`).toBeGreaterThan(PODIUM.r + 0.4);
      world.free();
    }
  });

  it("guards the PR #149 Codex repro: on the 1.24 deck a champion at (-8.468, -1.7) is not stalled by an arch post", () => {
    const r = sprint(-8.468, -1.7, CROWN_RUN_MS, false, deckLayout(1.24));
    expect(r.arrived).not.toBeNull();
    expect(r.arrived!.at).toBeLessThan(CROWN_RUN_MS);
    expect(r.dist).toBeLessThan(PODIUM.r);
  });

  for (const { scale } of DECK_TIERS) {
    it(`tier ${scale}: no arch post stalls a champion sprinting past it, from any angle behind it`, () => {
      const deck = deckLayout(scale);
      // Starts in each post's shadow seen from the podium, near and far, dead on and a little to either side.
      const starts = ARCH_POSTS.flatMap(([px, pz]) => {
        const d = Math.hypot(px - PODIUM.x, pz - PODIUM.z);
        const [ux, uz] = [(px - PODIUM.x) / d, (pz - PODIUM.z) / d];
        return [0.9, 1.6, 2.6, 4.2].flatMap((k) => [-0.35, 0, 0.35].map((o) => [px + ux * k - uz * o, pz + uz * k + ux * o] as const));
      }).filter(([x, z]) => onDeck(x, z, 0.5, deck.bounds));
      // The base deck ends just past the posts (nothing to sprint from back there); the bigger tiers open up behind them.
      expect(starts.length).toBeGreaterThanOrEqual(scale > 1 ? 6 : 0);
      const stalled = starts.flatMap(([x, z]) => {
        const r = sprint(x, z, CROWN_RUN_MS, false, deck);
        return r.arrived && r.dist < PODIUM.r ? [] : [`(${x.toFixed(2)}, ${z.toFixed(2)}) ended ${r.dist.toFixed(2)} out`];
      });
      expect(stalled).toEqual([]);
    });
  }

  // PR #149 Codex P2: the podium moved under the back arch, so a champion standing where Act 5 left them (the
  // front-left crowd) has a cross-deck sprint around the finale couch. Every one must be settled up top well
  // before the family-photo cue, on every deck tier.
  it("guards the PR #149 Codex repro: on the 1.24 deck a champion at (-8.19664, 7.91161) is up top before the photo cue", () => {
    expectArrivals([[-8.19664, 7.91161]], deckLayout(1.24));
  });

  it("guards the PR #149 Codex sweep: the couch-platform start (-6.20, 8.40) on 1.00 and far front corner (4.60, 12.10) on 1.24", () => {
    expectArrivals([[-6.2, 8.4]], deckLayout(1));
    expectArrivals([[4.6, 12.1]], deckLayout(1.24));
  });

  for (const { scale, upTo } of DECK_TIERS) {
    it(`tier ${scale}: from every Act 5 Goal Count Guess scatter spot, the champion is settled up top before the photo cue`, () => {
      const deck = deckLayout(scale);
      const starts = act5Spots(deck, Math.min(upTo, 28));
      expect(starts.length).toBeGreaterThan(8);
      expectArrivals(starts, deck);
    });

    it(`tier ${scale}: from every deck corner, the champion is settled up top before the photo cue`, () => {
      const deck = deckLayout(scale);
      const { x0, x1, z0, z1 } = deck.bounds;
      const m = 0.7;
      expectArrivals([[x0 + m, z0 + m], [x0 + m, z1 - m], [x1 - m, z0 + m], [x1 - m, z1 - m]], deck);
    });
  }
});

/** DER-78: Act 5's Goal Count Guess lays its four count brackets on the A–D rugs. */
const GOAL_GUESS: MarkerSpec[] = ["A", "B", "C", "D"].map((label, i) => ({ key: `choice:c${i}`, label }));

/** Where an Act 5 Goal Count Guess reveal leaves `seats` voters on `deck` (everyone on one bracket, then the next). */
function act5Spots(deck: DeckLayout, seats: number): XZ[] {
  const sd = SET_DEFS.act5_wrapped_bingo;
  const fp = setFootprints(sd, sd.build!(deck), deck);
  const ok = (x: number, z: number) => onDeck(x, z, 0.7, deck.bounds) && clearOf(fp, x, z, 0.42);
  const plan = markerPlan(GOAL_GUESS, sd.textSpot, deck);
  return (Object.keys(plan.pads) as DestKey[]).flatMap((key) => {
    const picks: Record<string, DestKey> = {};
    for (let i = 0; i < seats; i++) picks[`s${i}`] = key;
    return planScatter({ picks }, plan.centers, ok, plan.slots, plan.pads).map((t) => t.at);
  });
}

/** Headroom under the photo cue a champion must arrive by (a frame hitch, a cousin in the way). */
const CUE_MARGIN_MS = 500;

/** Every start (clear of the finale furniture, as the set swap leaves them) settles on the podium top well before the cue. */
function expectArrivals(starts: readonly XZ[], deck: DeckLayout) {
  const sd = SET_DEFS.finale_awards;
  const fp = setFootprints(sd, sd.build!(deck), deck);
  const late = starts
    .filter(([x, z]) => clearOf(fp, x, z, 0.42))
    .flatMap(([x, z]) => {
      const r = sprint(x, z, CROWN_RUN_MS, false, deck);
      const ok = r.arrived !== null && r.arrived.at < CROWN_HOLD_MS - CUE_MARGIN_MS && r.dist < PODIUM.r;
      return ok ? [] : [`(${x.toFixed(2)}, ${z.toFixed(2)}) ${r.arrived ? `arrived ${(r.arrived.at / 1000).toFixed(2)} s` : `not up top, ${r.dist.toFixed(2)} out`}`];
    });
  expect(late, `deck ${deck.scale}`).toEqual([]);
}
