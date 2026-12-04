/**
 * How hard a chibi shoves and how hard it can be shoved (issue #88).
 *
 * Every chibi is the same dynamic capsule, and a reveal scatter packs a crowd `MIN_SPOT_GAP` (0.9) apart: 0.06
 * between 0.84-wide capsules, often with cousins hopped onto their heads. Steering only sets the walker's own
 * velocity, so to move at all it must shove a column of equally heavy cousins, whose grip on the deck (and the
 * weight of anyone standing on them) cancels the push: an interior chibi walked 0.1–0.8 units in a 1.2 s hold
 * instead of ~6. While the stick is held the walker weighs `STEER_WEIGHT` standing chibis. Steering, jumps,
 * gravity and every scripted launch set velocities directly, so mass changes only how hard it bumps others.
 *
 * A shove must part a crowd, never throw someone off the island. Pushed straight ahead, a lone cousin is driven
 * along at the walker's pace (even at equal weight a 3 s hold ran one off from 4 units inside the rim). So a chibi
 * whose own player or script is not moving it, and that contacts carry up to a brink with nothing under the deck
 * ahead of it, plants its feet: contacts can no longer move it sideways until it moves itself (its stick, an
 * auto-run, a jump, a launch, a toot or yeet, the rocket). Planting keys on who moves it, never on its feet
 * touching the deck: a walker jumping into a cousin lifts it, and a lifted cousin stays planted, falling straight
 * back down. Only its own player or a scripted launch takes a chibi over the edge.
 */
import type { RapierContext, RapierRigidBody } from "@react-three/rapier";
import { CHIBI_RADIUS } from "./layout";
import { GROUND_RAY_GROUPS } from "../../kit3d/islandColliders";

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
  /** A held stick steers it (not over the void). */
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
 * `LobbyChibi`'s footing this frame. `stick` is |input|; `busy` is anything scripted driving the body (an
 * auto-run, a launch, a toot or yeet window, a parachute).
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
