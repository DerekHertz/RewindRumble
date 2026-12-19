/**
 * The cozy living-room island: grass-skirted soil chunk, a roomy 12.2 × 14.4 honey-oak deck (bigger tiers for bigger rosters), coral sofa,
 * lavender rug, coffee table and three posts on the outer grass lip (nothing to get wedged behind) strung
 * with 2026 bunting and fairy lights. The bouncy jump pad by the back-right corner is its own mesh
 * (`JumpPad.tsx`) so it can squash on every launch.
 *
 * Draw calls: the base (ground, deck slab, posts, strings, bulbs) is ONE vertex-coloured toon mesh + ONE ink
 * hull + ONE set of crease lines on the posts, the bunting one painted plane and the bulb glow one Points
 * cloud (5 calls). The deck finish and furniture belong to the stage set on top (D-22): `LobbyRoom` for the
 * lobby, `sets/StageSet` for the acts.
 *
 * `ISLAND_COLLIDERS` mirrors the walkable/jumpable shapes (deck, sofa, coffee table, posts) for Rapier.
 */
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { hullGeometry, makeOutlineMaterial, makeToonMaterial, merge, part } from "./toon";
import { BUNTING_CELLS, paintBunting, paintDeck, paintRug, toTexture } from "./paintings";
import { fxAtlas } from "./fxAtlas";
import { INK } from "./look";

export const DECK_TOP = 0.24;

/** An axis-aligned island-local rectangle on the ground. */
export interface Rect {
  readonly x0: number;
  readonly x1: number;
  readonly z0: number;
  readonly z1: number;
}

export type Cuboid = readonly [number, number, number, number, number, number];
type Footprint = readonly [number, number, number, number];

/**
 * Base island footprint (island-local, the ≤ 8-player tier): roomy enough that every act set's rugs, blankets
 * and quilt sit fully on the planks with a generous open lane front-left. It grows toward the open lower-left of
 * the TV frame (+Z and −X); the back-right corner faces the QR slab and carries the jump pad.
 */
const BASE_ISLAND: Rect = { x0: -7.4, x1: 5.8, z0: -5.8, z1: 9.6 };
/** Grass lip between the island rim and the plank deck. */
const LIP = 0.5;
const POST_TOP = 4.7;

/**
 * Deck size tiers by expected roster (D-26): a cozy base for a small family, then medium and grand. Each tier
 * scales the footprint from the back-right corner, so the jump pad, the cloud ledges and every route onto the
 * QR Moon stay exactly where they are, and the extra room opens front-left where the crowd gathers.
 */
export const DECK_TIERS: ReadonlyArray<{ readonly upTo: number; readonly scale: number }> = [
  { upTo: 8, scale: 1 },
  { upTo: 16, scale: 1.12 },
  { upTo: Infinity, scale: 1.24 },
];

/** Deck scale for a roster of `count` players (the TV passes `max(joined, expected)`). */
export function deckScaleFor(count: number): number {
  return (DECK_TIERS.find((t) => count <= t.upTo) ?? DECK_TIERS[DECK_TIERS.length - 1]!).scale;
}

/** Everything sized by the deck tier: footprint, walkable planks, posts and the colliders every set shares. */
export interface DeckLayout {
  readonly scale: number;
  /** Island footprint (the grass rim). */
  readonly island: Rect;
  /** Walkable plank deck. */
  readonly bounds: Rect;
  /** Deck plane size and centre, shared with every set floor. */
  readonly plane: { readonly w: number; readonly d: number; readonly cx: number; readonly cz: number };
  /** Bunting posts on the outer grass lip. */
  readonly posts: ReadonlyArray<readonly [number, number]>;
  /** Post footprints: every stage set keeps spawns clear of them too. */
  readonly postFootprints: readonly Footprint[];
  /** Colliders that stay up in every stage set: the island chunk (its top is the deck) and the bunting posts. */
  readonly baseColliders: readonly Cuboid[];
  /** Lobby furniture plus posts: what a lobby respawn or spawn must not land inside. */
  readonly furniture: readonly Footprint[];
  /**
   * How far (x, z) the lobby living room sits from its base-tier spot. It keeps its distance from the
   * back-left edge and its share of the deck's depth, so a bigger deck opens up in front of it, not around it.
   */
  readonly room: readonly [number, number];
}

// Furniture layout (island-local), shared by the art and the colliders: the living room sits on the left of
// the base deck so the right and front stay open for running, kicking and chaos.
const SOFA_X = -4.4;
const SOFA_Z = 1.5;
const TABLE_X = -1.75;
const TABLE_Z = 1.85;
const LOBBY_FURNITURE: readonly Footprint[] = [
  [SOFA_X - 0.1, SOFA_Z, 1.1, 2.7],
  [TABLE_X, TABLE_Z, 0.85, 1.25],
];

function makeDeck(scale: number, layout: number): DeckLayout {
  const w = (BASE_ISLAND.x1 - BASE_ISLAND.x0) * scale;
  const d = (BASE_ISLAND.z1 - BASE_ISLAND.z0) * scale;
  const island: Rect = { x0: BASE_ISLAND.x1 - w, x1: BASE_ISLAND.x1, z0: BASE_ISLAND.z0, z1: BASE_ISLAND.z0 + d };
  const bounds: Rect = { x0: island.x0 + LIP, x1: island.x1 - LIP, z0: island.z0 + LIP, z1: island.z1 - LIP };
  const cx = (island.x0 + island.x1) / 2;
  const cz = (island.z0 + island.z1) / 2;
  // Bunting posts stand on the outer grass lip, flush with the island rim: the 0.06 sliver behind each one is far
  // narrower than a chibi, so nobody can get wedged back there. The third post sits mid back-lip, well clear of
  // the jump pad and the slab hop-off corner.
  const posts: Array<readonly [number, number]> = [
    [island.x0 + 0.25, island.z1 - 0.25],
    [island.x0 + 0.25, island.z0 + 0.25],
    [0.4, island.z0 + 0.25],
  ];
  const postFootprints = posts.map(([x, z]) => [x, z, 0.3, 0.3] as const);
  // Exactly 0 on the base tier (no float residue), so its furniture is the base layout bit for bit.
  const room = [-(BASE_ISLAND.x1 - BASE_ISLAND.x0) * (layout - 1), (SOFA_Z - BASE_ISLAND.z0) * (layout - 1)] as const;
  return {
    scale,
    island,
    bounds,
    plane: { w: bounds.x1 - bounds.x0, d: bounds.z1 - bounds.z0, cx, cz },
    posts,
    postFootprints,
    baseColliders: [[cx, DECK_TOP - 1.2, cz, w / 2, 1.2, d / 2], ...posts.map(([x, z]) => [x, POST_TOP / 2, z, 0.19, POST_TOP / 2, 0.19] as const)],
    furniture: [...LOBBY_FURNITURE.map(([x, z, hx, hz]) => [x + room[0], z + room[1], hx, hz] as const), ...postFootprints],
    room,
  };
}

const decks = new Map<string, DeckLayout>();

/**
 * The deck at `scale` (one shared instance per tier, so memoized consumers stay stable), with the lobby living
 * room laid out for `layout`'s tier (a set keeps the layout it loaded with while the deck grows under it).
 * A smaller tier's room sits inside every bigger deck, since decks only grow outward from the back-right corner.
 */
export function deckLayout(scale = 1, layout = scale): DeckLayout {
  const room = Math.min(layout, scale);
  const key = `${scale}/${room}`;
  let deck = decks.get(key);
  if (!deck) {
    deck = makeDeck(scale, room);
    decks.set(key, deck);
  }
  return deck;
}

/** The base (≤ 8 players) deck; every tier contains it. */
export const BASE_DECK = deckLayout(1);
export const ISLAND = BASE_DECK.island;
/** Walkable plank deck of the base tier (island-local); bigger tiers only add room around it. */
export const DECK_BOUNDS = BASE_DECK.bounds;
/** Deck centre (island-local x, z) of the base tier. */
export const DECK_CENTER: readonly [number, number] = [BASE_DECK.plane.cx, BASE_DECK.plane.cz];

/** True when (x, z) is on the plank deck `bounds` with at least `margin` to spare from every edge. */
export function onDeck(x: number, z: number, margin = 0, bounds: Rect = DECK_BOUNDS): boolean {
  return x >= bounds.x0 + margin && x <= bounds.x1 - margin && z >= bounds.z0 + margin && z <= bounds.z1 - margin;
}

/** The bouncy jump pad (island-local centre and radius) on the deck's back-right corner, facing the QR slab. */
export const JUMP_PAD = { x: DECK_BOUNDS.x1 - 1.25, z: DECK_BOUNDS.z0 + 1.25, r: 0.9, height: 0.2 } as const;

/** Footprints (x, z, halfX, halfZ) of the base lobby's furniture and posts a respawn or spawn must not land inside. */
export const FURNITURE: readonly Footprint[] = BASE_DECK.furniture;

/** True when (x, z) is clear of every footprint in `furniture` (default: the base lobby's) by at least `margin`. */
export function clearOfFurniture(x: number, z: number, margin = 0, furniture: readonly Footprint[] = FURNITURE): boolean {
  return furniture.every(([fx, fz, hx, hz]) => Math.abs(x - fx) > hx + margin || Math.abs(z - fz) > hz + margin);
}

/** Post footprints of the base deck. */
export const POST_FOOTPRINTS = BASE_DECK.postFootprints;

/** Colliders of the base deck that stay up in every stage set. */
export const BASE_COLLIDERS = BASE_DECK.baseColliders;

/** The lobby living room's colliders: coral sofa and coffee table. */
export const LOBBY_COLLIDERS: readonly Cuboid[] = [
  // Sofa seat (cushion tops), back and arms.
  [SOFA_X, DECK_TOP + 0.545, SOFA_Z, 0.95, 0.545, 2.3],
  [SOFA_X - 0.68, DECK_TOP + 1.15, SOFA_Z, 0.3, 0.775, 2.3],
  [SOFA_X, DECK_TOP + 0.72, SOFA_Z - 2.42, 0.975, 0.525, 0.25],
  [SOFA_X, DECK_TOP + 0.72, SOFA_Z + 2.42, 0.975, 0.525, 0.25],
  // Coffee table (solid block up to the tabletop).
  [TABLE_X, DECK_TOP + 0.525, TABLE_Z, 0.85, 0.525, 1.25],
];

/** The lobby living room's colliders on `deck`'s tier (`LOBBY_COLLIDERS` moved by `deck.room`). */
export function lobbyColliders(deck: DeckLayout): readonly Cuboid[] {
  const [dx, dz] = deck.room;
  if (dx === 0 && dz === 0) return LOBBY_COLLIDERS;
  return LOBBY_COLLIDERS.map(([x, y, z, hx, hy, hz]) => [x + dx, y, z + dz, hx, hy, hz] as const);
}

/** Cuboid colliders (island-local) of the base lobby island: [centerX, centerY, centerZ, halfX, halfY, halfZ]. */
export const ISLAND_COLLIDERS: readonly Cuboid[] = [...BASE_COLLIDERS, ...LOBBY_COLLIDERS];

const GRASS = "#4CC765";
/** The scalloped grass skirt's colour (only the scallops use it; `Clouds.test.ts` finds them by it). */
export const GRASS_DARK = "#3DB458";
const SCALLOP_R = 0.44;
const SCALLOP_TOP = -0.78;
const SCALLOP_INSET = 0.04;
/**
 * The right (+x) face's scallop skirt in world space, the same on every tier (tiers grow toward −x and +z): the
 * drips' centre plane and how far they bulge out of it, the band of heights they hang over and the back end of
 * the row.
 */
export const RIGHT_SKIRT = {
  x: BASE_ISLAND.x1 - SCALLOP_INSET,
  bulge: SCALLOP_R * 0.5,
  top: SCALLOP_TOP,
  bottom: SCALLOP_TOP - SCALLOP_R * 0.75,
  zBack: BASE_ISLAND.z0 + 0.5 - SCALLOP_R,
} as const;
const SOIL = "#8E5B3A";
const SOIL_DARK = "#6E4229";
const OAK = "#D8913F";
const OAK_DARK = "#B8742F";
const SOFA = "#3FA7A3";
const SOFA_LIGHT = "#5CC3BC";
const BULB = "#FFE08A";

const rbox = (w: number, h: number, d: number, r = 0.12, seg = 1) =>
  new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2.2, h / 2.2, d / 2.2));
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

/** Sagging string between two post tops. */
function catenary(a: THREE.Vector3, b: THREE.Vector3, sag: number, n = 24): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = a.clone().lerp(b, t);
    p.y -= Math.sin(t * Math.PI) * sag;
    pts.push(p);
  }
  return pts;
}

interface IslandBuild {
  body: THREE.BufferGeometry;
  hull: THREE.BufferGeometry;
  creases: THREE.BufferGeometry;
  bunting: THREE.BufferGeometry;
  glow: THREE.BufferGeometry;
}

export interface RoomBuild {
  body: THREE.BufferGeometry;
  hull: THREE.BufferGeometry;
  creases: THREE.BufferGeometry;
}

/** The lobby living room (coral sofa + coffee table): the lobby stage set's furniture. */
export function buildLobbyRoom(): RoomBuild {
  const outlined: THREE.BufferGeometry[] = [];
  const plain: THREE.BufferGeometry[] = [];
  const crisp: THREE.BufferGeometry[] = [];
  const y0 = DECK_TOP;
  // --- Sofa (long axis along Z, facing +X).
  const sx = SOFA_X;
  const sz = SOFA_Z;
  const sofa = (g: THREE.BufferGeometry, hex: string, p: [number, number, number], r?: [number, number, number]) => {
    const piece = part(g, hex, [sx + p[0], y0 + p[1], sz + p[2]], r);
    outlined.push(piece);
    crisp.push(piece);
  };
  sofa(rbox(1.9, 0.62, 4.6, 0.16, 1), SOFA, [0, 0.46, 0]);
  sofa(rbox(0.6, 1.55, 4.6, 0.22, 1), SOFA, [-0.68, 1.15, 0]);
  for (const z of [-1.47, 0, 1.47]) {
    sofa(rbox(1.36, 0.34, 1.4, 0.14), SOFA_LIGHT, [0.2, 0.92, z]);
    sofa(rbox(0.42, 0.95, 1.38, 0.16), SOFA_LIGHT, [-0.3, 1.35, z]);
  }
  for (const z of [-2.42, 2.42]) sofa(rbox(1.95, 1.05, 0.5, 0.2, 1), SOFA, [0, 0.72, z]);
  for (const [x, z] of [
    [0.75, 2.4],
    [0.75, -2.4],
    [-0.75, 2.4],
    [-0.75, -2.4],
  ] as const) {
    plain.push(part(box(0.18, 0.22, 0.18), INK, [sx + x, y0 + 0.08, sz + z]));
  }
  sofa(rbox(0.34, 0.86, 0.86, 0.16), "#FFBB66", [0.0, 1.5, -1.55], [0.1, 0.15, 0.3]);
  sofa(rbox(0.34, 0.8, 0.8, 0.16), "#FF8874", [0.05, 1.45, 1.6], [-0.12, -0.2, 0.28]);

  // Tuft buttons and a plaid runner folded over the near arm.
  for (const z of [-1.42, 0, 1.42])
    for (const d of [-0.32, 0.32]) plain.push(part(new THREE.SphereGeometry(0.067, 7, 4), "#207778", [sx - 0.08, y0 + 1.48, sz + z + d]));
  sofa(rbox(1.15, 0.085, 0.81, 0.04), "#FFEAC8", [0.19, 1.29, 2.4]);
  sofa(rbox(1.15, 0.76, 0.07, 0.03), "#FFEAC8", [0.19, 0.93, 2.79]);
  for (let i = 0; i < 6; i++) {
    const a = i * 0.18 - 0.26;
    for (const [g, p] of [
      [box(0.06, 0.01, 0.81), [a, 1.337, 2.4]],
      [box(0.06, 0.76, 0.01), [a, 0.93, 2.83]],
      [box(1.15, 0.06, 0.01), [0.19, 0.6 + i * 0.13, 2.831]],
      [box(1.15, 0.01, 0.06), [0.19, 1.338, 2.08 + i * 0.13]],
    ] as const)
      plain.push(part(g, i % 2 ? "#F9B479" : "#D67A61", [sx + p[0], y0 + p[1], sz + p[2]]));
  }
  // Palm beyond the far arm.
  outlined.push(part(new THREE.CylinderGeometry(0.32, 0.23, 0.52, 12), "#DE834D", [-5.94, 0.51, -1.47]));
  for (let i = 0; i < 9; i++) {
    const a = i * 2.4;
    plain.push(
      part(
        new THREE.SphereGeometry(1, 7, 4).scale(0.15, 0.53, 0.15),
        i % 2 ? "#538747" : "#86C957",
        [-5.94 + 0.23 * Math.sin(a), 1.11, -1.47 + 0.23 * Math.cos(a)],
        [0.7 * Math.cos(a), 0, -0.7 * Math.sin(a)],
      ),
    );
  }
  // Chair-local axes match the couch: +X faces the plaza, +Z faces the camera.
  const BX = -4.6,
    BZ = -3.1;
  const chair = (g: THREE.BufferGeometry, c: string, x: number, y: number, z: number, tilt = 0) =>
    outlined.push(part(g, c, [BX + x, y0 + y, BZ + z], [0, 0, tilt]));
  const leather = "#8E4734";
  chair(rbox(1.56, 0.6, 1.62, 0.16), leather, 0, 0.36, 0);
  chair(rbox(1.34, 0.32, 1.2, 0.14), "#C26E48", 0.12, 0.78, 0);
  for (const side of [-1, 1]) {
    for (const x of [-0.57, 0.57]) chair(box(0.18, 0.18, 0.18), "#3E2736", x, 0.09, 0.61 * side);
    chair(rbox(1.62, 0.92, 0.36, 0.16), leather, -0.02, 0.64, 0.78 * side);
    chair(rbox(1.46, 0.22, 0.38, 0.1), "#AD5B3E", 0.02, 1.1, 0.78 * side);
    chair(new THREE.SphereGeometry(0.059, 8, 5), "#5E2C22", -0.354, 1.82, 0.27 * side);
    chair(box(0.62, 0.08, 0.08), "#412B3B", 0.85, 0.35, 0.4 * side, 0.38);
  }
  chair(rbox(0.5, 1.56, 1.54, 0.2), leather, -0.64, 1.22, 0, 0.2);
  chair(rbox(0.38, 0.64, 1.2, 0.15), "#B86442", -0.42, 1.18, 0, 0.2);
  chair(rbox(0.42, 0.56, 1.24, 0.16), "#C7734C", -0.56, 1.8, 0, 0.2);
  chair(rbox(0.84, 0.24, 1.18, 0.1), "#C26E48", 1.16, 0.5, 0, -0.14);
  chair(box(0.08, 0.08, 0.84), "#412B3B", 0.86, 0.34, 0);
  chair(box(0.1, 0.44, 0.08), "#E8A64A", 0.24, 0.6, 0.99, -0.58);
  chair(new THREE.SphereGeometry(0.11, 8, 5), "#432B3A", 0.38, 0.78, 0.99);

  // --- Coffee table.
  const tx = TABLE_X;
  const tz = TABLE_Z;
  const table = (g: THREE.BufferGeometry) => {
    outlined.push(g);
    crisp.push(g);
  };
  table(part(rbox(1.7, 0.2, 2.5, 0.06, 1), "#E3A456", [tx, y0 + 0.95, tz]));
  for (const [x, z] of [
    [0.65, 1.05],
    [0.65, -1.05],
    [-0.65, 1.05],
    [-0.65, -1.05],
  ] as const) {
    table(part(box(0.18, 0.85, 0.18), OAK_DARK, [tx + x, y0 + 0.43, tz + z]));
  }
  outlined.push(part(rbox(0.75, 0.07, 0.95, 0.03), TOY_RAMPS.lavender[300], [tx + 0.05, y0 + 1.09, tz - 0.1], [0, 0.25, 0]));

  return { body: merge([...outlined, ...plain]), hull: hullGeometry(merge(outlined)), creases: new THREE.EdgesGeometry(merge(crisp), 40) };
}

/**
 * The island base that stays up through every act: ground chunk, deck slab, posts, fairy lights, 2026 bunting.
 *
 * The 2026 bunting hangs on its own cable in front of the left fairy-light run (toward the camera, a touch
 * higher), so no glowing bulb ever pokes through a pennant; the right run is fairy lights only, end to end
 * (DER-16: no lone pennant at the end of the string).
 */
export function buildIsland(deck: DeckLayout = BASE_DECK): IslandBuild {
  const { island: I, plane } = deck;
  const W = I.x1 - I.x0;
  const D = I.z1 - I.z0;
  const CX = plane.cx;
  const CZ = plane.cz;
  const outlined: THREE.BufferGeometry[] = [];
  const plain: THREE.BufferGeometry[] = [];
  /** Furniture + posts: these also get architectural crease lines (never the organic grass/soil). */
  const crisp: THREE.BufferGeometry[] = [];

  // --- Ground chunk: soil, grass skirt, scallops.
  outlined.push(part(rbox(W - 0.4, 1.15, D - 0.4, 0.2, 1), SOIL, [CX, -1.42, CZ]));
  outlined.push(part(rbox(W, 0.8, D, 0.16, 1), GRASS, [CX, -0.4, CZ]));
  // Scalloped grass skirt hanging over the soil (front faces only: the back never shows). Bigger tiers widen
  // each scallop and its spacing by the deck scale instead of adding more (the same triangle bill on every tier,
  // D-28), and the right run still starts with its back edge at `RIGHT_SKIRT.zBack`.
  const k = deck.scale;
  const scallop = new THREE.SphereGeometry(SCALLOP_R, 7, 3, 0, Math.PI * 2, 0, Math.PI / 2);
  scallop.rotateX(Math.PI);
  scallop.scale(k, 0.75, 0.5);
  const drip = (x: number, z: number, faceX: boolean) =>
    outlined.push(part(scallop.clone(), GRASS_DARK, [x, SCALLOP_TOP, z], [0, faceX ? Math.PI / 2 : 0, 0]));
  for (let s = RIGHT_SKIRT.zBack + SCALLOP_R * k; s <= I.z1 - 0.4; s += 0.9 * k) drip(I.x1 - SCALLOP_INSET, s, true);
  for (let s = I.x0 + 0.5; s <= I.x1 - 0.4; s += 0.9 * k) drip(s, I.z1 - 0.04, false);
  const rock = new THREE.SphereGeometry(0.42, 6, 4);
  rock.scale(k, 0.7, 0.6);
  for (let s = I.z0 + 1.2; s <= I.z1 - 0.8; s += 2.1 * k) {
    plain.push(part(rock.clone(), SOIL_DARK, [I.x1 - 0.32, -2.0 - (Math.abs(s) % 0.25), s], [0, Math.PI / 2, 0]));
  }
  for (let s = I.x0 + 1.2; s <= I.x1 - 0.8; s += 2.1 * k) {
    plain.push(part(rock.clone(), SOIL_DARK, [s + 0.4, -2.0 - (Math.abs(s * 1.3) % 0.25), I.z1 - 0.32]));
  }
  // Grass lip bumps around the deck (spaced so the bigger tiers keep the same triangle bill).
  const bump = new THREE.SphereGeometry(0.34, 6, 2, 0, Math.PI * 2, 0, Math.PI / 2);
  bump.scale(1, 0.55, 1);
  const bumpStep = 0.64 * deck.scale;
  for (let s = I.x0 + 0.3; s <= I.x1 - 0.2; s += bumpStep) {
    plain.push(part(bump.clone(), GRASS, [s, -0.02, I.z1 - 0.28]));
    plain.push(part(bump.clone(), GRASS, [s, -0.02, I.z0 + 0.28]));
  }
  for (let s = I.z0 + 0.3; s <= I.z1 - 0.2; s += bumpStep) {
    plain.push(part(bump.clone(), GRASS, [I.x1 - 0.28, -0.02, s]));
    plain.push(part(bump.clone(), GRASS, [I.x0 + 0.28, -0.02, s]));
  }

  // --- Deck slab (the plank art is a separate textured plane on top).
  outlined.push(part(box(plane.w, DECK_TOP + 0.05, plane.d), OAK_DARK, [CX, (DECK_TOP - 0.05) / 2, CZ]));

  // --- Posts, strings, bulbs.
  const table = (g: THREE.BufferGeometry) => {
    outlined.push(g);
    crisp.push(g);
  };
  const posts = deck.posts.map(([x, z]) => new THREE.Vector3(x, 0, z));
  for (const p of posts) {
    table(part(box(0.38, POST_TOP, 0.38), OAK, [p.x, POST_TOP / 2, p.z]));
    table(part(box(0.52, 0.18, 0.52), OAK_DARK, [p.x, POST_TOP + 0.05, p.z]));
  }
  /** A cable anchor on a post: `dy` below the cap, nudged `dx` / `dz` off the post's centre. */
  const top = (p: THREE.Vector3, dy = 0, dx = 0, dz = 0) => new THREE.Vector3(p.x + dx, POST_TOP - 0.25 + dy, p.z + dz);
  // Left run (along z): the bunting cable rides the posts' camera-facing (+x) side, the fairy lights the far side.
  const BUNTING_OUT = 0.34;
  const LIGHTS_IN = -0.17;
  const buntingCable = catenary(top(posts[0]!, 0.15, BUNTING_OUT), top(posts[1]!, 0.15, BUNTING_OUT), 0.85);
  const rightCable = catenary(top(posts[1]!), top(posts[2]!), 1.0);
  const leftLights = catenary(top(posts[0]!, -0.75, LIGHTS_IN), top(posts[1]!, -0.75, LIGHTS_IN), 1.05);
  const strings = [
    { pts: buntingCable, bulbs: 0 },
    { pts: rightCable, bulbs: 8 },
    { pts: leftLights, bulbs: 7 },
  ];
  const glowPts: number[] = [];
  const bulb = new THREE.SphereGeometry(0.17, 6, 4);
  bulb.scale(1, 1.25, 1);
  const socket = new THREE.CylinderGeometry(0.08, 0.08, 0.14, 6, 1, true);
  for (const s of strings) {
    const curve = new THREE.CatmullRomCurve3(s.pts);
    plain.push(part(new THREE.TubeGeometry(curve, 24, 0.045, 4, false), INK, [0, 0, 0]));
    for (let i = 1; i <= s.bulbs; i++) {
      const p = curve.getPoint(i / (s.bulbs + 1));
      plain.push(part(socket.clone(), INK, [p.x, p.y - 0.1, p.z]));
      outlined.push(part(bulb.clone(), BULB, [p.x, p.y - 0.33, p.z], [0, 0, 0], 2));
      glowPts.push(p.x, p.y - 0.33, p.z);
    }
  }

  // --- Bunting pennants: 2 0 2 6 on the left run. Each pennant's top edge is
  // tilted along its cable's slope so both top corners sit on the cable (no floating corner, no gap).
  const flagW = 1.2;
  const flagH = flagW * 1.3;
  const flags: THREE.BufferGeometry[] = [];
  const addFlag = (curve: THREE.CatmullRomCurve3, t: number, cell: number) => {
    const p = curve.getPoint(t);
    const tan = curve.getTangent(t);
    const run = -tan.z;
    const slope = Math.atan2(tan.y, Math.abs(run) > 1e-6 ? run : 1e-6);
    const g = new THREE.PlaneGeometry(flagW, flagH);
    g.translate(0, -flagH / 2 + 0.05, 0);
    g.rotateZ(slope);
    const uv = g.getAttribute("uv") as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, (cell + uv.getX(i)) / BUNTING_CELLS);
    g.rotateY(Math.PI / 2);
    g.translate(p.x, p.y, p.z);
    flags.push(g);
  };
  const left = new THREE.CatmullRomCurve3(buntingCable);
  [0.22, 0.41, 0.6, 0.79].forEach((t, i) => addFlag(left, t, i));

  const body = merge([...outlined, ...plain]);
  const hull = hullGeometry(merge(outlined));
  const creases = new THREE.EdgesGeometry(merge(crisp), 40);
  const bunting = merge(flags);
  const glow = new THREE.BufferGeometry();
  glow.setAttribute("position", new THREE.Float32BufferAttribute(glowPts, 3));
  return { body, hull, creases, bunting, glow };
}

/**
 * The island base, up through every stage set, sized to `deck`'s tier. With `room` (the default) it also
 * carries the lobby living room (`LobbyRoom`); act sets paint their own deck floor and furniture on top instead.
 */
export function Island({ position, room = true, deck = BASE_DECK }: { position: THREE.Vector3; room?: boolean; deck?: DeckLayout }) {
  const built = useMemo(() => buildIsland(deck), [deck]);
  const mats = useMemo(() => {
    const bunting = toTexture(paintBunting());
    const glowCell = fxAtlas().cells.glow;
    const glowTex = fxAtlas().texture.clone();
    glowTex.offset.set(glowCell.uv[0], glowCell.uv[1]);
    glowTex.repeat.set(glowCell.uv[2] - glowCell.uv[0], glowCell.uv[3] - glowCell.uv[1]);
    glowTex.needsUpdate = true;
    return {
      toon: makeToonMaterial(),
      ink: makeOutlineMaterial(2.4),
      crease: new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.55 }),
      bunting: new THREE.MeshBasicMaterial({ map: bunting, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide }),
      glow: new THREE.PointsMaterial({
        map: glowTex,
        size: 30,
        opacity: 0.8,
        sizeAttenuation: false,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    };
  }, []);
  useEffect(
    () => () => {
      for (const m of Object.values(mats)) {
        (m as THREE.MeshBasicMaterial).map?.dispose();
        m.dispose();
      }
    },
    [mats],
  );
  useEffect(
    () => () => {
      for (const g of Object.values(built)) g.dispose();
    },
    [built],
  );

  return (
    <group position={position}>
      <mesh geometry={built.body} material={mats.toon} />
      <mesh geometry={built.hull} material={mats.ink} />
      <lineSegments geometry={built.creases} material={mats.crease} />
      <mesh geometry={built.bunting} material={mats.bunting} />
      <points geometry={built.glow} material={mats.glow} />
      {room && <LobbyRoom deck={deck} />}
    </group>
  );
}

/** Deck plane geometry args and centre of the base tier (every set floor uses its own tier's `deck.plane`). */
export const DECK_PLANE = BASE_DECK.plane;

/** The lobby set: honey-oak planks, lavender rug, coral sofa and coffee table (5 draw calls). */
function terrace({ island: I, bounds: B }: DeckLayout) {
  const pieces: THREE.BufferGeometry[] = [],
    lights: number[] = [];
  const brass = "#E7A648",
    oak = "#914E35";
  function add(g: THREE.BufferGeometry, c: string, x: number, y: number, z: number, glow = 1) {
    pieces.push(part(g, c, [x, y, z], undefined, glow));
  }
  // Alternate warm sandstone and deeper facets on the two camera-facing cliffs.
  for (const front of [true, false]) {
    const start = front ? I.x0 : I.z0,
      end = front ? I.x1 : I.z1;
    for (let i = 0; i < 10; i++) {
      const t = start + ((i + 0.5) * (end - start)) / 10;
      const x = front ? t : I.x1 - 0.52,
        z = front ? I.z1 - 0.52 : t;
      const thick = (end - start) / 9;
      for (let j = 0; j < 2; j++) {
        const inset = j * 0.72;
        add(
          rbox(front ? thick : 1.6, 1.36, front ? 1.6 : thick, 0.32),
          j ? (i % 2 ? "#7C4840" : "#905641") : i % 2 ? "#BB8055" : "#AB7251",
          x - (front ? 0 : inset),
          -1.45 - j * 1.04 + 0.16 * Math.sin(i * 4),
          z - (front ? inset : 0),
        );
      }
      if (i === 2 || i === 7) {
        const a = x + (front ? 0 : 0.76),
          b = z + (front ? 0.76 : 0);
        add(new THREE.CylinderGeometry(0.035, 0.035, 1.56, 6), brass, a, -2.45, b);
        add(new THREE.CylinderGeometry(0.21, 0.17, 0.49, 6), "#FFBD56", a, -3.34, b, 2.6);
        for (const y of [-3.05, -3.62]) add(new THREE.CylinderGeometry(0.13, 0.32, 0.15, 6), brass, a, y, b);
        lights.push(a, -3.34, b);
      } else {
        for (let v = 0; v < 6 + (i % 4); v++) {
          const shift = 0.16 * Math.sin(v * 0.7 + i);
          const a = x + (front ? shift : 0.88),
            b = z + (front ? 0.88 : shift);
          add(new THREE.OctahedronGeometry(0.21).scale(1, 1.45, 1), v % 2 ? "#24835D" : "#63B748", a, -0.48 - v * 0.24, b);
        }
      }
    }
  }
  for (const x of [B.x0, B.x1])
    for (const z of [B.z0, B.z1]) {
      add(rbox(0.76, 0.36, 0.76, 0.1), brass, x, 0.1, z);
      for (const d of [-0.21, 0.21]) add(new THREE.SphereGeometry(0.065, 6, 4), "#FFE69B", x + d, 0.29, z + d);
    }
  for (const z of [B.z0 + 2, B.z1 - 1]) {
    add(rbox(1.38, 0.78, 3.96, 0.19), oak, B.x0 - 0.55, -0.18, z);
    add(rbox(1.46, 0.33, 4, 0.14), "#6EA741", B.x0 - 0.55, 0.27, z);
    for (let i = 0; i < 12; i++) {
      const a = B.x0 - 0.46 + 0.31 * Math.sin(i * 2),
        b = z - 1.72 + i * 0.3;
      for (let n = 0; n < 5; n++)
        add(
          new THREE.OctahedronGeometry(0.088),
          ["#FFF3CB", "#F57378", "#FEB029"][i % 3]!,
          a + 0.107 * Math.sin(n * 1.257),
          0.55,
          b + 0.107 * Math.cos(n * 1.257),
        );
      add(new THREE.OctahedronGeometry(0.088), brass, a, 0.62, b);
    }
  }
  for (const left of [true, false]) {
    for (let i = 0; i <= 10; i++) add(box(0.16, 1.38, 0.16), oak, B.x0 - 0.25 + (left ? 0 : i * 0.5), 0.84, B.z0 - 0.24 + (left ? i * 0.5 : 0));
    add(box(left ? 0.31 : 5.4, 0.21, left ? 5.4 : 0.31), "#B7713D", B.x0 - 0.25 + (left ? 0 : 2.5), 1.56, B.z0 - 0.24 + (left ? 2.5 : 0));
  }
  lights.push(JUMP_PAD.x, 0.55, JUMP_PAD.z, 0.8, 0.42, -3.7);
  for (let i = 0; i < 24; i++) lights.push(-1.6 + 1.29 * Math.cos((i * Math.PI) / 12), 0.31, 6.9 + 1.29 * Math.sin((i * Math.PI) / 12));
  const halos = new THREE.BufferGeometry();
  halos.setAttribute("position", new THREE.Float32BufferAttribute(lights, 3));
  return { cliff: merge(pieces), halos };
}

export function LobbyRoom({ deck = BASE_DECK }: { deck?: DeckLayout }) {
  const built = useMemo(buildLobbyRoom, []);
  const mats = useMemo(
    () => ({
      toon: makeToonMaterial(),
      ink: makeOutlineMaterial(2.4),
      crease: new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.55 }),
      deck: new THREE.MeshBasicMaterial({ map: toTexture(paintDeck()) }),
      rug: new THREE.MeshBasicMaterial({ map: toTexture(paintRug()), alphaTest: 0.5, alphaToCoverage: true }),
    }),
    [],
  );
  useEffect(
    () => () => {
      for (const m of Object.values(mats)) {
        (m as THREE.MeshBasicMaterial).map?.dispose();
        m.dispose();
      }
      for (const g of Object.values(built)) g.dispose();
    },
    [mats, built],
  );
  const { plane, room } = deck;
 const edge = useMemo(() => terrace(deck), [deck]);
 useEffect(
   () => () => {
     edge.cliff.dispose();
     edge.halos.dispose();
   },
   [edge],
 );
  return (
    <group>
      <mesh geometry={edge.cliff} material={mats.toon} />
      <points geometry={edge.halos}>
        <shaderMaterial
          transparent
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          vertexShader={`void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_PointSize=50.;}`}
          fragmentShader={`void main(){float a=max(0.,1.-2.*length(gl_PointCoord-.5));gl_FragColor=vec4(1.,.63,.19,a*a*.57);}`}
        />
      </points>
      <mesh receiveShadow position={[plane.cx, DECK_TOP + 0.016, plane.cz]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[plane.w, plane.d]} />
        <shadowMaterial color="#381939" opacity={0.33} transparent depthWrite={false} />
      </mesh>
      <group position={[room[0], 0, room[1]]}>
        <mesh castShadow geometry={built.body} material={mats.toon} />
        <mesh geometry={built.hull} material={mats.ink} />
        <lineSegments geometry={built.creases} material={mats.crease} />
        <mesh material={mats.rug} position={[TABLE_X + 0.1, DECK_TOP + 0.012, TABLE_Z]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[3.5, 4.5]} />
        </mesh>
      </group>
      <mesh material={mats.deck} position={[plane.cx, DECK_TOP + 0.002, plane.cz]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[plane.w, plane.d]} />
      </mesh>
    </group>
  );
}
