/**
 * PR #56 (show journey, Act 4): the peeled rocket rider sometimes skidded off the far side of the foreground cloud
 * and POOFed back onto the deck. The scene flies the peel hop on its solved arc and lets go 1/30 s above the crown.
 * It used to let go with the arc's whole velocity, ~17 u/s sideways, onto a nearly frictionless cloud, so only
 * `LobbyChibi`'s per-frame soft landing (which needs a rendered frame between the release and the touchdown) ever
 * stopped the skid. Under load (<~30 fps) no frame fell in between and the rider slid off (run 20261203-125958-yun0).
 *
 * Steps the real Rapier engine with the Act 4 island's colliders as `IslandBody` renders them, and NO per-frame
 * chibi logic at all: the worst case, where no frame catches the landing.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import type { RapierContext } from "@react-three/rapier";
import { ACT_LEDGE, CHIBI_CAPSULE, CHIBI_DAMPING, flightAt, GRAVITY, onCloudTop } from "./layout";
import { BASE_DECK } from "../../kit3d/Island";
import { islandColliders } from "../../kit3d/islandColliders";
import { PEEL_AT, peelLaunch, peelRelease, PEEL_RELEASE_EARLY, ROCKET, rocketLift } from "../../kit3d/sets/rocket";

type Rapier = RapierContext["rapier"];
let R: Rapier;

beforeAll(async () => {
  const fromR3r = createRequire(createRequire(import.meta.url).resolve("@react-three/rapier"));
  const mod = (await import(pathToFileURL(fromR3r.resolve("@dimforge/rapier3d-compat")).href)) as { default?: Rapier } & Rapier;
  R = mod.default ?? mod;
  await R.init();
});

const FEET = CHIBI_CAPSULE[0] + CHIBI_CAPSULE[1];

/** Lets a rider go at `at` with velocity `v` over the Act 4 island and steps physics alone for `ms`. */
function released(at: THREE.Vector3, v: THREE.Vector3, ms = 2500) {
  const world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = 1 / 60;
  const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
  for (const { args, position, friction, frictionCombineRule, collisionGroups } of islandColliders(false, BASE_DECK, ACT_LEDGE)) {
    world.createCollider(
      R.ColliderDesc.cuboid(...args).setTranslation(...position).setFriction(friction).setFrictionCombineRule(frictionCombineRule).setCollisionGroups(collisionGroups),
      ground,
    );
  }
  const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(at.x, at.y, at.z).lockRotations().setLinearDamping(CHIBI_DAMPING).setCcdEnabled(true));
  world.createCollider(R.ColliderDesc.capsule(CHIBI_CAPSULE[0], CHIBI_CAPSULE[1]).setTranslation(0, FEET, 0).setFriction(0.7).setRestitution(0.1), b);
  b.setLinvel(v, true);
  for (let t = 0; t < ms; t += 1000 / 60) world.step();
  const p = { ...b.translation() };
  world.free();
  return p;
}

/** Every rider the scene peels: up to 4 spread across the crown, from anywhere along the fin. */
function* peels() {
  const y = ROCKET.finTop + rocketLift(PEEL_AT);
  for (let i = 0; i < 4; i++)
    for (const dx of [-0.3, 0, 0.3]) {
      const from = new THREE.Vector3(ROCKET.x + dx, y, ROCKET.z + ROCKET.radius + 0.5);
      const hop = peelLaunch(from, ACT_LEDGE, i);
      yield { i, dx, arc: flightAt(from, hop.v, hop.flightMs / 1000 - PEEL_RELEASE_EARLY) };
    }
}

describe("Act 4 peel: the rider stays on the cloud whatever the frame rate", () => {
  it("(the bug) let go with the arc's whole velocity, a rider no frame catches skids off the cloud", () => {
    const off = [...peels()].filter(({ arc }) => !onCloudTop(released(arc.at, arc.vel), ACT_LEDGE));
    expect(off.length).toBeGreaterThan(0);
  });

  it("let go with the peel release velocity, every rider settles on the crown with no frame's help", () => {
    for (const { i, dx, arc } of peels()) {
      const v = peelRelease(arc.vel);
      expect(v.y, "it still falls onto the crown at the arc's speed").toBe(arc.vel.y);
      const p = released(arc.at, v);
      expect(onCloudTop(p, ACT_LEDGE), `rider ${i} (dx ${dx}): ${JSON.stringify(p)}`).toBe(true);
    }
  });
});
