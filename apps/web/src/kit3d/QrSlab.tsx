/**
 * Physical QR slab, sculpted as a miniature moon: a chunky warm moon-cream slab (buttery bevelled sides, crisp
 * ink rim) whose top face carries the real module matrix of the normalized join URL. Every dark module rises
 * out of the cream as ink (`planBlocks` in `qrCity.ts`): sparse and outer data modules are flat crisp tiles,
 * dense clusters climb a smoothed terrain field into stepped lunar terraces, finders are crater rims around a
 * raised 3×3 peak (still 1:1:3:1:1) and alignment squares are mini craters. A realistic code draws its merged
 * blocks as one InstancedMesh of 6-triangle boxes (only the faces the camera can see); a huge one (a
 * 228-character LAN URL) draws the same blocks as a layered relief: `RELIEF_LAYERS` stacked quads that each keep
 * the modules at least that tall, read from a per-module height texture. Either way, one draw call.
 *
 * The diorama: ONE golden Moon Tree on the tallest terrace summit, a little '26 flag on a secondary ridge and
 * moon rocks / craters along the far margins, all one merged toon mesh plus its ink hull, and a few gold stars
 * floating round the canopy.
 *
 * Snap (0.45s): the slab itself flies to the camera and rotates dead flat (camera quaternion), the terraces,
 * craters and diorama retract flush to the face, the stars pop away and — once the face is square to the
 * camera — the face swaps to the canonical sharp-square code with a 4-module quiet zone, which a phone scans
 * straight off the TV.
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
import { hullGeometry, makeOutlineMaterial, makeToonMaterial, merge, paint, part } from "./toon";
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
/** Ink terraces: lit top, ink lit side, deep ink shade side (the cel tiers). */
const BLOCK_TOP = "#3B3452";
const BLOCK_LIT = "#2E283F";
const BLOCK_SHADE = "#1F1D36";
/** Crater basins on the chaos face: a soft shaded cream, still light enough to read as light modules. */
const BASIN = "#F1E4CB";
/** Higher terraces catch more moonlight: per-block tint from flat tile (dimmest) to summit (brightest). */
const tierTint = (height: number, tallest: number) => 0.86 + 0.32 * (height / (tallest || 1));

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
  if (!flat) {
    // Crater basins: the light ring inside each finder rim and alignment rim, softly shaded.
    ctx.fillStyle = BASIN;
    for (const [r0, c0] of [
      [0, 0],
      [0, n - 7],
      [n - 7, 0],
    ] as const) {
      ctx.beginPath();
      ctx.roundRect((c0 + margin + 1) * step, (r0 + margin + 1) * step, step * 5, step * 5, step * 0.85);
      ctx.fill();
    }
    for (const [r, col] of alignmentOrigins(roles, n)) {
      ctx.beginPath();
      ctx.roundRect((col + margin + 1) * step, (r + margin + 1) * step, step * 3, step * 3, step * 0.6);
      ctx.fill();
    }
  }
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
        gl_FragColor = vec4(c * (0.86 + 0.32 * h), 1.0);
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

/** Module size (slab-local units) on the chaos face of an `n`-module code. */
const moduleSize = (n: number) => QR_SIZE / (n + CHAOS_MARGIN * 2);

/** Slab-local position of a diorama piece, above the face (y = 0 is the face; `ground` scaled by `relief`). */
function decorPosition({ row, col, ground, lift }: Decor, n: number, relief = 1): THREE.Vector3 {
  const mod = moduleSize(n);
  return new THREE.Vector3((col - n / 2 + 0.5) * mod, ground * mod * relief + lift, (row - n / 2 + 0.5) * mod);
}

const UP_Y = new THREE.Vector3(0, 1, 0);

const puff = (r: number, hex: string, at: [number, number, number]) => part(new THREE.SphereGeometry(r, 9, 6), hex, at);

/**
 * The hero golden Moon Tree (≈2.3 units tall, base at the origin): a chunky tapered warm trunk with one branch
 * stub under a canopy of five layered sunbeam / cream cel puffs.
 */
export function moonTreeGeometry(): THREE.BufferGeometry {
  const bark = "#A66942";
  return merge([
    part(new THREE.CylinderGeometry(0.1, 0.18, 1.0, 7), bark, [0, 0.5, 0]),
    part(new THREE.CylinderGeometry(0.045, 0.07, 0.42, 5), bark, [0.2, 0.86, 0], [0, 0, -0.85]),
    puff(0.6, TOY_RAMPS.sunbeam[500], [0, 1.42, 0]),
    puff(0.42, "#FFD66E", [-0.48, 1.2, 0.14]),
    puff(0.44, TOY_RAMPS.sunbeam[300], [0.46, 1.26, -0.12]),
    puff(0.34, "#FFC94A", [-0.08, 1.24, 0.46]),
    puff(0.4, "#FFE9A8", [0.06, 1.9, 0.02]),
  ]);
}

/** 3×5 pixel glyphs for the flag's '26 (rows top to bottom, `#` = ink). */
const GLYPHS: Record<string, readonly string[]> = {
  "'": ["#", "#", ".", ".", "."],
  "2": ["###", "..#", "###", "#..", "###"],
  "6": ["###", "#..", "###", "#.#", "###"],
};

/**
 * The little '26 moon flag (base at the origin): an ink pole with a gold finial and a sunbeam pennant lettered
 * '26 in ink pixels. The pennant flies toward screen right and faces the TV camera (slab-local −X/+Z).
 */
export function moonFlagGeometry(): THREE.BufferGeometry {
  const pole = 1.25;
  const clothW = 0.66;
  const clothH = 0.4;
  const clothY = pole - clothH / 2 - 0.04;
  const parts = [
    part(new THREE.CylinderGeometry(0.032, 0.036, pole, 5), "#4A4466", [0, pole / 2, 0]),
    part(new THREE.SphereGeometry(0.07, 6, 4), TOY_RAMPS.sunbeam[500], [0, pole + 0.04, 0]),
    part(new THREE.BoxGeometry(clothW, clothH, 0.04), TOY_RAMPS.sunbeam[500], [clothW / 2 + 0.03, clothY, 0]),
  ];
  // Lettering: one quad per horizontal run of ink pixels, just proud of the pennant's front face.
  const px = 0.052;
  const text = "'26";
  const width = [...text].reduce((w, ch) => w + GLYPHS[ch]![0]!.length, 0) + text.length - 1;
  let x0 = clothW / 2 + 0.03 - (width * px) / 2;
  for (const ch of text) {
    const glyph = GLYPHS[ch]!;
    glyph.forEach((line, row) => {
      for (let c = 0; c < line.length; ) {
        if (line[c] !== "#") {
          c++;
          continue;
        }
        let run = 1;
        while (line[c + run] === "#") run++;
        const y = clothY + (2 - row) * px;
        parts.push(part(new THREE.PlaneGeometry(run * px, px), INK, [x0 + (c + run / 2) * px, y, 0.022]));
        c += run;
      }
    });
    x0 += (glyph[0]!.length + 1) * px;
  }
  // Local +X → slab (1, 0, 1)/√2 (screen right), local +Z → (−1, 0, 1)/√2 (toward the camera).
  return merge(parts).rotateY(-Math.PI / 4);
}

/** A squat faceted moon rock (base at the origin). */
function moonRockGeometry(hex: string): THREE.BufferGeometry {
  return part(new THREE.DodecahedronGeometry(0.24, 0), hex, [0, 0.1, 0]).scale(1, 0.62, 1);
}

/** A tiny raised crater ring (base at the origin). */
function moonCraterGeometry(): THREE.BufferGeometry {
  const profile = [
    [0.1, 0],
    [0.2, 0.08],
    [0.3, 0],
  ].map(([u, v]) => new THREE.Vector2(u, v));
  return part(new THREE.LatheGeometry(profile, 10), "#E6D3B0", [0, 0, 0]);
}

/**
 * The whole moon diorama as ONE geometry in slab-local units above the face: the Moon Tree on its summit, the
 * flag on its ridge, rocks and craters along the margins. One toon draw call plus one ink hull.
 */
export function moonDioramaGeometry(city: Pick<QrCity, "size" | "tree" | "flag" | "rocks">): THREE.BufferGeometry {
  const n = city.size;
  const place = (geo: THREE.BufferGeometry, d: Decor) =>
    geo.applyMatrix4(
      new THREE.Matrix4().compose(decorPosition(d, n), new THREE.Quaternion().setFromAxisAngle(UP_Y, d.spin), new THREE.Vector3(d.scale, d.scale, d.scale)),
    );
  return merge([
    place(moonTreeGeometry(), city.tree),
    place(moonFlagGeometry(), city.flag),
    ...city.rocks.map((d, i) => place(i % 3 === 2 ? moonCraterGeometry() : moonRockGeometry(i % 2 === 0 ? "#B9B0CC" : "#D9CDB8"), d)),
  ]);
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
    const tallest = boxes.reduce((a, b) => Math.max(a, b.height), 0);
    const blockGeo = blockGeometry();
    const relief = city?.extrusion === "layers" ? { geometry: reliefGeometry(city.size), ...heightTexture(city) } : null;
    const diorama = city ? moonDioramaGeometry(city) : null;
    const dioramaHull = diorama ? hullGeometry(diorama) : null;
    const star = starShape();
    const starHull = hullGeometry(star);
    return { slab, slabHull, boxes, tallest, blockGeo, relief, diorama, dioramaHull, star, starHull, stars: city?.stars ?? [] };
  }, [city]);

  const mats = useMemo(
    () => ({
      slab: new THREE.MeshBasicMaterial({ vertexColors: true }),
      toon: makeToonMaterial(),
      toonInst: makeToonMaterial({ vertexColors: false }),
      block: new THREE.MeshBasicMaterial({ vertexColors: true }),
      ink: makeOutlineMaterial(2.6),
      inkThin: makeOutlineMaterial(1.8),
      face: new THREE.MeshBasicMaterial({ map: faces.chaosTex }),
    }),
    [faces],
  );
  const reliefMat = useMemo(() => (built.relief ? reliefMaterial(built.relief.texture, n) : null), [built, n]);
  useEffect(
    () => () => {
      for (const g of [built.slab, built.slabHull, built.blockGeo, built.diorama, built.dioramaHull, built.star, built.starHull]) g?.dispose();
      built.relief?.geometry.dispose();
      built.relief?.texture.dispose();
      reliefMat?.dispose();
      for (const m of Object.values(mats)) m.dispose();
    },
    [built, mats, reliefMat],
  );

  const blockMesh = useRef<THREE.InstancedMesh>(null);
  const reliefMesh = useRef<THREE.Mesh>(null);
  const dioramaMesh = useRef<THREE.Mesh>(null);
  const dioramaInk = useRef<THREE.Mesh>(null);
  const starMesh = useRef<THREE.InstancedMesh>(null);
  const starInk = useRef<THREE.InstancedMesh>(null);
  const group = useRef<THREE.Group>(null);
  const progress = useRef(snapped ? 1 : 0);
  const reported = useRef(-1);
  const applied = useRef({ block: -1, stars: -1, flatFace: false });

  // Instance colours (static): terraces brighten with height; stars are gold.
  useEffect(() => {
    const bm = blockMesh.current;
    if (bm) {
      const c = new THREE.Color();
      built.boxes.forEach((b, i) => bm.setColorAt(i, c.setScalar(tierTint(b.height, built.tallest))));
      if (bm.instanceColor) bm.instanceColor.needsUpdate = true;
    }
    const s = starMesh.current;
    if (s) {
      const gold = new THREE.Color(TOY_RAMPS.sunbeam[500]);
      for (let i = 0; i < built.stars.length; i++) s.setColorAt(i, gold);
      if (s.instanceColor) s.instanceColor.needsUpdate = true;
    }
    if (starMesh.current && starInk.current) starInk.current.instanceMatrix = starMesh.current.instanceMatrix;
    applied.current = { block: -1, stars: -1, flatFace: false };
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

    // Terraces, craters and the diorama retract flush (y = 0) as one; the painted face carries the same modules.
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
      for (const dm of [dioramaMesh.current, dioramaInk.current]) {
        if (!dm) continue;
        dm.scale.set(1, Math.max(1e-3, bs), 1);
        dm.visible = bs > 0.01;
      }
    }

    // Stars bob round the canopy (riding the summit down as it retracts) and pop away early.
    const ss = decorScale(t);
    if (ss > 0 || applied.current.stars !== 0) {
      applied.current.stars = ss;
      const sm = starMesh.current;
      if (sm) {
        built.stars.forEach((d, i) => {
          tmp.p.copy(decorPosition(d, n, bs));
          tmp.p.y += top;
          if (!still) tmp.p.y += Math.sin(time * 1.6 + i * 2) * 0.14;
          // Wobble around facing the camera; never spin edge-on.
          tmp.q.setFromEuler(tmp.e.set(0.15, -Math.PI / 4 + (still ? 0 : Math.sin(time * 1.3 + i) * 0.45), still ? 0 : Math.sin(time * 0.9 + i) * 0.2));
          tmp.s.setScalar(Math.max(1e-3, d.scale * ss));
          tmp.m.compose(tmp.p, tmp.q, tmp.s);
          sm.setMatrixAt(i, tmp.m);
        });
        sm.instanceMatrix.needsUpdate = true;
        sm.visible = ss > 0.01;
        if (starInk.current) starInk.current.visible = ss > 0.01;
      }
    }

    if (Math.abs(t - reported.current) > 1e-3 || (t !== reported.current && (t === 0 || t === 1))) {
      reported.current = t;
      onProgress?.(t);
    }
  });

  const blockCount = built.boxes.length;
  const starCount = built.stars.length;
  return (
    <group ref={group}>
      <mesh geometry={built.slab} material={mats.slab} />
      <mesh geometry={built.slabHull} material={mats.ink} />
      <mesh material={mats.face} position={[0, top + 0.004, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[QR_SIZE, QR_SIZE]} />
      </mesh>
      {city && (
        <>
          {blockCount > 0 && <instancedMesh key={`b${blockCount}`} ref={blockMesh} args={[built.blockGeo, mats.block, blockCount]} frustumCulled={false} />}
          {built.relief && reliefMat && (
            <mesh ref={reliefMesh} geometry={built.relief.geometry} material={reliefMat} position={[0, top, 0]} frustumCulled={false} />
          )}
          {built.diorama && built.dioramaHull && (
            <>
              <mesh ref={dioramaMesh} geometry={built.diorama} material={mats.toon} position={[0, top, 0]} frustumCulled={false} />
              <mesh ref={dioramaInk} geometry={built.dioramaHull} material={mats.inkThin} position={[0, top, 0]} frustumCulled={false} />
            </>
          )}
          {starCount > 0 && (
            <>
              <instancedMesh key={`s${starCount}`} ref={starMesh} args={[built.star, mats.toonInst, starCount]} frustumCulled={false} />
              <instancedMesh key={`si${starCount}`} ref={starInk} args={[built.starHull, mats.inkThin, starCount]} frustumCulled={false} />
            </>
          )}
        </>
      )}
    </group>
  );
}
