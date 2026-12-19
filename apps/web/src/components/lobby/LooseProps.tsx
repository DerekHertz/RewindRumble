/**
 * `/tv` loose props: cushions, beach ball, party die, gift box and popcorn tub as real dynamic Rapier
 * bodies that chibis bump, kick and dribble, and that TOOT! / MEGA RIP blasts across the room. The art is
 * one merged rigid mesh + one ink hull (`kit3d/props.ts`), so the set costs 2 draw calls. A prop kicked off
 * the island POOF!s and drops back onto the deck like a chibi does.
 */
import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { BallCollider, CuboidCollider, CylinderCollider, RigidBody, type CollisionEnterPayload, type RapierRigidBody } from "@react-three/rapier";
import * as THREE from "three";
import { DECK_TOP } from "../../kit3d/Island";
import { restack } from "./LobbyPlayground";
import { buildToys, footprintRadius, LOOSE_PROPS, type LooseProp, type ToySet } from "../../kit3d/props";
import { makeRigidOutlineMaterial, makeRigidToonMaterial, rigidBodiesUniform } from "../../kit3d/toon";
import { clampPropVelocity, fallGravityScale, PROP_MAX_RISE, PROP_MAX_SPEED_XZ, shouldPoof } from "../../lib/lobbyMath";
import type { Respawner } from "./layout";
import { POOF_FX_Y, type FallFx } from "./LobbyChibi";

/** XZ footprint of each lobby prop, in `LOOSE_PROPS` order. */
export const PROP_RADII = LOOSE_PROPS.map((p) => footprintRadius(p.collider));
/** XZ footprint of each of a set's toys. */
export const toyRadii = (toys: ToySet) => toys.props.map((p) => footprintRadius(p.collider));

/** A kick never fires twice for the same prop within this window (contact jitter). */
const KICK_COOLDOWN_MS = 220;

function PropCollider({ prop }: { prop: LooseProp }) {
  const common = { mass: prop.mass, restitution: prop.restitution, friction: prop.friction };
  const c = prop.collider;
  switch (c.kind) {
    case "ball":
      return <BallCollider args={[c.radius]} {...common} />;
    case "cuboid":
      return <CuboidCollider args={c.half} {...common} />;
    case "cylinder":
      return <CylinderCollider args={[c.halfHeight, c.radius]} {...common} />;
    default: {
      const exhaustive: never = c;
      return exhaustive;
    }
  }
}

/** Live prop bodies by index (null until Rapier has created them). */
export type PropBodies = Array<RapierRigidBody | null>;

/**
 * A stage set's loose toys (the lobby's by default). Mount keyed by set: a swap disposes the old toys.
 * `frozen` (Act 2's paused clip) holds every toy exactly where it is, mid-air included.
 */
export function LooseProps({
  registry,
  play,
  toys,
  bodiesRef,
  fallFx,
  respawn,
  frozen = false,
}: {
  registry: import("./LobbyChibi").AvatarRegistry;
  play: import("./LobbyPlayground").Playground | undefined;
  toys: ToySet;
  bodiesRef: MutableRefObject<PropBodies>;
  fallFx: FallFx;
  respawn: Respawner;
  frozen?: boolean;
}) {
  const props = toys.props;
  const built = useMemo(() => buildToys(toys.art), [toys]);
  const radii = useMemo(() => toyRadii(toys), [toys]);
  // Stable per-prop userData: react-three-rapier snaps a body back to its rendered pose whenever a RigidBody
  // option changes identity, which would undo a respawn teleport whenever the scene re-renders.
  const userData = useMemo(() => props.map((p) => ({ prop: p.name })), [props]);
  const uniform = useMemo(rigidBodiesUniform, []);
  const mats = useMemo(() => ({ toon: makeRigidToonMaterial(uniform), ink: makeRigidOutlineMaterial(uniform, 2.4) }), [uniform]);
  useEffect(
    () => () => {
      built.body.dispose();
      built.hull.dispose();
      mats.toon.dispose();
      mats.ink.dispose();
    },
    [built, mats],
  );

  const bodies = useRef<PropBodies>([]);
  const anchors = useRef<Array<THREE.Group | null>>([]);
  const gravity = useRef<number[]>(props.map(() => 1));
  const lastKick = useRef<number[]>(props.map(() => 0));
  const wasFrozen = useRef(false);

  useEffect(() => {
    bodiesRef.current = bodies.current;
    return () => {
      bodiesRef.current = [];
    };
  }, [bodiesRef]);

  /** Chibi bumps become proper kicks: the prop takes the runner's speed plus a little loft. */
  const onBump = (i: number) => (e: CollisionEnterPayload) => {
    const me = bodies.current[i];
    const other = e.other.rigidBody;
    if (!me || !other || !other.isDynamic() || bodies.current.some((b) => b?.handle === other.handle)) return;
    const now = performance.now();
    if (now - lastKick.current[i]! < KICK_COOLDOWN_MS) return;
    const v = other.linvel();
    const speed = Math.hypot(v.x, v.z);
    if (speed < 1.2) return;
    lastKick.current[i] = now;
    const mv = me.linvel();
    me.setLinvel(clampPropVelocity({ x: mv.x + v.x * 0.85, y: Math.max(mv.y, 2.6 + speed * 0.25), z: mv.z + v.z * 0.85 }), true);
    me.setAngvel({ x: v.z * 1.4, y: (Math.random() - 0.5) * 4, z: -v.x * 1.4 }, true);
  };

  const knocked = useRef(0);
  useFrame(() => {
    if (play && !frozen) {
      const now = performance.now();
      let moved = 0;
      for (let i = 7; i < 13; i++) {
        const p = bodies.current[i]?.translation(),
          home = props[i]!;
        if (p && Math.hypot(p.x - home.at[0], p.z - home.at[1], p.y - DECK_TOP - home.y) > 0.7) moved++;
      }
      knocked.current = moved < 2 ? 0 : knocked.current || now;
      if (knocked.current && now - knocked.current >= 10000) {
        const occupied = Array.from(registry.values()).some((a) => {
          const p = a.body()?.translation();
          return p && Math.abs(p.x - 2.6) < 1.32 && Math.abs(p.z - 4.6) < 0.77;
        });
        if (restack(moved, now - knocked.current, occupied)) {
          for (let i = 7; i < 13; i++) {
            const b = bodies.current[i],
              home = props[i]!;
            if (!b) continue;
            b.setTranslation({ x: home.at[0], y: DECK_TOP + home.y + 0.02, z: home.at[1] }, true);
            b.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
            b.setLinvel({ x: 0, y: 0, z: 0 }, true);
            b.setAngvel({ x: 0, y: 0, z: 0 }, true);
          }
          knocked.current = 0;
          fallFx.poof(new THREE.Vector3(2.6, 1, 4.6));
          play.spawn("sparkle", 2.6, 1, 4.6);
        }
      }
    }
    for (let i = 0; i < props.length; i++) {
      const b = bodies.current[i];
      if (b && frozen) {
        // Freeze frame: hang exactly here until the clip rolls again.
        b.setLinvel({ x: 0, y: 0, z: 0 }, false);
        b.setAngvel({ x: 0, y: 0, z: 0 }, false);
        if (gravity.current[i] !== 0) {
          gravity.current[i] = 0;
          b.setGravityScale(0, false);
        }
      } else if (b) {
        const p = b.translation();
        if (shouldPoof(p.y)) {
          fallFx.poof(new THREE.Vector3(p.x, POOF_FX_Y, p.z));
          b.setTranslation(respawn(b, radii[i]!), true);
          b.setLinvel({ x: 0, y: -1, z: 0 }, true);
          b.setAngvel({ x: (Math.random() - 0.5) * 3, y: (Math.random() - 0.5) * 3, z: (Math.random() - 0.5) * 3 }, true);
          // Normal gravity from the teleport frame on: `p` is the stale pre-POOF! pose, so skip the fall rule.
          gravity.current[i] = 1;
          b.setGravityScale(1, true);
        } else {
          const v = b.linvel();
          // Speed governor: a blasted chibi slamming into a prop (or a dozen stacked MEGA RIPs) never
          // launches it faster than a blast may, so props scatter across the room instead of off the TV.
          if (Math.hypot(v.x, v.z) > PROP_MAX_SPEED_XZ || v.y > PROP_MAX_RISE) b.setLinvel(clampPropVelocity(v), true);
          const scale = fallGravityScale(p.y, v.y);
          if (scale !== gravity.current[i]) {
            gravity.current[i] = scale;
            b.setGravityScale(scale, true);
          }
        }
      }
      const a = anchors.current[i];
      if (a) {
        a.updateWorldMatrix(true, false);
        uniform.value[i]!.copy(a.matrixWorld);
      }
    }
    if (wasFrozen.current && !frozen) for (const b of bodies.current) b?.wakeUp();
    wasFrozen.current = frozen;
  });

  return (
    <>
      {props.map((prop, i) => (
        <RigidBody
          key={prop.name}
          ref={(b) => void (bodies.current[i] = b)}
          colliders={false}
          position={[
            prop.at[0] + (play && i === 6 ? play.room[0] : 0),
            DECK_TOP + prop.y + 0.02 + (play && i === 6 ? 1.35 : 0),
            prop.at[1] + (play && i === 6 ? play.room[1] : 0),
          ]}
          linearDamping={0.55}
          angularDamping={0.9}
          ccd
          onCollisionEnter={onBump(i)}
          userData={userData[i]}
        >
          <PropCollider prop={prop} />
          <group ref={(g) => void (anchors.current[i] = g)} />
        </RigidBody>
      ))}
      <mesh geometry={built.body} material={mats.toon} frustumCulled={false} />
      <mesh geometry={built.hull} material={mats.ink} frustumCulled={false} />
    </>
  );
}
