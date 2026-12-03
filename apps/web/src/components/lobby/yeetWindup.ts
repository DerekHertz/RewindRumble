/**
 * The QR slab's yeet wind-up, kept out of React so an aborted snap is testable: a snap with riders aboard
 * holds the slab in a rumble for `windupMs`, then launches whoever is still on it. Releasing Snap QR Flat
 * before the wind-up ends cancels it outright: the rumble stops at once and nobody is launched.
 */
/** Yeet wind-up: the slab rumbles with its riders still aboard this long before it snaps and launches them. */
export const YEET_WINDUP_MS = 330;

export interface YeetWindupDeps {
  /** Turns the slab's rumble (and its hold in the chaos pose) on or off. */
  setHold: (hold: boolean) => void;
  /** Launches the riders. Only ever called at the end of an uninterrupted wind-up. */
  launch: () => void;
  /** Whether the room still has the QR snapped flat (checked again when the wind-up ends). */
  snapped: () => boolean;
  windupMs: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export class YeetWindup {
  private timer: unknown = null;
  private pending = false;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;

  constructor(private readonly deps: YeetWindupDeps) {
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  }

  /** True while the slab is rumbling before a launch. */
  get holding(): boolean {
    return this.timer !== null;
  }

  /** Start the rumble (idempotent while one runs). The room state can land before the yeet message. */
  start(): void {
    if (this.timer !== null) return;
    this.deps.setHold(true);
    this.timer = this.setTimer(() => {
      this.timer = null;
      const go = this.pending && this.deps.snapped();
      this.pending = false;
      if (go) this.deps.launch();
      this.deps.setHold(false);
    }, this.deps.windupMs);
  }

  /** The yeet message: launch the riders when the wind-up ends (starting it if the state hasn't yet). */
  arm(): void {
    this.pending = true;
    this.start();
  }

  /** Snap released (or the scene unmounted) mid wind-up: cancel the launch and stop the rumble now. */
  abort(): void {
    this.pending = false;
    if (this.timer === null) return;
    this.clearTimer(this.timer);
    this.timer = null;
    this.deps.setHold(false);
  }
}

export interface YeetRouterDeps {
  /** The live 3D scene's yeet, or null while WebGL is off, the scene bundle is loading, or it crashed. */
  sceneYeet: () => ((onLaunch: (launched: number) => void) => void) | null;
  /** Announces a launch (toast + yeet count). Called at most once per yeet. */
  onLaunch: (launched: number) => void;
  /** The 2D stand-in for the launch: no slab to rumble, so just the whoosh. */
  whoosh: () => void;
  windupMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

/**
 * Routes `/tv`'s `qr-snapped` messages to whichever yeet is live. The 3D scene runs its own wind-up; without
 * a scene handle the same wind-up runs here, so releasing the snap inside it cancels the yeet either way.
 */
export class YeetRouter {
  private snapped = false;
  private readonly fallback: YeetWindup;

  constructor(private readonly deps: YeetRouterDeps) {
    this.fallback = new YeetWindup({
      setHold: () => {},
      launch: () => {
        deps.whoosh();
        deps.onLaunch(0);
      },
      snapped: () => this.snapped,
      windupMs: deps.windupMs ?? YEET_WINDUP_MS,
      setTimer: deps.setTimer,
      clearTimer: deps.clearTimer,
    });
  }

  qrSnapped(snapped: boolean, yeet: boolean): void {
    this.snapped = snapped;
    if (!snapped) {
      this.fallback.abort();
      return;
    }
    if (!yeet) return;
    const sceneYeet = this.deps.sceneYeet();
    if (sceneYeet) sceneYeet(this.deps.onLaunch);
    else this.fallback.arm();
  }

  /** /tv unmounted: nobody is launched. */
  dispose(): void {
    this.fallback.abort();
  }
}
