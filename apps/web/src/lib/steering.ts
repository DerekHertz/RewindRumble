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

/** A held steering key's compass direction. */
type KeyCompass = "up" | "down" | "left" | "right";

/** WASD and the arrow keys (by `KeyboardEvent.code`, so AZERTY's physical WASD still steers). */
const STEER_KEYS: Readonly<Record<string, KeyCompass>> = {
  KeyW: "up",
  ArrowUp: "up",
  KeyS: "down",
  ArrowDown: "down",
  KeyA: "left",
  ArrowLeft: "left",
  KeyD: "right",
  ArrowRight: "right",
};

/** 1/√2, rounded like every other move the phone sends. */
const DIAGONAL = 0.71;

/**
 * Desktop keyboard steering for `/play`: WASD / arrows held together give a continuous 8-way move (opposite
 * keys cancel), so W+D walks diagonally while Space jumps. Same invariant as the pointer controls: every key
 * lifted, `releaseAll` (window blur, tab hidden, host transition, unmount) or a mode switch ends at a zero move.
 */
export class KeySteer {
  private readonly held = new Set<string>();
  private sent: MoveVec = ZERO;

  constructor(private readonly deps: SteerDeps) {}

  /** True when `code` is a steering key. */
  static steers(code: string): boolean {
    return code in STEER_KEYS;
  }

  /** The move the held keys add up to. */
  get vector(): MoveVec {
    let x = 0;
    let y = 0;
    for (const code of this.held) {
      const dir = STEER_KEYS[code];
      if (dir === "up") y += 1;
      else if (dir === "down") y -= 1;
      else if (dir === "left") x -= 1;
      else if (dir === "right") x += 1;
    }
    x = Math.sign(x);
    y = Math.sign(y);
    return x !== 0 && y !== 0 ? { x: x * DIAGONAL, y: y * DIAGONAL } : { x, y };
  }

  /**
   * A key went down. Returns whether `code` steers. An auto-repeat (`repeat`) never starts steering: after
   * `releaseAll` (blur, hidden tab, host transition) a key still physically held keeps auto-repeating, and
   * only a fresh press may walk again.
   */
  press(code: string, repeat = false): boolean {
    if (!KeySteer.steers(code)) return false;
    if (repeat) return true;
    this.held.add(code);
    this.steer();
    return true;
  }

  /** A key came up. Returns whether `code` steers. */
  release(code: string): boolean {
    if (!KeySteer.steers(code)) return false;
    this.held.delete(code);
    this.steer();
    return true;
  }

  /** Drop every held key and stop now (keyups never arrive after a blur or a hidden tab). */
  releaseAll(): void {
    this.held.clear();
    this.steer();
  }

  private steer() {
    const v = this.vector;
    if (v.x === this.sent.x && v.y === this.sent.y) return;
    this.sent = v;
    this.deps.move(v);
  }
}

/** What a non-steering key does on the Chaos Controller (by `KeyboardEvent.code`). */
export type KeyAction = { kind: "jump" } | { kind: "emote"; emote: "honk" | "confetti" } | { kind: "toot" };

const ACTION_KEYS: Readonly<Record<string, KeyAction>> = {
  Space: { kind: "jump" },
  KeyH: { kind: "emote", emote: "honk" },
  KeyP: { kind: "emote", emote: "confetti" },
  // T is press-and-hold like the TOOT! button: a tap toots, holding past LONG_PRESS_MS is a MEGA RIP.
  KeyT: { kind: "toot" },
};

export function keyActionOf(code: string): KeyAction | null {
  return ACTION_KEYS[code] ?? null;
}

/** The bits of an event target that decide whether keys belong to it (an element, or nothing). */
export interface KeyTarget {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

/** Focusable controls that Space / Enter activate natively (a `tabindex="-1"` element is only focused by script). */
const CONTROL_SELECTOR =
  'button, a[href], input, textarea, select, summary, [role="button"], [role="radio"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [tabindex]:not([tabindex="-1"])';

/**
 * True when keys typed at `target` are not the controller's: text entry (inputs, text areas, selects,
 * contenteditable), a focused radio group's own arrow navigation (the Simple / Full pill), or Space / Enter
 * on a focused control, which presses that control (Swap Hat swaps; JUMP! jumps once through its own
 * keyboard click). Space with nothing interactive focused still jumps.
 */
export function keysBelongTo(target: KeyTarget | null | undefined, code: string): boolean {
  if (!target) return false;
  const tag = target.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return true;
  if (code === "Space" || code === "Enter" || code === "NumpadEnter") return !!target.closest?.(CONTROL_SELECTOR);
  return code.startsWith("Arrow") && !!target.closest?.('[role="radiogroup"]');
}

/** The parts of a `KeyboardEvent` the Chaos Controller reads. */
export interface ChaosKeyEvent {
  code: string;
  repeat: boolean;
  target: KeyTarget | null;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
  preventDefault: () => void;
}

export interface ChaosKeyDeps extends SteerDeps {
  jump: () => void;
  emote: (kind: "honk" | "confetti") => void;
  /** T came up after being held `heldMs`. */
  toot: (heldMs: number) => void;
}

/**
 * The whole desktop keyboard of the Chaos Controller: WASD / arrows steer (`KeySteer`), Space jumps, H honks,
 * P pops and T toots on release. Keys that belong to a focused control or text field (`keysBelongTo`) are
 * left to the browser, so Space on a focused Swap Hat swaps the hat instead of jumping.
 */
export class ChaosKeys {
  private readonly steer: KeySteer;
  private tootAt: number | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: ChaosKeyDeps) {
    this.steer = new KeySteer(deps);
    this.now = deps.now ?? (() => performance.now());
  }

  keydown(e: ChaosKeyEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey || keysBelongTo(e.target, e.code)) return;
    if (KeySteer.steers(e.code)) {
      if (e.defaultPrevented) return;
      e.preventDefault();
      this.steer.press(e.code, e.repeat);
      return;
    }
    const action = keyActionOf(e.code);
    if (!action) return;
    // Nothing interactive is focused here: keep Space from scrolling the page.
    e.preventDefault();
    if (e.repeat) return;
    if (action.kind === "jump") this.deps.jump();
    else if (action.kind === "emote") this.deps.emote(action.emote);
    else this.tootAt = this.now();
  }

  keyup(e: ChaosKeyEvent): void {
    if (this.steer.release(e.code)) return;
    const action = keyActionOf(e.code);
    if (!action || keysBelongTo(e.target, e.code)) return;
    e.preventDefault();
    if (action.kind === "toot" && this.tootAt !== null) {
      const held = this.now() - this.tootAt;
      this.tootAt = null;
      this.deps.toot(held);
    }
  }

  /** Blur, hidden tab, host transition, unmount: stop walking and forget a half-held T. */
  releaseAll(): void {
    this.steer.releaseAll();
    this.tootAt = null;
  }
}
