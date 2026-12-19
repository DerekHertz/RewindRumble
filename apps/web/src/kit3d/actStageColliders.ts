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
  // Trim both adjoining chords and bridge them with a tangent quadratic.
  const corner = points[0]!;
  const trim = ([x, z]: Point): Point => {
    const t = Math.min(0.75, 1.35 / Math.hypot(x - corner[0], z - corner[1]));
    return [corner[0] + t * (x - corner[0]), corner[1] + t * (z - corner[1])];
  };
  const a = trim(points.at(-1)!),
    b = trim(points[1]!);
  const arc = Array.from({ length: 5 }, (_, i): Point => {
    const t = i / 4,
      u = 1 - t;
    return [a[0] * u * u + 2 * t * u * corner[0] + t * t * b[0], a[1] * u * u + 2 * t * u * corner[1] + t * t * b[1]];
  });
  return [...arc.slice(2), ...points.slice(1), ...arc.slice(0, 2)];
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

// Anchors shared by the solid work surfaces and their painted models.
export function galaColumn(deck: DeckLayout): Point {
  return [deck.bounds.x0 - 1, -1.9];
}
export function actDecorColliders(id: StageSetId, deck: DeckLayout) {
  const { cx, cz } = deck.plane,
    { x0, z0 } = deck.bounds;
  const wing = [x0 - 1.05, cz] as const;
  const rear = [cx, z0 - 1.24] as const;
  const box = ([x, z]: readonly number[], w: number, h: number, d: number) => ({
    position: [x!, 0.24 + h / 2, z!] as [number, number, number],
    args: [w / 2, h / 2, d / 2] as [number, number, number],
  });
  switch (id) {
    case "act1_receipts":
      return [box(wing, 0.87, 1.1, 1.6), box(rear, 3.5, 1.56, 0.85)];
    case "act2_freeze_frame":
      return [box(wing, 1.12, 1.4, 2.5)];
    case "act4_save_2026":
      return [box(wing, 1.1, 1.65, 3), box(rear, 3.1, 1.1, 0.8)];
    case "act3_hot_seat":
      return [box(wing, 0.96, 1.35, 1.3)];
    case "act5_wrapped_bingo":
      return [box(wing, 1.05, 1.1, 2.6), box(rear, 2, 1.14, 1)];
    case "finale_awards":
      return [box(wing, 1.18, 1.1, 2.4)];
    default:
      return [];
  }
}

export function insideActPlatform(id: StageSetId, deck: DeckLayout, x: number, z: number, margin = 0) {
  if (actDecorColliders(id, deck).some(({ position: [a, , b], args: [w, , d] }) => Math.abs(x - a) <= w + margin && Math.abs(z - b) <= d + margin))
    return false;
  return actDiscs(id, deck).some((c) => Math.hypot(x - c.x, z - c.z) + margin <= c.r);
}
