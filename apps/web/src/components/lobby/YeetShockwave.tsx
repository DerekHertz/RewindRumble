/**
 * D-28 Smash-style yeet impact: a bold expanding golden/coral toon shockwave ring with an ink rim, plus radial
 * cartoon star sparks, bursting off the QR Moon at the launch, and a snappy camera shake. Both are mounted only
 * while they play, and both stay off under prefers-reduced-motion (read live, `motion.ts`).
 *
 * Budget: 2 draw calls and `SHOCKWAVE_TRIS` triangles. The ring is single-sided and always faces the camera:
 * a transparent double-sided material would make three.js draw it twice (back pass + front pass). The sparks
 * are flat camera-facing stars (they spin in the screen plane, so an extruded star's sides never showed).
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { INK } from "../../kit3d/look";
import type { CameraOffset } from "../../kit3d/StageCamera";
import { CAMERA_QUAT, RIGHT, UP } from "../../kit3d/stage";
import { makeToonMaterial, merge, paint } from "../../kit3d/toon";

/** How long the ring and sparks play (s), and the shake (ms). */
export const SHOCKWAVE_SECONDS = 0.6;
export const SHAKE_MS = 220;
export const SPARKS = 8;
/** Segments around each ring band. */
const RING_SEGMENTS = 32;

/** Ring radius (world units) `t` seconds in: a fast ease-out blast from the moon's rim outward. */
export function shockwaveRadius(t: number): number {
  const k = Math.min(1, Math.max(0, t / SHOCKWAVE_SECONDS));
  return 1.2 + 10.5 * (1 - (1 - k) ** 3);
}

/** Camera shake offset (world units, screen-plane) `ms` after the launch: a decaying jitter, 0 once done. */
export function shakeOffset(ms: number, out = new THREE.Vector3()): THREE.Vector3 {
  if (ms < 0 || ms >= SHAKE_MS) return out.set(0, 0, 0);
  const fall = 1 - ms / SHAKE_MS;
  const amp = 0.55 * fall * fall;
  return out
    .set(0, 0, 0)
    .addScaledVector(RIGHT, Math.sin(ms * 0.11) * amp)
    .addScaledVector(UP, Math.cos(ms * 0.087 + 1.3) * amp * 0.8);
}

/** Flat ring (camera-facing, unit outer radius): ink rim, coral band, golden core band. */
export function ringGeometry(): THREE.BufferGeometry {
  const band = (r0: number, r1: number, hex: string, z: number) => {
    const g = new THREE.RingGeometry(r0, r1, RING_SEGMENTS, 1);
    g.deleteAttribute("uv");
    g.deleteAttribute("normal");
    g.translate(0, 0, z);
    return paint(g.toNonIndexed(), hex);
  };
  return merge([band(0.74, 1, INK, 0), band(0.78, 0.96, TOY_RAMPS.coral[500], 0.002), band(0.84, 0.92, TOY_RAMPS.sunbeam[300], 0.004)]);
}

/** A flat five-point star (unit outer radius 0.5) facing +z: 8 triangles. */
export function sparkGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const r = i % 2 === 0 ? 0.5 : 0.22;
    if (i === 0) s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  s.closePath();
  return new THREE.ShapeGeometry(s);
}

const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute("position").count) / 3;

/** Triangles the live shockwave adds to a frame (ring + every spark instance). */
export function shockwaveTris(): number {
  const ring = ringGeometry();
  const star = sparkGeometry();
  const n = tris(ring) + SPARKS * tris(star);
  ring.dispose();
  star.dispose();
  return n;
}

/** The ring's material: single-sided (one draw pass), facing the camera through `CAMERA_QUAT`. */
export function ringMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, side: THREE.FrontSide });
}

export function YeetShockwave({ at, center }: { at: number; center: THREE.Vector3 }) {
  const ring = useRef<THREE.Mesh>(null);
  const sparks = useRef<THREE.InstancedMesh>(null);
  const built = useMemo(() => ({ ring: ringGeometry(), star: sparkGeometry() }), []);
  const mats = useMemo(() => ({ ring: ringMaterial(), star: makeToonMaterial({ vertexColors: false }) }), []);
  useEffect(
    () => () => {
      built.ring.dispose();
      built.star.dispose();
      mats.ring.dispose();
      mats.star.dispose();
    },
    [built, mats],
  );
  // Sparks alternate gold and coral.
  useEffect(() => {
    const s = sparks.current;
    if (!s) return;
    const gold = new THREE.Color(TOY_RAMPS.sunbeam[500]);
    const coral = new THREE.Color(TOY_RAMPS.coral[300]);
    for (let i = 0; i < SPARKS; i++) s.setColorAt(i, i % 2 ? coral : gold);
    if (s.instanceColor) s.instanceColor.needsUpdate = true;
  }, []);
  const tmp = useMemo(
    () => ({ m: new THREE.Matrix4(), p: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3(), z: new THREE.Quaternion(), axis: new THREE.Vector3(0, 0, 1) }),
    [],
  );

  useFrame(() => {
    const t = (performance.now() - at) / 1000;
    const live = t >= 0 && t < SHOCKWAVE_SECONDS;
    const r = ring.current;
    if (r) {
      r.visible = live;
      r.position.copy(center);
      r.scale.setScalar(shockwaveRadius(t));
      mats.ring.opacity = live ? Math.min(1, 1.6 * (1 - t / SHOCKWAVE_SECONDS)) : 0;
    }
    const s = sparks.current;
    if (s) {
      s.visible = live;
      if (!live) return;
      const k = t / SHOCKWAVE_SECONDS;
      const dist = 1.5 + 9 * (1 - (1 - k) ** 2);
      for (let i = 0; i < SPARKS; i++) {
        const a = (i / SPARKS) * Math.PI * 2 + 0.3;
        const d = dist * (i % 2 ? 0.8 : 1.05);
        tmp.p.copy(center).addScaledVector(RIGHT, Math.cos(a) * d).addScaledVector(UP, Math.sin(a) * d);
        tmp.q.copy(CAMERA_QUAT).multiply(tmp.z.setFromAxisAngle(tmp.axis, t * 14 * (i % 2 ? -1 : 1)));
        tmp.s.setScalar(Math.max(1e-3, 1.35 * (1 - k * 0.85)));
        s.setMatrixAt(i, tmp.m.compose(tmp.p, tmp.q, tmp.s));
      }
      s.instanceMatrix.needsUpdate = true;
    }
  });

  return (
    <>
      <mesh ref={ring} geometry={built.ring} material={mats.ring} quaternion={CAMERA_QUAT} renderOrder={5} frustumCulled={false} visible={false} />
      <instancedMesh ref={sparks} args={[built.star, mats.star, SPARKS]} frustumCulled={false} visible={false} />
    </>
  );
}

/** Writes this frame's shake into `offset` (`ms` after the launch): zero once the shake is over. */
export function stepShake(offset: CameraOffset, ms: number): void {
  shakeOffset(ms, offset.current);
}

/**
 * Snappy decaying camera shake for `SHAKE_MS` after `at`. It only writes the shared `offset` that `StageCamera`
 * layers on its base position every frame (never `camera.position` itself), and zeroes it on unmount.
 */
export function CameraShake({ at, offset }: { at: number; offset: CameraOffset }) {
  useFrame(() => stepShake(offset, performance.now() - at));
  useEffect(() => () => void offset.current.set(0, 0, 0), [offset]);
  return null;
}
