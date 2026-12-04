/**
 * `/tv` world layout. Unlike the /3d-kit postcard (placed by screen position), the live lobby is a real
 * physics world: the island sits at the origin and the QR slab floats up-right of it — near enough that a
 * running double-jump clears the gap (a single jump can't), high enough to read as the cel_01 composition
 * through the iso camera. Two easier routes up: the bouncy jump pad on the deck's back-right corner launches
 * a chibi in a solved arc onto the slab, and the puffy cloud ledge off the island's right edge bounces them
 * high enough that a double jump carries on to the slab. `layout.test.ts` pins all three routes.
 */
import * as THREE from "three";
import { clearOfFurniture, DECK_BOUNDS, DECK_TOP, ISLAND, JUMP_PAD, onDeck, type Rect } from "../../kit3d/Island";
import { LOBBY_GRAVITY, RESPAWN_Y } from "../../lib/lobbyMath";
import { blockBoxes, chaosQuaternion, FLAT_FILL, SLAB_THICK, type SlabPose } from "../../kit3d/QrSlab";
import { MOON_WORLD_RADIUS, SLAB_SCALE, type QrCity } from "../../kit3d/qrCity";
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
/**
 * `runtime.jump`'s air budget: given the air jumps spent and whether the chibi stands on something
 * (`jumpResets`), the new count, or null for no jump. Standing resets it; in the air one press is allowed.
 */
export const spendJump = (airJumps: number, standing: boolean): number | null => (standing ? 0 : airJumps >= 1 ? null : airJumps + 1);

export { MOON_WORLD_RADIUS, SLAB_SCALE };
/** How far the slab's top face sits above the deck (at its centre). */
export const SLAB_RISE = 3;
export const SLAB_TOP_OFFSET = (SLAB_THICK * SLAB_SCALE) / 2;

/** Chaos pose of the slab: 14.4 units screen-right and 2.9 units "north" of the island, top `SLAB_RISE` above the deck. */
export const SLAB_POSE: SlabPose = {
  position: new THREE.Vector3()
    .addScaledVector(GROUND_RIGHT, 14.4)
    .addScaledVector(GROUND_AWAY, 2.9)
    .setY(DECK_TOP + SLAB_RISE - SLAB_TOP_OFFSET),
  quaternion: chaosQuaternion(),
  scale: SLAB_SCALE,
};

/** World units visible top-to-bottom on `/tv`: a close, cozy framing of the big island and the QR slab. */
export const TV_VIEW_HEIGHT = 19.5;

/**
 * Camera look-at: frames the island lower-left and the slab right of centre (cel_01 composition), with
 * the deck's front tip above the roster dock and the back post below the title card.
 */
export const CAMERA_TARGET: readonly [number, number, number] = (() => {
  const t = new THREE.Vector3().addScaledVector(RIGHT, 5.6).addScaledVector(UP, 2.2);
  return [t.x, t.y, t.z] as const;
})();

/**
 * How much wider than the authored set cameras every tier frames. The base deck itself grew front-left in D-26
 * (`BASE_ISLAND`), so even the ≤ 8-player tier needs the nudge, or its front-left bunting post and rim slice off
 * the left edge at 1280×720.
 */
const BASE_FIT = 0.05;
/** Extra framing per unit of deck scale on top of `BASE_FIT` (keeps the grand tier's framing where it was). */
const TIER_FIT = 0.79;

/**
 * The camera for a deck tier (D-26): bigger decks grow front-left from the fixed back-right corner, so the view
 * widens (a taller `viewHeight`) and slides screen-left by about half the extra width, keeping the whole deck,
 * its bunting posts, the cloud ledge and the QR Moon in frame at 1280×720 (`d26.test.ts` pins the margins).
 */
export function tierCamera(
  base: { readonly target: readonly [number, number, number]; readonly viewHeight: number },
  scale: number,
): { target: readonly [number, number, number]; viewHeight: number } {
  const grow = BASE_FIT + (scale - 1) * TIER_FIT;
  const t = new THREE.Vector3(...base.target).addScaledVector(RIGHT, -grow * 11).addScaledVector(UP, grow * 2.5);
  return { target: [t.x, t.y, t.z] as const, viewHeight: base.viewHeight * (1 + grow * 1.05) };
}

/** A chibi's physics capsule [half-height, radius]: 1.84 tall, 0.84 across. */
export const CHIBI_CAPSULE: readonly [number, number] = [0.5, 0.42];
/** XZ footprint of a chibi's capsule. */
export const CHIBI_RADIUS = CHIBI_CAPSULE[1];

/** Chibi card height (world units) on the TV: figure ≈ 2.9 units tall, head ≈ 1.6 across. */
export const CHIBI_HEIGHT = 5.2;

/** Toward the camera on the ground plane. */
const GROUND_NEAR = GROUND_AWAY.clone().negate();

/** Open deck right of the coffee table: spawns line up around it and fallers respawn over it. */
export const OPEN_DECK: readonly [number, number] = [0.9, 1.3];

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
export function randomDeckPoint(height: number, rand = Math.random): THREE.Vector3 {
  const { x0, x1, z0, z1 } = DECK_BOUNDS;
  return new THREE.Vector3(x0 + 1 + rand() * (x1 - x0 - 2), height, z0 + 1 + rand() * (z1 - z0 - 2));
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
  /** True when (x, z) is clear of the active set's furniture by `margin` (default: the lobby living room). */
  clear?: (x: number, z: number, margin: number) => boolean;
  /** Where drops gather (default: the open deck right of the coffee table). */
  center?: readonly [number, number];
  /** The walkable deck of the current tier (default: the base deck). */
  bounds?: Rect;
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
export function respawnPoint({
  radius,
  occupied = [],
  rand = Math.random,
  height = RESPAWN_Y,
  clear = clearOfFurniture,
  center = OPEN_DECK,
  bounds = DECK_BOUNDS,
}: RespawnRequest): THREE.Vector3 {
  let best: { x: number; z: number; room: number } | null = null;
  for (let i = 0; i < 24; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * (i < 12 ? RESPAWN_JITTER : RESPAWN_WIDE_JITTER);
    const x = center[0] + Math.cos(a) * r;
    const z = center[1] + Math.sin(a) * r;
    if (!onDeck(x, z, 0.8, bounds) || !clear(x, z, 0.6)) continue;
    const room = occupied.reduce((min, o) => Math.min(min, gap(x, z, radius, o)), Infinity);
    if (room >= 0) return new THREE.Vector3(x, height, z);
    if (!best || room > best.room) best = { x, z, room };
  }
  const { x, z } = best ?? { x: center[0], z: center[1] };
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

/** One collider of the moon's kinematic body, in slab-local world units (centred at `position`). */
export type SlabCollider =
  | { kind: "deck"; halfHeight: number; radius: number; position: readonly [number, number, number] }
  | { kind: "step"; half: readonly [number, number, number]; position: readonly [number, number, number] };

/**
 * Every collider of the floating moon (`SlabBody`): the round deck, exactly the visible rim's radius with its
 * top face on the rim, then the dome's step columns standing on it (`blockBoxes`, all inside the rim).
 */
export function slabColliders(city: QrCity | null): SlabCollider[] {
  const s = SLAB_SCALE;
  const deck: SlabCollider = { kind: "deck", halfHeight: SLAB_TOP_OFFSET, radius: MOON_WORLD_RADIUS, position: [0, 0, 0] };
  const steps = (city ? blockBoxes(city) : []).map(
    ([x, z, hx, hz, h]): SlabCollider => ({ kind: "step", half: [hx * s, (h * s) / 2, hz * s], position: [x * s, SLAB_TOP_OFFSET + (h * s) / 2, z * s] }),
  );
  return [deck, ...steps];
}

/**
 * True when a body at slab-local `p` is standing on (or hovering just above) the round moon: within its rim
 * (plus a capsule's reach past it), so a spot off the disc never counts toward 👑 QR Moon Monarch.
 */
export function isRidingSlab(p: THREE.Vector3): boolean {
  return Math.hypot(p.x, p.z) <= MOON_WORLD_RADIUS + 0.35 && p.y > SLAB_TOP_OFFSET - 0.3 && p.y < SLAB_TOP_OFFSET + 2.4;
}

// ---------------------------------------------------------------------------
// Jump pad and cloud ledge: the easy routes onto the slab
// ---------------------------------------------------------------------------

/** A chibi's linear damping; flights below integrate it the way the physics world steps it. */
export const CHIBI_DAMPING = 0.3;
const STEP = 1 / 60;

/** Where a ballistic chibi launched from `from` with `v` is when it next falls through height `y` (null: never). */
export function flightTo(from: THREE.Vector3, v: THREE.Vector3, y: number): { at: THREE.Vector3; t: number; apex: number } | null {
  const p = from.clone();
  const vel = v.clone();
  let apex = p.y;
  for (let t = 0; t < 4; t += STEP) {
    vel.y -= GRAVITY * STEP;
    vel.multiplyScalar(1 / (1 + STEP * CHIBI_DAMPING));
    p.addScaledVector(vel, STEP);
    apex = Math.max(apex, p.y);
    if (vel.y < 0 && p.y <= y) return { at: p, t: t + STEP, apex };
  }
  return null;
}

/**
 * Where (and how fast) a ballistic chibi launched from `from` with `v` is `t` s later: the same integration as
 * `flightTo`, so a scripted hop flown with it follows the solved arc exactly.
 */
export function flightAt(from: THREE.Vector3, v: THREE.Vector3, t: number): { at: THREE.Vector3; vel: THREE.Vector3 } {
  const at = from.clone();
  const vel = v.clone();
  for (let s = 0; s + STEP <= t + 1e-9; s += STEP) {
    vel.y -= GRAVITY * STEP;
    vel.multiplyScalar(1 / (1 + STEP * CHIBI_DAMPING));
    at.addScaledVector(vel, STEP);
  }
  return { at, vel };
}

/** The jump pad in world space (the island sits at the origin), at deck level: it has no collider, so nobody trips on it. */
export const PAD_CENTER = new THREE.Vector3(JUMP_PAD.x, DECK_TOP, JUMP_PAD.z);
/** Launch speed straight up off the pad: a big, readable arc well above the slab top. */
export const PAD_VY = 15.5;

/** World top-face point a pad launch aims at: 30% of the way out from the moon's centre toward the island. */
function padTarget(): THREE.Vector3 {
  const local = toSlabLocal(PAD_CENTER, 0, new THREE.Vector3());
  const dir = new THREE.Vector3(local.x, 0, local.z).normalize();
  const aim = dir.multiplyScalar(MOON_WORLD_RADIUS * 0.3).setY(SLAB_TOP_OFFSET);
  return aim.applyQuaternion(SLAB_POSE.quaternion).add(SLAB_POSE.position);
}
export const PAD_TARGET = padTarget();

/**
 * Launch velocity off the pad from `from`: `PAD_VY` up plus the horizontal speed (solved against the damped
 * flight) that brings the chibi down on `PAD_TARGET`. `flightMs` is how long steering stays off.
 */
export function padLaunch(from: THREE.Vector3): { v: THREE.Vector3; flightMs: number } {
  return solveLaunch(from, PAD_TARGET, PAD_VY);
}

/**
 * Launch velocity from `from` with upward speed `vy` plus the horizontal speed (solved against the damped
 * flight) that brings a chibi down on `target`. `flightMs` is how long steering should stay off.
 */
export function solveLaunch(from: THREE.Vector3, target: THREE.Vector3, vy: number): { v: THREE.Vector3; flightMs: number } {
  const dx = target.x - from.x;
  const dz = target.z - from.z;
  const d = Math.hypot(dx, dz) || 1;
  let lo = 0;
  let hi = 30;
  let t = 1;
  for (let i = 0; i < 24; i++) {
    const s = (lo + hi) / 2;
    const hit = flightTo(from, new THREE.Vector3((dx / d) * s, vy, (dz / d) * s), target.y);
    if (!hit) break;
    t = hit.t;
    if (Math.hypot(hit.at.x - from.x, hit.at.z - from.z) < d) lo = s;
    else hi = s;
  }
  const s = (lo + hi) / 2;
  return { v: new THREE.Vector3((dx / d) * s, vy, (dz / d) * s), flightMs: Math.round(t * 1000) };
}

/** True when a chibi's feet at `p` are on the pad's cushion. */
export function onJumpPad(p: { x: number; y: number; z: number }): boolean {
  return Math.hypot(p.x - PAD_CENTER.x, p.z - PAD_CENTER.z) < JUMP_PAD.r - 0.05 && p.y < DECK_TOP + 0.35 && p.y > DECK_TOP - 0.1;
}

/**
 * The walkable foreground cloud just off the island's right edge (world space): crown at `top`, footprint
 * `hx` × `hz`. Its collider is a fixed cuboid whose top is the crown.
 */
export const CLOUD_LEDGE = { x: ISLAND.x1 + 3.3, z: -2.3, top: DECK_TOP + 0.95, hx: 1.85, hz: 1.4, hy: 0.5 } as const;

/** A walkable cloud: crown at `top`, footprint `hx` × `hz`, collider half-height `hy`. */
export interface Ledge {
  readonly x: number;
  readonly z: number;
  readonly top: number;
  readonly hx: number;
  readonly hz: number;
  readonly hy: number;
}

/**
 * During an act the foreground cloud floats off the island's front-right edge instead: still a hop from the
 * deck, but in the open band between the scoreboard pill and the act card (D-22), where the Act 4 rocket
 * peels its riders off and the Finale keeps its camera shutter. D-28: set far enough out (and forward) that,
 * on screen, its art never draws over the deck or the grass skirt on any tier (`Clouds.test.ts`).
 */
export const ACT_LEDGE: Ledge = { x: ISLAND.x1 + 4.9, z: 4.5, top: DECK_TOP + 0.95, hx: 1.85, hz: 1.4, hy: 0.5 };
/** Upward speed a landing on the cloud bounces back with: higher than a jump, so a double jump reaches the slab. */
export const CLOUD_BOUNCE = 12.5;

/** True when a chibi's feet at `p` are on the cloud's crown. */
export function onCloudTop(p: { x: number; y: number; z: number }, c: Ledge = CLOUD_LEDGE): boolean {
  return Math.abs(p.x - c.x) < c.hx + 0.3 && Math.abs(p.z - c.z) < c.hz + 0.3 && Math.abs(p.y - c.top) < 0.3;
}

/**
 * True when a speech bubble at NDC (`x`, `y`) — `bw` × `bh` px, centred — would overlap the snapped flat QR card,
 * which flies to the middle of a `w` × `h` px frame at `FLAT_FILL` of its shorter side. Loud bubbles hide there,
 * so a 😱 YEET! never covers a finder pattern while the room is scanning.
 */
export function overFlatQr(x: number, y: number, w: number, h: number, bw = 150, bh = 44): boolean {
  const half = (FLAT_FILL * Math.min(w, h)) / 2;
  return Math.abs(x * w * 0.5) < half + bw / 2 && Math.abs(y * h * 0.5) < half + bh / 2;
}
