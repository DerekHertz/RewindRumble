/**
 * Issue #63: a TOOT! knockback could leave a chibi behind the coral sofa, pinned to its back. Steering toward the
 * camera (the Simple pad's ↓ and →, the keys S+D) all push into the back, and the back's friction ate both the
 * sideways slide and the jump, so the chibi moved 0.00–0.01 whatever the player pressed.
 *
 * Steps the real Rapier engine (the build `@react-three/rapier` loads) with the scene's capsule and the island's
 * colliders exactly as `IslandBody` renders them (`islandColliders`: every prop it hands `<CuboidCollider>`), and
 * drives the chibi in `LobbyChibi`'s per-frame order: physics step → steer toward the stick (and a jump the same
 * way `runtime.jump` does).
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { RapierContext } from "@react-three/rapier";
import { GRAVITY, GROUND_AWAY, GROUND_RIGHT, JUMP_SPEED, RUN_SPEED } from "./layout";
import { chibiBlastVelocity } from "../../lib/lobbyMath";
import { BASE_DECK, DECK_TOP, LOBBY_COLLIDERS } from "../../kit3d/Island";
import { cuboidCollider, FURNITURE_GRIP, islandColliders, LOBBY_FURNITURE_BODIES, type IslandCollider } from "../../kit3d/islandColliders";
import { SET_DEFS } from "../../kit3d/sets/defs";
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

/** The island's colliders as the live lobby's `IslandBody` renders them. */
const LIVE = islandColliders(true, BASE_DECK, SET_DEFS.lobby.ledge);
/** The same island with its furniture swapped for `furniture`. */
const withFurniture = (furniture: readonly IslandCollider[]) => [...islandColliders(false, BASE_DECK, SET_DEFS.lobby.ledge), ...furniture];
/** Today's furniture build before issue #63: every face as grippy as the deck. */
const UNIFORM = withFurniture(LOBBY_COLLIDERS.map((box) => cuboidCollider(box, FURNITURE_GRIP)));

/** The props this fixture applies to a Rapier collider: every one `IslandBody` hands `<CuboidCollider>`. */
const APPLIED = ["args", "friction", "frictionCombineRule", "position"];

/** The island (`colliders`, default: the live lobby's) in Rapier, plus one chibi capsule with its feet at (`x`, `y`, `z`). */
function lobbyWorld(x: number, y: number, z: number, colliders: readonly IslandCollider[] = LIVE) {
  const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = DT;
  const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
  for (const { args, position, friction, frictionCombineRule } of colliders) {
    const desc = R.ColliderDesc.cuboid(...args).setTranslation(...position).setFriction(friction).setFrictionCombineRule(frictionCombineRule);
    world.createCollider(desc, ground);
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
function tootedBehindSofa(furniture: readonly IslandCollider[] = LIVE) {
  const w = lobbyWorld(BACK[0], BACK_TOP + 0.02, SNAG.z, furniture);
  w.run(300);
  const v = w.b.linvel();
  w.b.setLinvel(chibiBlastVelocity(v, -2.7, 0, false)!, true);
  w.run(2500);
  return w;
}

describe("issue #63: a toot knocks a chibi behind the sofa", () => {
  it("the seeded toot lands the chibi on the deck in the gap behind the sofa", () => {
    for (const furniture of [UNIFORM, LIVE]) {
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

  it("an S+D hop at any moment of the hold clears the back rest, or the next hop does", () => {
    let missed = 0;
    for (let hop = 50; hop <= 1500; hop += 50) {
      const { world, run, at } = tootedBehindSofa();
      run(3000, TOWARD_CAMERA["keys S+D"], hop);
      if (behindSofa(at())) {
        missed++;
        run(3000, TOWARD_CAMERA["keys S+D"], 0);
        expect(behindSofa(at()), `second hop after a miss at ${hop} ms`).toBe(false);
      }
      world.free();
    }
    // Hopping into a wall about as tall as the jump is marginal even with frictionless furniture: a rare early
    // hop falls short. What #63 fixed is that no hop ever cleared it.
    expect(missed).toBeLessThanOrEqual(2);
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
    const skid = (furniture: readonly IslandCollider[]) => {
      const { world, b, run, at } = lobbyWorld(seat[0] + 0.2, seat[1] + seat[4] + 0.02, seat[2], furniture);
      run(200);
      const from = at();
      b.setLinvel({ x: 2.5, y: 0, z: 0 }, true);
      run(1500);
      const p = at();
      world.free();
      return { d: moved(from, p), y: p.y };
    };
    const now = skid(LIVE);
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

describe("the coffee table's rim (PR #66 review)", () => {
  const table = LOBBY_COLLIDERS[4]!;
  const top = table[1] + table[4];
  /** The tabletop's +x edge and +z edge (the corner the review's repro used: x −0.905, z 3.095 is 5 mm inside both). */
  const edgeX = table[0] + table[3];
  const edgeZ = table[2] + table[5];

  /** Settles a chibi with its feet on the tabletop at (`x`, `z`), then jumps straight up with the stick idle. */
  const jumpInPlace = (x: number, z: number, furniture: readonly IslandCollider[]) => {
    const { world, run, at } = lobbyWorld(x, top + 0.02, z, furniture);
    run(400);
    const from = at();
    const peak = run(2500, null, 0);
    const to = at();
    world.free();
    return { from, to, peak };
  };

  it("a straight-up jump from 5 mm inside a tabletop corner lands back in place on the table", () => {
    for (const furniture of [UNIFORM, LIVE]) {
      const { from, to, peak } = jumpInPlace(edgeX - 0.005, edgeZ - 0.005, furniture);
      expect(peak).toBeGreaterThan(top + 0.5); // it really jumped
      expect(Math.abs(to.y - top), JSON.stringify(to)).toBeLessThan(0.01);
      expect(moved(from, to)).toBeLessThan(0.01);
    }
  });

  it("a straight-up jump from 5 mm inside a straight tabletop edge lands back in place", () => {
    for (const [x, z] of [[edgeX - 0.005, table[2]], [table[0], edgeZ - 0.005]] as const) {
      const { from, to } = jumpInPlace(x, z, LIVE);
      expect(Math.abs(to.y - top), JSON.stringify(to)).toBeLessThan(0.01);
      expect(moved(from, to)).toBeLessThan(0.01);
    }
  });

  it("the grippy cap stands only millimetres proud of the old tabletop (no step at the rim to tip a chibi off)", () => {
    const stand = (furniture: readonly IslandCollider[]) => jumpInPlace(table[0], table[2], furniture).from.y;
    expect(Math.abs(stand(LIVE) - stand(UNIFORM))).toBeLessThan(0.005);
  });

  it("a plain toot from 3.5 away holds a chibi standing 1 cm inside the edge on the table, as the old collider did", () => {
    for (const furniture of [UNIFORM, LIVE]) {
      const { world, b, run, at } = lobbyWorld(edgeX - 0.01, top + 0.02, table[2], furniture);
      run(400);
      b.setLinvel(chibiBlastVelocity(b.linvel(), 3.5, 0, false)!, true);
      run(2500);
      expect(Math.abs(at().y - top), JSON.stringify(at())).toBeLessThan(0.01);
      world.free();
    }
  });

  it("a chibi pressed against the table's side slides along it (the grippy top never reaches the side)", () => {
    const slide = (furniture: readonly IslandCollider[]) => {
      const { world, run, at } = lobbyWorld(edgeX + CAPSULE[1] + 0.01, DECK_TOP + 0.02, table[2], furniture);
      run(400, { x: -1, z: 0 });
      const from = at();
      run(700, { x: -Math.SQRT1_2, z: Math.SQRT1_2 });
      const d = moved(from, at());
      world.free();
      return d;
    };
    expect(slide(UNIFORM)).toBeLessThan(0.05);
    expect(slide(LIVE)).toBeGreaterThan(1);
  });
});

describe("the tests step the live collider build (PR #66 review)", () => {
  it("IslandBody renders exactly `islandColliders`, spreading each one's props with nothing added or overridden", () => {
    const src = readFileSync(fileURLToPath(new URL("./LobbyScene.tsx", import.meta.url)), "utf8");
    const body = src.slice(src.indexOf("function IslandBody("), src.indexOf("\n}\n", src.indexOf("function IslandBody(")));
    expect(body).toContain('islandColliders(def.id === "lobby", deck, def.ledge)');
    const colliders = body.match(/<\w*Collider\b[^>]*>/g) ?? [];
    expect(colliders).toEqual(["<CuboidCollider key={i} {...c} />"]);
  });

  it("every prop `islandColliders` hands a collider is one this fixture applies", () => {
    for (const c of LIVE) expect(Object.keys(c).sort()).toEqual(APPLIED);
  });

  it("the furniture's sides are what free the chibi: combining their grip by Average instead of Min re-pins it", () => {
    const { Average, Min } = R.CoefficientCombineRule;
    expect(LOBBY_FURNITURE_BODIES.filter((c) => c.frictionCombineRule === Min)).toHaveLength(LOBBY_COLLIDERS.length);
    const averaged = withFurniture(LOBBY_FURNITURE_BODIES.map((c) => ({ ...c, frictionCombineRule: Average })));
    const walk = (colliders: readonly IslandCollider[]) => {
      const { world, run, at } = lobbyWorld(SNAG.x, DECK_TOP + 0.02, SNAG.z, colliders);
      run(500, stick(0.71, -0.71));
      const from = at();
      run(700, TOWARD_CAMERA["Simple ↓"]);
      run(600);
      const d = moved(from, at());
      world.free();
      return d;
    };
    expect(walk(LIVE)).toBeGreaterThan(0.5);
    expect(walk(averaged)).toBeLessThan(0.5);
  });
});
