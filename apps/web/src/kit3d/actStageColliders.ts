import * as T from "three";
import type { DeckLayout } from "./Island";
import type { StageSetId } from "./sets/cue";

type Point = [number, number];
const tau = 2 * Math.PI;

// Trace four arcs from corner to corner. The east arc has a shorter
// radius to leave the launch lane and cloud clear at every roster size.
export function actOutline(id: StageSetId, deck: DeckLayout): Point[] {
  const { x0, x1, z0, z1 } = deck.bounds;
  const meadow = id === "act2_freeze_frame",
    fiesta = id === "act5_wrapped_bingo";
  const court = id === "act1_receipts",
    studio = id === "act3_hot_seat";
  const steps = fiesta ? 18 : meadow ? 8 : court || studio ? 12 : 4;
  const points: Point[] = [];
  for (let side = 0; side < 4; side++) {
    const east = side === 3;
    const depth = east ? 0.95 : side === 0 ? (studio ? 3.35 : 2.65) : 2.95;
    for (let j = 0; j < steps; j++) {
      const t = j / steps,
        u = 2 * t - 1;
      const a = ((side + t) * Math.PI) / 2;
      const arc = 1 - u * u;
      let bulge = depth * arc;
      if (meadow) bulge *= 0.72 + 0.24 * Math.sin(7 * a) + 0.17 * Math.cos(5 * a);
      if (fiesta) bulge = 0.62 * bulge + (east ? 0.19 : 0.48) * (1 - Math.cos(12 * a));
      if (court) bulge = side % 2 ? 0.55 * bulge : 0.42 * bulge + 1.1 * Math.sqrt(Math.max(0, 1 - 2 * u * u));
      if (studio && side === 2) bulge *= 0.58;
      const x = x0 - 0.51 + (x1 - x0 + 1.02) * (side === 0 ? 1 - t : t);
      const z = z0 - 0.51 + (z1 - z0 + 1.02) * (side === 1 ? 1 - t : t);
      if (side === 0) points.push([x, z1 + 0.51 + bulge]);
      if (side === 1) points.push([x0 - 0.51 - bulge, z]);
      if (side === 2) points.push([x, z0 - 0.51 - bulge]);
      if (east) points.push([x1 + 0.51 + bulge, z]);
    }
  }
  return points;
}

// Both the painted inlay and the shadow receiver use the same fan. Keep
// texels anchored in world space even where the inlay rounds the corners.
export function actSurface(id: StageSetId, deck: DeckLayout, y: number) {
  const { cx, cz, w, d } = deck.plane;
  const { x0, z0 } = deck.bounds;
  const rim = actOutline(id, deck);
  const vertices = [cx, y, cz],
    uv = [0.5, 0.5],
    indices: number[] = [];
  rim.forEach(([x, z], i) => {
    const dx = (x - cx) / (w / 2),
      dz = (z - cz) / (d / 2);
    const power = id === "act2_freeze_frame" ? 4 : 6;
    const radius = (Math.abs(dx) ** power + Math.abs(dz) ** power) ** (-1 / power);
    const px = cx + (x - cx) * radius,
      pz = cz + (z - cz) * radius;
    vertices.push(px, y, pz);
    uv.push((px - x0) / w, 1 - (pz - z0) / d);
    indices.push(0, ((i + 1) % rim.length) + 1, i + 1);
  });
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
  g.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

type Disc = { x: number; z: number; r: number };
const cache = new WeakMap<DeckLayout, Map<StageSetId, Disc[]>>();

// Inscribe overlapping circles by measuring the nearest point on every
// rim segment, including concave valleys between petals. No disc overhangs.
export function actDiscs(id: StageSetId, deck: DeckLayout) {
  let byAct = cache.get(deck);
  if (!byAct) cache.set(deck, (byAct = new Map()));
  const hit = byAct.get(id);
  if (hit) return hit;
  const rim = actOutline(id, deck);
  const discs: Disc[] = [];
  function inscribe(x: number, z: number) {
    let r = Infinity;
    rim.forEach(([a, b], i) => {
      const [c, d] = rim[(i + 1) % rim.length]!;
      const dx = c - a,
        dz = d - b;
      const t = Math.max(0, Math.min(1, ((x - a) * dx + (z - b) * dz) / (dx * dx + dz * dz)));
      r = Math.min(r, Math.hypot(x - a - t * dx, z - b - t * dz));
    });
    discs.push({ x, z, r: r - 0.002 });
  }
  const { cx, cz, w, d } = deck.plane;
  inscribe(cx, cz);
  for (let i = 0; i < 8; i++) inscribe(cx + w * 0.31 * Math.cos((tau * i) / 8), cz + d * 0.31 * Math.sin((tau * i) / 8));
  for (const [x, z] of rim) inscribe(cx + (x - cx) * 0.78, cz + (z - cz) * 0.78);
  for (const [x, z] of deck.posts) inscribe(x, z);
  byAct.set(id, discs);
  return discs;
}

export function insideActPlatform(id: StageSetId, deck: DeckLayout, x: number, z: number, margin = 0) {
  return actDiscs(id, deck).some((c) => Math.hypot(x - c.x, z - c.z) + margin <= c.r);
}
