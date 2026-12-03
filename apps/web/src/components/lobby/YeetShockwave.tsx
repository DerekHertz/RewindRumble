/**
 * D-28 Smash-style yeet impact: a bold expanding golden/coral toon shockwave ring with an ink rim, plus radial
 * cartoon star sparks, bursting off the QR Moon at the launch, and a snappy camera shake. Both are mounted only
 * while they play (2 extra draw calls for ~0.6 s), and both stay off under prefers-reduced-motion.
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { INK } from "../../kit3d/look";
import { starShape } from "../../kit3d/QrSlab";
import { CAMERA_QUAT, RIGHT, UP } from "../../kit3d/stage";
import { makeToonMaterial, merge, paint } from "../../kit3d/toon";

/** How long the ring and sparks play (s), and the shake (ms). */
export const SHOCKWAVE_SECONDS = 0.6;
export const SHAKE_MS = 220;
const SPARKS = 10;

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
function ringGeometry(): THREE.BufferGeometry {
  const band = (r0: number, r1: number, hex: string, z: number) => {
    const g = new THREE.RingGeometry(r0, r1, 48, 1);
    g.deleteAttribute("uv");
    g.deleteAttribute("normal");
    g.translate(0, 0, z);
    return paint(g.toNonIndexed(), hex);
  };
  return merge([band(0.74, 1, INK, 0), band(0.78, 0.96, TOY_RAMPS.coral[500], 0.002), band(0.84, 0.92, TOY_RAMPS.sunbeam[300], 0.004)]);
}

export function YeetShockwave({ at, center }: { at: number; center: THREE.Vector3 }) {
  const ring = useRef<THREE.Mesh>(null);
  const sparks = useRef<THREE.InstancedMesh>(null);
  const built = useMemo(() => ({ ring: ringGeometry(), star: starShape() }), []);
  const mats = useMemo(
    () => ({ ring: new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, side: THREE.DoubleSide }), star: makeToonMaterial({ vertexColors: false }) }),
    [],
  );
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

/** Snappy decaying camera shake for `SHAKE_MS` after `at`; restores the exact camera position afterwards. */
export function CameraShake({ at }: { at: number }) {
  const camera = useThree((s) => s.camera);
  const applied = useRef(new THREE.Vector3());
  const next = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    camera.position.sub(applied.current);
    shakeOffset(performance.now() - at, next);
    camera.position.add(next);
    applied.current.copy(next);
  });
  useEffect(
    () => () => {
      camera.position.sub(applied.current);
      applied.current.set(0, 0, 0);
    },
    [camera],
  );
  return null;
}
