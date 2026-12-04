/**
 * Issue #88: in the 28-player finale a held Simple arrow walked Grandma Rose 0.04–0.15 units in 1.2 s, every
 * heading. She stood inside the crowd a reveal scatter leaves behind (`planScatter` packs it `MIN_SPOT_GAP`
 * apart, and cousins who hopped a pile stand on heads), and every cousin weighed what she did.
 *
 * Steps the real Rapier engine with the 28-player deck's colliders and the scene's capsule, and drives the
 * walker in `LobbyChibi`'s per-frame order: physics step, its steering weight (`SteerWeight`), then steer toward
 * the stick. The crowd is the real scatter layout of a lopsided 20-seat vote; idle cousins get no steering.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { RapierContext, RapierRigidBody } from "@react-three/rapier";
import { CHIBI_CAPSULE, GRAVITY, GROUND_AWAY, GROUND_RIGHT, RUN_SPEED } from "./layout";
import { SteerWeight, STEER_WEIGHT } from "./steerWeight";
import { deckLayout, deckScaleFor, DECK_TOP } from "../../kit3d/Island";
import { islandColliders } from "../../kit3d/islandColliders";
import { SET_DEFS } from "../../kit3d/sets/defs";
import { planScatter, steerVelocity } from "../../kit3d/sets/choreo";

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

/** The phone stick (x = screen-right, y = away from the camera) as the TV steers it (`LobbyScene` move). */
const stick = (x: number, y: number) => ({ x: GROUND_RIGHT.x * x + GROUND_AWAY.x * y, z: GROUND_RIGHT.z * x + GROUND_AWAY.z * y });
const ARROWS = { "↑": stick(0, 1), "↓": stick(0, -1), "←": stick(-1, 0), "→": stick(1, 0) } as const;
type Arrow = keyof typeof ARROWS;

/**
 * The finale deck for 28 players with a crowd on it: the real scatter spots of 20 seats that picked one marker
 * (the journey's lopsided Over/Under), plus `piled` cousins dropped onto the first ring's heads. The first seat
 * stands on the marker itself, ringed in on every side.
 */
function crowdWorld(piled: number) {
  const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = DT;
  const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
  const deck = deckLayout(deckScaleFor(28));
  for (const { args, position, friction, frictionCombineRule, collisionGroups } of islandColliders(false, deck, SET_DEFS.finale_awards.ledge)) {
    const desc = R.ColliderDesc.cuboid(...args)
      .setTranslation(...position)
      .setFriction(friction)
      .setFrictionCombineRule(frictionCombineRule)
      .setCollisionGroups(collisionGroups);
    world.createCollider(desc, ground);
  }
  const chibi = (x: number, y: number, z: number) => {
    const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y, z).lockRotations().setLinearDamping(0.3).setCcdEnabled(true));
    world.createCollider(R.ColliderDesc.capsule(CAPSULE[0], CAPSULE[1]).setTranslation(0, FEET, 0).setFriction(0.7).setRestitution(0.1), b);
    return b as unknown as RapierRigidBody;
  };
  const picks = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`seat-${String(i).padStart(2, "0")}`, "side:over" as const]));
  // Grandma Rose's finale spot in the failing run (merge-gate log f9630e5c, verify-drive.log:456).
  const plan = planScatter({ picks }, { "side:over": [0.91, 4.87] });
  const crowd = plan.map((t) => chibi(t.at[0], DECK_TOP + 0.02, t.at[1]));
  for (let i = 0; i < piled; i++) {
    const [x, z] = plan[1 + (i % 6)]!.at;
    crowd.push(chibi(x + 0.1, DECK_TOP + 2 + i * 1.5, z - 0.1));
  }
  for (let t = 0; t < 3000; t += FRAME_MS) world.step();
  const me = crowd[0]!;
  const weight = new SteerWeight();
  /** Holds `arrow` for `ms` (optionally without the steering weight, as before #88), then lets go and settles. */
  const hold = (arrow: Arrow, ms = HOLD_MS, weighted = true) => {
    const from = { ...me.translation() };
    const dir = ARROWS[arrow];
    for (let t = 0; t < ms; t += FRAME_MS) {
      world.step();
      if (weighted) weight.update(me, true);
      me.setLinvel(steerVelocity(me.linvel(), dir, RUN_SPEED, Math.min(1, DT * 9)), true);
    }
    weight.update(me, false);
    for (let t = 0; t < 300; t += FRAME_MS) world.step();
    const to = me.translation();
    return Math.hypot(to.x - from.x, to.z - from.z);
  };
  return { world, me, crowd, hold };
}

const PILES = [0, 6, 14] as const;

describe("issue #88: a held arrow walks a chibi out of a packed crowd", () => {
  it("guards the repro: without the steering weight, the ringed-in chibi barely moves on any arrow", () => {
    for (const piled of PILES) {
      const { world, hold } = crowdWorld(piled);
      const legs = (Object.keys(ARROWS) as Arrow[]).map((a) => hold(a, HOLD_MS, false));
      // Free on open deck the same hold walks about 6 units.
      expect(Math.max(...legs), `${piled} piled: ${legs.map((l) => l.toFixed(2))}`).toBeLessThan(1);
      world.free();
    }
  });

  it("every arrow walks the ringed-in chibi at least 1.5 units in the journey's 1.2 s hold, piles of cousins included", () => {
    for (const piled of PILES) {
      const { world, hold } = crowdWorld(piled);
      for (const arrow of Object.keys(ARROWS) as Arrow[]) {
        expect(hold(arrow), `${piled} piled, ${arrow}`).toBeGreaterThan(1.5);
      }
      world.free();
    }
  });

  it("the weight is on only while the stick is held: an idle chibi is as light as its cousins again", () => {
    const { world, me, crowd, hold } = crowdWorld(0);
    const base = crowd[1]!.mass();
    expect(me.mass()).toBeCloseTo(base, 5);
    const weight = new SteerWeight();
    // Rapier recomputes a body's mass on the next step.
    const frame = (steering: boolean) => {
      weight.update(me, steering);
      world.step();
      return me.mass();
    };
    expect(frame(true)).toBeCloseTo(base * STEER_WEIGHT, 5);
    expect(frame(true)).toBeCloseTo(base * STEER_WEIGHT, 5);
    expect(frame(false)).toBeCloseTo(base, 5);
    expect(frame(true)).toBeCloseTo(base * STEER_WEIGHT, 5);
    expect(frame(false)).toBeCloseTo(base, 5);
    hold("↑");
    expect(me.mass()).toBeCloseTo(base, 5);
    world.free();
  });

  it("a steering chibi that lands on a cousin's head stays on top, and the cousin stays on the deck", () => {
    const { world, crowd } = crowdWorld(0);
    const cousin = crowd[1]!;
    const c = cousin.translation();
    const me = crowd[0]!;
    me.setTranslation({ x: c.x, y: c.y + 3, z: c.z }, true);
    me.setLinvel({ x: 0, y: 0, z: 0 }, true);
    const weight = new SteerWeight();
    // A barely-held stick (just over the dead zone): the weight is on, but it hardly walks.
    const creep = { x: ARROWS["↑"].x * 0.06, z: ARROWS["↑"].z * 0.06 };
    for (let t = 0; t < 600; t += FRAME_MS) {
      world.step();
      weight.update(me, true);
      me.setLinvel(steerVelocity(me.linvel(), creep, RUN_SPEED, Math.min(1, DT * 9)), true);
    }
    expect(me.translation().y).toBeGreaterThan(cousin.translation().y + 1.5);
    expect(Math.abs(cousin.translation().y - DECK_TOP)).toBeLessThan(0.05);
    world.free();
  });
});
