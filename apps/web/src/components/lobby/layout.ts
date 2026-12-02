/**
 * `/tv` world layout. Unlike the /3d-kit postcard (placed by screen position), the live lobby is a real
 * physics world: the island sits at the origin and the QR slab floats up-right of it — near enough that a
 * running double-jump clears the gap (a single jump can't), high enough to read as the cel_01 composition
 * through the iso camera. `layout.test.ts` pins that reachability.
 */
import * as THREE from "three";
import { DECK, DECK_TOP } from "../../kit3d/Island";
import { chaosQuaternion, SLAB, SLAB_THICK, type SlabPose } from "../../kit3d/QrSlab";
import { BACK, RIGHT, UP } from "../../kit3d/stage";

/** Screen-right and into-the-screen on the ground plane (phone "up" walks away from the camera). */
export const GROUND_RIGHT = new THREE.Vector3(RIGHT.x, 0, RIGHT.z).normalize();
export const GROUND_AWAY = new THREE.Vector3(-BACK.x, 0, -BACK.z).normalize();

/** Lobby physics: world gravity, run speed and the (double-)jump launch speed. */
export const GRAVITY = 22;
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

/** Camera look-at: frames the island lower-left and the slab right of centre (cel_01 composition). */
export const CAMERA_TARGET: readonly [number, number, number] = (() => {
  const t = new THREE.Vector3().addScaledVector(RIGHT, 9.6).addScaledVector(UP, 3.4);
  return [t.x, t.y, t.z] as const;
})();

/** Chibi card height (world units) on the TV: figure ≈ 2.9 units tall, head ≈ 1.6 across. */
export const CHIBI_HEIGHT = 5.2;

/** Toward the camera on the ground plane. */
const GROUND_NEAR = GROUND_AWAY.clone().negate();

/**
 * Deterministic spawn spots in screen terms — (screen-right, toward-camera) on the deck — so arrivals line
 * up side by side across the open front of the deck instead of hiding behind each other along the view axis.
 */
const SPAWNS: ReadonlyArray<readonly [number, number]> = [
  [-4.2, 1.4], [-1.4, 1.4], [1.4, 1.4], [4.2, 1.4],
  [0, -1.2], [2.8, -1.2], [-2.8, -1.2],
  [-2.4, 3.4], [0, 3.4], [2.4, 3.4],
  [0.7, -3.2], [2.6, -3.2],
];

/** Spawn spot `index` (wrapping), `height` above the origin so the chibi drops onto the deck. */
export function spawnPoint(index: number, height = 5): THREE.Vector3 {
  const [r, t] = SPAWNS[index % SPAWNS.length]!;
  return new THREE.Vector3().addScaledVector(GROUND_RIGHT, r).addScaledVector(GROUND_NEAR, t).setY(height);
}

/** A random point above the deck for parachute drops (players may land on the sofa or table: fun). */
export function randomDeckPoint(height: number): THREE.Vector3 {
  return new THREE.Vector3((Math.random() * 2 - 1) * (DECK - 1), height, (Math.random() * 2 - 1) * (DECK - 1));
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
