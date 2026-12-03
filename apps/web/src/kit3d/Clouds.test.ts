/**
 * D-28 cloud clearance: no cloud ever clips into (or draws over) the wooden deck or its grass rim, on every deck
 * tier. The foreground cloud ledges are checked in world space (their art, not just their collider) and, vertex
 * by vertex, in the TV's screen plane; the sky banks in the screen plane too (an orthographic camera, so screen
 * overlap is camera-independent). The lobby's hop-off cloud must stay one hop off the deck, so it floats in front
 * of the island's right face: camera raycasts prove it still hides none of the scallop skirt there.
 */
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { ACT_LEDGE, CAMERA_TARGET, CLOUD_LEDGE, tierCamera } from "../components/lobby/layout";
import {
  cloudBank,
  cloudGeometry,
  LEDGE_BOB,
  LEDGE_MAX_WORLD_PER_PX,
  LEDGE_OUTLINE_PX,
  LEDGE_SQUASH,
  ledgeCloudGeometry,
  ledgePuffs,
  ledgeScale,
  ledgeSquash,
  SKY_BANKS,
} from "./Clouds";
import { buildIsland, DECK_TIERS, DECK_TOP, deckLayout, GRASS_DARK, RIGHT_SKIRT } from "./Island";
import { SET_DEFS } from "./sets/defs";
import { BACK, fromRef, RIGHT, UP } from "./stage";
import { hullGeometry } from "./toon";

/** World-space margin every cloud keeps from the island footprint. */
const MARGIN = 0.3;
/** Top of the tallest thing on the island (bunting posts) and the bottom of its rocky underside. */
const ISLAND_TOP = 4.8;
const ISLAND_BOTTOM = -2.4;
/** Bottom of the grass skirt's scallops (Island.tsx: grass box to -0.8, drips to ~-1.1). */
const GRASS_BOTTOM = -1.1;
/** Bottom of the grass lip around the deck's rim (the top of the skirt). */
const GRASS_LIP = -0.3;
const ASPECT = 16 / 9;

type Pt = readonly [number, number];
const screen = (p: THREE.Vector3): Pt => [p.dot(RIGHT), p.dot(UP)];

/** Screen-plane convex hull (monotone chain) of `pts`. */
function hull(pts: Pt[]): Pt[] {
  const s = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: Pt[] = [];
  for (const p of s) {
    while (lo.length >= 2 && cross(lo[lo.length - 2]!, lo[lo.length - 1]!, p) <= 0) lo.pop();
    lo.push(p);
  }
  const hi: Pt[] = [];
  for (const p of s.reverse()) {
    while (hi.length >= 2 && cross(hi[hi.length - 2]!, hi[hi.length - 1]!, p) <= 0) hi.pop();
    hi.push(p);
  }
  return [...lo.slice(0, -1), ...hi.slice(0, -1)];
}

/** Separating-axis test for two convex screen polygons. */
function overlaps(a: Pt[], b: Pt[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!;
      const q = poly[(i + 1) % poly.length]!;
      const n: Pt = [q[1] - p[1], p[0] - q[0]];
      const proj = (P: Pt[]) => P.map((v) => v[0] * n[0] + v[1] * n[1]);
      const [pa, pb] = [proj(a), proj(b)];
      if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
    }
  }
  return true;
}

/** The island (deck, grass rim, soil underside and posts) of a tier, as a screen-plane polygon. */
function islandScreen(scale: number): Pt[] {
  const { island } = deckLayout(scale);
  const pts: Pt[] = [];
  for (const x of [island.x0 - MARGIN, island.x1 + MARGIN])
    for (const z of [island.z0 - MARGIN, island.z1 + MARGIN])
      for (const y of [ISLAND_BOTTOM, ISLAND_TOP]) pts.push(screen(new THREE.Vector3(x, y, z)));
  return hull(pts);
}

/** Signed distance from screen point `p` to convex polygon `poly` (negative inside). */
function distToPoly(p: Pt, poly: Pt[]): number {
  let inside = true;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const ab: Pt = [b[0] - a[0], b[1] - a[1]];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / (ab[0] ** 2 + ab[1] ** 2)));
    best = Math.min(best, Math.hypot(p[0] - a[0] - t * ab[0], p[1] - a[1] - t * ab[1]));
    if (ab[0] * (p[1] - a[1]) - ab[1] * (p[0] - a[0]) < 0) inside = false;
  }
  return inside ? -best : best;
}

/** The island's ground chunk as drawn (deck top + grass lip down to the soil rocks), no margin, on screen. */
function groundScreen(scale: number, lo = GRASS_BOTTOM, hi = DECK_TOP + 0.2): Pt[] {
  const { island } = deckLayout(scale);
  const pts: Pt[] = [];
  for (const x of [island.x0, island.x1])
    for (const z of [island.z0, island.z1]) for (const y of [lo, hi]) pts.push(screen(new THREE.Vector3(x, y, z)));
  return hull(pts);
}

/** Smallest on-screen gap (world units) between a ledge's drawn cloud (every vertex, + its ink hull) and the island. */
function ledgeScreenGap(ledge: { x: number; z: number; top: number; hx: number; hz: number }, scale: number, lo?: number, hi?: number): number {
  const ground = groundScreen(scale, lo, hi);
  const pos = ledgeCloudGeometry(ledge.hx, ledge.hz, [ledge.x, ledge.top, ledge.z]).getAttribute("position");
  const v = new THREE.Vector3();
  let gap = Infinity;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).add(new THREE.Vector3(ledge.x, ledge.top, ledge.z));
    gap = Math.min(gap, distToPoly(screen(v), ground));
  }
  return gap - 0.06;
}

/** A sky bank's screen-plane bounding box (every puff's full radius), placed exactly as `SkyClouds` places it. */
function bankScreen(i: number): Pt[] {
  const [px, py, w, h] = SKY_BANKS[i]!;
  const at = fromRef(px, py, -50, ASPECT).add(new THREE.Vector3(...CAMERA_TARGET));
  const [cx, cy] = screen(at);
  const puffs = cloudBank(w, h, i + 1);
  // SkyClouds drifts ±0.35 sideways and bobs ±0.12: pad the box by the full drift.
  const x0 = cx + Math.min(...puffs.map(([x, , , r]) => x - r)) - 0.35;
  const x1 = cx + Math.max(...puffs.map(([x, , , r]) => x + r)) + 0.35;
  const y0 = cy + Math.min(...puffs.map(([, y, , r]) => y - r)) - 0.12;
  const y1 = cy + Math.max(...puffs.map(([, y, , r]) => y + r)) + 0.12;
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}

const mesh = (g: THREE.BufferGeometry) => {
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  m.updateMatrixWorld();
  return m;
};

/**
 * Casts the lobby camera's (orthographic, so parallel) ray at points spread over every scallop triangle of a
 * tier's island (corners, edge midpoints, centroid) and lists the ones `cloud` covers that the camera would
 * otherwise see (the drips' backs sit inside the grass box: the island hides those itself).
 */
function scallopOcclusion(scale: number, cloud: THREE.Object3D): { samples: number; hidden: string[] } {
  const body = buildIsland(deckLayout(scale)).body;
  const island = mesh(body);
  const pos = body.getAttribute("position");
  const col = body.getAttribute("color");
  const grass = new THREE.Color(GRASS_DARK);
  const toward = BACK.clone().negate();
  const rc = new THREE.Raycaster();
  const [a, b, d, p] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const weights = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [1 / 3, 1 / 3, 1 / 3]] as const;
  let samples = 0;
  const hidden: string[] = [];
  for (let i = 0; i < pos.count; i += 3) {
    if (Math.abs(col.getX(i) - grass.r) + Math.abs(col.getY(i) - grass.g) + Math.abs(col.getZ(i) - grass.b) > 0.03) continue;
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    d.fromBufferAttribute(pos, i + 2);
    for (const [wa, wb, wd] of weights) {
      p.set(0, 0, 0).addScaledVector(a, wa).addScaledVector(b, wb).addScaledVector(d, wd);
      rc.set(p.clone().addScaledVector(BACK, 100), toward);
      rc.far = 100 - 0.02;
      samples++;
      // The island ray is the slow one: only cast it for points the cloud covers.
      if (rc.intersectObject(cloud, true).length > 0 && rc.intersectObject(island).length === 0) hidden.push(p.toArray().map((v) => v.toFixed(2)).join(","));
    }
  }
  return { samples, hidden };
}

/** World units per screen pixel of the lobby camera on a deck tier at a `W` x `H` viewport (`StageCamera` zoom). */
function worldPerPx(scale: number, W: number, H: number): number {
  const { viewHeight } = tierCamera(SET_DEFS.lobby.camera, scale);
  return 1 / Math.min(H / viewHeight, W / (viewHeight * (16 / 9)));
}

/**
 * The lobby cloud exactly as `CloudLedge` renders it at squash `q`, bobbed by `bob`: the toon body scaled about
 * its crown, plus the ink hull pushed out `ink` world units along each scaled vertex normal (the outline
 * shader: `wp + normalize(normalMatrix * normal) * uWidth * uPx`).
 */
function renderedLedge(body: THREE.BufferGeometry, at: readonly [number, number, number], q: number, bob: number, ink: number): THREE.Group {
  const k = new THREE.Vector3(...ledgeScale(q));
  const shift = new THREE.Vector3(at[0], at[1] + bob, at[2]);
  const toon = body.clone();
  toon.scale(k.x, k.y, k.z);
  toon.translate(shift.x, shift.y, shift.z);
  const outline = hullGeometry(body);
  const pos = outline.getAttribute("position");
  const nrm = outline.getAttribute("normal");
  const [v, n] = [new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i < pos.count; i++) {
    n.fromBufferAttribute(nrm, i).divide(k).normalize();
    v.fromBufferAttribute(pos, i).multiply(k).add(shift).addScaledVector(n, ink);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  pos.needsUpdate = true;
  outline.computeBoundingSphere();
  const g = new THREE.Group();
  g.add(mesh(toon), mesh(outline));
  g.updateMatrixWorld(true);
  return g;
}

/** Every extreme the lobby cloud is drawn at: both squash peaks (and rest), each bobbed fully up and down. */
function renderedExtremes(body: THREE.BufferGeometry, at: readonly [number, number, number], ink: number): THREE.Group {
  const all = new THREE.Group();
  for (const q of [LEDGE_SQUASH[0], 0, LEDGE_SQUASH[1]]) for (const bob of [-LEDGE_BOB, LEDGE_BOB]) all.add(renderedLedge(body, at, q, bob, ink));
  all.updateMatrixWorld(true);
  return all;
}

describe("D-28 cloud clearance (every deck tier)", () => {
  const tiers = DECK_TIERS.map((t) => t.scale);

  it("covers all three deck tiers", () => {
    expect(tiers).toEqual([1, 1.12, 1.24]);
  });

  for (const ledge of [CLOUD_LEDGE, ACT_LEDGE]) {
    it(`the foreground cloud ledge at x ${ledge.x.toFixed(1)}, z ${ledge.z.toFixed(1)}: its puffy art stays outside every tier's island`, () => {
      const puffs = ledgePuffs(ledge.hx, ledge.hz);
      // The ink hull adds ~0.05 around the art; the margin covers it.
      const artX0 = ledge.x + Math.min(...puffs.map(([x, , , r]) => x - r));
      for (const scale of tiers) {
        const { island } = deckLayout(scale);
        expect(artX0).toBeGreaterThan(island.x1 + MARGIN);
      }
    });
  }

  it("on screen, the act cloud clears the deck, the grass lip and the whole grass skirt", () => {
    for (const scale of tiers) expect(ledgeScreenGap(ACT_LEDGE, scale)).toBeGreaterThan(0.15);
  });

  it("on screen, the lobby's hop-off cloud never draws over the deck or its grass lip", () => {
    // It must stay one short hop off the deck (layout.test.ts), so only the soil skirt below the lip may sit
    // behind it: plain iso depth, the cloud floating in front of the island's side.
    for (const scale of tiers) {
      expect(ledgeScreenGap(CLOUD_LEDGE, scale, DECK_TOP, DECK_TOP + 0.2)).toBeGreaterThan(0.3);
      expect(ledgeScreenGap(CLOUD_LEDGE, scale, GRASS_LIP, DECK_TOP + 0.2)).toBeGreaterThan(0);
    }
  });

  it("orthographic camera rays: the lobby's hop-off cloud hides no visible scallop of the whole grass skirt, on any tier", () => {
    const c = CLOUD_LEDGE;
    const cloudMesh = (sight: boolean) => {
      const at = [c.x, c.top, c.z] as const;
      const g = sight ? ledgeCloudGeometry(c.hx, c.hz, at) : cloudGeometry(ledgePuffs(c.hx, c.hz), { seg: [8, 6], floor: -Math.min(c.hx, c.hz) * 1.05, ceiling: 0.06 });
      g.translate(...at);
      return mesh(g);
    };
    const cloud = cloudMesh(true);
    for (const scale of tiers) {
      const { samples, hidden } = scallopOcclusion(scale, cloud);
      // Both rows, every drip: thousands of points per tier.
      expect(samples).toBeGreaterThan(7_000);
      expect(hidden).toEqual([]);
    }
    // The same puffs without the sightline clearance do cover the back of the right-hand row: the check bites.
    expect(scallopOcclusion(1, cloudMesh(false)).hidden.length).toBeGreaterThan(50);
  }, 30_000);

  it("the clamp covers the cloud's real squash wobble, bob and widest (640x640, grand tier) outline", () => {
    // The squash peaks are the true extremes of the damped wobble (impact flattening, rebound stretch).
    expect(LEDGE_SQUASH[1]).toBeGreaterThanOrEqual(0.22);
    expect(LEDGE_SQUASH[0]).toBeLessThan(-0.11);
    for (let t = 0; t < 1.3; t += 1e-4) {
      expect(ledgeSquash(t)).toBeGreaterThanOrEqual(LEDGE_SQUASH[0]);
      expect(ledgeSquash(t)).toBeLessThanOrEqual(LEDGE_SQUASH[1]);
    }
    // The outline is drawn widest on the smallest TV the lobby supports, at the grand tier's widest view.
    for (const scale of tiers) for (const [W, H] of [[640, 640], [1280, 720], [1920, 1080]] as const) expect(worldPerPx(scale, W, H)).toBeLessThanOrEqual(LEDGE_MAX_WORLD_PER_PX);
    expect(worldPerPx(1.24, 640, 640)).toBeGreaterThan(LEDGE_MAX_WORLD_PER_PX * 0.95);
  });

  it("orthographic camera rays against the RENDERED cloud (ink outline at 640x640, peak squash and stretch, bob): 0 hidden scallops, every tier", () => {
    const c = CLOUD_LEDGE;
    const at = [c.x, c.top, c.z] as const;
    const body = ledgeCloudGeometry(c.hx, c.hz, at);
    for (const scale of tiers) {
      const ink = LEDGE_OUTLINE_PX * worldPerPx(scale, 640, 640);
      const { samples, hidden } = scallopOcclusion(scale, renderedExtremes(body, at, ink));
      expect(samples).toBeGreaterThan(7_000);
      expect(hidden, `tier ${scale}`).toEqual([]);
    }
    // A clamp that only clears the rest mesh (no outline, bob or squash) is caught covering scallops once drawn
    // at peak squash with its 640x640 outline: the check bites.
    const bare = cloudGeometry(ledgePuffs(c.hx, c.hz), { seg: [8, 6], floor: -Math.min(c.hx, c.hz) * 1.05, ceiling: 0.06, sight: { origin: at, skirt: RIGHT_SKIRT } });
    expect(scallopOcclusion(1.24, renderedExtremes(bare, at, LEDGE_OUTLINE_PX * worldPerPx(1.24, 640, 640))).hidden.length).toBeGreaterThan(0);
  }, 60_000);

  it("the squash-proof clamp keeps the lobby cloud a real landing: puffy art right across its crown, island side included", () => {
    const c = CLOUD_LEDGE;
    const pos = ledgeCloudGeometry(c.hx, c.hz, [c.x, c.top, c.z]).getAttribute("position");
    let [x0, x1, top] = [Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.count; i++) {
      top = Math.max(top, pos.getY(i));
      // Crown art: within a chibi's foot of the walkable top (y = 0).
      if (pos.getY(i) < -0.35) continue;
      x0 = Math.min(x0, c.x + pos.getX(i));
      x1 = Math.max(x1, c.x + pos.getX(i));
    }
    // The big centre crown puff survives the clamp: crown art reaches past the cloud's centre toward the island
    // (well inside x < 10.4, where hop-on chibis land) and on past the collider's far edge.
    expect(x0).toBeLessThan(Math.min(10.4, c.x));
    expect(x1).toBeGreaterThan(c.x + c.hx);
    // The domed crown stays a gentle dome just above the collider top.
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(0.2);
  });

  for (let i = 0; i < SKY_BANKS.length; i++) {
    it(`sky bank ${i} (ref ${SKY_BANKS[i]![0]}, ${SKY_BANKS[i]![1]}) never overlaps the grand (max-tier) island on screen`, () => {
      for (const scale of tiers) expect(overlaps(bankScreen(i), islandScreen(scale))).toBe(false);
    });
  }
});
