/**
 * `/tv` 3D lobby (lazy-loaded: three.js + Rapier are big), built from the Hybrid 2.5D kit: the true-3D
 * cel-shaded living-room island, the physical morphing QR slab, warm comic clouds and one Rapier-driven
 * Paper-Mario chibi per player (selfie stitched on when they have one), all drawn by one batched crowd mesh,
 * plus loose physics props (cushions, beach ball, die, gift, popcorn) drawn as one rigid mesh. Anything that
 * falls off the island plummets, POOF!s and drops back onto the deck.
 * The page drives everything through `handleRef`, so live socket traffic never re-renders the canvas.
 *
 * Budget (RTX 3060 Ti, 1280×720): ≤ 40 draw calls, ≤ 25k triangles, 60 FPS — mirrored on `window.__kit3d`.
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { CuboidCollider, Physics, RigidBody, type RapierCollider, type RapierRigidBody } from "@react-three/rapier";
import * as THREE from "three";
import type { LobbyEmoteKind } from "@rewind-rumble/protocol";
import { blastOf, FALL_SUPPORT_Y, morphState, propBlastVelocity, type QrMorphState } from "../../lib/lobbyMath";
import { FxCard, SkyClouds, type FxKind } from "../../kit3d/Fx";
import { ISLAND_COLLIDERS, Island } from "../../kit3d/Island";
import { QrSlab, slabBob, towerBoxes, useQrCity } from "../../kit3d/QrSlab";
import { StageCamera } from "../../kit3d/StageCamera";
import { TelemetryProbe } from "../../kit3d/Telemetry";
import { fxAtlas } from "../../kit3d/fxAtlas";
import { CAMERA_POSITION, UP } from "../../kit3d/stage";
import { ChibiCrowd } from "./ChibiCrowd";
import { SHADOW_CAPACITY, writeContactShadows } from "./contactShadows";
import { crowdCapacity } from "./crowdSlots";
import { CHIBI_RADIUS, LobbyChibi, type AvatarRegistry, type FallFx, type FallSample } from "./LobbyChibi";
import { LooseProps, PROP_RADII, type PropBodies } from "./LooseProps";
import {
  CAMERA_TARGET,
  GRAVITY,
  GROUND_AWAY,
  GROUND_RIGHT,
  isRidingSlab,
  respawnPoint,
  SLAB_HALF,
  SLAB_POSE,
  SLAB_SCALE,
  SLAB_TOP_OFFSET,
  toSlabLocal,
  TV_VIEW_HEIGHT,
  type Occupant,
  type Respawner,
} from "./layout";
import type { LobbySceneProps } from "./sceneTypes";

const ORIGIN = new THREE.Vector3();
const MAX_FX = 6;
/** At most one POOF! sound in this window, so a mass yeet doesn't machine-gun pops. */
const POOF_SFX_GAP_MS = 180;
/** A handed-out respawn spot stays reserved this long (several physics steps), then live bodies speak for it. */
const RESERVE_MS = 120;
/** Breathing room added to every footprint when picking a respawn spot. */
const SPAWN_MARGIN = 0.15;

interface FxItem {
  id: number;
  kind: FxKind;
  position: [number, number, number];
  height: number;
  flip: boolean;
  life: number;
}

const SLAB_EULER = new THREE.Euler().setFromQuaternion(SLAB_POSE.quaternion).toArray().slice(0, 3) as [number, number, number];
const tmp = new THREE.Vector3();
const local = new THREE.Vector3();

/** Kinematic slab collider (deck + skyline) following the chaos hover; disabled while snapped flat. */
function SlabBody({ joinUrl, snapped, still }: { joinUrl: string; snapped: boolean; still: boolean }) {
  const body = useRef<RapierRigidBody>(null);
  const colliders = useRef<Array<RapierCollider | null>>([]);
  const city = useQrCity(joinUrl);
  const towers = useMemo(() => (city ? towerBoxes(city) : []), [city]);
  const pos = useMemo(() => new THREE.Vector3(), []);
  useEffect(() => {
    for (const c of colliders.current) c?.setEnabled(!snapped);
  }, [snapped, towers]);
  useFrame(({ clock }) => {
    pos.copy(SLAB_POSE.position);
    if (!still) pos.y += slabBob(clock.elapsedTime);
    body.current?.setNextKinematicTranslation(pos);
  });
  const s = SLAB_SCALE;
  return (
    <RigidBody ref={body} type="kinematicPosition" colliders={false} position={SLAB_POSE.position.toArray()} rotation={SLAB_EULER}>
      <CuboidCollider ref={(c) => void (colliders.current[0] = c)} args={[SLAB_HALF, SLAB_TOP_OFFSET, SLAB_HALF]} friction={0.9} />
      {towers.map(([x, z, hx, hz, h], i) => (
        <CuboidCollider
          key={`${x},${z}`}
          ref={(c) => void (colliders.current[i + 1] = c)}
          args={[hx * s, (h * s) / 2, hz * s]}
          position={[x * s, SLAB_TOP_OFFSET + (h * s) / 2, z * s]}
          friction={0.6}
        />
      ))}
    </RigidBody>
  );
}

function IslandBody() {
  return (
    <RigidBody type="fixed" colliders={false}>
      {ISLAND_COLLIDERS.map(([x, y, z, hx, hy, hz], i) => (
        <CuboidCollider key={i} args={[hx, hy, hz]} position={[x, y, z]} friction={0.8} />
      ))}
    </RigidBody>
  );
}

/** Every chibi's contact shadow as ONE instanced draw call, dropped onto whatever is under them. */
function ContactShadows({ registry }: { registry: AvatarRegistry }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const { geometry, material } = useMemo(() => {
    const atlas = fxAtlas();
    const g = new THREE.PlaneGeometry(1.5, 0.75);
    const uv = g.getAttribute("uv") as THREE.BufferAttribute;
    const [u0, v0, u1, v1] = atlas.cells.shadow.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    g.rotateX(-Math.PI / 2);
    const m = new THREE.MeshBasicMaterial({ map: atlas.texture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    return { geometry: g, material: m };
  }, []);
  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);
  useFrame(() => {
    if (mesh.current) writeContactShadows(mesh.current, registry.values());
  });
  return <instancedMesh ref={mesh} args={[geometry, material, SHADOW_CAPACITY]} frustumCulled={false} renderOrder={1} />;
}

interface LobbyDebug {
  positions: Record<string, [number, number, number]>;
  /** Recent off-edge falls (newest last, capped), with leave → POOF! → land timings. */
  falls: FallSample[];
  /** Loose prop centres, in `LOOSE_PROPS` order. */
  props: Array<[number, number, number]>;
  /** Loose prop linear velocities (after this frame's physics step), in `LOOSE_PROPS` order. */
  propVel: Array<[number, number, number]>;
}

/** `window.__rrLobby`: test-only, read-only view of the live world (positions keyed by member id). */
function debugHook(): LobbyDebug {
  const w = window as unknown as { __rrLobby?: LobbyDebug };
  return (w.__rrLobby ??= { positions: {}, falls: [], props: [], propVel: [] });
}

function World({ players, joinUrl, qrSnapped, qrTucked, handleRef, onRiders, onMorph, onReady, onSfx }: LobbySceneProps) {
  const registry = useMemo<AvatarRegistry>(() => new Map(), []);
  const [fx, setFx] = useState<FxItem[]>([]);
  const fxId = useRef(0);
  const ridersKey = useRef("");
  const riderClock = useRef(0);
  const morph = useRef(qrSnapped ? 1 : 0);
  const lastMorph = useRef<QrMorphState | null>(null);
  const still = useMemo(() => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true, []);
  const cb = useRef({ onRiders, onSfx, onMorph });
  cb.current = { onRiders, onSfx, onMorph };

  const addFx = useCallback((kind: FxKind, p: THREE.Vector3, opts: { height?: number; flip?: boolean; life?: number } = {}) => {
    const id = ++fxId.current;
    const item: FxItem = { id, kind, position: [p.x, p.y, p.z], height: opts.height ?? 2.6, flip: opts.flip ?? false, life: opts.life ?? 1.3 };
    setFx((list) => [...list.slice(-(MAX_FX - 1)), item]);
  }, []);
  const doneFx = useCallback((id: number) => setFx((list) => list.filter((f) => f.id !== id)), []);
  const propBodies = useRef<PropBodies>([]);
  const lastPoofSfx = useRef(0);

  const fallFx = useMemo<FallFx>(
    () => ({
      poof: (at) => {
        addFx("poof", at, { height: 2.3, life: 0.85 });
        const now = performance.now();
        if (now - lastPoofSfx.current > POOF_SFX_GAP_MS) {
          lastPoofSfx.current = now;
          cb.current.onSfx("pop");
        }
      },
      land: (at) => addFx("dust", at, { height: 1.15, life: 0.55 }),
      record: (sample) => {
        const falls = debugHook().falls;
        falls.push(sample);
        if (falls.length > 20) falls.splice(0, falls.length - 20);
      },
    }),
    [addFx],
  );

  /** Drops handed out recently: a body teleported this frame still counts before the next physics step. */
  const reservedDrops = useRef<Array<Occupant & { at: number }>>([]);
  const respawn = useCallback<Respawner>(
    (self, radius) => {
      const now = performance.now();
      const occupied: Occupant[] = (reservedDrops.current = reservedDrops.current.filter((o) => now - o.at < RESERVE_MS));
      const add = (b: RapierRigidBody | null | undefined, r: number) => {
        if (!b || b.handle === self.handle) return;
        const p = b.translation();
        // Bodies already over the void are on their way to their own POOF!: they reserve their drop then.
        if (p.y >= FALL_SUPPORT_Y) occupied.push({ x: p.x, y: p.y, z: p.z, r: r + SPAWN_MARGIN });
      };
      for (const a of registry.values()) add(a.body(), CHIBI_RADIUS);
      propBodies.current.forEach((b, i) => add(b, PROP_RADII[i]!));
      const spot = respawnPoint({ radius: radius + SPAWN_MARGIN, occupied });
      reservedDrops.current.push({ x: spot.x, y: spot.y, z: spot.z, r: radius + SPAWN_MARGIN, at: now });
      return spot;
    },
    [registry],
  );

  // Mounting here means Rapier's WASM resolved: the whole scene is live.
  useEffect(() => onReady(), [onReady]);

  const onProgress = useCallback((t: number) => {
    morph.current = t;
    const state = morphState(t);
    if (state !== lastMorph.current) {
      lastMorph.current = state;
      cb.current.onMorph(state);
    }
  }, []);

  useEffect(() => {
    const emote = (memberId: string, kind: LobbyEmoteKind) => {
      const a = registry.get(memberId);
      const b = a?.body();
      if (!a || !b) return;
      const p = b.translation();
      const at = new THREE.Vector3(p.x, p.y, p.z);
      switch (kind) {
        case "honk": {
          a.bubble("📢 HONK!");
          a.kick(0.9);
          // A little hop so a honk always reads on the TV, even from a standstill.
          const v = b.linvel();
          if (v.y < 4) b.setLinvel({ x: v.x, y: 4.5, z: v.z }, true);
          cb.current.onSfx("honk");
          return;
        }
        case "confetti":
          a.bubble("🎉 POP!");
          addFx("confetti", at.clone().addScaledVector(UP, 3.2), { height: 2.4, life: 1.6 });
          cb.current.onSfx("pop");
          return;
        case "toot":
        case "mega-rip": {
          const mega = kind === "mega-rip";
          const h = a.heading;
          const v = b.linvel();
          const boost = mega ? 9 : 6;
          b.setLinvel({ x: v.x + h.x * boost, y: v.y + (mega ? 5 : 3), z: v.z + h.z * boost }, true);
          a.act("toot", 700);
          const { radius, power } = blastOf(mega);
          for (const other of registry.values()) {
            if (other === a) continue;
            const ob = other.body();
            if (!ob) continue;
            const op = ob.translation();
            const dx = op.x - p.x;
            const dz = op.z - p.z;
            const d = Math.hypot(dx, dz);
            if (d > radius) continue;
            const k = 1 - d / radius;
            const nx = d > 0.01 ? dx / d : Math.random() - 0.5;
            const nz = d > 0.01 ? dz / d : Math.random() - 0.5;
            const ov = ob.linvel();
            ob.setLinvel({ x: ov.x + nx * power * k, y: ov.y + power * 0.65 * k, z: ov.z + nz * power * k }, true);
            other.kick(1.5);
            other.act("yeet", 900);
            other.bubble(mega ? "😵" : "😖", 900);
          }
          // Loose props get blasted too (lighter than a chibi, so they really fly), speed-capped so a pile-up
          // of MEGA RIPs scatters them across the room instead of out of the TV frame.
          for (const pb of propBodies.current) {
            if (!pb) continue;
            const pp = pb.translation();
            const dx = pp.x - p.x;
            const dz = pp.z - p.z;
            const next = propBlastVelocity(pb.linvel(), dx, dz, mega, h);
            if (!next) continue;
            pb.setLinvel(next, true);
            const d = Math.hypot(dx, dz);
            const k = 1 - d / radius;
            const nx = d > 0.01 ? dx / d : h.x;
            const nz = d > 0.01 ? dz / d : h.z;
            pb.setAngvel({ x: nz * 8 * k, y: (Math.random() - 0.5) * 6, z: -nx * 8 * k }, true);
          }
          // The cloud blooms behind the tooter, on the side away from where they face on screen.
          const behind = h.x * GROUND_RIGHT.x + h.z * GROUND_RIGHT.z >= 0 ? -1 : 1;
          const cloud = at.clone().addScaledVector(GROUND_RIGHT, behind * 1.7).addScaledVector(UP, 1.1);
          addFx("toot", cloud, { height: mega ? 3.6 : 2.6, flip: behind > 0, life: mega ? 1.7 : 1.3 });
          if (mega) addFx("burst", at.clone().addScaledVector(UP, 1.6), { height: 2.8, life: 0.8 });
          a.bubble(mega ? "💥 MEGA RIP!" : "💨 TOOT!");
          cb.current.onSfx(mega ? "rip" : "toot");
          return;
        }
      }
    };

    handleRef.current = {
      move: (memberId, x, y) => {
        const a = registry.get(memberId);
        if (!a) return;
        a.input.x = GROUND_RIGHT.x * x + GROUND_AWAY.x * y;
        a.input.z = GROUND_RIGHT.z * x + GROUND_AWAY.z * y;
      },
      jump: (memberId) => registry.get(memberId)?.jump(),
      emote,
      unstickAll: () => {
        for (const a of registry.values()) {
          a.input.x = 0;
          a.input.z = 0;
          a.parachute();
          a.bubble("🪂", 1800);
        }
        cb.current.onSfx("boing");
      },
      yeet: () => {
        const reach = SLAB_HALF + 1.6;
        let launched = 0;
        const center = SLAB_POSE.position;
        for (const a of registry.values()) {
          const b = a.body();
          if (!b) continue;
          const p = b.translation();
          toSlabLocal(tmp.set(p.x, p.y, p.z), 0, local);
          if (Math.abs(local.x) > reach || Math.abs(local.z) > reach || local.y < -1.5 || local.y > 5) continue;
          let dx = p.x - center.x;
          let dz = p.z - center.z;
          const d = Math.hypot(dx, dz);
          if (d < 0.01) {
            dx = 1;
            dz = 0;
          } else {
            dx /= d;
            dz /= d;
          }
          b.setLinvel({ x: dx * 11, y: 15, z: dz * 11 }, true);
          a.kick(2.2);
          a.act("yeet", 1400);
          a.bubble("😱 YEET!", 1400);
          launched += 1;
        }
        addFx("burst", center.clone().addScaledVector(UP, 2), { height: 4.2, life: 1.1 });
        addFx("speed", center.clone().addScaledVector(GROUND_RIGHT, 5).addScaledVector(UP, 3), { height: 1.3, life: 0.9 });
        cb.current.onSfx("whoosh");
        setTimeout(() => cb.current.onSfx("boing"), 140);
        return launched;
      },
    };
    return () => {
      handleRef.current = null;
    };
  }, [registry, handleRef, addFx]);

  // 👑 QR Moon Monarch: who is standing on the slab right now (polled a few times a second).
  useFrame(({ clock }, delta) => {
    // Read-only test hook (like window.__kit3d): live chibi positions, so drivers can steer closed-loop.
    const debug = debugHook();
    const positions = debug.positions;
    propBodies.current.forEach((pb, i) => {
      if (!pb) return;
      const t = pb.translation();
      debug.props[i] = [t.x, t.y, t.z];
      const v = pb.linvel();
      debug.propVel[i] = [v.x, v.y, v.z];
    });
    for (const key of Object.keys(positions)) if (!registry.has(key)) delete positions[key];
    for (const a of registry.values()) {
      const p = a.body()?.translation();
      if (!p) continue;
      const out = (positions[a.id] ??= [0, 0, 0]);
      out[0] = p.x;
      out[1] = p.y;
      out[2] = p.z;
    }

    riderClock.current += delta;
    if (riderClock.current < 0.3) return;
    riderClock.current = 0;
    const riders: string[] = [];
    if (morph.current === 0) {
      const bob = slabBob(clock.elapsedTime);
      for (const a of registry.values()) {
        const b = a.body();
        if (!b) continue;
        const p = b.translation();
        if (isRidingSlab(toSlabLocal(tmp.set(p.x, p.y, p.z), bob, local))) riders.push(a.id);
      }
    }
    riders.sort();
    const key = riders.join("|");
    if (key !== ridersKey.current) {
      ridersKey.current = key;
      cb.current.onRiders(riders);
    }
  });

  return (
    <>
      <Island position={ORIGIN} />
      <IslandBody />
      <group visible={!qrTucked}>
        <QrSlab url={joinUrl} snapped={qrSnapped} chaos={SLAB_POSE} onProgress={onProgress} still={still} />
      </group>
      <SlabBody joinUrl={joinUrl} snapped={qrSnapped || qrTucked} still={still} />
      {players.map((p, i) => (
        <LobbyChibi key={p.memberId} player={p} index={i} registry={registry} hideLabels={qrSnapped} fallFx={fallFx} respawn={respawn} />
      ))}
      <ChibiCrowd key={crowdCapacity(players.length)} registry={registry} capacity={crowdCapacity(players.length)} />
      <LooseProps bodiesRef={propBodies} fallFx={fallFx} respawn={respawn} />
      <ContactShadows registry={registry} />
      {fx.map((f) => (
        <FxCard key={f.id} kind={f.kind} position={f.position} height={f.height} flip={f.flip} life={f.life} onDone={() => doneFx(f.id)} />
      ))}
    </>
  );
}

const noop = () => {};

export default function LobbyScene(props: LobbySceneProps) {
  return (
    <Canvas
      orthographic
      flat
      dpr={[1, 1.5]}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      camera={{ position: CAMERA_POSITION.toArray(), zoom: 36, near: 1, far: 400 }}
    >
      <StageCamera target={CAMERA_TARGET} viewHeight={TV_VIEW_HEIGHT} />
      <SkyClouds aspect={16 / 9} center={CAMERA_TARGET} />
      <Suspense fallback={null}>
        {/* Step physics before every other frame subscriber so the crowd draws this frame's bodies. */}
        <Physics gravity={[0, -GRAVITY, 0]} updatePriority={-1}>
          <World {...props} />
        </Physics>
      </Suspense>
      <TelemetryProbe onSample={noop} />
    </Canvas>
  );
}
