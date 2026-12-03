/**
 * Physical QR slab: a chunky warm-cream slab (buttery bevelled sides, crisp ink rim) whose top face carries
 * the real module matrix of the normalized join URL. Every dark module rises out of the cream as an ink block
 * (`planBlocks` in `qrCity.ts`): data rooftops climb toward the link's DNA downtown, finder and alignment
 * patterns are low ink fortress rings (still 1:1:3:1:1) and timing / format bits barely rise. A realistic code
 * draws its merged blocks as one InstancedMesh of 6-triangle boxes (only the faces the camera can see); a huge
 * one (a 228-character LAN URL) draws the same blocks as a layered relief: `RELIEF_LAYERS` stacked quads that
 * each keep the modules at least that tall, read from a per-module height texture. Either way every dark module
 * is extruded in one draw call. Rounded golden pines, dice and floating stars dress the margins.
 *
 * Snap (0.45s): the slab itself flies to the camera and rotates dead flat (camera quaternion), every block
 * retracts flush to the face, the decor pops away and — once the face is square to the camera — the face
 * swaps to the canonical sharp-square code with a 4-module quiet zone, which a phone scans straight off the TV.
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
import {
  alignmentOrigins,
  blockScale,
  cachedLinkDna,
  cityMatrix,
  colliderBlocks,
  decorScale,
  FACE_SWAP_AT,
  heightGrid,
  planCity,
  qrRoleMap,
  RELIEF_LAYERS,
  slabEase,
  SNAP_SECONDS,
  type Decor,
  type QrCity,
} from "./qrCity";
import { BACK, CAMERA_QUAT } from "./stage";

export const SLAB = 8.4;
export const SLAB_THICK = 0.8;
/** Chaos-face margin (modules) around the code; the flat face uses the full QR_QUIET_ZONE. */
const CHAOS_MARGIN = 2;
const QR_SIZE = 7.7;
const BEVEL = 0.16;
/** Share of the smaller view dimension the flat slab fills. */
export const FLAT_FILL = 0.62;

/** Warm slab palette (Codex comic ink look): cream top, buttery lit side, toffee shade side. */
const SIDE_LIGHT = "#F6E4B4";
const SIDE_SHADE = "#DFC29A";
/** Ink blocks: lit top, ink lit side, deep ink shade side. */
const BLOCK_TOP = "#3A3350";
const BLOCK_LIT = "#2E283F";
const BLOCK_SHADE = "#1F1D36";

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
    for (const [r, col] of alignmentOrigins(roles, n)) {
      const x = (col + margin) * step;
      const y = (r + margin) * step;
      ctx.beginPath();
      ctx.roundRect(x, y, step * 5, step * 5, step * 1.1);
      ctx.roundRect(x + step, y + step, step * 3, step * 3, step * 0.6);
      ctx.rect(x + step * 2, y + step * 2, step, step);
      ctx.fill("evenodd");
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

/** Box faces the TV camera can see: top, the lit −X side and the shade +Z side (`BOX_TRIS` triangles). */
const VISIBLE_FACES = { top: new THREE.Vector3(0, 1, 0), lit: new THREE.Vector3(-1, 0, 0), shade: new THREE.Vector3(0, 0, 1) };

/**
 * Unit ink block (footprint 1×1, height 1, base at y = 0) with flat colours by face. Only the three faces in
 * `VISIBLE_FACES` are kept: the bottom sits flush on the slab and +X / −Z face away from the camera in the
 * chaos pose and all through the snap (back faces the GPU would cull anyway).
 */
export function blockGeometry(): THREE.BufferGeometry {
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  box.deleteAttribute("uv");
  const normals = box.getAttribute("normal");
  const index = box.getIndex()!;
  const faceOf = (v: number) => {
    const n = new THREE.Vector3().fromBufferAttribute(normals, v);
    return n.dot(VISIBLE_FACES.top) > 0.5 ? "top" : n.dot(VISIBLE_FACES.lit) > 0.5 ? "lit" : n.dot(VISIBLE_FACES.shade) > 0.5 ? "shade" : null;
  };
  const kept: number[] = [];
  for (let i = 0; i < index.count; i += 3) if (faceOf(index.getX(i))) kept.push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
  box.setIndex(kept);
  const fill = { top: new THREE.Color(BLOCK_TOP), lit: new THREE.Color(BLOCK_LIT), shade: new THREE.Color(BLOCK_SHADE) };
  const colors = new Float32Array(normals.count * 3);
  for (let i = 0; i < normals.count; i++) {
    const c = fill[faceOf(i) ?? "shade"];
    colors.set([c.r, c.g, c.b], i * 3);
  }
  box.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return box;
}

/**
 * The layered relief: `layers` stacked, upward-facing quads over an `n`×`n` module grid (x = column, z = row,
 * centred, in module units), shell `i` at height `(i + 1) / layers` of the tallest block. Top shell first in
 * the index buffer, so the depth test can reject the shells hidden under it early. `2 × layers` triangles.
 */
export function reliefGeometry(n: number, layers: number = RELIEF_LAYERS): THREE.BufferGeometry {
  const pos = new Float32Array(layers * 4 * 3);
  const idx: number[] = [];
  const h = n / 2;
  for (let k = 0; k < layers; k++) {
    const y = (layers - k) / layers;
    pos.set([-h, y, -h, h, y, -h, h, y, h, -h, y, h], k * 12);
    const v = k * 4;
    // Counter-clockwise seen from above (+Y), so the front face points up at the camera.
    idx.push(v, v + 2, v + 1, v, v + 3, v + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

/** Per-module heights as a NEAREST-sampled n×n texture, normalized to the tallest block (red channel). */
function heightTexture(city: QrCity): { texture: THREE.DataTexture; tallest: number } {
  const grid = heightGrid(city);
  const tallest = grid.reduce((a, b) => Math.max(a, b), 0) || 1;
  const n = city.size;
  const data = new Uint8Array(n * n * 4);
  for (let i = 0; i < grid.length; i++) data[i * 4] = Math.round((grid[i]! / tallest) * 255);
  const texture = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { texture, tallest };
}

/**
 * Relief material: a shell keeps a module's fragment when the module is at least that tall. The highest kept
 * shell of a module is its rooftop (BLOCK_TOP); lower ones show only where the view ray enters the column
 * through a side, coloured by the nearer visible wall: lit −X or shade +Z (same flat palette as the boxes).
 */
function reliefMaterial(heights: THREE.Texture, n: number, layers: number = RELIEF_LAYERS): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uHeights: { value: heights },
      uN: { value: n },
      uStep: { value: 1 / layers },
      uTop: { value: new THREE.Color(BLOCK_TOP) },
      uLit: { value: new THREE.Color(BLOCK_LIT) },
      uShade: { value: new THREE.Color(BLOCK_SHADE) },
    },
    vertexShader: /* glsl */ `
      uniform float uN;
      varying vec2 vCell;
      varying float vLayer;
      void main() {
        vCell = position.xz + uN * 0.5;
        vLayer = position.y;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uHeights;
      uniform float uN;
      uniform float uStep;
      uniform vec3 uTop;
      uniform vec3 uLit;
      uniform vec3 uShade;
      varying vec2 vCell;
      varying float vLayer;
      void main() {
        vec2 cell = clamp(floor(vCell), 0.0, uN - 1.0);
        float h = texture2D(uHeights, (cell + 0.5) / uN).r;
        if (vLayer > h + 0.002) discard;
        vec2 f = fract(vCell);
        vec3 c = vLayer > h - uStep ? uTop : (f.x < 1.0 - f.y ? uLit : uShade);
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  });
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

/** Slab-local footprints (x, z, half-width, half-depth, height) of the ink blocks that get physics colliders. */
export function blockBoxes(city: QrCity): Array<[number, number, number, number, number]> {
  const n = city.size;
  const mod = moduleSize(n);
  return colliderBlocks(city.blocks).map((b) => [(b.col + b.cols / 2 - n / 2) * mod, (b.row + b.rows / 2 - n / 2) * mod, (b.cols * mod) / 2, (b.rows * mod) / 2, b.height * mod]);
}

export interface QrSlabProps {
  url: string;
  snapped: boolean;
  chaos: SlabPose;
  /** Reports morph progress (0 chaos → 1 flat) whenever it changes. */
  onProgress?: (t: number) => void;
  /** Respect prefers-reduced-motion: no hover bob. */
  still?: boolean;
  /** Yeet wind-up: the chaos slab rumbles in place before it snaps. */
  quake?: boolean;
}

export function QrSlab({ url, snapped, chaos, onProgress, still = false, quake = false }: QrSlabProps) {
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
    const boxes = city?.extrusion === "boxes" ? city.blocks : [];
    const blockGeo = blockGeometry();
    const relief = city?.extrusion === "layers" ? { geometry: reliefGeometry(city.size), ...heightTexture(city) } : null;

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
    return { slab, slabHull, boxes, blockGeo, relief, pine, pineHull, dieGeo, dieHull, star, starHull, pines, dice, stars };
  }, [city, n, top]);

  const mats = useMemo(
    () => ({
      slab: new THREE.MeshBasicMaterial({ vertexColors: true }),
      toon: makeToonMaterial(),
      toonInst: makeToonMaterial({ vertexColors: false }),
      block: new THREE.MeshBasicMaterial({ vertexColors: true }),
      die: makePropMaterial(1),
      ink: makeOutlineMaterial(2.6),
      inkThin: makeOutlineMaterial(1.8),
      face: new THREE.MeshBasicMaterial({ map: faces.chaosTex }),
    }),
    [faces, top],
  );
  const reliefMat = useMemo(() => (built.relief ? reliefMaterial(built.relief.texture, n) : null), [built, n]);
  useEffect(
    () => () => {
      for (const g of [built.slab, built.slabHull, built.blockGeo, built.pine, built.pineHull, built.dieGeo, built.dieHull, built.star, built.starHull]) g.dispose();
      built.relief?.geometry.dispose();
      built.relief?.texture.dispose();
      reliefMat?.dispose();
      for (const m of Object.values(mats)) m.dispose();
    },
    [built, mats, reliefMat],
  );

  const blockMesh = useRef<THREE.InstancedMesh>(null);
  const reliefMesh = useRef<THREE.Mesh>(null);
  const pineMesh = useRef<THREE.InstancedMesh>(null);
  const pineInk = useRef<THREE.InstancedMesh>(null);
  const dieMesh = useRef<THREE.InstancedMesh>(null);
  const dieInk = useRef<THREE.InstancedMesh>(null);
  const starMesh = useRef<THREE.InstancedMesh>(null);
  const starInk = useRef<THREE.InstancedMesh>(null);
  const group = useRef<THREE.Group>(null);
  const progress = useRef(snapped ? 1 : 0);
  const reported = useRef(-1);
  const applied = useRef({ block: -1, decor: -1, flatFace: false });

  // Instance colours (static).
  useEffect(() => {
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
    applied.current = { block: -1, decor: -1, flatFace: false };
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
    if (quake && !still) {
      g.position.x += Math.sin(time * 71) * 0.09;
      g.position.y += Math.sin(time * 53) * 0.07 - 0.12;
      g.position.z += Math.cos(time * 67) * 0.09;
    }
    g.quaternion.copy(chaos.quaternion).slerp(tmp.flatQuat, k);
    g.scale.setScalar(THREE.MathUtils.lerp(chaos.scale, flatScale, k));

    // Comic face while in 3D; canonical square code once the slab is square to the camera.
    const flatFace = t >= FACE_SWAP_AT;
    if (flatFace !== applied.current.flatFace) {
      applied.current.flatFace = flatFace;
      mats.face.map = flatFace ? faces.flatTex : faces.chaosTex;
      mats.face.needsUpdate = true;
    }

    // Ink blocks retract flush (y = 0) as one; the painted face underneath carries the same modules.
    const bs = blockScale(t);
    if (bs !== applied.current.block) {
      applied.current.block = bs;
      const bm = blockMesh.current;
      if (bm) {
        built.boxes.forEach((b, i) => {
          tmp.p.set((b.col + b.cols / 2 - n / 2) * mod, top, (b.row + b.rows / 2 - n / 2) * mod);
          tmp.s.set(b.cols * mod, Math.max(1e-3, b.height * mod * bs), b.rows * mod);
          tmp.m.compose(tmp.p, tmp.q.identity(), tmp.s);
          bm.setMatrixAt(i, tmp.m);
        });
        bm.instanceMatrix.needsUpdate = true;
        bm.visible = bs > 0.01;
      }
      const rm = reliefMesh.current;
      if (rm && built.relief) {
        rm.scale.set(mod, Math.max(1e-3, built.relief.tallest * mod * bs), mod);
        rm.visible = bs > 0.01;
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
      [pineMesh.current, pineInk.current],
      [dieMesh.current, dieInk.current],
      [starMesh.current, starInk.current],
    ];
    for (const [a, b] of pairs) if (a && b) b.instanceMatrix = a.instanceMatrix;
  }, [built]);

  const blockCount = built.boxes.length;
  return (
    <group ref={group}>
      <mesh geometry={built.slab} material={mats.slab} />
      <mesh geometry={built.slabHull} material={mats.ink} />
      <mesh material={mats.face} position={[0, top + 0.004, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[QR_SIZE, QR_SIZE]} />
      </mesh>
      {city && (
        <>
          {blockCount > 0 && <instancedMesh ref={blockMesh} args={[built.blockGeo, mats.block, blockCount]} frustumCulled={false} />}
          {built.relief && reliefMat && (
            <mesh ref={reliefMesh} geometry={built.relief.geometry} material={reliefMat} position={[0, top, 0]} frustumCulled={false} />
          )}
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
