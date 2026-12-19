/**
 * The QR Moon (D-23 v2, every-qrcode.com's Terrain look): in 3D the join QR is a chunky floating mini moon, a
 * puffy buttery dome (hills sculpted from the code's smoothed ink, three finder crater bowls) over a craggy
 * twilight-plum underbelly, with ONE golden Moon Tree, a little '26 flag, moon rocks and floating stars on top.
 * Faceted observatories stand on the exact dark rectangles of the code.
 *
 * Snap (0.45s): dual-pose dome and module meshes. Every vertex carries its moon pose (`aMoon`, `aMoonNormal`, `aTone`)
 * and its exact flat-sheet pose (`position`, `uv` into the canonical QR face); a ShaderMaterial blends them
 * per vertex on the GPU (`unfoldAt`: rim and underbelly first, dome centre last), so the moon unfolds into the
 * flat camera-facing QR sheet while the module pattern fades in. The rounded cream card scales in behind it,
 * the diorama pops away in the first half, and from `FACE_SWAP_AT` the canonical sharp-square face (nearest
 * filtered, full quiet zone) takes over, which a phone scans straight off the TV. Release plays it backwards.
 *
 * D-28: the card is a Moon medallion (`cardGeometry`: cel moon-cream squircle, crater scallops, ink outline,
 * twilight shadow) and the Moon Tree, its '26 flag and a few stars spring back onto its top rim
 * (`moonFrameDecorGeometry`), all strictly outside the sheet, so the snapped QR still reads as the Moon.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { QR_QUIET_ZONE, type QrMatrix } from "../lib/lobbyMath";
import { INK } from "./look";
import { hullGeometry, makeOutlineMaterial, makeToonMaterial, merge, outlineUniform, paint, part } from "./toon";
import { toTexture } from "./paintings";
import {
  moduleTerrace,
  walledBlocks,
  cachedLinkDna,
  cardScale,
  cityMatrix,
  decorScale,
  discToSquare,
  FACE_SWAP_AT,
  frameDecorScale,
  MOON_FRAME,
  moonFrameRadius,
  moonSample,
  moonSteps,
  MOON_RADIUS,
  planCity,
  QR_SHEET,
  slabEase,
  SNAP_SECONDS,
  squareToDisc,
  unfoldAt,
  UNFOLD_STAGGER,
  type Decor,
  type MoonPlan,
  type QrCity,
} from "./qrCity";
import { BACK, CAMERA_QUAT } from "./stage";

/** Side of the flat QR card (slab-local units); the moon's diameter. */
export const SLAB = MOON_RADIUS * 2;
/** Thickness of the slab's physics deck (`layout.ts`): the moon's rim sits on its top face. */
export const SLAB_THICK = 0.8;
/** Share of the smaller view dimension the flat card fills. */
export const FLAT_FILL = 0.62;
/** Side of the flat QR sheet (code plus quiet zone) on the card. */
const QR_SIZE = QR_SHEET;
/** The moon's radius and the height of its rim (the deck's top face). */
const MOON_R = MOON_RADIUS;
const TOP = SLAB_THICK / 2;
/** The flat sheet floats just proud of the card. */
const FLAT_Y = TOP + 0.006;

/** Morph mesh resolution: dome sheet vertices per side and underbelly segments (ink hull: coarser). */
export const MOON_GRID = 41;
export const MOON_SEGMENTS = 48;
export const HULL_GRID = 19;
export const HULL_SEGMENTS = 24;

const BELLY: ReadonlyArray<readonly [number, number]> = [
  [1.035, -0.05],
  [1.03, 0.4],
  [0.94, 0.95],
  [0.72, 1.6],
  [0.42, 2.2],
];
const BELLY_TIP = 2.75;

/** Moon palette: buttery crust, sunbeam hills, moon-dust dips, lavender crater bowls, plum underbelly. */
const MOON_CREAM = "#FFF2CF";
const MOON_GOLD = "#FFE184";
const MOON_DUST = "#F3DDB5";
const MOON_CRATER = "#B9ABDB";
const MOON_CRUST = "#F2C97E";
/**
 * Cel elevation bands, rim to summit (bold, flat colour per band with an ink contour line where one meets the
 * next): moon-dust lowlands, cream plains, butter uplands, gold highlands and the bright summit mesa.
 */
const ELEVATION_BANDS = ["#EBD2A6", MOON_DUST, MOON_CREAM, "#FFE9A6", MOON_GOLD, "#FFD15C"] as const;
const BELLY_TOP = "#4A4266";
const BELLY_DEEP = "#2E283F";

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

/** Gentle hover of the floating moon (world units); physics colliders follow the same curve. */
export function slabBob(time: number): number {
  return Math.sin(time * 1.1) * 0.14;
}

/**
 * DER-16: the QR sheet's paper (quiet zone and light modules) is the Moon face's own eggshell (`FRAME_FACE`), so
 * the snapped code melts into the medallion with no harsh off-white square around it.
 */
export const QR_FACE_BG = "#FFF3DC";

/** The canonical flat QR face: sharp square modules inside the full quiet zone (scanner-perfect). */
export function paintQrFace(m: QrMatrix): HTMLCanvasElement {
  const n = m.size;
  const step = 32;
  const px = step * (n + QR_QUIET_ZONE * 2);
  const c = document.createElement("canvas");
  c.width = px;
  c.height = px;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = QR_FACE_BG;
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = INK;
  for (let r = 0; r < n; r++) {
    for (let col = 0; col < n; col++) if (m.dark[r * n + col]) ctx.fillRect((col + QR_QUIET_ZONE) * step, (r + QR_QUIET_ZONE) * step, step, step);
  }
  return c;
}

// ---------------------------------------------------------------------------
// The dual-pose morph mesh
// ---------------------------------------------------------------------------

/** Slab-local moon-pose point of disc point (x, z) standing `ground` moon radii above the rim, plus `lift`. */
function moonPoint(x: number, z: number, ground: number, lift = 0, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(x * MOON_R, TOP + ground * MOON_R + lift, z * MOON_R);
}

/** Slab-local flat-sheet point of disc point (x, z): where that bit of moon lands on the unfolded QR. */
function flatPoint(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
  const [a, b] = discToSquare(x, z);
  return out.set((a * QR_SIZE) / 2, FLAT_Y, (b * QR_SIZE) / 2);
}

const smooth = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x, a, b);

/**
 * Moon-pose tint of a dome point over its elevation band (`ELEVATION_BANDS`, painted per pixel in the shader):
 * rgb is the tint (lavender crater bowls, the toasted crust ring), the returned weight how much of it shows.
 */
function domeTint(s: ReturnType<typeof moonSample>, rho: number, out: THREE.Color): number {
  const bowl = Math.min(1, 1.5 * s.crater);
  const crust = 0.75 * smooth(0.88, 1, rho);
  if (bowl >= crust) {
    out.set(MOON_CRATER);
    return bowl;
  }
  out.set(MOON_CRUST);
  return crust;
}

/** Triangles of `moonMorphGeometry(plan, grid, segments)`: the dome sheet plus the underbelly rings and tip fan. */
export function moonMorphTris(grid: number, segments: number): number {
  return (grid - 1) ** 2 * 2 + (BELLY.length - 1) * segments * 2 + segments;
}

/**
 * One morph mesh for the whole moon. `position`/`uv` are the flat pose: a `grid`×`grid` sheet exactly covering
 * the canonical QR face, and the underbelly folded flat just behind the card's edge. `aMoon`/`aMoonNormal`/
 * `aTone` are the moon pose: the same sheet mapped onto the disc and raised into the dome (`moonSample`), and
 * a `segments`-sided craggy plum cone hanging under it. `aDelay` staggers the unfold (`unfoldAt`).
 */
export function moonMorphGeometry(plan: MoonPlan, grid: number = MOON_GRID, segments: number = MOON_SEGMENTS): THREE.BufferGeometry {
  const flat: number[] = [];
  const moon: number[] = [];
  const uvs: number[] = [];
  const delay: number[] = [];
  const tone: number[] = [];
  const tint: number[] = [];
  const elev: number[] = [];
  const index: number[] = [];
  const c = new THREE.Color();
  const v = new THREE.Vector3();
  const peak = Math.max(...Array.from({ length: 21 * 21 }, (_, i) => moonSample(plan, (i % 21) / 10 - 1, Math.floor(i / 21) / 10 - 1).height), 1e-6);
  const push = (fp: THREE.Vector3, mp: THREE.Vector3, u: number, w: number, d: number, col: THREE.Color, weight = 1, h = 0) => {
    flat.push(fp.x, fp.y, fp.z);
    moon.push(mp.x, mp.y, mp.z);
    uvs.push(u, w);
    delay.push(d);
    tone.push(col.r, col.g, col.b);
    tint.push(weight);
    elev.push(h);
  };

  // Dome sheet: row j runs along slab +Z (QR rows), column i along +X (QR columns).
  for (let j = 0; j < grid; j++) {
    for (let i = 0; i < grid; i++) {
      const a = (i / (grid - 1)) * 2 - 1;
      const b = (j / (grid - 1)) * 2 - 1;
      const [x, z] = squareToDisc(a, b);
      const rho = Math.min(1, Math.hypot(x, z));
      const s = moonSample(plan, x, z);
      const weight = domeTint(s, rho, c);
      const h = Math.max(0, s.height) / peak;
      push(new THREE.Vector3((a * QR_SIZE) / 2, FLAT_Y, (b * QR_SIZE) / 2), moonPoint(x, z, s.height, 0, v), (a + 1) / 2, 1 - (b + 1) / 2, 1 - rho, c, weight, h);
    }
  }
  for (let j = 0; j < grid - 1; j++) {
    for (let i = 0; i < grid - 1; i++) {
      const k = j * grid + i;
      // Counter-clockwise seen from +Y, in both poses (the disc mapping keeps orientation).
      index.push(k, k + grid, k + 1, k + 1, k + grid, k + grid + 1);
    }
  }

  // Underbelly rings, each folding flat to a shrinking square just behind the card.
  const base = grid * grid;
  BELLY.forEach(([radius, drop], ring) => {
    c.set(BELLY_TOP).lerp(new THREE.Color(BELLY_DEEP), smooth(1, 3, ring));
    for (let s = 0; s < segments; s++) {
      const th = (s / segments) * Math.PI * 2;
      const jr = ring === 0 ? 0.01 : 0.07;
      const r = radius * (1 + (plan.crag[(ring * 13 + s) % plan.crag.length]! - 0.5) * 2 * jr);
      const y = TOP - drop + (ring === 0 ? 0 : (plan.crag[(ring * 29 + s * 7) % plan.crag.length]! - 0.5) * 0.18);
      const cos = Math.cos(th);
      const sin = Math.sin(th);
      const edge = ((QR_SIZE / 2) * (0.98 - 0.12 * ring)) / Math.max(Math.abs(cos), Math.abs(sin));
      push(new THREE.Vector3(cos * edge, FLAT_Y - 0.06 - 0.01 * ring, sin * edge), v.set(cos * r * MOON_R, y, sin * r * MOON_R), 0.01, 0.99, 0, c);
    }
  });
  const tip = base + BELLY.length * segments;
  push(new THREE.Vector3(0, FLAT_Y - 0.12, 0), v.set(0, TOP - BELLY_TIP, 0), 0.01, 0.99, 0, c.set(BELLY_DEEP));
  for (let ring = 0; ring < BELLY.length - 1; ring++) {
    for (let s = 0; s < segments; s++) {
      const u0 = base + ring * segments + s;
      const u1 = base + ring * segments + ((s + 1) % segments);
      // Outward- and downward-facing: (upper s, upper s+1, lower s), (upper s+1, lower s+1, lower s).
      index.push(u0, u1, u0 + segments, u1, u1 + segments, u0 + segments);
    }
  }
  const last = base + (BELLY.length - 1) * segments;
  for (let s = 0; s < segments; s++) index.push(last + s, last + ((s + 1) % segments), tip);

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(flat, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute("aMoon", new THREE.Float32BufferAttribute(moon, 3));
  g.setAttribute("aDelay", new THREE.Float32BufferAttribute(delay, 1));
  g.setAttribute("aTone", new THREE.Float32BufferAttribute(tone, 3));
  g.setAttribute("aTint", new THREE.Float32BufferAttribute(tint, 1));
  g.setAttribute("aElev", new THREE.Float32BufferAttribute(elev, 1));
  g.setIndex(index);
  // Smooth moon-pose normals, from the moon positions over the same triangles.
  const shape = new THREE.BufferGeometry();
  shape.setAttribute("position", new THREE.Float32BufferAttribute(moon, 3));
  shape.setIndex(index);
  shape.computeVertexNormals();
  g.setAttribute("aMoonNormal", shape.getAttribute("normal"));
  shape.dispose();
  return g;
}

/** Per-vertex unfold, exactly `unfoldAt` in `qrCity.ts`. */
const MORPH_HEAD = /* glsl */ `
  uniform float uT;
  attribute vec3 aMoon;
  attribute vec3 aMoonNormal;
  attribute float aDelay;
  float easeInOutCubic(float x) {
    return x < 0.5 ? 4.0 * x * x * x : 1.0 - pow(-2.0 * x + 2.0, 3.0) / 2.0;
  }
  float unfold() {
    float t = min(uT / ${FACE_SWAP_AT.toFixed(4)}, 1.0);
    return easeInOutCubic(clamp((t - aDelay * ${UNFOLD_STAGGER.toFixed(4)}) / ${(1 - UNFOLD_STAGGER).toFixed(4)}, 0.0, 1.0));
  }
`;

/** Shared light: upper-right-front, matching the toon kit (`toon.ts`). */
const LIGHT = new THREE.Vector3(0.55, 1, 0.25).normalize();

export function buildModules(city: QrCity) {
  const geometry = moduleGeometry(city);
  const material = moduleMaterial();
  return { geometry, material, dispose() {
    geometry.dispose();
    material.dispose();
  } };
}

/** Roofs first, then skirts. Dense codes keep faceted ridges even when there isn't room
 * for four walls per rectangle. Reserve walls for the observatories and beacons first. */
export function moduleGeometry(city: QrCity): THREE.BufferGeometry {
  const flat: number[] = [], moon: number[] = [], tones: number[] = [], delays: number[] = [];
  const unit = QR_SHEET / city.moon.sheet;
  const walls = walledBlocks(city);
  type Point = { target: THREE.Vector3; perch: THREE.Vector3; delay: number };
  const skirts: Array<() => void> = [];
  function emit(hex: string, ...points: Point[]) {
    const color = new THREE.Color(hex);
    for (const p of points) {
      flat.push(...p.target.toArray());
      moon.push(...p.perch.toArray());
      delays.push(p.delay);
      tones.push(...color.toArray());
    }
  }
  for (const block of city.blocks) {
    const { row, col, rows, cols, kind } = block;
    const tower = walls.has(block);
    const { core, seed, lift: height, ground, rho } = moduleTerrace(city.moon, block);
    const beacon = kind === "alignment";
    const jewel = row > 6 ? "#6B365C" : col > 6 ? "#364982" : "#5B3573";
    const tone = core ? jewel : kind === "finder" ? "#362B52"
      : ["#4C3A74", "#3B427A", "#633F75"][seed % 3]!;
    const cap = core ? jewel : beacon ? (rows * cols === 1 ? "#FFCB62" : "#B9ABDB")
      : kind === "finder" ? "#56416F" : seed === 0 ? "#EBBB72" : ["#9275C2", "#737FC2", "#B576A9"][seed % 3]!;
    function corner(i: number, j: number, top: boolean): Point {
      const u = col + i * cols - city.size / 2;
      const v = row + j * rows - city.size / 2;
      const inset = top ? (core ? 0.33 : kind === "finder" ? 0.04 : 0.12) : 0;
      const [x, z] = squareToDisc(2 * (u + (1 - 2 * i) * inset) / city.moon.sheet,
        2 * (v + (1 - 2 * j) * inset) / city.moon.sheet);
      const lift = !top ? -0.08 : tower || i === j ? height : 0;
      return {
        target: new THREE.Vector3(unit * u, FLAT_Y + (top ? 0.05 : 0.01), unit * v),
        perch: moonPoint(x, z, top && tower && (core || kind !== "finder") ? ground : moonSample(city.moon, x, z).height, lift),
        delay: core ? 1 - rho : 1 - Math.min(1, Math.hypot(x, z)),
      };
    }
    const roof = [corner(0, 0, true), corner(0, 1, true), corner(1, 1, true), corner(1, 0, true)] as const;
    const [a, b, c, d] = roof;
    emit(cap, a, b, c, a, c, d);
    if (core) skirts.push(() => {
      // A small gold pyramid shrinks to one point inside the flat 3x3 core.
      const center = a.perch.clone().lerp(c.perch, 0.5);
      const target = a.target.clone().lerp(c.target, 0.5);
      const tip = { target, perch: center.clone().addScaledVector(UP_Y, 0.33), delay: a.delay };
      const rim = roof.map(p => ({ target, perch: center.clone().lerp(p.perch, 0.46), delay: a.delay }));
      for (let i = 0; i < 4; i++) emit("#FFD56D", rim[i]!, rim[(i + 1) % 4]!, tip);
    });
    if (tower) skirts.push(() => {
      const base = [corner(0, 0, false), corner(0, 1, false), corner(1, 1, false), corner(1, 0, false)];
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        emit(tone, roof[i]!, base[i]!, base[j]!, roof[i]!, base[j]!, roof[j]!);
      }
    });
  }
  for (const draw of skirts) draw();
  const geometry = new THREE.BufferGeometry();
  const pose = new THREE.Float32BufferAttribute(moon, 3);
  geometry.setAttribute("position", pose);
  geometry.computeVertexNormals();
  geometry.setAttribute("aMoonNormal", geometry.getAttribute("normal"));
  geometry.deleteAttribute("normal");
  geometry.setAttribute("aMoon", pose);
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(flat, 3));
  geometry.setAttribute("aTone", new THREE.Float32BufferAttribute(tones, 3));
  geometry.setAttribute("aDelay", new THREE.Float32BufferAttribute(delays, 1));
  return geometry;
}

function moduleMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { uT: { value: 0 }, uInk: { value: new THREE.Color(INK) }, uLight: { value: LIGHT } },
    vertexShader: /* glsl */ `
      ${MORPH_HEAD}
      attribute vec3 aTone;
      uniform vec3 uInk, uLight;
      varying vec3 vColor;
      void main() {
        float k = unfold();
        float d = dot(mat3(modelMatrix) * aMoonNormal, uLight);
        float band = d > 0.78 ? 1.45 : d > 0.15 ? 1.0 : 0.58;
        vColor = mix(aTone * band, uInk, smoothstep(0.45, ${FACE_SWAP_AT.toFixed(4)}, uT));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(mix(aMoon, position, k), 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      void main() {
        gl_FragColor = vec4(vColor, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

/**
 * The moon's morph material: positions and normals blend moon → flat per vertex; colour blends the cel-shaded
 * moon tone (the toon kit's three bands) into the nearest-filtered QR face as each point lands.
 */
function moonMaterial(face: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uT: { value: 0 },
      uFace: { value: face },
      uLight: { value: LIGHT },
      uBands: { value: ELEVATION_BANDS.map((hex) => new THREE.Color(hex)) },
    },
    vertexShader: /* glsl */ `
      ${MORPH_HEAD}
      attribute vec3 aTone;
      attribute float aTint;
      attribute float aElev;
      varying vec3 vTone;
      varying float vTint;
      varying float vElev;
      varying vec3 vN;
      varying vec2 vUv;
      varying float vFlat;
      void main() {
        float k = unfold();
        vec3 n = mix(aMoonNormal, vec3(0.0, 1.0, 0.0), k);
        n = length(n) > 1e-3 ? normalize(n) : vec3(0.0, 1.0, 0.0);
        vN = normalize(mat3(modelMatrix) * n);
        vTone = aTone;
        vTint = aTint;
        vElev = aElev;
        vUv = uv;
        vFlat = smoothstep(0.45, 0.9, k);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(mix(aMoon, position, k), 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uFace;
      uniform vec3 uLight;
      uniform vec3 uBands[${ELEVATION_BANDS.length}];
      varying vec3 vTone;
      varying float vTint;
      varying float vElev;
      varying vec3 vN;
      varying vec2 vUv;
      varying float vFlat;
      /** Flat cel colour of the elevation band, with a thin ink contour where it meets the band below. */
      vec3 elevation(float h) {
        float b = clamp(h, 0.0, 0.999) * ${ELEVATION_BANDS.length.toFixed(1)};
        int i = int(floor(b));
        vec3 col = uBands[0];
        for (int k = 1; k < ${ELEVATION_BANDS.length}; k++) if (k == i) col = uBands[k];
        float f = fract(b);
        float contour = i > 0 ? 1.0 - smoothstep(0.0, 0.09, f) : 0.0;
        return mix(col, col * vec3(0.62, 0.52, 0.66), contour * 0.55);
      }
      vec3 toon(vec3 base, vec3 n) {
        float d = dot(normalize(n), uLight);
        vec3 plum = vec3(0.42, 0.30, 0.55);
        if (d > 0.82) return base * 1.04;
        if (d > 0.18) return base;
        if (d > -0.35) return mix(base * 0.84, base * plum * 1.35, 0.22);
        return mix(base * 0.7, base * plum * 1.2, 0.32);
      }
      void main() {
        vec3 base = vElev > 0.0 || vTint > 0.0 ? mix(elevation(vElev), vTone, clamp(vTint, 0.0, 1.0)) : vTone;
        gl_FragColor = vec4(mix(toon(base, vN), texture2D(uFace, vUv).rgb, vFlat), 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

/** Constant-width ink outline (inverted hull) of the morph mesh, thinning to nothing as it unfolds. */
function moonInkMaterial(px = 2.6): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: { uT: { value: 0 }, uWidth: outlineUniform, uPx: { value: px }, uColor: { value: new THREE.Color(INK) } },
    vertexShader: /* glsl */ `
      ${MORPH_HEAD}
      uniform float uWidth;
      uniform float uPx;
      void main() {
        float k = unfold();
        vec4 wp = modelMatrix * vec4(mix(aMoon, position, k), 1.0);
        wp.xyz += normalize(mat3(modelMatrix) * aMoonNormal) * uWidth * uPx * (1.0 - k);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      void main() {
        gl_FragColor = vec4(uColor, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

/** Squircle outline (x, y) of the Moon frame grown by `grow`, centred at (`cx`, `cy`). */
function squircle(grow: number, cx = 0, cy = 0, n = 64): THREE.Shape {
  const sh = new THREE.Shape();
  for (let i = 0; i < n; i++) {
    const th = (i / n) * Math.PI * 2;
    const r = moonFrameRadius(th) + grow;
    const x = cx + Math.cos(th) * r;
    const y = cy + Math.sin(th) * r;
    if (i === 0) sh.moveTo(x, y);
    else sh.lineTo(x, y);
  }
  sh.closePath();
  return sh;
}

/** A flat filled disc (x, y) for crater scallops. */
function discShape(cx: number, cy: number, r: number): THREE.Shape {
  const sh = new THREE.Shape();
  sh.absarc(cx, cy, r, 0, Math.PI * 2, false);
  return sh;
}

/** Moon-frame palette (D-28): cream face, sunlit bevel, moon-dust shade band, lavender craters, twilight shadow. */
const FRAME_FACE = QR_FACE_BG;
const FRAME_SHADE = "#F2C97E";
const FRAME_CRATER = "#C9BCE6";
const FRAME_CRATER_LIP = "#A796CF";
const FRAME_SHADOW = "#3B3457";

/**
 * D-28: the snapped QR's Moon medallion (centred at the origin, facing +Y, one flat vertex-coloured mesh). Back to
 * front: a twilight underside shadow offset toward screen bottom-right, the bold ink outline, a moon-dust shade
 * band, the sunlit cream face (shifted up-left, so the shade band reads as a cel bevel on the lower-right rim),
 * lavender crater scallops in the rim band, and the face's own eggshell behind the QR sheet (DER-16: no lighter
 * square). Only that plain eggshell sits under the sheet: every crater and the bevel stay outside it, so the
 * quiet zone is clean.
 */
export function cardGeometry(): THREE.BufferGeometry {
  // Shape (x, y) → slab (x, −y) after rotateX(−π/2): shape +y is slab −Z, which the flat pose shows as screen up.
  const layers: Array<[THREE.Shape, string]> = [
    [squircle(MOON_FRAME.ink, MOON_FRAME.shadow[0], -MOON_FRAME.shadow[1]), FRAME_SHADOW],
    [squircle(MOON_FRAME.ink), INK],
    [squircle(0), FRAME_SHADE],
    [squircle(-0.2, -0.07, 0.07), FRAME_FACE],
  ];
  for (const [x, z, r] of MOON_FRAME.craters) {
    layers.push([discShape(x + r * 0.12, -z - r * 0.12, r * 1.12), FRAME_CRATER_LIP]);
    layers.push([discShape(x, -z, r), FRAME_CRATER]);
  }
  const sheet = new THREE.Shape();
  const h = QR_SIZE / 2 + 0.06;
  sheet.moveTo(-h, -h);
  sheet.lineTo(h, -h);
  sheet.lineTo(h, h);
  sheet.lineTo(-h, h);
  sheet.closePath();
  layers.push([sheet, FRAME_FACE]);
  const parts = layers.map(([shape, hex], i) => {
    const g = new THREE.ShapeGeometry(shape, 10);
    g.deleteAttribute("uv");
    g.deleteAttribute("normal");
    g.rotateX(-Math.PI / 2);
    g.translate(0, i * 0.0008, 0);
    paint(g, hex);
    return g.toNonIndexed();
  });
  return merge(parts);
}

/**
 * D-28: the Moon frame's perched decor (one toon mesh + ink hull): the golden Moon Tree and its '26 flag standing
 * up off the medallion's top rim toward the top-right corner, plus a few floating gold stars just off the rim.
 * Built standing up toward screen-up in the flat pose (slab −Z), facing the camera (slab +Y).
 */
export function moonFrameDecorGeometry(): THREE.BufferGeometry {
  const standUp = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
  const at = (geo: THREE.BufferGeometry, x: number, z: number, scale: number) =>
    geo.applyMatrix4(standUp).applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, FLAT_Y + 0.04, z), new THREE.Quaternion(), new THREE.Vector3(scale, scale, scale)));
  const { tree, flag, stars } = MOON_FRAME;
  const gold = TOY_RAMPS.sunbeam[500];
  // Relative to the tree's foot, the pivot the decor springs out of (`frameDecorScale`).
  return merge([
    at(moonTreeGeometry(), tree.x, tree.z, tree.scale),
    // The flag is authored turned 45° for the iso moon: face it square to the camera here.
    at(moonFlagGeometry().rotateY(Math.PI / 4), flag.x, flag.z, flag.scale),
    ...stars.map(([x, z, k]) => at(part(starShape(), gold, [0, 0, 0]), x, z, k)),
  ]).translate(-tree.x, -(FLAT_Y + 0.04), -tree.z);
}

/** Where `moonFrameDecorGeometry` is anchored (slab-local): the Moon Tree's foot on the top rim. */
export const FRAME_DECOR_PIVOT: readonly [number, number, number] = [MOON_FRAME.tree.x, FLAT_Y + 0.04, MOON_FRAME.tree.z];

// ---------------------------------------------------------------------------
// The diorama: Moon Tree, '26 flag, rocks, stars
// ---------------------------------------------------------------------------

/** One floating gold star (extruded, bevelled), centred at the origin. */
export function starShape(): THREE.ExtrudeGeometry {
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

/** A chunky faceted lunar boulder with a pebble at its foot (base at the origin). */
function moonRockGeometry(hex: string, pebble: string): THREE.BufferGeometry {
  return merge([
    part(new THREE.DodecahedronGeometry(0.36, 0), hex, [0, 0.16, 0], [0.3, 0.5, 0.2]).scale(1, 0.72, 1),
    part(new THREE.DodecahedronGeometry(0.16, 0), pebble, [0.38, 0.05, 0.14], [0.6, 0.1, 0]).scale(1, 0.7, 1),
  ]);
}

/** Moon-pose slab-local position of a diorama piece. */
const decorPoint = (d: Decor, out = new THREE.Vector3()) => moonPoint(d.x, d.z, d.ground, d.lift, out);

/**
 * The diorama as ONE geometry, relative to the Moon Tree's foot (the pivot it pops away into): the tree on the
 * summit, the flag on its ridge and the rocks on the flanks. One toon draw call plus one ink hull.
 */
export function moonDioramaGeometry(city: Pick<QrCity, "tree" | "flag" | "rocks">): THREE.BufferGeometry {
  const pivot = decorPoint(city.tree);
  const place = (geo: THREE.BufferGeometry, d: Decor) =>
    geo.applyMatrix4(
      new THREE.Matrix4().compose(decorPoint(d).sub(pivot), new THREE.Quaternion().setFromAxisAngle(UP_Y, d.spin), new THREE.Vector3(d.scale, d.scale, d.scale)),
    );
  return merge([
    place(moonTreeGeometry(), city.tree),
    place(moonFlagGeometry(), city.flag),
    ...city.rocks.map((d, i) => place(i % 2 === 0 ? moonRockGeometry("#A99DC4", "#D9CDB8") : moonRockGeometry("#D2C2A4", "#A99DC4"), d)),
  ]);
}

// ---------------------------------------------------------------------------
// Plan + physics
// ---------------------------------------------------------------------------

/**
 * The link's moon. Link DNA resolves asynchronously (WebCrypto), so this is null for the first frame or two.
 * The moon art and its physics colliders both read it, from one memoized plan per URL.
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

/**
 * Walkable steps over the moon's dome for the slab's kinematic body: slab-local (x, z, half-width, half-depth,
 * height above the deck's top face), each column as tall as the mean dome surface over it (`moonSteps`).
 */
export function blockBoxes(city: QrCity): Array<[number, number, number, number, number]> {
  return moonSteps(city.moon)
    .map(([x, z, hx, hz, h]): [number, number, number, number, number] => [x * MOON_R, z * MOON_R, hx * MOON_R, hz * MOON_R, h * MOON_R])
    .filter((b) => b[4] > 0.02);
}

// ---------------------------------------------------------------------------
// The component
// ---------------------------------------------------------------------------

export interface QrSlabProps {
  url: string;
  snapped: boolean;
  chaos: SlabPose;
  /** Reports morph progress (0 moon → 1 flat) whenever it changes. */
  onProgress?: (t: number) => void;
  /** Respect prefers-reduced-motion: no hover bob. */
  still?: boolean;
  /** Yeet wind-up: the floating moon rumbles in place before it snaps. */
  quake?: boolean;
}

export function QrSlab({ url, snapped, chaos, onProgress, still = false, quake = false }: QrSlabProps) {
  const camera = useThree((s) => s.camera) as THREE.OrthographicCamera;
  const matrix = useMemo(() => cityMatrix(url), [url]);
  const city = useQrCity(url);

  const face = useMemo(() => {
    const tex = toTexture(paintQrFace(matrix), 1);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
  }, [matrix]);

  const statics = useMemo(
    () => ({ card: cardGeometry(), quad: new THREE.PlaneGeometry(QR_SIZE, QR_SIZE).rotateX(-Math.PI / 2), star: starShape(), frameDecor: moonFrameDecorGeometry() }),
    [],
  );
  const starHull = useMemo(() => hullGeometry(statics.star), [statics]);
  const frameDecorHull = useMemo(() => hullGeometry(statics.frameDecor), [statics]);

  const built = useMemo(() => {
    if (!city) return null;
    const diorama = moonDioramaGeometry(city);
    return {
      modules: buildModules(city),
      moon: moonMorphGeometry(city.moon, MOON_GRID, MOON_SEGMENTS),
      hull: moonMorphGeometry(city.moon, HULL_GRID, HULL_SEGMENTS),
      diorama,
      dioramaHull: hullGeometry(diorama),
      pivotMoon: decorPoint(city.tree),
      pivotFlat: flatPoint(city.tree.x, city.tree.z),
      pivotDelay: 1 - Math.min(1, Math.hypot(city.tree.x, city.tree.z)),
      tree: city.tree,
      stars: city.stars,
    };
  }, [city]);

  const mats = useMemo(
    () => ({
      moon: moonMaterial(face),
      moonInk: moonInkMaterial(2.6),
      card: new THREE.MeshBasicMaterial({ vertexColors: true }),
      face: new THREE.MeshBasicMaterial({ map: face }),
      toon: makeToonMaterial(),
      toonInst: makeToonMaterial({ vertexColors: false }),
      inkThin: makeOutlineMaterial(1.8),
    }),
    [face],
  );

  useEffect(() => () => face.dispose(), [face]);
  useEffect(
    () => () => {
      statics.card.dispose();
      statics.quad.dispose();
      statics.star.dispose();
      statics.frameDecor.dispose();
      starHull.dispose();
      frameDecorHull.dispose();
    },
    [statics, starHull, frameDecorHull],
  );
  useEffect(
    () => () => {
      built?.modules.dispose();
      for (const g of built ? [built.moon, built.hull, built.diorama, built.dioramaHull] : []) g.dispose();
    },
    [built],
  );
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);

  const group = useRef<THREE.Group>(null);
  const modules = useRef<THREE.Mesh>(null);
  const moonMesh = useRef<THREE.Mesh>(null);
  const moonInk = useRef<THREE.Mesh>(null);
  const card = useRef<THREE.Mesh>(null);
  const faceMesh = useRef<THREE.Mesh>(null);
  const dioramaMesh = useRef<THREE.Mesh>(null);
  const dioramaInk = useRef<THREE.Mesh>(null);
  const starMesh = useRef<THREE.InstancedMesh>(null);
  const starInk = useRef<THREE.InstancedMesh>(null);
  const frameDecor = useRef<THREE.Mesh>(null);
  const frameDecorInk = useRef<THREE.Mesh>(null);
  const progress = useRef(snapped ? 1 : 0);
  const reported = useRef(-1);

  // Stars are gold and share one instance matrix with their ink hulls.
  useEffect(() => {
    const s = starMesh.current;
    if (!s) return;
    const gold = new THREE.Color(TOY_RAMPS.sunbeam[500]);
    for (let i = 0; i < s.count; i++) s.setColorAt(i, gold);
    if (s.instanceColor) s.instanceColor.needsUpdate = true;
    if (starInk.current) starInk.current.instanceMatrix = s.instanceMatrix;
  }, [built]);

  const tmp = useMemo(
    () => ({
      m: new THREE.Matrix4(),
      p: new THREE.Vector3(),
      pivot: new THREE.Vector3(),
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

    // The moon unfolds on the GPU; once it is flat the canonical sharp-square face takes over.
    const flatFace = t >= FACE_SWAP_AT;
    if (built) built.modules.material.uniforms.uT!.value = t;
    if (modules.current) modules.current.visible = !flatFace;
    mats.moon.uniforms.uT!.value = t;
    mats.moonInk.uniforms.uT!.value = t;
    if (moonMesh.current) moonMesh.current.visible = !flatFace;
    if (moonInk.current) moonInk.current.visible = t < 0.5;
    if (faceMesh.current) faceMesh.current.visible = flatFace;
    const cs = cardScale(t);
    if (card.current) {
      card.current.scale.setScalar(Math.max(1e-3, cs));
      card.current.visible = cs > 0.01;
    }

    // D-28: the Moon frame's tree, flag and stars spring back onto the medallion's top rim at the end.
    const fs = frameDecorScale(t);
    for (const fm of [frameDecor.current, frameDecorInk.current]) {
      if (!fm) continue;
      fm.scale.setScalar(Math.max(1e-3, fs));
      fm.visible = fs > 0.01;
    }

    // The diorama rides the summit down as it unfolds and pops away into the tree's foot; stars with it.
    const ds = decorScale(t);
    if (built) {
      tmp.pivot.copy(built.pivotMoon).lerp(built.pivotFlat, unfoldAt(t, built.pivotDelay));
      for (const dm of [dioramaMesh.current, dioramaInk.current]) {
        if (!dm) continue;
        dm.position.copy(tmp.pivot);
        dm.scale.setScalar(Math.max(1e-3, ds));
        dm.visible = ds > 0.01;
      }
      const sm = starMesh.current;
      if (sm) {
        built.stars.forEach((d, i) => {
          tmp.p.set((d.x - built.tree.x) * MOON_R * ds, d.lift * ds, (d.z - built.tree.z) * MOON_R * ds).add(tmp.pivot);
          if (!still) tmp.p.y += Math.sin(time * 1.6 + i * 2) * 0.14;
          // Wobble around facing the camera; never spin edge-on.
          tmp.q.setFromEuler(tmp.e.set(0.15, -Math.PI / 4 + (still ? 0 : Math.sin(time * 1.3 + i) * 0.45), still ? 0 : Math.sin(time * 0.9 + i) * 0.2));
          tmp.s.setScalar(Math.max(1e-3, d.scale * ds));
          sm.setMatrixAt(i, tmp.m.compose(tmp.p, tmp.q, tmp.s));
        });
        sm.instanceMatrix.needsUpdate = true;
        sm.visible = ds > 0.01;
        if (starInk.current) starInk.current.visible = ds > 0.01;
      }
    }

    if (Math.abs(t - reported.current) > 1e-3 || (t !== reported.current && (t === 0 || t === 1))) {
      reported.current = t;
      onProgress?.(t);
    }
  });

  const starCount = built?.stars.length ?? 0;
  return (
    <group ref={group}>
      <mesh ref={card} geometry={statics.card} material={mats.card} position={[0, TOP - 0.02, 0]} visible={false} />
      <mesh ref={faceMesh} geometry={statics.quad} material={mats.face} position={[0, FLAT_Y + 0.002, 0]} visible={false} />
      <mesh ref={frameDecor} geometry={statics.frameDecor} material={mats.toon} position={[...FRAME_DECOR_PIVOT]} visible={false} frustumCulled={false} />
      <mesh ref={frameDecorInk} geometry={frameDecorHull} material={mats.inkThin} position={[...FRAME_DECOR_PIVOT]} visible={false} frustumCulled={false} />
      {built && (
        <>
          <mesh ref={modules} geometry={built.modules.geometry} material={built.modules.material} frustumCulled={false} />
          <mesh ref={moonMesh} geometry={built.moon} material={mats.moon} frustumCulled={false} />
          <mesh ref={moonInk} geometry={built.hull} material={mats.moonInk} frustumCulled={false} />
          <mesh ref={dioramaMesh} geometry={built.diorama} material={mats.toon} frustumCulled={false} />
          <mesh ref={dioramaInk} geometry={built.dioramaHull} material={mats.inkThin} frustumCulled={false} />
          {starCount > 0 && (
            <>
              <instancedMesh key={`s${starCount}`} ref={starMesh} args={[statics.star, mats.toonInst, starCount]} frustumCulled={false} />
              <instancedMesh key={`si${starCount}`} ref={starInk} args={[starHull, mats.inkThin, starCount]} frustumCulled={false} />
            </>
          )}
        </>
      )}
    </group>
  );
}
