import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TomatoVolley } from "./TomatoVolley";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { CuboidCollider, CylinderCollider, Physics, RigidBody, useRapier, type RapierCollider, type RapierRigidBody } from "@react-three/rapier";
import * as THREE from "three";
import type { LobbyEmoteKind } from "@rewind-rumble/protocol";
import { blastOf, chibiBlastVelocity, FALL_SUPPORT_Y, morphState, propBlastVelocity, type QrMorphState } from "../../lib/lobbyMath";
import { useOnce, useStable } from "../../lib/useOnce";
import { CloudLedge, SkyClouds } from "../../kit3d/Clouds";
import { FxCard, type FxKind } from "../../kit3d/Fx";
import { DECK_TOP, deckLayout, deckScaleFor, JUMP_PAD, type DeckLayout } from "../../kit3d/Island";
import { galaColumn, actDecorColliders, actDiscs, insideActPlatform } from "../../kit3d/actStageColliders";
import { islandColliders, supportGap, SUPPORT_BALL_RADIUS } from "../../kit3d/islandColliders";
import { clipRect, markerPlan } from "../../kit3d/sets/pads";
import { rn } from "../../kit3d/sets/choreo";
import { SOLE_CLEARANCE } from "../../kit3d/Chibi";
import { BadgeDeclutter } from "./BadgeDeclutter";
import { clearOf, newClock, SET_DEFS, setFootprints, type SetDef } from "../../kit3d/sets/defs";
import { StageDirector, type DirectorDebug } from "../../kit3d/sets/director";
import type { FloorMarker } from "../../kit3d/sets/floor";
import { signFor } from "../../kit3d/sets/rugSigns";
import { hasLandedOnCloud, LIFT_DELAY, PEEL_AT, peelLaunch, peelRelease, PEEL_RELEASE_EARLY, ROCKET_AWAY, ROCKET_GONE_Y, rocketLift } from "../../kit3d/sets/rocket";
import { stageSetKey, StageSet, useBakedSet } from "../../kit3d/sets/StageSet";
import { setTier, stageDecks, type SetTier } from "../../kit3d/sets/layoutTier";
import { JumpPad } from "../../kit3d/JumpPad";
import { QrSlab, slabBob, useQrCity } from "../../kit3d/QrSlab";
import { cameraOffset, StageCamera, type CameraOffset } from "../../kit3d/StageCamera";
import { TelemetryProbe } from "../../kit3d/Telemetry";
import { fxAtlas } from "../../kit3d/fxAtlas";
import { CAMERA_POSITION, RIGHT, UP } from "../../kit3d/stage";
import { ChibiCrowd } from "./ChibiCrowd";
import { SHADOW_CAPACITY, writeContactShadows } from "./contactShadows";
import { crowdCapacity } from "./crowdSlots";
import { CHIBI_RADIUS, LobbyChibi, type AvatarRegistry, type AvatarRuntime, type FallFx, type FallSample, type StageRuntime } from "./LobbyChibi";
import { ActStagePlatform } from "../../kit3d/ActStagePlatform";
import { LobbyIsland } from "../../kit3d/LobbyIsland";
import { lobbyIslandColliders, insidePlaza, SLOPE_FRICTION } from "../../kit3d/lobbyIslandColliders";
import { LobbyPlayground, toyBlocks, type Playground } from "./LobbyPlayground";
import { SkyWorld } from "../../kit3d/SkyWorld";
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
import { YEET_HANG_MS, YEET_WINDUP_MS, YeetWindup, type YeetHold } from "./yeetWindup";
import { CameraShake, SHAKE_MS, SHOCKWAVE_SECONDS, YeetShockwave } from "./YeetShockwave";
import { impactAllowed, useLobbyStill } from "./motion";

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

/** Where the D-28 yeet shockwave blasts from: the moon's dome, a little above its rim. */
const SHOCKWAVE_CENTER = SLAB_POSE.position.clone().addScaledVector(UP, 1.4);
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
    const refs = colliders.current;
    return () => { refs.length = 0; };
  }, []);
  useEffect(() => {
    colliders.current.length = shapes.length;
    for (const c of colliders.current) {
      if (c?.isValid()) c.setEnabled(!snapped);
    }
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

function LobbyIslandBody({ deck, def }: { deck: DeckLayout; def: SetDef }) {
  const { boxes, discs, slopes } = useMemo(() => lobbyIslandColliders(deck, def.ledge), [deck, def]);
  return (
    <RigidBody type="fixed" colliders={false}>
      {boxes.map((c, i) => (
        <CuboidCollider key={"box" + i} {...c} />
      ))}
      {discs.map((c, i) => (
        <CylinderCollider key={"disc" + i} {...c} friction={0.8} />
      ))}
      {slopes.map((c, i) => (
        <CuboidCollider key={"ramp" + i} {...c} friction={SLOPE_FRICTION} />
      ))}
    </RigidBody>
  );
}

function IslandBody({ def, deck }: { def: SetDef; deck: DeckLayout }) {
  // Every collider's props come from `islandColliders` as they are (the Rapier tests step the same list).
  const colliders = useMemo(() => islandColliders(def.id === "lobby", deck, def.ledge), [def, deck]);
  return (
    <RigidBody type="fixed" colliders={false}>
      {colliders.map((c, i) => (
        <CuboidCollider key={i} {...c} />
      ))}
    </RigidBody>
  );
}

function ActStageBody({ def, deck }: { def: SetDef; deck: DeckLayout }) {
  // Keep IslandBody's posts and ledge grip. Only its first cuboid (the
  // rectangular ground) is replaced by the inscribed floor discs.
  const posts = useMemo(() => {
    const [x, z] = galaColumn(deck);
    const baseColliders = deck.baseColliders.slice(1).map((box, i) =>
      def.id === "finale_awards" && i === 1 ? ([x, box[1], z, box[3], box[4], box[5]] as const) : box,
    );
    return { ...deck, baseColliders };
  }, [deck, def.id]);
  return (
    <>
      <IslandBody def={def} deck={posts} />
      <RigidBody type="fixed" colliders={false}>
        {actDecorColliders(def.id, deck).map((box, i) => (
          <CuboidCollider key={"decor" + i} {...box} friction={0.8} />
        ))}
        {actDiscs(def.id, deck).map(({ x, z, r }, i) => (
          <CylinderCollider key={i} args={[1.2, r]} position={[x, DECK_TOP - 1.2, z]} friction={0.8} />
        ))}
      </RigidBody>
    </>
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
  readonly tomatoes?: Readonly<{ thrown: number; hits: number; glassSplats: number }>;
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
  /**
   * D-26 Hot Seat: the last live-pick sprint (seats whose pick appeared or changed, and their spots), and every spot
   * each seat was handed this round, in order (`history`).
   */
  livePicks?: DirectorDebug["livePicks"];
  /** The renderer's live GPU resources (`gl.info.memory`), so drivers can catch a set swap that leaks. */
  memory?: { geometries: number; textures: number };
  /**
   * 👑 the scene's latest QR Moon Monarch rider decision (every 0.3 s): who rides, and the positions it judged
   * (#117), so a driver reads "on the slab" from the TV's own rule (live bob included) instead of re-deriving it.
   */
  slab?: { riders: string[]; positions: Record<string, [number, number, number]> };
  /** Stick messages the scene applied, per member id (drivers tell "never arrived" from "arrived but stuck"). */
  moves?: Record<string, number>;
  /** D-29: the badge declutter pass's smoothed and worst per-frame cost (ms). */
  badgeMs?: number;
  badgeMaxMs?: number;
  /** D-29: each answer pad on screen: its upright sign's letter cap height and badge width (CSS px, DER-74) and the pad's screen bounds. */
  pads?: () => Array<{ key: string; label: string; letterPx: number; letterWPx: number; rect: [number, number, number, number] }>;
  /** D-29: each chibi's sole height above the plank deck (world units; ~0 while standing on the deck). */
  feet?: () => Record<string, number>;
  /** One chibi's control state: stick, rocket hold, reveal auto-run and velocity. */
  inspect?: (id: string) => { input: [number, number]; held: boolean; autoRun: boolean; holding: boolean; air: number; vel: [number, number, number] | null } | null;
}

/**
 * #121: the slab rider snapshot (`__rrLobby.slab`, every judged position each 0.3 s) is test-only: dev builds, or a
 * TV opened with `?verify=1` (the verify skill's lobby journey). A party TV never allocates it.
 */
const SLAB_SNAPSHOT = import.meta.env.DEV || (typeof location !== "undefined" && new URLSearchParams(location.search).has("verify"));

/** `window.__rrLobby`: test-only, read-only view of the live world (positions keyed by member id). */
function debugHook(): LobbyDebug {
  const w = window as unknown as { __rrLobby?: LobbyDebug };
  return (w.__rrLobby ??= { positions: {}, falls: [], props: [], propVel: [] });
}

/** D-26: the TV may pass the expected roster (everyone invited), so the deck is sized before they all join. */
export type LobbyStageProps = LobbySceneProps & { expectedPlayers?: number };

/** A rider can rest across a QR step edge while the shadow ray sees the lower step. */
export function inspectBody(world: Parameters<typeof supportGap>[0], ball: Parameters<typeof supportGap>[1], body: RapierRigidBody) {
  const v = body.linvel();
  return { air: supportGap(world, ball, body, 40) ?? 40, vel: [v.x, v.y, v.z] as [number, number, number] };
}

function World({
  players,
  joinUrl,
  qrSnapped,
  qrTucked,
  handleRef,
  onRiders,
  onMorph,
  onReady,
  onSfx,
  cue,
  onPhoto,
  deck: liveDeck,
  shake,
}: LobbySceneProps & { deck: DeckLayout; shake: CameraOffset }) {
  const launch = useRef<((a: AvatarRuntime, glass: boolean) => void) | null>(null);
  const stats = useMemo(() => ({ thrown: 0, hits: 0, glassSplats: 0 }), []);
  useEffect(() => {
    Object.defineProperty(debugHook(), "tomatoes", { configurable: true, get: () => ({ ...stats }) });
  }, [stats]);
  const registry = useMemo<AvatarRegistry>(() => new Map(), []);
  const [fx, setFx] = useState<FxItem[]>([]);
  const fxId = useRef(0);
  const ridersKey = useRef("");
  const riderClock = useRef(0);
  const morph = useRef(qrSnapped ? 1 : 0);
  const lastMorph = useRef<QrMorphState | null>(null);
  // Live: toggling reduced motion with /tv open stills the moon now and suppresses the next snap's impact.
  const still = useLobbyStill();
  const cb = useRef({ onRiders, onSfx, onMorph, onPhoto });
  cb.current = { onRiders, onSfx, onMorph, onPhoto };

  // --- D-22 stage set: furniture, toys, colliders and choreography swap per show phase.
  const def = SET_DEFS[cue.set];
  // #99: the deck grows the moment a guest joins, but the set's furniture and rugs keep the tier the set loaded
  // with (`layout`) until the next set swap: nothing moves under a chibi standing on, in or beside it.
  const tier = useRef<SetTier | null>(null);
  tier.current = setTier(tier.current, cue.set, liveDeck.scale);
  const { deck, layout } = stageDecks(tier.current, liveDeck.scale);
  const build = useMemo(() => def.build?.(layout) ?? null, [def, layout]);
  // The scene owns the baked furniture (disposed when the set changes or the scene unmounts), never `StageSet`:
  // a deck-tier remount of the set mid-act must not free geometry the new mount still draws.
  const baked = useBakedSet(build);
  const footprints = useMemo(() => {
    const existing = setFootprints(def, build, deck);
    return def.id === "lobby" ? [...existing, ...toyBlocks(deck).map(([x, , z, w, , d]) => [x, z, w, d] as const)] : existing;
  }, [def, build, deck]);
  const stageRef = useRef({ def, footprints, radii: toyRadii(def.toys), cue, deck });
  stageRef.current = { def, footprints, radii: stageRef.current.def === def ? stageRef.current.radii : toyRadii(def.toys), cue, deck };
  const stage = useOnce<StageRuntime>(() => ({ ledge: def.ledge, pad: def.pad }));
  stage.ledge = def.ledge;
  stage.pad = def.pad;
 const play = useMemo<Playground>(() => ({ room: deck.room, fired: -Infinity, spawn: () => {}, sound: (s) => cb.current.onSfx(s) }), [deck.room]);
 stage.play = def.id === "lobby" && !cue.frozen ? play : undefined;
  const clock = useMemo(newClock, []);
  const markersKey = JSON.stringify(cue.markers);
  const markers = useStable(markersKey, cue.markers);
  const plan = useMemo(
    () => markerPlan(markers, def.textSpot, layout),
    [markers, def, layout],
  );
  // D-29 test hooks: the pads' letters as drawn (projected to CSS px) and every chibi's sole height.
  const getThree = useThree((st) => st.get);
  useEffect(() => {
    const debug = debugHook();
    const v = new THREE.Vector3();
    const project = (p: THREE.Vector3) => {
      const { camera, size } = getThree();
      v.copy(p).project(camera);
      return [((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height] as const;
    };
    const px = (r: number, n: number) => {
      const [x, z] = rn(r, n);
      return project(new THREE.Vector3(x, DECK_TOP, z));
    };
    debug.pads = () =>
      markers.flatMap((m, i) => {
        const pad = plan.pads[m.key];
        if (!pad) return [];
        // DER-74: the letter stands upright on the rug's sign, facing the camera.
        const sign = signFor(m.key, m.label, i, pad.lane);
        const at = (dx: number, dy: number) => project(new THREE.Vector3(sign.at[0], DECK_TOP, sign.at[1]).addScaledVector(RIGHT, dx).addScaledVector(UP, dy));
        const corners = [pad.lane, pad.bed].flatMap((q) => clipRect(q)).map(([r, n]) => px(r, n));
        return [
          {
            key: m.key,
            label: m.label,
            letterPx: +(at(0, sign.badge.y - sign.cap / 2)[1] - at(0, sign.badge.y + sign.cap / 2)[1]).toFixed(1),
            letterWPx: +(at(sign.badge.w / 2, 0)[0] - at(-sign.badge.w / 2, 0)[0]).toFixed(1),
            rect: [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))].map((q) => +q.toFixed(1)) as [number, number, number, number],
          },
        ];
      });
    debug.feet = () => {
      const out: Record<string, number> = {};
      for (const a of registry.values()) {
        const b = a.body();
        if (b) out[a.id] = +(b.translation().y + SOLE_CLEARANCE - DECK_TOP).toFixed(3);
      }
      return out;
    };
  }, [plan, getThree, registry, markers]);
  const floorMarkers = useMemo<FloorMarker[]>(
    () => markers.flatMap((m) => (plan.centers[m.key] ? [{ key: m.key, label: m.label, at: plan.centers[m.key]!, pad: plan.pads[m.key] }] : [])),
    [plan, markers],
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
  const [hold, setHold] = useState<YeetHold | false>(false);
  const launchRiders = useRef<() => void>(() => {});
  const onLaunched = useRef<(launched: number, memberIds: string[]) => void>(() => {});
  // D-28: the launch's shockwave + camera shake (performance.now() of the last launch, 0 = none yet).
  const [impactAt, setImpactAt] = useState(0);
  const [impactLive, setImpactLive] = useState(false);
  useEffect(() => {
    if (!impactAt) return;
    setImpactLive(true);
    const t = setTimeout(() => setImpactLive(false), Math.max(SHOCKWAVE_SECONDS * 1000, SHAKE_MS) + 80);
    return () => clearTimeout(t);
  }, [impactAt]);
  const snappedNow = useRef(qrSnapped);
  snappedNow.current = qrSnapped;
  const [windup] = useState(
    () =>
      new YeetWindup({
        setHold: (h, phase) => setHold(h ? (phase ?? "windup") : false),
        launch: () => launchRiders.current(),
        snapped: () => snappedNow.current,
        windupMs: YEET_WINDUP_MS,
        hangMs: YEET_HANG_MS,
      }),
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
      const spot = respawnPoint({
        radius: radius + SPAWN_MARGIN,
        occupied,
        ...(stageRef.current.def.id === "lobby" ? { center: [1.72, 2.14] as const } : {}),
        clear: (x, z, m) =>
          (stageRef.current.def.id === "lobby"
            ? insidePlaza(dk, x, z, Math.max(m, radius)) && x > 0.92 && z > 0.98
            : insideActPlatform(stageRef.current.def.id, dk, x, z, Math.max(m, radius))) && clearOf(fp, x, z, m),
        bounds: dk.bounds,
      });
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
    const emote = (memberId: string, kind: LobbyEmoteKind, glass = false) => {
      const a = registry.get(memberId);
      const b = a?.body();
      if (!a || !b) return;
      const p = b.translation();
      const at = new THREE.Vector3(p.x, p.y, p.z);
      switch (kind) {
        case "tomato":
          launch.current?.(a, glass);
          return;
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
          const { radius } = blastOf(mega);
          for (const other of registry.values()) {
            if (other === a) continue;
            const ob = other.body();
            if (!ob) continue;
            const op = ob.translation();
            const next = chibiBlastVelocity(ob.linvel(), op.x - p.x, op.z - p.z, mega);
            if (!next) continue;
            ob.setLinvel(next, true);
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
      glassImpact: () => { stats.glassSplats++; },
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
    // D-28 Smash-style launch: rocket every rider OUTWARD (away from the screen centre, where the QR card is about
    // to land) on a high arc with a fast tumble, so the room watches them fly off the right and top edges during the
    // post-launch hang. Shockwave ring + star sparks + camera shake on the moon; speed puffs on each flyer.
    launchRiders.current = () => {
      const center = SLAB_POSE.position;
      const aboard = riders();
      aboard.forEach((a, i) => {
        const b = a.body();
        if (!b) return;
        const p = b.translation();
        // Mostly screen-right (the moon sits right of the card), fanned up and to the back by seat.
        const fan = (i % 3) - 1;
        const out = new THREE.Vector3(p.x - center.x, 0, p.z - center.z);
        const radial = out.lengthSq() > 0.01 ? out.normalize() : GROUND_RIGHT.clone();
        const dir = GROUND_RIGHT.clone().multiplyScalar(1.4).addScaledVector(radial, 0.5).addScaledVector(GROUND_AWAY, 0.45 * fan).normalize();
        b.setLinvel({ x: dir.x * 15, y: 22 + 2.5 * Math.abs(fan), z: dir.z * 15 }, true);
        a.kick(3.2);
        a.act("yeet", 1900, 0.032);
        a.bubble("😱 YEET!", 1700, true);
        if (i < 2) addFx("speed", new THREE.Vector3(p.x, p.y, p.z).addScaledVector(GROUND_RIGHT, -1.2).addScaledVector(UP, 1.2), { height: 1.9, life: 0.8, flip: true });
      });
      addFx("burst", center.clone().addScaledVector(UP, 2.2), { height: 5.4, life: 1.1 });
      addFx("poof", center.clone().addScaledVector(UP, 1.2).addScaledVector(GROUND_RIGHT, 1.6), { height: 2.6, life: 0.8 });
      if (impactAllowed()) setImpactAt(performance.now());
      cb.current.onSfx("whoosh");
      setTimeout(() => cb.current.onSfx("boing"), 140);
      onLaunched.current(aboard.length, aboard.map((a) => a.id));
    };
    return () => {
      handleRef.current = null;
    };
  }, [registry, handleRef, addFx, windup, stats]);

  // --- D-22 cue events: set swaps, reveal scatters, the rocket launch, the champions' crowning and Hot Seat live
  // picks, applied in ONE ordered pass (`StageDirector`): a swap cancels the old act's sprints before the new cue
  // starts its own, so entering the Finale with champions keeps their podium sprint.
  const [director] = useState(() => new StageDirector());
  useEffect(() => () => director.dispose(), [director]);
  const photos = useRef(0);
  // A layout effect, not a passive one: `stageRef` hands the new cue to useFrame at render, so the clock (launchAt,
  // revealAt, riders) must be in step before the next frame, or a launch shows one frame of a settled "gone" rocket.
  useLayoutEffect(() => {
    director.apply(cue, {
      registry,
      clock,
      stage: () => stageRef.current,
      plan,
      respawn,
      addFx,
      sfx: (name) => cb.current.onSfx(name),
      debug: debugHook(),
      radius: CHIBI_RADIUS,
      now: performance.now(),
    });
  }, [cue, director, plan, registry, clock, addFx, respawn, deck]);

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
    const pend = director.pendingPlace;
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
        for (const r of director.riders) {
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
          const end = r.hop.flightMs / 1000 - PEEL_RELEASE_EARLY;
          const t = Math.min(clock.wall - r.hop.at, end);
          const arc = flightAt(r.hop.from, r.hop.v, t);
          b.setTranslation(arc.at, true);
          b.setLinvel({ x: 0, y: 0, z: 0 }, true);
          if (t >= end) {
            r.released = true;
            r.a.hold(false);
            r.a.fling(peelRelease(arc.vel), 0);
          }
        }
      } else {
        clock.rocketY = c.rocket?.launched ? ROCKET_AWAY : 0;
        state = c.rocket?.launched ? "gone" : "pad";
      }
      let landed = 0;
      for (const r of director.riders) {
        // Landed only on real contact: let go, on the crown and caught by the cloud's collider (not falling through).
        const b = r.peeled && !r.landed ? r.a.body() : undefined;
        if (b && hasLandedOnCloud(b.translation(), b.linvel(), d.ledge, r.released)) r.landed = true;
        if (r.landed) landed++;
      }
      debug.rocket = { state, y: clock.rocketY, riders: director.riders.length, peeled: director.riders.filter((r) => r.peeled).length, landed };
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
  const { world, rapier } = useRapier();
  const ball = useMemo(() => new rapier.Ball(SUPPORT_BALL_RADIUS), [rapier]);
  const inspect = useCallback<NonNullable<LobbyDebug["inspect"]>>(
    (id) => {
      const a = registry.get(id);
      const body = a?.body();
      if (!a || !body) return null;
      return { input: [a.input.x, a.input.z], held: a.held, autoRun: a.autoRun.active, holding: a.autoRun.holding !== null, ...inspectBody(world, ball, body) };
    },
    [registry, world, ball],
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
    const judged: Record<string, [number, number, number]> | null = SLAB_SNAPSHOT ? {} : null;
    if (morph.current === 0) {
      const bob = slabBob(clock.elapsedTime);
      for (const a of registry.values()) {
        const b = a.body();
        if (!b) continue;
        const p = b.translation();
        if (judged) judged[a.id] = [p.x, p.y, p.z];
        if (isRidingSlab(toSlabLocal(tmp.set(p.x, p.y, p.z), bob, local))) riders.push(a.id);
      }
    }
    riders.sort();
    if (judged) debug.slab = { riders: [...riders], positions: judged };
    const key = riders.join("|");
    if (key !== ridersKey.current) {
      ridersKey.current = key;
      cb.current.onRiders(riders);
    }
  });

  return (
    <>
      <TomatoVolley registry={registry} bounds={deck.bounds} launch={launch} sound={onSfx} stats={stats}
        burst={at => addFx("burst", at, { height: 2.8, life: 0.6 })} />
      <group name="platform-slot">
        <SkyWorld center={CAMERA_TARGET} />
        {def.id === "lobby" && <LobbyPlayground play={play} />}
        <directionalLight
          castShadow
          position={[6, 14, 8]}
          shadow-mapSize={[1024, 1024]}
          shadow-camera-left={-18}
          shadow-camera-right={18}
          shadow-camera-bottom={-18}
          shadow-camera-top={18}
          shadow-normalBias={0.025}
        />
        {def.id === "lobby" ? <LobbyIsland deck={deck} /> : <ActStagePlatform setId={def.id} deck={deck} />}
      </group>
      {/* A stable parent for the swappable set: R3F leaves keyed root-level siblings in the scene on unmount. */}
      <group name="stage-slot">
        {def.id === "lobby" || !baked ? (
          <JumpPad position={[JUMP_PAD.x, PAD_CENTER.y, JUMP_PAD.z]} r={JUMP_PAD.r} height={JUMP_PAD.height} pulse={padPulse} />
        ) : (
          <StageSet
            key={stageSetKey(def, deck)}
            def={def}
            baked={baked}
            colliders={build!.colliders}
            markers={floorMarkers}
            cue={cue}
            clock={clock}
            deck={deck}
          />
        )}
      </group>
      <CloudLedge position={[def.ledge.x, def.ledge.top, def.ledge.z]} hx={def.ledge.hx} hz={def.ledge.hz} pulse={cloudPulse} />
      {def.id === "lobby" ? <LobbyIslandBody key={deck.scale} def={def} deck={deck} /> : <ActStageBody key={def.id + deck.scale} def={def} deck={deck} />}
      <group visible={!qrTucked}>
        <QrSlab url={joinUrl} snapped={slabSnapped} chaos={SLAB_POSE} onProgress={onProgress} still={still} quake={hold === "windup"} />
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
      <BadgeDeclutter registry={registry} debug={debugHook()} />
      <LooseProps
        registry={registry}
        play={stage.play}
        key={def.id}
        toys={def.toys}
        bodiesRef={propBodies}
        fallFx={fallFx}
        respawn={respawn}
        frozen={cue.frozen}
      />
      <ContactShadows registry={registry} />
      {impactLive && !still && (
        <>
          <YeetShockwave at={impactAt} center={SHOCKWAVE_CENTER} />
          <CameraShake at={impactAt} offset={shake} />
        </>
      )}
      {fx.map((f) => (
        <FxCard key={f.id} kind={f.kind} position={f.position} height={f.height} flip={f.flip} life={f.life} onDone={() => doneFx(f.id)} />
      ))}
    </>
  );
}

const noop = () => {};

export function listenForWebGLContext(canvas: EventTarget, onLost?: () => void, onRestored?: () => void) {
  const lost = (event: Event) => {
    event.preventDefault();
    console.warn("3D lobby lost its WebGL context, waiting for restoration");
    onLost?.();
  };
  const restored = () => onRestored?.();
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restored);
  return () => {
    canvas.removeEventListener("webglcontextlost", lost);
    canvas.removeEventListener("webglcontextrestored", restored);
  };
}

function WebGLContextGuard({ onLost, onRestored }: { onLost?: () => void; onRestored?: () => void }) {
  const gl = useThree((s) => s.gl);
  useEffect(() => listenForWebGLContext(gl.domElement, onLost, onRestored), [gl, onLost, onRestored]);
  return null;
}

export default function LobbyScene({ expectedPlayers, onContextLost, onContextRestored, ...props }: LobbyStageProps) {
  // The deck only ever grows within a mount: a phone dropping out never shrinks the floor under the crowd.
  const peak = useRef(1);
  peak.current = Math.max(peak.current, deckScaleFor(Math.max(props.players.length, expectedPlayers ?? 0)));
  const deck = deckLayout(peak.current);
  const camera = useMemo(() => tierCamera(SET_DEFS[props.cue.set].camera, deck.scale), [props.cue.set, deck.scale]);
  debugHook().deck = { scale: deck.scale, bounds: deck.bounds };
  // The yeet's camera shake, layered on the stage camera's base pose (never written into it).
  const shake = useMemo(cameraOffset, []);
  return (
    <Canvas
      shadows={{ type: THREE.PCFSoftShadowMap, enabled: true }}
      orthographic
      flat
      dpr={[1, 1.5]}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      camera={{ position: CAMERA_POSITION.toArray(), zoom: 36, near: 1, far: 400 }}
    >
      <WebGLContextGuard onLost={onContextLost} onRestored={onContextRestored} />
      <StageCamera target={camera.target} viewHeight={camera.viewHeight} shake={shake} />
      <SkyClouds aspect={16 / 9} center={CAMERA_TARGET} />
      <Suspense fallback={null}>
        {/* Step physics before every other frame subscriber so the crowd draws this frame's bodies. */}
        <Physics gravity={[0, -GRAVITY, 0]} updatePriority={-1}>
          <World {...props} deck={deck} shake={shake} />
        </Physics>
      </Suspense>
      <TelemetryProbe onSample={noop} />
    </Canvas>
  );
}
