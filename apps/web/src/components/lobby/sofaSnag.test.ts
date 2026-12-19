/**
 * A TOOT! knockback could leave a chibi behind the coral sofa, pinned to its back. Steering toward the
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
import { CHIBI_CAPSULE, GRAVITY, GROUND_AWAY, GROUND_RIGHT, JUMP_COOLDOWN_MS, JUMP_SPEED, RUN_SPEED, spendJump } from "./layout";
import { chibiBlastVelocity } from "../../lib/lobbyMath";
import { BASE_DECK, DECK_TIERS, DECK_TOP, deckLayout, LOBBY_COLLIDERS } from "../../kit3d/Island";
import {
  cuboidCollider,
  feetOnTop,
  FURNITURE_GRIP,
  groundGap,
  islandColliders,
  jumpResets,
  LOBBY_FURNITURE_BODIES,
  LOBBY_FURNITURE_SKINS,
  SKIN_GROUPS,
  SKIN_TOP_GAP,
  SOLID_GROUPS,
  SUPPORT_BALL_RADIUS,
  SUPPORT_CONTACT,
  supportGap,
  type IslandCollider,
} from "../../kit3d/islandColliders";
import { clearOf, newClock, SET_DEFS, setFootprints } from "../../kit3d/sets/defs";
import { AutoRun, steerVelocity } from "../../kit3d/sets/choreo";
import { LOBBY_CUE } from "../../kit3d/sets/cue";
import { markerPlan } from "../../kit3d/sets/pads";
import { StageDirector, type DirectedAvatar, type DirectorContext } from "../../kit3d/sets/director";
import { lobbyColliders, onDeck, type DeckLayout } from "../../kit3d/Island";
import { setTier, stageDecks } from "../../kit3d/sets/layoutTier";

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

describe("the jump budget comes back only from real support (PR #70 reviews)", () => {
  type World = ReturnType<typeof lobbyWorld>;
  /** "Standing on something?" for `runtime.jump`'s air budget. */
  type Stands = (w: World) => boolean;
  /** The live check, `LobbyChibi`'s: `jumpResets` (master's centre ray within reach, or the feet on a top). */
  const LIVE_STANDS: Stands = ({ world, b }) => jumpResets(world, new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }), new R.Ball(SUPPORT_BALL_RADIUS), b);
  /** The rim fallback alone (`feetOnTop`): the only part of `LIVE_STANDS` master's ray doesn't already give. */
  const RIM: Stands = ({ world, b }) => feetOnTop(world, new R.Ball(SUPPORT_BALL_RADIUS), b);
  /** 2f3a230's check: the support ball anywhere within 0.45 below the feet, whatever the chibi's speed. */
  const BALL_045: Stands = ({ world, b }) => supportGap(world, new R.Ball(SUPPORT_BALL_RADIUS), b, 0.45) !== null;
  /** Master's check (476c865) on f51fca1's skin-blind centre ray: within 0.45 of the ray's origin. */
  const RAY_045: Stands = ({ world, b }) => groundGap(world, new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }), b, 0.45) !== null;

  /**
   * The capsule itself (not the support ball) within `SUPPORT_CONTACT` of a solid collider below it (deck, block,
   * post, ledge; never a skin): touched down, judged apart from `feetOnTop`.
   */
  const touchedDown = ({ world, b }: World) => {
    const p = b.translation();
    const lift = 0.05;
    const capsule = new R.Capsule(CAPSULE[0], CAPSULE[1]);
    const from = { x: p.x, y: p.y + FEET + lift, z: p.z };
    const solid = (c: { collisionGroups(): number }) => c.collisionGroups() === SOLID_GROUPS;
    const hit = world.castShape(from, { x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: -1, z: 0 }, capsule, 0, lift + SUPPORT_CONTACT, true, undefined, undefined, undefined, b, solid);
    return hit !== null;
  };

  /**
   * Drives `w` in `LobbyChibi`'s order for `ms`: physics step → `onFrame`, which may press jump (`runtime.jump`: the
   * cooldown, then `spendJump` judged by `stands`; a press says whether the chibi took off) → steer toward `dir`
   * (null: stick idle).
   */
  const drive = (
    w: World,
    ms: number,
    dir: { x: number; z: number } | null,
    onFrame: (now: number, press: () => boolean) => void,
    stands: Stands = LIVE_STANDS,
  ) => {
    let lastJump = -Infinity;
    let airJumps = 0;
    for (let now = 0; now < ms; now += FRAME_MS) {
      w.world.step();
      onFrame(now, () => {
        if (now - lastJump < JUMP_COOLDOWN_MS) return false;
        const spent = spendJump(airJumps, stands(w));
        if (spent === null) return false;
        airJumps = spent;
        lastJump = now;
        const v = w.b.linvel();
        w.b.setLinvel({ x: v.x, y: JUMP_SPEED, z: v.z }, true);
        return true;
      });
      if (dir) w.b.setLinvel(steerVelocity(w.b.linvel(), dir, RUN_SPEED, Math.min(1, DT * 9)), true);
    }
  };
  /** Whether `drive`'s frame at `now` holds the moment `at` ms. */
  const frameOf = (now: number, at: number) => now <= at && at < now + FRAME_MS;

  /**
   * Deck tier `scale`'s live island, moved back by its `room` offset so its living room sits on the base
   * tier's spot: the same furniture, posts and skins, in the frame the base-tier numbers below are written in.
   */
  const tierWorld = (scale: number, x: number, y: number, z: number) => {
    const deck = deckLayout(scale);
    const [dx, dz] = deck.room;
    const colliders = islandColliders(true, deck, SET_DEFS.lobby.ledge).map((c) => ({ ...c, position: [c.position[0] - dx, c.position[1], c.position[2] - dz] as [number, number, number] }));
    return lobbyWorld(x, y, z, colliders);
  };
  /** #68's walk on deck tier `scale`: from the tabletop's centre, 60% toward +x for 38 frames, then rest on the rim. */
  const onRim = (scale: number) => {
    const w = tierWorld(scale, TABLE[0], TABLE_TOP + 0.02, TABLE[2]);
    w.run(300);
    w.run(38 * FRAME_MS - 1, { x: 0.6, z: 0 });
    w.run(1500);
    return w;
  };

  /**
   * From the rim on deck tier `scale`, stick idle: jump, land and jump again (presses at 0 and 1,500 ms, 3 s in all).
   * Returns where it rested and, per press, whether it took off, how high it rose and where it was 1.5 s later.
   */
  const twoJumps = (scale: number, stands: Stands) => {
    const w = onRim(scale);
    const rest = w.at();
    const presses: { took: boolean; from: number; peak: number; to: { x: number; y: number; z: number } }[] = [];
    drive(
      w,
      3000,
      null,
      (now, press) => {
        const p = w.at();
        const last = presses.at(-1);
        if (last) {
          last.peak = Math.max(last.peak, p.y);
          last.to = p;
        }
        if (frameOf(now, 0) || frameOf(now, 1500)) presses.push({ took: press(), from: p.y, peak: p.y, to: p });
      },
      stands,
    );
    w.world.free();
    return { rest, presses: presses.map(({ took, from, peak, to }) => ({ took, rise: peak - from, to })) };
  };

  it("on every deck tier, resting on the +x rim, a jump, a landing and a second jump both take off", () => {
    for (const { scale } of DECK_TIERS) {
      const { rest, presses } = twoJumps(scale, LIVE_STANDS);
      expect(rest.x, `tier ${scale}`).toBeCloseTo(-0.8905, 2);
      expect(rest.y, `tier ${scale}`).toBeCloseTo(1.2886, 2);
      expect(presses).toHaveLength(2);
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
      const { presses } = twoJumps(scale, RAY_045);
      expect(presses.map((p) => p.took), `tier ${scale}`).toEqual([true, false]);
    }
  });

  it("the support ball finds the tabletop under a chibi on the rim, where the ray reads the deck, and it stands there", () => {
    const w = onRim(1);
    const { world, b, at } = w;
    expect(at().x).toBeGreaterThan(TABLE[0] + TABLE[3]); // centre past the edge
    expect(Math.abs(supportGap(world, new R.Ball(SUPPORT_BALL_RADIUS), b, 40)!)).toBeLessThan(0.005);
    expect(LIVE_STANDS(w)).toBe(true);
    expect(touchedDown(w)).toBe(true);
    const ray = groundGap(world, new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }), b, 40)!;
    expect(at().y - ray).toBeCloseTo(DECK_TOP, 4);
    world.free();
  });

  /**
   * The review's repro on deck tier `scale`: on the deck against the middle of the table's +x side, 30% stick toward
   * −x, presses at 0, 600 and 1,567 ms. Returns whether each took off, and where the third came.
   */
  const reviewRepro = (scale: number, stands: Stands) => {
    const w = tierWorld(scale, TABLE[0] + TABLE[3] + CAPSULE[1] + 0.01, DECK_TOP + 0.02, TABLE[2]);
    w.run(300);
    const took: boolean[] = [];
    let third = { x: 0, gap: null as number | null };
    drive(
      w,
      2500,
      { x: -0.3, z: 0 },
      (now, press) => {
        if (![0, 600, 1567].some((at) => frameOf(now, at))) return;
        if (took.length === 2) third = { x: w.at().x, gap: supportGap(w.world, new R.Ball(SUPPORT_BALL_RADIUS), w.b, 40) };
        took.push(press());
      },
      stands,
    );
    w.world.free();
    return { took, third };
  };

  it("the review's repro: from against the table's +x side at 30% toward −x, presses at 0, 600 and 1,567 ms: the third is refused on every tier", () => {
    for (const { scale } of DECK_TIERS) {
      const { took, third } = reviewRepro(scale, LIVE_STANDS);
      const label = `tier ${scale}: ${JSON.stringify({ took, third })}`;
      expect(took, label).toEqual([true, true, false]);
      // Where the third press comes: past the far (−x) edge, still in the air well above the rim it falls toward.
      expect(third.x, label).toBeLessThan(TABLE[0] - TABLE[3] - 0.05);
      expect(third.gap!, label).toBeGreaterThan(0.3);
    }
  });

  it("guards the repro: 2f3a230's 0.45 support ball takes that third press on every tier", () => {
    for (const { scale } of DECK_TIERS) expect(reviewRepro(scale, BALL_045).took, `tier ${scale}`).toEqual([true, true, true]);
  });

  /**
   * From the rim on deck tier `scale`, stick idle, a press every `periodMs` (one frame: mashing) for 8 s, judged
   * by `stands`. Returns the most jumps taken between two touchdowns (`touchedDown`, or master's own reset: the
   * centre ray within reach of the deck, a tap just before landing there), and the jumps taken in all.
   */
  const tapsFromRim = (scale: number, periodMs: number, stands: Stands) => {
    const w = onRim(scale);
    let since = 0;
    let worst = 0;
    let total = 0;
    let next = 0;
    drive(
      w,
      8000,
      null,
      (now, press) => {
        if (touchedDown(w) || RAY_045(w)) since = 0;
        if (now + 1e-6 < next) return;
        next += periodMs;
        if (!press()) return;
        total++;
        worst = Math.max(worst, ++since);
      },
      stands,
    );
    w.world.free();
    return { worst, total };
  };
  const TAP_PERIODS = [FRAME_MS, ...Array.from({ length: 13 }, (_, i) => 400 + 50 * i)];

  it("stick idle on the rim, mashing or tapping every 400–1,000 ms: never more than a jump and the double jump between touchdowns", () => {
    for (const { scale } of DECK_TIERS) {
      for (const period of TAP_PERIODS) {
        const { worst, total } = tapsFromRim(scale, period, LIVE_STANDS);
        const label = `tier ${scale} every ${Math.round(period)} ms: ${JSON.stringify({ worst, total })}`;
        expect(worst, label).toBeLessThanOrEqual(2);
        expect(total, label).toBeGreaterThanOrEqual(5); // each landing gives the jump back: it keeps hopping
      }
    }
  }, 60_000);

  it("guards the repro: with 2f3a230's 0.45 support ball, mashing from the rim keeps 10 or more jumps going without touching down", () => {
    for (const { scale } of DECK_TIERS) {
      const { worst } = tapsFromRim(scale, FRAME_MS, BALL_045);
      expect(worst, `tier ${scale}`).toBeGreaterThanOrEqual(10);
    }
  });

  /**
   * Furniture sides a chibi can stand against on the deck: name, the block, horizontal axis, outward sign, and
   * where along the side (the other axis; the seat's front faces the table there only across a 0.85 gap).
   */
  const SIDES = [
    ["table +x", TABLE, 0, 1, TABLE[2]],
    ["table −x", TABLE, 0, -1, TABLE[2]],
    ["table +z", TABLE, 2, 1, TABLE[0]],
    ["table −z", TABLE, 2, -1, TABLE[0]],
    ["seat front +x", SEAT, 0, 1, TABLE[2] - TABLE[5] - CAPSULE[1] - 0.2],
    ["sofa back −x", BACK, 0, -1, SNAG.z],
  ] as const;

  it("steering into each furniture side and mashing jump through the whole arc: the rim fallback never fires off a touchdown, no climbing", () => {
    for (const [name, box, k, sign, along] of SIDES) {
      for (const { scale } of DECK_TIERS) {
        const face = box[k]! + sign * box[k + 3]!;
        const out = face + sign * (CAPSULE[1] + 0.05);
        const w = tierWorld(scale, k === 0 ? out : along, DECK_TOP + 0.02, k === 2 ? out : along);
        const into = k === 0 ? { x: -sign, z: 0 } : { x: 0, z: -sign };
        const top = box[1] + box[4];
        w.run(400, into); // pressed against the side
        let since = 0;
        let worst = 0;
        let resets = 0;
        let besideHigh = 0;
        const wrong: string[] = [];
        drive(w, 3000, into, (_, press) => {
          const p = w.at();
          const down = touchedDown(w);
          // Master's own reset (the centre ray within reach of the deck or a top) counts as ground, as on master.
          if (down || RAY_045(w)) since = 0;
          // Beside the side (not over the block), clear of everything, feet at or above the skin's top: where a
          // wall-climb would get its jump back.
          const beside = sign * ((k === 0 ? p.x : p.z) - face) > 0;
          if (beside && !down && p.y >= top - SKIN_TOP_GAP) besideHigh++;
          // The rim fallback never fires off a real touchdown: nothing climbs the side on it.
          if (RIM(w) && !down) wrong.push(JSON.stringify({ p, vy: w.b.linvel().y }));
          const standing = LIVE_STANDS(w);
          if (!press()) return;
          if (standing) resets++;
          worst = Math.max(worst, ++since);
        });
        const label = `${name} tier ${scale}`;
        expect(wrong, `${label}: stands with nothing under it`).toEqual([]);
        expect(worst, label).toBeLessThanOrEqual(2);
        expect(besideHigh, `${label}: it really jumped up past the side`).toBeGreaterThanOrEqual(3);
        expect(resets, `${label}: the deck gives the jump back`).toBeGreaterThan(0);
        w.world.free();
      }
    }
  }, 60_000);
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
    expect(src).toContain("<LobbyIslandBody");
    expect(src).toContain("lobbyIslandColliders(deck, def.ledge)");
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

describe("a deck-tier change never traps a standing chibi (#99 fix rounds 1-2)", () => {
  /**
   * A guest joining mid-lobby grows the deck a tier. The round-1 review's repro: when the living room slid with the
   * deck's back-left edge, feet at (−6.4, 2.2) behind the base sofa settled inside the 1.12 tier's sofa back
   * and an idle chibi at (−6.15, 2.376) was shoved up onto the seat (y 1.33). Since round 2 the living room keeps
   * the tier the lobby loaded with until the next set swap (`setTier`), so nothing moves under the crowd.
   *
   * Each spot: a chibi standing on the old tier's open deck, in the grown deck's Rapier world, while `StageDirector`
   * applies the lobby cue on the old tier and then on the new one (what `LobbyScene` does when the roster grows).
   */
  const TIER_STEPS = [
    [1, 1.12],
    [1.12, 1.24],
  ] as const;

  /** The lobby's live deck after growing from `from`'s tier to `scale`, as `LobbyScene` lays it out. */
  const grown = (from: DeckLayout, scale: number) => stageDecks(setTier(setTier(null, "lobby", from.scale), "lobby", scale), scale).deck;

  /** Every spot (0.4 grid) around the grown deck's living room where a chibi could stand on the old tier. */
  function standingSpots(from: DeckLayout, to: DeckLayout): Array<[number, number]> {
    const boxes = lobbyColliders(to);
    const x0 = Math.min(...boxes.map((b) => b[0] - b[3])) - 0.6;
    const x1 = Math.max(...boxes.map((b) => b[0] + b[3])) + 0.6;
    const z0 = Math.min(...boxes.map((b) => b[2] - b[5])) - 0.6;
    const z1 = Math.max(...boxes.map((b) => b[2] + b[5])) + 0.6;
    const out: Array<[number, number]> = [];
    for (let x = x0; x <= x1; x += 0.4)
      for (let z = z0; z <= z1; z += 0.4) if (onDeck(x, z, CAPSULE[1], from.bounds) && clearOf(from.furniture, x, z, CAPSULE[1] + 0.02)) out.push([+x.toFixed(2), +z.toFixed(2)]);
    return out;
  }

  /** `body` as the director drives it. */
  const directed = (body: ReturnType<typeof lobbyWorld>["b"]): DirectedAvatar => ({
    body: () => body,
    autoRun: new AutoRun(),
    held: false,
    hold() {},
    bubble() {},
    kick() {},
    fling() {},
  });

  /** Grows the lobby from `from` to `to` under a chibi standing at (x, z); returns its world, settled 600 ms. */
  function grow(from: DeckLayout, to: DeckLayout, x: number, z: number) {
    const w = lobbyWorld(x, DECK_TOP, z, islandColliders(true, to, SET_DEFS.lobby.ledge));
    const registry = new Map([["me", directed(w.b)]]);
    const director = new StageDirector();
    const ctxOn = (deck: DeckLayout): DirectorContext => ({
      registry,
      clock: newClock(),
      stage: () => ({ def: SET_DEFS.lobby, footprints: setFootprints(SET_DEFS.lobby, null, deck), deck }),
      plan: markerPlan([], SET_DEFS.lobby.textSpot, deck),
      respawn: () => ({ x: 2, y: 6, z: 2 }),
      addFx: () => {},
      sfx: () => {},
      debug: {},
      radius: CAPSULE[1],
      now: 0,
    });
    director.apply(LOBBY_CUE, ctxOn(from));
    director.apply(LOBBY_CUE, ctxOn(to));
    w.run(600);
    return w;
  }

  /** Whether the chibi's feet stand inside a furniture block (below its top, within its x/z span). */
  const inside = (to: DeckLayout, p: { x: number; y: number; z: number }) =>
    lobbyColliders(to).some(([bx, by, bz, hx, hy, hz]) => Math.abs(p.x - bx) < hx && Math.abs(p.z - bz) < hz && p.y < by + hy - 0.05);

  it("every chibi standing on the old deck still stands on the deck, outside the furniture, after the tier change", () => {
    for (const [a, b] of TIER_STEPS) {
      const from = deckLayout(a);
      const to = grown(from, b);
      const spots = standingSpots(from, to);
      expect(spots.length, `${a} → ${b}`).toBeGreaterThan(20);
      const bad: string[] = [];
      for (const [x, z] of spots) {
        const { world, at } = grow(from, to, x, z);
        const p = at();
        if (inside(to, p) || Math.abs(p.y - DECK_TOP) > 0.05) bad.push(`(${x}, ${z}) → (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`);
        world.free();
      }
      expect(bad, `${a} → ${b}: ${bad.length} of ${spots.length}: ${bad.slice(0, 4).join("; ")}`).toEqual([]);
    }
  });

  it("and from every one of those spots the chibi walks away: steering (with hops) for 3 s moves it over a unit", () => {
    for (const [a, b] of TIER_STEPS) {
      const from = deckLayout(a);
      const to = grown(from, b);
      const stuck: string[] = [];
      for (const [x, z] of standingSpots(from, to)) {
        let best = 0;
        for (const dir of [stick(0, -1), stick(1, 0), stick(0, 1), stick(-1, 0)]) {
          const { world, run, at } = grow(from, to, x, z);
          const start = at();
          for (let k = 0; k < 6; k++) run(500, dir, 100);
          best = Math.max(best, moved(start, at()));
          world.free();
          if (best > 1) break;
        }
        if (best <= 1) stuck.push(`(${x}, ${z}) moved ${best.toFixed(2)}`);
      }
      expect(stuck, `${a} → ${b}: ${stuck.slice(0, 4).join("; ")}`).toEqual([]);
    }
  }, 60_000);

  it("the review's idle chibi at (−6.15, 2.376) stays on the deck (not shoved onto the seat at y 1.33)", () => {
    const { world, at } = grow(BASE_DECK, grown(BASE_DECK, 1.12), -6.15, 2.376);
    expect(at().y).toBeCloseTo(DECK_TOP, 1);
    world.free();
  });
});

import * as THREE from "three";
import { lobbyIslandColliders, SLOPE_FRICTION } from "../../kit3d/lobbyIslandColliders";

describe("D-32 physical routes", () => {
  function route(x: number, z: number, y = DECK_TOP + 0.03) {
    const shapes = lobbyIslandColliders(BASE_DECK, SET_DEFS.lobby.ledge);
    const body = lobbyWorld(x, y, z, shapes.boxes);
    for (const { args, position } of shapes.discs)
      body.world.createCollider(
        R.ColliderDesc.cylinder(...args)
          .setTranslation(...position)
          .setFriction(0.8),
        body.ground,
      );
    for (const { args, position, rotation } of shapes.slopes) {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation));
      body.world.createCollider(
        R.ColliderDesc.cuboid(...args)
          .setTranslation(...position)
          .setRotation(q)
          .setFriction(SLOPE_FRICTION),
        body.ground,
      );
    }
    return body;
  }
  it("stays put when idle on the middle of the stairs", () => {
    const { world, run, at } = route(0.8, -0.78, DECK_TOP + 0.75);
    try {
      const start = at();
      run(1000, null);
      const drift = moved(start, at());
      console.info("Mid-stair idle drift over 1000 ms:", drift);
      expect(drift).toBeLessThan(0.05);
    } finally {
      world.free();
    }
  });

  it("stops after releasing Down from the veranda", () => {
    const { world, run, at } = route(-1.41, -1.24, DECK_TOP + 1.35);
    try {
      run(250, { x: Math.SQRT1_2, z: Math.SQRT1_2 });
      run(450, null);
      const start = at();
      run(700, null);
      const drift = moved(start, at());
      console.info("Release drift over 700 ms:", drift);
      expect(drift).toBeLessThan(0.2);
    } finally {
      world.free();
    }
  });

  it("walks all six stairs without jumping", () => {
    const { world, run, at } = route(2.55, -0.78);
    try {
      run(3000, { x: -1, z: 0 });
      expect(at().x).toBeLessThan(-0.9);
      expect(at().y).toBeCloseTo(DECK_TOP + 1.35, 1);
    } finally {
      world.free();
    }
  });
  it("crosses the arched bridge onto the launch pier", () => {
    const { world, run, at } = route(2, -2);
    try {
      run(800, { x: Math.SQRT1_2, z: -Math.SQRT1_2 });
      expect(at().x).toBeGreaterThan(3.35);
      expect(at().y).toBeGreaterThan(DECK_TOP - 0.04);
    } finally {
      world.free();
    }
  });
  for (const z of [-3.1, 1.5])
    it("slides behind lounge furniture at " + z, () => {
      const { world, run, at } = route(-5.99, z, DECK_TOP + 1.4);
      try {
        run(380, { x: 0.28, z: 0.95 });
        expect(at().z).toBeGreaterThan(z + 0.7);
      } finally {
        world.free();
      }
    });
});
