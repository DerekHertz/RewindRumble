/**
 * One player's Paper-Mario chibi on the TV: a dynamic Rapier capsule plus a baked, selfie-ready pose atlas.
 * The standee itself is drawn by the scene's batched `ChibiCrowd` (one draw call for the whole room) from the
 * runtime registered here; pose, facing and squash are written to it every frame, so physics never
 * re-renders React.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { Html } from "@react-three/drei";
import { CapsuleCollider, RigidBody, useRapier, type RapierRigidBody } from "@react-three/rapier";
import * as THREE from "three";
import type { LobbyPlayer } from "@rewind-rumble/protocol";
import { TOY_COLORS } from "@rewind-rumble/design-system";
import type { ChibiLive } from "../../kit3d/Chibi";
import { lookForAvatar } from "../../kit3d/look";
import { bakeChibiAtlas } from "../../kit3d/chibi/atlas";
import { useSelfieFace } from "../../kit3d/chibi/selfie";
import { CROWD_CELL_PX } from "./ChibiCrowd";
import { CHIBI_HEIGHT, GROUND_RIGHT, JUMP_COOLDOWN_MS, JUMP_SPEED, randomDeckPoint, RUN_SPEED, spawnPoint } from "./layout";

const FALL_LIMIT = -9;
/** Capsule: radius 0.42, half-height 0.5 → 1.84 tall, feet at the body origin. */
const CAPSULE: [number, number] = [0.5, 0.42];
const FEET = CAPSULE[0] + CAPSULE[1];

export interface AvatarRuntime {
  id: string;
  name: string;
  body: () => RapierRigidBody | null;
  /** The body's rendered (interpolated) transform: where the batched standee is drawn. */
  anchor: () => THREE.Object3D | null;
  /** Live pose, facing, roll and squash for the standee. */
  live: ChibiLive;
  /** Baked pose atlas (look + stitched selfie), replaced whenever either changes. */
  atlas: HTMLCanvasElement | null;
  /** Paper-flip angle (0 = facing right, π = left), eased by the crowd renderer. */
  flip: number;
  /** Animation phase offset so a crowd doesn't move in lockstep. */
  phase: number;
  /** World-space steering on the ground plane, |input| ≤ 1. */
  input: { x: number; z: number };
  /** Ground-plane heading of the last meaningful movement (unit vector). */
  heading: THREE.Vector3;
  /** Height of the surface under the chibi (for its contact shadow); null when over the void. */
  groundY: number | null;
  /** Distance from the feet to that surface. */
  air: number;
  jump(): void;
  bubble(text: string, ms?: number): void;
  /** Plays a timed pose (toot squat, yeet flail). */
  act(pose: "toot" | "yeet", ms: number): void;
  /** Squash-and-stretch hit reaction. */
  kick(strength?: number): void;
  /** Drop back in above the deck, holding on for a slow fall. */
  parachute(): void;
}

export type AvatarRegistry = Map<string, AvatarRuntime>;

const down = { x: 0, y: -1, z: 0 };

export function LobbyChibi({
  player,
  index,
  registry,
  hideLabels,
}: {
  player: LobbyPlayer;
  index: number;
  registry: AvatarRegistry;
  hideLabels: boolean;
}) {
  const body = useRef<RapierRigidBody>(null);
  const anchor = useRef<THREE.Group>(null);
  const { world, rapier } = useRapier();
  const live = useRef<ChibiLive>({ pose: "idle", facing: 1, roll: 0, stretch: 1 });
  const lastJump = useRef(0);
  const airJumps = useRef(0);
  const parachuteUntil = useRef(0);
  const actUntil = useRef<{ pose: "toot" | "yeet"; until: number } | null>(null);
  const squash = useRef({ v: 0, x: 0 });
  const prevVy = useRef(0);
  const [bubble, setBubble] = useState<{ text: string; key: number } | null>(null);
  const bubbleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Spawn once: a later re-order of the player list must not teleport anyone.
  const [spawn] = useState(() => spawnPoint(index).toArray());

  const { avatar } = player;
  const look = useMemo(
    () => lookForAvatar(avatar, player.memberId),
    [avatar.bodyColor, avatar.hat, avatar.skinTone, avatar.hairStyle, avatar.hairColor, player.memberId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const selfie = useSelfieFace(avatar.selfieUrl, avatar.cropCenter);
  const atlas = useMemo(() => bakeChibiAtlas(look, CROWD_CELL_PX, false, selfie), [look, selfie]);

  const ray = useMemo(() => new rapier.Ray({ x: 0, y: 0, z: 0 }, down), [rapier]);
  const castDown = (b: RapierRigidBody, max: number) => {
    const p = b.translation();
    ray.origin = { x: p.x, y: p.y + 0.2, z: p.z };
    const hit = world.castRay(ray, max, true, undefined, undefined, undefined, b);
    return hit ? hit.timeOfImpact - 0.2 : null;
  };

  const runtime = useMemo<AvatarRuntime>(
    () => ({
      id: player.memberId,
      name: player.name,
      body: () => body.current,
      anchor: () => anchor.current,
      live: live.current,
      atlas: null,
      flip: 0,
      phase: index * 0.7,
      input: { x: 0, z: 0 },
      heading: GROUND_RIGHT.clone(),
      groundY: null,
      air: 0,
      jump: () => {
        const b = body.current;
        const now = performance.now();
        if (!b || now - lastJump.current < JUMP_COOLDOWN_MS) return;
        // Standing on something resets the air budget; one double-jump allowed.
        const gap = castDown(b, 0.45);
        if (gap !== null) airJumps.current = 0;
        else if (airJumps.current >= 1) return;
        else airJumps.current += 1;
        lastJump.current = now;
        const v = b.linvel();
        b.setLinvel({ x: v.x, y: JUMP_SPEED, z: v.z }, true);
        squash.current.v += 3;
      },
      bubble: (text, ms = 1500) => {
        if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
        setBubble({ text, key: performance.now() });
        bubbleTimer.current = setTimeout(() => setBubble(null), ms);
      },
      act: (pose, ms) => {
        actUntil.current = { pose, until: performance.now() + ms };
      },
      kick: (strength = 1) => {
        squash.current.v -= 4 * strength;
      },
      parachute: () => {
        const b = body.current;
        if (!b) return;
        b.setTranslation(randomDeckPoint(8), true);
        b.setLinvel({ x: 0, y: -1, z: 0 }, true);
        b.setLinearDamping(5);
        parachuteUntil.current = performance.now() + 2200;
      },
    }),
    // Stable for the avatar's lifetime; the name is refreshed below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [player.memberId],
  );
  runtime.name = player.name;
  // Layout effect: the crowd picks up a new look/selfie on the very next frame.
  useLayoutEffect(() => {
    runtime.atlas = atlas;
  }, [runtime, atlas]);

  useEffect(() => {
    registry.set(player.memberId, runtime);
    return () => {
      if (registry.get(player.memberId) === runtime) registry.delete(player.memberId);
      if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
    };
  }, [registry, player.memberId, runtime]);

  // New hat → hop so everyone notices the swap.
  const firstHat = useRef(true);
  useEffect(() => {
    if (firstHat.current) {
      firstHat.current = false;
      return;
    }
    runtime.kick(1.2);
    runtime.bubble("🎩 New hat!", 1100);
  }, [avatar.hat, runtime]);

  useFrame((_, delta) => {
    const b = body.current;
    if (!b) return;
    const dt = Math.min(delta, 1 / 20);
    const now = performance.now();
    const p = b.translation();
    const v = b.linvel();

    if (p.y < FALL_LIMIT) {
      runtime.parachute();
      runtime.bubble("🪂 Whee!", 1600);
      return;
    }
    const parachuting = parachuteUntil.current > 0;
    if (parachuting && now > parachuteUntil.current) {
      parachuteUntil.current = 0;
      b.setLinearDamping(0.3);
    }

    // Steering: ease horizontal velocity toward the stick; let knockbacks coast when idle.
    const ix = runtime.input.x;
    const iz = runtime.input.z;
    if (Math.hypot(ix, iz) > 0.05) {
      const k = Math.min(1, dt * 9);
      b.setLinvel({ x: v.x + (ix * RUN_SPEED - v.x) * k, y: v.y, z: v.z + (iz * RUN_SPEED - v.z) * k }, true);
    }

    const gap = castDown(b, 40);
    runtime.groundY = gap === null ? null : p.y - gap;
    runtime.air = gap ?? 40;
    const grounded = gap !== null && gap < 0.12;

    const speed = Math.hypot(v.x, v.z);
    if (speed > 0.6) runtime.heading.set(v.x / speed, 0, v.z / speed);
    const screenX = v.x * GROUND_RIGHT.x + v.z * GROUND_RIGHT.z;
    const l = live.current;
    if (Math.abs(screenX) > 0.5) l.facing = screenX > 0 ? 1 : -1;

    // Landing squash, take-off stretch (critically-damped spring around 1).
    const sq = squash.current;
    if (grounded && prevVy.current < -6) sq.v -= Math.min(5, -prevVy.current * 0.35);
    prevVy.current = v.y;
    sq.v += (-160 * sq.x - 12 * sq.v) * dt;
    sq.x += sq.v * dt;
    l.stretch = THREE.MathUtils.clamp(1 + sq.x + (grounded ? 0 : THREE.MathUtils.clamp(v.y * 0.006, -0.05, 0.06)), 0.72, 1.25);

    const act = actUntil.current && now < actUntil.current.until ? actUntil.current.pose : null;
    l.roll = 0;
    if (parachuting) l.pose = "cling";
    else if (act === "yeet" && !grounded) {
      l.pose = "yeet";
      l.roll = -l.facing * 0.5;
    } else if (act === "toot") l.pose = "toot";
    else if (!grounded && runtime.air > 0.35) l.pose = "jump";
    else if (speed > 0.8) l.pose = "run";
    else l.pose = "idle";
  });

  const color = TOY_COLORS[avatar.bodyColor];
  return (
    <RigidBody
      ref={body}
      colliders={false}
      position={spawn}
      enabledRotations={[false, false, false]}
      linearDamping={0.3}
      ccd
      userData={{ memberId: player.memberId }}
    >
      <CapsuleCollider args={CAPSULE} position={[0, FEET, 0]} friction={0.7} restitution={0.1} />
      <group ref={anchor} />
      {!hideLabels && (
        <Html center position={[0, CHIBI_HEIGHT * 0.92, 0]} zIndexRange={[12, 0]} style={{ pointerEvents: "none" }}>
          <div className="rr-tv-badge" style={{ borderColor: color.shadow }} data-chibi={player.memberId} data-selfie={selfie ? "stitched" : "drawn"}>
            {player.name}
          </div>
        </Html>
      )}
      {!hideLabels && bubble && (
        <Html center position={[0, CHIBI_HEIGHT * 1.08, 0]} zIndexRange={[13, 0]} style={{ pointerEvents: "none" }}>
          <div className="rr-tv-bubble" key={bubble.key}>
            {bubble.text}
          </div>
        </Html>
      )}
    </RigidBody>
  );
}
