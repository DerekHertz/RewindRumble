/**
 * `/play` steering state, kept out of React so every way a press can end is testable without a DOM:
 * finger lifted, press cancelled by the browser, pointer capture lost, a second finger taking over, the tab
 * hidden or blurred, the controller switching Simple ↔ Full, or the pad unmounting. Whatever happens, the
 * avatar must end up with a zero move, never coasting on a stale vector.
 */
import { ARROW_HOP_MS, ARROW_VECTORS, MoveThrottle, stepRemainder, type ArrowDir, type MoveVec } from "./lobbyMath";

export interface SteerDeps {
  /** Sends a move to the room (x right, y away from the camera). */
  move: (v: MoveVec) => void;
  now?: () => number;
}

const ZERO: MoveVec = { x: 0, y: 0 };
const isZero = (v: MoveVec) => v.x === 0 && v.y === 0;

/**
 * Simple Mode arrow pad. Each finger is tracked by `pointerId`; the most recent finger still down steers,
 * so lifting the first finger hands steering to the second instead of stopping it. A quick tap still walks
 * for `SIMPLE_STEP_MS`. Cancellation (`cancel`, `releaseAll`) stops at once, and a finger it dropped can't
 * steer again by sliding: only a fresh `press` (a new pointerdown) starts walking.
 */
export class PadSteer {
  private readonly held = new Map<number, { dir: ArrowDir; at: number }>();
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private sent: MoveVec = ZERO;
  private readonly now: () => number;

  constructor(
    private readonly deps: SteerDeps,
    /** Called with the arrow currently lit (or null) whenever it changes. */
    private readonly onActive: (dir: ArrowDir | null) => void = () => {},
  ) {
    this.now = deps.now ?? (() => performance.now());
  }

  /** The direction being walked right now, if any. */
  get active(): ArrowDir | null {
    return this.latest()?.dir ?? null;
  }

  /** The arrow finger `pointerId` is holding, if it is down. */
  dirOf(pointerId: number): ArrowDir | null {
    return this.held.get(pointerId)?.dir ?? null;
  }

  /** A finger went down on (or slid onto) `dir`. */
  press(pointerId: number, dir: ArrowDir): void {
    this.clearTimer();
    const prev = this.held.get(pointerId);
    this.held.delete(pointerId);
    // A finger sliding between arrows keeps its original press time, so the tap minimum isn't re-armed.
    this.held.set(pointerId, { dir, at: prev?.at ?? this.now() });
    this.steer(ARROW_VECTORS[dir]);
    this.onActive(dir);
  }

  /**
   * A finger still down slid onto `dir`: turn that way. Ignored for a finger that isn't held (lifted,
   * cancelled, or dropped by `releaseAll` while it stayed on the glass), so jitter never restarts a walk.
   * Returns whether it turned.
   */
  slide(pointerId: number, dir: ArrowDir): boolean {
    const h = this.held.get(pointerId);
    if (!h || h.dir === dir) return false;
    this.press(pointerId, dir);
    return true;
  }

  /** A finger lifted normally: hand steering to another held finger, or finish the tap step, then stop. */
  release(pointerId: number): void {
    const h = this.held.get(pointerId);
    if (!h) return;
    this.held.delete(pointerId);
    const next = this.latest();
    if (next) {
      this.steer(ARROW_VECTORS[next.dir]);
      this.onActive(next.dir);
      return;
    }
    const wait = stepRemainder(this.now() - h.at);
    if (wait > 0) this.stopTimer = setTimeout(() => this.halt(), wait);
    else this.halt();
  }

  /** The browser took this press away (pointercancel, lost capture, finger slid off the pad): stop it now. */
  cancel(pointerId: number): void {
    if (!this.held.delete(pointerId)) return;
    const next = this.latest();
    if (next) {
      this.steer(ARROW_VECTORS[next.dir]);
      this.onActive(next.dir);
    } else {
      this.halt();
    }
  }

  /**
   * Tab hidden, window blurred, host transition, mode switched or unmounted: drop every finger and stop now.
   * Returns the dropped pointer ids so the caller can release any pointer capture they still hold.
   */
  releaseAll(): number[] {
    const dropped = [...this.held.keys()];
    this.held.clear();
    this.halt();
    return dropped;
  }

  private latest() {
    let last: { dir: ArrowDir; at: number } | undefined;
    for (const h of this.held.values()) last = h;
    return last;
  }

  private steer(v: MoveVec) {
    if (v.x === this.sent.x && v.y === this.sent.y) return;
    this.sent = v;
    this.deps.move(v);
  }

  private clearTimer() {
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = null;
  }

  private halt() {
    this.clearTimer();
    if (!isZero(this.sent)) {
      this.sent = ZERO;
      this.deps.move(ZERO);
    }
    this.onActive(null);
  }
}

/**
 * Full Mode move ring: one dragging finger steers smoothly (throttled); other fingers are ignored. Tapping
 * an arrow hops that way for `ARROW_HOP_MS`. Any interruption zeroes the move and clears a pending hop.
 */
export class RingSteer {
  private dragger: number | null = null;
  private hopTimer: ReturnType<typeof setTimeout> | null = null;
  private throttle = new MoveThrottle();
  private sent: MoveVec = ZERO;
  private readonly now: () => number;

  constructor(private readonly deps: SteerDeps) {
    this.now = deps.now ?? (() => performance.now());
  }

  /** True when `pointerId` is the finger steering the ring. */
  isDragger(pointerId: number): boolean {
    return this.dragger === pointerId;
  }

  /** Starts a drag for `pointerId` unless another finger already owns the ring. Returns true if it did. */
  grab(pointerId: number, v: MoveVec): boolean {
    if (this.dragger !== null && this.dragger !== pointerId) return false;
    this.clearHop();
    this.dragger = pointerId;
    this.drag(pointerId, v);
    return true;
  }

  drag(pointerId: number, v: MoveVec): void {
    if (pointerId !== this.dragger) return;
    const out = this.throttle.offer(v, this.now());
    if (out) this.send(out);
  }

  /** The dragging finger lifted, was cancelled or lost capture. Other fingers are ignored. */
  letGo(pointerId: number): void {
    if (pointerId !== this.dragger) return;
    this.dragger = null;
    const out = this.throttle.release(this.now());
    if (out) this.send(out);
    else if (!isZero(this.sent)) this.send(ZERO);
  }

  /** An arrow tap: walk `dir` for `ARROW_HOP_MS`, then stop. Ignored mid-drag; returns whether it hopped. */
  hop(dir: ArrowDir, onDone: () => void = () => {}): boolean {
    if (this.dragger !== null) return false;
    this.clearHop();
    this.send(ARROW_VECTORS[dir]);
    this.hopTimer = setTimeout(() => {
      this.hopTimer = null;
      this.throttle = new MoveThrottle();
      this.send(ZERO);
      onDone();
    }, ARROW_HOP_MS);
    return true;
  }

  /**
   * Tab hidden, window blurred, host transition, mode switched or unmounted: drop the drag and any hop, and
   * stop now. The dropped finger can't steer again until a fresh `grab`. Returns its pointer id (if any) so
   * the caller can release the pointer capture it still holds.
   */
  releaseAll(): number | null {
    const dropped = this.dragger;
    this.dragger = null;
    this.clearHop();
    this.throttle = new MoveThrottle();
    if (!isZero(this.sent)) this.send(ZERO);
    return dropped;
  }

  private clearHop() {
    if (this.hopTimer) clearTimeout(this.hopTimer);
    this.hopTimer = null;
  }

  private send(v: MoveVec) {
    this.sent = v;
    this.deps.move(v);
  }
}
