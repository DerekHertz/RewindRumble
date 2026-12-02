/**
 * Physical QR slab: a chunky warm-cream slab (buttery bevelled sides, crisp ink rim) whose top face carries
 * the real module matrix of the normalized join URL. Data modules are soft rounded comic modules; finder and
 * alignment patterns are crisp rings and timing/format modules stay square (every-qrcode's QR Role Map). The
 * link's DNA grows a tidy ink/cream downtown, rounded golden pines, dice and floating stars (`qrCity.ts`).
 *
 * Snap (0.45s): the slab itself flies to the camera and rotates dead flat (camera quaternion), towers retract
 * flush, the decor pops away and — once the face is square to the camera — the comic face swaps to the
 * canonical sharp-square code with a 4-module quiet zone, which a phone scans straight off the TV.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { QR_ROLE_CODES } from "@every-qrcode/core";
import { QR_QUIET_ZONE, type QrMatrix } from "../lib/lobbyMath";
import { CREAM, INK } from "./look";
import { hullGeometry, makeOutlineMaterial, makePropMaterial, makeToonMaterial, merge, paint, part } from "./toon";
import { toTexture } from "./paintings";
import { cachedLinkDna, cityMatrix, decorScale, FACE_SWAP_AT, planCity, qrRoleMap, slabEase, SNAP_SECONDS, towerScale, type Decor, type QrCity } from "./qrCity";
import { BACK, CAMERA_QUAT } from "./stage";

export const SLAB = 8.4;
export const SLAB_THICK = 0.8;
/** Chaos-face margin (modules) around the code; the flat face uses the full QR_QUIET_ZONE. */
const CHAOS_MARGIN = 2;
const QR_SIZE = 7.7;
const BEVEL = 0.16;
/** Share of the smaller view dimension the flat slab fills. */
const FLAT_FILL = 0.62;

/** Warm slab palette (Codex comic ink look): cream top, buttery lit side, toffee shade side. */
const SIDE_LIGHT = "#F6E4B4";
const SIDE_SHADE = "#DFC29A";
const TOWER_CREAM = "#FFF2D7";
const TOWER_INK = "#2E283F";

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

/** Gentle hover of the chaos slab (world units); physics colliders follow the same curve. */
export function slabBob(time: number): number {
  return Math.sin(time * 1.1) * 0.14;
}

/**
 * The slab face. `flat` = canonical sharp square modules with the full quiet zone (scanner-perfect);
 * otherwise softly rounded modules and rounded finder rings (still 1:1:3:1:1, so it scans in 3D too).
 */
export function paintQrFace(m: QrMatrix, flat: boolean, roles: Uint8Array = qrRoleMap(m)): HTMLCanvasElement {
  const n = m.size;
  const margin = flat ? QR_QUIET_ZONE : CHAOS_MARGIN;
  const step = flat ? 32 : Math.ceil(2048 / (n + margin * 2));
  const px = step * (n + margin * 2);
  const c = document.createElement("canvas");
  c.width = px;
  c.height = px;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = INK;
  for (let r = 0; r < n; r++) {
    for (let col = 0; col < n; col++) {
      if (!m.dark[r * n + col]) continue;
      const x = (col + margin) * step;
      const y = (r + margin) * step;
      if (flat) {
        ctx.fillRect(x, y, step, step);
        continue;
      }
      const role = roles[r * n + col];
      if (role === QR_ROLE_CODES.finder || role === QR_ROLE_CODES.alignment) continue;
      if (role !== QR_ROLE_CODES.data && role !== QR_ROLE_CODES.remainder) {
        // Timing, format and version bits stay crisp squares: the structure a scanner locks onto.
        ctx.fillRect(x, y, step, step);
        continue;
      }
      ctx.beginPath();
      ctx.roundRect(x + step * 0.03, y + step * 0.03, step * 0.97, step * 0.97, step * 0.2);
      ctx.fill();
    }
  }
  if (!flat) {
    for (const [r0, c0] of [
      [0, 0],
      [0, n - 7],
      [n - 7, 0],
    ] as const) {
      const x = (c0 + margin) * step;
      const y = (r0 + margin) * step;
      ctx.beginPath();
      ctx.roundRect(x, y, step * 7, step * 7, step * 1.45);
      ctx.roundRect(x + step, y + step, step * 5, step * 5, step * 0.85);
      ctx.roundRect(x + step * 2, y + step * 2, step * 3, step * 3, step * 0.55);
      ctx.fill("evenodd");
    }
    // Alignment patterns: crisp 5×5 rings around a dark core (1:1:1:1:1), located from the role map.
    const isAlign = (r: number, c: number) => r >= 0 && c >= 0 && r < n && c < n && roles[r * n + c] === QR_ROLE_CODES.alignment;
    for (let r = 0; r < n; r++) {
      for (let col = 0; col < n; col++) {
        if (!isAlign(r, col) || isAlign(r - 1, col) || isAlign(r, col - 1)) continue;
        const x = (col + margin) * step;
        const y = (r + margin) * step;
        ctx.beginPath();
        ctx.roundRect(x, y, step * 5, step * 5, step * 1.1);
        ctx.roundRect(x + step, y + step, step * 3, step * 3, step * 0.6);
        ctx.rect(x + step * 2, y + step * 2, step, step);
        ctx.fill("evenodd");
      }
    }
  }
  return c;
}

/** Slab body with flat warm bevel colours by face plus an ink rim around the top face (one mesh). */
function slabBody(): THREE.BufferGeometry {
  const box = new RoundedBoxGeometry(SLAB, SLAB_THICK, SLAB, 3, BEVEL);
  box.deleteAttribute("uv");
  const normals = box.getAttribute("normal");
  const colors = new Float32Array(normals.count * 3);
  const cream = new THREE.Color(CREAM);
  const light = new THREE.Color(SIDE_LIGHT);
  const shade = new THREE.Color(SIDE_SHADE);
  const under = new THREE.Color("#C9A47A");
  const tmp = new THREE.Color();
  for (let i = 0; i < normals.count; i++) {
    const nx = normals.getX(i);
    const ny = normals.getY(i);
    const nz = normals.getZ(i);
    // Local −X faces the screen's lower-left (lit), local +Z the lower-right (shade) once the slab is yawed.
    if (ny > 0.55) tmp.copy(cream);
    else if (ny < -0.55) tmp.copy(under);
    else tmp.copy(nz > Math.abs(nx) ? shade : nx < 0 ? light : shade);
    colors.set([tmp.r, tmp.g, tmp.b], i * 3);
  }
  box.setAttribute("color", new THREE.BufferAttribute(colors, 3));

  // Ink rim just inside the top face edge: the crisp comic line between the cream top and the bevel.
  const half = SLAB / 2 - BEVEL;
  const rr = (s: number, r: number) => {
    const sh = new THREE.Shape();
    sh.moveTo(-s + r, -s);
    sh.lineTo(s - r, -s);
    sh.quadraticCurveTo(s, -s, s, -s + r);
    sh.lineTo(s, s - r);
    sh.quadraticCurveTo(s, s, s - r, s);
    sh.lineTo(-s + r, s);
    sh.quadraticCurveTo(-s, s, -s, s - r);
    sh.lineTo(-s, -s + r);
    sh.quadraticCurveTo(-s, -s, -s + r, -s);
    return sh;
  };
  const ring = rr(half + 0.02, 0.32);
  ring.holes.push(rr(half - 0.09, 0.24));
  const rim = new THREE.ShapeGeometry(ring, 6);
  rim.deleteAttribute("uv");
  rim.rotateX(-Math.PI / 2);
  rim.translate(0, SLAB_THICK / 2 + 0.003, 0);
  paint(rim, INK);
  const flat = (g: THREE.BufferGeometry) => (g.index ? g.toNonIndexed() : g);
  const merged = mergeGeometries([flat(box), flat(rim)], false);
  if (!merged) throw new Error("slab merge failed");
  return merged;
}

/** Stepped skyscraper in unit space (footprint 1×1, height 1): plinth, body, cap and a rooftop box. */
function towerGeometry(): THREE.BufferGeometry {
  const at = (w: number, h: number, y: number) => new THREE.BoxGeometry(w, h, w).translate(0, y + h / 2, 0);
  const geo = mergeGeometries([at(1, 0.05, 0), at(0.9, 0.86, 0.05), at(0.98, 0.05, 0.91), at(0.46, 0.05, 0.96)], false);
  if (!geo) throw new Error("tower merge failed");
  return geo;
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

/** Rounded three-tier golden pine (lathe profiles, like a stack of soft gumdrops). */
function pineGeometry(): THREE.BufferGeometry {
  const profile = [
    [0, 0],
    [0.8, 0.04],
    [1, 0.26],
    [0.78, 0.5],
    [0.42, 0.8],
    [0, 1],
  ] as const;
  const tier = (r: number, h: number, y: number, hex: string) =>
    part(new THREE.LatheGeometry(profile.map(([u, v]) => new THREE.Vector2(u * r, v * h)), 9), hex, [0, y, 0]);
  return merge([
    part(new THREE.CylinderGeometry(0.08, 0.1, 0.3, 6), "#A66942", [0, 0.15, 0]),
    tier(0.48, 0.62, 0.22, TOY_RAMPS.sunbeam[500]),
    tier(0.38, 0.6, 0.62, "#FFD66E"),
    tier(0.27, 0.66, 0.98, TOY_RAMPS.sunbeam[300]),
  ]);
}

interface DecorSet {
  matrices: THREE.Matrix4[];
}

/** Module size (slab-local units) on the chaos face of an `n`-module code. */
const moduleSize = (n: number) => QR_SIZE / (n + CHAOS_MARGIN * 2);

function decorMatrices(items: readonly Decor[], n: number, top: number): DecorSet {
  const mod = moduleSize(n);
  return {
    matrices: items.map(({ row, col, lift, scale, spin }) =>
      new THREE.Matrix4().compose(
        new THREE.Vector3((col - n / 2 + 0.5) * mod, top + lift, (row - n / 2 + 0.5) * mod),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, spin, 0)),
        new THREE.Vector3(scale, scale, scale),
      ),
    ),
  };
}

/**
 * The link's city. Link DNA resolves asynchronously (WebCrypto), so this is null for the first frame or
 * two. The slab art and its physics colliders both read it, from one memoized plan per URL.
 */
export function useQrCity(url: string): QrCity | null {
  const [state, setState] = useState<{ url: string; city: QrCity } | null>(null);
  useEffect(() => {
    let live = true;
    void cachedLinkDna(url).then((dna) => {
      if (live) setState({ url, city: planCity(cityMatrix(url), dna) });
    });
    return () => {
      live = false;
    };
  }, [url]);
  return state?.url === url ? state.city : null;
}

/** Slab-local footprints (x, z, half-width, half-depth, height) of every tower, for physics colliders. */
export function towerBoxes(city: QrCity): Array<[number, number, number, number, number]> {
  const n = city.size;
  const mod = moduleSize(n);
  return city.towers.map((tw) => {
    const x = (tw.col + tw.span / 2 - n / 2) * mod;
    const z = (tw.row + tw.span / 2 - n / 2) * mod;
    const half = (mod * tw.span * 0.94) / 2;
    return [x, z, half, half, tw.height * mod];
  });
}

export interface QrSlabProps {
  url: string;
  snapped: boolean;
  chaos: SlabPose;
  /** Reports morph progress (0 chaos → 1 flat) whenever it changes. */
  onProgress?: (t: number) => void;
  /** Respect prefers-reduced-motion: no hover bob. */
  still?: boolean;
}

export function QrSlab({ url, snapped, chaos, onProgress, still = false }: QrSlabProps) {
  const camera = useThree((s) => s.camera) as THREE.OrthographicCamera;
  const matrix = useMemo(() => cityMatrix(url), [url]);
  const city = useQrCity(url);
  const n = matrix.size;
  const mod = moduleSize(n);
  const top = SLAB_THICK / 2;

  const faces = useMemo(() => {
    const roles = qrRoleMap(matrix);
    const chaosTex = toTexture(paintQrFace(matrix, false, roles), 16);
    const flatTex = toTexture(paintQrFace(matrix, true, roles), 1);
    flatTex.magFilter = THREE.NearestFilter;
    flatTex.minFilter = THREE.LinearFilter;
    flatTex.generateMipmaps = false;
    return { chaosTex, flatTex };
  }, [matrix]);
  useEffect(
    () => () => {
      faces.chaosTex.dispose();
      faces.flatTex.dispose();
    },
    [faces],
  );

  const built = useMemo(() => {
    const slab = slabBody();
    const slabHull = hullGeometry(new RoundedBoxGeometry(SLAB, SLAB_THICK, SLAB, 3, BEVEL));
    const towers = city?.towers ?? [];
    const towerGeo = towerGeometry();
    const towerHull = hullGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0));

    const pine = pineGeometry();
    const pineHull = hullGeometry(pine);
    const dieGeo = new RoundedBoxGeometry(1, 1, 1, 2, 0.1);
    const dieHull = hullGeometry(dieGeo);
    const star = starShape();
    const starHull = hullGeometry(star);

    const size = city?.size ?? n;
    const pines = decorMatrices(city?.pines ?? [], size, top);
    const dice = decorMatrices(city?.dice ?? [], size, top);
    const stars = decorMatrices(city?.stars ?? [], size, top);
    return { slab, slabHull, towers, towerGeo, towerHull, pine, pineHull, dieGeo, dieHull, star, starHull, pines, dice, stars };
  }, [city, n, top]);

  const mats = useMemo(
    () => ({
      slab: new THREE.MeshBasicMaterial({ vertexColors: true }),
      toon: makeToonMaterial(),
      toonInst: makeToonMaterial({ vertexColors: false }),
      tower: makePropMaterial(0, top),
      die: makePropMaterial(1),
      ink: makeOutlineMaterial(2.6),
      inkThin: makeOutlineMaterial(1.8),
      face: new THREE.MeshBasicMaterial({ map: faces.chaosTex }),
    }),
    [faces, top],
  );
  useEffect(
    () => () => {
      for (const g of [built.slab, built.slabHull, built.towerGeo, built.towerHull, built.pine, built.pineHull, built.dieGeo, built.dieHull, built.star, built.starHull]) g.dispose();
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
  const applied = useRef({ tower: -1, decor: -1, flatFace: false });

  // Instance colours (static).
  useEffect(() => {
    const t = towerMesh.current;
    if (t) {
      const cream = new THREE.Color(TOWER_CREAM);
      const ink = new THREE.Color(TOWER_INK);
      built.towers.forEach((tw, i) => t.setColorAt(i, tw.cream ? cream : ink));
      if (t.instanceColor) t.instanceColor.needsUpdate = true;
    }
    const d = dieMesh.current;
    if (d) {
      const gold = new THREE.Color(TOY_RAMPS.sunbeam[500]);
      const cream = new THREE.Color(CREAM);
      for (let i = 0; i < built.dice.matrices.length; i++) d.setColorAt(i, i % 2 === 1 ? gold : cream);
      if (d.instanceColor) d.instanceColor.needsUpdate = true;
    }
    const s = starMesh.current;
    if (s) {
      const gold = new THREE.Color(TOY_RAMPS.sunbeam[500]);
      for (let i = 0; i < built.stars.matrices.length; i++) s.setColorAt(i, gold);
      if (s.instanceColor) s.instanceColor.needsUpdate = true;
    }
    applied.current = { tower: -1, decor: -1, flatFace: false };
  }, [built]);

  const tmp = useMemo(
    () => ({
      m: new THREE.Matrix4(),
      p: new THREE.Vector3(),
      q: new THREE.Quaternion(),
      s: new THREE.Vector3(),
      e: new THREE.Euler(),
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

    g.position.copy(chaos.position).lerp(tmp.flatPos, k);
    if (!still) g.position.y += slabBob(time) * (1 - k);
    g.quaternion.copy(chaos.quaternion).slerp(tmp.flatQuat, k);
    g.scale.setScalar(THREE.MathUtils.lerp(chaos.scale, flatScale, k));

    // Comic face while in 3D; canonical square code once the slab is square to the camera.
    const flatFace = t >= FACE_SWAP_AT;
    if (flatFace !== applied.current.flatFace) {
      applied.current.flatFace = flatFace;
      mats.face.map = flatFace ? faces.flatTex : faces.chaosTex;
      mats.face.needsUpdate = true;
    }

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
    if (ds > 0 || applied.current.decor !== 0) {
      applied.current.decor = ds;
      const place = (mesh: THREE.InstancedMesh | null, ink: THREE.InstancedMesh | null, d: DecorSet, spin: boolean) => {
        if (!mesh || !ink) return;
        d.matrices.forEach((base, i) => {
          base.decompose(tmp.p, tmp.q, tmp.s);
          if (spin && !still) {
            tmp.p.y += Math.sin(time * 1.6 + i * 2) * 0.18;
            // Wobble around facing the camera; never spin edge-on.
            tmp.q.setFromEuler(tmp.e.set(0.15, -Math.PI / 4 + Math.sin(time * 1.3 + i) * 0.45, Math.sin(time * 0.9 + i) * 0.2));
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
      <mesh geometry={built.slab} material={mats.slab} />
      <mesh geometry={built.slabHull} material={mats.ink} />
      <mesh material={mats.face} position={[0, top + 0.004, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[QR_SIZE, QR_SIZE]} />
      </mesh>
      {city && (
        <>
          {towerCount > 0 && <instancedMesh ref={towerMesh} args={[built.towerGeo, mats.tower, towerCount]} frustumCulled={false} />}
          {towerCount > 0 && <instancedMesh ref={towerInk} args={[built.towerHull, mats.inkThin, towerCount]} frustumCulled={false} />}
          <instancedMesh ref={pineMesh} args={[built.pine, mats.toon, built.pines.matrices.length]} frustumCulled={false} />
          <instancedMesh ref={pineInk} args={[built.pineHull, mats.inkThin, built.pines.matrices.length]} frustumCulled={false} />
          <instancedMesh ref={dieMesh} args={[built.dieGeo, mats.die, built.dice.matrices.length]} frustumCulled={false} />
          <instancedMesh ref={dieInk} args={[built.dieHull, mats.inkThin, built.dice.matrices.length]} frustumCulled={false} />
          <instancedMesh ref={starMesh} args={[built.star, mats.toonInst, built.stars.matrices.length]} frustumCulled={false} />
          <instancedMesh ref={starInk} args={[built.starHull, mats.inkThin, built.stars.matrices.length]} frustumCulled={false} />
        </>
      )}
    </group>
  );
}
