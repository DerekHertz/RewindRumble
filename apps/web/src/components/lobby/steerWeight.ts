/**
 * Issue #88: a chibi whose player holds the stick shoves through a packed crowd.
 *
 * Every chibi is the same dynamic capsule, and a reveal scatter packs a crowd `MIN_SPOT_GAP` (0.9) apart: 0.06
 * between 0.84-wide capsules, often with cousins hopped onto their heads. Steering only sets the walker's own
 * velocity, so to move at all it must shove a column of equally heavy cousins, whose grip on the deck (and the
 * weight of anyone standing on them) cancels the push: an interior chibi walked 0.1–0.8 units in a 1.2 s hold
 * instead of ~6. While the stick is held the walker weighs `STEER_WEIGHT` standing chibis. Steering, jumps,
 * gravity and every scripted launch set velocities directly, so mass changes only how hard it bumps others.
 */
export const STEER_WEIGHT = 8;

/** The slice of a Rapier rigid body this needs. */
export interface Weighable {
  mass(): number;
  setAdditionalMass(mass: number, wakeUp: boolean): void;
}

/** One chibi's weight: ordinary while idle, `STEER_WEIGHT` times that while its player steers. */
export class SteerWeight {
  private base = 0;
  private heavy = false;

  /** Call every frame with whether a held stick is steering the body. */
  update(body: Weighable, steering: boolean): void {
    if (steering === this.heavy) return;
    // Read while no extra mass is set, so it is the capsule's own.
    if (!this.heavy && this.base === 0) this.base = body.mass();
    this.heavy = steering;
    body.setAdditionalMass(steering ? this.base * (STEER_WEIGHT - 1) : 0, true);
  }
}
