/**
 * Act 4's thermos rocket, as pure math: where it stands on the gold vault launchpad, how it lifts off once
 * the co-op launch fires, who counts as riding its near fin, and the solved hop that peels each rider off
 * onto the foreground cloud a moment into the climb.
 */
import * as THREE from "three";
import { DECK_TOP } from "../Island";
import { ACT_LEDGE, onCloudTop, solveLaunch, type Ledge } from "../../components/lobby/layout";

/** Launchpad centre (island-local), its rim top and the rocket's body radius. */
export const ROCKET = {
  x: -4.6,
  z: -1.9,
  padR: 1.45,
  padTop: DECK_TOP + 0.4,
  radius: 0.72,
  /** Body height from the pad top to the cap. */
  height: 3.2,
  /** The near fin sticks out toward `+z` (the open front-left lane): its walkable top. */
  finTop: DECK_TOP + 0.4 + 1.25,
  finLen: 1.0,
  finHalfX: 0.34,
} as const;

/** Rumble on the pad before it climbs (s). */
export const LIFT_DELAY = 0.7;
/** Climb acceleration (u/s²). */
export const LIFT_ACCEL = 9;
/** Riders let go this long after the launch fires (s). */
export const PEEL_AT = 1.55;
/** Upward kick of a peel hop: a short arc down onto the cloud. */
export const PEEL_VY = 4.5;
/** Past this the rocket is gone (above the frame). */
export const ROCKET_GONE_Y = 60;
/** Where a gone rocket (and its colliders) parks: far above the frame. */
export const ROCKET_AWAY = 200;

/** Height the rocket has climbed `t` s after the launch fired. */
export function rocketLift(t: number): number {
  if (t <= LIFT_DELAY) return 0;
  const s = t - LIFT_DELAY;
  return Math.min(ROCKET_GONE_Y, 0.5 * LIFT_ACCEL * s * s);
}

/** Climb speed (u/s) `t` s after the launch fired. */
export function rocketClimbSpeed(t: number): number {
  return t <= LIFT_DELAY || rocketLift(t) >= ROCKET_GONE_Y ? 0 : LIFT_ACCEL * (t - LIFT_DELAY);
}

/**
 * The rocket's colliders are solid only while it stands on its pad (`lift` 0). In flight the scene poses its
 * riders, and the fin climbs faster than a peel hop (`PEEL_VY`), so a solid fin would ram the peeled rider.
 */
export function rocketSolid(lift: number): boolean {
  return lift <= 0;
}

/** Pad rumble amplitude: big while it's unstable, then a launch shudder. */
export function rocketShake(stability: number, t: number | null): number {
  const wobble = (1 - stability) * 0.07;
  if (t === null) return wobble;
  return t < LIFT_DELAY ? 0.09 : Math.max(0.02, 0.09 - (t - LIFT_DELAY) * 0.05);
}

/** The near fin's z span (island-local): from where it leaves the body to its tip. */
export const FIN_Z0 = ROCKET.z + ROCKET.radius - 0.05;
export const FIN_Z1 = FIN_Z0 + ROCKET.finLen;

/**
 * True when a chibi's feet at `p` are aboard: standing on the near fin's top (not the gantry steps in front
 * of its tip, which are lower and further out), or up on the body / cap above the fin.
 */
export function ridingRocket(p: { x: number; y: number; z: number }): boolean {
  const dx = p.x - ROCKET.x;
  const onFin = Math.abs(dx) < ROCKET.finHalfX + 0.3 && p.z > FIN_Z0 - 0.1 && p.z < FIN_Z1 + 0.15 && p.y > ROCKET.finTop - 0.25 && p.y < ROCKET.finTop + 0.6;
  const onBody = Math.hypot(dx, p.z - ROCKET.z) < ROCKET.radius + 0.35 && p.y > ROCKET.finTop - 0.25;
  return onFin || onBody;
}

/** The peel hop from `from` (world) down onto the foreground cloud's crown. */
export function peelLaunch(from: THREE.Vector3, ledge: Ledge = ACT_LEDGE, i = 0): { v: THREE.Vector3; flightMs: number } {
  // Spread several riders across the crown so they don't land in a stack.
  const off = ((i % 3) - 1) * 0.7;
  const target = new THREE.Vector3(ledge.x + off * 0.7, ledge.top, ledge.z - off * 0.7);
  return solveLaunch(from, target, PEEL_VY);
}

/** The scene flies a peel hop on its solved arc and lets the rider go this long (s) before it meets the crown. */
export const PEEL_RELEASE_EARLY = 1 / 30;

/**
 * The velocity a peeled rider is let go with, just above the crown: the arc's falling speed only. The arc has
 * already carried it over its landing spot; its ~17 u/s of sideways speed would skid it off the (nearly
 * frictionless) cloud unless a rendered frame happened to catch the touchdown, which under load none does.
 */
export function peelRelease(arcVel: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3(0, arcVel.y, 0);
}

/**
 * Slowest fall (u/s, downward) that still reads as a rider supported by the cloud: resting on it, sliding or
 * bouncing off it. The peel arc meets the crown far faster than this, so a rider merely passing through the
 * cloud's height band in free fall never counts.
 */
export const CLOUD_CONTACT_VY = -1.2;

/**
 * True once a peeled rider really landed on the foreground cloud: let go of the peel arc (`released`), feet on
 * the crown, and no longer falling at free-fall speed (the collider has caught it, or it is bouncing up off it).
 */
export function hasLandedOnCloud(p: { x: number; y: number; z: number }, vel: { y: number }, ledge: Ledge, released: boolean): boolean {
  return released && onCloudTop(p, ledge) && vel.y >= CLOUD_CONTACT_VY;
}
