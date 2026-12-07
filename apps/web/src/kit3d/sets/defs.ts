/**
 * The six D-22 act sets, dressed from the den kit to match `references/d22-stage-mockups.md`: each one's
 * furniture (merged toon body + colliders + spawn footprints), floor finish and marker style, kickable toys,
 * animated "rig" bodies (gavel, projector reels, thermos rocket, brass scale…), sign board and camera.
 *
 * Shared staging (#96): the round's answer rugs fill the middle of the deck (`pads.ts`, D-29) and the right ~45%
 * of the frame belongs to the HTML act card, so furniture keeps to two corners clear of every rug on every deck
 * tier: the BACK corner (behind the rugs, where nothing stands in front of the answer area) and the LEFT corner
 * (screen-left of the rugs, riding the deck's left corner out as bigger tiers grow, `leftCorner`). The write-in
 * spot sits in the back corner too (`WRITE_IN`). Act 4 and the finale host no answer rounds, so their props
 * spread out with the deck instead (`spread`).
 */
import * as THREE from "three";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { CLOUD_LEDGE, ACT_LEDGE, type Ledge } from "../../components/lobby/layout";
import { BASE_DECK, DECK_TOP, onDeck, type DeckLayout } from "../Island";
import { LOBBY_TOYS, type ToySet } from "../props";
import { INK } from "../look";
import { RIGHT, UP } from "../stage";
import { part } from "../toon";
import type { StageCue, StageSetId } from "./cue";
import { rn, ROUTE_CLEAR, routeAround, toRn, type XZ } from "./choreo";
import type { FloorSpec } from "./floor";
import {
  beanbag,
  block,
  box,
  C,
  cable,
  canister,
  conduit,
  couch,
  cyl,
  disc,
  drawers,
  gear,
  lantern,
  lawnChair,
  lumpia,
  popcorn,
  toolbox,
  macbook,
  mug,
  newBuild,
  placer,
  rbox,
  recliner,
  riceCooker,
  signPost,
  standingLantern,
  steam,
  table,
  wrench,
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
  /** Static furniture on a deck tier (undefined for the lobby, which is `LobbyRoom`). */
  build?: (deck?: DeckLayout) => SetBuild;
  floor?: FloorSpec;
  toys: ToySet;
  rig?: { bodies: RigBody[]; pose: (p: RigPose) => void };
  sign?: { kind: "on-air" | "rosette"; at: V3; w: number; h: number };
  /** Act 2's projector beam: from the lens, along `dir` (normalised), `len` long. */
  cone?: { from: V3; dir: V3; len: number; r: number };
  /** The write-in (✎) spot: clear of the answer pads (`pads.ts`). */
  textSpot: XZ;
  ledge: Ledge;
  /** The lobby jump pad (and its QR slab hop) is up. */
  pad: boolean;
  camera: { target: readonly [number, number, number]; viewHeight: number };
  /** Finale: the shutter pad on the cloud (world x, z), its radius and its walkable top. */
  shutter?: { x: number; z: number; r: number; top: number };
}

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

/** #96: how far `deck`'s back-left (x0) and front-left (z1) edges stand out from the base deck's (bigger tiers grow toward −x, +z). */
export function deckGrowth(deck: Pick<DeckLayout, "bounds"> = BASE_DECK): { dx: number; dz: number } {
  return { dx: deck.bounds.x0 - BASE_DECK.bounds.x0, dz: deck.bounds.z1 - BASE_DECK.bounds.z1 };
}

/**
 * A left-corner prop's spot on `deck`, from its base-tier spot: it moves with the deck's left corner, which runs
 * out further screen-left than the answer rugs slide, so it stays beside them on every tier.
 */
export function leftCorner(deck: Pick<DeckLayout, "bounds"> = BASE_DECK): (x: number, z: number) => XZ {
  const { dx, dz } = deckGrowth(deck);
  return (x, z) => [x + dx, z + dz];
}

/** A prop's spot on `deck`, scaled out from the fixed back-right corner: sets with no answer rugs fill a bigger deck. */
export function spread(deck: Pick<DeckLayout, "bounds"> = BASE_DECK): (x: number, z: number) => XZ {
  const B = BASE_DECK.bounds;
  const { x1, z0 } = B;
  const sx = (deck.bounds.x1 - deck.bounds.x0) / (B.x1 - B.x0);
  const sz = (deck.bounds.z1 - deck.bounds.z0) / (B.z1 - B.z0);
  return (x, z) => [x1 - (x1 - x) * sx, z0 + (z - z0) * sz];
}

/** The write-in (✎) spot of the answer-round sets: the back corner, behind the right rugs, clear of every prop. */
export const WRITE_IN: XZ = rn(1.0, -4.7);
/** The den couch (facing +x, `DEN_COUCH_LEN` long) along the back-left edge in the left corner (base tier). */
const DEN_COUCH: XZ = [-5.4, 6.72];
const DEN_COUCH_LEN = 3.0;
/** The den recliner (facing the crowd, +z) tucked into the back corner. */
const DEN_RECLINER: XZ = [-5.4, -3.9];

// ---------------------------------------------------------------------------
// Rig art helpers
// ---------------------------------------------------------------------------

const p3 = (geo: THREE.BufferGeometry, hex: string, pos: V3 = [0, 0, 0], rot: V3 = [0, 0, 0], glow = 1) => part(geo, hex, pos, rot, glow);
const solid = (...g: THREE.BufferGeometry[]): Parts => ({ body: g, outlined: g });
const flat = (...g: THREE.BufferGeometry[]): Parts => ({ body: g, outlined: [] });

// ---------------------------------------------------------------------------
// Act 1 — Receipts: courtroom den
// ---------------------------------------------------------------------------

/** The gavel cabinet: against the back-left edge, behind the left rugs (its gavel is a rig body, so it stays put). */
const ACT1_CABINET: V3 = [-6.0, 0, -0.6];
/** Act 1's MacBook coffee table (base tier): in front of the couch's front end, a clear step off it. */
export const ACT1_TABLE: XZ = [-3.0, 8.0];
const CABINET_TOP = DECK_TOP + 1.6;

function buildAct1(deck: DeckLayout = BASE_DECK): SetBuild {
  const b = newBuild();
  const at = leftCorner(deck);
  couch(b, ...at(...DEN_COUCH), { len: DEN_COUCH_LEN });
  recliner(b, ...DEN_RECLINER, { facing: "+z" });
  block(b, ACT1_CABINET[0], ACT1_CABINET[2], 1.0, 1.6, 0.9, "#C9A070", { round: 0.06 });
  drawers(b, ACT1_CABINET[0], ACT1_CABINET[2], 1.0, 1.6, 0.9, 3, "#B88C5C");
  // Gavel sound block.
  placer(b, ACT1_CABINET[0] + 0.1, ACT1_CABINET[2] + 0.2).piece(cyl(0.22, 0.24, 0.12, 10), C.brownDark, [0, CABINET_TOP + 0.06, 0]);
  // MacBook coffee table a clear step in front of the couch (never touching it on the TV).
  const [tx, tz] = at(...ACT1_TABLE);
  const top = table(b, tx, tz, 1.0, 1.0, 0.9);
  macbook(b, tx, top, tz);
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

/** The projector crates against the back-left edge, behind the left rugs; the lens throws screen-right over the crowd. */
const CRATE_A: XZ = [-6.0, -1.6];
const CRATE_B: XZ = [-6.0, -0.4];
const CRATE_TOP = DECK_TOP + 0.75;
/** The marquee cooler in the back corner. */
const COOLER: XZ = [-5.0, -4.3];
const COOLER_TOP = DECK_TOP + 0.95;
const LENS: V3 = [CRATE_A[0] + 0.5, CRATE_TOP + 0.27, CRATE_A[1]];

function crate(b: SetBuild, [x, z]: XZ) {
  block(b, x, z, 1.1, 0.75, 1.1, TOY_RAMPS.lavender[500], { round: 0.05 });
  const p = placer(b, x, z);
  for (const y of [0.25, 0.5]) {
    p.piece(box(1.12, 0.07, 1.12), TOY_RAMPS.lavender[600], [0, DECK_TOP + y, 0], { outline: false, crisp: false });
  }
}

/** Act 2's string-light awning: two poles and the sagging bulb string between them (island x, z). */
const AWNING: readonly [XZ, XZ] = [
  [-6.5, 0.6],
  [1.3, -4.85],
];
const AWNING_TOP = DECK_TOP + 3.7;

function buildAct2(deck: DeckLayout = BASE_DECK): SetBuild {
  const b = newBuild();
  const at = leftCorner(deck);
  crate(b, CRATE_A);
  crate(b, CRATE_B);
  macbook(b, CRATE_B[0], CRATE_TOP, CRATE_B[1]);
  // Projector on crate A, lens toward screen-right (the act card is the movie screen).
  const pj = placer(b, CRATE_A[0], CRATE_A[1]);
  pj.piece(rbox(0.8, 0.42, 0.62, 0.08), "#4A4560", [0, CRATE_TOP + 0.21, 0]);
  pj.piece(cyl(0.16, 0.18, 0.22, 10), INK, [0.48, CRATE_TOP + 0.27, 0], { rot: [0, 0, Math.PI / 2] });
  pj.piece(cyl(0.12, 0.12, 0.02, 10), TOY_RAMPS.sunbeam[200], [0.6, CRATE_TOP + 0.27, 0], { rot: [0, 0, Math.PI / 2], glow: 2.2, outline: false });
  // Red cooler with the lumpia platter on its lid.
  block(b, COOLER[0], COOLER[1], 1.4, 0.75, 0.9, C.red);
  placer(b, COOLER[0], COOLER[1]).piece(rbox(1.46, 0.2, 0.96, 0.08), "#FFF8EE", [0, DECK_TOP + 0.85, 0]);
  lumpia(b, COOLER[0], COOLER_TOP, COOLER[1]);
  popcorn(b, CRATE_B[0] + 0.25, CRATE_TOP, CRATE_B[1] + 0.3);
  // String-light awning over the seats: two striped poles, the cable, warm bulbs and two paper lanterns.
  const [pa, pb] = AWNING;
  for (const [x, z] of AWNING) {
    const p = placer(b, x, z);
    p.piece(cyl(0.09, 0.11, AWNING_TOP - DECK_TOP, 8), "#FFF8EE", [0, (AWNING_TOP + DECK_TOP) / 2, 0]);
    for (let i = 0; i < 4; i++) p.piece(cyl(0.115, 0.115, 0.22, 8), C.red, [0, DECK_TOP + 0.5 + i * 0.85, 0], { outline: false, crisp: false });
    p.piece(new THREE.SphereGeometry(0.16, 8, 6), C.gold, [0, AWNING_TOP + 0.1, 0]);
    p.piece(cyl(0.28, 0.3, 0.1, 10), C.oakDark, [0, DECK_TOP + 0.05, 0], { crisp: false });
    p.collide(0, (AWNING_TOP + DECK_TOP) / 2, 0, 0.12, (AWNING_TOP - DECK_TOP) / 2, 0.12);
    p.foot(0, 0, 0.3, 0.3);
  }
  const sag = (t: number): V3 => [pa[0] + (pb[0] - pa[0]) * t, AWNING_TOP - Math.sin(t * Math.PI) * 0.7, pa[1] + (pb[1] - pa[1]) * t];
  b.plain.push(part(cable(Array.from({ length: 9 }, (_, i) => sag(i / 8)), 0.035), INK, [0, 0, 0]));
  const bulbs = [TOY_RAMPS.sunbeam[200], TOY_RAMPS.coral[200], TOY_RAMPS.mint[200], TOY_RAMPS.sky[200]];
  for (let i = 1; i < 12; i++) {
    const [x, y, z] = sag(i / 12);
    if (i === 4 || i === 8) {
      b.plain.push(part(box(0.02, 0.4, 0.02), INK, [x, y - 0.2, z]));
      lantern(b, x, y - 0.68, z, i === 4 ? TOY_RAMPS.coral[300] : TOY_RAMPS.sunbeam[300]);
      continue;
    }
    b.plain.push(part(new THREE.SphereGeometry(0.11, 6, 4), bulbs[i % bulbs.length]!, [x, y - 0.14, z], [0, 0, 0], 2.3));
  }
  // D-26 / #96 backyard movie night in the left corner: a row of lawn chairs along the back-left edge facing the
  // "screen" (the act card), popcorn buckets beside them, a beanbag and a giant bucket up front, and glowing
  // standing lanterns framing the lawn (one more in the back corner by the cooler).
  for (const [x, z, stripe] of [
    [-5.8, 4.6, TOY_RAMPS.mint[300]],
    [-5.8, 6.2, TOY_RAMPS.coral[300]],
    [-5.8, 7.8, TOY_RAMPS.sky[300]],
  ] as const) {
    lawnChair(b, ...at(x, z), stripe);
  }
  for (const [x, z, k] of [
    [-4.6, 5.4, 1.6],
    [-4.6, 7.0, 1.6],
    [-4.4, 8.3, 2.0],
  ] as const) {
    const [px, pz] = at(x, z);
    popcorn(b, px, DECK_TOP, pz, k);
  }
  beanbag(b, ...at(-3.0, 8.1), TOY_RAMPS.berry[300], TOY_RAMPS.berry[500]);
  standingLantern(b, ...at(-6.2, 3.6), TOY_RAMPS.sunbeam[200]);
  standingLantern(b, -6.2, -4.6, TOY_RAMPS.lavender[200]);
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

/** D-28: Act 3's side table in front of the couch (base tier): laptop at the back end, mug at the front. */
export const ACT3_TABLE: XZ = [-3.2, 7.8];
export const ACT3_TABLE_DEPTH = 1.8;
export const ACT3_LAPTOP_Z = ACT3_TABLE[1] - 0.38;
export const ACT3_MUG_Z = ACT3_TABLE[1] + 0.55;
/** The ON AIR sign post in the back corner, beside the recliner (the sign hangs at its top). */
const ACT3_SIGN: XZ = [-3.9, -4.75];

function buildAct3(deck: DeckLayout = BASE_DECK): SetBuild {
  const b = newBuild();
  const at = leftCorner(deck);
  couch(b, ...at(...DEN_COUCH), { len: DEN_COUCH_LEN });
  recliner(b, ...DEN_RECLINER, { facing: "+z" });
  // D-28: the laptop gets the side table to itself, with a coffee mug on its coaster at the far end and clear
  // wood between them (Act 5's serving table is where the lumpia lives).
  const [tx, tz] = at(...ACT3_TABLE);
  const dz = tz - ACT3_TABLE[1];
  const top = table(b, tx, tz, 1.2, ACT3_TABLE_DEPTH, 0.9);
  macbook(b, tx - 0.05, top, ACT3_LAPTOP_Z + dz);
  mug(b, tx + 0.1, top, ACT3_MUG_Z + dz);
  signPost(b, ...ACT3_SIGN, 3.7);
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

/** Act 4's mission-control console (back, between the rocket and the workbench), its junction box and blueprint table. */
const CONSOLE: XZ = [-2.2, -4.75];
const JUNCTION: XZ = [-3.55, -4.85];
const BLUEPRINT: XZ = [-6.1, 2.9];

function buildAct4(deck: DeckLayout = BASE_DECK): SetBuild {
  const b = newBuild();
  // #96: no answer rounds here, so the workshop away from the launchpad spreads out with a bigger deck.
  const g = spread(deck);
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

  // Mission control: a slanted desk of glowing screens and chunky buttons, facing the crowd (+z).
  const cTop = block(b, CONSOLE[0], CONSOLE[1], 1.5, 0.95, 0.75, "#4A5468", { round: 0.06 });
  const mc = placer(b, CONSOLE[0], CONSOLE[1]);
  mc.piece(rbox(1.5, 0.12, 0.62, 0.04), "#5E6A80", [0, cTop + 0.08, 0.02], { rot: [0.35, 0, 0] });
  mc.piece(rbox(1.5, 0.72, 0.16, 0.05), "#4A5468", [0, cTop + 0.42, -0.32]);
  for (const [lx, hex] of [
    [-0.42, TOY_RAMPS.mint[300]],
    [0.0, TOY_RAMPS.sky[200]],
    [0.42, TOY_RAMPS.sunbeam[200]],
  ] as const) {
    mc.piece(box(0.34, 0.42, 0.02), hex, [lx, cTop + 0.46, -0.23], { outline: false, crisp: false, glow: 2.1 });
  }
  for (let i = 0; i < 5; i++) {
    const hex = [C.red, TOY_RAMPS.sunbeam[300], TOY_RAMPS.mint[300], TOY_RAMPS.sky[300], C.red][i]!;
    mc.piece(cyl(0.07, 0.07, 0.07, 8), hex, [-0.5 + i * 0.25, cTop + 0.18, 0.12], { rot: [0.35, 0, 0], outline: false, crisp: false, glow: 1.8 });
  }
  // Junction box on the back lip, hazard-striped conduits to the console and the launchpad.
  const jTop = block(b, JUNCTION[0], JUNCTION[1], 0.6, 0.9, 0.45, "#9AA1AD", { round: 0.04 });
  const jb = placer(b, JUNCTION[0], JUNCTION[1]);
  for (let i = 0; i < 4; i++) jb.piece(box(0.12, 0.3, 0.02), i % 2 === 0 ? TOY_RAMPS.sunbeam[300] : INK, [-0.18 + i * 0.12, DECK_TOP + 0.6, 0.235], { rot: [0, 0, 0.6], outline: false, crisp: false });
  jb.piece(cyl(0.07, 0.07, 0.05, 8), C.red, [0.18, jTop - 0.25, 0.24], { rot: [Math.PI / 2, 0, 0], outline: false, crisp: false, glow: 2 });
  conduit(b, [JUNCTION[0] + 0.32, JUNCTION[1] + 0.1], [CONSOLE[0] - 0.78, CONSOLE[1]], 4);
  conduit(b, [JUNCTION[0] - 0.1, JUNCTION[1] + 0.25], [ROCKET.x + 0.6, ROCKET.z - ROCKET.padR + 0.05], 8);
  // A fuel canister by the pad (the bold toolboxes and the rest of the workshop are up front: `workshopFront`).
  canister(b, -6.45, -0.25, TOY_RAMPS.sunbeam[500]);
  gear(b, -5.6, DECK_TOP + 0.06, -3.55, 0.42, C.silverDark);
  // Blueprint table with rolled scrolls and a gear paperweight (front-left, clear of the fin path).
  const [bx, bz] = g(...BLUEPRINT);
  const bt = table(b, bx, bz, 1.3, 1.6, 0.95, { top: "#C98F4E" });
  const bp = placer(b, bx, bz);
  bp.piece(box(1.0, 0.02, 1.25), TOY_RAMPS.sky[500], [0, bt + 0.01, 0], { outline: false, crisp: false });
  for (let i = 0; i < 4; i++) bp.piece(box(0.92, 0.025, 0.02), "#FFF8EE", [0, bt + 0.025, -0.45 + i * 0.3], { outline: false, crisp: false });
  for (const [lx, lz, hex] of [
    [-0.42, 0.62, "#FFF8EE"],
    [0.1, 0.7, TOY_RAMPS.sky[200]],
  ] as const) {
    bp.piece(cyl(0.09, 0.09, 0.9, 8), hex, [lx, bt + 0.09, lz], { rot: [0, 0, Math.PI / 2], crisp: false });
  }
  gear(b, bx + 0.25, bt + 0.1, bz - 0.3, 0.24, C.gold);
  workshopFront(b, g);
  return b;
}

/**
 * D-26 Act 4's visible workshop: a front junction box whose hazard-striped conduits snake along the left lane to
 * the launchpad, bold red / gold toolboxes, chunky fuel canisters and big wrenches along the front and left
 * edges. The gantry steps, fin boarding and the cloud landing (screen-right) stay clear.
 */
function workshopFront(b: SetBuild, g: (x: number, z: number) => XZ) {
  const at = (r: number, n: number) => g(...xz(r, n));
  const J = at(-6.6, 4.6);
  const jTop = block(b, J[0], J[1], 0.8, 1.05, 0.6, C.red, { round: 0.05 });
  const jb = placer(b, J[0], J[1]);
  jb.piece(box(0.84, 0.12, 0.64), C.gold, [0, DECK_TOP + 0.78, 0], { outline: false, crisp: false });
  for (let i = 0; i < 5; i++) jb.piece(box(0.02, 0.36, 0.13), i % 2 === 0 ? TOY_RAMPS.sunbeam[300] : INK, [0.41, DECK_TOP + 0.4, -0.24 + i * 0.12], { rot: [0.6, 0, 0], outline: false, crisp: false });
  jb.piece(cyl(0.09, 0.09, 0.05, 8), TOY_RAMPS.mint[300], [0.42, jTop - 0.18, 0.18], { rot: [0, 0, Math.PI / 2], outline: false, crisp: false, glow: 2.2 });
  jb.piece(cyl(0.09, 0.09, 0.05, 8), C.red, [0.42, jTop - 0.18, -0.18], { rot: [0, 0, Math.PI / 2], outline: false, crisp: false, glow: 2.2 });
  // The conduits run from the front junction box round the left lane to the launchpad's junction (which stays put).
  const path: XZ[] = [[J[0] - 0.42, J[1] + 0.05], g(-3.6, 8.2), g(-5.9, 6.6), g(-6.15, 4.4), g(-5.95, 0.8), [-5.75, -0.9]];
  for (let i = 0; i + 1 < path.length; i++) {
    const segs = Math.max(3, Math.round(Math.hypot(path[i + 1]![0] - path[i]![0], path[i + 1]![1] - path[i]![1]) / 0.45));
    conduit(b, path[i]!, path[i + 1]!, segs, 0.13);
    if (i < 2) conduit(b, [path[i]![0] + 0.3, path[i]![1] - 0.12], [path[i + 1]![0] + 0.3, path[i + 1]![1] - 0.12], segs, 0.09, [C.red, INK]);
  }
  // A second junction box where the conduits meet the pad, and a gold coupler at every bend.
  block(b, -6.05, -0.95, 0.5, 0.55, 0.5, C.gold, { round: 0.04 });
  for (const [x, z] of path.slice(1, -1)) placer(b, x, z).piece(cyl(0.2, 0.2, 0.2, 6), C.gold, [0, DECK_TOP + 0.1, 0], { outline: false, crisp: false });
  // Toolbox stack (red on gold) front-left, and a single gold box with a big wrench up front.
  const [tx, tz] = at(-7.9, 0.9);
  const t1 = toolbox(b, tx, tz, C.red, C.gold, { w: 1.15 });
  toolbox(b, tx, tz, C.gold, C.red, { y0: t1 + 0.1, w: 0.9, collide: false });
  placer(b, tx, tz).collide(0, (t1 + 0.58 + DECK_TOP) / 2, 0, 0.58, (t1 + 0.58 - DECK_TOP) / 2, 0.26);
  const [fx, fz] = at(-3.4, 6.6);
  toolbox(b, fx, fz, C.gold, C.red, { w: 1.1 });
  const [wx, wz] = at(-2.0, 7.2);
  wrench(b, wx, wz, 1.1, 0.5);
  // Chunky fuel canisters (red, gold, red) along the left lane and the front edge.
  for (const [r, n, hex] of [
    [-9.2, 2.2, C.red],
    [-5.0, 6.9, TOY_RAMPS.sunbeam[500]],
    [-0.8, 7.0, C.red],
  ] as const) {
    const [x, z] = at(r, n);
    canister(b, x, z, hex, 1.35);
  }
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

/** D-26: Act 5's kitchen pieces (serving table, brass scale, rice cooker, lumpia) at twice their den size. */
const K5 = 2;
/**
 * #96: the brass scale's square plinth table in the back corner, centred between the UNDER rug (screen-left) and
 * the OVER rug (screen-right) so each pan hangs over its own side.
 */
const KTABLE: XZ = rn(-1.0, -5.4);
const KTABLE_W = 1.6;
const KTABLE_TOP = DECK_TOP + 1.2;
export const BEAM_PIVOT: V3 = [KTABLE[0], KTABLE_TOP + 1.55 * K5, KTABLE[1]];
/** Screen-right unit vector on the ground: the scale beam lies along it so its tip reads on the TV. */
const SR: V3 = [Math.SQRT1_2, 0, -Math.SQRT1_2];
/** Half the beam: from the pivot on the post to the tip each pan's chains hook onto. */
export const BEAM_HALF = 0.95 * K5;

function buildAct5(deck: DeckLayout = BASE_DECK): SetBuild {
  const b = newBuild();
  const top = table(b, KTABLE[0], KTABLE[1], KTABLE_W, KTABLE_W, 1.2, { top: "#FFF8EE" });
  // Checkered tablecloth tiles.
  const p = placer(b, KTABLE[0], KTABLE[1]);
  const tiles = 4;
  const cell = KTABLE_W / tiles;
  for (let i = 0; i < tiles; i++) {
    for (let j = 0; j < tiles; j++) {
      if ((i + j) % 2 === 0) p.piece(box(cell, 0.02, cell), TOY_RAMPS.coral[500], [-KTABLE_W / 2 + (i + 0.5) * cell, top + 0.01, -KTABLE_W / 2 + (j + 0.5) * cell], { outline: false, crisp: false });
    }
  }
  servingStation(b, deck);
  // Brass scale: base, post (the beam, pans and pointer are rig bodies).
  p.piece(rbox(0.6 * K5, 0.22 * K5, 0.6 * K5, 0.1), C.brass, [0, top + 0.11 * K5, 0]);
  p.piece(cyl(0.07 * K5, 0.09 * K5, 1.45 * K5, 10), C.brass, [0, top + 0.9 * K5, 0]);
  p.piece(new THREE.SphereGeometry(0.12 * K5, 10, 6), C.goldDark, [0, top + 1.62 * K5, 0]);
  p.collide(0, top + 0.11 * K5, 0, 0.3 * K5, 0.11 * K5, 0.3 * K5);
  return b;
}

/**
 * D-26 Act 5's serving station along the front-left edge in the left corner (base tier), screen-left of the rugs
 * so the crowd never hides it: a checkered buffet table with the steaming 2× rice cooker and the 2× lumpia
 * platter (red sweet-chili bowl) side by side.
 */
export const SERVING: { at: XZ; w: number; d: number; h: number } = { at: [-4.3, 7.9], w: 4.0, d: 1.6, h: 1.0 };

function servingStation(b: SetBuild, deck: DeckLayout) {
  const { w, d, h } = SERVING;
  const at = leftCorner(deck)(...SERVING.at);
  const top = table(b, at[0], at[1], w, d, h, { top: "#FFF8EE" });
  const p = placer(b, at[0], at[1]);
  const nx = 9;
  const nz = 4;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      if ((i + j) % 2 === 0) p.piece(box(w / nx, 0.02, d / nz), TOY_RAMPS.coral[500], [-w / 2 + (i + 0.5) * (w / nx), top + 0.01, -d / 2 + (j + 0.5) * (d / nz)], { outline: false, crisp: false });
    }
  }
  riceCooker(b, at[0] - 1.15, top, at[1], K5);
  steam(b, at[0] - 1.15, top + 0.78 * K5, at[1], K5 * 0.8);
  lumpia(b, at[0] + 0.75, top, at[1] - 0.05, K5);
}

const beam: RigBody = {
  pivot: BEAM_PIVOT,
  art: () => {
    const bar = p3(box(BEAM_HALF * 2, 0.1 * K5, 0.12 * K5), C.brass, [0, 0, 0], [0, Math.PI / 4, 0]);
    // A brass knob on each tip, where that pan's chains hook on.
    const knobs = ([-1, 1] as const).map((side) => p3(new THREE.SphereGeometry(0.09 * K5, 10, 6), C.goldDark, [SR[0] * side * BEAM_HALF, 0, SR[2] * side * BEAM_HALF]));
    return { body: [bar, ...knobs], outlined: [bar, ...knobs] };
  },
};

/** A scale pan's dish: centre this far below its pivot, rim radius and half height. */
export const PAN_DISH = { drop: 0.72 * K5, r: 0.42 * K5, hy: 0.07 * K5 } as const;
/** Upward kick a chibi gets landing on a pan. */
export const PAN_BOUNCE = 6.5;

/** Where the `side` pan hangs at rest (UNDER is -1, screen-left; OVER is +1). */
export const panPivot = (side: -1 | 1): V3 => [BEAM_PIVOT[0] + SR[0] * side * BEAM_HALF, BEAM_PIVOT[1], BEAM_PIVOT[2] + SR[2] * side * BEAM_HALF];

/** Where each of a pan's three chains meets the dish rim, from the pan's pivot (the beam tip they all hang from). */
export const PAN_CHAIN_FEET: readonly V3[] = [0, 1, 2].map((i) => {
  const a = (i / 3) * Math.PI * 2 + Math.PI / 6;
  return [Math.cos(a) * PAN_DISH.r * 0.86, -PAN_DISH.drop + PAN_DISH.hy, Math.sin(a) * PAN_DISH.r * 0.86];
});

/** A scale pan: its dish on three chains that all hook onto the beam tip at the pivot (#96: hung, not floating). */
const pan = (side: -1 | 1): RigBody => ({
  pivot: panPivot(side),
  art: () => {
    const dish = p3(cyl(PAN_DISH.r, 0.28 * K5, PAN_DISH.hy * 2, 14), C.brass, [0, -PAN_DISH.drop, 0]);
    const chains = PAN_CHAIN_FEET.map((foot) => p3(cable([[0, 0, 0], foot], 0.018 * K5), C.goldDark));
    const ring = p3(new THREE.TorusGeometry(0.06 * K5, 0.018 * K5, 6, 12), C.goldDark, [0, -0.04 * K5, 0], [0, Math.PI / 4, 0]);
    return { body: [dish, ...chains, ring], outlined: [dish] };
  },
});

const pointer: RigBody = {
  pivot: [KTABLE[0] + 0.33 * K5, KTABLE_TOP + 0.2 * K5, KTABLE[1] + 0.33 * K5],
  art: () => flat(p3(box(0.05 * K5, 0.5 * K5, 0.03 * K5), INK, [0, 0.25 * K5, 0]), p3(new THREE.ConeGeometry(0.07 * K5, 0.14 * K5, 6), TOY_RAMPS.coral[500], [0, 0.52 * K5, 0])),
};

const pennants: RigBody = {
  pivot: [-3.1, 4.6, -5.55],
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
export const DEPTH_AXIS = new THREE.Vector3(Math.SQRT1_2, 0, Math.SQRT1_2);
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

/**
 * The beam's whole tilt about its pivot on the post (positive drops OVER): the bet's lean (`scaleTilt`), a lazy
 * sway, and a rock toward a pan a chibi just landed on. The pans hang from the tips, so they ride all of it.
 */
export function beamTilt(clock: StageClock, cue: StageCue): number {
  let tilt = scaleTilt(clock, cue) + Math.sin(clock.wall * 5) * 0.012;
  for (const side of [-1, 1] as const) {
    const hit = clock.wall - clock.panHitAt[side < 0 ? 0 : 1];
    if (hit >= 0 && hit < 1.5) tilt += side * Math.exp(-hit * 5) * Math.cos(hit * 16) * 0.085;
  }
  return tilt;
}

const tipQ = new THREE.Quaternion();
const tipV = new THREE.Vector3();

/** How far the beam's `side` tip, where that pan's chains hook on, has moved from its rest spot (`panPivot`). */
export function panOffset(clock: StageClock, cue: StageCue, side: -1 | 1): V3 {
  tipQ.setFromAxisAngle(DEPTH_AXIS, -beamTilt(clock, cue));
  const [x, , z] = [SR[0] * side * BEAM_HALF, 0, SR[2] * side * BEAM_HALF];
  tipV.set(x, 0, z).applyQuaternion(tipQ);
  return [tipV.x - x, tipV.y, tipV.z - z];
}

/** The `side` pan's drop from its rest pivot (the beam tip's). */
export function panDy(clock: StageClock, cue: StageCue, side: -1 | 1): number {
  return panOffset(clock, cue, side)[1];
}

/** Both pans' Rapier colliders (cylinder centre, radius, half height), tracking the dishes the rig draws. */
export function panColliders(clock: StageClock, cue: StageCue): Array<{ side: -1 | 1; at: V3; r: number; hy: number }> {
  return ([-1, 1] as const).map((side) => {
    const pv = panPivot(side);
    const [dx, dy, dz] = panOffset(clock, cue, side);
    return { side, at: [pv[0] + dx, pv[1] - PAN_DISH.drop + dy, pv[2] + dz], r: PAN_DISH.r, hy: PAN_DISH.hy };
  });
}

function poseAct5({ clock, cue, set }: RigPose) {
  // Positive tilt drops the right (OVER) pan; a positive turn about DEPTH_AXIS would raise it.
  const tilt = beamTilt(clock, cue);
  set(0, { q: beamQ.setFromAxisAngle(DEPTH_AXIS, -tilt) });
  for (const side of [-1, 1] as const) {
    const [dx, dy, dz] = panOffset(clock, cue, side);
    set(side < 0 ? 1 : 2, { dx, dy, dz });
  }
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

/** The 2026 Wrapped Awards arch: the rosette banner's screen row and its two gold posts (DER-16: also the torches). */
const ARCH_N = -6.3;
export const ARCH_POSTS: readonly XZ[] = [rn(-2.6, ARCH_N), rn(1.4, ARCH_N)];
const ARCH_POST_H = 5.6;

/**
 * D-26 Winner's Podium, centred under the 2026 Wrapped Awards arch (DER-16), just in front of its banner: a tall
 * gold drum with cream trim, a red velvet top and a glowing star emblem facing the camera. The arch's two gold
 * posts flank it and carry its torches. A flight of `rise`-high steps climbs it from the red carpet (+x); a
 * sprinting champion also hops up from any side. `top` is where the champions stand.
 */
export const PODIUM = (() => {
  const [x, z] = rn(-0.6, ARCH_N + 0.9);
  const rise = 0.18;
  const steps = 4;
  return { x, z, r: 1.35, rise, steps, top: DECK_TOP + rise * steps, tread: 0.27, stairW: 1.2 } as const;
})();
/** Outer reach of the podium's footprint from its centre (the bottom stair). */
export const PODIUM_REACH = PODIUM.r + PODIUM.tread * (PODIUM.steps - 1);
/** How long the champions hold the podium before the family-photo scramble is called (ms). */
export const CROWN_HOLD_MS = 3500;
/** The scramble cue every chibi shouts once the champions have had their moment (D-26 seam contract). */
export const FAMILY_PHOTO_CUE = "📸 FAMILY PHOTO! Jump on the couch & cloud shutter!";
/** The champions' sprint to the podium may take this long (a cross-deck run plus the hop up). */
export const CROWN_RUN_MS = 4500;
/** Minimum centre-to-centre gap between two champions' podium spots (a capsule is 0.84 wide). */
export const PODIUM_GAP = 0.95;
/** At most this many champions share the top; any more stand on the deck ringed around the podium. */
export const PODIUM_TOP_SEATS = 3;

/** A champion's podium spot and the height they stand at there. */
export interface PodiumSpot {
  at: XZ;
  top: number;
}

/** The podium's own keep-outs (drum, stairs and the arch's torch posts), for spill spots around it. */
const podiumFootprints = (): readonly Footprint[] => {
  const b = newBuild();
  podium(b);
  return b.footprints;
};

/**
 * Where `count` tied champions stand: up to three side by side across the screen on the top (`PODIUM_GAP`
 * apart), the rest on open deck in rings around the podium, front first, every spot `PODIUM_GAP` from every
 * other. `open` rejects deck spots (off the planks, inside furniture).
 */
export function podiumSpots(count: number, open: (x: number, z: number) => boolean = (x, z) => onDeck(x, z, 0.7)): PodiumSpot[] {
  if (count <= 0) return [];
  const [r0, n0] = toRn(PODIUM.x, PODIUM.z);
  const out: PodiumSpot[] = [];
  const onTop = Math.min(count, PODIUM_TOP_SEATS);
  // A hair over the gap, so float error never puts two top spots under it.
  for (let i = 0; i < onTop; i++) out.push({ at: rn(r0 + (i - (onTop - 1) / 2) * (PODIUM_GAP + 0.005), n0 + 0.1), top: PODIUM.top });
  const fp = podiumFootprints();
  const free = (at: XZ) =>
    open(at[0], at[1]) && clearOf(fp, at[0], at[1], 0.45) && out.every((s) => Math.hypot(s.at[0] - at[0], s.at[1] - at[1]) >= PODIUM_GAP);
  for (let ring = 0; out.length < count && ring < 12; ring++) {
    const rho = PODIUM_REACH + 0.5 + ring * PODIUM_GAP;
    const n = Math.floor((Math.PI * 2) / (2 * Math.asin(PODIUM_GAP / (2 * rho))));
    // Front (toward the camera, screen-down) first, alternating either side of it.
    for (let k = 0; k < n && out.length < count; k++) {
      const a = Math.PI / 2 + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * ((Math.PI * 2) / n);
      const at = rn(r0 + Math.cos(a) * rho, n0 + Math.sin(a) * rho);
      if (free(at)) out.push({ at, top: DECK_TOP });
    }
  }
  return out;
}

/** The crowning, as data: each champion's podium spot, and when the family-photo cue is called. */
export function crownPlan(
  champions: readonly string[],
  now: number,
  open?: (x: number, z: number) => boolean,
): { runs: Array<{ seat: string } & PodiumSpot>; photoAt: number } {
  const spots = podiumSpots(champions.length, open);
  return { runs: champions.flatMap((seat, i) => (spots[i] ? [{ seat, ...spots[i]! }] : [])), photoAt: now + CROWN_HOLD_MS };
}

/**
 * The champions' dash runs this much faster than a plain run (PR #149): from the far front corner of the grand
 * deck to the podium under the back arch, a champion still stands up top well before the photo cue.
 */
export const CROWN_PACE = 1.8;

let podiumKeepOuts: readonly Footprint[] | null = null;

/**
 * A champion's sprint from `from` to its podium spot `to`: waypoints around the set's furniture (the finale couch
 * and lounger platforms sit across some starts' straight line to the podium), never off `deck`. The podium's own
 * keep-outs are not in the way: the run climbs it, and the arch posts have no collider.
 */
export function crownRoute(from: XZ, to: XZ, footprints: readonly Footprint[], deck: Pick<DeckLayout, "bounds"> = BASE_DECK): XZ[] {
  const own = (podiumKeepOuts ??= podiumFootprints());
  const around = footprints.filter((f) => !own.some((o) => o.every((v, i) => v === f[i])));
  return routeAround(from, to, around, (x, z) => onDeck(x, z, ROUTE_CLEAR, deck.bounds));
}

const STAR = (() => {
  const star = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i / 10) * Math.PI * 2;
    const r = i % 2 === 0 ? 1 : 0.42;
    if (i === 0) star.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else star.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  return star;
})();

/** A flat five-point star `size` across (point to centre), `depth` thick, facing +z. */
const starGeo = (size: number, depth: number) => {
  const g = new THREE.ExtrudeGeometry(STAR, { depth, bevelEnabled: false, curveSegments: 1 });
  g.scale(size, size, 1);
  return g;
};

function podium(b: SetBuild) {
  const { r, rise, steps, tread, stairW } = PODIUM;
  const top = PODIUM.top;
  const p = placer(b, PODIUM.x, PODIUM.z);
  const band = top - DECK_TOP - 0.2;
  // The drum: deep-gold body, cream trim band, gold crown band, cream lip and a red velvet top.
  p.piece(cyl(r, r * 1.03, band, 18), C.goldDark, [0, DECK_TOP + band / 2, 0], { crisp: false });
  p.piece(cyl(r + 0.03, r + 0.03, 0.07, 18), "#FFF8EE", [0, DECK_TOP + band + 0.02, 0], { outline: false, crisp: false });
  p.piece(cyl(r, r, 0.15, 18), C.gold, [0, top - 0.1, 0], { crisp: false });
  p.piece(cyl(r + 0.03, r + 0.03, 0.05, 18), "#FFF8EE", [0, top - 0.02, 0], { outline: false, crisp: false });
  p.piece(cyl(r * 0.84, r * 0.84, 0.02, 18), C.red, [0, top + 0.01, 0], { outline: false, crisp: false });
  // The glowing star emblem on the camera-facing side (left of the stairs), on a gold medallion.
  const face = Math.PI / 6; // facing 60° from +x toward +z: square to the camera, clear of the stairs
  const d = r + 0.02;
  const ey = DECK_TOP + band * 0.5;
  const medal = cyl(0.36, 0.36, 0.05, 16).rotateX(Math.PI / 2);
  p.piece(medal, C.gold, [Math.sin(face) * d, ey, Math.cos(face) * d], { rot: [0, face, 0], crisp: false });
  p.piece(starGeo(0.27, 0.05), "#FFF8EE", [Math.sin(face) * (d + 0.02), ey - 0.02, Math.cos(face) * (d + 0.02)], { rot: [0, face, 0], outline: false, crisp: false, glow: 1.7 });
  // Drum colliders: an inscribed square plus a cross, so the top holds a capsule almost to its rim.
  const hy = (top - DECK_TOP) / 2;
  p.collide(0, DECK_TOP + hy, 0, r * Math.SQRT1_2, hy, r * Math.SQRT1_2);
  p.collide(0, DECK_TOP + hy, 0, r * 0.92, hy, r * 0.38);
  p.collide(0, DECK_TOP + hy, 0, r * 0.38, hy, r * 0.92);
  // The stairs up from the carpet (+x): `steps - 1` gold treads with cream nosings, each `rise` higher.
  for (let k = 0; k < steps - 1; k++) {
    const h = rise * (k + 1);
    const outer = r + tread * (steps - 1 - k);
    const inner = r * 0.5;
    const cx = (outer + inner) / 2;
    const len = outer - inner;
    p.piece(rbox(len, h, stairW, 0.04), k % 2 === 0 ? C.gold : C.goldDark, [cx, DECK_TOP + h / 2, 0], { crisp: false });
    p.piece(box(0.07, 0.03, stairW + 0.02), "#FFF8EE", [outer - 0.035, DECK_TOP + h + 0.005, 0], { outline: false, crisp: false });
    p.collide(cx, DECK_TOP + h / 2, 0, len / 2, h / 2, stairW / 2);
  }
  p.foot(0, 0, r, r);
  p.foot((r + PODIUM_REACH) / 2, 0, (PODIUM_REACH - r) / 2 + 0.05, stairW / 2);
  // DER-16: the arch's two gold posts flank the drum and carry its torches (one pair of posts, not two). They are
  // art only, no collider: a slim post in a champion's straight sprint line would stall it short of the podium.
  for (const [x, z] of ARCH_POSTS) {
    const a = placer(b, x, z);
    a.piece(box(0.22, ARCH_POST_H, 0.22), C.goldDark, [0, ARCH_POST_H / 2, 0]);
    a.piece(cyl(0.22, 0.13, 0.24, 8), C.gold, [0, ARCH_POST_H + 0.1, 0], { crisp: false });
    a.piece(new THREE.ConeGeometry(0.16, 0.46, 7), TOY_RAMPS.sunbeam[200], [0, ARCH_POST_H + 0.45, 0], { outline: false, crisp: false, glow: 2.3 });
    a.foot(0, 0, 0.3, 0.3);
  }
}

function buildFinale(deck: DeckLayout = BASE_DECK): SetBuild {
  const b = newBuild();
  // #96: no answer rounds here, so the gold couch and recliner platforms spread out with a bigger deck. DER-16:
  // both stand well out from the podium under the arch (couch toward the front-left, lounger off the carpet's end).
  const g = spread(deck);
  const [cx, cz] = g(-5.3, 2.2);
  const plat = block(b, cx, cz, 2.4, 0.35, 5.2, C.gold, { round: 0.06 });
  couch(b, cx - 0.1, cz, { len: 4.0, y0: plat });
  const [sx, sz] = g(2.2, -4.05);
  const side = block(b, sx, sz, 2.4, 0.35, 2.4, C.gold, { round: 0.06 });
  recliner(b, sx, sz - 0.1, { facing: "+z", y0: side });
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
  podium(b);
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

const ACT_COMMON = { ledge: ACT_LEDGE, pad: false, camera: ACT_CAMERA } as const;

export const SET_DEFS: Record<StageSetId, SetDef> = {
  lobby: {
    id: "lobby",
    toys: LOBBY_TOYS,
    textSpot: xz(-1.5, -1.0),
    ledge: CLOUD_LEDGE,
    pad: true,
    camera: { target: LOBBY_CAMERA, viewHeight: 19.5 },
  },
  act1_receipts: {
    id: "act1_receipts",
    ...ACT_COMMON,
    build: buildAct1,
    floor: { style: "parquet", look: "folder", rugs: [] },
    toys: ACT1_TOYS,
    rig: { bodies: [act1Gavel], pose: poseAct1 },
    textSpot: WRITE_IN,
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
    textSpot: WRITE_IN,
  },
  act3_hot_seat: {
    id: "act3_hot_seat",
    ...ACT_COMMON,
    build: buildAct3,
    floor: { style: "studio", look: "coaster", rugs: [] },
    toys: ACT3_TOYS,
    sign: { kind: "on-air", at: [ACT3_SIGN[0], DECK_TOP + 4.15, ACT3_SIGN[1]], w: 2.4, h: 0.9 },
    textSpot: WRITE_IN,
  },
  act4_save_2026: {
    id: "act4_save_2026",
    ...ACT_COMMON,
    build: buildAct4,
    floor: { style: "cork", look: "pad", rugs: [], hazard: { at: [ROCKET.x, ROCKET.z], r: 1.95 } },
    toys: ACT4_TOYS,
    rig: { bodies: [rocketBody, litBand(BAND_Y[0]!), litBand(BAND_Y[1]!), litBand(BAND_Y[2]!), flame, litCable(0), litCable(1), litCable(2)], pose: poseAct4 },
    // Behind the pads' left beds, off the right lane (D-29).
    textSpot: rn(-2.1, -1.7),
  },
  act5_wrapped_bingo: {
    id: "act5_wrapped_bingo",
    ...ACT_COMMON,
    build: buildAct5,
    floor: { style: "tiles", look: "coaster", rugs: [], quilt: { at: xz(-2.0, 3.0), cell: 1.0 } },
    toys: ACT5_TOYS,
    rig: { bodies: [beam, pan(-1), pan(1), pointer, pennants], pose: poseAct5 },
    textSpot: WRITE_IN,
  },
  finale_awards: {
    id: "finale_awards",
    ...ACT_COMMON,
    build: buildFinale,
    floor: { style: "stage", look: "pad", rugs: [], carpet: { from: [PODIUM.x, PODIUM.z], to: [-0.2, PODIUM.z], width: 1.7 } },
    toys: FINALE_TOYS,
    rig: { bodies: [flashBulb], pose: poseFinale },
    sign: { kind: "rosette", at: [...rnY(-0.6, ARCH_N, DECK_TOP + 4.4)], w: 4.2, h: 2.1 },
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

/** Spawn / respawn / scatter keep-outs for a set on `deck`'s tier: its furniture plus that tier's bunting posts. */
export function setFootprints(def: SetDef, build: SetBuild | null, deck: DeckLayout = BASE_DECK): readonly Footprint[] {
  if (!def.build || !build) return deck.furniture;
  return [...build.footprints, ...deck.postFootprints];
}

/** True when (x, z) clears every footprint by `margin`. */
export function clearOf(footprints: readonly Footprint[], x: number, z: number, margin = 0): boolean {
  return footprints.every(([fx, fz, hx, hz]) => Math.abs(x - fx) > hx + margin || Math.abs(z - fz) > hz + margin);
}
