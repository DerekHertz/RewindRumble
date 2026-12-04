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
 * along at the walker's pace (even at equal weight a 3 s hold ran one off from 4 units inside the rim). So an
 * idle chibi that a shove carries up to a brink, with nothing under the deck edge ahead of it, plants its feet:
 * contacts can no longer move it sideways until it does something itself (its own stick, an auto-run, a jump,
 * a launch, a toot or yeet). Only its own player or a scripted launch takes a chibi over the edge.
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
   * Standing on something with nothing driving it: no stick, no auto-run, no launch, toot or yeet window, not
   * parachuting or carried. Only such a chibi braces at a brink; anything else it does lets go at once.
   */
  idle: boolean;
}

/** Carried by the rocket, POOFed or otherwise not on its own feet: ordinary weight, no brace. */
export const OFF_FEET: FootingState = { steering: false, idle: false };

/** The stick's dead zone: under this |input| nothing is held. */
const STICK_DEAD_ZONE = 0.05;

/**
 * `LobbyChibi`'s footing this frame. `stick` is |input|; `busy` is anything scripted driving the body (an
 * auto-run, a launch, a toot or yeet window, a parachute).
 */
export function footingState(f: { stick: number; overVoid: boolean; grounded: boolean; busy: boolean }): FootingState {
  const held = f.stick > STICK_DEAD_ZONE;
  return { steering: held && !f.overVoid, idle: !held && !f.busy && f.grounded };
}

/** Below this horizontal speed a standing chibi is not being shoved anywhere. */
const SHOVED_SPEED = 0.05;

/** One chibi's weight and brace, updated every frame before it steers. */
export class Footing {
  private base = 0;
  private heavy = false;
  private braced = false;

  get isBraced(): boolean {
    return this.braced;
  }

  /**
   * `voidAhead(dx, dz)`: true when there is nothing under the point `CHIBI_RADIUS` ahead along the unit heading
   * (`brinkAhead` casts it in the scene). Only asked while an idle chibi is being shoved.
   */
  update(body: FootedBody, state: FootingState, voidAhead: (dx: number, dz: number) => boolean): void {
    if (state.steering !== this.heavy) {
      // Read while no extra mass is set, so it is the capsule's own.
      if (!this.heavy && this.base === 0) this.base = body.mass();
      this.heavy = state.steering;
      body.setAdditionalMass(state.steering ? this.base * (STEER_WEIGHT - 1) : 0, true);
    }
    let brace = false;
    if (state.idle) {
      if (this.braced) brace = true;
      else {
        const v = body.linvel();
        const speed = Math.hypot(v.x, v.z);
        brace = speed > SHOVED_SPEED && voidAhead(v.x / speed, v.z / speed);
      }
    }
    if (brace === this.braced) return;
    this.braced = brace;
    // A locked axis ignores contact impulses but still integrates the body's own velocity, so stop it first.
    if (brace) body.setLinvel({ x: 0, y: body.linvel().y, z: 0 }, true);
    body.setEnabledTranslations(!brace, true, !brace, true);
  }
}

/** Down-ray probe for `Footing.update`: nothing under the deck-level point `CHIBI_RADIUS` ahead of `body`. */
export function brinkAhead(
  world: RapierContext["world"],
  ray: InstanceType<RapierContext["rapier"]["Ray"]>,
  body: RapierRigidBody,
  dx: number,
  dz: number,
): boolean {
  const p = body.translation();
  ray.origin = { x: p.x + dx * CHIBI_RADIUS, y: p.y + 0.2, z: p.z + dz * CHIBI_RADIUS };
  return world.castRay(ray, 40, true, undefined, GROUND_RAY_GROUPS, undefined, body) === null;
}
