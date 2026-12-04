/**
 * Issue #88: in the 28-player finale a held Simple arrow walked Grandma Rose 0.04–0.15 units in 1.2 s, every
 * heading. She stood inside the crowd a reveal scatter leaves behind (`planScatter` packs it `MIN_SPOT_GAP`
 * apart, and cousins who hopped a pile stand on heads), and every cousin weighed what she did.
 *
 * Steps the real Rapier engine with the 28-player deck's colliders and the scene's capsule, and drives every
 * chibi in `LobbyChibi`'s per-frame order: physics step, its `Footing` (steering weight and brink brace, from
 * `footingState` and `brinkAhead`), then steer toward the stick. Idle cousins get no steering.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { RapierContext, RapierRigidBody } from "@react-three/rapier";
import { CHIBI_CAPSULE, GRAVITY, GROUND_AWAY, GROUND_RIGHT, RUN_SPEED } from "./layout";
import { brinkAhead, Footing, footingState, OFF_FEET, STEER_WEIGHT } from "./footing";
import { deckLayout, deckScaleFor, DECK_TOP } from "../../kit3d/Island";
import { groundGap, isGrounded, islandColliders, SUPPORT_BALL_RADIUS } from "../../kit3d/islandColliders";
import { SET_DEFS } from "../../kit3d/sets/defs";
import { planScatter, steerVelocity } from "../../kit3d/sets/choreo";
import { FALL_SUPPORT_Y } from "../../lib/lobbyMath";

type Rapier = RapierContext["rapier"];
let R: Rapier;

beforeAll(async () => {
  // `@dimforge/rapier3d-compat` is `@react-three/rapier`'s own dependency (not hoisted): resolve it from there.
  const fromR3r = createRequire(createRequire(import.meta.url).resolve("@react-three/rapier"));
  const mod = (await import(pathToFileURL(fromR3r.resolve("@dimforge/rapier3d-compat")).href)) as { default?: Rapier } & Rapier;
  R = mod.default ?? mod;
  await R.init();
});

const CAPSULE = CHIBI_CAPSULE;
const FEET = CAPSULE[0] + CAPSULE[1];
const DT = 1 / 60;
const FRAME_MS = DT * 1000;
/** The journey's Simple-arrow hold. */
const HOLD_MS = 1200;
const DECK = deckLayout(deckScaleFor(28));

/** The phone stick (x = screen-right, y = away from the camera) as the TV steers it (`LobbyScene` move). */
const stick = (x: number, y: number) => ({ x: GROUND_RIGHT.x * x + GROUND_AWAY.x * y, z: GROUND_RIGHT.z * x + GROUND_AWAY.z * y });
const ARROWS = { "↑": stick(0, 1), "↓": stick(0, -1), "←": stick(-1, 0), "→": stick(1, 0) } as const;
type Arrow = keyof typeof ARROWS;
const NO_STICK = { x: 0, z: 0 };

interface Chibi {
  body: RapierRigidBody;
  footing: Footing;
  input: { x: number; z: number };
  /** Riding the Act 4 rocket (`LobbyChibi`'s `held` branch). */
  held: boolean;
  /** Scripted motion is driving it (a toot or yeet window, a launch, an auto-run). */
  busy: boolean;
}

/** The finale deck for 28 players, and `LobbyChibi`'s frame for every chibi on it. */
function finaleWorld() {
  const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = DT;
  const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
  for (const { args, position, friction, frictionCombineRule, collisionGroups } of islandColliders(false, DECK, SET_DEFS.finale_awards.ledge)) {
    const desc = R.ColliderDesc.cuboid(...args)
      .setTranslation(...position)
      .setFriction(friction)
      .setFrictionCombineRule(frictionCombineRule)
      .setCollisionGroups(collisionGroups);
    world.createCollider(desc, ground);
  }
  const ray = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  const ball = new R.Ball(SUPPORT_BALL_RADIUS);
  const all: Chibi[] = [];
  const chibi = (x: number, z: number, y = DECK_TOP + 0.02): Chibi => {
    const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y, z).lockRotations().setLinearDamping(0.3).setCcdEnabled(true));
    world.createCollider(R.ColliderDesc.capsule(CAPSULE[0], CAPSULE[1]).setTranslation(0, FEET, 0).setFriction(0.7).setRestitution(0.1), b);
    const c: Chibi = { body: b as unknown as RapierRigidBody, footing: new Footing(), input: { ...NO_STICK }, held: false, busy: false };
    all.push(c);
    return c;
  };
  const w = world as unknown as RapierContext["world"];
  /** One frame: the physics step, then each chibi's `LobbyChibi` frame. */
  const frame = () => {
    world.step();
    for (const c of all) {
      const b = c.body;
      if (c.held) {
        c.footing.update(b, OFF_FEET, () => false);
        continue;
      }
      const p = b.translation();
      const overVoid = p.y < FALL_SUPPORT_Y;
      const grounded = isGrounded(w, ball, b, groundGap(w, ray, b, 40));
      const s = Math.hypot(c.input.x, c.input.z);
      c.footing.update(b, footingState({ stick: s, overVoid, grounded, busy: c.busy }), (dx, dz) => brinkAhead(w, ray, b, dx, dz));
      if (s > 0.05 && !overVoid) b.setLinvel(steerVelocity(b.linvel(), c.input, RUN_SPEED, Math.min(1, DT * 9)), true);
    }
  };
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += FRAME_MS) frame();
  };
  /** Holds `arrow` on `me` for `ms`, then lets go and settles; returns how far it walked. */
  const hold = (me: Chibi, arrow: Arrow, ms = HOLD_MS) => {
    const from = { ...me.body.translation() };
    me.input = { ...ARROWS[arrow] };
    run(ms);
    me.input = { ...NO_STICK };
    run(300);
    const to = me.body.translation();
    return Math.hypot(to.x - from.x, to.z - from.z);
  };
  return { world, chibi, frame, run, hold };
}

/**
 * The crowd: the real scatter spots of 20 seats that picked one marker (the journey's lopsided Over/Under), plus
 * `piled` cousins dropped onto the first ring's heads. The first seat stands on the marker itself, ringed in on
 * every side. `unweighted`: the walker steers without its steering weight, as before #88.
 */
function crowdWorld(piled: number, unweighted = false) {
  const f = finaleWorld();
  const picks = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`seat-${String(i).padStart(2, "0")}`, "side:over" as const]));
  // Grandma Rose's finale spot in the failing run (merge-gate log f9630e5c, verify-drive.log:456).
  const plan = planScatter({ picks }, { "side:over": [0.91, 4.87] });
  const crowd = plan.map((t) => f.chibi(t.at[0], t.at[1]));
  for (let i = 0; i < piled; i++) {
    const [x, z] = plan[1 + (i % 6)]!.at;
    crowd.push(f.chibi(x + 0.1, z - 0.1, DECK_TOP + 2 + i * 1.5));
  }
  f.run(3000);
  const me = crowd[0]!;
  if (unweighted) me.footing.update = () => {};
  return { ...f, me, crowd, walk: (arrow: Arrow, ms = HOLD_MS) => f.hold(me, arrow, ms) };
}

/** Unit vector of `arrow` on the ground and how far a point `at` is from the island rim along it. */
function towardRim(arrow: Arrow, at: readonly [number, number]) {
  const a = ARROWS[arrow];
  const n = Math.hypot(a.x, a.z);
  const d = { x: a.x / n, z: a.z / n };
  const { island } = DECK;
  const edge = (p: number, dv: number, lo: number, hi: number) => (dv > 0 ? (hi - p) / dv : dv < 0 ? (lo - p) / dv : Infinity);
  return { d, rim: Math.min(edge(at[0], d.x, island.x0, island.x1), edge(at[1], d.z, island.z0, island.z1)) };
}

/**
 * An idle cousin `inside` units from the island rim along `arrow`, the walker 0.9 behind it (one scatter gap),
 * starting from the open deck's centre line.
 */
function rimWorld(arrow: Arrow, inside: number) {
  const f = finaleWorld();
  const centre = [DECK.plane.cx, DECK.plane.cz] as const;
  const { d, rim } = towardRim(arrow, centre);
  const spot = [centre[0] + d.x * (rim - inside), centre[1] + d.z * (rim - inside)] as const;
  const cousin = f.chibi(spot[0], spot[1]);
  const me = f.chibi(spot[0] - d.x * 0.9, spot[1] - d.z * 0.9);
  f.run(1000);
  let lowest = Infinity;
  const watch = (ms: number) => {
    for (let t = 0; t < ms; t += FRAME_MS) {
      f.frame();
      lowest = Math.min(lowest, cousin.body.translation().y);
    }
  };
  /** Holds `arrow` for `ms`, lets go, then watches 2 s more; returns the cousin's lowest height. */
  const shove = (ms: number) => {
    me.input = { ...ARROWS[arrow] };
    watch(ms);
    me.input = { ...NO_STICK };
    watch(2000);
    return lowest;
  };
  return { ...f, me, cousin, shove };
}

const PILES = [0, 6, 14] as const;

describe("issue #88: a held arrow walks a chibi out of a packed crowd", () => {
  it("guards the repro: without the steering weight, the ringed-in chibi barely moves on any arrow", () => {
    for (const piled of PILES) {
      const { world, walk } = crowdWorld(piled, true);
      const legs = (Object.keys(ARROWS) as Arrow[]).map((a) => walk(a));
      // Free on open deck the same hold walks about 6 units.
      expect(Math.max(...legs), `${piled} piled: ${legs.map((l) => l.toFixed(2))}`).toBeLessThan(1);
      world.free();
    }
  });

  it("every arrow walks the ringed-in chibi at least 1.5 units in the journey's 1.2 s hold, piles of cousins included", () => {
    for (const piled of PILES) {
      const { world, walk } = crowdWorld(piled);
      for (const arrow of Object.keys(ARROWS) as Arrow[]) {
        expect(walk(arrow), `${piled} piled, ${arrow}`).toBeGreaterThan(1.5);
      }
      world.free();
    }
  });

  it("the weight is on only while the stick is held: an idle chibi is as light as its cousins again", () => {
    const { world, me, crowd, frame, walk } = crowdWorld(0);
    const base = crowd[1]!.body.mass();
    expect(me.body.mass()).toBeCloseTo(base, 5);
    // Rapier recomputes a body's mass on the next step.
    const massAfter = (input: { x: number; z: number }) => {
      me.input = { ...input };
      frame();
      frame();
      return me.body.mass();
    };
    expect(massAfter(ARROWS["↑"])).toBeCloseTo(base * STEER_WEIGHT, 5);
    expect(massAfter(NO_STICK)).toBeCloseTo(base, 5);
    expect(massAfter(ARROWS["←"])).toBeCloseTo(base * STEER_WEIGHT, 5);
    expect(massAfter(NO_STICK)).toBeCloseTo(base, 5);
    walk("↑");
    expect(me.body.mass()).toBeCloseTo(base, 5);
    world.free();
  });

  it("a rocket rider is ordinary weight again once carried, even if it boarded with the stick held", () => {
    const { world, me, crowd, frame } = crowdWorld(0);
    const base = crowd[1]!.body.mass();
    me.input = { ...ARROWS["→"] };
    frame();
    frame();
    expect(me.body.mass()).toBeCloseTo(base * STEER_WEIGHT, 5);
    // Picked up by the rocket mid-stride; the player lets go of the stick during the ride.
    me.held = true;
    me.input = { ...NO_STICK };
    frame();
    frame();
    expect(me.body.mass()).toBeCloseTo(base, 5);
    // Still carried, stick held again: a rider never shoves the others aboard at the steering weight.
    me.input = { ...ARROWS["↑"] };
    frame();
    frame();
    expect(me.body.mass()).toBeCloseTo(base, 5);
    world.free();
  });

  it("a steering chibi that lands on a cousin's head stays on top, and the cousin stays on the deck", () => {
    const { world, crowd, run } = crowdWorld(0);
    const cousin = crowd[1]!.body;
    const c = cousin.translation();
    const me = crowd[0]!;
    me.body.setTranslation({ x: c.x, y: c.y + 3, z: c.z }, true);
    me.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    // A barely-held stick (just over the dead zone): the weight is on, but it hardly walks.
    me.input = { x: ARROWS["↑"].x * 0.06, z: ARROWS["↑"].z * 0.06 };
    run(600);
    expect(me.body.translation().y).toBeGreaterThan(cousin.translation().y + 1.5);
    expect(Math.abs(cousin.translation().y - DECK_TOP)).toBeLessThan(0.05);
    world.free();
  });
});

describe("PR #89 review: a held arrow never shoves another chibi off the island", () => {
  it("replay: an idle cousin 2.3 inside the rim stays on deck through a 1.2 s ↓ hold", () => {
    const { world, shove } = rimWorld("↓", 2.3);
    expect(shove(HOLD_MS)).toBeGreaterThan(DECK_TOP - 0.05);
    world.free();
  });

  it("any arrow, any distance from the rim, even a 3 s hold: the shoved cousin stays on deck", () => {
    for (const arrow of Object.keys(ARROWS) as Arrow[]) {
      for (const inside of [1, 2.3, 4]) {
        for (const ms of [HOLD_MS, 3000]) {
          const { world, shove } = rimWorld(arrow, inside);
          expect(shove(ms), `${arrow} ${inside} inside, ${ms} ms`).toBeGreaterThan(DECK_TOP - 0.05);
          world.free();
        }
      }
    }
  });

  it("the walker's own stick still walks it off the edge, and a toot blast still knocks a braced cousin off", () => {
    const { world, me, cousin, shove, run } = rimWorld("↓", 1);
    shove(HOLD_MS);
    expect(cousin.footing.isBraced).toBe(true);
    // A lone walker beside the cousin keeps going over the rim on its own stick.
    const { d } = towardRim("↓", [0, 0]);
    const at = cousin.body.translation();
    me.body.setTranslation({ x: at.x + d.z * 1.5, y: at.y, z: at.z - d.x * 1.5 }, true);
    me.input = { ...ARROWS["↓"] };
    run(2000);
    expect(me.body.translation().y).toBeLessThan(FALL_SUPPORT_Y);
    me.input = { ...NO_STICK };
    // `LobbyScene`'s blast sets the cousin's velocity and starts its yeet window.
    cousin.busy = true;
    cousin.body.setLinvel({ x: d.x * 8, y: 3, z: d.z * 8 }, true);
    run(900);
    expect(cousin.body.translation().y).toBeLessThan(FALL_SUPPORT_Y);
    world.free();
  });
});
