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
  lumpia: "#E2A548",
  lumpiaDark: "#C27F2C",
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

/** The lumpia platter: golden rolls stacked on an oval plate with a dip bowl. */
export function lumpia(b: SetBuild, x: number, y: number, z: number) {
  const p = placer(b, x, z);
  const plate = cyl(0.55, 0.48, 0.07, 12);
  plate.scale(1, 1, 0.75);
  p.piece(plate, CREAM, [0, y + 0.035, 0], { crisp: false });
  const roll = cyl(0.075, 0.075, 0.5, 6);
  const rolls: V3[] = [
    [-0.18, 0.12, -0.12],
    [0, 0.12, -0.12],
    [0.18, 0.12, -0.12],
    [-0.09, 0.26, -0.12],
    [0.09, 0.26, -0.12],
  ];
  for (const [lx, ly, lz] of rolls) p.piece(roll.clone(), C.lumpia, [lx, y + ly, lz], { rot: [Math.PI / 2, 0, 0.2], outline: ly < 0.2, crisp: false });
  p.piece(cyl(0.14, 0.1, 0.1, 8), C.sauce, [0.26, y + 0.12, 0.22], { crisp: false });
}

/** The trusty rice cooker. */
export function riceCooker(b: SetBuild, x: number, y: number, z: number) {
  const p = placer(b, x, z);
  p.piece(cyl(0.36, 0.33, 0.48, 12), "#F4EEE2", [0, y + 0.24, 0], { crisp: false });
  const lid = new THREE.SphereGeometry(0.37, 12, 4, 0, Math.PI * 2, 0, Math.PI / 2);
  lid.scale(1, 0.45, 1);
  p.piece(lid, "#E9E1D2", [0, y + 0.48, 0], { crisp: false });
  p.piece(box(0.26, 0.06, 0.08), INK, [0, y + 0.66, 0], { outline: false, crisp: false });
  p.piece(box(0.06, 0.12, 0.16), TOY_RAMPS.coral[500], [0.34, y + 0.24, 0], { outline: false, crisp: false, glow: 1.6 });
  p.piece(cyl(0.05, 0.05, 0.02, 6), TOY_RAMPS.berry[300], [0.3, y + 0.38, 0.12], { rot: [0, 0, Math.PI / 2], outline: false, crisp: false });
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
