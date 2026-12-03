/**
 * Issue #63: a TOOT! knockback could leave a chibi behind the coral sofa, pinned to its back. Steering toward the
 * camera (the Simple pad's ↓ and →, the keys S+D) all push into the back, and the back's friction ate both the
 * sideways slide and the jump, so the chibi moved 0.00–0.01 whatever the player pressed.
 *
 * Steps the real Rapier engine (the build `@react-three/rapier` loads) with the scene's capsule, the deck and the
 * lobby furniture exactly as `IslandBody` builds it (`LOBBY_FURNITURE_BODIES`), and drives the chibi in `LobbyChibi`'s
 * per-frame order: physics step → steer toward the stick (and a jump the same way `runtime.jump` does).
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { RapierContext } from "@react-three/rapier";
import { GRAVITY, GROUND_AWAY, GROUND_RIGHT, JUMP_SPEED, RUN_SPEED } from "./layout";
import { chibiBlastVelocity } from "../../lib/lobbyMath";
import { BASE_COLLIDERS, DECK_TOP, FURNITURE_GRIP, LOBBY_COLLIDERS, LOBBY_FURNITURE_BODIES, type GripBox } from "../../kit3d/Island";
import { steerVelocity } from "../../kit3d/sets/choreo";

type Rapier = RapierContext["rapier"];
let R: Rapier;

beforeAll(async () => {
  // `@dimforge/rapier3d-compat` is `@react-three/rapier`'s own dependency (not hoisted): resolve it from there.
  const fromR3r = createRequire(createRequire(import.meta.url).resolve("@react-three/rapier"));
  const mod = (await import(pathToFileURL(fromR3r.resolve("@dimforge/rapier3d-compat")).href)) as { default?: Rapier } & Rapier;
  R = mod.default ?? mod;
  await R.init();
});

/** Capsule [half-height, radius] and feet offset, as in `LobbyChibi`. */
const CAPSULE = [0.5, 0.42] as const;
const FEET = CAPSULE[0] + CAPSULE[1];
const DT = 1 / 60;
const FRAME_MS = DT * 1000;

/** The sofa's back rest: [x, y, z, hx, hy, hz]. Its −x face is the wall a snagged chibi was pinned to. */
const BACK = LOBBY_COLLIDERS[1]!;
const BACK_TOP = BACK[1] + BACK[4];
const BACK_FACE_X = BACK[0] - BACK[3];
/** The sofa's z span, arms included. */
const SOFA_Z0 = LOBBY_COLLIDERS[2]![2] - LOBBY_COLLIDERS[2]![5];
const SOFA_Z1 = LOBBY_COLLIDERS[3]![2] + LOBBY_COLLIDERS[3]![5];
/** The journey's snag (run 20261203-142928-ftce): feet on the deck, flush against the back rest. */
const SNAG = { x: -5.8, z: 0.78 } as const;

/** In the gap between the sofa's back and the deck edge, hidden from the camera. */
const behindSofa = (p: { x: number; z: number }) => p.x < BACK_FACE_X + 0.1 && p.z > SOFA_Z0 - CAPSULE[1] && p.z < SOFA_Z1 + CAPSULE[1];

/** The phone stick (x = screen-right, y = away from the camera) as the TV steers it (`LobbyScene` move). */
const stick = (x: number, y: number) => ({ x: GROUND_RIGHT.x * x + GROUND_AWAY.x * y, z: GROUND_RIGHT.z * x + GROUND_AWAY.z * y });
/** Every control that points toward the camera, i.e. into the sofa's back from behind it. */
const TOWARD_CAMERA = {
  "Simple ↓": stick(0, -1),
  "Simple →": stick(1, 0),
  "keys S+D": stick(0.71, -0.71),
} as const;

/** Today's furniture build before issue #63: every face as grippy as the deck. */
const UNIFORM: readonly GripBox[] = LOBBY_COLLIDERS.map((box) => ({ box, friction: FURNITURE_GRIP, slick: false }));

/** The lobby island in Rapier, plus one chibi capsule with its feet at (`x`, `y`, `z`). */
function lobbyWorld(x: number, y: number, z: number, furniture: readonly GripBox[] = LOBBY_FURNITURE_BODIES) {
  const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = DT;
  const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
  for (const [cx, cy, cz, hx, hy, hz] of BASE_COLLIDERS) {
    world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(FURNITURE_GRIP), ground);
  }
  for (const { box: [cx, cy, cz, hx, hy, hz], friction, slick } of furniture) {
    const rule = slick ? R.CoefficientCombineRule.Min : R.CoefficientCombineRule.Average;
    world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(friction).setFrictionCombineRule(rule), ground);
  }
  const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y, z).lockRotations().setLinearDamping(0.3).setCcdEnabled(true));
  world.createCollider(R.ColliderDesc.capsule(CAPSULE[0], CAPSULE[1]).setTranslation(0, FEET, 0).setFriction(0.7).setRestitution(0.1), b);
  /**
   * Runs `ms` of frames: hold `dir` (null: stick idle, knockbacks coast), jumping at `jumpAt` ms. Returns the
   * highest the feet got.
   */
  const run = (ms: number, dir: { x: number; z: number } | null = null, jumpAt = -1) => {
    let peak = b.translation().y;
    for (let t = 0; t < ms; t += FRAME_MS) {
      world.step();
      if (jumpAt >= 0 && t <= jumpAt && jumpAt < t + FRAME_MS) {
        const v = b.linvel();
        b.setLinvel({ x: v.x, y: JUMP_SPEED, z: v.z }, true);
      }
      if (dir) b.setLinvel(steerVelocity(b.linvel(), dir, RUN_SPEED, Math.min(1, DT * 9)), true);
      peak = Math.max(peak, b.translation().y);
    }
    return peak;
  };
  const at = () => ({ ...b.translation() });
  return { world, b, run, at };
}

const moved = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(b.x - a.x, b.z - a.z);

/**
 * The seeded repro: a chibi standing on the sofa's back rest takes a plain TOOT! from a cousin 2.7 units in front
 * of it, flies backwards and lands on the deck behind the sofa. Returns the world with the chibi at rest there.
 */
function tootedBehindSofa(furniture: readonly GripBox[] = LOBBY_FURNITURE_BODIES) {
  const w = lobbyWorld(BACK[0], BACK_TOP + 0.02, SNAG.z, furniture);
  w.run(300);
  const v = w.b.linvel();
  w.b.setLinvel(chibiBlastVelocity(v, -2.7, 0, false)!, true);
  w.run(2500);
  return w;
}

describe("issue #63: a toot knocks a chibi behind the sofa", () => {
  it("the seeded toot lands the chibi on the deck in the gap behind the sofa", () => {
    for (const furniture of [UNIFORM, LOBBY_FURNITURE_BODIES]) {
      const { world, at } = tootedBehindSofa(furniture);
      const p = at();
      expect(behindSofa(p), JSON.stringify(p)).toBe(true);
      expect(Math.abs(p.y - DECK_TOP)).toBeLessThan(0.05);
      world.free();
    }
  });

  it("from there, every toward-the-camera control walks the chibi out from behind the sofa", () => {
    for (const [name, dir] of Object.entries(TOWARD_CAMERA)) {
      const { world, run, at } = tootedBehindSofa();
      const from = at();
      // S+D is straight into the back rest: the journey (and a player) hops while holding it.
      run(3000, dir, name === "keys S+D" ? 250 : -1);
      const to = at();
      expect(behindSofa(to), `${name}: ${JSON.stringify(to)}`).toBe(false);
      expect(moved(from, to), name).toBeGreaterThan(1);
      world.free();
    }
  });

  it("flush against the back rest (the journey's snag at x ≈ −5.8), a 700 ms hold of ↓ or → walks the chibi > 0.5", () => {
    for (const name of ["Simple ↓", "Simple →"] as const) {
      const { world, run, at } = lobbyWorld(SNAG.x, DECK_TOP + 0.02, SNAG.z);
      run(500, stick(0.71, -0.71)); // pressed into the back rest, as the journey's earlier steps leave it
      const from = at();
      run(700, TOWARD_CAMERA[name]);
      run(600);
      expect(moved(from, at()), name).toBeGreaterThan(0.5);
      world.free();
    }
  });

  it("a jump while pressing into the back rest clears it (the back no longer brakes the take-off)", () => {
    const { world, run, at } = lobbyWorld(SNAG.x, DECK_TOP + 0.02, SNAG.z);
    run(250, TOWARD_CAMERA["keys S+D"]);
    const from = at();
    const peak = run(700, TOWARD_CAMERA["keys S+D"], 0);
    expect(peak).toBeGreaterThan(BACK_TOP);
    expect(moved(from, at())).toBeGreaterThan(0.5);
    world.free();
  });

  it("guards the repro: with the old all-grippy furniture the snagged chibi stays pinned behind the sofa", () => {
    for (const [name, dir] of Object.entries(TOWARD_CAMERA)) {
      const { world, run, at } = tootedBehindSofa(UNIFORM);
      run(3000, dir, name === "keys S+D" ? 250 : -1);
      expect(behindSofa(at()), name).toBe(true);
      world.free();
    }
    const { world, run } = lobbyWorld(SNAG.x, DECK_TOP + 0.02, SNAG.z, UNIFORM);
    run(250, TOWARD_CAMERA["keys S+D"]);
    expect(run(700, TOWARD_CAMERA["keys S+D"], 0)).toBeLessThan(BACK_TOP);
    world.free();
  });
});

describe("furniture tops still grip", () => {
  it("a chibi skidding across the sofa seat stops as short as it did on the old all-grippy sofa", () => {
    const seat = LOBBY_COLLIDERS[0]!;
    const skid = (furniture: readonly GripBox[]) => {
      const { world, b, run, at } = lobbyWorld(seat[0] + 0.2, seat[1] + seat[4] + 0.02, seat[2], furniture);
      run(200);
      const from = at();
      b.setLinvel({ x: 2.5, y: 0, z: 0 }, true);
      run(1500);
      const p = at();
      world.free();
      return { d: moved(from, p), y: p.y };
    };
    const now = skid(LOBBY_FURNITURE_BODIES);
    expect(now.d).toBeLessThan(skid(UNIFORM).d + 0.01);
    expect(Math.abs(now.y - (seat[1] + seat[4]))).toBeLessThan(0.05);
  });

  it("a chibi resting on the coffee table stays put", () => {
    const table = LOBBY_COLLIDERS[4]!;
    const top = table[1] + table[4];
    const { world, run, at } = lobbyWorld(table[0], top + 0.02, table[2]);
    run(300);
    const from = at();
    run(1500);
    expect(moved(from, at())).toBeLessThan(0.02);
    expect(Math.abs(at().y - top)).toBeLessThan(0.05);
    world.free();
  });
});
