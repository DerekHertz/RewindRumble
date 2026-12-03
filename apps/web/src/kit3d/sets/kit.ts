/**
 * The D-22 "den kit": the family-room furniture every act set is dressed from (teal couch, brown
 * BarcaLounger with its footrest out, side tables, MacBooks, the lumpia platter, the rice cooker…), authored
 * once in the island's toon recipe. Each builder bakes its pieces into a `SetBuild` (one merged body, one ink
 * hull, one set of crease lines per set) and registers matching Rapier cuboids plus a spawn-keep-out footprint.
 *
 * Everything is axis-aligned on the island grid (the iso camera shows both axes), facing `+x` (screen
 * down-right) or `+z` (screen down-left).
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { DECK_TOP } from "../Island";
import { CREAM, INK } from "../look";
import { part } from "../toon";

/** [centerX, centerY, centerZ, halfX, halfY, halfZ] (island-local). */
export type Collider = readonly [number, number, number, number, number, number];
/** [x, z, halfX, halfZ]: a spawn / respawn / scatter keep-out. */
export type Footprint = readonly [number, number, number, number];

export interface SetBuild {
  outlined: THREE.BufferGeometry[];
  plain: THREE.BufferGeometry[];
  /** Furniture that also gets architectural crease lines. */
  crisp: THREE.BufferGeometry[];
  colliders: Collider[];
  footprints: Footprint[];
}

export const newBuild = (): SetBuild => ({ outlined: [], plain: [], crisp: [], colliders: [], footprints: [] });

export const C = {
  ink: INK,
  paper: CREAM,
  teal: "#3FA7A3",
  tealLight: "#5CC3BC",
  brown: "#8A5A3B",
  brownLight: "#A8714B",
  brownDark: "#5E3B27",
  oak: "#D8913F",
  oakDark: "#B8742F",
  silver: "#C9CED6",
  silverDark: "#9AA1AD",
  screen: TOY_RAMPS.sky[200],
  lumpia: "#D98A3C",
  lumpiaDark: "#B56522",
  sauce: "#D9483B",
  gold: "#E8B84A",
  goldDark: "#C08F27",
  brass: "#D8A93B",
  red: "#E4473C",
  manila: "#E9C98B",
} as const;

export const rbox = (w: number, h: number, d: number, r = 0.12) =>
  new RoundedBoxGeometry(w, h, d, 1, Math.min(r, w / 2.2, h / 2.2, d / 2.2));
export const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
export const cyl = (rt: number, rb: number, h: number, seg = 10) => new THREE.CylinderGeometry(rt, rb, h, seg);

export type Facing = "+x" | "+z";
type V3 = [number, number, number];

export interface PieceOpts {
  outline?: boolean;
  crisp?: boolean;
  glow?: number;
  rot?: V3;
}

/**
 * A local frame for one piece of furniture: authored facing `+x` (long axis along `z`) at the origin, placed
 * at (`ox`, `oz`) turned to `facing`. `y` values are absolute heights.
 */
export function placer(b: SetBuild, ox: number, oz: number, facing: Facing = "+x") {
  const turn = facing === "+x" ? 0 : -Math.PI / 2;
  const tx = (lx: number, lz: number): [number, number] => (facing === "+x" ? [ox + lx, oz + lz] : [ox - lz, oz + lx]);
  const halves = (hx: number, hz: number): [number, number] => (facing === "+x" ? [hx, hz] : [hz, hx]);
  return {
    piece(geo: THREE.BufferGeometry, hex: string, [lx, y, lz]: V3, o: PieceOpts = {}) {
      const [x, z] = tx(lx, lz);
      const r = o.rot ?? [0, 0, 0];
      const g = part(geo, hex, [x, y, z], [r[0], r[1] + turn, r[2]], o.glow ?? 1);
      (o.outline === false ? b.plain : b.outlined).push(g);
      if (o.crisp ?? o.outline !== false) b.crisp.push(g);
      return g;
    },
    collide(lx: number, y: number, lz: number, hx: number, hy: number, hz: number) {
      const [x, z] = tx(lx, lz);
      const [a, c] = halves(hx, hz);
      b.colliders.push([x, y, z, a, hy, c]);
    },
    foot(lx: number, lz: number, hx: number, hz: number) {
      const [x, z] = tx(lx, lz);
      const [a, c] = halves(hx, hz);
      b.footprints.push([x, z, a, c]);
    },
  };
}

/** The family's teal couch (facing `+x`, `len` long). Returns its seat height. */
export function couch(b: SetBuild, x: number, z: number, o: { facing?: Facing; len?: number; y0?: number } = {}): number {
  const L = o.len ?? 4.2;
  const y0 = o.y0 ?? DECK_TOP;
  const p = placer(b, x, z, o.facing);
  p.piece(rbox(1.9, 0.62, L, 0.16), C.teal, [0, y0 + 0.46, 0]);
  p.piece(rbox(0.6, 1.5, L, 0.22), C.teal, [-0.68, y0 + 1.12, 0]);
  for (const s of [-1, 1]) {
    p.piece(rbox(1.36, 0.34, L / 2 - 0.08, 0.14), C.tealLight, [0.2, y0 + 0.92, (s * L) / 4]);
    p.piece(rbox(0.42, 0.9, L / 2 - 0.12, 0.16), C.tealLight, [-0.3, y0 + 1.33, (s * L) / 4]);
    p.piece(rbox(1.95, 1.0, 0.5, 0.2), C.teal, [0, y0 + 0.7, s * (L / 2 + 0.2)]);
    for (const lx of [-0.75, 0.75]) p.piece(box(0.18, 0.22, 0.18), INK, [lx, y0 + 0.08, s * (L / 2 + 0.2)], { outline: false, crisp: false });
  }
  p.piece(rbox(0.34, 0.8, 0.8, 0.16), TOY_RAMPS.peach[300], [0.05, y0 + 1.45, L / 4 + 0.3], { rot: [-0.12, -0.2, 0.28] });
  p.collide(0, y0 + 0.545, 0, 0.95, 0.545, L / 2);
  p.collide(-0.68, y0 + 1.12, 0, 0.3, 0.75, L / 2);
  for (const s of [-1, 1]) p.collide(0, y0 + 0.72, s * (L / 2 + 0.2), 0.975, 0.5, 0.25);
  p.foot(-0.1, 0, 1.1, L / 2 + 0.5);
  return y0 + 1.09;
}

/** The brown BarcaLounger, reclined with its footrest out (facing `+x`). */
export function recliner(b: SetBuild, x: number, z: number, o: { facing?: Facing; y0?: number } = {}) {
  const y0 = o.y0 ?? DECK_TOP;
  const p = placer(b, x, z, o.facing);
  p.piece(rbox(1.5, 0.62, 1.5, 0.16), C.brown, [0, y0 + 0.42, 0]);
  p.piece(rbox(1.15, 0.26, 1.2, 0.12), C.brownLight, [0.12, y0 + 0.84, 0]);
  p.piece(rbox(0.5, 1.7, 1.5, 0.2), C.brown, [-0.7, y0 + 1.2, 0], { rot: [0, 0, 0.22] });
  p.piece(rbox(0.36, 0.5, 1.2, 0.14), C.brownLight, [-0.62, y0 + 1.9, 0], { rot: [0, 0, 0.22] });
  for (const s of [-1, 1]) p.piece(rbox(1.5, 0.92, 0.32, 0.14), C.brown, [0, y0 + 0.72, s * 0.86]);
  // Footrest kicked out on its scissor strut.
  p.piece(rbox(0.9, 0.2, 1.2, 0.08), C.brownLight, [1.25, y0 + 0.56, 0]);
  p.piece(box(0.7, 0.08, 0.1), C.brownDark, [0.95, y0 + 0.36, 0], { rot: [0, 0, -0.45], outline: false, crisp: false });
  p.collide(0, y0 + 0.5, 0, 0.75, 0.5, 1.0);
  p.collide(-0.7, y0 + 1.2, 0, 0.3, 0.9, 0.75);
  p.collide(1.25, y0 + 0.33, 0, 0.45, 0.33, 0.6);
  p.foot(0.3, 0, 1.4, 1.1);
}

/** A side table / bench: `w` × `d`, top at `h` above the floor. Returns the tabletop height. */
export function table(
  b: SetBuild,
  x: number,
  z: number,
  w: number,
  d: number,
  h: number,
  o: { top?: string; legs?: string; y0?: number } = {},
): number {
  const y0 = o.y0 ?? DECK_TOP;
  const p = placer(b, x, z);
  p.piece(rbox(w, 0.16, d, 0.06), o.top ?? "#E3A456", [0, y0 + h - 0.08, 0]);
  for (const [sx, sz] of [
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ] as const) {
    p.piece(box(0.16, h - 0.16, 0.16), o.legs ?? C.oakDark, [sx * (w / 2 - 0.16), y0 + (h - 0.16) / 2, sz * (d / 2 - 0.16)]);
  }
  p.collide(0, y0 + h / 2, 0, w / 2, h / 2, d / 2);
  p.foot(0, 0, w / 2 + 0.1, d / 2 + 0.1);
  return y0 + h;
}

/** An open MacBook on a surface at `y`, screen facing `facing`. */
export function macbook(b: SetBuild, x: number, y: number, z: number, facing: Facing = "+x") {
  const p = placer(b, x, z, facing);
  p.piece(box(0.62, 0.05, 0.9), C.silver, [0, y + 0.025, 0], { crisp: false });
  p.piece(box(0.05, 0.6, 0.9), C.silverDark, [-0.3, y + 0.32, 0], { rot: [0, 0, 0.22], crisp: false });
  p.piece(box(0.01, 0.48, 0.78), C.screen, [-0.265, y + 0.33, 0], { rot: [0, 0, 0.22], glow: 2.1, outline: false, crisp: false });
}

/** A coffee mug on a cream coaster at `y` (footprint radius `MUG_REACH`), handle toward screen right. */
export const MUG_REACH = 0.17;
export function mug(b: SetBuild, x: number, y: number, z: number) {
  const p = placer(b, x, z);
  p.piece(cyl(MUG_REACH, MUG_REACH, 0.03, 12), CREAM, [0, y + 0.015, 0], { crisp: false });
  // Every flat face sits at its own height, even back-to-back ones: the coaster's top (y + 0.03) sits just under
  // the mug's base (y + 0.032), and the coffee (y + 0.272 to y + 0.28) floats just proud of the rim cap (y + 0.27).
  p.piece(cyl(0.11, 0.1, 0.238, 10), TOY_RAMPS.coral[500], [0, y + 0.151, 0], { crisp: false });
  p.piece(cyl(0.085, 0.085, 0.008, 10), "#5B3A26", [0, y + 0.276, 0], { outline: false, crisp: false });
  p.piece(new THREE.TorusGeometry(0.065, 0.022, 5, 8), TOY_RAMPS.coral[500], [0.12, y + 0.16, 0], { crisp: false });
}

/**
 * The lumpia platter, `k`× size: chunky golden rolls stacked 4-3-2 on an oval plate (each with browned ends)
 * and a bowl of red sweet-chili sauce.
 */
export function lumpia(b: SetBuild, x: number, y: number, z: number, k = 1) {
  const p = placer(b, x, z);
  const plate = cyl(0.6 * k, 0.52 * k, 0.07 * k, 14);
  plate.scale(1, 1, 0.72);
  p.piece(plate, CREAM, [0, y + 0.035 * k, 0], { crisp: false });
  const R = 0.11 * k;
  const L = 0.56 * k;
  const roll = cyl(R, R, L, 8);
  const end = cyl(R * 0.92, R * 0.92, 0.05 * k, 8);
  const rows = [
    { n: 4, y: R + 0.07 * k },
    { n: 3, y: R * 2.7 + 0.07 * k },
    { n: 2, y: R * 4.4 + 0.07 * k },
  ];
  const lx0 = -0.2 * k;
  for (const { n, y: ly } of rows) {
    for (let i = 0; i < n; i++) {
      const lx = lx0 + (i - (n - 1) / 2) * R * 2.05;
      p.piece(roll.clone(), C.lumpia, [lx, y + ly, 0], { rot: [Math.PI / 2, 0, 0], outline: ly < R * 3, crisp: false });
      for (const s of [-1, 1]) p.piece(end.clone(), C.lumpiaDark, [lx, y + ly, (s * L) / 2], { rot: [Math.PI / 2, 0, 0], outline: false, crisp: false });
    }
  }
  // Sweet-chili bowl: cream bowl, glossy red sauce.
  p.piece(cyl(0.17 * k, 0.12 * k, 0.13 * k, 10), CREAM, [0.36 * k, y + 0.07 * k + 0.065 * k, 0.12 * k], { crisp: false });
  p.piece(cyl(0.145 * k, 0.145 * k, 0.02 * k, 10), C.sauce, [0.36 * k, y + 0.07 * k + 0.13 * k, 0.12 * k], { outline: false, crisp: false, glow: 1.3 });
}

/** The trusty rice cooker, `k`× size. */
export function riceCooker(b: SetBuild, x: number, y: number, z: number, k = 1) {
  const p = placer(b, x, z);
  p.piece(cyl(0.36 * k, 0.33 * k, 0.48 * k, 12), "#F4EEE2", [0, y + 0.24 * k, 0], { crisp: false });
  const lid = new THREE.SphereGeometry(0.37 * k, 12, 4, 0, Math.PI * 2, 0, Math.PI / 2);
  lid.scale(1, 0.45, 1);
  p.piece(lid, "#E9E1D2", [0, y + 0.48 * k, 0], { crisp: false });
  p.piece(box(0.26 * k, 0.06 * k, 0.08 * k), INK, [0, y + 0.66 * k, 0], { outline: false, crisp: false });
  p.piece(box(0.06 * k, 0.12 * k, 0.16 * k), TOY_RAMPS.coral[500], [0.34 * k, y + 0.24 * k, 0], { outline: false, crisp: false, glow: 1.6 });
  p.piece(cyl(0.05 * k, 0.05 * k, 0.02 * k, 6), TOY_RAMPS.berry[300], [0.3 * k, y + 0.38 * k, 0.12 * k], { rot: [0, 0, Math.PI / 2], outline: false, crisp: false });
}

/** A striped folding lawn chair (facing `facing`), seat at ~0.45. */
export function lawnChair(b: SetBuild, x: number, z: number, stripe: string, facing: Facing = "+x") {
  const p = placer(b, x, z, facing);
  const y0 = DECK_TOP;
  for (let i = 0; i < 3; i++) {
    const hex = i % 2 === 0 ? stripe : CREAM;
    p.piece(box(0.3, 0.07, 0.82), hex, [-0.3 + i * 0.3, y0 + 0.46, 0], { crisp: false });
    p.piece(box(0.07, 0.3, 0.82), hex, [-0.52, y0 + 0.62 + i * 0.27, 0], { rot: [0, 0, 0.3], crisp: false });
  }
  for (const s of [-1, 1]) {
    p.piece(box(0.85, 0.05, 0.05), C.silverDark, [0, y0 + 0.66, s * 0.42], { outline: false, crisp: false });
    p.piece(box(0.05, 0.62, 0.05), C.silverDark, [0.1, y0 + 0.24, s * 0.42], { rot: [0, 0, 0.55], outline: false, crisp: false });
    p.piece(box(0.05, 0.62, 0.05), C.silverDark, [-0.1, y0 + 0.24, s * 0.42], { rot: [0, 0, -0.55], outline: false, crisp: false });
  }
  p.collide(0, y0 + 0.25, 0, 0.45, 0.25, 0.43);
  p.foot(0, 0, 0.6, 0.55);
}

/**
 * A red-and-white striped popcorn bucket heaped with kernels, `k`× size. Small ones have no collider (chibis kick
 * through them); `k >= 1.4` buckets are solid set pieces.
 */
export function popcorn(b: SetBuild, x: number, y: number, z: number, k = 1) {
  const p = placer(b, x, z);
  const bands = k >= 1.4 ? 8 : 6;
  for (let i = 0; i < bands; i++) {
    const a = (i / bands) * Math.PI * 2;
    p.piece(box(0.12 * k * (6 / bands) * 1.15, 0.42 * k, 0.04 * k), i % 2 === 0 ? C.red : CREAM, [Math.cos(a) * 0.2 * k, y + 0.21 * k, Math.sin(a) * 0.2 * k], {
      rot: [0, -a + Math.PI / 2, 0],
      outline: false,
      crisp: false,
    });
  }
  p.piece(cyl(0.22 * k, 0.17 * k, 0.42 * k, 10), C.red, [0, y + 0.21 * k, 0], { crisp: false });
  for (const [kx, ky, kz] of [
    [0, 0.48, 0],
    [0.1, 0.45, 0.08],
    [-0.1, 0.46, -0.06],
    [0.06, 0.44, -0.11],
    [-0.08, 0.45, 0.1],
    [0.13, 0.43, -0.02],
    [-0.02, 0.44, 0.14],
  ] as const) {
    p.piece(new THREE.IcosahedronGeometry(0.09 * k, 0), "#FFF3C4", [kx * k, y + ky * k, kz * k], { outline: false, crisp: false, glow: 1.2 });
  }
  if (k >= 1.4) {
    p.collide(0, y + 0.21 * k, 0, 0.16 * k, 0.21 * k, 0.16 * k);
    p.foot(0, 0, 0.24 * k, 0.24 * k);
  }
}

/** A slouchy beanbag in `hex` (a squashed sphere with a top dimple); low enough to hop onto. */
export function beanbag(b: SetBuild, x: number, z: number, hex: string, dark: string) {
  const p = placer(b, x, z);
  const g = new THREE.SphereGeometry(0.62, 10, 6);
  g.scale(1, 0.55, 1);
  p.piece(g, hex, [0, DECK_TOP + 0.3, 0], { crisp: false });
  const dent = new THREE.SphereGeometry(0.3, 8, 3, 0, Math.PI * 2, 0, Math.PI / 2);
  dent.scale(1, 0.25, 1);
  p.piece(dent, dark, [0.05, DECK_TOP + 0.6, 0.02], { outline: false, crisp: false });
  p.collide(0, DECK_TOP + 0.25, 0, 0.42, 0.25, 0.42);
  p.foot(0, 0, 0.62, 0.62);
}

/** A standing paper lantern on a slim pole, glowing, top at about `DECK_TOP + h + 0.3`. */
export function standingLantern(b: SetBuild, x: number, z: number, hex: string, h = 1.6) {
  const p = placer(b, x, z);
  p.piece(cyl(0.2, 0.24, 0.08, 8), INK, [0, DECK_TOP + 0.04, 0], { outline: false, crisp: false });
  p.piece(cyl(0.035, 0.035, h, 5), C.oakDark, [0, DECK_TOP + h / 2, 0], { outline: false, crisp: false });
  const g = new THREE.SphereGeometry(0.34, 8, 5);
  g.scale(1, 1.2, 1);
  p.piece(g, hex, [0, DECK_TOP + h + 0.05, 0], { crisp: false, glow: 2.1 });
  p.piece(cyl(0.14, 0.14, 0.07, 8), INK, [0, DECK_TOP + h + 0.47, 0], { outline: false, crisp: false });
  p.collide(0, DECK_TOP + h / 2, 0, 0.12, h / 2, 0.12);
  p.foot(0, 0, 0.3, 0.3);
}

/** A chunky open-end wrench lying on the floor, `len` long, turned `yaw`. */
export function wrench(b: SetBuild, x: number, z: number, len: number, yaw: number, hex: string = C.silver) {
  const p = placer(b, x, z);
  const y = DECK_TOP + 0.07;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  p.piece(rbox(len, 0.12, 0.2, 0.04), hex, [0, y, 0], { rot: [0, yaw, 0], crisp: false });
  for (const e of [-1, 1]) {
    const hx = c * e * (len / 2 + 0.12);
    const hz = -s * e * (len / 2 + 0.12);
    p.piece(cyl(0.22, 0.22, 0.12, 6), hex, [hx, y, hz], { crisp: false });
    p.piece(box(0.2, 0.13, 0.14), INK, [hx + c * e * 0.1, y + 0.005, hz - s * e * 0.1], { rot: [0, yaw, 0], outline: false, crisp: false });
  }
}

/** Three soft steam puffs rising from (`x`, `y`, `z`), `k`× size. */
export function steam(b: SetBuild, x: number, y: number, z: number, k = 1) {
  const p = placer(b, x, z);
  [
    [0, 0.12, 0, 0.13],
    [0.06, 0.34, 0.03, 0.16],
    [-0.04, 0.6, -0.02, 0.19],
  ].forEach(([dx, dy, dz, r]) => p.piece(new THREE.IcosahedronGeometry(r! * k, 1), "#FFFFFF", [dx! * k, y + dy! * k, dz! * k], { outline: false, crisp: false, glow: 1.25 }));
}

/** A glowing paper lantern hanging at `y` (or standing, with `stand`). */
export function lantern(b: SetBuild, x: number, y: number, z: number, hex: string) {
  const p = placer(b, x, z);
  const g = new THREE.SphereGeometry(0.28, 10, 6);
  g.scale(1, 1.2, 1);
  p.piece(g, hex, [0, y, 0], { crisp: false, glow: 1.9 });
  p.piece(cyl(0.12, 0.12, 0.06, 8), INK, [0, y + 0.35, 0], { outline: false, crisp: false });
  p.piece(cyl(0.1, 0.1, 0.05, 8), INK, [0, y - 0.35, 0], { outline: false, crisp: false });
}

/** A two-tone toolbox: body, lid band and handle. Returns its top. */
export function toolbox(b: SetBuild, x: number, z: number, hex: string, trim: string, o: { y0?: number; w?: number; collide?: boolean } = {}) {
  const w = o.w ?? 0.95;
  const y0 = o.y0 ?? DECK_TOP;
  const top = block(b, x, z, w, 0.48, 0.5, hex, { y0, round: 0.05, collide: o.collide });
  const p = placer(b, x, z);
  p.piece(box(w + 0.02, 0.07, 0.52), trim, [0, y0 + 0.36, 0], { outline: false, crisp: false });
  p.piece(box(0.06, 0.16, 0.06), INK, [-w * 0.25, top + 0.08, 0], { outline: false, crisp: false });
  p.piece(box(0.06, 0.16, 0.06), INK, [w * 0.25, top + 0.08, 0], { outline: false, crisp: false });
  p.piece(box(w * 0.56, 0.06, 0.07), trim, [0, top + 0.17, 0], { outline: false, crisp: false });
  return top;
}

/** A fuel canister, `k`× size: rounded can, a hazard band, a handle and a spout. */
export function canister(b: SetBuild, x: number, z: number, hex: string, k = 1) {
  const p = placer(b, x, z);
  p.piece(cyl(0.28 * k, 0.28 * k, 0.8 * k, 10), hex, [0, DECK_TOP + 0.4 * k, 0], { crisp: false });
  p.piece(cyl(0.29 * k, 0.29 * k, 0.16 * k, 10), TOY_RAMPS.sunbeam[300], [0, DECK_TOP + 0.5 * k, 0], { outline: false, crisp: false });
  p.piece(cyl(0.06 * k, 0.08 * k, 0.2 * k, 6), INK, [0.12 * k, DECK_TOP + 0.9 * k, 0], { outline: false, crisp: false });
  if (k > 1) p.piece(box(0.06 * k, 0.12 * k, 0.3 * k), INK, [-0.1 * k, DECK_TOP + 0.86 * k, 0], { outline: false, crisp: false });
  p.collide(0, DECK_TOP + 0.4 * k, 0, 0.22 * k, 0.4 * k, 0.22 * k);
  p.foot(0, 0, 0.35 * k, 0.35 * k);
}

/** A flat gear (ring of teeth) at `y`, tipped by `rot`. */
export function gear(b: SetBuild, x: number, y: number, z: number, r: number, hex: string, rot: [number, number, number] = [0, 0, 0]) {
  const g: THREE.BufferGeometry[] = [cyl(r, r, 0.12, 12)];
  const n = 8;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const t = box(r * 0.36, 0.12, r * 0.3);
    t.rotateY(-a);
    t.translate(Math.cos(a) * r, 0, Math.sin(a) * r);
    g.push(t);
  }
  const hub = cyl(r * 0.3, r * 0.3, 0.14, 8);
  const p = placer(b, x, z);
  for (const piece of g) p.piece(piece, hex, [0, y, 0], { rot, crisp: false });
  p.piece(hub, INK, [0, y, 0], { rot, outline: false, crisp: false });
}

/** Diagonal hazard stripes along a floor conduit from `a` to `b` (island-local x, z), `segs` alternating bands. */
export function conduit(
  b: SetBuild,
  a: readonly [number, number],
  c: readonly [number, number],
  segs = 8,
  r = 0.09,
  bands: readonly [string, string] = [TOY_RAMPS.sunbeam[300], INK],
) {
  const dx = (c[0] - a[0]) / segs;
  const dz = (c[1] - a[1]) / segs;
  const len = Math.hypot(dx, dz);
  const yaw = Math.atan2(dx, dz);
  for (let i = 0; i < segs; i++) {
    const g = new THREE.CylinderGeometry(r, r, len, 6, 1, true);
    g.rotateX(Math.PI / 2);
    g.rotateY(yaw);
    const hex = bands[i % 2]!;
    b.plain.push(part(g, hex, [a[0] + dx * (i + 0.5), DECK_TOP + r, a[1] + dz * (i + 0.5)]));
  }
}

/** Solid crate / cabinet / cooler block sitting on the floor (or on `y0`). Returns its top. */
export function block(
  b: SetBuild,
  x: number,
  z: number,
  w: number,
  h: number,
  d: number,
  hex: string,
  o: { y0?: number; round?: number; collide?: boolean } = {},
): number {
  const y0 = o.y0 ?? DECK_TOP;
  const p = placer(b, x, z);
  p.piece(rbox(w, h, d, o.round ?? 0.1), hex, [0, y0 + h / 2, 0]);
  if (o.collide !== false) {
    p.collide(0, y0 + h / 2, 0, w / 2, h / 2, d / 2);
    p.foot(0, 0, w / 2 + 0.05, d / 2 + 0.05);
  }
  return y0 + h;
}

/** Drawer fronts and handles on the `+x` face of a cabinet block. */
export function drawers(b: SetBuild, x: number, z: number, w: number, h: number, d: number, rows: number, hex: string, y0 = DECK_TOP) {
  const p = placer(b, x, z);
  const gap = h / rows;
  for (let i = 0; i < rows; i++) {
    const cy = y0 + gap * (i + 0.5);
    p.piece(box(0.04, gap - 0.14, d - 0.16), hex, [w / 2 + 0.01, cy, 0], { outline: false, crisp: false });
    p.piece(box(0.06, 0.06, 0.3), INK, [w / 2 + 0.04, cy + gap * 0.18, 0], { outline: false, crisp: false });
  }
}

/** A post with a sign board on top (the board art is a separate painted plane). */
export function signPost(b: SetBuild, x: number, z: number, h: number, hex = C.oakDark) {
  const p = placer(b, x, z);
  p.piece(box(0.26, h, 0.26), hex, [0, DECK_TOP + h / 2, 0]);
  p.piece(box(0.4, 0.14, 0.4), C.oakDark, [0, DECK_TOP + 0.07, 0]);
  p.collide(0, DECK_TOP + h / 2, 0, 0.15, h / 2, 0.15);
  p.foot(0, 0, 0.3, 0.3);
}

/** Low glowing floor ring (launchpad rim, spotlight pools). */
export function disc(b: SetBuild, x: number, z: number, r: number, h: number, hex: string, o: { y0?: number; collide?: boolean; seg?: number; glow?: number } = {}) {
  const y0 = o.y0 ?? DECK_TOP;
  const p = placer(b, x, z);
  p.piece(cyl(r, r * 1.04, h, o.seg ?? 16), hex, [0, y0 + h / 2, 0], { crisp: false, glow: o.glow });
  if (o.collide !== false) {
    p.collide(0, y0 + h / 2, 0, r * 0.8, h / 2, r * 0.8);
    p.foot(0, 0, r, r);
  }
  return y0 + h;
}

/** A floor cable as a tube through `points` (island-local, y absolute). */
export function cable(points: ReadonlyArray<readonly [number, number, number]>, r = 0.07): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  return new THREE.TubeGeometry(curve, 20, r, 4, false);
}
