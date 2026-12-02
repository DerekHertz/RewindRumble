/**
 * `/tv` world layout. Unlike the /3d-kit postcard (placed by screen position), the live lobby is a real
 * physics world: the island sits at the origin and the QR slab floats up-right of it — near enough that a
 * running double-jump clears the gap (a single jump can't), high enough to read as the cel_01 composition
 * through the iso camera. `layout.test.ts` pins that reachability.
 */
import * as THREE from "three";
import { clearOfFurniture, DECK_BOUNDS, DECK_TOP, onDeck } from "../../kit3d/Island";
import { LOBBY_GRAVITY, RESPAWN_Y } from "../../lib/lobbyMath";
import { chaosQuaternion, SLAB, SLAB_THICK, type SlabPose } from "../../kit3d/QrSlab";
import { BACK, RIGHT, UP } from "../../kit3d/stage";

/** Screen-right and into-the-screen on the ground plane (phone "up" walks away from the camera). */
export const GROUND_RIGHT = new THREE.Vector3(RIGHT.x, 0, RIGHT.z).normalize();
export const GROUND_AWAY = new THREE.Vector3(-BACK.x, 0, -BACK.z).normalize();

/** Lobby physics: world gravity, run speed and the (double-)jump launch speed. */
export const GRAVITY = LOBBY_GRAVITY;
export const RUN_SPEED = 5.4;
export const JUMP_SPEED = 10.5;
/** Minimum time between the ground jump and the double jump. */
export const JUMP_COOLDOWN_MS = 380;

export const SLAB_SCALE = 1.1;
/** How far the slab's top face sits above the deck (at its centre). */
export const SLAB_RISE = 3;
/** Half-size of the slab in world units (rim included). */
export const SLAB_HALF = (SLAB * SLAB_SCALE) / 2;
export const SLAB_TOP_OFFSET = (SLAB_THICK * SLAB_SCALE) / 2;

/** Chaos pose of the slab: 13.7 units screen-right and 2.7 units "north" of the island, top `SLAB_RISE` above the deck. */
export const SLAB_POSE: SlabPose = {
  position: new THREE.Vector3()
    .addScaledVector(GROUND_RIGHT, 13.7)
    .addScaledVector(GROUND_AWAY, 2.7)
    .setY(DECK_TOP + SLAB_RISE - SLAB_TOP_OFFSET),
  quaternion: chaosQuaternion(),
  scale: SLAB_SCALE,
};

/**
 * World units visible top-to-bottom on `/tv`: a touch wider than the kit's 20 so the roomier island fits
 * between the title card, the roster dock and the QR slab.
 */
export const TV_VIEW_HEIGHT = 22;

/**
 * Camera look-at: frames the island lower-left and the slab right of centre (cel_01 composition), with
 * the deck's front tip above the roster dock and the back post below the title card.
 */
export const CAMERA_TARGET: readonly [number, number, number] = (() => {
  const t = new THREE.Vector3().addScaledVector(RIGHT, 7.4).addScaledVector(UP, 2.8);
  return [t.x, t.y, t.z] as const;
})();

/** Chibi card height (world units) on the TV: figure ≈ 2.9 units tall, head ≈ 1.6 across. */
export const CHIBI_HEIGHT = 5.2;

/** Toward the camera on the ground plane. */
const GROUND_NEAR = GROUND_AWAY.clone().negate();

/** Open deck right of the coffee table: spawns line up around it and fallers respawn over it. */
const OPEN_DECK: readonly [number, number] = [0.9, 1.3];

/**
 * Deterministic spawn spots in screen terms — (screen-right, toward-camera) from `OPEN_DECK` — so arrivals
 * line up side by side across the open deck instead of hiding behind each other along the view axis.
 */
const SPAWNS: ReadonlyArray<readonly [number, number]> = [
  [-4.2, 1.6], [-1.4, 1.6], [1.4, 1.6], [4.2, 0.4],
  [0, -1.2], [2.8, -1.6], [-4.4, -0.2],
  [-2.4, 3.6], [0, 3.6], [2.2, 2.6],
  [0.7, -3.4], [2.6, -3.6],
];

const fromOpenDeck = (right: number, near: number) =>
  new THREE.Vector3(OPEN_DECK[0], 0, OPEN_DECK[1]).addScaledVector(GROUND_RIGHT, right).addScaledVector(GROUND_NEAR, near);

/** Spawn spot `index` (wrapping), `height` above the origin so the chibi drops onto the deck. */
export function spawnPoint(index: number, height = 5): THREE.Vector3 {
  const [r, t] = SPAWNS[index % SPAWNS.length]!;
  return fromOpenDeck(r, t).setY(height);
}

/** A random point above the deck for parachute drops (players may land on the sofa or table: fun). */
export function randomDeckPoint(height: number): THREE.Vector3 {
  const { x0, x1, z0, z1 } = DECK_BOUNDS;
  return new THREE.Vector3(x0 + 1 + Math.random() * (x1 - x0 - 2), height, z0 + 1 + Math.random() * (z1 - z0 - 2));
}

/** Jitter radius around `OPEN_DECK` for respawns, so several fallers never stack on one spot. */
export const RESPAWN_JITTER = 1.6;
/** How far the respawn search may widen when the preferred ring is crowded. */
const RESPAWN_WIDE_JITTER = 2.8;
/** Vertical gap between stacked drops when no clear spot exists: taller than a chibi plus half a prop. */
export const RESPAWN_STAGGER = 2.6;

/** A body already in (or reserved for) the world: XZ footprint radius `r`, reference height `y`. */
export interface Occupant {
  x: number;
  y: number;
  z: number;
  r: number;
}

export interface RespawnRequest {
  /** Footprint radius of the body dropping in. */
  radius: number;
  /** Live chibis and props plus spots already handed out this frame. */
  occupied?: readonly Occupant[];
  rand?: () => number;
  height?: number;
}

/**
 * The world's respawn picker: a drop spot for body `self` (excluded from the occupants) with footprint
 * `radius`, clear of every live chibi and prop and of spots already handed out this frame.
 */
export type Respawner = (self: { handle: number }, radius: number) => THREE.Vector3;

const gap = (x: number, z: number, radius: number, o: Occupant) => Math.hypot(x - o.x, z - o.z) - (o.r + radius);

/**
 * Where a POOF!ed chibi or prop drops back in: `height` above a clear spot on the open deck, jittered within
 * `RESPAWN_JITTER` (widening to `RESPAWN_WIDE_JITTER` when crowded). Every candidate must be on the deck,
 * clear of furniture and at least `radius` clear of every occupant's footprint. When no candidate is, the
 * roomiest one is used and the drop is staggered upward so it never starts inside a body near its height.
 */
export function respawnPoint({ radius, occupied = [], rand = Math.random, height = RESPAWN_Y }: RespawnRequest): THREE.Vector3 {
  let best: { x: number; z: number; room: number } | null = null;
  for (let i = 0; i < 24; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * (i < 12 ? RESPAWN_JITTER : RESPAWN_WIDE_JITTER);
    const x = OPEN_DECK[0] + Math.cos(a) * r;
    const z = OPEN_DECK[1] + Math.sin(a) * r;
    if (!onDeck(x, z, 0.8) || !clearOfFurniture(x, z, 0.6)) continue;
    const room = occupied.reduce((min, o) => Math.min(min, gap(x, z, radius, o)), Infinity);
    if (room >= 0) return new THREE.Vector3(x, height, z);
    if (!best || room > best.room) best = { x, z, room };
  }
  const { x, z } = best ?? { x: OPEN_DECK[0], z: OPEN_DECK[1] };
  let y = height;
  const overlapping = occupied.filter((o) => gap(x, z, radius, o) < 0).sort((p, q) => p.y - q.y);
  for (const o of overlapping) if (Math.abs(o.y - y) < RESPAWN_STAGGER) y = o.y + RESPAWN_STAGGER;
  return new THREE.Vector3(x, y, z);
}

const inv = new THREE.Matrix4();
const m = new THREE.Matrix4();
const one = new THREE.Vector3(1, 1, 1);

/** World → slab-local (unscaled world units): x/z across the face, y = height above the slab centre plane. */
export function toSlabLocal(world: THREE.Vector3, bob: number, out: THREE.Vector3): THREE.Vector3 {
  m.compose(SLAB_POSE.position.clone().setY(SLAB_POSE.position.y + bob), SLAB_POSE.quaternion, one);
  inv.copy(m).invert();
  return out.copy(world).applyMatrix4(inv);
}

/** True when a body at slab-local `p` is standing on (or hovering just above) the slab face. */
export function isRidingSlab(p: THREE.Vector3): boolean {
  const half = SLAB_HALF + 0.35;
  return Math.abs(p.x) <= half && Math.abs(p.z) <= half && p.y > SLAB_TOP_OFFSET - 0.3 && p.y < SLAB_TOP_OFFSET + 2.4;
}
