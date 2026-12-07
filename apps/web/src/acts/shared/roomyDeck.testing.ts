/**
 * Test helper (PR #153): where the act camera draws the playable 3D deck on a TV, re-projected from the real scene
 * code: `ACT_CAMERA` through `tierCamera` (LobbyScene) and `StageCamera`'s orthographic zoom
 * (min(h / viewHeight, w / (viewHeight · 16/9))), for each deck tier's walkable top (`deckLayout(scale).bounds`), its
 * grass rim (`island`), the cliff under it, the act cloud ledge (`ACT_LEDGE`) and a chibi standing on any of them.
 */
import * as THREE from "three";
import { ACT_LEDGE, CHIBI_RADIUS, tierCamera } from "../../components/lobby/layout";
import { DECK_TIERS, DECK_TOP, deckLayout } from "../../kit3d/Island";
import { ACT_CAMERA } from "../../kit3d/sets/defs";
import { RIGHT, UP } from "../../kit3d/stage";
import type { Viewport } from "./roomyFit";

export type Pt = readonly [x: number, y: number];
export interface Rect {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

/** The act camera's orthographic zoom (px per world unit) at `v` for a deck tier. */
const zoomAt = (v: Viewport, scale: number) => {
  const cam = tierCamera(ACT_CAMERA, scale);
  return Math.min(v.h / cam.viewHeight, v.w / ((cam.viewHeight * 16) / 9));
};

/** A world point (x, y, z) in screen px at `v` under the act camera for a deck tier. */
function projector(v: Viewport, scale: number) {
  const cam = tierCamera(ACT_CAMERA, scale);
  const t = new THREE.Vector3(...cam.target);
  const zoom = zoomAt(v, scale);
  return (x: number, y: number, z: number): Pt => {
    const p = new THREE.Vector3(x, y, z);
    return [v.w / 2 + (p.dot(RIGHT) - t.dot(RIGHT)) * zoom, v.h / 2 - (p.dot(UP) - t.dot(UP)) * zoom];
  };
}

/** The deck top's four corners in screen px at `v` for a deck tier: back, right, front, left. */
export function deckCorners(v: Viewport, scale: number): Pt[] {
  const toPx = projector(v, scale);
  const b = deckLayout(scale).bounds;
  return [toPx(b.x0, DECK_TOP, b.z0), toPx(b.x1, DECK_TOP, b.z0), toPx(b.x1, DECK_TOP, b.z1), toPx(b.x0, DECK_TOP, b.z1)];
}

export const DECK_SCALES = DECK_TIERS.map((t) => t.scale);

/** The deck's right-most corner (its tip toward the act card) at `v`, for each tier. */
export const rightCorners = (v: Viewport): Pt[] => DECK_SCALES.map((s) => deckCorners(v, s).reduce((a, b) => (b[0] > a[0] ? b : a)));

/** A chibi's figure height (world units; the card is 5.2 tall, the figure ≈ 2.9) and half its head's width (≈ 1.6 across). */
const CHIBI_FIGURE = 2.9;
const CHIBI_HALF = 0.8;
/** How far the island's cliff runs under its rim (world units), past what the camera shows of it. */
const CLIFF = 3;

/**
 * The island's convex pieces the act camera draws for a tier, as screen polygons at `v`: the walkable deck and the
 * grass rim with the cliff under it, and the act cloud ledge.
 */
export function islandPieces(v: Viewport, scale: number): Pt[][] {
  const toPx = projector(v, scale);
  const { island: i } = deckLayout(scale);
  const L = ACT_LEDGE;
  return [box(toPx, i.x0, i.x1, i.z0, i.z1, DECK_TOP - CLIFF, DECK_TOP), box(toPx, L.x - L.hx, L.x + L.hx, L.z - L.hz, L.z + L.hz, L.top - 2 * L.hy, L.top)].map(hull);
}

/**
 * Where a chibi can stand for a tier, as screen polygons at `v`: on the walkable deck or the cloud ledge (its centre
 * up to a capsule radius past the edge), from its feet to its head, a head's half width either side on screen.
 */
export function chibiPieces(v: Viewport, scale: number): Pt[][] {
  const toPx = projector(v, scale);
  const head = CHIBI_HALF * zoomAt(v, scale);
  const b = deckLayout(scale).bounds;
  const r = CHIBI_RADIUS;
  const L = ACT_LEDGE;
  const withHead = (pts: Pt[]) => pts.flatMap(([x, y]): Pt[] => [[x - head, y], [x + head, y]]);
  return [
    withHead(box(toPx, b.x0 - r, b.x1 + r, b.z0 - r, b.z1 + r, DECK_TOP, DECK_TOP + CHIBI_FIGURE)),
    withHead(box(toPx, L.x - L.hx - r, L.x + L.hx + r, L.z - L.hz - r, L.z + L.hz + r, L.top, L.top + CHIBI_FIGURE)),
  ].map(hull);
}

/** The eight screen corners of a world box. */
function box(toPx: (x: number, y: number, z: number) => Pt, x0: number, x1: number, z0: number, z1: number, y0: number, y1: number): Pt[] {
  return [y0, y1].flatMap((y) => [toPx(x0, y, z0), toPx(x1, y, z0), toPx(x1, y, z1), toPx(x0, y, z1)]);
}

/** The deck tiers up to 16 players (the parties the show is built for are ~10–12). */
export const PARTY_SCALES = DECK_TIERS.filter((t) => t.upTo <= 16).map((t) => t.scale);

/** The island at `v` across every deck tier, and a chibi on it across the party tiers (≤ 16 players). */
export const allDeckPieces = (v: Viewport): Pt[][] => [...DECK_SCALES.flatMap((s) => islandPieces(v, s)), ...PARTY_SCALES.flatMap((s) => chibiPieces(v, s))];

/** The right-most screen x a list of pieces reaches. */
export const maxX = (pieces: readonly (readonly Pt[])[]) => Math.max(...pieces.flat().map((p) => p[0]));
/** The right-most screen x the deck reaches at `v` (`allDeckPieces`). */
export const deckMaxX = (v: Viewport) => maxX(allDeckPieces(v));

/** The convex hull of `pts` (monotone chain). */
export function hull(pts: readonly Pt[]): Pt[] {
  const s = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Pt[]) => {
    const out: Pt[] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(s), ...half([...s].reverse())];
}

/** True when `p` lies inside (or on) the convex polygon `q`. */
export function insideQuad(p: Pt, q: readonly Pt[]): boolean {
  let sign = 0;
  for (let i = 0; i < q.length; i++) {
    const [ax, ay] = q[i]!;
    const [bx, by] = q[(i + 1) % q.length]!;
    const cross = (bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax);
    if (cross !== 0) {
      if (sign !== 0 && Math.sign(cross) !== sign) return false;
      sign = Math.sign(cross);
    }
  }
  return true;
}

/** True when the convex polygon `q` and the rect `r` share any point (separating-axis test on both shapes' edges). */
export function polygonHitsRect(q: readonly Pt[], r: Rect): boolean {
  const rect: Pt[] = [
    [r.x0, r.y0],
    [r.x1, r.y0],
    [r.x1, r.y1],
    [r.x0, r.y1],
  ];
  const edgeNormals = q.map((a, i): Pt => {
    const b = q[(i + 1) % q.length]!;
    return [-(b[1] - a[1]), b[0] - a[0]];
  });
  const axes: Pt[] = [[1, 0], [0, 1], ...edgeNormals];
  return axes.every(([ax, ay]) => {
    const proj = (ps: readonly Pt[]) => ps.map((p) => p[0] * ax + p[1] * ay);
    const a = proj(q);
    const b = proj(rect);
    return Math.max(...a) >= Math.min(...b) && Math.max(...b) >= Math.min(...a);
  });
}

/** Points spread over the convex polygon `q` (its corners and a lattice inside it) for spot checks. */
export function interiorPoints(q: readonly Pt[], n = 8): Pt[] {
  const xs = q.map((p) => p[0]);
  const ys = q.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const grid: Pt[] = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) grid.push([x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * j) / n]);
  return [...q, ...grid.filter((p) => insideQuad(p, q))];
}

/** A roomy card's box on screen: from `left` to `right`, 24px from the top, `height` tall. */
export function cardRect(left: number, right: number, height: number): Rect {
  return { x0: left, x1: right, y0: 24, y1: 24 + height };
}
export const inRect = (p: Pt, r: Rect) => p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.y0 && p[1] <= r.y1;
