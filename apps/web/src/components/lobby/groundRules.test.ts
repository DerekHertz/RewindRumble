/**
 * The grounded flag and the jump budget keep master's (476c865) centre-ray rules wherever that ray finds a
 * top within reach, and fall back to the feet touching a top only where it finds none (the coffee table's rim).
 * 0468a7a replaced both with a speed-gated contact check, which lost the cloud's launch and landing squash after a
 * running double jump and dropped a jump tap on the first touchdown after a double jump.
 *
 * Steps the real Rapier engine with the scene's capsule and drives it in `LobbyChibi`'s order: kinematic poses →
 * physics step (with the scale pan's landing bounce) → `runtime.jump` presses → the frame (gravity scale, ground
 * ray, grounded, steering, cloud bounce, landing squash). Nothing injects velocities but `LobbyChibi`'s own code.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import * as THREE from "three";
import type { RapierContext } from "@react-three/rapier";
import {
  CHIBI_CAPSULE,
  CLOUD_BOUNCE,
  GRAVITY,
  JUMP_COOLDOWN_MS,
  JUMP_SPEED,
  RUN_SPEED,
  SLAB_POSE,
  SLAB_TOP_OFFSET,
  slabColliders,
  onCloudTop,
  spendJump,
  type Ledge,
} from "./layout";
import { fallGravityScale, FALL_SUPPORT_Y } from "../../lib/lobbyMath";
import { BASE_COLLIDERS, DECK_TIERS, DECK_TOP, deckLayout, LOBBY_COLLIDERS } from "../../kit3d/Island";
import {
  GROUND_RAY_GROUPS,
  groundGap,
  islandColliders,
  isGrounded,
  JUMP_RESET_REACH,
  jumpResets,
  rayGrounded,
  rayInReach,
  SUPPORT_BALL_RADIUS,
  supportGap,
  type IslandCollider,
} from "../../kit3d/islandColliders";
import { newClock, PAN_BOUNCE, panColliders, PODIUM, SET_DEFS } from "../../kit3d/sets/defs";
import { LOBBY_CUE } from "../../kit3d/sets/cue";
import { steerVelocity } from "../../kit3d/sets/choreo";
import { LOOSE_PROPS } from "../../kit3d/props";
import { slabBob } from "../../kit3d/QrSlab";
import { cityMatrix, linkDna, planCity } from "../../kit3d/qrCity";
import { inspectBody } from "./LobbyScene";

type Rapier = RapierContext["rapier"];
type World = InstanceType<Rapier["World"]>;
type Body = ReturnType<World["createRigidBody"]>;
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
const LEDGE = SET_DEFS.lobby.ledge;

/** `LobbyChibi`'s grounded flag (given the frame's 40-deep `groundGap`) and `runtime.jump`'s budget reset. */
interface Rule {
  grounded(c: Chibi, gap: number | null): boolean;
  resets(c: Chibi): boolean;
}
/** The live rules: `isGrounded` and `jumpResets`. */
const LIVE: Rule = {
  grounded: (c, gap) => isGrounded(c.world, c.ball, c.b, gap),
  resets: (c) => jumpResets(c.world, c.ray, c.ball, c.b),
};
/** Master's (476c865) rules, on the skin-blind ray: grounded within 0.12, budget back within the 0.45 cast. */
const MASTER: Rule = {
  grounded: (_, gap) => gap !== null && gap < 0.12,
  resets: (c) => groundGap(c.world, c.ray, c.b, 0.45) !== null,
};
/** 0468a7a's `standsOn` for both: the support ball within 1 cm and |vy| ≤ 0.5. */
const SPEED_GATED: Rule = {
  grounded: (c) => SPEED_GATED.resets(c),
  resets: (c) => Math.abs(c.b.linvel().y) <= 0.5 && supportGap(c.world, c.ball, c.b, 0.01) !== null,
};

/** A world with one fixed body holding `cuboids` (the island's props as `IslandBody` renders them). */
function fixedWorld(cuboids: readonly IslandCollider[]) {
  const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = DT;
  const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
  for (const { args, position, friction, frictionCombineRule, collisionGroups } of cuboids) {
    const desc = R.ColliderDesc.cuboid(...args).setTranslation(...position).setFriction(friction).setFrictionCombineRule(frictionCombineRule).setCollisionGroups(collisionGroups);
    world.createCollider(desc, ground);
  }
  return world;
}
const lobbyWorld = (scale = 1) => fixedWorld(islandColliders(true, deckLayout(scale), LEDGE));

type Chibi = ReturnType<typeof addChibi>;

/**
 * The scene's chibi (feet at `x`, `y`, `z`) in `world`, run by `rule`, on a stage with `ledge`. `before(now)`
 * poses kinematic bodies before each step; `after(queue)` drains the step's collision events.
 */
function addChibi(
  world: World,
  [x, y, z]: readonly [number, number, number],
  rule: Rule,
  opts: { before?: (now: number) => void; after?: (q: InstanceType<Rapier["EventQueue"]>, b: Body, now: number) => void } = {},
) {
  const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y, z).lockRotations().setLinearDamping(0.3).setCcdEnabled(true));
  world.createCollider(R.ColliderDesc.capsule(CAPSULE[0], CAPSULE[1]).setTranslation(0, FEET, 0).setFriction(0.7).setRestitution(0.1), b);
  const queue = new R.EventQueue(true);
  const c = {
    world,
    b,
    ray: new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }),
    ball: new R.Ball(SUPPORT_BALL_RADIUS),
    now: 0,
    /** Cloud launches (upward speed) and landing squashes (the fall speed they read), with the frame time. */
    launches: [] as { now: number; vy: number }[],
    squashes: [] as { now: number; prevVy: number }[],
    /** Every frame's centre-ray reading and grounded flag. */
    frames: [] as { now: number; gap: number | null; grounded: boolean }[],
    at: () => ({ ...b.translation() }),
    /**
     * One frame: pose → step → presses (`press`: `runtime.jump`, returns whether it took off) → `LobbyChibi`'s
     * frame, steering toward `stick` (null: idle).
     */
    tick(stick: { x: number; z: number } | null = null, press: (jump: () => boolean) => void = () => {}) {
      opts.before?.(c.now);
      world.step(queue);
      opts.after?.(queue, b, c.now);
      press(jump);
      frame(stick);
      c.now += FRAME_MS;
    },
  };
  // `LobbyChibi`'s refs.
  let lastJump = -1e9;
  let airJumps = 0;
  let prevVy = 0;
  let launchUntil = 0;
  let cloudBounces = 0;
  /** `runtime.jump`. */
  const jump = () => {
    if (c.now - lastJump < JUMP_COOLDOWN_MS) return false;
    const spent = spendJump(airJumps, rule.resets(c));
    if (spent === null) return false;
    airJumps = spent;
    lastJump = c.now;
    const v = b.linvel();
    b.setLinvel({ x: v.x, y: JUMP_SPEED, z: v.z }, true);
    return true;
  };
  /** `LobbyChibi`'s `useFrame`, less the parachute, POOF, auto-run and jump pad (none of these tests reach them). */
  const frame = (stick: { x: number; z: number } | null) => {
    const now = c.now;
    const p = b.translation();
    const v = b.linvel();
    b.setGravityScale(fallGravityScale(p.y, v.y), true);
    const gap = groundGap(world, c.ray, b, 40);
    const grounded = rule.grounded(c, gap);
    c.frames.push({ now, gap, grounded });
    if (stick && Math.hypot(stick.x, stick.z) > 0.05 && p.y >= FALL_SUPPORT_Y && now >= launchUntil) {
      b.setLinvel(steerVelocity(b.linvel(), stick, RUN_SPEED, Math.min(1, DT * 9)), true);
    }
    if (grounded && !onCloudTop(p, LEDGE)) cloudBounces = 0;
    if (grounded && now >= launchUntil && onCloudTop(p, LEDGE) && prevVy < -2.5) {
      const vy = CLOUD_BOUNCE * Math.pow(0.55, cloudBounces++);
      if (vy > 3.5) {
        b.setLinvel({ x: v.x * 0.12, y: vy, z: v.z * 0.12 }, true);
        launchUntil = now + 90;
        airJumps = 0;
        c.launches.push({ now, vy });
      }
    }
    if (grounded && prevVy < -6) c.squashes.push({ now, prevVy });
    prevVy = v.y;
  };
  return c;
}

/** The capsule itself within 1 cm of a solid collider below it (never a skin): a real touchdown. */
function touchedDown(c: Chibi) {
  const p = c.b.translation();
  const lift = 0.05;
  const hit = c.world.castShape(
    { x: p.x, y: p.y + FEET + lift, z: p.z },
    { x: 0, y: 0, z: 0, w: 1 },
    { x: 0, y: -1, z: 0 },
    new R.Capsule(CAPSULE[0], CAPSULE[1]),
    0,
    lift + 0.01,
    true,
    undefined,
    GROUND_RAY_GROUPS,
    undefined,
    c.b,
  );
  return hit !== null;
}

/**
 * The review's cloud repro on deck tier `scale`: feet on the deck 0.75 inside its east edge at z = −2.3, full
 * stick east; jump at once, double-jump 400 ms later, and brake (full stick west) once over the cloud's middle
 * until the run-up is spent. Returns the chibi (its launches and squashes) after 2.5 s.
 */
function cloudDoubleJump(scale: number, rule: Rule) {
  const deck = deckLayout(scale);
  const slab = deck.baseColliders[0]!;
  const world = lobbyWorld(scale);
  const c = addChibi(world, [slab[0] + slab[3] - 0.75, DECK_TOP + 0.02, LEDGE.z], rule);
  for (let i = 0; i < 18; i++) c.tick(); // settle
  c.launches.length = c.squashes.length = 0;
  const t0 = c.now;
  let braking = false;
  const took: boolean[] = [];
  while (c.now - t0 < 2500) {
    const t = c.now - t0;
    const p = c.b.translation();
    if (!braking && p.x >= LEDGE.x) braking = true;
    const stick = braking ? (c.b.linvel().x > 0.3 ? { x: -1, z: 0 } : null) : { x: 1, z: 0 };
    c.tick(stick, (jump) => {
      if (t === 0 || (t <= 400 && 400 < t + FRAME_MS)) took.push(jump());
    });
  }
  world.free();
  return { ...c, took };
}

describe("a running double jump onto the lobby cloud (PR #70 review, P2)", () => {
  it("on every deck tier the landing gets the full 12.5 launch and the landing squash, on the frame master gets them", () => {
    for (const { scale } of DECK_TIERS) {
      const live = cloudDoubleJump(scale, LIVE);
      const master = cloudDoubleJump(scale, MASTER);
      const label = `tier ${scale}: ${JSON.stringify({ launches: live.launches, squashes: live.squashes })}`;
      expect(live.took, label).toEqual([true, true]);
      expect(live.launches[0]?.vy, label).toBe(CLOUD_BOUNCE);
      expect(live.squashes.length, label).toBeGreaterThan(0);
      expect(live.squashes[0]!.now, label).toBe(live.launches[0]!.now);
      expect(live.squashes[0]!.prevVy, label).toBeLessThan(-6);
      expect(live.launches, label).toEqual(master.launches);
      expect(live.squashes, label).toEqual(master.squashes);
    }
  });

  it("guards the repro: judged by 0468a7a's speed-gated contact, the landing loses the 12.5 launch and the squash on every tier", () => {
    for (const { scale } of DECK_TIERS) {
      const gated = cloudDoubleJump(scale, SPEED_GATED);
      const label = `tier ${scale}: ${JSON.stringify({ launches: gated.launches, squashes: gated.squashes })}`;
      expect(gated.took, label).toEqual([true, true]);
      expect(gated.launches.some((l) => l.vy === CLOUD_BOUNCE), label).toBe(false);
      expect(gated.squashes, label).toEqual([]);
    }
  });
});

/** A surface to land on: the world, where the chibi starts (feet), and the kinematic poses / landing handlers. */
interface Surface {
  name: string;
  make(rule: Rule): { c: Chibi; world: World };
}

/** The open deck, clear of furniture, posts and the jump pad. */
const DECK: Surface = {
  name: "open deck",
  make(rule) {
    const world = lobbyWorld();
    return { world, c: addChibi(world, [1.5, DECK_TOP + 0.5, 6], rule) };
  },
};

/**
 * Act 5's UNDER scale pan, a kinematic dish riding the rig's sway and bob as `ScalePans` drives it, with its
 * landing bounce (`onCollisionEnter`: a body landing from above is kicked up at `PAN_BOUNCE`, and the dish dips).
 */
const PAN: Surface = {
  name: "scale pan",
  make(rule) {
    const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
    world.timestep = DT;
    const clock = newClock();
    const pose = (now: number) => {
      clock.wall = 1 + now / 1000;
      return panColliders(clock, LOBBY_CUE)[0]!;
    };
    const rest = pose(0);
    const pan = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(...rest.at));
    const dish = world.createCollider(R.ColliderDesc.cylinder(rest.hy, rest.r).setFriction(0.7).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS), pan);
    const c = addChibi(world, [rest.at[0], rest.at[1] + rest.hy + 0.5, rest.at[2]], rule, {
      before: (now) => {
        const [x, y, z] = pose(now).at;
        pan.setNextKinematicTranslation({ x, y, z });
      },
      after: (q, b) =>
        q.drainCollisionEvents((h1, h2, started) => {
          if (!started || (h1 !== dish.handle && h2 !== dish.handle)) return;
          if (b.translation().y < pan.translation().y) return;
          clock.panHitAt[0] = clock.wall;
          const v = b.linvel();
          if (v.y < PAN_BOUNCE * 0.5) b.setLinvel({ x: v.x * 0.6, y: PAN_BOUNCE, z: v.z * 0.6 }, true);
        }),
    });
    return { world, c };
  },
};

/** The party die, a light loose prop on the deck that rocks and settles under a chibi landing on it. */
const DIE: Surface = {
  name: "party die",
  make(rule) {
    const world = lobbyWorld();
    const prop = LOOSE_PROPS.find((p) => p.name === "party die")!;
    if (prop.collider.kind !== "cuboid") throw new Error("the party die is a cuboid");
    const [hx, hy, hz] = prop.collider.half;
    const die = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(prop.at[0], DECK_TOP + hy, prop.at[1]).setLinearDamping(0.55).setAngularDamping(0.9));
    world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setMass(prop.mass).setRestitution(prop.restitution).setFriction(prop.friction), die);
    return { world, c: addChibi(world, [prop.at[0], DECK_TOP + 2 * hy + 0.5, prop.at[1]], rule) };
  },
};

/** The floating moon: `SlabBody`'s round deck, tilted in its chaos pose and bobbing. */
const MOON: Surface = {
  name: "moon",
  make(rule) {
    const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
    world.timestep = DT;
    const { quaternion: q, position } = SLAB_POSE;
    const slab = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(position.x, position.y, position.z).setRotation(q));
    const deck = slabColliders(null)[0]!;
    if (deck.kind !== "deck") throw new Error("the moon's first collider is its deck");
    world.createCollider(R.ColliderDesc.cylinder(deck.halfHeight, deck.radius).setFriction(0.9), slab);
    const top = new THREE.Vector3(0, SLAB_TOP_OFFSET + 0.5, 0).applyQuaternion(q).add(position);
    const c = addChibi(world, [top.x, top.y, top.z], rule, {
      before: (now) => slab.setNextKinematicTranslation({ x: position.x, y: position.y + slabBob(now / 1000), z: position.z }),
    });
    return { world, c };
  },
};

it("inspects the feet across a QR step edge even when the centre ray sees the lower step", async () => {
  // DER-220 lobby run. The join URL seeds the steps. Remove the moon's bob from the rider's height.
  const url = "http://127.0.0.1:56409/play";
  const world = new R.World({ x: 0, y: 0, z: 0 });
  const { quaternion, position: p } = SLAB_POSE;
  const slab = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(p.x, p.y, p.z).setRotation(quaternion));
  for (const shape of slabColliders(planCity(cityMatrix(url), await linkDna(url)))) {
    const desc = shape.kind === "deck" ? R.ColliderDesc.cylinder(shape.halfHeight, shape.radius) : R.ColliderDesc.cuboid(...shape.half);
    world.createCollider(desc.setTranslation(...shape.position), slab);
  }
  const c = addChibi(world, [6.87, 4.507, -9.62], LIVE);
  world.step();
  expect(groundGap(world, c.ray, c.b, 40)).toBeGreaterThan(0.1);
  expect(inspectBody(world, c.ball, c.b).air).toBeLessThan(0.01);
  c.b.setTranslation({ x: 6.87, y: 5, z: -9.62 }, true);
  expect(inspectBody(world, c.ball, c.b).air).toBeGreaterThan(0.1);
  world.free();
});

/** The Finale's podium top, with the island under it. */
const PODIUM_TOP: Surface = {
  name: "podium",
  make(rule) {
    const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
    world.timestep = DT;
    const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
    for (const [cx, cy, cz, hx, hy, hz] of [...BASE_COLLIDERS, ...SET_DEFS.finale_awards.build!().colliders]) {
      world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(0.8), ground);
    }
    return { world, c: addChibi(world, [PODIUM.x, PODIUM.top + 0.5, PODIUM.z], rule) };
  },
};

/**
 * Drops the chibi onto `surface`, stick idle: a jump on the first touchdown 300 ms or more in, the double jump
 * 400 ms later, then a single tap on the first frame it touches down again. Returns whether each of the three took
 * off, and whether the rule gave the budget back at that last tap.
 */
function tapOnTouchdown(surface: Surface, rule: Rule) {
  const { world, c } = surface.make(rule);
  const took: boolean[] = [];
  let jumpedAt = -1;
  let airborne = false;
  let tap = null as { at: ReturnType<Chibi["at"]>; vy: number; resets: boolean } | null;
  while (c.now < 4000 && took.length < 3) {
    c.tick(null, (jump) => {
      const down = touchedDown(c);
      if (took.length === 0 && down && c.now >= 300) {
        took.push(jump());
        jumpedAt = c.now;
      } else if (took.length === 1 && c.now - jumpedAt >= 400) {
        took.push(jump());
      } else if (took.length === 2) {
        if (!down) airborne = true;
        else if (airborne) {
          tap = { at: c.at(), vy: c.b.linvel().y, resets: rule.resets(c) };
          took.push(jump());
        }
      }
    });
  }
  world.free();
  return { took, tap };
}

const SURFACES = [DECK, PAN, DIE] as const;

describe("a tap on the first touchdown after a double jump (PR #70 review, P3)", () => {
  it("is a ground jump on the open deck, a moving scale pan and the settling party die", () => {
    for (const surface of SURFACES) {
      const { took, tap } = tapOnTouchdown(surface, LIVE);
      expect(took, `${surface.name}: ${JSON.stringify(tap)}`).toEqual([true, true, true]);
      expect(tap!.resets, surface.name).toBe(true);
    }
  });

  it("guards the repro: judged by 0468a7a's speed-gated contact, that tap is dropped on each of them", () => {
    for (const surface of SURFACES) {
      const { took, tap } = tapOnTouchdown(surface, SPEED_GATED);
      const label = `${surface.name}: ${JSON.stringify({ took, tap })}`;
      // The touchdown tap is refused: the contact's speed (a rebound, the pan's kick) fails the gate, so the budget
      // spent in the air never comes back. (On the pan even the first jump only ever counts as the air jump.)
      expect(took[2], label).toBe(false);
      expect(tap!.resets, label).toBe(false);
      expect(Math.abs(tap!.vy), label).toBeGreaterThan(0.5);
    }
  });
});

/**
 * Hops on `surface` for 4 s, stick idle, pressing jump every `periodMs`, run by the live rules; on every frame,
 * also judges master's rules on the same chibi. Returns the frames where the centre ray found a top within
 * master's reach, with both verdicts.
 */
function compareOn(surface: Surface, periodMs: number) {
  const { world, c } = surface.make(LIVE);
  const rows: { now: number; gap: number; live: [boolean, boolean]; master: [boolean, boolean] }[] = [];
  let next = 0;
  while (c.now < 4000) {
    c.tick(null, (jump) => {
      const gap = groundGap(c.world, c.ray, c.b, 40);
      if (rayInReach(gap)) {
        rows.push({ now: c.now, gap: gap!, live: [LIVE.grounded(c, gap), LIVE.resets(c)], master: [MASTER.grounded(c, gap), MASTER.resets(c)] });
      }
      if (c.now + 1e-6 < next) return;
      next += periodMs;
      jump();
    });
  }
  world.free();
  return rows;
}

describe("guard: wherever the centre ray finds a non-skin top within reach, the rules are master's", () => {
  it("on the deck, cloud, scale pan, party die, moon and podium, every frame the ray finds a top, grounded and the jump reset equal master's", () => {
    const CLOUD: Surface = {
      name: "cloud",
      make(rule) {
        const world = lobbyWorld();
        return { world, c: addChibi(world, [LEDGE.x, LEDGE.top + 0.5, LEDGE.z], rule) };
      },
    };
    for (const surface of [DECK, CLOUD, PAN, DIE, MOON, PODIUM_TOP]) {
      let seen = 0;
      for (const period of [FRAME_MS, 250, 700]) {
        const rows = compareOn(surface, period);
        const label = `${surface.name} every ${Math.round(period)} ms`;
        expect(rows.length, label).toBeGreaterThan(2);
        expect(rows.filter((r) => r.live.join() !== r.master.join()), label).toEqual([]);
        seen += rows.length;
      }
      expect(seen, surface.name).toBeGreaterThan(20);
    }
  }, 60_000);

  it("the rules as functions: with the ray in reach they are master's whatever the feet touch; out of reach, the ray never grounds", () => {
    const world = lobbyWorld();
    const c = addChibi(world, [1.5, DECK_TOP + 0.02, 6], LIVE);
    for (let i = 0; i < 30; i++) c.tick();
    for (const gap of [-0.05, 0, 0.05, 0.119, 0.12, 0.2, 0.25]) {
      expect(rayInReach(gap), String(gap)).toBe(true);
      expect(isGrounded(world, c.ball, c.b, gap), String(gap)).toBe(rayGrounded(gap));
      expect(rayGrounded(gap), String(gap)).toBe(gap < 0.12);
    }
    for (const gap of [0.26, 1, null]) expect(rayInReach(gap), String(gap)).toBe(false);
    expect(JUMP_RESET_REACH).toBe(0.45);
    world.free();
  });

  it("LobbyChibi takes its grounded flag and jump reset from these rules, on the frame's 40-deep ray", () => {
    const src = readFileSync(fileURLToPath(new URL("./LobbyChibi.tsx", import.meta.url)), "utf8");
    expect(src).toContain("const gap = castDown(b, 40);");
    expect(src).toContain("const grounded = isGrounded(world, ball, b, gap);");
    expect(src).toContain("spendJump(airJumps.current, jumpResets(world, ray, ball, b))");
  });
});

/** The lobby furniture is in these worlds: the tap and guard tests stay clear of it. */
it("the open-deck spot is clear of the furniture", () => {
  for (const [x, , z, hx, , hz] of LOBBY_COLLIDERS) expect(Math.abs(1.5 - x) > hx + 1 || Math.abs(6 - z) > hz + 1).toBe(true);
});
