import type { RapierContext, RapierRigidBody } from "@react-three/rapier";
import { CHIBI_RADIUS } from "./layout";
import { CHIBI_GROUPS, GROUND_RAY_GROUPS, LIVE_HOLD_GROUPS, LIVE_RUN_GROUPS } from "../../kit3d/islandColliders";

export const STEER_WEIGHT = 8;

/** The slice of a Rapier rigid body this needs. */
export interface FootedBody {
  mass(): number;
  setAdditionalMass(mass: number, wakeUp: boolean): void;
  setEnabledTranslations(x: boolean, y: boolean, z: boolean, wakeUp: boolean): void;
  linvel(): { x: number; y: number; z: number };
  setLinvel(v: { x: number; y: number; z: number }, wakeUp: boolean): void;
}

/** What the chibi is doing this frame. */
export interface FootingState {
  /** A held stick or an auto-run steers it (not over the void). */
  steering: boolean;
  /**
   * Its own player or script moves it this frame: a held stick, an auto-run, a launch, a toot or yeet window, a
   * parachute or the rocket. (Its own jump is `Footing.drive`.)
   */
  driven: boolean;
  /** Standing on something (`isGrounded`). */
  grounded: boolean;
}

/** Carried by the rocket: ordinary weight, moved by the scene. */
export const OFF_FEET: FootingState = { steering: false, driven: true, grounded: false };

/** The stick's dead zone: under this |input| nothing is held. */
const STICK_DEAD_ZONE = 0.05;

/**
 * `LobbyChibi`'s footing this frame. `stick` is the length of the stick it steers with (`steerFrame`); `busy` is
 * anything scripted driving the body (an auto-run, a launch, a toot or yeet window, a parachute).
 */
export function footingState(f: { stick: number; overVoid: boolean; grounded: boolean; busy: boolean }): FootingState {
  const held = f.stick > STICK_DEAD_ZONE;
  return { steering: held && !f.overVoid, driven: held || f.busy, grounded: f.grounded };
}

/** Below this horizontal speed a chibi is not going anywhere. */
const SHOVED_SPEED = 0.05;

/** One chibi's weight and brace, updated every frame before it steers. */
export class Footing {
  private base = 0;
  private heavy = false;
  private braced = false;
  /**
   * It is still carried by motion it made itself (a stick it let go of, its own jump, a launch), until it
   * stands still on something. Such a chibi coasts, jumps and falls exactly as it would without a brace.
   */
  private ownMotion = false;

  get isBraced(): boolean {
    return this.braced;
  }

  /** Its own jump (`runtime.jump`): from take-off to standing still again, it moves itself. */
  drive(): void {
    this.ownMotion = true;
  }

  /**
   * `dt` is the time until the next update. `voidAhead(dx, dz, ahead)`: true when there is nothing under the
   * point `ahead` along the unit heading (`brinkAhead` casts it in the scene). Only asked while contacts move a
   * chibi nobody drives.
   */
  update(body: FootedBody, state: FootingState, dt: number, voidAhead: (dx: number, dz: number, ahead: number) => boolean): void {
    if (state.steering !== this.heavy) {
      // Read while no extra mass is set, so it is the capsule's own.
      if (!this.heavy && this.base === 0) this.base = body.mass();
      this.heavy = state.steering;
      body.setAdditionalMass(state.steering ? this.base * (STEER_WEIGHT - 1) : 0, true);
    }
    const v = body.linvel();
    const speed = Math.hypot(v.x, v.z);
    if (state.driven) this.ownMotion = true;
    else if (this.ownMotion && state.grounded && speed <= SHOVED_SPEED) this.ownMotion = false;
    let brace = false;
    if (!this.ownMotion) {
      // One radius past where this frame's speed takes it before the next look: a fast hit can't skip the brink.
      brace = this.braced || (speed > SHOVED_SPEED && voidAhead(v.x / speed, v.z / speed, CHIBI_RADIUS + speed * dt));
    }
    if (brace === this.braced) return;
    this.braced = brace;
    // A locked axis ignores contact impulses but still integrates the body's own velocity, so stop it first.
    // Up and down stay free: a lifted chibi falls straight back to where it stood.
    if (brace) body.setLinvel({ x: 0, y: v.y, z: 0 }, true);
    body.setEnabledTranslations(!brace, true, !brace, true);
  }
}

/** The slice of `AutoRun` (`kit3d/sets/choreo`) a frame steers with. */
export interface FrameRunner {
  readonly active: boolean;
  /** The Hot Seat spot it holds, if any. */
  readonly holding: readonly [number, number] | null;
  step(from: readonly [number, number], now: number, grounded: boolean, vy: number): { x: number; z: number; stuck: boolean } | null;
  settle(from: readonly [number, number], now: number, grounded: boolean, speed: number): void;
}

/** The slice of a Rapier collider `steerFrame` sets the groups of. */
export interface GroupedCollider {
  collisionGroups(): number;
  setCollisionGroups(groups: number): void;
}

/** A chibi's collision groups: running to a Hot Seat spot it holds, it touches no other chibi (`LIVE_RUN_GROUPS`). */
export function chibiGroups(run: Pick<FrameRunner, "active" | "holding">): number {
  if (!run.holding) return CHIBI_GROUPS;
  return run.active ? LIVE_RUN_GROUPS : LIVE_HOLD_GROUPS;
}

/**
 * `LobbyChibi`'s stick this frame, with its footing for it. A held phone stick wins. With it idle, an auto-run steers
 * (and asks `jump` for a hop when it is stuck) unless a launch owns the body; a chibi shoved off the Hot Seat spot it
 * holds starts one back first (`AutoRun.settle`), and its collider joins the live-pick groups (`chibiGroups`). The
 * footing then weighs the stick the
 * chibi really steers with: an auto-runner boxed in by idle cousins shoves through them like a held stick (#88). A
 * light one hopped instead and wedged between their heads for the rest of its run (DER-127).
 */
export function steerFrame(
  footing: Footing,
  body: FootedBody,
  collider: GroupedCollider,
  f: {
    input: { x: number; z: number };
    autoRun: FrameRunner;
    at: readonly [number, number];
    vy: number;
    now: number;
    grounded: boolean;
    overVoid: boolean;
    /** Anything scripted drives the body (`footingState`). */
    busy: boolean;
    /** A launch owns the body: no auto-run steering. */
    launching: boolean;
    dt: number;
    voidAhead: (dx: number, dz: number, ahead: number) => boolean;
    jump: () => void;
  },
): { x: number; z: number } {
  let stick = { x: f.input.x, z: f.input.z };
  if (Math.hypot(stick.x, stick.z) <= STICK_DEAD_ZONE && !f.launching) {
    if (!f.autoRun.active) {
      const v = body.linvel();
      f.autoRun.settle(f.at, f.now, f.grounded, Math.hypot(v.x, v.z));
    }
  }
  if (Math.hypot(stick.x, stick.z) <= STICK_DEAD_ZONE && f.autoRun.active && !f.launching) {
    const run = f.autoRun.step(f.at, f.now, f.grounded, f.vy);
    if (run) {
      stick = { x: run.x, z: run.z };
      if (run.stuck) f.jump();
    }
  }
  const groups = chibiGroups(f.autoRun);
  if (collider.collisionGroups() !== groups) collider.setCollisionGroups(groups);
  const state = footingState({ stick: Math.hypot(stick.x, stick.z), overVoid: f.overVoid, grounded: f.grounded, busy: f.busy });
  footing.update(body, state, f.dt, f.voidAhead);
  return stick;
}

/** Down-ray probe for `Footing.update`: nothing under the deck-level point `ahead` of `body` along the heading. */
export function brinkAhead(
  world: RapierContext["world"],
  ray: InstanceType<RapierContext["rapier"]["Ray"]>,
  body: RapierRigidBody,
  dx: number,
  dz: number,
  ahead: number,
): boolean {
  const p = body.translation();
  ray.origin = { x: p.x + dx * ahead, y: p.y + 0.2, z: p.z + dz * ahead };
  return world.castRay(ray, 40, true, undefined, GROUND_RAY_GROUPS, undefined, body) === null;
}
