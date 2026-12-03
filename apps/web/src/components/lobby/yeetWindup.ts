/**
 * The QR slab's yeet wind-up, kept out of React so an aborted snap is testable: a snap with riders aboard
 * holds the slab in a rumble for `windupMs`, then launches whoever is still on it. Releasing Snap QR Flat
 * before the wind-up ends cancels it outright: the rumble stops at once and nobody is launched.
 */
/** Yeet wind-up: the slab rumbles with its riders still aboard this long before it snaps and launches them. */
export const YEET_WINDUP_MS = 330;
/**
 * D-28: after the launch the slab hangs in its chaos pose this long before it flies flat, so the room SEES the
 * launched chibis rocket outward past the sides and top of the TV before the QR card fills the middle.
 */
export const YEET_HANG_MS = 450;

/** What the slab is doing while held: rumbling before the launch, or hanging still right after it. */
export type YeetHold = "windup" | "hang";

export interface YeetWindupDeps {
  /** Turns the slab's hold in the chaos pose on or off (`phase`: rumbling wind-up, or the post-launch hang). */
  setHold: (hold: boolean, phase?: YeetHold) => void;
  /** Launches the riders. Only ever called at the end of an uninterrupted wind-up. */
  launch: () => void;
  /** Whether the room still has the QR snapped flat (checked again when the wind-up ends). */
  snapped: () => boolean;
  windupMs: number;
  /** Post-launch hang before the slab is let go (0: none). Only after a real launch. */
  hangMs?: number;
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

  /** True while the slab is held: rumbling before a launch, or hanging just after one. */
  get holding(): boolean {
    return this.timer !== null;
  }

  /** Start the rumble (idempotent while one runs). The room state can land before the yeet message. */
  start(): void {
    if (this.timer !== null) return;
    this.deps.setHold(true, "windup");
    this.timer = this.setTimer(() => {
      this.timer = null;
      const go = this.pending && this.deps.snapped();
      this.pending = false;
      if (go) this.deps.launch();
      const hang = go ? (this.deps.hangMs ?? 0) : 0;
      if (hang <= 0) {
        this.deps.setHold(false);
        return;
      }
      this.deps.setHold(true, "hang");
      this.timer = this.setTimer(() => {
        this.timer = null;
        this.deps.setHold(false);
      }, hang);
    }, this.deps.windupMs);
  }

  /** The yeet message: launch the riders when the wind-up ends (starting it if the state hasn't yet). */
  arm(): void {
    this.pending = true;
    this.start();
  }

  /** Snap released (or the scene unmounted) mid wind-up or hang: cancel any launch and let the slab go now. */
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
  sceneYeet: () => ((onLaunch: (launched: number, memberIds: string[]) => void) => void) | null;
  /** Announces a launch (toast + yeet count, D-28 screen splat for who flew). Called at most once per yeet. */
  onLaunch: (launched: number, memberIds: string[]) => void;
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
        deps.onLaunch(0, []);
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
