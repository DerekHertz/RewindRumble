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
}

/** The real 2D module matrix for `text` (error correction M, same as a printed join card). */
export function qrMatrix(text: string): QrMatrix {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  const dark = Array.from({ length: size * size }, (_, i) => qr.modules.data[i] === 1);
  return { size, dark };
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

// ---------------------------------------------------------------------------
// The 3D diorama on top of the slab
// ---------------------------------------------------------------------------

export type QrDecorKind = "finder" | "tower" | "tree" | "cube" | "star";

export interface QrModuleDecor {
  row: number;
  col: number;
  kind: QrDecorKind;
  /** Extruded height in module units while in chaos mode. */
  height: number;
  /** 0..1 deterministic variation (colour pick, bob phase). */
  seed: number;
}

/** Small deterministic hash → 0..1, so the same joinUrl always grows the same little city. */
export function hash01(a: number, b: number): number {
  let h = Math.imul(a * 374761393 + b * 668265263, 1274126177) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** One decoration per dark module: finder squares stay as low ink plinths, the rest become a mini city. */
export function qrDecor(m: QrMatrix): QrModuleDecor[] {
  const out: QrModuleDecor[] = [];
  for (let row = 0; row < m.size; row++) {
    for (let col = 0; col < m.size; col++) {
      if (!m.dark[row * m.size + col]) continue;
      const seed = hash01(row + 1, col + 1);
      if (isFinderModule(m.size, row, col)) {
        out.push({ row, col, kind: "finder", height: 0.6, seed });
        continue;
      }
      const kind: QrDecorKind = seed < 0.5 ? "tower" : seed < 0.68 ? "tree" : seed < 0.88 ? "cube" : "star";
      const height = kind === "tower" ? 1 + seed * 3.2 : kind === "tree" ? 0.4 : kind === "cube" ? 0.9 : 0.25;
      out.push({ row, col, kind, height, seed });
    }
  }
  return out;
}

/** Module centre in slab-local units (x right, y up, origin at the slab centre, row 0 at the top). */
export function moduleCenter(size: number, row: number, col: number, moduleSize: number): [number, number] {
  return [(col - size / 2 + 0.5) * moduleSize, -(row - size / 2 + 0.5) * moduleSize];
}

// ---------------------------------------------------------------------------
// Chaos ⇄ flat morph
// ---------------------------------------------------------------------------

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** Seconds the slab takes to fly between its isometric orbit and the flat, camera-facing pose. */
export const QR_MORPH_SECONDS = 1.1;

/** Moves morph progress toward `target` (0 = chaos, 1 = flat) at a constant wall-clock rate. */
export function advanceMorph(progress: number, target: 0 | 1, dtSeconds: number, seconds = QR_MORPH_SECONDS): number {
  const step = Math.max(0, dtSeconds) / seconds;
  return target === 1 ? Math.min(1, progress + step) : Math.max(0, progress - step);
}

/** Tower height in flat mode: a hair above the slab so the ink tiles still read as solid modules. */
export const FLAT_HEIGHT = 0.02;

/** Extruded height of a module at morph progress `t` (towers retract fully before the slab lands). */
export function moduleHeight(chaosHeight: number, t: number): number {
  const k = easeInOutCubic(clamp01(t * 1.25));
  return chaosHeight + (FLAT_HEIGHT - chaosHeight) * k;
}

/** Scale of the floating trees/stars: 1 in chaos, exactly 0 well before the code must be scannable. */
export function decorScale(t: number): number {
  return 1 - easeInOutCubic(clamp01(t * 1.4));
}

export type QrMorphState = "chaos" | "morphing" | "flat";
export function morphState(t: number): QrMorphState {
  return t <= 0 ? "chaos" : t >= 1 ? "flat" : "morphing";
}

/**
 * Distance in front of a perspective camera at which a square of `size` world units fills `fill` of the
 * smaller viewport dimension — the snapped slab's dead-flat, centred pose.
 */
export function flatViewDistance(fovDeg: number, aspect: number, size: number, fill: number): number {
  const halfV = Math.tan(((fovDeg * Math.PI) / 180) / 2);
  const visibleH = size / fill;
  const byHeight = visibleH / (2 * halfV);
  const byWidth = visibleH / (2 * halfV * Math.max(aspect, 1e-3));
  return Math.max(byHeight, byWidth);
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
