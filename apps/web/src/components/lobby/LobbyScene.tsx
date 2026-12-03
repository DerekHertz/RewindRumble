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
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { CuboidCollider, CylinderCollider, Physics, RigidBody, type RapierCollider, type RapierRigidBody } from "@react-three/rapier";
import * as THREE from "three";
import type { LobbyEmoteKind } from "@rewind-rumble/protocol";
import { blastOf, FALL_SUPPORT_Y, morphState, propBlastVelocity, type QrMorphState } from "../../lib/lobbyMath";
import { CloudLedge, SkyClouds } from "../../kit3d/Clouds";
import { FxCard, type FxKind } from "../../kit3d/Fx";
import { DECK_TOP, deckLayout, deckScaleFor, Island, JUMP_PAD, LOBBY_COLLIDERS, onDeck, type DeckLayout } from "../../kit3d/Island";
import { CueTracker, livePickMoves, type StageCue } from "../../kit3d/sets/cue";
import { markerCenters, planScatter, type XZ } from "../../kit3d/sets/choreo";
import { clearOf, CROWN_RUN_MS, crownPlan, FAMILY_PHOTO_CUE, newClock, SET_DEFS, setFootprints, type SetDef } from "../../kit3d/sets/defs";
import type { FloorMarker } from "../../kit3d/sets/floor";
import { hasLandedOnCloud, LIFT_DELAY, PEEL_AT, peelLaunch, ridingRocket, ROCKET_AWAY, ROCKET_GONE_Y, rocketLift } from "../../kit3d/sets/rocket";
import { bakeSet, StageSet } from "../../kit3d/sets/StageSet";
import { JumpPad } from "../../kit3d/JumpPad";
import { QrSlab, slabBob, useQrCity } from "../../kit3d/QrSlab";
import { StageCamera } from "../../kit3d/StageCamera";
import { TelemetryProbe } from "../../kit3d/Telemetry";
import { fxAtlas } from "../../kit3d/fxAtlas";
import { CAMERA_POSITION, UP } from "../../kit3d/stage";
import { ChibiCrowd } from "./ChibiCrowd";
import { SHADOW_CAPACITY, writeContactShadows } from "./contactShadows";
import { crowdCapacity } from "./crowdSlots";
import { CHIBI_RADIUS, LobbyChibi, type AvatarRegistry, type AvatarRuntime, type FallFx, type FallSample, type StageRuntime } from "./LobbyChibi";
import { LooseProps, toyRadii, type PropBodies } from "./LooseProps";
import {
  CAMERA_TARGET,
  flightAt,
  GRAVITY,
  GROUND_AWAY,
  GROUND_RIGHT,
  isRidingSlab,
  MOON_WORLD_RADIUS,
  PAD_CENTER,
  respawnPoint,
  tierCamera,
  SLAB_POSE,
  slabColliders,
  toSlabLocal,
  type Occupant,
  type Respawner,
} from "./layout";
import type { LobbySceneProps } from "./sceneTypes";
import { YEET_WINDUP_MS, YeetWindup } from "./yeetWindup";

const ORIGIN = new THREE.Vector3();
const MAX_FX = 6;
/** At most one POOF! sound in this window, so a mass yeet doesn't machine-gun pops. */
const POOF_SFX_GAP_MS = 180;
/** A handed-out respawn spot stays reserved this long (several physics steps), then live bodies speak for it. */
const RESERVE_MS = 120;
/** Breathing room added to every footprint when picking a respawn spot. */
const SPAWN_MARGIN = 0.15;
export { YEET_WINDUP_MS };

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

/**
 * Kinematic moon collider following the chaos hover, disabled while snapped flat: a round deck exactly the
 * visible rim's size plus the dome's step columns (all inside the rim), so nothing off the disc holds a chibi up.
 */
function SlabBody({ joinUrl, snapped, still }: { joinUrl: string; snapped: boolean; still: boolean }) {
  const body = useRef<RapierRigidBody>(null);
  const colliders = useRef<Array<RapierCollider | null>>([]);
  const city = useQrCity(joinUrl);
  const shapes = useMemo(() => slabColliders(city), [city]);
  const pos = useMemo(() => new THREE.Vector3(), []);
  useEffect(() => {
    for (const c of colliders.current) c?.setEnabled(!snapped);
  }, [snapped, shapes]);
  useFrame(({ clock }) => {
    pos.copy(SLAB_POSE.position);
    if (!still) pos.y += slabBob(clock.elapsedTime);
    body.current?.setNextKinematicTranslation(pos);
  });
  return (
    <RigidBody ref={body} type="kinematicPosition" colliders={false} position={SLAB_POSE.position.toArray()} rotation={SLAB_EULER}>
      {shapes.map((c, i) => {
        const ref = (r: RapierCollider | null) => void (colliders.current[i] = r);
        return c.kind === "deck" ? (
          <CylinderCollider key="deck" ref={ref} args={[c.halfHeight, c.radius]} position={[...c.position]} friction={0.9} />
        ) : (
          <CuboidCollider key={`${c.position[0]},${c.position[2]}`} ref={ref} args={[...c.half]} position={[...c.position]} friction={0.6} />
        );
      })}
    </RigidBody>
  );
}

function IslandBody({ def, deck }: { def: SetDef; deck: DeckLayout }) {
  const c = def.ledge;
  const colliders = def.id === "lobby" ? [...deck.baseColliders, ...LOBBY_COLLIDERS] : deck.baseColliders;
  return (
    <RigidBody type="fixed" colliders={false}>
      {colliders.map(([x, y, z, hx, hy, hz], i) => (
        <CuboidCollider key={i} args={[hx, hy, hz]} position={[x, y, z]} friction={0.8} />
      ))}
      {/* The cloud ledge: soft (no friction to cling to), its top is the crown chibis bounce on. */}
      <CuboidCollider args={[c.hx, c.hy, c.hz]} position={[c.x, c.top - c.hy, c.z]} friction={0.2} />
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
  /** D-22: the mounted stage set. */
  set?: string;
  /** D-22: the last reveal scatter (live auto-run or settled placement) and each seat's landing spot. */
  scatter?: { key: string; mode: "live" | "settled"; at: number; targets: Record<string, [number, number]> };
  /** D-22 Act 4: the rocket's state and climb. */
  rocket?: { state: "pad" | "countdown" | "launching" | "gone"; y: number; riders: number; peeled: number; landed: number };
  /** D-22 Finale: shutter presses. */
  photos?: number;
  /** D-26: the deck tier in use. */
  deck?: { scale: number; bounds: { x0: number; x1: number; z0: number; z1: number } };
  /** D-26 Finale: the crowning (champions, how it played, each one's podium spot). */
  crown?: { champions: string[]; mode: "live" | "settled"; spots: Record<string, [number, number]> };
  /** D-26 Finale: when the family-photo scramble was called (epoch ms). */
  photoCue?: number;
  /** D-26 Hot Seat: the last live-pick sprint (seats whose pick appeared or changed, and their spots). */
  livePicks?: { round: string | null; at: number; targets: Record<string, [number, number]> };
  /** The renderer's live GPU resources (`gl.info.memory`), so drivers can catch a set swap that leaks. */
  memory?: { geometries: number; textures: number };
  /** Stick messages the scene applied, per member id (drivers tell "never arrived" from "arrived but stuck"). */
  moves?: Record<string, number>;
  /** One chibi's control state: stick, rocket hold, reveal auto-run and velocity. */
  inspect?: (id: string) => { input: [number, number]; held: boolean; autoRun: boolean; air: number; vel: [number, number, number] | null } | null;
}

/** An Act 4 fin rider: carried from `base` on the climb, then flown along its peel `hop` onto the cloud. */
interface Rider {
  a: AvatarRuntime;
  base: THREE.Vector3;
  peeled: boolean;
  hop?: { from: THREE.Vector3; v: THREE.Vector3; flightMs: number; at: number };
  released: boolean;
  landed: boolean;
}

/** `window.__rrLobby`: test-only, read-only view of the live world (positions keyed by member id). */
function debugHook(): LobbyDebug {
  const w = window as unknown as { __rrLobby?: LobbyDebug };
  return (w.__rrLobby ??= { positions: {}, falls: [], props: [], propVel: [] });
}

/** D-26: the TV may pass the expected roster (everyone invited), so the deck is sized before they all join. */
export type LobbyStageProps = LobbySceneProps & { expectedPlayers?: number };

function World({ players, joinUrl, qrSnapped, qrTucked, handleRef, onRiders, onMorph, onReady, onSfx, cue, onPhoto, deck }: LobbySceneProps & { deck: DeckLayout }) {
  const registry = useMemo<AvatarRegistry>(() => new Map(), []);
  const [fx, setFx] = useState<FxItem[]>([]);
  const fxId = useRef(0);
  const ridersKey = useRef("");
  const riderClock = useRef(0);
  const morph = useRef(qrSnapped ? 1 : 0);
  const lastMorph = useRef<QrMorphState | null>(null);
  const still = useMemo(() => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true, []);
  const cb = useRef({ onRiders, onSfx, onMorph, onPhoto });
  cb.current = { onRiders, onSfx, onMorph, onPhoto };

  // --- D-22 stage set: furniture, toys, colliders and choreography swap per show phase.
  const def = SET_DEFS[cue.set];
  const build = useMemo(() => def.build?.() ?? null, [def]);
  const baked = useMemo(() => (build ? bakeSet(build) : null), [build]);
  const footprints = useMemo(() => setFootprints(def, build, deck), [def, build, deck]);
  const stageRef = useRef({ def, footprints, radii: toyRadii(def.toys), cue, deck });
  stageRef.current = { def, footprints, radii: stageRef.current.def === def ? stageRef.current.radii : toyRadii(def.toys), cue, deck };
  const stage = useMemo<StageRuntime>(() => ({ ledge: def.ledge, pad: def.pad }), []); // eslint-disable-line react-hooks/exhaustive-deps
  stage.ledge = def.ledge;
  stage.pad = def.pad;
  const clock = useMemo(newClock, []);
  const markersKey = JSON.stringify(cue.markers);
  const centers = useMemo(
    () => markerCenters(cue.markers, { row: def.row, textSpot: def.textSpot }),
    [markersKey, def], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const floorMarkers = useMemo<FloorMarker[]>(
    () => cue.markers.flatMap((m) => (centers[m.key] ? [{ key: m.key, label: m.label, at: centers[m.key]! }] : [])),
    [centers], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const addFx = useCallback((kind: FxKind, p: THREE.Vector3, opts: { height?: number; flip?: boolean; life?: number } = {}) => {
    const id = ++fxId.current;
    const item: FxItem = { id, kind, position: [p.x, p.y, p.z], height: opts.height ?? 2.6, flip: opts.flip ?? false, life: opts.life ?? 1.3 };
    setFx((list) => [...list.slice(-(MAX_FX - 1)), item]);
  }, []);
  const doneFx = useCallback((id: number) => setFx((list) => list.filter((f) => f.id !== id)), []);
  const propBodies = useRef<PropBodies>([]);
  const lastPoofSfx = useRef(0);
  const padPulse = useMemo(() => ({ at: -1e9 }), []);
  const cloudPulse = useMemo(() => ({ at: -1e9 }), []);
  const lastBoing = useRef(0);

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
      bounce: (kind, at) => {
        (kind === "pad" ? padPulse : cloudPulse).at = performance.now();
        addFx(kind === "pad" ? "burst" : "dust", at.clone().addScaledVector(UP, 0.4), { height: kind === "pad" ? 1.8 : 1.4, life: 0.6 });
        const now = performance.now();
        if (now - lastBoing.current > POOF_SFX_GAP_MS) {
          lastBoing.current = now;
          cb.current.onSfx("boing");
        }
      },
      record: (sample) => {
        const falls = debugHook().falls;
        falls.push(sample);
        if (falls.length > 20) falls.splice(0, falls.length - 20);
      },
    }),
    [addFx, padPulse, cloudPulse],
  );

  // Yeet wind-up: a snap with riders aboard holds the slab (colliders and all) in a rumble for
  // YEET_WINDUP_MS, launches them, and only then lets it fly flat to the camera.
  // Releasing the snap mid wind-up cancels it: the rumble stops and nobody is launched.
  const [hold, setHold] = useState(false);
  const launchRiders = useRef<() => void>(() => {});
  const onLaunched = useRef<(launched: number) => void>(() => {});
  const snappedNow = useRef(qrSnapped);
  snappedNow.current = qrSnapped;
  const [windup] = useState(
    () => new YeetWindup({ setHold, launch: () => launchRiders.current(), snapped: () => snappedNow.current, windupMs: YEET_WINDUP_MS }),
  );
  useEffect(() => () => windup.abort(), [windup]);
  const wasSnapped = useRef(qrSnapped);
  useLayoutEffect(() => {
    // The room state can land before the yeet message: hold right away whenever riders are aboard.
    if (qrSnapped && !wasSnapped.current && ridersKey.current !== "") windup.start();
    if (!qrSnapped && wasSnapped.current) windup.abort();
    wasSnapped.current = qrSnapped;
  }, [qrSnapped, windup]);
  const slabSnapped = qrSnapped && !hold;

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
      const { footprints: fp, radii, deck: dk } = stageRef.current;
      propBodies.current.forEach((b, i) => add(b, radii[i] ?? 0.6));
      const spot = respawnPoint({ radius: radius + SPAWN_MARGIN, occupied, clear: (x, z, m) => clearOf(fp, x, z, m), bounds: dk.bounds });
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
        const moves = (debugHook().moves ??= {});
        moves[memberId] = (moves[memberId] ?? 0) + 1;
        if (!a) return;
        // Any real stick input takes over from a reveal auto-run right away.
        if (Math.hypot(x, y) > 0.05) a.autoRun.stop();
        a.input.x = GROUND_RIGHT.x * x + GROUND_AWAY.x * y;
        a.input.z = GROUND_RIGHT.z * x + GROUND_AWAY.z * y;
      },
      jump: (memberId) => {
        const a = registry.get(memberId);
        a?.autoRun.stop();
        a?.jump();
      },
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
      yeet: (onLaunch) => {
        for (const a of riders()) {
          a.kick(1.4);
          a.bubble("😳", YEET_WINDUP_MS + 100, true);
        }
        // Launch when the wind-up ends (it may already be running: the room state can arrive first).
        onLaunched.current = onLaunch;
        windup.arm();
      },
    };
    /** Everyone on (or just above / beside) the chaos slab. */
    const riders = () => {
      const reach = MOON_WORLD_RADIUS + 1.6;
      const out = [];
      for (const a of registry.values()) {
        const p = a.body()?.translation();
        if (!p) continue;
        toSlabLocal(tmp.set(p.x, p.y, p.z), 0, local);
        if (Math.hypot(local.x, local.z) <= reach && local.y > -1.5 && local.y < 5) out.push(a);
      }
      return out;
    };
    // Launch toward the open island and sky: a big, high, screen-visible arc with a tumble.
    launchRiders.current = () => {
      const center = SLAB_POSE.position;
      const toIsland = new THREE.Vector3(-center.x, 0, -center.z).normalize();
      const aboard = riders();
      for (const a of aboard) {
        const b = a.body();
        if (!b) continue;
        const p = b.translation();
        const side = (p.x - center.x) * GROUND_RIGHT.x + (p.z - center.z) * GROUND_RIGHT.z;
        const spread = THREE.MathUtils.clamp(side * 0.35, -2.5, 2.5);
        b.setLinvel({ x: toIsland.x * 8 + GROUND_RIGHT.x * spread, y: 17, z: toIsland.z * 8 + GROUND_RIGHT.z * spread }, true);
        a.kick(2.6);
        a.act("yeet", 1700);
        a.bubble("😱 YEET!", 1700, true);
      }
      addFx("burst", center.clone().addScaledVector(UP, 2.2), { height: 4.6, life: 1.1 });
      addFx("speed", center.clone().addScaledVector(GROUND_RIGHT, -3.5).addScaledVector(UP, 4), { height: 1.6, life: 0.9, flip: true });
      cb.current.onSfx("whoosh");
      setTimeout(() => cb.current.onSfx("boing"), 140);
      onLaunched.current(aboard.length);
    };
    return () => {
      handleRef.current = null;
    };
  }, [registry, handleRef, addFx, windup]);

  // --- D-22 cue events: set swaps, reveal scatters, the rocket launch and the champions' crowning, each played
  // once per TV (live), or shown in their end state when this TV joined after they happened (settled).
  const [tracker] = useState(() => new CueTracker());
  const pendingPlace = useRef<{ until: number; spots: Map<string, XZ> }>({ until: 0, spots: new Map() });
  const riders = useRef<Rider[]>([]);
  const photos = useRef(0);
  const firstSet = useRef(true);
  const lastCue = useRef<StageCue | null>(null);
  const photoCall = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (photoCall.current && clearTimeout(photoCall.current)), []);
  // Layout effects, not passive ones: `stageRef` hands the new cue to useFrame at render, so the clock (launchAt,
  // revealAt, riders) must be in step before the next frame, or a launch shows one frame of a settled "gone" rocket.
  useLayoutEffect(() => {
    const now = performance.now();
    const debug = debugHook();
    debug.set = cue.set;
    for (const ev of tracker.observe(cue)) {
      const live = ev.mode === "live";
      if (ev.key.startsWith("reveal:") && cue.reveal) {
        const fp = stageRef.current.footprints;
        const clear = (x: number, z: number) => clearOf(fp, x, z, CHIBI_RADIUS);
        const plan = planScatter(cue.reveal, centers, (x, z) => onDeck(x, z, 0.7, deck.bounds) && clear(x, z));
        const targets: Record<string, [number, number]> = {};
        for (const t of plan) targets[t.seat] = [t.at[0], t.at[1]];
        debug.scatter = { key: cue.reveal.key, mode: ev.mode, at: Date.now(), targets };
        if (live) {
          clock.revealAt = clock.wall;
          for (const t of plan) {
            const a = registry.get(t.seat);
            if (!a || a.held) continue;
            a.autoRun.start(t.at, now);
            a.kick(0.6);
          }
          cb.current.onSfx("whoosh");
          if (cue.set === "act1_receipts") setTimeout(() => cb.current.onSfx("pop"), 380);
        } else {
          clock.revealAt = null;
          pendingPlace.current = { until: now + 6000, spots: new Map(plan.map((t) => [t.seat, t.at])) };
        }
      } else if (ev.key === "launch:act4") {
        if (live) {
          clock.launchAt = clock.wall;
          riders.current = [];
          for (const a of registry.values()) {
            const p = a.body()?.translation();
            if (!p || !ridingRocket(p)) continue;
            a.autoRun.stop();
            a.hold(true);
            a.bubble("🚀 Hang on!", 2200, true);
            riders.current.push({ a, base: new THREE.Vector3(p.x, p.y, p.z), peeled: false, released: false, landed: false });
          }
          cb.current.onSfx("whoosh");
        } else {
          clock.launchAt = null;
        }
      } else if (ev.key.startsWith("crown:")) {
        // D-26: the champions sprint up onto the Winner's Podium, hold the moment, then call the family photo.
        const plan = crownPlan(cue.champions, now);
        for (const { seat, at } of plan.runs) {
          const a = registry.get(seat);
          const p = a?.body()?.translation();
          if (!a || !p) continue;
          a.bubble("👑 CHAMPION!", 6500, true);
          // Settled (a reload into the finale) runs too: placing would drop them inside the podium's collider.
          if (!a.held) a.autoRun.start(at, now, CROWN_RUN_MS);
          if (live) {
            a.kick(1.4);
            addFx("burst", new THREE.Vector3(p.x, p.y, p.z).addScaledVector(UP, 3.4), { height: 2.8, life: 1.1 });
          }
        }
        debug.crown = { champions: [...cue.champions], mode: ev.mode, spots: Object.fromEntries(plan.runs.map((r) => [r.seat, [r.at[0], r.at[1]]])) };
        if (live) {
          cb.current.onSfx("fanfare");
          setTimeout(() => cb.current.onSfx("success"), 450);
          if (photoCall.current) clearTimeout(photoCall.current);
          photoCall.current = setTimeout(() => {
            photoCall.current = null;
            if (stageRef.current.def.id !== "finale_awards") return;
            for (const a of registry.values()) a.bubble(FAMILY_PHOTO_CUE, 4200, true);
            debugHook().photoCue = Date.now();
            cb.current.onSfx("whoosh");
          }, plan.photoAt - now);
        }
      }
    }
    // D-26 Hot Seat: a seat whose phone just picked (or switched) sprints to that coaster now, not at the reveal.
    const moves = livePickMoves(lastCue.current, cue);
    lastCue.current = cue;
    if (moves.length > 0) {
      const fp = stageRef.current.footprints;
      const plan = planScatter({ picks: cue.livePicks }, centers, (x, z) => onDeck(x, z, 0.7, deck.bounds) && clearOf(fp, x, z, CHIBI_RADIUS));
      const moved = new Set(moves.map((m) => m.seat));
      const targets: Record<string, [number, number]> = {};
      for (const t of plan) {
        if (!moved.has(t.seat)) continue;
        targets[t.seat] = [t.at[0], t.at[1]];
        const a = registry.get(t.seat);
        if (!a || a.held) continue;
        a.autoRun.start(t.at, now);
      }
      debug.livePicks = { round: cue.round, at: Date.now(), targets };
    }
  }, [cue, tracker, centers, registry, clock, addFx, deck]);

  // Set swap: drop anyone the new furniture would swallow back onto open deck, cancel runs and rides.
  useLayoutEffect(() => {
    if (firstSet.current) {
      firstSet.current = false;
      return;
    }
    clock.launchAt = null;
    for (const r of riders.current) r.a.hold(false);
    riders.current = [];
    for (const a of registry.values()) {
      a.autoRun.stop();
      const b = a.body();
      const p = b?.translation();
      if (!b || !p) continue;
      if (!clearOf(footprints, p.x, p.z, CHIBI_RADIUS) || !onDeck(p.x, p.z, -0.2, deck.bounds)) {
        b.setTranslation(respawn(b, CHIBI_RADIUS), true);
        b.setLinvel({ x: 0, y: -1, z: 0 }, true);
      }
    }
    addFx("poof", new THREE.Vector3(0.9, DECK_TOP + 1.2, 1.3), { height: 3.4, life: 0.9 });
    cb.current.onSfx("whoosh");
  }, [def.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Act 5: every new cheer flicks the pennants.
  const cheers = cue.quilt?.cheers ?? 0;
  const lastCheers = useRef(cheers);
  useEffect(() => {
    if (cheers > lastCheers.current) clock.cheerAt = clock.wall;
    lastCheers.current = cheers;
  }, [cheers, clock]);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.1);
    const { def: d, cue: c } = stageRef.current;
    clock.wall += dt;
    if (!c.frozen) clock.t += dt;
    const now = performance.now();
    const debug = debugHook();

    // Settled reveal (late join / reload): everyone simply stands on their spot.
    const pend = pendingPlace.current;
    if (pend.spots.size > 0) {
      for (const [seat, at] of pend.spots) {
        const a = registry.get(seat);
        if (!a?.body()) continue;
        a.place(at[0], at[1]);
        pend.spots.delete(seat);
      }
      if (now > pend.until) pend.spots.clear();
    }

    // Act 4 rocket: rumble, climb, carry the fin riders, peel them onto the foreground cloud.
    if (d.id === "act4_save_2026") {
      let state: "pad" | "countdown" | "launching" | "gone" = "pad";
      if (clock.launchAt !== null) {
        const since = clock.wall - clock.launchAt;
        const lift = rocketLift(since);
        clock.rocketY = lift >= ROCKET_GONE_Y ? ROCKET_AWAY : lift;
        state = since < LIFT_DELAY ? "countdown" : lift >= ROCKET_GONE_Y ? "gone" : "launching";
        let i = 0;
        for (const r of riders.current) {
          const b = r.a.body();
          if (!b || r.released) continue;
          if (since < PEEL_AT) {
            b.setTranslation({ x: r.base.x, y: r.base.y + lift, z: r.base.z }, true);
            b.setLinvel({ x: 0, y: 0, z: 0 }, true);
            continue;
          }
          if (!r.hop) {
            r.peeled = true;
            const p = b.translation();
            const from = new THREE.Vector3(p.x, p.y, p.z);
            r.hop = { from, ...peelLaunch(from, d.ledge, i++), at: clock.wall };
            r.a.bubble("🪂 Wheee!", 1600, true);
            cb.current.onSfx("boing");
          }
          // The peel hop is flown on its solved arc (still held), so nothing in the crowded sky can knock it short
          // of the cloud. The rider is let go just above the crown with the arc's falling speed and lands there.
          const end = r.hop.flightMs / 1000 - 1 / 30;
          const t = Math.min(clock.wall - r.hop.at, end);
          const arc = flightAt(r.hop.from, r.hop.v, t);
          b.setTranslation(arc.at, true);
          b.setLinvel({ x: 0, y: 0, z: 0 }, true);
          if (t >= end) {
            r.released = true;
            r.a.hold(false);
            r.a.fling(arc.vel, 0);
          }
        }
      } else {
        clock.rocketY = c.rocket?.launched ? ROCKET_AWAY : 0;
        state = c.rocket?.launched ? "gone" : "pad";
      }
      let landed = 0;
      for (const r of riders.current) {
        // Landed only on real contact: let go, on the crown and caught by the cloud's collider (not falling through).
        const b = r.peeled && !r.landed ? r.a.body() : undefined;
        if (b && hasLandedOnCloud(b.translation(), b.linvel(), d.ledge, r.released)) r.landed = true;
        if (r.landed) landed++;
      }
      debug.rocket = { state, y: clock.rocketY, riders: riders.current.length, peeled: riders.current.filter((r) => r.peeled).length, landed };
    }

    // Finale: a chibi on the red shutter pad takes the family photo (one press per few seconds).
    if (d.shutter && clock.wall - clock.photoAt > 7) {
      for (const a of registry.values()) {
        const p = a.body()?.translation();
        if (!p) continue;
        // On the button itself, or on the cloud right beside it.
        if (Math.hypot(p.x - d.shutter.x, p.z - d.shutter.z) < d.shutter.r + 0.35 && p.y > d.ledge.top - 0.3 && p.y < d.shutter.top + 0.3) {
          clock.photoAt = clock.wall;
          photos.current += 1;
          debug.photos = photos.current;
          a.bubble("📸 SAY LUMPIA!", 2600, true);
          cb.current.onSfx("click");
          cb.current.onPhoto?.();
          break;
        }
      }
    }
  });

  // 👑 QR Moon Monarch: who is standing on the slab right now (polled a few times a second).
  const gl = useThree((s) => s.gl);
  const inspect = useCallback<NonNullable<LobbyDebug["inspect"]>>(
    (id) => {
      const a = registry.get(id);
      if (!a) return null;
      const v = a.body()?.linvel();
      return { input: [a.input.x, a.input.z], held: a.held, autoRun: a.autoRun.active, air: a.air, vel: v ? [v.x, v.y, v.z] : null };
    },
    [registry],
  );
  useFrame(({ clock }, delta) => {
    // Read-only test hook (like window.__kit3d): live chibi positions, so drivers can steer closed-loop.
    const debug = debugHook();
    const mem = (debug.memory ??= { geometries: 0, textures: 0 });
    mem.geometries = gl.info.memory.geometries;
    mem.textures = gl.info.memory.textures;
    const positions = debug.positions;
    debug.inspect = inspect;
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
      <Island position={ORIGIN} room={def.id === "lobby" || !baked} deck={deck} />
      {/* A stable parent for the swappable set: R3F leaves keyed root-level siblings in the scene on unmount. */}
      <group name="stage-slot">
        {def.id === "lobby" || !baked ? (
          <JumpPad position={[JUMP_PAD.x, PAD_CENTER.y, JUMP_PAD.z]} r={JUMP_PAD.r} height={JUMP_PAD.height} pulse={padPulse} />
        ) : (
          <StageSet key={`${def.id}@${deck.scale}`} def={def} baked={baked} colliders={build!.colliders} markers={floorMarkers} cue={cue} clock={clock} deck={deck} />
        )}
      </group>
      <CloudLedge position={[def.ledge.x, def.ledge.top, def.ledge.z]} hx={def.ledge.hx} hz={def.ledge.hz} pulse={cloudPulse} />
      <IslandBody key={`${def.id === "lobby" ? "lobby" : "act"}@${deck.scale}`} def={def} deck={deck} />
      <group visible={!qrTucked}>
        <QrSlab url={joinUrl} snapped={slabSnapped} chaos={SLAB_POSE} onProgress={onProgress} still={still} quake={hold} />
      </group>
      <SlabBody joinUrl={joinUrl} snapped={slabSnapped || qrTucked} still={still} />
      {players.map((p, i) => (
        <LobbyChibi
          key={p.memberId}
          player={p}
          index={i}
          registry={registry}
          hideLabels={qrSnapped}
          guardQr={slabSnapped}
          fallFx={fallFx}
          respawn={respawn}
          stage={stage}
        />
      ))}
      <ChibiCrowd key={crowdCapacity(players.length)} registry={registry} capacity={crowdCapacity(players.length)} />
      <LooseProps key={def.id} toys={def.toys} bodiesRef={propBodies} fallFx={fallFx} respawn={respawn} frozen={cue.frozen} />
      <ContactShadows registry={registry} />
      {fx.map((f) => (
        <FxCard key={f.id} kind={f.kind} position={f.position} height={f.height} flip={f.flip} life={f.life} onDone={() => doneFx(f.id)} />
      ))}
    </>
  );
}

const noop = () => {};

export default function LobbyScene({ expectedPlayers, ...props }: LobbyStageProps) {
  // The deck only ever grows within a mount: a phone dropping out never shrinks the floor under the crowd.
  const peak = useRef(1);
  peak.current = Math.max(peak.current, deckScaleFor(Math.max(props.players.length, expectedPlayers ?? 0)));
  const deck = deckLayout(peak.current);
  const camera = useMemo(() => tierCamera(SET_DEFS[props.cue.set].camera, deck.scale), [props.cue.set, deck.scale]);
  debugHook().deck = { scale: deck.scale, bounds: deck.bounds };
  return (
    <Canvas
      orthographic
      flat
      dpr={[1, 1.5]}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      camera={{ position: CAMERA_POSITION.toArray(), zoom: 36, near: 1, far: 400 }}
    >
      <StageCamera target={camera.target} viewHeight={camera.viewHeight} />
      <SkyClouds aspect={16 / 9} center={CAMERA_TARGET} />
      <Suspense fallback={null}>
        {/* Step physics before every other frame subscriber so the crowd draws this frame's bodies. */}
        <Physics gravity={[0, -GRAVITY, 0]} updatePriority={-1}>
          <World {...props} deck={deck} />
        </Physics>
      </Suspense>
      <TelemetryProbe onSample={noop} />
    </Canvas>
  );
}
