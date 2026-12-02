/**
 * The cozy living-room island: grass-skirted soil chunk, honey-oak deck, coral sofa, lavender rug,
 * coffee table and three posts strung with 2026 bunting and fairy lights.
 *
 * Draw calls: every solid prop is merged into ONE vertex-coloured toon mesh + ONE ink hull + ONE set of
 * subtle crease lines on the furniture/posts; the deck, rug and bunting are painted textures (3 calls) and
 * the bulb glow is one Points cloud (7 calls total).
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
export const ISLAND_HALF = 5.3;
const HALF = ISLAND_HALF;
export const DECK = 4.8;
const POST_TOP = 4.7;

// Furniture layout (island-local), shared by the art and the colliders.
const SOFA_X = -3.2;
const SOFA_Z = 0.2;
const TABLE_X = -0.55;
const TABLE_Z = 0.55;
const POSTS: ReadonlyArray<readonly [number, number]> = [
  [-DECK + 0.25, DECK - 0.25],
  [-DECK + 0.25, -DECK + 0.25],
  [DECK - 0.25, -DECK + 0.25],
];

/** Cuboid colliders (island-local): [centerX, centerY, centerZ, halfX, halfY, halfZ]. */
export const ISLAND_COLLIDERS: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
  // Island chunk; its top is the deck surface.
  [0, DECK_TOP - 1.2, 0, HALF, 1.2, HALF],
  // Sofa seat (cushion tops), back and arms.
  [SOFA_X, DECK_TOP + 0.545, SOFA_Z, 0.95, 0.545, 2.3],
  [SOFA_X - 0.68, DECK_TOP + 1.15, SOFA_Z, 0.3, 0.775, 2.3],
  [SOFA_X, DECK_TOP + 0.72, SOFA_Z - 2.42, 0.975, 0.525, 0.25],
  [SOFA_X, DECK_TOP + 0.72, SOFA_Z + 2.42, 0.975, 0.525, 0.25],
  // Coffee table (solid block up to the tabletop).
  [TABLE_X, DECK_TOP + 0.525, TABLE_Z, 0.85, 0.525, 1.25],
  ...POSTS.map(([x, z]) => [x, POST_TOP / 2, z, 0.19, POST_TOP / 2, 0.19] as const),
];

const GRASS = "#4CC765";
const GRASS_DARK = "#3DB458";
const SOIL = "#8E5B3A";
const SOIL_DARK = "#6E4229";
const OAK = "#D8913F";
const OAK_DARK = "#B8742F";
const SOFA = "#F26A5C";
const SOFA_LIGHT = "#F7806F";
const BULB = "#FFE08A";

const rbox = (w: number, h: number, d: number, r = 0.12, seg = 2) =>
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

function buildIsland(): IslandBuild {
  const outlined: THREE.BufferGeometry[] = [];
  const plain: THREE.BufferGeometry[] = [];
  /** Furniture + posts: these also get architectural crease lines (never the organic grass/soil). */
  const crisp: THREE.BufferGeometry[] = [];

  // --- Ground chunk: soil, grass skirt, scallops.
  outlined.push(part(rbox(HALF * 2 - 0.4, 1.15, HALF * 2 - 0.4, 0.2, 1), SOIL, [0, -1.42, 0]));
  outlined.push(part(rbox(HALF * 2, 0.8, HALF * 2, 0.16, 1), GRASS, [0, -0.4, 0]));
  // Scalloped grass skirt hanging over the soil (front faces only: the back never shows).
  const scallop = new THREE.SphereGeometry(0.44, 8, 3, 0, Math.PI * 2, 0, Math.PI / 2);
  scallop.rotateX(Math.PI);
  scallop.scale(1, 0.75, 0.5);
  const drip = (x: number, z: number, faceX: boolean) =>
    outlined.push(part(scallop.clone(), GRASS_DARK, [x, -0.78, z], [0, faceX ? Math.PI / 2 : 0, 0]));
  for (let s = -HALF + 0.5; s <= HALF - 0.4; s += 0.86) {
    drip(HALF - 0.04, s, true);
    drip(s, HALF - 0.04, false);
  }
  const rock = new THREE.SphereGeometry(0.42, 6, 4);
  rock.scale(1, 0.7, 0.6);
  for (let s = -HALF + 1.2; s <= HALF - 0.8; s += 2.1) {
    plain.push(part(rock.clone(), SOIL_DARK, [HALF - 0.32, -2.0 - (Math.abs(s) % 0.25), s], [0, Math.PI / 2, 0]));
    plain.push(part(rock.clone(), SOIL_DARK, [s + 0.4, -2.0 - (Math.abs(s * 1.3) % 0.25), HALF - 0.32]));
  }
  // Grass lip bumps around the deck.
  const bump = new THREE.SphereGeometry(0.34, 7, 2, 0, Math.PI * 2, 0, Math.PI / 2);
  bump.scale(1, 0.55, 1);
  for (let s = -HALF + 0.3; s <= HALF - 0.2; s += 0.62) {
    for (const [x, z] of [
      [s, HALF - 0.28],
      [HALF - 0.28, s],
      [s, -HALF + 0.28],
      [-HALF + 0.28, s],
    ] as const) {
      plain.push(part(bump.clone(), GRASS, [x, -0.02, z]));
    }
  }

  // --- Deck slab (the plank art is a separate textured plane on top).
  outlined.push(part(box(DECK * 2, DECK_TOP + 0.05, DECK * 2), OAK_DARK, [0, (DECK_TOP - 0.05) / 2, 0]));

  // --- Sofa (long axis along Z, facing +X).
  const sx = SOFA_X;
  const sz = SOFA_Z;
  const y0 = DECK_TOP;
  const sofa = (g: THREE.BufferGeometry, hex: string, p: [number, number, number], r?: [number, number, number]) => {
    const piece = part(g, hex, [sx + p[0], y0 + p[1], sz + p[2]], r);
    outlined.push(piece);
    crisp.push(piece);
  };
  sofa(rbox(1.9, 0.62, 4.6, 0.16), SOFA, [0, 0.46, 0]);
  sofa(rbox(0.6, 1.55, 4.6, 0.22), SOFA, [-0.68, 1.15, 0]);
  for (const z of [-1.47, 0, 1.47]) {
    sofa(rbox(1.36, 0.34, 1.4, 0.14), SOFA_LIGHT, [0.2, 0.92, z]);
    sofa(rbox(0.42, 0.95, 1.38, 0.16), SOFA_LIGHT, [-0.3, 1.35, z]);
  }
  for (const z of [-2.42, 2.42]) sofa(rbox(1.95, 1.05, 0.5, 0.2), SOFA, [0, 0.72, z]);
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
  table(part(rbox(1.7, 0.2, 2.5, 0.06), "#E3A456", [tx, y0 + 0.95, tz]));
  for (const [x, z] of [
    [0.65, 1.05],
    [0.65, -1.05],
    [-0.65, 1.05],
    [-0.65, -1.05],
  ] as const) {
    table(part(box(0.18, 0.85, 0.18), OAK_DARK, [tx + x, y0 + 0.43, tz + z]));
  }
  outlined.push(part(rbox(0.75, 0.07, 0.95, 0.03), TOY_RAMPS.lavender[300], [tx + 0.05, y0 + 1.09, tz - 0.1], [0, 0.25, 0]));

  // --- Posts, strings, bulbs.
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
  const bulb = new THREE.SphereGeometry(0.17, 7, 5);
  bulb.scale(1, 1.25, 1);
  const socket = new THREE.CylinderGeometry(0.08, 0.08, 0.14, 8);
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

export function Island({ position }: { position: THREE.Vector3 }) {
  const built = useMemo(buildIsland, []);
  const mats = useMemo(() => {
    const deck = toTexture(paintDeck());
    const rug = toTexture(paintRug());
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
      deck: new THREE.MeshBasicMaterial({ map: deck }),
      rug: new THREE.MeshBasicMaterial({ map: rug, alphaTest: 0.5, alphaToCoverage: true }),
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
      <mesh material={mats.deck} position={[0, DECK_TOP + 0.002, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[DECK * 2, DECK * 2]} />
      </mesh>
      <mesh material={mats.rug} position={[-0.45, DECK_TOP + 0.012, 0.55]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[3.5, 4.5]} />
      </mesh>
      <mesh geometry={built.bunting} material={mats.bunting} />
      <points geometry={built.glow} material={mats.glow} />
    </group>
  );
}
