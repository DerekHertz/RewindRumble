/**
 * #112 Sync Squads control gestures as pure functions, so every gesture is unit-tested without a DOM and
 * the components stay thin pointer-event shells. Touch + mouse (Pointer Events); no device motion.
 *
 * Angles are degrees with 0 = straight up and clockwise positive (screen coordinates, y down).
 */

/** Angle of (x, y) around (cx, cy): 0 = up, 90 = right, ±180 = down. */
export function angleAround(cx: number, cy: number, x: number, y: number): number {
  return (Math.atan2(x - cx, cy - y) * 180) / Math.PI;
}

/** Smallest signed step from `from` to `to`, in (-180, 180]. */
export function angleDelta(from: number, to: number): number {
  let d = (to - from) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

// ---------------------------------------------------------------------------
// Crank: grab the handle and spin; one full turn (either way) counts.
// ---------------------------------------------------------------------------

export interface CrankGrab {
  cx: number;
  cy: number;
  last: number;
  /** Unwrapped degrees turned since the grab (sign = direction). */
  total: number;
}

export function crankGrab(cx: number, cy: number, x: number, y: number): CrankGrab {
  return { cx, cy, last: angleAround(cx, cy, x, y), total: 0 };
}

/** Pointer moved: adds the swept angle. A jump across the hub (> 150° in one event) is ignored as noise. */
export function crankMove(g: CrankGrab, x: number, y: number): CrankGrab {
  const now = angleAround(g.cx, g.cy, x, y);
  const d = angleDelta(g.last, now);
  return { ...g, last: now, total: Math.abs(d) > 150 ? g.total : g.total + d };
}

/** Completed full turns since the grab. */
export function crankTurns(g: CrankGrab): number {
  return Math.floor(Math.abs(g.total) / 360);
}

// ---------------------------------------------------------------------------
// Lever: pull the handle down its slot past the catch.
// ---------------------------------------------------------------------------

/** How far down the slot the handle must travel to count as pulled. */
export const LEVER_CATCH = 0.72;

export function leverProgress(startY: number, y: number, travelPx: number): number {
  if (travelPx <= 0) return 0;
  return Math.min(1, Math.max(0, (y - startY) / travelPx));
}

export function leverYanked(progress: number): boolean {
  return progress >= LEVER_CATCH;
}

// ---------------------------------------------------------------------------
// Hold pad: keep a finger on it for two whole seconds (the phone times the hold).
// ---------------------------------------------------------------------------

export const HOLD_MS = 2000;

export function holdProgress(pressedAt: number, now: number): number {
  return Math.min(1, Math.max(0, (now - pressedAt) / HOLD_MS));
}

export function holdDone(pressedAt: number, now: number): boolean {
  return now - pressedAt >= HOLD_MS;
}

/** What a hold did: nothing pressed, still going, completed (send it), or let go too soon. */
export type HoldStep = "idle" | "holding" | "done" | "early";

/**
 * One pad's hold, completed by whichever comes first: the progress poll or the release. Judging the release by
 * its own timestamp means a full 2s hold let go between two polls still counts (PR #61 fix 6); each press
 * completes at most once.
 */
export function createHold() {
  let pressedAt: number | null = null;
  const settle = (now: number, released: boolean): HoldStep => {
    if (pressedAt === null) return "idle";
    if (holdDone(pressedAt, now)) {
      pressedAt = null;
      return "done";
    }
    if (!released) return "holding";
    pressedAt = null;
    return "early";
  };
  return {
    /** `false` when already held (a second pointer or a key repeat). */
    press(now: number): boolean {
      if (pressedAt !== null) return false;
      pressedAt = now;
      return true;
    },
    poll: (now: number) => settle(now, false),
    release: (now: number) => settle(now, true),
    /** Drop a live hold without settling it (focus lost, unmount). */
    cancel() {
      pressedAt = null;
    },
    progress: (now: number) => (pressedAt === null ? 0 : holdProgress(pressedAt, now)),
  };
}
