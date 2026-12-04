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
import { CoefficientCombineRule, type RapierContext } from "@react-three/rapier";
import { CHIBI_CAPSULE, GRAVITY, GROUND_AWAY, GROUND_RIGHT, JUMP_SPEED, RUN_SPEED } from "./layout";
import { chibiBlastVelocity } from "../../lib/lobbyMath";
import { BASE_DECK, DECK_TIERS, DECK_TOP, deckLayout, LOBBY_COLLIDERS } from "../../kit3d/Island";
import {
  cuboidCollider,
  FURNITURE_GRIP,
  groundGap,
  islandColliders,
  LOBBY_FURNITURE_BODIES,
  LOBBY_FURNITURE_SKINS,
  SKIN_GROUPS,
  SKIN_TOP_GAP,
  SUPPORT_BALL_RADIUS,
  supportGap,
  type IslandCollider,
} from "../../kit3d/islandColliders";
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
const CAPSULE = CHIBI_CAPSULE;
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
/** Master's furniture (before issue #63): every block as grippy as the deck, no skins. */
const UNIFORM = withFurniture(LOBBY_COLLIDERS.map((box) => cuboidCollider(box, FURNITURE_GRIP)));

/** The props this fixture applies to a Rapier collider: every one `IslandBody` hands `<CuboidCollider>`. */
const APPLIED = ["args", "collisionGroups", "friction", "frictionCombineRule", "position"];

/** The island (`colliders`, default: the live lobby's) in Rapier, plus one chibi capsule with its feet at (`x`, `y`, `z`). */
function lobbyWorld(x: number, y: number, z: number, colliders: readonly IslandCollider[] = LIVE) {
  const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = DT;
  const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
  for (const { args, position, friction, frictionCombineRule, collisionGroups } of colliders) {
    const desc = R.ColliderDesc.cuboid(...args)
      .setTranslation(...position)
      .setFriction(friction)
      .setFrictionCombineRule(frictionCombineRule)
      .setCollisionGroups(collisionGroups);
    world.createCollider(desc, ground);
  }
  const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y, z).lockRotations().setLinearDamping(0.3).setCcdEnabled(true));
  world.createCollider(R.ColliderDesc.capsule(CAPSULE[0], CAPSULE[1]).setTranslation(0, FEET, 0).setFriction(0.7).setRestitution(0.1), b);
  /**
   * Runs `ms` of frames: hold `dir` (null: stick idle, knockbacks coast), jumping at `jumpAt` ms. Returns the
   * highest the feet got.
   */
  const run = (ms: number, dir: { x: number; z: number } | null = null, jumpAt = -1, onFrame?: (y: number) => void) => {
    let peak = b.translation().y;
    for (let t = 0; t < ms; t += FRAME_MS) {
      world.step();
      if (jumpAt >= 0 && t <= jumpAt && jumpAt < t + FRAME_MS) {
        const v = b.linvel();
        b.setLinvel({ x: v.x, y: JUMP_SPEED, z: v.z }, true);
      }
      if (dir) b.setLinvel(steerVelocity(b.linvel(), dir, RUN_SPEED, Math.min(1, DT * 9)), true);
      peak = Math.max(peak, b.translation().y);
      onFrame?.(b.translation().y);
    }
    return peak;
  };
  const at = () => ({ ...b.translation() });
  return { world, ground, b, run, at };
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

  it("from every pocket position along the back rest, Simple ↓, Simple → and S+D with hops all walk the chibi out", () => {
    const pinned: string[] = [];
    for (let z = SOFA_Z0; z <= SOFA_Z1; z += 0.2) {
      for (const [name, dir] of Object.entries(TOWARD_CAMERA)) {
        const hops = name === "keys S+D";
        const { world, run, at } = lobbyWorld(BACK_FACE_X - CAPSULE[1] - 0.03, DECK_TOP + 0.02, z);
        run(300, TOWARD_CAMERA["keys S+D"]); // pressed into the back rest
        run(3000, dir, hops ? 250 : -1);
        if (hops && behindSofa(at())) run(3000, dir, 0); // a missed hop: the next one clears
        if (behindSofa(at())) pinned.push(`${name} at z ${z.toFixed(2)}: ${JSON.stringify(at())}`);
        world.free();
      }
    }
    expect(pinned).toEqual([]);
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


const SEAT = LOBBY_COLLIDERS[0]!;
const SEAT_TOP = SEAT[1] + SEAT[4];
const TABLE = LOBBY_COLLIDERS[4]!;
const TABLE_TOP = TABLE[1] + TABLE[4];
/** The tabletop's four straight edges: a point on each and its outward normal. */
const TABLE_EDGES = [
  { name: "+x", x: TABLE[0] + TABLE[3], z: TABLE[2], n: { x: 1, z: 0 } },
  { name: "−x", x: TABLE[0] - TABLE[3], z: TABLE[2], n: { x: -1, z: 0 } },
  { name: "+z", x: TABLE[0], z: TABLE[2] + TABLE[5], n: { x: 0, z: 1 } },
  { name: "−z", x: TABLE[0], z: TABLE[2] - TABLE[5], n: { x: 0, z: -1 } },
] as const;

/** Settles a chibi with its feet on a top at (`x`, `top`, `z`), then jumps straight up with the stick idle. */
const jumpInPlace = (x: number, top: number, z: number, furniture: readonly IslandCollider[]) => {
  const { world, run, at } = lobbyWorld(x, top + 0.02, z, furniture);
  run(400);
  const from = at();
  const peak = run(2500, null, 0);
  const to = at();
  world.free();
  return { from, to, peak };
};

describe("furniture tops still grip", () => {
  it("a chibi skidding across the sofa seat stops as short as it did on master's all-grippy sofa", () => {
    const skid = (furniture: readonly IslandCollider[]) => {
      const { world, b, run, at } = lobbyWorld(SEAT[0] + 0.2, SEAT_TOP + 0.02, SEAT[2], furniture);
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
    expect(Math.abs(now.y - SEAT_TOP)).toBeLessThan(0.05);
  });

  it("a chibi resting on the coffee table stays put", () => {
    const { world, run, at } = lobbyWorld(TABLE[0], TABLE_TOP + 0.02, TABLE[2]);
    run(300);
    const from = at();
    run(1500);
    expect(moved(from, at())).toBeLessThan(0.02);
    expect(Math.abs(at().y - TABLE_TOP)).toBeLessThan(0.05);
    world.free();
  });

  it("walking across the tabletop, both ways, the chibi's height varies by under 1 mm", () => {
    const legs = [
      { from: { x: TABLE[0], z: TABLE[2] - TABLE[5] + 0.45 }, dir: { x: 0, z: 1 } },
      { from: { x: TABLE[0], z: TABLE[2] + TABLE[5] - 0.45 }, dir: { x: 0, z: -1 } },
      { from: { x: TABLE[0] - TABLE[3] + 0.45, z: TABLE[2] }, dir: { x: 1, z: 0 } },
      { from: { x: TABLE[0] + TABLE[3] - 0.45, z: TABLE[2] }, dir: { x: -1, z: 0 } },
    ];
    for (const { from, dir } of legs) {
      const { world, run, at } = lobbyWorld(from.x, TABLE_TOP + 0.02, from.z);
      run(400);
      let lo = Infinity;
      let hi = -Infinity;
      run(250, dir, -1, (y) => {
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
      });
      expect(hi - lo, JSON.stringify(dir)).toBeLessThan(0.001);
      expect(moved(from, at()), JSON.stringify(dir)).toBeGreaterThan(0.3); // it really walked
      world.free();
    }
  });
});

describe("the coffee table's rim (PR #66 review)", () => {
  it("a straight-up jump from 5 mm inside a tabletop corner lands back in place on the table", () => {
    for (const furniture of [UNIFORM, LIVE]) {
      const { from, to, peak } = jumpInPlace(TABLE[0] + TABLE[3] - 0.005, TABLE_TOP, TABLE[2] + TABLE[5] - 0.005, furniture);
      expect(peak).toBeGreaterThan(TABLE_TOP + 0.5); // it really jumped
      expect(Math.abs(to.y - TABLE_TOP), JSON.stringify(to)).toBeLessThan(0.01);
      expect(moved(from, to)).toBeLessThan(0.01);
    }
  });

  it("a straight-up jump from 5 mm inside each straight tabletop edge lands back in place", () => {
    for (const { name, x, z, n } of TABLE_EDGES) {
      const { from, to } = jumpInPlace(x - n.x * 0.005, TABLE_TOP, z - n.z * 0.005, LIVE);
      expect(Math.abs(to.y - TABLE_TOP), `${name}: ${JSON.stringify(to)}`).toBeLessThan(0.01);
      expect(moved(from, to), name).toBeLessThan(0.01);
    }
  });

  it("a plain toot from 3.5 away holds a chibi standing 1 cm inside each straight edge on the table, as on master", () => {
    for (const furniture of [UNIFORM, LIVE]) {
      for (const { name, x, z, n } of TABLE_EDGES) {
        const { world, b, run, at } = lobbyWorld(x - n.x * 0.01, TABLE_TOP + 0.02, z - n.z * 0.01, furniture);
        run(400);
        b.setLinvel(chibiBlastVelocity(b.linvel(), n.x * 3.5, n.z * 3.5, false)!, true);
        run(2500);
        expect(Math.abs(at().y - TABLE_TOP), `${name}: ${JSON.stringify(at())}`).toBeLessThan(0.01);
        world.free();
      }
    }
  });

  it("a chibi pressed against the table's side slides along it (only the side's skin touches it)", () => {
    const slide = (furniture: readonly IslandCollider[]) => {
      const { world, run, at } = lobbyWorld(TABLE[0] + TABLE[3] + CAPSULE[1] + 0.01, DECK_TOP + 0.02, TABLE[2], furniture);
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

describe("the ground and shadow ray see through the skins (issue #68)", () => {
  /**
   * The issue's repro: from the tabletop's centre, 60% stick toward +x for 38 frames, then let go. The chibi coasts
   * to rest on the rim with its centre just past the edge (x ≈ −0.8905, y ≈ 1.2886, live and master alike), right
   * over the +x side's skin. Returns where it rests and `LobbyChibi`'s ground reading there (`groundGap`, 40 deep).
   */
  const rimRest = (furniture: readonly IslandCollider[]) => {
    const { world, b, run, at } = lobbyWorld(TABLE[0], TABLE_TOP + 0.02, TABLE[2], furniture);
    run(300);
    run(38 * FRAME_MS - 1, { x: 0.6, z: 0 });
    run(1500);
    const p = at();
    const gap = groundGap(world, new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }), b, 40);
    world.free();
    return { p, groundY: gap === null ? null : p.y - gap, grounded: gap !== null && gap < 0.12 };
  };

  it("resting on the rim over the +x skin, the ground ray finds the deck as on master, not the skin's top", () => {
    const master = rimRest(UNIFORM);
    const live = rimRest(LIVE);
    for (const [name, { p }] of [["master", master], ["live", live]] as const) {
      expect(p.x, name).toBeCloseTo(-0.8905, 2);
      expect(p.y, name).toBeCloseTo(1.2886, 2);
    }
    expect(master.groundY).toBeCloseTo(DECK_TOP, 4);
    expect(live.groundY, JSON.stringify(live)).toBeCloseTo(DECK_TOP, 4);
    expect(live.grounded).toBe(master.grounded);
  });

  it("the skins still stop a chibi: one pressed against the table's +x side touches the skin, never the block", () => {
    const { world, ground, b, run } = lobbyWorld(TABLE[0] + TABLE[3] + CAPSULE[1] + 0.05, DECK_TOP + 0.02, TABLE[2]);
    run(600, { x: -1, z: 0 });
    const chibi = b.collider(0);
    const touching = LIVE.map((_, i) => {
      let hit = false;
      world.contactPair(chibi, ground.collider(i), (m) => void (hit ||= m.numContacts() > 0));
      return hit;
    });
    const skinAt = LIVE.indexOf(LOBBY_FURNITURE_SKINS[4 * 4]!); // the table's −x, +x, −z, +z skins: +x is the 2nd
    expect(touching[skinAt + 1]).toBe(true);
    expect(touching[LIVE.indexOf(LOBBY_FURNITURE_BODIES[4]!)]).toBe(false);
    expect(b.translation().x).toBeGreaterThan(TABLE[0] + TABLE[3] + CAPSULE[1]);
    world.free();
  });
});

describe("jumping from the coffee table's rim (PR #70 review)", () => {
  type World = ReturnType<typeof lobbyWorld>;
  /** `runtime.jump`'s "standing on something?" check, out to 0.45: the support ball (live) or the centre ray. */
  const BY_SUPPORT = ({ world, b }: World) => supportGap(world, new R.Ball(SUPPORT_BALL_RADIUS), b, 0.45);
  const BY_RAY = ({ world, b }: World) => groundGap(world, new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }), b, 0.45);

  /**
   * The review's repro on the deck tier `scale`: #68's walk to the +x rim, then jump in place, land, and jump
   * again, both with the stick idle. Presses go through `runtime.jump`'s air budget: standing (`standsOn`) resets
   * it, and in the air one press is allowed. Returns whether each press took off and how high it went.
   */
  const twoJumps = (scale: number, standsOn: (w: World) => number | null) => {
    const w = lobbyWorld(TABLE[0], TABLE_TOP + 0.02, TABLE[2], islandColliders(true, deckLayout(scale), SET_DEFS.lobby.ledge));
    w.run(300);
    w.run(38 * FRAME_MS - 1, { x: 0.6, z: 0 });
    w.run(1500);
    let airJumps = 0;
    const jump = () => {
      if (standsOn(w) !== null) airJumps = 0;
      else if (airJumps >= 1) return false;
      else airJumps += 1;
      const v = w.b.linvel();
      w.b.setLinvel({ x: v.x, y: JUMP_SPEED, z: v.z }, true);
      return true;
    };
    const rest = w.at();
    const presses = [0, 1].map(() => {
      const from = w.at();
      const took = jump();
      const rise = w.run(1500) - from.y;
      return { took, rise, to: w.at() };
    });
    w.world.free();
    return { rest, presses };
  };

  it("on every deck tier, resting on the +x rim, a jump, a landing and a second jump both take off", () => {
    for (const { scale } of DECK_TIERS) {
      const { rest, presses } = twoJumps(scale, BY_SUPPORT);
      expect(rest.x, `tier ${scale}`).toBeCloseTo(-0.8905, 2);
      expect(rest.y, `tier ${scale}`).toBeCloseTo(1.2886, 2);
      presses.forEach(({ took, rise, to }, i) => {
        const label = `tier ${scale} press ${i + 1}: ${JSON.stringify(to)}`;
        expect(took, label).toBe(true);
        expect(rise, label).toBeGreaterThan(0.5);
        expect(Math.abs(to.y - TABLE_TOP), label).toBeLessThan(0.01); // landed back on the rim
      });
    }
  });

  it("guards the repro: judged by the centre ray (f51fca1), the first press spends the air jump and the second does nothing", () => {
    for (const { scale } of DECK_TIERS) {
      const { presses } = twoJumps(scale, BY_RAY);
      expect(presses[0]!.took, `tier ${scale}`).toBe(true);
      expect(presses[1]!.took, `tier ${scale}`).toBe(false);
    }
  });

  it("the support ball finds the tabletop under a chibi on the rim, where the ray reads the deck", () => {
    const { world, b, run, at } = lobbyWorld(TABLE[0], TABLE_TOP + 0.02, TABLE[2]);
    run(300);
    run(38 * FRAME_MS - 1, { x: 0.6, z: 0 });
    run(1500);
    expect(at().x).toBeGreaterThan(TABLE[0] + TABLE[3]); // centre past the edge
    expect(Math.abs(supportGap(world, new R.Ball(SUPPORT_BALL_RADIUS), b, 40)!)).toBeLessThan(0.005);
    const ray = groundGap(world, new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }), b, 40)!;
    expect(at().y - ray).toBeCloseTo(DECK_TOP, 4);
    world.free();
  });

  it("hopping in place against the table's +x side, the chibi never stands on the skin or the block's side", () => {
    const { world, b, run, at } = lobbyWorld(TABLE[0] + TABLE[3] + CAPSULE[1] + 0.05, DECK_TOP + 0.02, TABLE[2]);
    const ball = new R.Ball(SUPPORT_BALL_RADIUS);
    run(400, { x: -1, z: 0 });
    let beside = 0;
    for (let hop = 0; hop < 3; hop++) {
      run(1200, null, 0, (y) => {
        // Beside the side (skin or bare top 5 cm) and clear of the deck: nothing under the feet.
        if (at().x <= TABLE[0] + TABLE[3] || y >= TABLE_TOP - 0.01 || y <= DECK_TOP + 0.12) return;
        beside++;
        const gap = supportGap(world, ball, b, 40)!;
        expect(gap, JSON.stringify(at())).toBeCloseTo(y - DECK_TOP, 2);
      });
    }
    expect(beside).toBeGreaterThan(20); // it really hopped up the side
    world.free();
  });
});

describe("the sofa seat's front edge", () => {
  it("a straight-up jump from 5 mm inside the seat's front edge lands back in place, as on master", () => {
    for (const furniture of [UNIFORM, LIVE]) {
      const { from, to, peak } = jumpInPlace(SEAT[0] + SEAT[3] - 0.005, SEAT_TOP, SEAT[2], furniture);
      expect(peak).toBeGreaterThan(SEAT_TOP + 0.5);
      expect(Math.abs(to.y - SEAT_TOP), JSON.stringify(to)).toBeLessThan(0.01);
      expect(moved(from, to)).toBeLessThan(0.01);
    }
  });
});

describe("walked on the table, then a jump with the stick idle (PR #66 re-check)", () => {
  /**
   * From the tabletop's centre: hold `dir` for `holdMs`, let go for 400 ms, then jump with the stick idle.
   * `still`: the chibi stood at rest on the tabletop at take-off.
   */
  const walkThenJump = (dir: { x: number; z: number }, holdMs: number, furniture: readonly IslandCollider[]) => {
    const { world, b, run, at } = lobbyWorld(TABLE[0], TABLE_TOP + 0.02, TABLE[2], furniture);
    run(300);
    run(holdMs, dir);
    run(400);
    const from = at();
    const v = b.linvel();
    const still = Math.abs(from.y - TABLE_TOP) < 0.005 && Math.hypot(v.x, v.y, v.z) < 0.05;
    run(2500, null, 0);
    const to = at();
    world.free();
    return { from, to, still };
  };

  it("the re-check's repro: S+A for 350 ms to the rim, let go, jump: lands back in place, as on master", () => {
    for (const [name, furniture] of [["master", UNIFORM], ["live", LIVE]] as const) {
      const { from, to, still } = walkThenJump(stick(-0.71, -0.71), 350, furniture);
      expect(still, name).toBe(true);
      expect(Math.abs(to.y - TABLE_TOP), `${name}: ${JSON.stringify(to)}`).toBeLessThan(0.01);
      expect(moved(from, to), name).toBeLessThan(0.01);
    }
  });

  it("a half-stick walk to the opposite rim (W+D at half tilt for 1.4 s), let go, jump: lands back in place", () => {
    for (const [name, furniture] of [["master", UNIFORM], ["live", LIVE]] as const) {
      const { from, to, still } = walkThenJump(stick(0.355, 0.355), 1400, furniture);
      expect(still, name).toBe(true);
      expect(Math.abs(to.y - TABLE_TOP), `${name}: ${JSON.stringify(to)}`).toBeLessThan(0.01);
      expect(moved(from, to), name).toBeLessThan(0.01);
    }
  });

  it("every stick direction, half and full tilt: wherever master's chibi stands still at take-off, the live one lands where it does", () => {
    let checked = 0;
    for (let deg = 0; deg < 360; deg += 22.5) {
      for (const tilt of [0.5, 1]) {
        for (const holdMs of [350, 700, 1400]) {
          const a = (deg * Math.PI) / 180;
          const dir = stick(tilt * Math.cos(a), tilt * Math.sin(a));
          const master = walkThenJump(dir, holdMs, UNIFORM);
          if (!master.still) continue;
          const live = walkThenJump(dir, holdMs, LIVE);
          const label = `${deg}° tilt ${tilt} hold ${holdMs} ms: master ${JSON.stringify(master.to)} live ${JSON.stringify(live.to)}`;
          expect(live.still, label).toBe(true);
          expect(Math.hypot(live.to.x - master.to.x, live.to.y - master.to.y, live.to.z - master.to.z), label).toBeLessThan(0.01);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(40);
  }, 60_000);
});

describe("the gap between the sofa and the coffee table", () => {
  const GAP_X = (SEAT[0] + SEAT[3] + TABLE[0] - TABLE[3]) / 2;

  it("a chibi dropped into the gap reaches the deck, as on master (the skins leave room for the capsule)", () => {
    for (const [name, furniture] of [["master", UNIFORM], ["live", LIVE]] as const) {
      const { world, run, at } = lobbyWorld(GAP_X, TABLE_TOP + 0.3, TABLE[2], furniture);
      run(1500);
      expect(Math.abs(at().y - DECK_TOP), `${name}: ${JSON.stringify(at())}`).toBeLessThan(0.02);
      world.free();
    }
  });
});

describe("walking off the coffee table", () => {
  it("at any angle and tilt, the chibi ends where master's does (no chibi wedged on the skins in the gap to the sofa)", () => {
    const diffs: string[] = [];
    for (let deg = 0; deg < 360; deg += 22.5) {
      for (const tilt of [0.5, 0.75, 1]) {
        for (const holdMs of [900, 1500]) {
          const a = (deg * Math.PI) / 180;
          const ends = [UNIFORM, LIVE].map((furniture) => {
            const { world, run, at } = lobbyWorld(TABLE[0], TABLE_TOP + 0.02, TABLE[2], furniture);
            run(300);
            run(holdMs, stick(tilt * Math.cos(a), tilt * Math.sin(a)));
            run(1500);
            const p = at();
            world.free();
            return p;
          });
          if (Math.abs(ends[0]!.y - ends[1]!.y) > 0.03) diffs.push(`${deg}° tilt ${tilt} hold ${holdMs}: ${JSON.stringify(ends)}`);
        }
      }
    }
    expect(diffs).toEqual([]);
  }, 60_000);
});

describe("the tests step the live collider build (PR #66 review)", () => {
  it("IslandBody renders exactly `islandColliders`, spreading each one's props with nothing added, overridden or transformed", () => {
    const src = readFileSync(fileURLToPath(new URL("./LobbyScene.tsx", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
    const start = src.indexOf("function IslandBody(");
    const code = src
      .slice(start, src.indexOf("\n}\n", start) + 2)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("//"));
    expect(code).toEqual([
      "function IslandBody({ def, deck }: { def: SetDef; deck: DeckLayout }) {",
      'const colliders = useMemo(() => islandColliders(def.id === "lobby", deck, def.ledge), [def, deck]);',
      "return (",
      '<RigidBody type="fixed" colliders={false}>',
      "{colliders.map((c, i) => (",
      "<CuboidCollider key={i} {...c} />",
      "))}",
      "</RigidBody>",
      ");",
      "}",
    ]);
  });

  it("every prop `islandColliders` hands a collider is one this fixture applies", () => {
    for (const c of LIVE) expect(Object.keys(c).sort()).toEqual(APPLIED);
  });

  it("the fixture's Rapier world holds exactly `islandColliders`: each one's size, position, friction and combine rule read back", () => {
    const { world, ground } = lobbyWorld(0, 5, 0);
    expect(ground.numColliders()).toBe(LIVE.length);
    LIVE.forEach((want, i) => {
      const got = ground.collider(i);
      const he = got.halfExtents();
      const t = got.translation();
      const label = `collider ${i}: ${JSON.stringify(want)}`;
      [he.x, he.y, he.z].forEach((v, k) => expect(v, label).toBeCloseTo(want.args[k]!, 5));
      [t.x, t.y, t.z].forEach((v, k) => expect(v, label).toBeCloseTo(want.position[k]!, 5));
      expect(got.friction(), label).toBeCloseTo(want.friction, 6);
      expect(got.frictionCombineRule(), label).toBe(want.frictionCombineRule);
      expect(got.collisionGroups(), label).toBe(want.collisionGroups);
    });
    world.free();
  });

  /** [x, y, z, hx, hy, hz, friction, combine rule, collision groups] of a collider. */
  const tuple = (c: IslandCollider) => [...c.position, ...c.args, c.friction, c.frictionCombineRule, c.collisionGroups];
  const expectTuples = (got: readonly IslandCollider[], want: readonly number[][]) => {
    expect(got).toHaveLength(want.length);
    got.forEach((c, i) => tuple(c).forEach((v, k) => expect(v, `#${i}[${k}]`).toBeCloseTo(want[i]![k]!, 6)));
  };
  const { Average, Min } = CoefficientCombineRule;
  /** Rapier's default groups (all 16, both ways): what master's IslandBody gave every collider. */
  const SOLID = 0xffffffff;

  it("keeps master's deck, posts and cloud ledge (master's IslandBody: friction 0.8 / 0.2, Rapier's default Average and groups)", () => {
    expectTuples(islandColliders(false, BASE_DECK, SET_DEFS.lobby.ledge), [
      [-0.8, -0.96, 1.9, 6.6, 1.2, 7.7, 0.8, Average, SOLID],
      [-7.15, 2.35, 9.35, 0.19, 2.35, 0.19, 0.8, Average, SOLID],
      [-7.15, 2.35, -5.55, 0.19, 2.35, 0.19, 0.8, Average, SOLID],
      [0.4, 2.35, -5.55, 0.19, 2.35, 0.19, 0.8, Average, SOLID],
      [9.1, 0.69, -2.3, 1.85, 0.5, 1.4, 0.2, Average, SOLID],
    ]);
  });

  it("keeps master's furniture blocks, and adds only frictionless skins that stop SKIN_TOP_GAP below each block's top", () => {
    expectTuples(LOBBY_FURNITURE_BODIES, [
      [-4.4, 0.785, 1.5, 0.95, 0.545, 2.3, 0.8, Average, SOLID],
      [-5.08, 1.39, 1.5, 0.3, 0.775, 2.3, 0.8, Average, SOLID],
      [-4.4, 0.96, -0.92, 0.975, 0.525, 0.25, 0.8, Average, SOLID],
      [-4.4, 0.96, 3.92, 0.975, 0.525, 0.25, 0.8, Average, SOLID],
      [-1.75, 0.765, 1.85, 0.85, 0.525, 1.25, 0.8, Average, SOLID],
    ]);
    const lobby = islandColliders(true, BASE_DECK, SET_DEFS.lobby.ledge);
    const plain = islandColliders(false, BASE_DECK, SET_DEFS.lobby.ledge);
    expect(lobby.slice(0, -1)).toEqual([...plain.slice(0, -1), ...LOBBY_FURNITURE_BODIES, ...LOBBY_FURNITURE_SKINS]);
    expect(lobby.at(-1)).toEqual(plain.at(-1));
    expect(LOBBY_FURNITURE_SKINS).toHaveLength(4 * LOBBY_COLLIDERS.length);
    LOBBY_FURNITURE_SKINS.forEach((skin, i) => {
      const [, y, , , hy] = LOBBY_COLLIDERS[Math.floor(i / 4)]!;
      expect(skin.friction).toBe(0);
      expect(skin.frictionCombineRule).toBe(Min);
      expect(skin.collisionGroups).toBe(SKIN_GROUPS);
      expect(skin.position[1] + skin.args[1]).toBeCloseTo(y + hy - SKIN_TOP_GAP, 6);
      expect(skin.position[1] - skin.args[1]).toBeCloseTo(y - hy, 6);
    });
  });

  it("the skins are what free the chibi: combining their grip by Average instead of Min re-pins it", () => {
    const averaged = withFurniture([...LOBBY_FURNITURE_BODIES, ...LOBBY_FURNITURE_SKINS.map((c) => ({ ...c, frictionCombineRule: Average }))]);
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
