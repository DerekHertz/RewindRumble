/**
 * Physical QR slab: a chunky cream slab whose top face carries the real module matrix, a tidy ink/cream
 * downtown rising from the upper-right cluster, golden pines, dice and floating stars.
 *
 * Snap (~0.45s): the slab itself flies to the camera and rotates dead flat (camera quaternion), towers
 * retract flush and the decor pops away, leaving flat ink modules on cream that a phone scans off the TV.
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { qrMatrix } from "../lib/lobbyMath";
import { CREAM, INK } from "./look";
import { hullGeometry, makeOutlineMaterial, makePropMaterial, makeToonMaterial, merge, part } from "./toon";
import { toTexture } from "./paintings";
import { decorScale, planTowers, slabEase, SNAP_SECONDS, towerScale } from "./qrCity";
import { BACK, CAMERA_QUAT } from "./stage";

export const SLAB = 8.4;
const THICK = 0.8;
const QUIET = 2;
const QR_SIZE = 7.7;
/** Share of the smaller view dimension the flat slab fills. */
const FLAT_FILL = 0.76;

export interface SlabPose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: number;
}

/** Chaos pose: QR columns run toward screen upper-right, rows toward lower-right, tipped a bit to camera. */
export function chaosQuaternion(): THREE.Quaternion {
  const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(CAMERA_QUAT);
  const tip = new THREE.Quaternion().setFromAxisAngle(right, 0.13);
  const roll = new THREE.Quaternion().setFromAxisAngle(BACK, 0.05);
  return roll.multiply(tip).multiply(yaw);
}

function paintQr(dark: boolean[], n: number): HTMLCanvasElement {
  const px = 2048;
  const total = n + QUIET * 2;
  const m = px / total;
  const c = document.createElement("canvas");
  c.width = px;
  c.height = px;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = INK;
  for (let r = 0; r < n; r++) {
    for (let col = 0; col < n; col++) {
      if (!dark[r * n + col]) continue;
      const finder = (r < 7 && (col < 7 || col >= n - 7)) || (r >= n - 7 && col < 7);
      if (finder) continue;
      ctx.beginPath();
      ctx.roundRect((col + QUIET) * m - 0.5, (r + QUIET) * m - 0.5, m + 1, m + 1, m * 0.18);
      ctx.fill();
    }
  }
  // Finder squares as soft rounded rings (still 1:1:3:1:1 for scanners).
  for (const [r0, c0] of [
    [0, 0],
    [0, n - 7],
    [n - 7, 0],
  ] as const) {
    const x = (c0 + QUIET) * m;
    const y = (r0 + QUIET) * m;
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(x, y, m * 7, m * 7, m * 1.4);
    ctx.fill();
    ctx.fillStyle = CREAM;
    ctx.beginPath();
    ctx.roundRect(x + m, y + m, m * 5, m * 5, m * 0.9);
    ctx.fill();
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(x + m * 2, y + m * 2, m * 3, m * 3, m * 0.6);
    ctx.fill();
  }
  return c;
}

function starShape(): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const r = i % 2 === 0 ? 0.5 : 0.22;
    if (i === 0) s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.18, bevelEnabled: true, bevelSize: 0.04, bevelThickness: 0.04, bevelSegments: 1 });
  g.center();
  return g;
}

function pineGeometry(): THREE.BufferGeometry {
  const gold = TOY_RAMPS.sunbeam[500];
  return merge([
    part(new THREE.CylinderGeometry(0.09, 0.11, 0.35, 6), "#8B5A2B", [0, 0.17, 0]),
    part(new THREE.ConeGeometry(0.4, 0.8, 8), gold, [0, 0.66, 0]),
    part(new THREE.ConeGeometry(0.29, 0.7, 8), gold, [0, 1.12, 0]),
  ]);
}

interface Decor {
  matrices: THREE.Matrix4[];
  base: THREE.Vector3[];
}

function decorMatrices(items: Array<{ p: [number, number, number]; s: number; r?: number }>): Decor {
  return {
    matrices: items.map(({ p, s, r = 0 }) =>
      new THREE.Matrix4().compose(new THREE.Vector3(...p), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, r, 0)), new THREE.Vector3(s, s, s)),
    ),
    base: items.map(({ p }) => new THREE.Vector3(...p)),
  };
}

export interface QrSlabProps {
  url: string;
  snapped: boolean;
  chaos: SlabPose;
  /** Reports morph progress (0 chaos → 1 flat) whenever it changes. */
  onProgress?: (t: number) => void;
}

export function QrSlab({ url, snapped, chaos, onProgress }: QrSlabProps) {
  const camera = useThree((s) => s.camera) as THREE.OrthographicCamera;
  const matrix = useMemo(() => qrMatrix(url), [url]);
  const n = matrix.size;
  const mod = QR_SIZE / (n + QUIET * 2);
  const top = THICK / 2;

  const built = useMemo(() => {
    const slab = part(new RoundedBoxGeometry(SLAB, THICK, SLAB, 3, 0.3), CREAM, [0, 0, 0]);
    const slabHull = hullGeometry(slab);
    const qrTex = toTexture(paintQr(matrix.dark, n), 16);

    const towers = planTowers(matrix);
    const towerGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const towerHull = hullGeometry(towerGeo);

    const pine = pineGeometry();
    const pineHull = hullGeometry(pine);
    const dieGeo = new RoundedBoxGeometry(1, 1, 1, 2, 0.1);
    const dieHull = hullGeometry(dieGeo);
    const star = starShape();
    const starHull = hullGeometry(star);

    // Slab-local placement helper in module coordinates (row/col can sit in the quiet zone or rim).
    const at = (row: number, col: number, y = top): [number, number, number] => [
      (col - n / 2 + 0.5) * mod,
      y,
      (row - n / 2 + 0.5) * mod,
    ];
    const pines = decorMatrices([
      { p: at(-2.5, n * 0.5), s: 1.25 },
      { p: at(-2.2, n - 3.2), s: 1.1 },
      { p: at(n * 0.42, n + 1.8), s: 1.15 },
      { p: at(n * 0.56, n + 2.0), s: 1.35 },
    ]);
    const dice = decorMatrices([
      { p: at(-1.9, n * 0.3, top + 0.3), s: 0.6, r: 0.4 },
      { p: at(-1.6, n * 0.14, top + 0.26), s: 0.52, r: 0.2 },
      { p: at(n * 0.14, n + 1.7, top + 0.34), s: 0.66, r: -0.3 },
    ]);
    const stars = decorMatrices([
      { p: at(-1.5, n * 0.66, top + 2.3), s: 0.95 },
      { p: at(n * 0.22, n + 2.4, top + 1.6), s: 0.6 },
    ]);
    return { slab, slabHull, qrTex, towers, towerGeo, towerHull, pine, pineHull, dieGeo, dieHull, star, starHull, pines, dice, stars };
  }, [matrix, n, mod, top]);

  const mats = useMemo(
    () => ({
      toon: makeToonMaterial(),
      toonInst: makeToonMaterial({ vertexColors: false }),
      tower: makePropMaterial(0, top),
      die: makePropMaterial(1),
      ink: makeOutlineMaterial(2.6),
      inkThin: makeOutlineMaterial(1.8),
      qr: new THREE.MeshBasicMaterial({ map: built.qrTex }),
    }),
    [built, top],
  );
  useEffect(
    () => () => {
      built.qrTex.dispose();
      for (const m of Object.values(mats)) m.dispose();
    },
    [built, mats],
  );

  const towerMesh = useRef<THREE.InstancedMesh>(null);
  const towerInk = useRef<THREE.InstancedMesh>(null);
  const pineMesh = useRef<THREE.InstancedMesh>(null);
  const pineInk = useRef<THREE.InstancedMesh>(null);
  const dieMesh = useRef<THREE.InstancedMesh>(null);
  const dieInk = useRef<THREE.InstancedMesh>(null);
  const starMesh = useRef<THREE.InstancedMesh>(null);
  const starInk = useRef<THREE.InstancedMesh>(null);
  const group = useRef<THREE.Group>(null);
  const progress = useRef(snapped ? 1 : 0);
  const reported = useRef(-1);
  const applied = useRef({ tower: -1, decor: -1 });

  // Instance colours (static).
  useEffect(() => {
    const t = towerMesh.current;
    if (t) {
      const cream = new THREE.Color("#F4E6CC");
      const ink = new THREE.Color("#2E2B47");
      built.towers.forEach((tw, i) => t.setColorAt(i, tw.cream ? cream : ink));
      if (t.instanceColor) t.instanceColor.needsUpdate = true;
    }
    const d = dieMesh.current;
    if (d) {
      const gold = new THREE.Color(TOY_RAMPS.sunbeam[500]);
      const cream = new THREE.Color(CREAM);
      [cream, gold, gold].forEach((c, i) => d.setColorAt(i, c));
      if (d.instanceColor) d.instanceColor.needsUpdate = true;
    }
    const s = starMesh.current;
    if (s) {
      const gold = new THREE.Color(TOY_RAMPS.sunbeam[500]);
      for (let i = 0; i < built.stars.matrices.length; i++) s.setColorAt(i, gold);
      if (s.instanceColor) s.instanceColor.needsUpdate = true;
    }
  }, [built]);

  const tmp = useMemo(
    () => ({
      m: new THREE.Matrix4(),
      p: new THREE.Vector3(),
      q: new THREE.Quaternion(),
      s: new THREE.Vector3(),
      flatPos: new THREE.Vector3(),
      flatQuat: new THREE.Quaternion(),
      toFlat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2),
      fwd: new THREE.Vector3(),
    }),
    [],
  );

  useFrame((state, dt) => {
    const g = group.current;
    if (!g) return;
    const target = snapped ? 1 : 0;
    const step = Math.min(dt, 0.05) / SNAP_SECONDS;
    progress.current = target === 1 ? Math.min(1, progress.current + step) : Math.max(0, progress.current - step);
    const t = progress.current;
    const k = slabEase(t);
    const time = state.clock.elapsedTime;

    // Flat pose: in front of everything, camera quaternion, sized to the view.
    const viewH = (camera.top - camera.bottom) / camera.zoom;
    const viewW = (camera.right - camera.left) / camera.zoom;
    const flatScale = (FLAT_FILL * Math.min(viewH, viewW)) / SLAB;
    camera.getWorldDirection(tmp.fwd);
    tmp.flatPos.copy(camera.position).addScaledVector(tmp.fwd, 30);
    tmp.flatQuat.copy(camera.quaternion).multiply(tmp.toFlat);

    const bob = Math.sin(time * 1.1) * 0.14 * (1 - k);
    g.position.copy(chaos.position).lerp(tmp.flatPos, k);
    g.position.y += bob;
    g.quaternion.copy(chaos.quaternion).slerp(tmp.flatQuat, k);
    g.scale.setScalar(THREE.MathUtils.lerp(chaos.scale, flatScale, k));

    const ts = towerScale(t);
    if (ts !== applied.current.tower) {
      applied.current.tower = ts;
      const tm = towerMesh.current;
      const ti = towerInk.current;
      if (tm && ti) {
        built.towers.forEach((tw, i) => {
          const c = tw.col + tw.span / 2 - n / 2;
          const r = tw.row + tw.span / 2 - n / 2;
          tmp.p.set(c * mod, top, r * mod);
          tmp.s.set(mod * tw.span * 0.94, Math.max(1e-3, tw.height * mod * ts), mod * tw.span * 0.94);
          tmp.m.compose(tmp.p, tmp.q.identity(), tmp.s);
          tm.setMatrixAt(i, tmp.m);
        });
        tm.instanceMatrix.needsUpdate = true;
        tm.visible = ts > 0.01;
        ti.visible = ts > 0.01;
      }
    }

    const ds = decorScale(t);
    const animateDecor = ds > 0;
    if (animateDecor || applied.current.decor !== 0) {
      applied.current.decor = ds;
      const place = (mesh: THREE.InstancedMesh | null, ink: THREE.InstancedMesh | null, d: Decor, spin: boolean) => {
        if (!mesh || !ink) return;
        d.matrices.forEach((base, i) => {
          base.decompose(tmp.p, tmp.q, tmp.s);
          if (spin) {
            tmp.p.y += Math.sin(time * 1.6 + i * 2) * 0.18;
            // Wobble around facing the camera; never spin edge-on.
            tmp.q.setFromEuler(new THREE.Euler(0.15, -Math.PI / 4 + Math.sin(time * 1.3 + i) * 0.45, Math.sin(time * 0.9 + i) * 0.2));
          }
          tmp.s.multiplyScalar(Math.max(1e-3, ds));
          tmp.m.compose(tmp.p, tmp.q, tmp.s);
          mesh.setMatrixAt(i, tmp.m);
        });
        mesh.instanceMatrix.needsUpdate = true;
        mesh.visible = ds > 0.01;
        ink.visible = ds > 0.01;
      };
      place(pineMesh.current, pineInk.current, built.pines, false);
      place(dieMesh.current, dieInk.current, built.dice, false);
      place(starMesh.current, starInk.current, built.stars, true);
    }

    if (Math.abs(t - reported.current) > 1e-3 || (t !== reported.current && (t === 0 || t === 1))) {
      reported.current = t;
      onProgress?.(t);
    }
  });

  // Ink hulls share the instance matrices of their meshes.
  useEffect(() => {
    const pairs: Array<[THREE.InstancedMesh | null, THREE.InstancedMesh | null]> = [
      [towerMesh.current, towerInk.current],
      [pineMesh.current, pineInk.current],
      [dieMesh.current, dieInk.current],
      [starMesh.current, starInk.current],
    ];
    for (const [a, b] of pairs) if (a && b) b.instanceMatrix = a.instanceMatrix;
  }, [built]);

  const towerCount = built.towers.length;
  return (
    <group ref={group}>
      <mesh geometry={built.slab} material={mats.toon} />
      <mesh geometry={built.slabHull} material={mats.ink} scale={[1.0, 1.0, 1.0]} />
      <mesh material={mats.qr} position={[0, top + 0.004, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[QR_SIZE, QR_SIZE]} />
      </mesh>
      <instancedMesh ref={towerMesh} args={[built.towerGeo, mats.tower, Math.max(1, towerCount)]} frustumCulled={false} />
      <instancedMesh ref={towerInk} args={[built.towerHull, mats.inkThin, Math.max(1, towerCount)]} frustumCulled={false} />
      <instancedMesh ref={pineMesh} args={[built.pine, mats.toon, built.pines.matrices.length]} frustumCulled={false} />
      <instancedMesh ref={pineInk} args={[built.pineHull, mats.inkThin, built.pines.matrices.length]} frustumCulled={false} />
      <instancedMesh ref={dieMesh} args={[built.dieGeo, mats.die, built.dice.matrices.length]} frustumCulled={false} />
      <instancedMesh ref={dieInk} args={[built.dieHull, mats.inkThin, built.dice.matrices.length]} frustumCulled={false} />
      <instancedMesh ref={starMesh} args={[built.star, mats.toonInst, built.stars.matrices.length]} frustumCulled={false} />
      <instancedMesh ref={starInk} args={[built.starHull, mats.inkThin, built.stars.matrices.length]} frustumCulled={false} />
    </group>
  );
}
