/**
 * One player's physics bobblehead: the shared cel-shaded `ToyFigure` (body, neck spring, selfie face
 * plate, live hat) riding a dynamic Rapier capsule. Steering, jumps, knockbacks and parachutes are
 * driven by the scene through the runtime this component registers.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { Html } from "@react-three/drei";
import { CapsuleCollider, RigidBody, useRapier, type RapierRigidBody } from "@react-three/rapier";
import * as THREE from "three";
import type { LobbyPlayer } from "@rewind-rumble/protocol";
import { TOY_COLORS } from "@rewind-rumble/design-system";
import { DEFAULT_CROP, drawFacePlate, drawInitialFace, loadImage } from "../../lib/toyFace";
import { ToyFigure } from "../toy/toyParts";
import { DECK } from "./Island";

/** Lobby toys are ~2/3 of the toy-maker size (≈2 world units tall). */
const SCALE = 0.66;
const RUN_SPEED = 5.2;
const JUMP_SPEED = 10.5;
const FALL_LIMIT = -6;
const MAX_TILT = 0.7;

export interface AvatarRuntime {
  id: string;
  name: string;
  body: () => RapierRigidBody | null;
  /** World-space steering on the ground plane, |input| ≤ 1. */
  input: { x: number; z: number };
  /** Current facing (yaw, radians; 0 = +Z toward the camera side). */
  yaw: number;
  jump(): void;
  bubble(text: string, ms?: number): void;
  /** Wobble the spring head. */
  kick(strength?: number): void;
  /** Drop back in above the deck under a slow-fall parachute. */
  parachute(): void;
}

export type AvatarRegistry = Map<string, AvatarRuntime>;

export function spawnPoint(index: number, height = 5): THREE.Vector3 {
  const col = index % 5;
  const row = Math.floor(index / 5) % 3;
  return new THREE.Vector3(-4.6 + col * 2.2 + (row % 2) * 0.8, height, 1.2 + row * 1.3);
}

function randomDeckPoint(height: number): THREE.Vector3 {
  return new THREE.Vector3((Math.random() - 0.5) * (DECK.w - 3), height, (Math.random() - 0.3) * (DECK.d - 4));
}

function useFaceCanvas(player: LobbyPlayer): { canvas: HTMLCanvasElement; version: number } {
  const canvas = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 256;
    return c;
  }, []);
  const [version, setVersion] = useState(0);
  const { selfieUrl, cropCenter, bodyColor } = player.avatar;
  const cropKey = cropCenter ? `${cropCenter.x},${cropCenter.y},${cropCenter.zoom}` : "";
  useEffect(() => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let cancelled = false;
    drawInitialFace(ctx, 256, player.name, TOY_COLORS[bodyColor].hex);
    setVersion((v) => v + 1);
    if (selfieUrl) {
      loadImage(selfieUrl).then(
        (img) => {
          if (cancelled) return;
          drawFacePlate(ctx, 256, img, cropCenter ?? DEFAULT_CROP);
          setVersion((v) => v + 1);
        },
        () => {
          /* keep the initial */
        },
      );
    }
    return () => {
      cancelled = true;
    };
  }, [canvas, selfieUrl, cropKey, bodyColor, player.name]);
  return { canvas, version };
}

interface Spring {
  ax: number;
  az: number;
  vx: number;
  vz: number;
  sq: number;
  vs: number;
}

export function LobbyAvatar({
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
  const visual = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);
  const spring = useRef<Spring>({ ax: 0, az: 0, vx: 0, vz: 0, sq: 0, vs: 0 });
  const lastJump = useRef(0);
  const airJumps = useRef(0);
  const { world, rapier } = useRapier();
  const parachuteUntil = useRef(0);
  const prevVel = useRef(new THREE.Vector3());
  const [bubble, setBubble] = useState<{ text: string; key: number } | null>(null);
  const bubbleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const face = useFaceCanvas(player);
  // Spawn once: a later re-order of the player list must not teleport anyone.
  const [spawn] = useState(() => spawnPoint(index).toArray());

  const kick = (strength = 1) => {
    const s = spring.current;
    s.vx += (Math.random() - 0.35) * 5 * strength;
    s.vz += (Math.random() < 0.5 ? -1 : 1) * (3 + Math.random() * 3) * strength;
    s.vs += 2.6 * strength;
  };

  const runtime = useMemo<AvatarRuntime>(
    () => ({
      id: player.memberId,
      name: player.name,
      body: () => body.current,
      input: { x: 0, z: 0 },
      yaw: 0,
      jump: () => {
        const b = body.current;
        const now = performance.now();
        if (!b || now - lastJump.current < 380) return;
        const v = b.linvel();
        // Standing on something resets the air budget; one double-jump allowed.
        const p = b.translation();
        const ray = new rapier.Ray({ x: p.x, y: p.y + 0.25, z: p.z }, { x: 0, y: -1, z: 0 });
        const grounded = world.castRay(ray, 0.45, true, undefined, undefined, undefined, b) !== null;
        if (grounded) airJumps.current = 0;
        else if (airJumps.current >= 1) return;
        else airJumps.current += 1;
        lastJump.current = now;
        b.setLinvel({ x: v.x, y: JUMP_SPEED, z: v.z }, true);
        spring.current.vs -= 3.2;
        kick(0.6);
      },
      bubble: (text, ms = 1500) => {
        if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
        setBubble({ text, key: performance.now() });
        bubbleTimer.current = setTimeout(() => setBubble(null), ms);
      },
      kick,
      parachute: () => {
        const b = body.current;
        if (!b) return;
        b.setTranslation(randomDeckPoint(7), true);
        b.setLinvel({ x: 0, y: -1, z: 0 }, true);
        b.setLinearDamping(5);
        parachuteUntil.current = performance.now() + 2200;
      },
    }),
    // Stable for the avatar's lifetime; the name is refreshed below.
    [player.memberId],
  );
  runtime.name = player.name;

  useEffect(() => {
    registry.set(player.memberId, runtime);
    return () => {
      if (registry.get(player.memberId) === runtime) registry.delete(player.memberId);
      if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
    };
  }, [registry, player.memberId, runtime]);

  // New hat → bounce so everyone notices the swap.
  const firstHat = useRef(true);
  useEffect(() => {
    if (firstHat.current) {
      firstHat.current = false;
      return;
    }
    kick(1.3);
    runtime.bubble("🎩 New hat!", 1100);
  }, [player.avatar.hat, runtime]);

  useFrame((state, delta) => {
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
    if (parachuteUntil.current && now > parachuteUntil.current) {
      parachuteUntil.current = 0;
      b.setLinearDamping(0.3);
    }

    // Steering: ease horizontal velocity toward the stick; let knockbacks coast when idle.
    const ix = runtime.input.x;
    const iz = runtime.input.z;
    const mag = Math.hypot(ix, iz);
    if (mag > 0.05) {
      const k = Math.min(1, dt * 9);
      b.setLinvel({ x: v.x + (ix * RUN_SPEED - v.x) * k, y: v.y, z: v.z + (iz * RUN_SPEED - v.z) * k }, true);
    }

    // Face where we're going.
    const speed = Math.hypot(v.x, v.z);
    if (speed > 0.6) {
      const target = Math.atan2(v.x, v.z);
      let d = target - runtime.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      runtime.yaw += d * Math.min(1, dt * 10);
    }

    // Head spring reacts to sudden velocity changes (landings, knockbacks).
    const s = spring.current;
    const pv = prevVel.current;
    const jolt = Math.hypot(v.x - pv.x, v.y - pv.y, v.z - pv.z);
    if (jolt > 5) kick(Math.min(1.6, jolt / 12));
    pv.set(v.x, v.y, v.z);
    s.vx += (-55 * s.ax - 3.2 * s.vx) * dt;
    s.vz += (-55 * s.az - 3.2 * s.vz) * dt;
    s.vs += (-140 * s.sq - 7 * s.vs) * dt;
    s.ax += s.vx * dt;
    s.az += s.vz * dt;
    s.sq += s.vs * dt;
    const t = state.clock.elapsedTime + index;
    if (head.current) {
      let rx = s.ax * 0.5 + Math.sin(t * 1.7) * 0.03 + Math.min(0.3, speed * 0.04);
      let rz = s.az * 0.5 + Math.sin(t * 1.15) * 0.05;
      const tilt = Math.hypot(rx, rz);
      if (tilt > MAX_TILT) {
        rx *= MAX_TILT / tilt;
        rz *= MAX_TILT / tilt;
      }
      head.current.rotation.x = rx;
      head.current.rotation.z = rz;
    }
    if (visual.current) {
      visual.current.rotation.y = runtime.yaw;
      // Squash on landing / stretch on take-off, plus a little waddle while running.
      const stretch = THREE.MathUtils.clamp(v.y * 0.025, -0.12, 0.16);
      const waddle = speed > 0.6 ? Math.sin(t * 14) * 0.06 : 0;
      visual.current.scale.set(SCALE * (1 - stretch * 0.5), SCALE * (1 + stretch), SCALE * (1 - stretch * 0.5));
      visual.current.rotation.z = waddle;
    }
  });

  const color = TOY_COLORS[player.avatar.bodyColor];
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
      <CapsuleCollider args={[0.38, 0.46]} position={[0, 0.84, 0]} friction={0.7} restitution={0.15} />
      <group ref={visual} scale={SCALE}>
        <ToyFigure color={player.avatar.bodyColor} hat={player.avatar.hat} faceCanvas={face.canvas} faceVersion={face.version} headRef={head} noShadow />
      </group>
      {!hideLabels && (
        <Html center position={[0, 2.6, 0]} zIndexRange={[12, 0]} style={{ pointerEvents: "none" }}>
          <div className="rr-tv-badge" style={{ borderColor: color.shadow }}>
            {player.name}
          </div>
        </Html>
      )}
      {!hideLabels && bubble && (
        <Html center position={[0, 3.4, 0]} zIndexRange={[13, 0]} style={{ pointerEvents: "none" }}>
          <div className="rr-tv-bubble" key={bubble.key}>
            {bubble.text}
          </div>
        </Html>
      )}
    </RigidBody>
  );
}
