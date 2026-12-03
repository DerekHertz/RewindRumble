/**
 * Finale family photo (D-22): each shutter press flashes the TV and holds a polaroid frame long enough for a
 * real photo, then closes. `seq` only ever counts up, so every press after the hold re-opens the frame.
 */
export interface PhotoState {
  /** Shutter presses so far. */
  seq: number;
  /** The polaroid frame is up. */
  open: boolean;
}

export const NO_PHOTO: PhotoState = { seq: 0, open: false };
/** How long the composed shot holds on screen. */
export const PHOTO_HOLD_MS = 3200;

/** Opens the frame for each press and closes it `holdMs` after the latest one. */
export class PhotoFrame {
  private state: PhotoState = NO_PHOTO;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onChange: (s: PhotoState) => void,
    private readonly holdMs = PHOTO_HOLD_MS,
  ) {}

  get current(): PhotoState {
    return this.state;
  }

  readonly press = (): void => {
    const seq = this.state.seq + 1;
    this.set({ seq, open: true });
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.state.seq === seq) this.set({ seq, open: false });
    }, this.holdMs);
  };

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private set(s: PhotoState) {
    this.state = s;
    this.onChange(s);
  }
}
