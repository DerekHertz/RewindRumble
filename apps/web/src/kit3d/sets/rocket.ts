/**
 * Act 4's thermos rocket, as pure math: where it stands on the gold vault launchpad, how it lifts off once
 * the co-op launch fires, who counts as riding its near fin, and the solved hop that peels each rider off
 * onto the foreground cloud a moment into the climb.
 */
import * as THREE from "three";
import { DECK_TOP } from "../Island";
import { ACT_LEDGE, solveLaunch, type Ledge } from "../../components/lobby/layout";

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

/** Pad rumble amplitude: big while it's unstable, then a launch shudder. */
export function rocketShake(stability: number, t: number | null): number {
  const wobble = (1 - stability) * 0.07;
  if (t === null) return wobble;
  return t < LIFT_DELAY ? 0.09 : Math.max(0.02, 0.09 - (t - LIFT_DELAY) * 0.05);
}

/** True when a chibi's feet at `p` are aboard: on the near fin, the cap, or clinging to the body above the pad. */
export function ridingRocket(p: { x: number; y: number; z: number }): boolean {
  const dx = p.x - ROCKET.x;
  const dz = p.z - ROCKET.z;
  const onFin = Math.abs(dx) < ROCKET.finHalfX + 0.45 && dz > 0 && dz < ROCKET.radius + ROCKET.finLen + 0.45;
  const onBody = Math.hypot(dx, dz) < ROCKET.radius + 0.5;
  return (onFin || onBody) && p.y > ROCKET.padTop + 0.6;
}

/** The peel hop from `from` (world) down onto the foreground cloud's crown. */
export function peelLaunch(from: THREE.Vector3, ledge: Ledge = ACT_LEDGE, i = 0): { v: THREE.Vector3; flightMs: number } {
  // Spread several riders across the crown so they don't land in a stack.
  const off = ((i % 3) - 1) * 0.7;
  const target = new THREE.Vector3(ledge.x + off * 0.7, ledge.top, ledge.z - off * 0.7);
  return solveLaunch(from, target, PEEL_VY);
}
