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

type Cuboid = readonly [number, number, number, number, number, number];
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

function makeDeck(scale: number): DeckLayout {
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
  return {
    scale,
    island,
    bounds,
    plane: { w: bounds.x1 - bounds.x0, d: bounds.z1 - bounds.z0, cx, cz },
    posts,
    postFootprints,
    baseColliders: [[cx, DECK_TOP - 1.2, cz, w / 2, 1.2, d / 2], ...posts.map(([x, z]) => [x, POST_TOP / 2, z, 0.19, POST_TOP / 2, 0.19] as const)],
    furniture: [...LOBBY_FURNITURE, ...postFootprints],
  };
}

const decks = new Map<number, DeckLayout>();

/** The deck at `scale` (one shared instance per tier, so memoized consumers stay stable). */
export function deckLayout(scale = 1): DeckLayout {
  let deck = decks.get(scale);
  if (!deck) {
    deck = makeDeck(scale);
    decks.set(scale, deck);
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

/** A collider with its own grip. A `slick` one combines friction by Min, so nothing touching it clings to it. */
export interface GripBox {
  readonly box: Cuboid;
  readonly friction: number;
  readonly slick: boolean;
}

/** Grip of the deck and of a furniture top: chibis and props stop and stand there. */
export const FURNITURE_GRIP = 0.8;

/** Thickness of a furniture top's grippy skin. */
const GRIP_SKIN = 0.04;
/** How far the skin stands proud of the block's top: whatever rests there touches only the skin, at full grip. */
const GRIP_PROUD = 0.01;
/** How far the skin stays in from every side, so a body pressed against a side never touches it. */
const GRIP_INSET = 0.06;

/**
 * Furniture with slick sides and a grippy top (issue #63). Each block is frictionless (Min combine) under a thin
 * grippy skin that caps its top, inset from every side. Standing, landing and props resting on top grip as
 * before. A side never grips: a chibi steering into one slides along it and can jump up it. With grippy sides, a
 * chibi that a toot knocked behind the sofa was pinned to the back rest whatever the player pressed.
 */
export function slickSided(boxes: readonly Cuboid[]): GripBox[] {
  return boxes.flatMap(([x, y, z, hx, hy, hz]): GripBox[] => [
    { box: [x, y, z, hx, hy, hz], friction: 0, slick: true },
    {
      box: [x, y + hy + GRIP_PROUD - GRIP_SKIN / 2, z, hx - GRIP_INSET, GRIP_SKIN / 2, hz - GRIP_INSET],
      friction: FURNITURE_GRIP,
      slick: false,
    },
  ]);
}

/** The lobby furniture as Rapier builds it (`IslandBody`, and the Rapier tests). */
export const LOBBY_FURNITURE_BODIES: readonly GripBox[] = slickSided(LOBBY_COLLIDERS);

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
const SOFA = "#F26A5C";
const SOFA_LIGHT = "#F7806F";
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
  sofa(rbox(0.34, 0.86, 0.86, 0.16), TOY_RAMPS.lavender[300], [0.0, 1.5, -1.55], [0.1, 0.15, 0.3]);
  sofa(rbox(0.34, 0.8, 0.8, 0.16), TOY_RAMPS.lavender[300], [0.05, 1.45, 1.6], [-0.12, -0.2, 0.28]);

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
 * higher), so no glowing bulb ever pokes through a pennant; the right run's sky pennant hangs in a gap left in
 * its bulbs, tilted along the cable so its top edge sits on it.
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
  /** The right run's sky pennant: where it hangs, and the bulbs left out on either side of it. */
  const SKY_FLAG_T = 0.82;
  const strings = [
    { pts: buntingCable, bulbs: 0, skip: (_t: number) => false },
    { pts: rightCable, bulbs: 8, skip: (t: number) => Math.abs(t - SKY_FLAG_T) < 0.11 },
    { pts: leftLights, bulbs: 7, skip: (_t: number) => false },
  ];
  const glowPts: number[] = [];
  const bulb = new THREE.SphereGeometry(0.17, 6, 4);
  bulb.scale(1, 1.25, 1);
  const socket = new THREE.CylinderGeometry(0.08, 0.08, 0.14, 6, 1, true);
  for (const s of strings) {
    const curve = new THREE.CatmullRomCurve3(s.pts);
    plain.push(part(new THREE.TubeGeometry(curve, 24, 0.045, 4, false), INK, [0, 0, 0]));
    for (let i = 1; i <= s.bulbs; i++) {
      const t = i / (s.bulbs + 1);
      if (s.skip(t)) continue;
      const p = curve.getPoint(t);
      plain.push(part(socket.clone(), INK, [p.x, p.y - 0.1, p.z]));
      outlined.push(part(bulb.clone(), BULB, [p.x, p.y - 0.33, p.z], [0, 0, 0], 2));
      glowPts.push(p.x, p.y - 0.33, p.z);
    }
  }

  // --- Bunting pennants: 2 0 2 6 on the left run, one sky flag on the right run. Each pennant's top edge is
  // tilted along its cable's slope so both top corners sit on the cable (no floating corner, no gap).
  const flagW = 1.2;
  const flagH = flagW * 1.3;
  const flags: THREE.BufferGeometry[] = [];
  const addFlag = (curve: THREE.CatmullRomCurve3, t: number, cell: number, normalAxis: "x" | "z") => {
    const p = curve.getPoint(t);
    const tan = curve.getTangent(t);
    const run = normalAxis === "x" ? -tan.z : tan.x;
    const slope = Math.atan2(tan.y, Math.abs(run) > 1e-6 ? run : 1e-6);
    const g = new THREE.PlaneGeometry(flagW, flagH);
    g.translate(0, -flagH / 2 + 0.05, 0);
    g.rotateZ(slope);
    const uv = g.getAttribute("uv") as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, (cell + uv.getX(i)) / BUNTING_CELLS);
    if (normalAxis === "x") g.rotateY(Math.PI / 2);
    g.translate(p.x, p.y, p.z);
    flags.push(g);
  };
  const left = new THREE.CatmullRomCurve3(buntingCable);
  [0.22, 0.41, 0.6, 0.79].forEach((t, i) => addFlag(left, t, i, "x"));
  const right = new THREE.CatmullRomCurve3(rightCable);
  addFlag(right, SKY_FLAG_T, 4, "z");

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
  const { plane } = deck;
  return (
    <group>
      <mesh geometry={built.body} material={mats.toon} />
      <mesh geometry={built.hull} material={mats.ink} />
      <lineSegments geometry={built.creases} material={mats.crease} />
      <mesh material={mats.deck} position={[plane.cx, DECK_TOP + 0.002, plane.cz]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[plane.w, plane.d]} />
      </mesh>
      <mesh material={mats.rug} position={[TABLE_X + 0.1, DECK_TOP + 0.012, TABLE_Z]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[3.5, 4.5]} />
      </mesh>
    </group>
  );
}
