/**
 * One mounted act set (D-22): the furniture as ONE toon mesh + ONE ink hull + crease lines, the painted deck
 * floor (markers, reveal lighting, Goal Bingo quilt), an optional sign board, an animated rig (≤ 8 bodies,
 * 2 calls), Act 2's projector beam and the set's fixed colliders (plus Act 4's kinematic rocket, solid only on
 * its pad).
 *
 * Keyed by set id and deck tier in the scene (`stageSetKey`), so a swap unmounts the previous set and disposes
 * every geometry, texture and material it made. The baked furniture is NOT the set's: the scene owns it
 * (`useBakedSet`), because a deck-tier remount mid-act reuses the same bake. Budget per act set: ≤ 9 draw calls.
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { CuboidCollider, CylinderCollider, RigidBody, type RapierRigidBody } from "@react-three/rapier";
import * as THREE from "three";
import { actSurface } from "../actStageColliders";
import { BASE_DECK, DECK_TOP, type DeckLayout } from "../Island";
import { INK } from "../look";
import { hullGeometry, makeOutlineMaterial, makeRigidOutlineMaterial, makeRigidToonMaterial, makeToonMaterial, merge, rigidBodiesUniform, rigidHullGeometry, tagBody } from "../toon";
import { toTexture } from "../paintings";
import { useOnce, useStable } from "../../lib/useOnce";
import type { StageCue } from "./cue";
import { PAN_BOUNCE, panColliders, type PoseOpts, type SetDef, type StageClock } from "./defs";
import { paintFloor, paintSign, type FloorMarker } from "./floor";
import type { Collider, SetBuild } from "./kit";
import { ROCKET, rocketSolid } from "./rocket";
import { paintRugSigns, rugSignGeometry, rugSigns, signCells } from "./rugSigns";

export interface StaticSet {
  body: THREE.BufferGeometry;
  hull: THREE.BufferGeometry;
  creases: THREE.BufferGeometry;
}

/** Merges a set build into its three static geometries. */
export function bakeSet(b: SetBuild): StaticSet {
  return {
    body: merge([...b.outlined, ...b.plain]),
    hull: hullGeometry(merge(b.outlined)),
    creases: new THREE.EdgesGeometry(merge(b.crisp.length ? b.crisp : b.outlined), 40),
  };
}

/** Disposes a bake's three geometries. */
export function disposeBake(baked: StaticSet): void {
  baked.body.dispose();
  baked.hull.dispose();
  baked.creases.dispose();
}

/**
 * The scene's bake of `build`, owned by the caller: baked once per build, and disposed when the build changes or
 * the caller unmounts. `StageSet` only borrows it, so remounting the set (a deck tier change) keeps it alive.
 */
export function useBakedSet(build: SetBuild | null): StaticSet | null {
  const baked = useMemo(() => (build ? bakeSet(build) : null), [build]);
  useEffect(() => () => void (baked && disposeBake(baked)), [baked]);
  return baked;
}

/** The mounted set's React key: a new set or a new deck tier remounts it (its floor covers the tier). */
export function stageSetKey(def: Pick<SetDef, "id">, deck: Pick<DeckLayout, "scale">): string {
  return `${def.id}@${deck.scale}`;
}

/** A set's rig bodies merged: one toon body + one ink hull (empty hull parts are skipped). */
export function bakeRig(def: SetDef): { body: THREE.BufferGeometry; hull: THREE.BufferGeometry | null } | null {
  if (!def.rig) return null;
  const body: THREE.BufferGeometry[] = [];
  const outlined: THREE.BufferGeometry[] = [];
  def.rig.bodies.forEach((rb, i) => {
    const art = rb.art();
    for (const g of art.body) body.push(tagBody(g, i));
    for (const g of art.outlined) outlined.push(g);
  });
  return { body: merge(body), hull: outlined.length ? rigidHullGeometry(merge(outlined)) : null };
}

const tmpQ = new THREE.Quaternion();
const tmpE = new THREE.Euler();
const tmpP = new THREE.Vector3();
const tmpS = new THREE.Vector3();

function SetColliders({ colliders }: { colliders: readonly Collider[] }) {
  return (
    <RigidBody type="fixed" colliders={false}>
      {colliders.map(([x, y, z, hx, hy, hz], i) => (
        <CuboidCollider key={i} args={[hx, hy, hz]} position={[x, y, z]} friction={0.8} />
      ))}
    </RigidBody>
  );
}

/**
 * Act 4: the rocket's body and near fin, solid while it stands on the pad. Once it climbs, the scene poses the
 * riders itself, so the colliders switch off: a fin rising faster than a peel hop would otherwise catch the
 * peeled rider from below and scrub the hop short of the cloud.
 */
function RocketBody({ clock }: { clock: StageClock }) {
  const body = useRef<RapierRigidBody>(null);
  const at = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    const b = body.current;
    if (!b) return;
    const solid = rocketSolid(clock.rocketY);
    if (b.isEnabled() !== solid) b.setEnabled(solid);
    at.set(ROCKET.x, clock.rocketY, ROCKET.z);
    b.setNextKinematicTranslation(at);
  });
  const h = ROCKET.height;
  const r = ROCKET.radius * 0.85;
  return (
    <RigidBody ref={body} type="kinematicPosition" colliders={false} position={[ROCKET.x, 0, ROCKET.z]}>
      <CuboidCollider args={[r, h / 2 + 0.6, r]} position={[0, ROCKET.padTop + h / 2 + 0.6, 0]} friction={0.6} />
      <CuboidCollider
        args={[ROCKET.finHalfX, 0.11, ROCKET.finLen / 2]}
        position={[0, ROCKET.finTop - 0.11, ROCKET.radius + ROCKET.finLen / 2 - 0.05]}
        friction={0.9}
      />
    </RigidBody>
  );
}

/**
 * Act 5: the two brass scale pans as kinematic dishes riding the rig's tilt, bob and dip. A chibi (or toy)
 * landing on one bounces back up and the pan dips under it.
 */
function ScalePans({ clock, cue }: { clock: StageClock; cue: StageCue }) {
  const bodies = useRef<Array<RapierRigidBody | null>>([null, null]);
  const cueRef = useRef(cue);
  cueRef.current = cue;
  // Initial dish pose only. The frame loop moves the bodies; a new cue must not remount them.
  const rest = useOnce(() => panColliders(clock, cue));
  useFrame(() => {
    panColliders(clock, cueRef.current).forEach((p, i) => bodies.current[i]?.setNextKinematicTranslation({ x: p.at[0], y: p.at[1], z: p.at[2] }));
  });
  return (
    <>
      {rest.map((p, i) => (
        <RigidBody
          key={p.side}
          ref={(b) => void (bodies.current[i] = b)}
          type="kinematicPosition"
          colliders={false}
          position={p.at}
          name={`scale-pan:${p.side < 0 ? "under" : "over"}`}
          onCollisionEnter={({ other }) => {
            const rb = other.rigidBody;
            const me = bodies.current[i];
            if (!rb || !me || rb.translation().y < me.translation().y) return;
            clock.panHitAt[i] = clock.wall;
            const v = rb.linvel();
            if (v.y < PAN_BOUNCE * 0.5) rb.setLinvel({ x: v.x * 0.6, y: PAN_BOUNCE, z: v.z * 0.6 }, true);
          }}
        >
          <CylinderCollider args={[p.hy, p.r]} friction={0.7} />
        </RigidBody>
      ))}
    </>
  );
}

/**
 * DER-74: every answer rug's upright household-item sign, one atlas texture and one camera-facing mesh. Art only: no
 * collider, so chibis walk onto and through the rug corner freely. Repainted when the markers or the reveal change.
 */
function RugSigns({ markers, reveal }: { markers: FloorMarker[]; reveal: StageCue["reveal"] }) {
  const canvas = useMemo(() => document.createElement("canvas"), []);
  const signs = useMemo(() => rugSigns(markers), [markers]);
  // Repaint when the round key or the winning destinations change, not when the cue object is new.
  const stableReveal = useStable(JSON.stringify([reveal?.key, reveal?.correct]), reveal);
  const art = useMemo(() => {
    if (!signs.length) return null;
    const cells = paintRugSigns(canvas, signs, stableReveal);
    const atlas = signCells(signs);
    const map = toTexture(canvas);
    const mat = new THREE.MeshBasicMaterial({ map, alphaTest: 0.5, side: THREE.DoubleSide });
    return { geometry: rugSignGeometry(signs, cells, atlas), mat };
  }, [signs, stableReveal, canvas]);
  useEffect(
    () => () => {
      art?.geometry.dispose();
      art?.mat.map?.dispose();
      art?.mat.dispose();
    },
    [art],
  );
  return art ? <mesh name="rug-signs" geometry={art.geometry} material={art.mat} /> : null;
}

export function StageSet({
  def,
  baked,
  colliders,
  markers,
  cue,
  clock,
  deck = BASE_DECK,
}: {
  def: SetDef;
  /** Borrowed from the scene (`useBakedSet`), which disposes it: never disposed here. */
  baked: StaticSet;
  colliders: readonly Collider[];
  markers: FloorMarker[];
  cue: StageCue;
  clock: StageClock;
  /** The deck tier the floor covers (the scene remounts the set when the tier changes). */
  deck?: DeckLayout;
}) {
  const floor = useMemo(() => actSurface(def.id, deck, DECK_TOP + 0.002), [def.id, deck]);
  useEffect(() => () => floor.dispose(), [floor]);
  const rig = useMemo(() => bakeRig(def), [def]);
  const uniform = useMemo(rigidBodiesUniform, []);
  const canvas = useMemo(() => document.createElement("canvas"), []);
  const mats = useMemo(() => {
    const floor = toTexture(paintFloor(canvas, def.floor!, { markers: [], reveal: null, quilt: null, time: 0 }, deck.bounds));
    return {
      toon: makeToonMaterial(),
      ink: makeOutlineMaterial(2.4),
      crease: new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.5 }),
      floor: new THREE.MeshBasicMaterial({ map: floor }),
      sign: def.sign ? new THREE.MeshBasicMaterial({ map: toTexture(paintSign(def.sign.kind)), transparent: true, alphaTest: 0.4, side: THREE.DoubleSide }) : null,
      rigToon: makeRigidToonMaterial(uniform),
      rigInk: makeRigidOutlineMaterial(uniform, 2.2),
      cone: new THREE.MeshBasicMaterial({
        color: "#FFE6A8",
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    };
  }, [def, canvas, uniform, deck]);
  const cone = useMemo(() => {
    if (!def.cone) return null;
    const { from, dir, len, r } = def.cone;
    const g = new THREE.ConeGeometry(r, len, 18, 1, true);
    g.translate(0, -len / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), new THREE.Vector3(...dir)));
    g.translate(...from);
    return g;
  }, [def]);
  useEffect(
    () => () => {
      for (const m of Object.values(mats)) {
        if (!m) continue;
        (m as THREE.MeshBasicMaterial).map?.dispose();
        m.dispose();
      }
      rig?.body.dispose();
      rig?.hull?.dispose();
      cone?.dispose();
    },
    [mats, rig, cone],
  );

  // Floor repaints only when what it shows changes (markers, reveal lighting, quilt); the quilt also animates.
  const floorKey = JSON.stringify([markers, cue.reveal?.key, cue.reveal?.share, cue.reveal?.correct, cue.quilt]);
  const repaint = useRef<() => void>(() => {});
  repaint.current = () => {
    paintFloor(canvas, def.floor!, { markers, reveal: cue.reveal, quilt: cue.quilt, time: clock.wall }, deck.bounds);
    mats.floor.map!.needsUpdate = true;
  };
  useEffect(() => repaint.current(), [floorKey]);
  const lastPaint = useRef(0);
  const quiltOn = cue.quilt !== null;

  useFrame(() => {
    if (quiltOn && clock.wall - lastPaint.current > 0.12) {
      lastPaint.current = clock.wall;
      repaint.current();
    }
    if (!def.rig) return;
    const set = (i: number, o: PoseOpts = {}) => {
      const pv = def.rig!.bodies[i]!.pivot;
      tmpP.set(pv[0] + (o.dx ?? 0), pv[1] + (o.dy ?? 0), pv[2] + (o.dz ?? 0));
      if (o.q) tmpQ.copy(o.q);
      else tmpQ.setFromEuler(tmpE.set(o.rx ?? 0, o.ry ?? 0, o.rz ?? 0));
      const s = o.s ?? 1;
      tmpS.set((o.sx ?? 1) * s, (o.sy ?? 1) * s, (o.sz ?? 1) * s);
      uniform.value[i]!.compose(tmpP, tmpQ, tmpS);
    };
    def.rig.pose({ clock, cue, set });
  });

  return (
    <group name={`stage-set:${def.id}`}>
      <mesh geometry={baked.body} material={mats.toon} />
      <mesh geometry={baked.hull} material={mats.ink} />
      <lineSegments geometry={baked.creases} material={mats.crease} />
      <mesh material={mats.floor} geometry={floor} />
      {!(def.floor?.quilt && cue.quilt) && <RugSigns markers={markers} reveal={cue.reveal} />}
      {def.sign && mats.sign && (
        <mesh material={mats.sign} position={def.sign.at} rotation={[0, Math.PI / 4, 0]}>
          <planeGeometry args={[def.sign.w, def.sign.h]} />
        </mesh>
      )}
      {rig && <mesh geometry={rig.body} material={mats.rigToon} frustumCulled={false} />}
      {rig?.hull && <mesh geometry={rig.hull} material={mats.rigInk} frustumCulled={false} />}
      {cone && <mesh geometry={cone} material={mats.cone} renderOrder={2} />}
      <SetColliders colliders={colliders} />
      {def.id === "act4_save_2026" && <RocketBody clock={clock} />}
      {def.id === "act5_wrapped_bingo" && <ScalePans clock={clock} cue={cue} />}
    </group>
  );
}
