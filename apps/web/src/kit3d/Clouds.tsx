/**
 * Real 3D cel-shaded clouds: overlapping low-poly puffs merged into ONE vertex-coloured toon mesh (golden
 * belly → buttery middle → cream crown) plus ONE shared inverted-hull ink outline, like the island furniture.
 *
 * - `SkyClouds`: the horizon banks filling the sky around the stage (2 draw calls, gentle drift and bob).
 * - `CloudLedge`: the puffy foreground cloud by the island that chibis land and bounce on (2 draw calls; its
 *   Rapier collider lives with the lobby physics). It squashes whenever `pulse.at` is bumped.
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { hullGeometry, makeOutlineMaterial, makeToonMaterial, merge } from "./toon";
import { BACK, CAMERA_QUAT, fromRef } from "./stage";
import { RIGHT_SKIRT } from "./Island";

/** One puff: centre (x, y, z) and radius, in the cloud's own frame (y up). */
export type Puff = readonly [x: number, y: number, z: number, r: number];

const BELLY = new THREE.Color("#F4BE62");
const MIDDLE = new THREE.Color("#FFE2A0");
const CROWN = new THREE.Color("#FFF8EE");

/**
 * A band of the island's side the camera must always see past a cloud: the scallop skirt on the right face
 * (`RIGHT_SKIRT`), seen from a cloud placed at `origin` (world position of its local frame). `outline` is the
 * widest the cloud's ink hull is ever drawn (world units), `bob` how far the cloud bobs up or down, and `squash`
 * the most negative and most positive `ledgeScale` squash it ever plays: the clamp keeps every one of those
 * rendered states off the sightlines.
 */
export interface SkirtSight {
  readonly origin: readonly [number, number, number];
  readonly skirt: { readonly x: number; readonly bulge: number; readonly top: number; readonly bottom: number; readonly zBack: number };
  readonly outline?: number;
  readonly bob?: number;
  readonly squash?: readonly [lo: number, hi: number];
}

/** Clearance (world units) kept around every sightline to the skirt on top of the outline, bob and squash. */
const SIGHT_MARGIN = 0.04;
/** How far a camera ray drops / moves back (−z) per unit it travels toward −x (orthographic, so constant). */
const DROP = BACK.y / BACK.x;
const SLIDE = BACK.z / BACK.x;

/**
 * D-28: moves each puff (as a whole, so its triangles stay convex-clear) off the camera's sightlines to the skirt.
 * A puff whose sightlines all pass behind the back end of the scallop row is left alone; otherwise every vertex
 * is pushed above the highest ray that grazes the drips' top (puffs whose centre sees over them) or below the
 * lowest ray under their bulging tips (the rest). The cloud then never covers a scallop on screen.
 *
 * It holds for the cloud as drawn, not just its rest mesh: the clearance grows by the ink outline's reach (an
 * offset of `outline` in any direction shifts a ray's crossing by at most `outline * hypot(1, DROP or SLIDE)`)
 * and the bob, and every vertex is clamped at both squash extremes (`ledgeScale` stretches x / z and squeezes y
 * about the crown). A vertex's clearance is linear in the squash, so the two extremes cover every frame between.
 * Returns how far (world units) the clamp moved the puff's furthest vertex, so a puff it would shave to a
 * sliver or a flat wedge can be left out instead.
 */
function clearSkirt(g: THREE.BufferGeometry, centre: THREE.Vector3, sight: SkirtSight): number {
  const { origin: o, skirt: s } = sight;
  const front = s.x + s.bulge;
  const ink = sight.outline ?? 0;
  const bob = sight.bob ?? 0;
  const lift = SIGHT_MARGIN + bob + ink * Math.hypot(1, DROP);
  const back = SIGHT_MARGIN + ink * Math.hypot(1, SLIDE);
  const scales = (sight.squash ?? [0, 0]).map(ledgeScale);
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  /** Where the camera ray through local (x, y, z), drawn at scale `k`, crosses the drips' front plane: [height, depth]. */
  const hit = (x: number, y: number, z: number, k: readonly [number, number, number]): [number, number] => {
    const run = o[0] + k[0] * x - front;
    return [o[1] + k[1] * y - DROP * run, o[2] + k[2] * z - SLIDE * run];
  };
  let reaches = false;
  for (let i = 0; i < pos.count && !reaches; i++)
    reaches = scales.some((k) => hit(pos.getX(i), pos.getY(i), pos.getZ(i), k)[1] >= s.zBack - back);
  if (!reaches) return 0;
  let cut = 0;
  const over = hit(centre.x, centre.y, centre.z, [1, 1, 1])[0] > (s.top + s.bottom) / 2;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    // Over: clear of the drips' rim where it meets the face (rays dipping past it hit the grass box above).
    // Under: below their lowest point even at the front of the bulge.
    let next = y;
    for (const [kx, ky] of scales) {
      const wx = o[0] + kx * x;
      next = over
        ? Math.max(next, (s.top + lift + DROP * (wx - s.x) - o[1]) / ky)
        : Math.min(next, (s.bottom - lift + DROP * (wx - front) - o[1]) / ky);
    }
    cut = Math.max(cut, Math.abs(next - y));
    pos.setY(i, next);
  }
  return cut;
}

/**
 * A puff the skirt clamp would shave by more than this fraction of its radius is dropped, not flattened. The
 * lobby cloud's big centre crown puff loses only part of its belly (~0.64 r, to a plane seen edge-on, so a
 * straight inked underside on screen) and stays; its island-facing puffs would have to rise by more than their
 * whole radius into wedges, so they go.
 */
const MAX_CUT = 0.7;

/**
 * Merges `puffs` (low-segment spheres) into one cloud with a soft flattened belly at `floor` (and, for a
 * ledge, a gently domed walkable crown at `ceiling`), vertex-coloured by height. With `sight`, every puff also
 * keeps out of the camera's view of the island's scallop skirt (`clearSkirt`).
 */
export function cloudGeometry(
  puffs: readonly Puff[],
  opts: { seg?: [number, number]; floor?: number; ceiling?: number; sight?: SkirtSight } = {},
): THREE.BufferGeometry {
  const [w, h] = opts.seg ?? [6, 4];
  const centre = new THREE.Vector3();
  const parts = puffs.flatMap(([x, y, z, r]) => {
    const g = new THREE.SphereGeometry(r, w, h).toNonIndexed();
    g.deleteAttribute("uv");
    g.translate(x, y, z);
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      let v = pos.getY(i);
      if (opts.floor !== undefined && v < opts.floor) v = opts.floor + (v - opts.floor) * 0.22;
      if (opts.ceiling !== undefined && v > opts.ceiling) v = opts.ceiling + (v - opts.ceiling) * 0.3;
      pos.setY(i, v);
    }
    if (opts.sight && clearSkirt(g, centre.set(x, y, z), opts.sight) > MAX_CUT * r) {
      g.dispose();
      return [];
    }
    return [g];
  });
  const geo = merge(parts);
  for (const p of parts) p.dispose();
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  geo.computeVertexNormals();
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const t = (pos.getY(i) - lo) / Math.max(1e-3, hi - lo);
    if (t < 0.45) c.copy(BELLY).lerp(MIDDLE, t / 0.45);
    else c.copy(MIDDLE).lerp(CROWN, Math.min(1, (t - 0.45) / 0.35));
    colors.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geo;
}

/** A puffy bank `width` wide: a row of belly puffs with smaller and larger crowns on top (deterministic). */
export function cloudBank(width: number, height: number, seed: number): Puff[] {
  let s = seed * 9301 + 49297;
  const rand = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const puffs: Puff[] = [];
  const base = Math.max(3, Math.round(width / (height * 0.9)));
  for (let i = 0; i < base; i++) {
    const t = base === 1 ? 0.5 : i / (base - 1);
    const edge = 1 - Math.abs(t - 0.5) * 2;
    const r = height * (0.42 + edge * 0.18 + rand() * 0.08);
    puffs.push([(t - 0.5) * (width - r * 1.6), r * 0.55, (rand() - 0.5) * height * 0.3, r]);
  }
  const crowns = Math.max(1, base - 2);
  for (let i = 0; i < crowns; i++) {
    const t = crowns === 1 ? 0.5 : 0.15 + (i / (crowns - 1)) * 0.7;
    const edge = 1 - Math.abs(t - 0.5) * 2;
    const r = height * (0.48 + edge * 0.22 + rand() * 0.1);
    puffs.push([(t - 0.5) * width * 0.7 + (rand() - 0.5) * 0.3, height * (0.55 + edge * 0.25), (rand() - 0.5) * height * 0.2, r]);
  }
  return puffs;
}

/**
 * Sky banks in the 1376 × 768 reference frame: [px, py, width, height] (world units), behind the stage. D-28:
 * every bank sits in open sky, clear of the grand (largest-tier) island's whole silhouette on screen: top-left
 * and top-centre above the bunting, top-right and right of the moon, and the big bank low on the right, below
 * the deck's front-right rim (`Clouds.test.ts`).
 */
export const SKY_BANKS: ReadonlyArray<readonly [number, number, number, number]> = [
  [90, 130, 4.0, 1.2],
  [600, 95, 3.4, 1.0],
  [990, 128, 4.6, 1.35],
  [1310, 300, 4.2, 1.25],
  [1080, 720, 7.5, 1.7],
  [1290, 560, 4.2, 1.3],
];

export function SkyClouds({ aspect, center = [0, 0, 0] }: { aspect: number; center?: readonly [number, number, number] }) {
  const built = useMemo(() => {
    const parts = SKY_BANKS.map(([px, py, w, h], i) => {
      const g = cloudGeometry(cloudBank(w, h, i + 1), { floor: h * 0.12 });
      g.applyQuaternion(CAMERA_QUAT);
      const p = fromRef(px, py, -50, aspect);
      g.translate(p.x + center[0], p.y + center[1], p.z + center[2]);
      return g;
    });
    const body = merge(parts);
    for (const p of parts) p.dispose();
    return { body, hull: hullGeometry(body) };
    // `center` is a stable tuple per scene; spread so a new array with the same values doesn't rebuild.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aspect, center[0], center[1], center[2]]);
  const mats = useMemo(() => ({ toon: makeToonMaterial(), ink: makeOutlineMaterial(2.2) }), []);
  useEffect(
    () => () => {
      built.body.dispose();
      built.hull.dispose();
      mats.toon.dispose();
      mats.ink.dispose();
    },
    [built, mats],
  );
  const ref = useRef<THREE.Group>(null);
  useFrame((state) => {
    const g = ref.current;
    if (!g) return;
    const t = state.clock.elapsedTime;
    g.position.x = Math.sin(t * 0.12) * 0.35;
    g.position.y = Math.sin(t * 0.31) * 0.12;
  });
  return (
    <group ref={ref}>
      <mesh geometry={built.body} material={mats.toon} renderOrder={-1} />
      <mesh geometry={built.hull} material={mats.ink} renderOrder={-1} />
    </group>
  );
}

/** Belly depth of the walkable cloud, as a share of its smaller half-footprint. */
const LEDGE_BELLY = 1.05;

/** The walkable cloud's squash `since` seconds after a bounce: a damped wobble, 0.22 at impact, then at rest. */
export function ledgeSquash(since: number): number {
  return since >= 0 && since < 1.2 ? Math.exp(-since * 5) * Math.cos(since * 22) * 0.22 : 0;
}

/** The cloud's [x, y, z] scale (about its crown) at squash `q`: wider and flatter, or narrower and taller. */
export function ledgeScale(q: number): [number, number, number] {
  return [1 + q * 0.5, 1 - q, 1 + q * 0.5];
}

/** The most negative (the rebound stretch) and most positive (the impact) squash the cloud ever plays. */
export const LEDGE_SQUASH: readonly [number, number] = (() => {
  let [lo, hi] = [0, 0];
  for (let i = 0; i <= 12_000; i++) {
    const q = ledgeSquash(i / 10_000);
    lo = Math.min(lo, q);
    hi = Math.max(hi, q);
  }
  // Sampling every 0.1 ms lands within 1e-6 of the true extremes; round outward past them.
  return [lo - 1e-4, hi + 1e-4];
})();

/** The walkable cloud's lazy breathing bob (world units, either way). */
export const LEDGE_BOB = 0.03;
/** The walkable cloud's ink outline, in screen pixels. */
export const LEDGE_OUTLINE_PX = 2.6;
/**
 * World units per screen pixel at the smallest TV the lobby supports (640 × 640) on the grand deck tier, its
 * widest view (`Clouds.test.ts` pins it against the real tier cameras): the ink outline is drawn widest there.
 */
export const LEDGE_MAX_WORLD_PER_PX = 0.07;

/** Puffs of the walkable foreground cloud: a `hx` × `hz` footprint whose crown sits at y = 0. */
export function ledgePuffs(hx: number, hz: number): Puff[] {
  const puffs: Puff[] = [];
  const r = Math.min(hx, hz) * 0.78;
  for (const [u, v, k] of [
    // D-28: the island-facing (−x) half is slimmer and tucked inside the footprint, so the cloud's art never
    // draws over the deck or its grass lip on screen (`Clouds.test.ts` checks every vertex on every tier).
    [-0.32, -0.4, 0.74],
    [0.5, -0.45, 0.85],
    [-0.3, 0.45, 0.72],
    [0.55, 0.4, 0.95],
    [0.16, 0, 1.0],
    [-0.52, 0.05, 0.46],
    [0.8, -0.05, 0.58],
  ] as const) {
    puffs.push([u * hx, -r * k * 0.62, v * hz, r * k]);
  }
  return puffs;
}

/** The walkable cloud's body (crown at y = 0) placed at `at` (world crown centre), exactly as `CloudLedge` draws it. */
export function ledgeCloudGeometry(hx: number, hz: number, at: readonly [number, number, number]): THREE.BufferGeometry {
  const sight: SkirtSight = { origin: at, skirt: RIGHT_SKIRT, outline: LEDGE_OUTLINE_PX * LEDGE_MAX_WORLD_PER_PX, bob: LEDGE_BOB, squash: LEDGE_SQUASH };
  return cloudGeometry(ledgePuffs(hx, hz), { seg: [8, 6], floor: -Math.min(hx, hz) * LEDGE_BELLY, ceiling: 0.06, sight });
}

export function CloudLedge({ position, hx, hz, pulse }: { position: readonly [number, number, number]; hx: number; hz: number; pulse: { at: number } }) {
  const [px, py, pz] = position;
  const built = useMemo(() => {
    const body = ledgeCloudGeometry(hx, hz, [px, py, pz]);
    return { body, hull: hullGeometry(body) };
  }, [hx, hz, px, py, pz]);
  const mats = useMemo(() => ({ toon: makeToonMaterial(), ink: makeOutlineMaterial(LEDGE_OUTLINE_PX) }), []);
  useEffect(
    () => () => {
      built.body.dispose();
      built.hull.dispose();
      mats.toon.dispose();
      mats.ink.dispose();
    },
    [built, mats],
  );
  const ref = useRef<THREE.Group>(null);
  useFrame((state) => {
    const g = ref.current;
    if (!g) return;
    // Squash-and-wobble after every bounce, otherwise a lazy breathing bob.
    g.scale.set(...ledgeScale(ledgeSquash((performance.now() - pulse.at) / 1000)));
    g.position.y = position[1] + Math.sin(state.clock.elapsedTime * 1.4) * LEDGE_BOB;
  });
  return (
    <group ref={ref} position={[position[0], position[1], position[2]]}>
      <mesh geometry={built.body} material={mats.toon} />
      <mesh geometry={built.hull} material={mats.ink} />
    </group>
  );
}
