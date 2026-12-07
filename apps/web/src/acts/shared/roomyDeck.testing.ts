/**
 * Test helper (PR #153): where the act camera draws the playable 3D deck on a TV, re-projected from the real scene
 * code: `ACT_CAMERA` through `tierCamera` (LobbyScene) and `StageCamera`'s orthographic zoom
 * (min(h / viewHeight, w / (viewHeight · 16/9))), for each deck tier's walkable top (`deckLayout(scale).bounds`).
 */
import * as THREE from "three";
import { tierCamera } from "../../components/lobby/layout";
import { DECK_TIERS, DECK_TOP, deckLayout } from "../../kit3d/Island";
import { ACT_CAMERA } from "../../kit3d/sets/defs";
import { RIGHT, UP } from "../../kit3d/stage";
import type { Viewport } from "./roomyFit";

export type Pt = readonly [x: number, y: number];

/** The deck top's four corners in screen px at `v` for a deck tier: back, right, front, left. */
export function deckCorners(v: Viewport, scale: number): Pt[] {
  const cam = tierCamera(ACT_CAMERA, scale);
  const t = new THREE.Vector3(...cam.target);
  const zoom = Math.min(v.h / cam.viewHeight, v.w / ((cam.viewHeight * 16) / 9));
  const toPx = (x: number, z: number): Pt => {
    const p = new THREE.Vector3(x, DECK_TOP, z);
    return [v.w / 2 + (p.dot(RIGHT) - t.dot(RIGHT)) * zoom, v.h / 2 - (p.dot(UP) - t.dot(UP)) * zoom];
  };
  const b = deckLayout(scale).bounds;
  return [toPx(b.x0, b.z0), toPx(b.x1, b.z0), toPx(b.x1, b.z1), toPx(b.x0, b.z1)];
}

export const DECK_SCALES = DECK_TIERS.map((t) => t.scale);

/** The deck's right-most corner (its tip toward the act card) at `v`, for each tier. */
export const rightCorners = (v: Viewport): Pt[] => DECK_SCALES.map((s) => deckCorners(v, s).reduce((a, b) => (b[0] > a[0] ? b : a)));

/** True when `p` lies inside the convex quad `q`. */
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

/** A roomy card's box on screen: the act zone's right edge (26px in), 24px from the top, `height` tall. */
export function cardRect(left: number, right: number, height: number) {
  return { x0: left, x1: right, y0: 24, y1: 24 + height };
}
export const inRect = (p: Pt, r: { x0: number; x1: number; y0: number; y1: number }) => p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.y0 && p[1] <= r.y1;
