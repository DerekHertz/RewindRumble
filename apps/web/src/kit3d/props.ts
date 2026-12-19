/**
 * Loose living-room props for `/tv`: three plump throw cushions, a giant striped beach ball, a chunky wooden
 * party die, a gift box and a popcorn tub. Each is its own Rapier body, but all of them are baked into ONE
 * merged toon geometry (vertices tagged with `aBody`) plus ONE ink hull, so the whole set costs 2 draw calls.
 *
 * Geometry is authored around each body's centre of mass; `LOOSE_PROPS` carries the matching physics.
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { CREAM } from "./look";
import { merge, part, rigidHullGeometry, tagBody } from "./toon";

export type PropCollider =
  | { kind: "ball"; radius: number }
  | { kind: "cuboid"; half: [number, number, number] }
  | { kind: "cylinder"; halfHeight: number; radius: number };

export interface LooseProp {
  name: string;
  /** Rest spot on the island (island-local x, z); `y` is the body centre above the deck surface. */
  at: [number, number];
  y: number;
  collider: PropCollider;
  mass: number;
  restitution: number;
  friction: number;
}

const BALL_R = 0.68;

/** The set, in body-index order (the `aBody` tag of each prop's vertices). */
export const LOOSE_PROPS: readonly LooseProp[] = [
  { name: "coral cushion", at: [-2.2, 5.4], y: 0.22, collider: { kind: "cuboid", half: [0.55, 0.2, 0.55] }, mass: 0.25, restitution: 0.35, friction: 0.7 },
  {
    name: "sunbeam cushion",
    at: [3.6, 6.2],
    y: 0.22,
    collider: { kind: "cuboid", half: [0.55, 0.2, 0.55] },
    mass: 0.25,
    restitution: 0.35,
    friction: 0.7,
  },
  { name: "mint cushion", at: [4.58, 4.45], y: 0.22, collider: { kind: "cuboid", half: [0.55, 0.2, 0.55] }, mass: 0.25, restitution: 0.35, friction: 0.7 },
  { name: "beach ball", at: [-0.2, 5.8], y: BALL_R, collider: { kind: "ball", radius: BALL_R }, mass: 0.14, restitution: 0.78, friction: 0.5 },
  // Front-right of the open deck: nearer the camera than the first arrivals, so nobody stands in front of it.
  { name: "party die", at: [4.15, 2.75], y: 0.42, collider: { kind: "cuboid", half: [0.42, 0.42, 0.42] }, mass: 0.35, restitution: 0.25, friction: 0.6 },
  { name: "gift box", at: [-4.5, 5.7], y: 0.38, collider: { kind: "cuboid", half: [0.44, 0.38, 0.44] }, mass: 0.3, restitution: 0.3, friction: 0.7 },
  // Sits on the coffee table: the first chibi to bump the table knocks it flying.
  {
    name: "popcorn tub",
    at: [-1.75, 1.85],
    y: 1.29 + 0.4,
    collider: { kind: "cylinder", halfHeight: 0.4, radius: 0.36 },
    mass: 0.2,
    restitution: 0.3,
    friction: 0.6,
  },
  ...[
    [-1, 0],
    [0, 0],
    [1, 0],
    [-0.5, 1],
    [0.5, 1],
    [0, 2],
  ].map(([column = 0, row = 0], i): LooseProp => ({
    name: "gold cup " + i,
    at: [2.6 + column * 0.56, 4.6],
    y: 0.3 + row * 0.6,
    collider: { kind: "cylinder", radius: 0.27, halfHeight: 0.3 },
    mass: 0.09,
    friction: 0.7,
    restitution: 0.08,
  })),
];

function cup() {
  const shell = part(new THREE.CylinderGeometry(0.18, 0.27, 0.59, 12), "#F9A325", [0, 0, 0]);
  const lip = part(new THREE.TorusGeometry(0.26, 0.025, 4, 12), "#FFE796", [0, -0.27, 0], [Math.PI / 2, 0, 0]);
  return { body: [shell, lip], outlined: [shell] };
}

/** XZ footprint radius of a prop's collider (its bounding circle seen from above). */
export function footprintRadius(c: PropCollider): number {
  switch (c.kind) {
    case "ball":
      return c.radius;
    case "cuboid":
      return Math.hypot(c.half[0], c.half[2]);
    case "cylinder":
      return c.radius;
    default: {
      const exhaustive: never = c;
      return exhaustive;
    }
  }
}

/** Colour each triangle of a non-indexed geometry by `pick(centroid)`. */
export function paintFaces(geo: THREE.BufferGeometry, pick: (c: THREE.Vector3) => string): THREE.BufferGeometry {
  const pos = geo.getAttribute("position");
  const color = geo.getAttribute("color") as THREE.BufferAttribute;
  const c = new THREE.Vector3();
  const col = new THREE.Color();
  for (let i = 0; i < pos.count; i += 3) {
    c.set(
      (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3,
      (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3,
      (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3,
    );
    col.set(pick(c));
    for (let k = 0; k < 3; k++) color.setXYZ(i + k, col.r, col.g, col.b);
  }
  return geo;
}

export function cushion(hex: string, tuft: string): { body: THREE.BufferGeometry[]; outlined: THREE.BufferGeometry[] } {
  const pillow = new THREE.SphereGeometry(0.62, 9, 6);
  pillow.scale(1, 0.36, 1);
  const shell = part(pillow, hex, [0, 0, 0]);
  const button = part(new THREE.SphereGeometry(0.08, 5, 3), tuft, [0, 0.21, 0]);
  return { body: [shell, button], outlined: [shell] };
}

export function beachBall(): { body: THREE.BufferGeometry[]; outlined: THREE.BufferGeometry[] } {
  const stripes = [TOY_RAMPS.coral[500], CREAM, TOY_RAMPS.sky[500], TOY_RAMPS.sunbeam[500], TOY_RAMPS.mint[500], CREAM];
  const ball = paintFaces(part(new THREE.SphereGeometry(BALL_R, 12, 8), CREAM, [0, 0, 0]), (c) => {
    if (Math.abs(c.y) > BALL_R * 0.86) return CREAM;
    const a = (Math.atan2(c.z, c.x) + Math.PI) / (Math.PI * 2);
    return stripes[Math.floor(a * stripes.length) % stripes.length]!;
  });
  return { body: [ball], outlined: [ball] };
}

/** Pip centres per face as (u, v) in [-1, 1] face space. */
const PIPS: Record<number, ReadonlyArray<readonly [number, number]>> = {
  1: [[0, 0]],
  2: [[-0.5, -0.5], [0.5, 0.5]],
  3: [[-0.5, -0.5], [0, 0], [0.5, 0.5]],
  4: [[-0.5, -0.5], [0.5, 0.5], [-0.5, 0.5], [0.5, -0.5]],
  5: [[-0.5, -0.5], [0.5, 0.5], [-0.5, 0.5], [0.5, -0.5], [0, 0]],
  6: [[-0.5, -0.6], [-0.5, 0], [-0.5, 0.6], [0.5, -0.6], [0.5, 0], [0.5, 0.6]],
};

export function partyDie(): { body: THREE.BufferGeometry[]; outlined: THREE.BufferGeometry[] } {
  const S = 0.84;
  const cube = part(new RoundedBoxGeometry(S, S, S, 1, 0.13), "#FFF8EE", [0, 0, 0]);
  const pips: THREE.BufferGeometry[] = [];
  // Opposite faces sum to 7, like a real die: +Y 1 / −Y 6, +X 2 / −X 5, +Z 3 / −Z 4.
  const faces: Array<[number, THREE.Vector3, THREE.Euler]> = [
    [1, new THREE.Vector3(0, 1, 0), new THREE.Euler(-Math.PI / 2, 0, 0)],
    [6, new THREE.Vector3(0, -1, 0), new THREE.Euler(Math.PI / 2, 0, 0)],
    [2, new THREE.Vector3(1, 0, 0), new THREE.Euler(0, Math.PI / 2, 0)],
    [5, new THREE.Vector3(-1, 0, 0), new THREE.Euler(0, -Math.PI / 2, 0)],
    [3, new THREE.Vector3(0, 0, 1), new THREE.Euler(0, 0, 0)],
    [4, new THREE.Vector3(0, 0, -1), new THREE.Euler(0, Math.PI, 0)],
  ];
  const disc = new THREE.CircleGeometry(0.075, 8);
  for (const [n, normal, rot] of faces) {
    const q = new THREE.Quaternion().setFromEuler(rot);
    for (const [u, v] of PIPS[n]!) {
      const local = new THREE.Vector3(u * S * 0.3, v * S * 0.3, 0).applyQuaternion(q);
      const at = normal
        .clone()
        .multiplyScalar(S / 2 + 0.004)
        .add(local);
      // Low amber outer edge around the emissive pip.
      pips.push(part(new THREE.RingGeometry(0.074, 0.109, 8), "#F79525", [at.x, at.y, at.z], [rot.x, rot.y, rot.z]));
      pips.push(part(disc.clone(), "#FFB328", [at.x, at.y, at.z], [rot.x, rot.y, rot.z], 2.4));
    }
  }
  return { body: [cube, ...pips], outlined: [cube] };
}

export function giftBox(): { body: THREE.BufferGeometry[]; outlined: THREE.BufferGeometry[] } {
  const box = part(new RoundedBoxGeometry(0.86, 0.74, 0.86, 1, 0.08), TOY_RAMPS.berry[500], [0, 0, 0]);
  const ribbonA = part(new THREE.BoxGeometry(0.9, 0.78, 0.18), TOY_RAMPS.sunbeam[500], [0, 0, 0]);
  const ribbonB = part(new THREE.BoxGeometry(0.18, 0.78, 0.9), TOY_RAMPS.sunbeam[500], [0, 0, 0]);
  const loop = new THREE.SphereGeometry(0.16, 6, 4);
  loop.scale(1.2, 0.7, 0.6);
  const bowL = part(loop.clone(), TOY_RAMPS.sunbeam[500], [-0.14, 0.45, 0], [0, 0, 0.5]);
  const bowR = part(loop.clone(), TOY_RAMPS.sunbeam[500], [0.14, 0.45, 0], [0, 0, -0.5]);
  return { body: [box, ribbonA, ribbonB, bowL, bowR], outlined: [box, bowL, bowR] };
}

export function popcornTub(): { body: THREE.BufferGeometry[]; outlined: THREE.BufferGeometry[] } {
  const tub = paintFaces(part(new THREE.CylinderGeometry(0.4, 0.3, 0.8, 10, 1, false), CREAM, [0, 0, 0]), (c) => {
    if (Math.abs(c.y) > 0.39) return CREAM;
    const a = (Math.atan2(c.z, c.x) + Math.PI) / (Math.PI * 2);
    return Math.floor(a * 10) % 2 === 0 ? TOY_RAMPS.coral[500] : CREAM;
  });
  const kernel = new THREE.SphereGeometry(0.14, 5, 4);
  const pops = [
    [0, 0.48, 0],
    [0.2, 0.44, 0.1],
    [-0.18, 0.45, 0.12],
    [0.05, 0.44, -0.2],
    [-0.12, 0.56, -0.06],
  ].map((p) => part(kernel.clone(), "#FFF3C4", p as [number, number, number]));
  return { body: [tub, ...pops], outlined: [tub, ...pops] };
}

export interface PropBuild {
  body: THREE.BufferGeometry;
  hull: THREE.BufferGeometry;
}

/** One toy's art, authored around its body centre. */
export type ToyArt = () => { body: THREE.BufferGeometry[]; outlined: THREE.BufferGeometry[] };

/** A stage set's loose toys: physics (in body-index order) plus matching art. At most `MAX_RIGID_BODIES`. */
export interface ToySet {
  props: readonly LooseProp[];
  art: readonly ToyArt[];
}

/** Toys merged: one toon body + one ink hull, every vertex tagged with its body index. */
export function buildToys(art: readonly ToyArt[]): PropBuild {
  const body: THREE.BufferGeometry[] = [];
  const outlined: THREE.BufferGeometry[] = [];
  art.forEach((build, i) => {
    const parts = build();
    for (const g of parts.body) body.push(tagBody(g, i));
    for (const g of parts.outlined) outlined.push(g);
  });
  return { body: merge(body), hull: rigidHullGeometry(merge(outlined)) };
}

/** The lobby living room's toys. */
export const LOBBY_TOYS: ToySet = {
  props: LOOSE_PROPS,
  art: [
    () => cushion(TOY_RAMPS.coral[300], TOY_RAMPS.coral[600]),
    () => cushion(TOY_RAMPS.sunbeam[300], TOY_RAMPS.sunbeam[600]),
    () => cushion(TOY_RAMPS.mint[300], TOY_RAMPS.mint[600]),
    beachBall,
    partyDie,
    giftBox,
    popcornTub,
    ...Array.from({ length: 6 }, () => cup),
  ],
};

/** All lobby props merged: one toon body + one ink hull, every vertex tagged with its body index. */
export function buildLooseProps(): PropBuild {
  if (LOBBY_TOYS.art.length !== LOOSE_PROPS.length) throw new Error("loose prop art/physics mismatch");
  return buildToys(LOBBY_TOYS.art);
}
