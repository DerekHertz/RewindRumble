/**
 * The six D-22 act sets, dressed from the den kit to match `references/d22-stage-mockups.md`: each one's
 * furniture (merged toon body + colliders + spawn footprints), floor finish and marker style, kickable toys,
 * animated "rig" bodies (gavel, projector reels, thermos rocket, brass scale…), sign board and camera.
 *
 * Shared staging (Hot Seat style anchor): furniture lives at the back and left of the deck, the round's
 * markers run in one row across the front (`ROW`), the front-left lane stays open and the right ~45% of the
 * frame belongs to the HTML act card.
 */
import * as THREE from "three";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { CLOUD_LEDGE, ACT_LEDGE, type Ledge } from "../../components/lobby/layout";
import { DECK_TOP, FURNITURE, POST_FOOTPRINTS } from "../Island";
import { LOBBY_TOYS, type ToySet } from "../props";
import { INK } from "../look";
import { RIGHT, UP } from "../stage";
import { part } from "../toon";
import type { StageCue, StageSetId } from "./cue";
import { rn, type MarkerRow, type XZ } from "./choreo";
import type { FloorSpec } from "./floor";
import {
  block,
  box,
  C,
  cable,
  couch,
  cyl,
  disc,
  drawers,
  lumpia,
  macbook,
  newBuild,
  placer,
  rbox,
  recliner,
  riceCooker,
  signPost,
  table,
  type Footprint,
  type SetBuild,
} from "./kit";
import { ROCKET, rocketShake } from "./rocket";
import { ACT1_TOYS, ACT2_TOYS, ACT3_TOYS, ACT4_TOYS, ACT5_TOYS, FINALE_TOYS } from "./toys";

type V3 = [number, number, number];
type Parts = { body: THREE.BufferGeometry[]; outlined: THREE.BufferGeometry[] };

/** One animated rig body: art authored around `pivot` (its local origin). */
export interface RigBody {
  pivot: V3;
  art: () => Parts;
}

/** Live timing the rig poses read (seconds on the stage clock). */
export interface StageClock {
  /** Stage time; stands still while Act 2's clip is frozen. */
  t: number;
  /** Wall time (never freezes). */
  wall: number;
  /** When the current reveal played live (stage `wall`), or null when it was settled / none. */
  revealAt: number | null;
  /** Act 4: when the launch fired live, or null. */
  launchAt: number | null;
  /** Act 4: the rocket's climb (0 on the pad, `ROCKET_AWAY` once it's gone). */
  rocketY: number;
  /** Act 5: last cheer bump. */
  cheerAt: number;
  /** Finale: last shutter press. */
  photoAt: number;
  /** Act 5: last landing on the [UNDER, OVER] scale pans (they dip and spring back). */
  panHitAt: [number, number];
}

export const newClock = (): StageClock => ({ t: 0, wall: 0, revealAt: null, launchAt: null, rocketY: 0, cheerAt: -1e9, photoAt: -1e9, panHitAt: [-1e9, -1e9] });

export interface PoseOpts {
  dx?: number;
  dy?: number;
  dz?: number;
  /** Euler turn (XYZ), ignored when `q` is given. */
  rx?: number;
  ry?: number;
  rz?: number;
  q?: THREE.Quaternion;
  s?: number;
  sx?: number;
  sy?: number;
  sz?: number;
}

export interface RigPose {
  clock: StageClock;
  cue: StageCue;
  /** Write each body's world matrix (rest = translate to pivot). */
  set: (i: number, o?: PoseOpts) => void;
}

export interface SetDef {
  id: StageSetId;
  /** Static furniture (undefined for the lobby, which is `LobbyRoom`). */
  build?: () => SetBuild;
  floor?: FloorSpec;
  toys: ToySet;
  rig?: { bodies: RigBody[]; pose: (p: RigPose) => void };
  sign?: { kind: "on-air" | "rosette"; at: V3; w: number; h: number };
  /** Act 2's projector beam: from the lens, along `dir` (normalised), `len` long. */
  cone?: { from: V3; dir: V3; len: number; r: number };
  /** Marker row and write-in spot. */
  row: MarkerRow;
  textSpot: XZ;
  ledge: Ledge;
  /** The lobby jump pad (and its QR slab hop) is up. */
  pad: boolean;
  camera: { target: readonly [number, number, number]; viewHeight: number };
  /** Finale: the shutter pad on the cloud (world x, z), its radius and its walkable top. */
  shutter?: { x: number; z: number; r: number; top: number };
}

export const ROW: MarkerRow = { n: 3.5, r0: -5.2, r1: 1.8, step: 4 };
const LOBBY_CAMERA = (() => {
  const t = RIGHT.clone().multiplyScalar(5.6).addScaledVector(UP, 2.2);
  return [t.x, t.y, t.z] as const;
})();
/** Acts shift the island a unit further left so its right corner clears the act card (D-22). */
export const ACT_CAMERA = (() => {
  const t = RIGHT.clone().multiplyScalar(6.6).addScaledVector(UP, 2.2);
  return { target: [t.x, t.y, t.z] as const, viewHeight: 20.5 };
})();

const xz = (r: number, n: number): XZ => rn(r, n);

// ---------------------------------------------------------------------------
// Rig art helpers
// ---------------------------------------------------------------------------

const p3 = (geo: THREE.BufferGeometry, hex: string, pos: V3 = [0, 0, 0], rot: V3 = [0, 0, 0], glow = 1) => part(geo, hex, pos, rot, glow);
const solid = (...g: THREE.BufferGeometry[]): Parts => ({ body: g, outlined: g });
const flat = (...g: THREE.BufferGeometry[]): Parts => ({ body: g, outlined: [] });

// ---------------------------------------------------------------------------
// Act 1 — Receipts: courtroom den
// ---------------------------------------------------------------------------

const ACT1_CABINET: V3 = [1.2, 0, -4.4];
const CABINET_TOP = DECK_TOP + 1.6;

function buildAct1(): SetBuild {
  const b = newBuild();
  couch(b, -5.3, 0.9, { len: 4.0 });
  recliner(b, -1.4, -4.1, { facing: "+z" });
  block(b, ACT1_CABINET[0], ACT1_CABINET[2], 1.0, 1.6, 0.9, "#C9A070", { round: 0.06 });
  drawers(b, ACT1_CABINET[0], ACT1_CABINET[2], 1.0, 1.6, 0.9, 3, "#B88C5C");
  // Gavel sound block.
  placer(b, ACT1_CABINET[0] + 0.1, ACT1_CABINET[2] + 0.2).piece(cyl(0.22, 0.24, 0.12, 10), C.brownDark, [0, CABINET_TOP + 0.06, 0]);
  const top = table(b, -5.2, 4.6, 1.0, 1.0, 0.9);
  macbook(b, -5.2, top, 4.6);
  return b;
}

const act1Gavel: RigBody = {
  pivot: [ACT1_CABINET[0] - 0.35, CABINET_TOP + 0.12, ACT1_CABINET[2] + 0.2],
  art: () =>
    solid(
      p3(cyl(0.05, 0.05, 0.85, 6), C.brownLight, [0.42, 0, 0], [0, 0, Math.PI / 2]),
      p3(cyl(0.13, 0.13, 0.42, 10), C.brown, [0.82, 0, 0], [Math.PI / 2, 0, 0]),
      p3(cyl(0.135, 0.135, 0.06, 10), C.gold, [0.82, 0, 0.16], [Math.PI / 2, 0, 0]),
    ),
};

function poseAct1({ clock, set }: RigPose) {
  // Gavel drop on a live reveal: wind up, SLAM, bounce, rest.
  const t = clock.revealAt === null ? 9 : clock.wall - clock.revealAt;
  let rz = 0.12;
  if (t < 0.35) rz = 0.12 + (t / 0.35) * 1.0;
  else if (t < 0.45) rz = 1.12 - ((t - 0.35) / 0.1) * 1.12;
  else if (t < 0.9) rz = Math.abs(Math.sin((t - 0.45) * 14)) * 0.25 * (1 - (t - 0.45) / 0.45);
  set(0, { rz: rz - 0.02, dy: 0.02 });
}

// ---------------------------------------------------------------------------
// Act 2 — Freeze Frame: backyard movie night
// ---------------------------------------------------------------------------

const CRATE_A: XZ = [-5.5, -1.0];
const CRATE_B: XZ = [-5.5, 0.2];
const CRATE_TOP = DECK_TOP + 0.75;
const COOLER: XZ = [-1.2, -4.3];
const COOLER_TOP = DECK_TOP + 0.95;
const LENS: V3 = [CRATE_A[0] + 0.5, CRATE_TOP + 0.27, CRATE_A[1]];

function crate(b: SetBuild, [x, z]: XZ) {
  block(b, x, z, 1.1, 0.75, 1.1, TOY_RAMPS.lavender[500], { round: 0.05 });
  const p = placer(b, x, z);
  for (const y of [0.25, 0.5]) {
    p.piece(box(1.12, 0.07, 1.12), TOY_RAMPS.lavender[600], [0, DECK_TOP + y, 0], { outline: false, crisp: false });
  }
}

function buildAct2(): SetBuild {
  const b = newBuild();
  crate(b, CRATE_A);
  crate(b, CRATE_B);
  macbook(b, CRATE_B[0], CRATE_TOP, CRATE_B[1]);
  // Projector on crate A, lens toward screen-right (the act card).
  const pj = placer(b, CRATE_A[0], CRATE_A[1]);
  pj.piece(rbox(0.8, 0.42, 0.62, 0.08), "#4A4560", [0, CRATE_TOP + 0.21, 0]);
  pj.piece(cyl(0.16, 0.18, 0.22, 10), INK, [0.48, CRATE_TOP + 0.27, 0], { rot: [0, 0, Math.PI / 2] });
  pj.piece(cyl(0.12, 0.12, 0.02, 10), TOY_RAMPS.sunbeam[200], [0.6, CRATE_TOP + 0.27, 0], { rot: [0, 0, Math.PI / 2], glow: 2.2, outline: false });
  // Red cooler with the lumpia platter on its lid.
  block(b, COOLER[0], COOLER[1], 1.4, 0.75, 0.9, C.red);
  placer(b, COOLER[0], COOLER[1]).piece(rbox(1.46, 0.2, 0.96, 0.08), "#FFF8EE", [0, DECK_TOP + 0.85, 0]);
  lumpia(b, COOLER[0], COOLER_TOP, COOLER[1]);
  return b;
}

const reel = (pivot: V3): RigBody => ({
  pivot,
  art: () => {
    const d = p3(cyl(0.3, 0.3, 0.07, 12), "#2E2A40", [0, 0, 0], [Math.PI / 2, 0, 0]);
    const spokes = [0, 1, 2].map((i) => p3(box(0.5, 0.06, 0.08), "#9AA1AD", [0, 0, 0.04], [0, 0, (i * Math.PI) / 3]));
    return { body: [d, ...spokes], outlined: [d] };
  },
});

/** Marquee bulbs on the cooler lid: three twinkle groups. */
const bulbGroup = (k: number): RigBody => ({
  pivot: [COOLER[0], COOLER_TOP + 0.05, COOLER[1]],
  art: () => {
    const g: THREE.BufferGeometry[] = [];
    for (let i = k; i < 9; i += 3) {
      const x = -0.64 + (i / 8) * 1.28;
      g.push(p3(new THREE.SphereGeometry(0.07, 6, 4), TOY_RAMPS.sunbeam[200], [x, 0, 0.44], [0, 0, 0], 2.3));
    }
    return flat(...g);
  },
});

function poseAct2({ clock, set }: RigPose) {
  set(0, { rz: -clock.t * 2.4 });
  set(1, { rz: -clock.t * 2.4 + 0.5 });
  for (let k = 0; k < 3; k++) set(2 + k, { s: 0.75 + 0.45 * Math.max(0, Math.sin(clock.t * 4 + k * 2.1)) });
}

// ---------------------------------------------------------------------------
// Act 3 — Hot Seat: talk-show den (the style anchor)
// ---------------------------------------------------------------------------

function buildAct3(): SetBuild {
  const b = newBuild();
  couch(b, -5.3, 0.9, { len: 4.0 });
  recliner(b, -1.6, -4.1, { facing: "+z" });
  const top = table(b, -4.4, -3.2, 1.2, 1.2, 0.9);
  macbook(b, -4.55, top, -3.45);
  lumpia(b, -4.3, top, -2.85);
  signPost(b, -3.6, -4.7, 3.7);
  return b;
}

// ---------------------------------------------------------------------------
// Act 4 — Save 2026: rooftop launch deck
// ---------------------------------------------------------------------------

const BENCH: XZ = [0.2, -4.4];
const BENCH_TOP = DECK_TOP + 1.0;
const CABLES: ReadonlyArray<{ hex: string; lit: string; pts: Array<[number, number, number]> }> = [
  { hex: "#7A2E2E", lit: TOY_RAMPS.coral[300], pts: [[-0.9, DECK_TOP + 0.9, -4.0], [-1.1, DECK_TOP + 0.06, -3.6], [-2.2, DECK_TOP + 0.06, -3.1], [-3.3, DECK_TOP + 0.3, -2.6]] },
  { hex: "#6E5A20", lit: TOY_RAMPS.sunbeam[300], pts: [[-0.5, DECK_TOP + 0.9, -3.95], [-0.6, DECK_TOP + 0.06, -3.2], [-1.9, DECK_TOP + 0.06, -2.4], [-3.1, DECK_TOP + 0.3, -1.6]] },
  { hex: "#24476E", lit: TOY_RAMPS.sky[300], pts: [[-0.1, DECK_TOP + 0.9, -3.9], [-0.2, DECK_TOP + 0.06, -2.8], [-1.6, DECK_TOP + 0.06, -1.6], [-3.2, DECK_TOP + 0.3, -1.0]] },
];

function buildAct4(): SetBuild {
  const b = newBuild();
  // Gold vault launchpad (its top is the rocket's floor).
  disc(b, ROCKET.x, ROCKET.z, ROCKET.padR, 0.4, C.gold);
  const pad = placer(b, ROCKET.x, ROCKET.z);
  pad.piece(cyl(1.05, 1.05, 0.04, 16), C.goldDark, [0, ROCKET.padTop + 0.02, 0], { crisp: false, outline: false });
  for (let i = 0; i < 4; i++) pad.piece(box(1.9, 0.05, 0.12), C.gold, [0, ROCKET.padTop + 0.045, 0], { rot: [0, (i * Math.PI) / 4, 0], outline: false, crisp: false });
  // Two gantry steps up to the near fin.
  block(b, ROCKET.x, 1.2, 0.95, 0.6, 0.8, "#9AA1AD", { round: 0.05 });
  block(b, ROCKET.x, 0.35, 0.95, 1.2, 0.8, "#7D8592", { round: 0.05 });
  // Workbench with two MacBooks and the rice cooker.
  const top = table(b, BENCH[0], BENCH[1], 3.0, 1.2, 1.0, { top: "#C98F4E" });
  macbook(b, -0.6, top, BENCH[1] - 0.05, "+z");
  macbook(b, 0.4, top, BENCH[1] - 0.05, "+z");
  riceCooker(b, 1.25, top, BENCH[1]);
  // Unlit power cables (their lit twins are rig bodies).
  for (const c of CABLES) b.plain.push(part(cable(c.pts), c.hex, [0, 0, 0]));
  return b;
}

const ROCKET_PIVOT: V3 = [ROCKET.x, ROCKET.padTop, ROCKET.z];
const BAND_Y = [0.9, 1.55, 2.2];

const rocketBody: RigBody = {
  pivot: ROCKET_PIVOT,
  art: () => {
    const R = ROCKET.radius;
    const H = ROCKET.height;
    const shell = p3(cyl(R, R, H, 14), C.red, [0, H / 2, 0]);
    const cap = p3(cyl(R * 0.82, R, 0.5, 14), C.silver, [0, H + 0.25, 0]);
    const nose = p3(new THREE.ConeGeometry(R * 0.7, 0.8, 14), "#FFF8EE", [0, H + 0.9, 0]);
    const base = p3(cyl(R * 1.02, R * 0.9, 0.3, 14), C.silverDark, [0, 0.15, 0]);
    const win = p3(cyl(0.24, 0.24, 0.05, 10), TOY_RAMPS.sky[200], [R * 0.72, H * 0.72, R * 0.72], [Math.PI / 2, -Math.PI / 4, 0], 1.6);
    const bands = BAND_Y.map((y) => p3(cyl(R + 0.03, R + 0.03, 0.2, 14), "#6B5A3A", [0, y, 0]));
    // Near fin toward +z (boardable: its top is `ROCKET.finTop`), plus two side fins.
    const fin = p3(box(ROCKET.finHalfX * 2, 0.22, ROCKET.finLen), C.silver, [0, ROCKET.finTop - ROCKET.padTop - 0.11, R + ROCKET.finLen / 2 - 0.05]);
    const finStrut = p3(box(0.12, 1.0, ROCKET.finLen * 0.8), C.red, [0, ROCKET.finTop - ROCKET.padTop - 0.7, R + ROCKET.finLen / 2 - 0.1]);
    const sideFins = [-1, 1].map((s) => p3(box(0.9, 1.1, 0.12), C.silver, [s * (R + 0.35), 0.6, -0.1], [0, 0, s * -0.25]));
    return { body: [shell, cap, nose, base, win, ...bands, fin, finStrut, ...sideFins], outlined: [shell, cap, nose, base, fin, ...sideFins] };
  },
};

const litBand = (y: number): RigBody => ({
  pivot: [ROCKET_PIVOT[0], ROCKET_PIVOT[1] + y, ROCKET_PIVOT[2]],
  art: () => flat(p3(cyl(ROCKET.radius + 0.05, ROCKET.radius + 0.05, 0.22, 14), TOY_RAMPS.sunbeam[300], [0, 0, 0], [0, 0, 0], 2.2)),
});

const flame: RigBody = {
  pivot: ROCKET_PIVOT,
  art: () => {
    const outer = p3(new THREE.ConeGeometry(0.6, 1.6, 10), TOY_RAMPS.coral[300], [0, -0.8, 0], [Math.PI, 0, 0], 2.2);
    const inner = p3(new THREE.ConeGeometry(0.34, 1.0, 8), TOY_RAMPS.sunbeam[200], [0, -0.55, 0], [Math.PI, 0, 0], 2.4);
    return flat(outer, inner);
  },
};

const litCable = (i: number): RigBody => ({
  pivot: [0, 0, 0],
  art: () => flat(p3(cable(CABLES[i]!.pts.map(([x, y, z]) => [x, y + 0.01, z]), 0.085), CABLES[i]!.lit, [0, 0, 0], [0, 0, 0], 2.1)),
});

function poseAct4({ clock, cue, set }: RigPose) {
  const r = cue.rocket ?? { power: 0, stability: 0, charge: 0, launched: false };
  const since = clock.launchAt === null ? null : clock.wall - clock.launchAt;
  const shake = rocketShake(r.stability, since);
  const y = clock.rocketY;
  const jx = Math.sin(clock.wall * 37) * shake;
  const jz = Math.cos(clock.wall * 29) * shake;
  const tilt = Math.sin(clock.wall * 3.1) * (1 - r.stability) * 0.05;
  set(0, { dx: jx, dy: y, dz: jz, rz: tilt });
  BAND_Y.forEach((_, i) => {
    const lit = r.charge >= (i + 1) / 3 - 1e-6 || r.launched;
    set(1 + i, lit ? { dx: jx, dy: y, dz: jz } : { s: 0 });
  });
  const burning = since !== null && since < 8;
  set(4, burning ? { dx: jx, dy: y, dz: jz, sy: 0.7 + Math.abs(Math.sin(clock.wall * 30)) * 0.5 } : { s: 0 });
  for (let i = 0; i < 3; i++) set(5 + i, r.power >= (i + 1) / 3 - 1e-6 ? {} : { s: 0 });
}

// ---------------------------------------------------------------------------
// Act 5 — Wrapped Bingo: kitchen weigh-in
// ---------------------------------------------------------------------------

const KTABLE: XZ = [-2.6, -3.4];
const KTABLE_TOP = DECK_TOP + 1.0;
const BEAM_PIVOT: V3 = [KTABLE[0], KTABLE_TOP + 1.55, KTABLE[1]];
/** Screen-right unit vector on the ground: the scale beam lies along it so its tip reads on the TV. */
const SR: V3 = [Math.SQRT1_2, 0, -Math.SQRT1_2];
const BEAM_HALF = 1.15;

function buildAct5(): SetBuild {
  const b = newBuild();
  const top = table(b, KTABLE[0], KTABLE[1], 2.8, 1.4, 1.0, { top: "#FFF8EE" });
  // Checkered tablecloth tiles.
  const p = placer(b, KTABLE[0], KTABLE[1]);
  for (let i = 0; i < 7; i++) {
    for (let j = 0; j < 3; j++) {
      if ((i + j) % 2 === 0) p.piece(box(0.4, 0.02, 0.46), TOY_RAMPS.coral[500], [-1.2 + i * 0.4, top + 0.01, -0.46 + j * 0.46], { outline: false, crisp: false });
    }
  }
  riceCooker(b, KTABLE[0] - 1.0, top, KTABLE[1]);
  lumpia(b, KTABLE[0] + 1.0, top, KTABLE[1]);
  // Brass scale: base, post (the beam, pans and pointer are rig bodies).
  p.piece(rbox(0.6, 0.22, 0.6, 0.06), C.brass, [0, top + 0.11, 0]);
  p.piece(cyl(0.07, 0.09, 1.45, 8), C.brass, [0, top + 0.9, 0]);
  p.piece(new THREE.SphereGeometry(0.12, 8, 6), C.goldDark, [0, top + 1.62, 0]);
  return b;
}

const beam: RigBody = {
  pivot: BEAM_PIVOT,
  art: () => solid(p3(box(BEAM_HALF * 2, 0.1, 0.12), C.brass, [0, 0, 0], [0, Math.PI / 4, 0])),
};

/** A scale pan's dish: centre this far below its pivot, rim radius and half height. */
export const PAN_DISH = { drop: 0.72, r: 0.42, hy: 0.07 } as const;
/** Upward kick a chibi gets landing on a pan. */
export const PAN_BOUNCE = 6.5;

/** Where the `side` pan hangs at rest (UNDER is -1, screen-left; OVER is +1). */
export const panPivot = (side: -1 | 1): V3 => [BEAM_PIVOT[0] + SR[0] * side * BEAM_HALF, BEAM_PIVOT[1], BEAM_PIVOT[2] + SR[2] * side * BEAM_HALF];

const pan = (side: -1 | 1): RigBody => ({
  pivot: panPivot(side),
  art: () => {
    const dish = p3(cyl(PAN_DISH.r, 0.28, PAN_DISH.hy * 2, 12), C.brass, [0, -PAN_DISH.drop, 0]);
    const rods = [0, 1, 2].map((i) => {
      const a = (i / 3) * Math.PI * 2;
      return p3(box(0.025, 0.7, 0.025), C.goldDark, [Math.cos(a) * 0.17, -0.36, Math.sin(a) * 0.17]);
    });
    return { body: [dish, ...rods], outlined: [dish] };
  },
});

const pointer: RigBody = {
  pivot: [KTABLE[0] + 0.33, KTABLE_TOP + 0.2, KTABLE[1] + 0.33],
  art: () => flat(p3(box(0.05, 0.5, 0.03), INK, [0, 0.25, 0]), p3(new THREE.ConeGeometry(0.07, 0.14, 6), TOY_RAMPS.coral[500], [0, 0.52, 0])),
};

const pennants: RigBody = {
  pivot: [-3.1, 3.9, -5.55],
  art: () => {
    const g: THREE.BufferGeometry[] = [];
    const cols = [TOY_RAMPS.coral[300], TOY_RAMPS.sunbeam[300], TOY_RAMPS.mint[300], TOY_RAMPS.sky[300], TOY_RAMPS.berry[300], TOY_RAMPS.lavender[300]];
    for (let i = 0; i < 9; i++) {
      const tri = new THREE.ConeGeometry(0.28, 0.7, 3);
      g.push(p3(tri, cols[i % cols.length]!, [-3.2 + i * 0.8, -0.38 - Math.sin((i / 8) * Math.PI) * 0.35, 0], [Math.PI, 0, 0]));
    }
    g.push(p3(cable([[-3.45, 0, 0], [0, -0.4, 0], [3.5, 0, 0]], 0.03), INK));
    return flat(...g);
  },
};

/** Screen-depth axis on the ground: rotating about it tips things screen-left / screen-right. */
const DEPTH_AXIS = new THREE.Vector3(Math.SQRT1_2, 0, Math.SQRT1_2);
const beamQ = new THREE.Quaternion();
const needleQ = new THREE.Quaternion();

/** The beam's tilt: toward the correct side once Over/Under is revealed, a gentle sway otherwise. Positive drops OVER. */
function scaleTilt(clock: StageClock, cue: StageCue): number {
  const correct = cue.reveal?.correct ?? [];
  const target = correct.includes("side:over") ? 1 : correct.includes("side:under") ? -1 : 0;
  const since = clock.revealAt === null ? 9 : clock.wall - clock.revealAt;
  const ease = target === 0 ? 0 : Math.min(1, since / 0.8);
  const wob = target === 0 ? Math.sin(clock.wall * 1.4) * 0.06 : Math.sin(since * 9) * Math.exp(-since * 2.4) * 0.12;
  return target * 0.32 * ease + wob;
}

/** The `side` pan's drop from its rest pivot: the beam's tilt, a lazy bob and the dip after a landing. */
export function panDy(clock: StageClock, cue: StageCue, side: -1 | 1): number {
  const bob = Math.sin(clock.wall * 5 + side) * 0.03;
  const hit = clock.wall - clock.panHitAt[side < 0 ? 0 : 1];
  const dip = hit >= 0 && hit < 1.5 ? -Math.exp(-hit * 5) * Math.cos(hit * 16) * 0.16 : 0;
  return -Math.sin(scaleTilt(clock, cue)) * BEAM_HALF * side + bob + dip;
}

/** Both pans' Rapier colliders (cylinder centre, radius, half height), tracking the dishes the rig draws. */
export function panColliders(clock: StageClock, cue: StageCue): Array<{ side: -1 | 1; at: V3; r: number; hy: number }> {
  return ([-1, 1] as const).map((side) => {
    const pv = panPivot(side);
    return { side, at: [pv[0], pv[1] - PAN_DISH.drop + panDy(clock, cue, side), pv[2]], r: PAN_DISH.r, hy: PAN_DISH.hy };
  });
}

function poseAct5({ clock, cue, set }: RigPose) {
  // Positive tilt drops the right (OVER) pan; a positive turn about DEPTH_AXIS would raise it.
  const tilt = scaleTilt(clock, cue);
  set(0, { q: beamQ.setFromAxisAngle(DEPTH_AXIS, -tilt) });
  for (const side of [-1, 1] as const) set(side < 0 ? 1 : 2, { dy: panDy(clock, cue, side) });
  // A positive turn tips the needle screen-left, so OVER (tilt > 0) turns it negative.
  set(3, { q: needleQ.setFromAxisAngle(DEPTH_AXIS, -tilt * 2.2) });
  const flick = Math.sin((clock.wall - clock.cheerAt) * 16) * Math.exp(-(clock.wall - clock.cheerAt) * 3) * 0.55;
  set(4, { rx: flick + Math.sin(clock.wall * 1.7) * 0.05 });
}

// ---------------------------------------------------------------------------
// Finale — Wrapped Awards: gold-platform photo set
// ---------------------------------------------------------------------------

/**
 * Where props on the foreground cloud stand: above its domed crown (~0.18 over `ACT_LEDGE.top`), its landing
 * squash / breathing bob and its ink hull, so nothing on it ever reads as sunk into the puffs.
 */
export const CLOUD_PROP_Y = ACT_LEDGE.top + 0.26;
const TRIPOD: V3 = [ACT_LEDGE.x - 0.7, CLOUD_PROP_Y, ACT_LEDGE.z + 0.55];
/** The shutter pad: a cream base with a chunky red dome button; `top` is the walkable top of its collider. */
export const SHUTTER = { x: ACT_LEDGE.x + 0.55, z: ACT_LEDGE.z - 0.45, r: 0.6, base: CLOUD_PROP_Y, top: CLOUD_PROP_Y + 0.3 };
const SLATE = "#5E6A80";

function buildFinale(): SetBuild {
  const b = newBuild();
  const plat = block(b, -5.1, 0.9, 2.4, 0.35, 5.2, C.gold, { round: 0.06 });
  couch(b, -5.2, 0.9, { len: 4.0, y0: plat });
  const side = block(b, -1.2, -4.05, 2.4, 0.35, 2.4, C.gold, { round: 0.06 });
  recliner(b, -1.2, -4.15, { facing: "+z", y0: side });
  // Rosette banner posts (the banner itself is the sign plane).
  for (const [r, n] of [
    [-2.6, -6.3],
    [1.4, -6.3],
  ] as const) {
    const [x, z] = rn(r, n);
    const p = placer(b, x, z);
    p.piece(box(0.22, 5.6, 0.22), C.goldDark, [0, 2.8, 0]);
    p.piece(new THREE.SphereGeometry(0.2, 8, 6), C.gold, [0, 5.7, 0]);
  }
  // Tripod camera on the foreground cloud, lens toward the couch: slate body, cream lens ring, warm viewfinder.
  const tp = placer(b, TRIPOD[0], TRIPOD[2]);
  const y0 = TRIPOD[1];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    tp.piece(cyl(0.045, 0.045, 1.6, 5), C.silverDark, [Math.cos(a) * 0.28, y0 + 0.78, Math.sin(a) * 0.28], { rot: [Math.sin(a) * 0.2, 0, -Math.cos(a) * 0.2], crisp: false });
  }
  tp.piece(cyl(0.16, 0.2, 0.12, 8), C.silverDark, [0, y0 + 1.52, 0], { crisp: false });
  tp.piece(rbox(0.5, 0.42, 0.72, 0.07), SLATE, [0, y0 + 1.78, 0]);
  tp.piece(rbox(0.2, 0.12, 0.26, 0.03), C.silver, [0.02, y0 + 2.04, 0.14], { crisp: false });
  tp.piece(cyl(0.22, 0.22, 0.08, 12), C.paper, [-0.3, y0 + 1.78, -0.1], { rot: [0, 0, Math.PI / 2] });
  tp.piece(cyl(0.17, 0.2, 0.3, 12), C.silver, [-0.46, y0 + 1.78, -0.1], { rot: [0, 0, Math.PI / 2] });
  tp.piece(cyl(0.12, 0.12, 0.02, 10), TOY_RAMPS.sky[200], [-0.62, y0 + 1.78, -0.1], { rot: [0, 0, Math.PI / 2], outline: false, glow: 1.6 });
  // Warm viewfinder on the back, toward the audience.
  tp.piece(box(0.04, 0.16, 0.22), TOY_RAMPS.sunbeam[300], [0.26, y0 + 1.84, 0.12], { outline: false, glow: 2 });
  // The shutter pad: cream base, chunky red dome, a glint (its collider lets a chibi stand on the button).
  const sp = placer(b, SHUTTER.x, SHUTTER.z);
  sp.piece(cyl(SHUTTER.r, SHUTTER.r * 1.06, 0.14, 16), "#F6E7C8", [0, SHUTTER.base + 0.07, 0], { crisp: false });
  const dome = new THREE.SphereGeometry(SHUTTER.r * 0.66, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  dome.scale(1, 0.62, 1);
  sp.piece(dome, C.red, [0, SHUTTER.base + 0.14, 0], { crisp: false });
  sp.piece(new THREE.SphereGeometry(0.08, 6, 4), "#FFD2CC", [-0.12, SHUTTER.base + 0.36, 0.1], { outline: false, glow: 1.8 });
  sp.collide(0, (ACT_LEDGE.top + SHUTTER.top) / 2, 0, SHUTTER.r * 0.8, (SHUTTER.top - ACT_LEDGE.top) / 2, SHUTTER.r * 0.8);
  return b;
}

const flashBulb: RigBody = {
  pivot: [TRIPOD[0] + 0.02, TRIPOD[1] + 2.22, TRIPOD[2] - 0.12],
  art: () => flat(p3(new THREE.SphereGeometry(0.2, 8, 6), "#FFFFFF", [0, 0, 0], [0, 0, 0], 2.4)),
};

function poseFinale({ clock, set }: RigPose) {
  const since = clock.wall - clock.photoAt;
  set(0, { s: since < 0.5 ? 2.6 - since * 3 : 0.6 });
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

const ACT_COMMON = { row: ROW, ledge: ACT_LEDGE, pad: false, camera: ACT_CAMERA } as const;

export const SET_DEFS: Record<StageSetId, SetDef> = {
  lobby: {
    id: "lobby",
    toys: LOBBY_TOYS,
    row: ROW,
    textSpot: xz(-1.5, -1.0),
    ledge: CLOUD_LEDGE,
    pad: true,
    camera: { target: LOBBY_CAMERA, viewHeight: 19.5 },
  },
  act1_receipts: {
    id: "act1_receipts",
    ...ACT_COMMON,
    build: buildAct1,
    floor: { style: "parquet", look: "folder", rugs: [{ at: xz(-1.7, 3.5), hr: 4.6, hn: 1.75, color: TOY_RAMPS.peach[200], trim: TOY_RAMPS.peach[500] }] },
    toys: ACT1_TOYS,
    rig: { bodies: [act1Gavel], pose: poseAct1 },
    textSpot: [-3.7, 4.6],
  },
  act2_freeze_frame: {
    id: "act2_freeze_frame",
    ...ACT_COMMON,
    build: buildAct2,
    floor: { style: "lawn", look: "blanket", rugs: [] },
    toys: ACT2_TOYS,
    rig: {
      bodies: [reel([CRATE_A[0] - 0.18, CRATE_TOP + 0.75, CRATE_A[1]]), reel([CRATE_A[0] + 0.25, CRATE_TOP + 0.75, CRATE_A[1]]), bulbGroup(0), bulbGroup(1), bulbGroup(2)],
      pose: poseAct2,
    },
    cone: { from: [LENS[0] + 0.1, LENS[1], LENS[2]], dir: normal([SR[0], 0.18, SR[2]]), len: 7.5, r: 2.0 },
    textSpot: [-4.0, -0.4],
  },
  act3_hot_seat: {
    id: "act3_hot_seat",
    ...ACT_COMMON,
    build: buildAct3,
    floor: { style: "studio", look: "coaster", rugs: [{ at: xz(-1.7, 3.5), hr: 4.9, hn: 1.9, color: TOY_RAMPS.lavender[300], trim: "#FFF8EE" }] },
    toys: ACT3_TOYS,
    sign: { kind: "on-air", at: [-3.6, DECK_TOP + 4.15, -4.7], w: 2.4, h: 0.9 },
    textSpot: [-3.0, -1.9],
  },
  act4_save_2026: {
    id: "act4_save_2026",
    ...ACT_COMMON,
    build: buildAct4,
    floor: { style: "cork", look: "pad", rugs: [], hazard: { at: [ROCKET.x, ROCKET.z], r: 1.95 } },
    toys: ACT4_TOYS,
    rig: { bodies: [rocketBody, litBand(BAND_Y[0]!), litBand(BAND_Y[1]!), litBand(BAND_Y[2]!), flame, litCable(0), litCable(1), litCable(2)], pose: poseAct4 },
    textSpot: [0.2, -2.8],
  },
  act5_wrapped_bingo: {
    id: "act5_wrapped_bingo",
    ...ACT_COMMON,
    build: buildAct5,
    floor: { style: "tiles", look: "coaster", rugs: [], quilt: { at: xz(-1.7, 3.2), cell: 1.0 } },
    toys: ACT5_TOYS,
    rig: { bodies: [beam, pan(-1), pan(1), pointer, pennants], pose: poseAct5 },
    textSpot: [-2.6, -2.0],
  },
  finale_awards: {
    id: "finale_awards",
    ...ACT_COMMON,
    build: buildFinale,
    floor: { style: "stage", look: "pad", rugs: [], carpet: { from: xz(-2.2, 8.4), to: xz(-1.2, -2.4), width: 1.7 } },
    toys: FINALE_TOYS,
    rig: { bodies: [flashBulb], pose: poseFinale },
    sign: { kind: "rosette", at: [...rnY(-0.6, -6.3, DECK_TOP + 4.4)], w: 4.2, h: 2.1 },
    textSpot: [-2.0, -1.5],
    shutter: SHUTTER,
  },
};

function normal(v: V3): V3 {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function rnY(r: number, n: number, y: number): V3 {
  const [x, z] = rn(r, n);
  return [x, y, z];
}

/** Spawn / respawn / scatter keep-outs for a set: its furniture plus the bunting posts. */
export function setFootprints(def: SetDef, build: SetBuild | null): readonly Footprint[] {
  if (!def.build || !build) return FURNITURE;
  return [...build.footprints, ...POST_FOOTPRINTS];
}

/** True when (x, z) clears every footprint by `margin`. */
export function clearOf(footprints: readonly Footprint[], x: number, z: number, margin = 0): boolean {
  return footprints.every(([fx, fz, hx, hz]) => Math.abs(x - fx) > hx + margin || Math.abs(z - fz) > hz + margin);
}
