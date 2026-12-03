/**
 * Pure helpers for the Phase 2 live lobby: the QR module matrix behind the physical 3D QR slab (D-14),
 * its chaos ⇄ flat morph math, the phone move ring, cooldowns and the TV chaos feed.
 * No DOM, no three.js — everything here is unit tested in `lobbyMath.test.ts`.
 */
import QRCode from "qrcode";
import type { LobbyEmoteKind, RoomPhase, SoundboardClipId, ToyHatId } from "@rewind-rumble/protocol";
import type { ArcadeSfxName } from "@rewind-rumble/design-system";

// ---------------------------------------------------------------------------
// QR matrix
// ---------------------------------------------------------------------------

/** Light modules a scanner needs around the code (ISO/IEC 18004 quiet zone). */
export const QR_QUIET_ZONE = 4;

export interface QrMatrix {
  /** Modules per side (21 for version 1, +4 per version). */
  size: number;
  /** Row-major: `dark[row * size + col]`. */
  dark: boolean[];
  /** Row-major: true for function-pattern modules (finder, separator, timing, alignment, format, version). */
  reserved: boolean[];
}

/** The real 2D module matrix for `text` (error correction M, same as a printed join card). */
export function qrMatrix(text: string): QrMatrix {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  const dark = Array.from({ length: size * size }, (_, i) => qr.modules.data[i] === 1);
  const reserved = Array.from({ length: size * size }, (_, i) => qr.modules.reservedBit[i] === 1);
  return { size, dark, reserved };
}

export const isDark = (m: QrMatrix, row: number, col: number) =>
  row >= 0 && col >= 0 && row < m.size && col < m.size && m.dark[row * m.size + col] === true;

/** Inside one of the three 7×7 finder squares (top-left, top-right, bottom-left). */
export function isFinderModule(size: number, row: number, col: number): boolean {
  const inBand = (v: number, start: number) => v >= start && v < start + 7;
  return (inBand(row, 0) && inBand(col, 0)) || (inBand(row, 0) && inBand(col, size - 7)) || (inBand(row, size - 7) && inBand(col, 0));
}

/** SVG path (one unit per module, quiet zone included) for the always-scannable corner mini QR. */
export function qrSvgPath(m: QrMatrix, quiet = QR_QUIET_ZONE): string {
  let d = "";
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (m.dark[r * m.size + c]) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
    }
  }
  return d;
}

/** Small deterministic hash → 0..1, so the same joinUrl always grows the same little city. */
export function hash01(a: number, b: number): number {
  let h = Math.imul(a * 374761393 + b * 668265263, 1274126177) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// Chaos ⇄ flat morph
// ---------------------------------------------------------------------------

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export type QrMorphState = "chaos" | "morphing" | "flat";
export function morphState(t: number): QrMorphState {
  return t <= 0 ? "chaos" : t >= 1 ? "flat" : "morphing";
}

// ---------------------------------------------------------------------------
// Phone controller
// ---------------------------------------------------------------------------

export interface MoveVec {
  x: number;
  y: number;
}

/** Two decimals is plenty on the wire; `+ 0` turns -0 into 0. */
const round2 = (v: number) => Math.round(v * 100) / 100 + 0;

/**
 * Pointer offset from the ring centre (screen px, +y down) → a move vector in [-1, 1] (+y = forward).
 * Inside the dead zone it is (0, 0); outside the ring it is clamped to the unit circle.
 */
export function ringVector(dx: number, dy: number, radius: number, deadZone = 0.15): MoveVec {
  if (radius <= 0) return { x: 0, y: 0 };
  let x = dx / radius;
  let y = -dy / radius;
  const len = Math.hypot(x, y);
  if (len < deadZone) return { x: 0, y: 0 };
  if (len > 1) {
    x /= len;
    y /= len;
  }
  return { x: round2(x), y: round2(y) };
}

export type ArrowDir = "N" | "S" | "E" | "W";
export const ARROW_VECTORS: Record<ArrowDir, MoveVec> = {
  N: { x: 0, y: 1 },
  S: { x: 0, y: -1 },
  E: { x: 1, y: 0 },
  W: { x: -1, y: 0 },
};

/** How long a tapped arrow keeps the avatar hopping that way before the phone sends (0, 0). */
export const ARROW_HOP_MS = 350;

/** Phones send moves at most this often (≈20 Hz). */
export const MOVE_INTERVAL_MS = 50;

/**
 * Throttles drag moves to ~20 Hz and drops repeats, but never drops the release: `release()` always
 * yields (0, 0) unless the avatar is already stopped.
 */
export class MoveThrottle {
  private lastSentAt = -Infinity;
  private last: MoveVec = { x: 0, y: 0 };
  constructor(private readonly intervalMs = MOVE_INTERVAL_MS) {}

  offer(v: MoveVec, nowMs: number): MoveVec | null {
    const x = Math.max(-1, Math.min(1, v.x));
    const y = Math.max(-1, Math.min(1, v.y));
    if (x === this.last.x && y === this.last.y) return null;
    if (nowMs - this.lastSentAt < this.intervalMs) return null;
    this.lastSentAt = nowMs;
    this.last = { x, y };
    return this.last;
  }

  release(nowMs: number): MoveVec | null {
    if (this.last.x === 0 && this.last.y === 0) return null;
    this.lastSentAt = nowMs;
    this.last = { x: 0, y: 0 };
    return this.last;
  }
}

/**
 * Simple Mode arrow pad: the chibi walks while an arrow is held. A quick tap still walks at least this
 * long, so a shaky or brief press always moves the chibi visibly instead of doing nothing.
 */
export const SIMPLE_STEP_MS = 320;

/** How much longer to keep walking after an arrow is released `heldMs` after it was pressed. */
export const stepRemainder = (heldMs: number, minMs = SIMPLE_STEP_MS) => Math.max(0, minMs - Math.max(0, heldMs));

/** `/play` layout: grandparent-friendly Simple (arrow pad, JUMP, HONK) or the Full chaos controller. */
export type ControllerMode = "simple" | "full";
export const CONTROLLER_MODE_KEY = "rr-play-mode";
export const DEFAULT_CONTROLLER_MODE: ControllerMode = "full";

/** Parses a stored mode; anything unknown (or nothing) falls back to the Full controller. */
export function parseControllerMode(stored: string | null): ControllerMode {
  return stored === "simple" || stored === "full" ? stored : DEFAULT_CONTROLLER_MODE;
}

/** Press-and-hold this long on 💨 TOOT! to unleash a mega rip instead. */
export const LONG_PRESS_MS = 450;
export const emoteForPress = (heldMs: number): LobbyEmoteKind => (heldMs >= LONG_PRESS_MS ? "mega-rip" : "toot");

export const cooldownRemaining = (untilMs: number, nowMs: number) => Math.max(0, untilMs - nowMs);

/** "2.4s" style countdown, rounded up so it never shows 0.0s while still cooling down. */
export function cooldownLabel(ms: number): string {
  if (ms <= 0) return "";
  return `${(Math.ceil(ms / 100) / 10).toFixed(1)}s`;
}

export const HAT_CYCLE: readonly ToyHatId[] = ["none", "crown", "beanie", "chef", "cone", "sunglasses", "party", "cat-ears"];

export function nextHat(hat: ToyHatId): ToyHatId {
  const i = HAT_CYCLE.indexOf(hat);
  return HAT_CYCLE[(i + 1) % HAT_CYCLE.length]!;
}

export const HAT_LABELS: Record<ToyHatId, string> = {
  none: "No hat",
  crown: "Crown",
  beanie: "Beanie",
  chef: "Chef hat",
  cone: "Traffic cone",
  sunglasses: "Shades",
  party: "Party hat",
  "cat-ears": "Cat ears",
};

// ---------------------------------------------------------------------------
// TV: falling off the island
// ---------------------------------------------------------------------------

/** World gravity on `/tv` (units/s²). */
export const LOBBY_GRAVITY = 22;
/** Below this height a body has left the deck (top at 0.24) and is over the void. */
export const FALL_SUPPORT_Y = -0.15;
/** Gravity multiplier while dropping off the edge: a crisp cartoon plummet, never a floaty drift. */
export const FALL_GRAVITY_SCALE = 2.6;
/** Past this height the faller bursts into a comic POOF! and respawns above the deck. */
export const POOF_Y = -2.4;
/** Respawn height above the deck (the deck top is at 0.24). */
export const RESPAWN_Y = 4.2;

/** Gravity scale for a body at height `y` moving vertically at `vy`. */
export function fallGravityScale(y: number, vy: number): number {
  return y < FALL_SUPPORT_Y && vy < 0 ? FALL_GRAVITY_SCALE : 1;
}

export const shouldPoof = (y: number) => y < POOF_Y;

// ---------------------------------------------------------------------------
// TV: TOOT! / MEGA RIP blasts on loose props
// ---------------------------------------------------------------------------

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Fastest a blasted prop may skid across the deck (units/s): a dozen MEGA RIPs scatter, never orbit. */
export const PROP_MAX_SPEED_XZ = 15;
/** Fastest a blasted prop may rise (units/s): about a 2.75-unit pop-up hop under lobby gravity. */
export const PROP_MAX_RISE = 11;

/** Reach (units) and radial push (units/s at the centre) of a TOOT! or a MEGA RIP. */
export const blastOf = (mega: boolean) => (mega ? { radius: 6, power: 15 } : { radius: 3.8, power: 9 });

/** `v` with its horizontal speed capped at `PROP_MAX_SPEED_XZ` (direction kept) and its rise at `PROP_MAX_RISE`. */
export function clampPropVelocity(v: Vec3): Vec3 {
  const xz = Math.hypot(v.x, v.z);
  const k = xz > PROP_MAX_SPEED_XZ ? PROP_MAX_SPEED_XZ / xz : 1;
  return { x: v.x * k, y: Math.min(v.y, PROP_MAX_RISE), z: v.z * k };
}

/**
 * A prop's velocity after a TOOT! (or MEGA RIP) at horizontal offset (`dx`, `dz`) from the tooter: radial
 * push and loft falling off linearly to the blast radius, then clamped. Null when out of range.
 * `heading` (unit XZ) pushes a prop sitting right on top of the tooter.
 */
export function propBlastVelocity(v: Vec3, dx: number, dz: number, mega: boolean, heading: { x: number; z: number }): Vec3 | null {
  const { radius, power } = blastOf(mega);
  const d = Math.hypot(dx, dz);
  if (d > radius) return null;
  const k = 1 - d / radius;
  const nx = d > 0.01 ? dx / d : heading.x;
  const nz = d > 0.01 ? dz / d : heading.z;
  return clampPropVelocity({ x: v.x + nx * power * 1.1 * k, y: v.y + power * 0.7 * k, z: v.z + nz * power * 1.1 * k });
}

/**
 * A chibi's velocity after a TOOT! (or MEGA RIP) at horizontal offset (`dx`, `dz`) from the tooter: radial push
 * and loft falling off linearly to the blast radius (unclamped: chibis really fly). Null when out of range. A
 * chibi right on top of the tooter goes a `rand`om way.
 */
export function chibiBlastVelocity(v: Vec3, dx: number, dz: number, mega: boolean, rand = Math.random): Vec3 | null {
  const { radius, power } = blastOf(mega);
  const d = Math.hypot(dx, dz);
  if (d > radius) return null;
  const k = 1 - d / radius;
  const nx = d > 0.01 ? dx / d : rand() - 0.5;
  const nz = d > 0.01 ? dz / d : rand() - 0.5;
  return { x: v.x + nx * power * k, y: v.y + power * 0.65 * k, z: v.z + nz * power * k };
}

/**
 * Seconds from walking off the deck edge (feet at `startY`, no vertical speed) until the POOF!, stepping
 * the same gravity rule the physics uses at a fixed 60 Hz.
 */
export function fallSeconds(startY = 0.24, gravity = LOBBY_GRAVITY, dt = 1 / 60): number {
  let y = startY;
  let vy = 0;
  let t = 0;
  while (!shouldPoof(y) && t < 10) {
    vy -= gravity * fallGravityScale(y, vy) * dt;
    y += vy * dt;
    t += dt;
  }
  return t;
}

// ---------------------------------------------------------------------------
// TV
// ---------------------------------------------------------------------------

export const PHASE_LABELS: Record<RoomPhase, string> = {
  lobby: "Lobby",
  "act-1-receipts": "Act 1: Receipts!",
  "act-2-freeze-frame": "Act 2: Freeze Frame!",
  "act-3-survey": "Act 3: The Unhinged Survey!",
  "act-4-coop": "Act 4: Co-op Chaos!",
  "act-5-over-under": "Act 5: Over / Under!",
  "finale-awards": "Finale: The Awards!",
};

export interface FeedEntry {
  id: number;
  text: string;
}

export const FEED_CAP = 3;

/** Newest first, capped. */
export function pushFeed(feed: readonly FeedEntry[], entry: FeedEntry, cap = FEED_CAP): FeedEntry[] {
  return [entry, ...feed].slice(0, cap);
}

/** Recorded clip each soundboard pad plays. */
export function clipSfx(clip: SoundboardClipId): ArcadeSfxName {
  return clip === "mega-rip" ? "rip" : clip;
}

/** The current QR Moon Monarch: whoever has been riding the slab the longest (earliest `since`). */
export function longestRider(riders: ReadonlyMap<string, number>): string | null {
  let best: string | null = null;
  let since = Infinity;
  for (const [id, t] of riders) {
    if (t < since || (t === since && best !== null && id < best)) {
      best = id;
      since = t;
    }
  }
  return best;
}

/** Keeps `since` for riders still aboard, stamps newcomers with `nowMs`, drops those who left. */
export function updateRiders(prev: ReadonlyMap<string, number>, current: readonly string[], nowMs: number): Map<string, number> {
  const next = new Map<string, number>();
  for (const id of current) next.set(id, prev.get(id) ?? nowMs);
  return next;
}
