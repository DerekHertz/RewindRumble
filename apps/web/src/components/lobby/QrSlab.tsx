/**
 * D-14 Physical 3D Morphing QR: the real module matrix of the room's `joinUrl`, built as a floating
 * cel-shaded slab (not a 2D popup).
 *
 * - Chaos mode: the slab hovers at a jaunty tilt beside the deck with a solid kinematic Rapier collider
 *   (bobbleheads can jump on and fight for 👑 QR Moon Monarch). Dark modules grow into a mini city of
 *   towers, cubes, golden pine trees and floating stars.
 * - Snapped: the same slab flies in front of the camera with the camera's quaternion (dead flat, zero
 *   skew) while every tower retracts flush and the trees/stars shrink away, leaving unlit `#1F1D36`
 *   modules on a `#FFFFFF` quiet-zone slab that a phone can scan straight off the TV.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, type MutableRefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { RoundedBox } from "@react-three/drei";
import { CuboidCollider, RigidBody, type RapierCollider, type RapierRigidBody } from "@react-three/rapier";
import * as THREE from "three";
import { NEUTRALS, TOY_RAMPS } from "@rewind-rumble/design-system";
import {
  advanceMorph,
  decorScale,
  easeInOutCubic,
  flatViewDistance,
  moduleCenter,
  moduleHeight,
  morphState,
  QR_QUIET_ZONE,
  qrDecor,
  qrMatrix,
  type QrModuleDecor,
  type QrMorphState,
} from "../../lib/lobbyMath";
import { Ink, LINE_THIN, Toon } from "../toy/toyParts";

/** World size of the white quiet-zone square (modules + 4-module margin). */
export const SLAB_SIZE = 6.2;
const RIM = 0.5;
const THICK = 0.5;
/** Share of the smaller screen dimension the snapped slab (rim included) fills. */
const FLAT_FILL = 0.7;

export const ORBIT_POS = new THREE.Vector3(11.3, 1.25, -0.4);
/** Lay the slab flat (local +Z → world up), then give it a jaunty isometric tilt. */
export const ORBIT_QUAT = new THREE.Quaternion()
  .setFromEuler(new THREE.Euler(0, -0.32, 0))
  .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.07, 0, 0.09)))
  .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2));
const ORBIT_EULER = new THREE.Euler().setFromQuaternion(ORBIT_QUAT);

export interface QrSlabApi {
  /** World → slab-local (physical orbit pose: x/y across the face, z = height above the top). */
  toLocal(world: THREE.Vector3, out: THREE.Vector3): THREE.Vector3;
  /** World position of the centre of the slab's top face in its orbit pose. */
  center(out: THREE.Vector3): THREE.Vector3;
  /** 0 = chaos, 1 = flat. */
  progress(): number;
}

const TOWER_COLORS = [TOY_RAMPS.lavender[500], TOY_RAMPS.sky[500], TOY_RAMPS.coral[500], TOY_RAMPS.peach[500], TOY_RAMPS.berry[300]];
const CUBE_COLORS = [TOY_RAMPS.mint[500], TOY_RAMPS.sunbeam[500], TOY_RAMPS.tangerine[500]];
const TRUNK = "#8B5A2B";

function towerColor(d: QrModuleDecor): string {
  switch (d.kind) {
    case "finder":
      return NEUTRALS.twilight[700];
    case "tower":
      return TOWER_COLORS[Math.floor(d.seed * 997) % TOWER_COLORS.length]!;
    case "cube":
      return CUBE_COLORS[Math.floor(d.seed * 991) % CUBE_COLORS.length]!;
    case "tree":
      return TRUNK;
    case "star":
      return NEUTRALS.twilight[600];
  }
}

function starGeometry(): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const r = i % 2 === 0 ? 0.5 : 0.22;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.16, bevelEnabled: false });
  g.translate(0, 0, -0.08);
  // Stand the star upright on the slab (its face perpendicular to the slab surface).
  g.rotateX(Math.PI / 2);
  return g;
}

const m4 = new THREE.Matrix4();
const pos = new THREE.Vector3();
const quat = new THREE.Quaternion();
const scl = new THREE.Vector3();
const color = new THREE.Color();
const SPIN_AXIS = new THREE.Vector3(0, 0, 1);

export function QrSlab({
  joinUrl,
  snapped,
  onMorph,
  apiRef,
}: {
  joinUrl: string;
  snapped: boolean;
  onMorph: (state: QrMorphState) => void;
  apiRef: MutableRefObject<QrSlabApi | null>;
}) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const matrix = useMemo(() => qrMatrix(joinUrl), [joinUrl]);
  const decor = useMemo(() => qrDecor(matrix), [matrix]);
  const trees = useMemo(() => decor.filter((d) => d.kind === "tree"), [decor]);
  const stars = useMemo(() => decor.filter((d) => d.kind === "star"), [decor]);
  const ms = SLAB_SIZE / (matrix.size + 2 * QR_QUIET_ZONE);

  const group = useRef<THREE.Group>(null);
  const tiles = useRef<THREE.InstancedMesh>(null);
  const towers = useRef<THREE.InstancedMesh>(null);
  const treeMesh = useRef<THREE.InstancedMesh>(null);
  const starMesh = useRef<THREE.InstancedMesh>(null);
  const body = useRef<RapierRigidBody>(null);
  const collider = useRef<RapierCollider>(null);
  const progress = useRef(0);
  const drawnAt = useRef(-1);
  const lastState = useRef<QrMorphState | null>(null);
  const starGeom = useMemo(starGeometry, []);
  /** Pine tree cone pointing out of the slab face (+Z). */
  const coneGeom = useMemo(() => new THREE.ConeGeometry(0.5, 1, 7).rotateX(Math.PI / 2), []);
  useEffect(
    () => () => {
      starGeom.dispose();
      coneGeom.dispose();
    },
    [starGeom, coneGeom],
  );

  const orbit = useMemo(
    () => ({ pos: ORBIT_POS.clone(), matrix: new THREE.Matrix4(), inverse: new THREE.Matrix4(), flatPos: new THREE.Vector3(), fwd: new THREE.Vector3() }),
    [],
  );
  const updateOrbit = (bob: number) => {
    orbit.pos.copy(ORBIT_POS).setY(ORBIT_POS.y + bob);
    orbit.matrix.compose(orbit.pos, ORBIT_QUAT, scl.set(1, 1, 1));
    orbit.inverse.copy(orbit.matrix).invert();
  };
  updateOrbit(0);

  apiRef.current = {
    toLocal: (world, out) => out.copy(world).applyMatrix4(orbit.inverse),
    center: (out) => out.copy(orbit.pos),
    progress: () => progress.current,
  };
  useEffect(() => () => void (apiRef.current = null), [apiRef]);

  // Static flat ink tiles: these are what the phone camera reads once the city retracts.
  useLayoutEffect(() => {
    const mesh = tiles.current;
    if (!mesh) return;
    decor.forEach((d, i) => {
      const [x, y] = moduleCenter(matrix.size, d.row, d.col, ms);
      m4.compose(pos.set(x, y, 0.012), quat.identity(), scl.set(ms * 1.002, ms * 1.002, 0.01));
      mesh.setMatrixAt(i, m4);
    });
    mesh.instanceMatrix.needsUpdate = true;
    const tw = towers.current;
    if (tw) {
      decor.forEach((d, i) => tw.setColorAt(i, color.set(towerColor(d))));
      if (tw.instanceColor) tw.instanceColor.needsUpdate = true;
    }
    drawnAt.current = -1;
  }, [decor, matrix.size, ms]);

  const drawCity = (t: number, time: number) => {
    const tw = towers.current;
    if (tw && drawnAt.current !== t) {
      decor.forEach((d, i) => {
        const [x, y] = moduleCenter(matrix.size, d.row, d.col, ms);
        const h = moduleHeight(d.height, t) * ms;
        m4.compose(pos.set(x, y, h / 2 + 0.006), quat.identity(), scl.set(ms * 0.86, ms * 0.86, h));
        tw.setMatrixAt(i, m4);
      });
      tw.instanceMatrix.needsUpdate = true;
      tw.visible = t < 1;
    }
    const k = decorScale(t);
    const tm = treeMesh.current;
    if (tm && drawnAt.current !== t) {
      trees.forEach((d, i) => {
        const [x, y] = moduleCenter(matrix.size, d.row, d.col, ms);
        const base = moduleHeight(d.height, t) * ms;
        const hgt = ms * 2.6 * k;
        m4.compose(pos.set(x, y, base + hgt / 2), quat.identity(), scl.set(ms * 1.5 * k + 1e-4, ms * 1.5 * k + 1e-4, hgt + 1e-4));
        tm.setMatrixAt(i, m4);
      });
      tm.instanceMatrix.needsUpdate = true;
      tm.visible = k > 0;
    }
    const sm = starMesh.current;
    if (sm) {
      stars.forEach((d, i) => {
        const [x, y] = moduleCenter(matrix.size, d.row, d.col, ms);
        const z = ms * (2.6 + Math.sin(time * 2 + d.seed * 9) * 0.6) * k;
        quat.setFromAxisAngle(SPIN_AXIS, time * 1.5 + d.seed * 6);
        m4.compose(pos.set(x, y, z), quat, scl.setScalar(ms * 1.6 * k + 1e-4));
        sm.setMatrixAt(i, m4);
      });
      sm.instanceMatrix.needsUpdate = true;
      sm.visible = k > 0;
    }
    drawnAt.current = t;
  };

  useEffect(() => {
    collider.current?.setEnabled(!snapped);
  }, [snapped]);

  useFrame(({ clock }, delta) => {
    const g = group.current;
    if (!g) return;
    const t = clock.elapsedTime;
    updateOrbit(Math.sin(t * 0.9) * 0.08);
    body.current?.setNextKinematicTranslation(orbit.pos);
    body.current?.setNextKinematicRotation(ORBIT_QUAT);

    progress.current = advanceMorph(progress.current, snapped ? 1 : 0, Math.min(delta, 0.5));
    const p = progress.current;
    const e = easeInOutCubic(p);
    camera.getWorldDirection(orbit.fwd);
    const dist = flatViewDistance(camera.fov, size.width / Math.max(1, size.height), SLAB_SIZE + RIM, FLAT_FILL);
    orbit.flatPos.copy(camera.position).addScaledVector(orbit.fwd, dist);
    g.position.lerpVectors(orbit.pos, orbit.flatPos, e);
    g.quaternion.slerpQuaternions(ORBIT_QUAT, camera.quaternion, e);
    drawCity(p, t);

    const state = morphState(p);
    if (state !== lastState.current) {
      lastState.current = state;
      onMorph(state);
    }
  });

  const count = decor.length;
  return (
    <>
      <RigidBody ref={body} type="kinematicPosition" colliders={false} position={ORBIT_POS.toArray()} rotation={[ORBIT_EULER.x, ORBIT_EULER.y, ORBIT_EULER.z]}>
        <CuboidCollider ref={collider} args={[SLAB_SIZE / 2 + RIM / 2, SLAB_SIZE / 2 + RIM / 2, THICK / 2]} position={[0, 0, -THICK / 2]} friction={0.8} />
      </RigidBody>
      <group ref={group} position={ORBIT_POS} quaternion={ORBIT_QUAT} key={joinUrl}>
        <RoundedBox args={[SLAB_SIZE + RIM, SLAB_SIZE + RIM, THICK]} radius={0.14} position={[0, 0, -THICK / 2]}>
          <Toon color={NEUTRALS.paper[100]} />
          <Ink />
        </RoundedBox>
        {/* The crisp quiet-zone face: unlit pure white so the code reads cleanly on camera. */}
        <mesh position={[0, 0, 0.004]}>
          <planeGeometry args={[SLAB_SIZE, SLAB_SIZE]} />
          <meshBasicMaterial color="#FFFFFF" toneMapped={false} />
        </mesh>
        <instancedMesh ref={tiles} args={[undefined, undefined, count]} frustumCulled={false}>
          <boxGeometry args={[1, 1, 1]} />
          <meshBasicMaterial color={NEUTRALS.ink} toneMapped={false} />
        </instancedMesh>
        <instancedMesh ref={towers} args={[undefined, undefined, count]} frustumCulled={false}>
          <boxGeometry args={[1, 1, 1]} />
          <Toon color="#FFFFFF" />
          <Ink w={1.5} />
        </instancedMesh>
        {trees.length > 0 && (
          <instancedMesh ref={treeMesh} args={[coneGeom, undefined, trees.length]} frustumCulled={false}>
            <Toon color={TOY_RAMPS.sunbeam[500]} />
            <Ink w={LINE_THIN} />
          </instancedMesh>
        )}
        {stars.length > 0 && (
          <instancedMesh ref={starMesh} args={[starGeom, undefined, stars.length]} frustumCulled={false}>
            <Toon color={TOY_RAMPS.sunbeam[300]} />
            <Ink w={LINE_THIN} />
          </instancedMesh>
        )}
      </group>
    </>
  );
}
