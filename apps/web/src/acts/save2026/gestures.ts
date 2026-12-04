/**
 * D-30 Mission Control gadget gestures as pure functions, so every gesture is unit-tested without a DOM and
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
// Crank: grab the handle and spin; every full turn (either way) counts.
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

/**
 * One crank's running count. Turns add up across grabs (and Enter / Space presses) until the crank sits
 * idle for [`BURST_IDLE_MS`], exactly like a squeeze burst, so "CRANK 3 TIMES" done as three one-turn drags
 * still reaches 3. Each finished grab or key press returns the running total to send (the server accepts
 * any count at or above the order's); `0` means nothing new to send.
 */
export function createCrank() {
  let banked = 0;
  let lastAt = -Infinity;
  let grab: CrankGrab | null = null;
  const add = (turns: number, now: number) => {
    banked = Math.min(SQUEEZE_MAX, banked + turns);
    lastAt = now;
    return banked;
  };
  return {
    /** Pointer down on the crank centred at (cx, cy). */
    grab(cx: number, cy: number, x: number, y: number, now: number): void {
      if (now - lastAt >= BURST_IDLE_MS) banked = 0;
      grab = crankGrab(cx, cy, x, y);
      lastAt = now;
    },
    /** Pointer moved: the running total to show (`null` when not grabbed) and the degrees swept this grab. */
    move(x: number, y: number, now: number): { turns: number; swept: number } | null {
      if (!grab) return null;
      grab = crankMove(grab, x, y);
      lastAt = now;
      return { turns: banked + crankTurns(grab), swept: grab.total };
    },
    /** Pointer up: banks this grab's whole turns and returns the running total to send (0: none). */
    release(now: number): number {
      if (!grab) return 0;
      const t = crankTurns(grab);
      grab = null;
      lastAt = now;
      return t > 0 ? add(t, now) : 0;
    },
    /** Enter / Space: one whole turn; returns the running total to send. */
    turn(now: number): number {
      if (now - lastAt >= BURST_IDLE_MS) banked = 0;
      return add(1, now);
    },
    /** The count the crank shows: 0 once it has sat idle for the window. */
    shown(now: number): number {
      return grab || now - lastAt < BURST_IDLE_MS ? banked : 0;
    },
    /**
     * An order boundary (one appeared, or was done, missed or called off): the count starts over, including
     * the turns of a grab still in progress, so turns made for no order (or an earlier one) never count.
     */
    reset(): void {
      banked = 0;
      if (grab) grab = { ...grab, total: 0 };
    },
  };
}

// ---------------------------------------------------------------------------
// Lever: pull the handle down its slot past the catch.
// ---------------------------------------------------------------------------

/** How far down the slot the handle must travel to count as YANKED. */
export const LEVER_CATCH = 0.72;

export function leverProgress(startY: number, y: number, travelPx: number): number {
  if (travelPx <= 0) return 0;
  return Math.min(1, Math.max(0, (y - startY) / travelPx));
}

export function leverYanked(progress: number): boolean {
  return progress >= LEVER_CATCH;
}

// ---------------------------------------------------------------------------
// Big red button: hold it down for two whole seconds.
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
 * One button's hold, completed by whichever comes first: the progress poll or the release. Judging the release by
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
    progress: (now: number) => (pressedAt === null ? 0 : holdProgress(pressedAt, now)),
  };
}

// ---------------------------------------------------------------------------
// Squeeze toy: tap it N times; the burst is sent once the taps stop.
// ---------------------------------------------------------------------------

/**
 * Quiet time that ends a squeeze burst (and sends its count) or a crank's running count. Long enough that a
 * slow tapper can go "3… pause… 2" and still land on 5.
 */
export const BURST_IDLE_MS = 1500;
export const SQUEEZE_IDLE_MS = BURST_IDLE_MS;
export const SQUEEZE_MAX = 99;

export interface SqueezeBurst {
  taps: number;
  lastAt: number;
}

export const NO_SQUEEZE: SqueezeBurst = { taps: 0, lastAt: 0 };

/** One squeeze. A tap after the burst went quiet starts a new burst. */
export function squeezeTap(b: SqueezeBurst, now: number): SqueezeBurst {
  const fresh = b.taps === 0 || now - b.lastAt >= SQUEEZE_IDLE_MS;
  return { taps: Math.min(SQUEEZE_MAX, (fresh ? 0 : b.taps) + 1), lastAt: now };
}

/** The burst is over and should be sent. */
export function squeezeDue(b: SqueezeBurst, now: number): boolean {
  return b.taps > 0 && now - b.lastAt >= SQUEEZE_IDLE_MS;
}

// ---------------------------------------------------------------------------
// Dial: a knob that sweeps 270° (0 at lower-left, 10 at lower-right).
// ---------------------------------------------------------------------------

export const DIAL_MIN = 0;
export const DIAL_MAX = 10;
export const DIAL_SWEEP = 270;

export function clampDial(n: number): number {
  if (!Number.isFinite(n)) return DIAL_MIN;
  return Math.min(DIAL_MAX, Math.max(DIAL_MIN, Math.round(n)));
}

/** Knob rotation for `value` (-135° … +135°). */
export function dialAngle(value: number): number {
  return (clampDial(value) / DIAL_MAX) * DIAL_SWEEP - DIAL_SWEEP / 2;
}

/** The value a pointer at `angle` points to; the dead zone at the bottom pins to the end on its side. */
export function dialFromAngle(angle: number): number {
  const a = angleDelta(0, angle);
  const half = DIAL_SWEEP / 2;
  if (a <= -half) return DIAL_MIN;
  if (a >= half) return DIAL_MAX;
  return clampDial(((a + half) / DIAL_SWEEP) * DIAL_MAX);
}

// ---------------------------------------------------------------------------
// Wire: drag the plug and drop it on a socket.
// ---------------------------------------------------------------------------

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Index of the socket the plug was dropped on (generous: 24px slop around each), else -1. */
export function socketAt(sockets: readonly Box[], x: number, y: number, slop = 24): number {
  let best = -1;
  let bestD = Infinity;
  sockets.forEach((b, i) => {
    if (x < b.left - slop || x > b.right + slop || y < b.top - slop || y > b.bottom + slop) return;
    const d = Math.hypot(x - (b.left + b.right) / 2, y - (b.top + b.bottom) / 2);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}
