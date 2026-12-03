/**
 * The cozy living-room island: grass-skirted soil chunk, a roomy 11.6 × 12.6 honey-oak deck, coral sofa,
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

/**
 * Island footprint (island-local): roomier than a square, growing toward the open lower-left of the TV frame
 * (+Z and −X). The back-right corner faces the QR slab and carries the jump pad.
 */
export const ISLAND = { x0: -6.8, x1: 5.8, z0: -5.8, z1: 7.8 } as const;
/** Grass lip between the island rim and the plank deck. */
const LIP = 0.5;
/** Walkable plank deck (island-local). */
export const DECK_BOUNDS = { x0: ISLAND.x0 + LIP, x1: ISLAND.x1 - LIP, z0: ISLAND.z0 + LIP, z1: ISLAND.z1 - LIP } as const;
const CX = (ISLAND.x0 + ISLAND.x1) / 2;
const CZ = (ISLAND.z0 + ISLAND.z1) / 2;
const W = ISLAND.x1 - ISLAND.x0;
const D = ISLAND.z1 - ISLAND.z0;
const DECK_W = DECK_BOUNDS.x1 - DECK_BOUNDS.x0;
const DECK_D = DECK_BOUNDS.z1 - DECK_BOUNDS.z0;
/** Deck centre (island-local x, z). */
export const DECK_CENTER: readonly [number, number] = [CX, CZ];

/** True when (x, z) is on the plank deck with at least `margin` to spare from every edge. */
export function onDeck(x: number, z: number, margin = 0): boolean {
  return x >= DECK_BOUNDS.x0 + margin && x <= DECK_BOUNDS.x1 - margin && z >= DECK_BOUNDS.z0 + margin && z <= DECK_BOUNDS.z1 - margin;
}

const POST_TOP = 4.7;

// Furniture layout (island-local), shared by the art and the colliders: the living room sits on the
// left half so the right and front of the deck stay open for running, kicking and chaos.
const SOFA_X = -4.4;
const SOFA_Z = 1.5;
const TABLE_X = -1.75;
const TABLE_Z = 1.85;
/**
 * Bunting posts stand on the outer grass lip, flush with the island rim: the 0.06 sliver behind each one is
 * far narrower than a chibi, so nobody can get wedged back there. The third post sits mid back-lip, well
 * clear of the jump pad and the slab hop-off corner.
 */
const POSTS: ReadonlyArray<readonly [number, number]> = [
  [ISLAND.x0 + 0.25, ISLAND.z1 - 0.25],
  [ISLAND.x0 + 0.25, ISLAND.z0 + 0.25],
  [0.4, ISLAND.z0 + 0.25],
];

/** The bouncy jump pad (island-local centre and radius) on the deck's back-right corner, facing the QR slab. */
export const JUMP_PAD = { x: DECK_BOUNDS.x1 - 1.25, z: DECK_BOUNDS.z0 + 1.25, r: 0.9, height: 0.2 } as const;

/** Footprints (x, z, halfX, halfZ) of the furniture a respawn or spawn must not land inside. */
export const FURNITURE: ReadonlyArray<readonly [number, number, number, number]> = [
  [SOFA_X - 0.1, SOFA_Z, 1.1, 2.7],
  [TABLE_X, TABLE_Z, 0.85, 1.25],
  ...POSTS.map(([x, z]) => [x, z, 0.3, 0.3] as const),
];

/** True when (x, z) is clear of every furniture footprint by at least `margin`. */
export function clearOfFurniture(x: number, z: number, margin = 0): boolean {
  return FURNITURE.every(([fx, fz, hx, hz]) => Math.abs(x - fx) > hx + margin || Math.abs(z - fz) > hz + margin);
}

/** Post footprints: every stage set keeps spawns clear of them too. */
export const POST_FOOTPRINTS: ReadonlyArray<readonly [number, number, number, number]> = POSTS.map(([x, z]) => [x, z, 0.3, 0.3] as const);

type Cuboid = readonly [number, number, number, number, number, number];

/** Colliders that stay up in every stage set: the island chunk (its top is the deck) and the bunting posts. */
export const BASE_COLLIDERS: readonly Cuboid[] = [
  [CX, DECK_TOP - 1.2, CZ, W / 2, 1.2, D / 2],
  ...POSTS.map(([x, z]) => [x, POST_TOP / 2, z, 0.19, POST_TOP / 2, 0.19] as const),
];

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

/** Cuboid colliders (island-local) of the lobby island: [centerX, centerY, centerZ, halfX, halfY, halfZ]. */
export const ISLAND_COLLIDERS: readonly Cuboid[] = [...BASE_COLLIDERS, ...LOBBY_COLLIDERS];

const GRASS = "#4CC765";
const GRASS_DARK = "#3DB458";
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

/** The island base that stays up through every act: ground chunk, deck slab, posts, fairy lights, 2026 bunting. */
export function buildIsland(): IslandBuild {
  const outlined: THREE.BufferGeometry[] = [];
  const plain: THREE.BufferGeometry[] = [];
  /** Furniture + posts: these also get architectural crease lines (never the organic grass/soil). */
  const crisp: THREE.BufferGeometry[] = [];

  // --- Ground chunk: soil, grass skirt, scallops.
  outlined.push(part(rbox(W - 0.4, 1.15, D - 0.4, 0.2, 1), SOIL, [CX, -1.42, CZ]));
  outlined.push(part(rbox(W, 0.8, D, 0.16, 1), GRASS, [CX, -0.4, CZ]));
  // Scalloped grass skirt hanging over the soil (front faces only: the back never shows).
  const scallop = new THREE.SphereGeometry(0.44, 7, 3, 0, Math.PI * 2, 0, Math.PI / 2);
  scallop.rotateX(Math.PI);
  scallop.scale(1, 0.75, 0.5);
  const drip = (x: number, z: number, faceX: boolean) =>
    outlined.push(part(scallop.clone(), GRASS_DARK, [x, -0.78, z], [0, faceX ? Math.PI / 2 : 0, 0]));
  for (let s = ISLAND.z0 + 0.5; s <= ISLAND.z1 - 0.4; s += 0.9) drip(ISLAND.x1 - 0.04, s, true);
  for (let s = ISLAND.x0 + 0.5; s <= ISLAND.x1 - 0.4; s += 0.9) drip(s, ISLAND.z1 - 0.04, false);
  const rock = new THREE.SphereGeometry(0.42, 6, 4);
  rock.scale(1, 0.7, 0.6);
  for (let s = ISLAND.z0 + 1.2; s <= ISLAND.z1 - 0.8; s += 2.1) {
    plain.push(part(rock.clone(), SOIL_DARK, [ISLAND.x1 - 0.32, -2.0 - (Math.abs(s) % 0.25), s], [0, Math.PI / 2, 0]));
  }
  for (let s = ISLAND.x0 + 1.2; s <= ISLAND.x1 - 0.8; s += 2.1) {
    plain.push(part(rock.clone(), SOIL_DARK, [s + 0.4, -2.0 - (Math.abs(s * 1.3) % 0.25), ISLAND.z1 - 0.32]));
  }
  // Grass lip bumps around the deck.
  const bump = new THREE.SphereGeometry(0.34, 6, 2, 0, Math.PI * 2, 0, Math.PI / 2);
  bump.scale(1, 0.55, 1);
  for (let s = ISLAND.x0 + 0.3; s <= ISLAND.x1 - 0.2; s += 0.64) {
    plain.push(part(bump.clone(), GRASS, [s, -0.02, ISLAND.z1 - 0.28]));
    plain.push(part(bump.clone(), GRASS, [s, -0.02, ISLAND.z0 + 0.28]));
  }
  for (let s = ISLAND.z0 + 0.3; s <= ISLAND.z1 - 0.2; s += 0.64) {
    plain.push(part(bump.clone(), GRASS, [ISLAND.x1 - 0.28, -0.02, s]));
    plain.push(part(bump.clone(), GRASS, [ISLAND.x0 + 0.28, -0.02, s]));
  }

  // --- Deck slab (the plank art is a separate textured plane on top).
  outlined.push(part(box(DECK_W, DECK_TOP + 0.05, DECK_D), OAK_DARK, [CX, (DECK_TOP - 0.05) / 2, CZ]));

  // --- Posts, strings, bulbs.
  const table = (g: THREE.BufferGeometry) => {
    outlined.push(g);
    crisp.push(g);
  };
  const posts = POSTS.map(([x, z]) => new THREE.Vector3(x, 0, z));
  for (const p of posts) {
    table(part(box(0.38, POST_TOP, 0.38), OAK, [p.x, POST_TOP / 2, p.z]));
    table(part(box(0.52, 0.18, 0.52), OAK_DARK, [p.x, POST_TOP + 0.05, p.z]));
  }
  const top = (p: THREE.Vector3, dy = 0) => new THREE.Vector3(p.x, POST_TOP - 0.25 + dy, p.z);
  const strings = [
    { pts: catenary(top(posts[0]!), top(posts[1]!), 0.85), bulbs: 0 },
    { pts: catenary(top(posts[1]!), top(posts[2]!), 1.0), bulbs: 7 },
    { pts: catenary(top(posts[0]!, -0.75), top(posts[1]!, -0.75), 1.05), bulbs: 7 },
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

  // --- Bunting pennants: 2 0 2 6 on the left run, one sky flag on the right run.
  const flagW = 1.2;
  const flagH = flagW * 1.3;
  const flags: THREE.BufferGeometry[] = [];
  const addFlag = (curve: THREE.CatmullRomCurve3, t: number, cell: number, normalAxis: "x" | "z") => {
    const p = curve.getPoint(t);
    const g = new THREE.PlaneGeometry(flagW, flagH);
    g.translate(0, -flagH / 2 + 0.04, 0);
    const uv = g.getAttribute("uv") as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, (cell + uv.getX(i)) / BUNTING_CELLS);
    if (normalAxis === "x") g.rotateY(Math.PI / 2);
    g.translate(p.x, p.y, p.z);
    flags.push(g);
  };
  const left = new THREE.CatmullRomCurve3(strings[0]!.pts);
  [0.22, 0.41, 0.6, 0.79].forEach((t, i) => addFlag(left, t, i, "x"));
  const right = new THREE.CatmullRomCurve3(strings[1]!.pts);
  addFlag(right, 0.88, 4, "z");

  const body = merge([...outlined, ...plain]);
  const hull = hullGeometry(merge(outlined));
  const creases = new THREE.EdgesGeometry(merge(crisp), 40);
  const bunting = merge(flags);
  const glow = new THREE.BufferGeometry();
  glow.setAttribute("position", new THREE.Float32BufferAttribute(glowPts, 3));
  return { body, hull, creases, bunting, glow };
}

/**
 * The island base, up through every stage set. With `room` (the default) it also carries the lobby living
 * room (`LobbyRoom`); act sets paint their own deck floor and furniture on top instead.
 */
export function Island({ position, room = true }: { position: THREE.Vector3; room?: boolean }) {
  const built = useMemo(buildIsland, []);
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
      for (const g of Object.values(built)) g.dispose();
    },
    [mats, built],
  );

  return (
    <group position={position}>
      <mesh geometry={built.body} material={mats.toon} />
      <mesh geometry={built.hull} material={mats.ink} />
      <lineSegments geometry={built.creases} material={mats.crease} />
      <mesh geometry={built.bunting} material={mats.bunting} />
      <points geometry={built.glow} material={mats.glow} />
      {room && <LobbyRoom />}
    </group>
  );
}

/** Deck plane geometry args and centre, shared with every set floor. */
export const DECK_PLANE = { w: DECK_W, d: DECK_D, cx: CX, cz: CZ } as const;

/** The lobby set: honey-oak planks, lavender rug, coral sofa and coffee table (5 draw calls). */
export function LobbyRoom() {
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
  return (
    <group>
      <mesh geometry={built.body} material={mats.toon} />
      <mesh geometry={built.hull} material={mats.ink} />
      <lineSegments geometry={built.creases} material={mats.crease} />
      <mesh material={mats.deck} position={[CX, DECK_TOP + 0.002, CZ]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[DECK_W, DECK_D]} />
      </mesh>
      <mesh material={mats.rug} position={[TABLE_X + 0.1, DECK_TOP + 0.012, TABLE_Z]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[3.5, 4.5]} />
      </mesh>
    </group>
  );
}
