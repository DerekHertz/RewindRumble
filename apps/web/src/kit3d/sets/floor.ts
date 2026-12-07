/**
 * Painted deck floors for the act sets (one Canvas2D texture covering the whole deck = one draw call):
 * the set's floor finish, its rugs / carpet, the round's lettered answer pads (D-29) with proportional
 * reveal lighting, and Act 5's stitched Goal Bingo quilt. Repainted only when the cue changes (and at a
 * few Hz while the quilt animates).
 *
 * Floor glyphs are drawn in screen-aligned frames (rotated −45°) so letters read upright on the iso TV. Small
 * markers stretch theirs along the view depth; answer rug letters lie flat at true proportions (DER-18).
 */
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { DECK_BOUNDS, type Rect } from "../Island";
import { CREAM, INK } from "../look";
import type { DestKey, QuiltCue, RevealCue } from "./cue";
import type { XZ } from "./choreo";
import { clipRect, RIM_OFFSET, RIM_WIDTH, RUG_HEM, RUG_RADIUS, type PadShape, type RnRect } from "./pads";

type Ctx = CanvasRenderingContext2D;

export const FLOOR_W = DECK_BOUNDS.x1 - DECK_BOUNDS.x0;
export const FLOOR_D = DECK_BOUNDS.z1 - DECK_BOUNDS.z0;
/** Texels per world unit: the base deck paints 1024 px wide; bigger tiers paint a bigger canvas at the same density. */
const K = 1024 / FLOOR_W;
/** The deck being painted (set by `paintFloor`): its island-local origin and canvas size. */
let frame: Rect = DECK_BOUNDS;
let PX = 1024;
let PY = Math.round(FLOOR_D * K);

export type FloorStyle = "parquet" | "lawn" | "studio" | "cork" | "tiles" | "stage";
export type MarkerLook = "folder" | "blanket" | "coaster" | "station" | "pad";

export interface FloorMarker {
  key: DestKey;
  label: string;
  at: XZ;
  /** D-29: the answer pad (lettered choices and Over / Under); without one, a small marker at `at` (the ✎ write-in). */
  pad?: PadShape;
}

export interface FloorRug {
  /** Centre (island x, z) and screen-aligned half sizes (right, near). */
  at: XZ;
  hr: number;
  hn: number;
  color: string;
  trim: string;
  /** Act 2: a gingham picnic blanket (cream ground, `color` bands both ways, fringed hem in `trim`). */
  pattern?: "gingham";
}

export interface FloorSpec {
  style: FloorStyle;
  rugs: FloorRug[];
  look: MarkerLook;
  /** Act 5: the quilt's centre and cell size (screen-aligned). */
  quilt?: { at: XZ; cell: number };
  /** Finale: the red carpet runs from `from` to `to`. */
  carpet?: { from: XZ; to: XZ; width: number };
  /** Hazard ring painted around a spot (Act 4 launchpad). */
  hazard?: { at: XZ; r: number };
}

export interface FloorState {
  markers: FloorMarker[];
  reveal: RevealCue | null;
  quilt: QuiltCue | null;
  /** Seconds, for the quilt's spotlight pulse and line ripples. */
  time: number;
}

/** Island (x, z) → floor canvas px. */
const px = (x: number, z: number): [number, number] => [(x - frame.x0) * K, (z - frame.z0) * K];

/** Draw in a screen-aligned frame centred on (x, z): +x = screen right, +y = toward the camera; 1 unit = 1 world unit. */
function screenFrame(ctx: Ctx, at: XZ, fn: () => void, stretch = 1.45) {
  const [cx, cy] = px(at[0], at[1]);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-Math.PI / 4);
  ctx.scale(K, K * stretch);
  fn();
  ctx.restore();
}

const FONT = '"Fredoka Variable", "Fredoka", "Nunito Variable", sans-serif';

/** Text inside a world-unit frame (fonts are rasterised at 100× then scaled back down, never at sub-pixel sizes). */
function label(ctx: Ctx, text: string, x: number, y: number, size: number) {
  ctx.save();
  ctx.scale(0.01, 0.01);
  ctx.font = `700 ${Math.round(size * 100)}px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x * 100, y * 100);
  ctx.restore();
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    s = Math.imul(s ^ (s >>> 13), 3266489917) >>> 0;
    return ((s ^ (s >>> 16)) >>> 0) / 4294967296;
  };
}

function planks(ctx: Ctx, woods: string[], rows: number, seed: number, seam: string) {
  const rand = rng(seed);
  const h = PY / rows;
  for (let r = 0; r < rows; r++) {
    let x = -rand() * 300;
    while (x < PX) {
      const len = 260 + rand() * 340;
      ctx.fillStyle = woods[Math.floor(rand() * woods.length)]!;
      ctx.fillRect(x, r * h, len, h);
      ctx.fillStyle = "rgba(255,240,210,0.28)";
      ctx.fillRect(x, r * h + 4, len, 6);
      ctx.strokeStyle = seam;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(x, r * h);
      ctx.lineTo(x, r * h + h);
      ctx.stroke();
      x += len;
    }
    ctx.strokeStyle = seam;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(0, r * h);
    ctx.lineTo(PX, r * h);
    ctx.stroke();
  }
}

function paintBase(ctx: Ctx, style: FloorStyle) {
  switch (style) {
    case "parquet": {
      // Honey herringbone-ish blocks.
      const s = 0.9 * K;
      const woods = ["#E7AE5E", "#DDA04E", "#EBB86C", "#D99A47"];
      const rand = rng(11);
      for (let y = 0; y < PY; y += s) {
        for (let x = 0; x < PX; x += s) {
          const flip = (Math.round(x / s) + Math.round(y / s)) % 2 === 0;
          ctx.fillStyle = woods[Math.floor(rand() * woods.length)]!;
          ctx.fillRect(x, y, s, s);
          ctx.strokeStyle = "rgba(122,72,30,0.45)";
          ctx.lineWidth = 3;
          for (let k = 1; k < 3; k++) {
            ctx.beginPath();
            if (flip) {
              ctx.moveTo(x + (k * s) / 3, y);
              ctx.lineTo(x + (k * s) / 3, y + s);
            } else {
              ctx.moveTo(x, y + (k * s) / 3);
              ctx.lineTo(x + s, y + (k * s) / 3);
            }
            ctx.stroke();
          }
          ctx.strokeStyle = "rgba(110,60,25,0.6)";
          ctx.strokeRect(x, y, s, s);
        }
      }
      return;
    }
    case "lawn": {
      ctx.fillStyle = "#5BBF6A";
      ctx.fillRect(0, 0, PX, PY);
      ctx.fillStyle = "#52B262";
      for (let y = 0; y < PY; y += 1.2 * K) ctx.fillRect(0, y, PX, 0.6 * K);
      const rand = rng(5);
      for (let i = 0; i < 90; i++) {
        ctx.fillStyle = rand() < 0.5 ? "rgba(255,255,255,0.75)" : TOY_RAMPS.sunbeam[300];
        ctx.beginPath();
        ctx.arc(rand() * PX, rand() * PY, 3 + rand() * 3, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }
    case "studio":
      planks(ctx, ["#B9875A", "#AE7C50", "#C29263", "#A97549"], 9, 3, "rgba(70,40,20,0.5)");
      return;
    case "cork": {
      ctx.fillStyle = "#D3A26A";
      ctx.fillRect(0, 0, PX, PY);
      const rand = rng(9);
      for (let i = 0; i < 2600; i++) {
        ctx.fillStyle = rand() < 0.5 ? "rgba(140,90,45,0.5)" : "rgba(250,215,160,0.55)";
        ctx.fillRect(rand() * PX, rand() * PY, 2 + rand() * 4, 2 + rand() * 4);
      }
      const t = 1.45 * K;
      ctx.strokeStyle = "rgba(120,78,40,0.4)";
      ctx.lineWidth = 3;
      for (let x = 0; x < PX; x += t) ctx.strokeRect(x, 0, t, PY);
      return;
    }
    case "tiles": {
      const s = 1.0 * K;
      for (let y = 0, j = 0; y < PY; y += s, j++) {
        for (let x = 0, i = 0; x < PX; x += s, i++) {
          ctx.fillStyle = (i + j) % 2 === 0 ? "#FFF3DE" : TOY_RAMPS.mint[200];
          ctx.fillRect(x, y, s, s);
        }
      }
      ctx.strokeStyle = "rgba(31,29,54,0.18)";
      ctx.lineWidth = 3;
      for (let x = 0; x < PX; x += s) ctx.strokeRect(x, 0, s, PY);
      for (let y = 0; y < PY; y += s) ctx.strokeRect(0, y, PX, s);
      return;
    }
    case "stage":
      planks(ctx, ["#E9C27A", "#E2B66A", "#EFCB86", "#DDAE60"], 10, 13, "rgba(140,95,35,0.5)");
      return;
  }
}

function rug(ctx: Ctx, r: FloorRug) {
  if (r.pattern === "gingham") return screenFrame(ctx, r.at, () => gingham(ctx, r.hr, r.hn, r.color, r.trim, 10), 1);
  screenFrame(ctx, r.at, () => {
    ctx.fillStyle = r.color;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.09;
    ctx.beginPath();
    ctx.roundRect(-r.hr, -r.hn, r.hr * 2, r.hn * 2, 0.35);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = r.trim;
    ctx.lineWidth = 0.08;
    ctx.setLineDash([0.22, 0.16]);
    ctx.beginPath();
    ctx.roundRect(-r.hr + 0.3, -r.hn + 0.3, r.hr * 2 - 0.6, r.hn * 2 - 0.6, 0.2);
    ctx.stroke();
    ctx.setLineDash([]);
  }, 1);
}

/** A gingham picnic blanket `2W` × `2H`: cream ground, translucent `fill` bands both ways (darker where they cross), fringed hem. */
function gingham(ctx: Ctx, W: number, H: number, fill: string, fringe: string, n: number) {
  ctx.fillStyle = CREAM;
  ctx.fillRect(-W, -H, W * 2, H * 2);
  ctx.save();
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = fill;
  for (let k = 0; k < n; k += 2) ctx.fillRect(-W + (k * W * 2) / n, -H, (W * 2) / n, H * 2);
  for (let k = 0; k < n; k += 2) ctx.fillRect(-W, -H + (k * H * 2) / n, W * 2, (H * 2) / n);
  ctx.restore();
  ctx.strokeStyle = fringe;
  ctx.lineWidth = 0.05;
  const tufts = Math.round(W * 9.6);
  for (let k = 0; k <= tufts; k++) {
    const fx = -W + (k * W * 2) / tufts;
    for (const fy of [-H, H]) {
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx, fy + Math.sign(fy) * 0.12);
      ctx.stroke();
    }
  }
  ctx.strokeStyle = INK;
  ctx.lineWidth = 0.08;
  ctx.strokeRect(-W, -H, W * 2, H * 2);
}

/** Marker colour per choice slot (A coral, B mint, C sky, D sunbeam). */
const SLOT_COLORS = [TOY_RAMPS.coral[300], TOY_RAMPS.mint[300], TOY_RAMPS.sky[300], TOY_RAMPS.sunbeam[300], TOY_RAMPS.lavender[300], TOY_RAMPS.berry[300]];

function markerColor(m: FloorMarker, i: number): string {
  if (m.key === "side:over") return TOY_RAMPS.mint[300];
  if (m.key === "side:under") return TOY_RAMPS.coral[300];
  if (m.key === "text") return TOY_RAMPS.sky[200];
  return SLOT_COLORS[i % SLOT_COLORS.length]!;
}

function marker(ctx: Ctx, m: FloorMarker, i: number, look: MarkerLook, reveal: RevealCue | null) {
  const share = reveal?.share[m.key] ?? 0;
  const correct = reveal?.correct.includes(m.key) ?? false;
  const dim = reveal !== null && reveal.correct.length > 0 && !correct;
  const fill = markerColor(m, i);
  screenFrame(ctx, m.at, () => {
    // Proportional reveal lighting: a warm pool sized and brightened by the vote share.
    if (reveal) {
      const r = 0.95 + share * 1.05;
      const g = ctx.createRadialGradient(0, 0, 0.2, 0, 0, r);
      g.addColorStop(0, `rgba(255, 236, 150, ${0.35 + share * 0.6})`);
      g.addColorStop(1, "rgba(255, 236, 150, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.lineWidth = 0.08;
    ctx.strokeStyle = INK;
    ctx.fillStyle = fill;
    const wide = m.label.length > 1;
    switch (look) {
      case "folder": {
        // Manila folder with a coloured tab.
        ctx.fillStyle = "#E9C98B";
        ctx.beginPath();
        ctx.roundRect(-0.75, -0.5, 1.5, 1.05, 0.1);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.roundRect(-0.7, -0.72, 0.62, 0.3, 0.08);
        ctx.fill();
        ctx.stroke();
        break;
      }
      case "blanket": {
        // A gingham picnic blanket in the zone's colour: cream ground, translucent bands both ways (darker
        // where they cross) and a fringed hem.
        gingham(ctx, 1.25, 0.9, fill, fill, 8);
        break;
      }
      case "station":
      case "pad": {
        ctx.beginPath();
        ctx.roundRect(wide ? -0.95 : -0.62, -0.48, wide ? 1.9 : 1.24, 0.96, 0.3);
        ctx.fill();
        ctx.stroke();
        break;
      }
      case "coaster": {
        ctx.beginPath();
        ctx.arc(0, 0, wide ? 0.85 : 0.62, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = "rgba(255,255,255,0.6)";
        ctx.beginPath();
        ctx.arc(0, 0, wide ? 0.68 : 0.47, 0, Math.PI * 2);
        ctx.stroke();
        break;
      }
    }
    // The letter (or OVER / UNDER) in a paper disc.
    ctx.fillStyle = CREAM;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.06;
    if (!wide) {
      ctx.beginPath();
      ctx.arc(0, 0.05, 0.34, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = INK;
    label(ctx, m.label, 0, 0.07, wide ? 0.42 : 0.48);
    if (correct) {
      ctx.strokeStyle = TOY_RAMPS.sunbeam[500];
      ctx.lineWidth = 0.14;
      ctx.beginPath();
      ctx.arc(0, 0, 1.05, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = TOY_RAMPS.sunbeam[500];
      label(ctx, "★", 0.95, -0.7, 0.5);
    }
    if (dim) {
      ctx.fillStyle = "rgba(31,29,54,0.32)";
      ctx.beginPath();
      ctx.arc(0, 0, 0.95, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

/**
 * D-29: what the last paint drew for each pad's label, in world units (`h` along the view depth): the debug hook
 * projects it to CSS px to prove the letters read at TV distance.
 */
export const padInk = new Map<DestKey, { w: number; h: number }>();

/** A polygon path in the current frame. */
function poly(ctx: Ctx, pts: ReadonlyArray<readonly [number, number]>) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
}

/** The cream halo around a rug letter's ink, in 100 px font units. */
const LETTER_HALO = 8;

/**
 * DER-18: the label filling `box` (screen-aligned, world units), painted flat on the deck at the glyph's true
 * proportions: one uniform scale, as large as fits the box with its cream halo, centred in it. Returns the ink size
 * in world units (`h` along the view depth).
 */
function padLabel(ctx: Ctx, text: string, box: RnRect): { w: number; h: number } {
  let ink = { w: 0, h: 0 };
  screenFrame(ctx, [0, 0], () => {
    ctx.translate((box.r0 + box.r1) / 2, (box.n0 + box.n1) / 2);
    ctx.font = `700 100px ${FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    const m = ctx.measureText(text);
    const iw = m.actualBoundingBoxLeft + m.actualBoundingBoxRight || 60 * text.length;
    const ih = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent || 72;
    const s = Math.min((box.r1 - box.r0) / (iw + LETTER_HALO), (box.n1 - box.n0) / (ih + LETTER_HALO));
    ctx.scale(s, s);
    const x = (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2;
    const y = (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    ctx.lineJoin = "round";
    ctx.strokeStyle = CREAM;
    ctx.lineWidth = LETTER_HALO;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = INK;
    ctx.fillText(text, x, y);
    ink = { w: iw * s, h: ih * s };
  }, 1);
  return ink;
}

type Ramp = (typeof TOY_RAMPS)["coral"];
/** #96: each answer's rug colour family, by slot (A coral, B mint, C sky, D sunbeam, E lavender, F berry). */
const SLOT_RAMPS: readonly Ramp[] = [TOY_RAMPS.coral, TOY_RAMPS.mint, TOY_RAMPS.sky, TOY_RAMPS.sunbeam, TOY_RAMPS.lavender, TOY_RAMPS.berry];

function padRamp(m: FloorMarker, i: number): Ramp {
  if (m.key === "side:over") return TOY_RAMPS.mint;
  if (m.key === "side:under") return TOY_RAMPS.coral;
  return SLOT_RAMPS[i % SLOT_RAMPS.length]!;
}

/** #96: a rug's weave. Each lettered answer gets its own; OVER and UNDER wear arrows pointing their way. */
export type RugPattern = "stripes" | "dots" | "gingham" | "chevron" | "diamonds" | "plaid" | "up" | "down";
const SLOT_PATTERNS: readonly RugPattern[] = ["stripes", "dots", "gingham", "chevron", "diamonds", "plaid"];

export function rugPatternFor(key: DestKey, i: number): RugPattern {
  if (key === "side:over") return "up";
  if (key === "side:under") return "down";
  return SLOT_PATTERNS[i % SLOT_PATTERNS.length]!;
}

/** Fills `b` (screen-aligned, world units, already clipped to the rug) with `pattern` in `hex`. */
function rugWeave(ctx: Ctx, pattern: RugPattern, b: RnRect, hex: string) {
  const { r0, r1, n0, n1 } = b;
  ctx.fillStyle = hex;
  ctx.strokeStyle = hex;
  switch (pattern) {
    case "stripes":
      for (let r = r0 + 0.35; r < r1; r += 0.8) ctx.fillRect(r, n0, 0.36, n1 - n0);
      break;
    case "dots":
      for (let n = n0 + 0.4, row = 0; n < n1; n += 0.7, row++)
        for (let r = r0 + 0.35 + (row % 2) * 0.35; r < r1; r += 0.7) {
          ctx.beginPath();
          ctx.arc(r, n, 0.15, 0, Math.PI * 2);
          ctx.fill();
        }
      break;
    case "gingham":
      ctx.save();
      ctx.globalAlpha = 0.55;
      for (let r = r0; r < r1; r += 1.0) ctx.fillRect(r, n0, 0.5, n1 - n0);
      for (let n = n0; n < n1; n += 1.0) ctx.fillRect(r0, n, r1 - r0, 0.5);
      ctx.restore();
      break;
    case "chevron":
      ctx.lineWidth = 0.2;
      ctx.lineJoin = "miter";
      for (let n = n0 + 0.3; n < n1 + 0.4; n += 0.75) {
        ctx.beginPath();
        for (let r = r0 - 0.4, k = 0; r < r1 + 0.4; r += 0.4, k++) ctx.lineTo(r, n + (k % 2) * 0.3);
        ctx.stroke();
      }
      ctx.lineJoin = "round";
      break;
    case "diamonds":
      for (let n = n0 + 0.45, row = 0; n < n1 + 0.4; n += 0.9, row++)
        for (let r = r0 + 0.45 + (row % 2) * 0.45; r < r1 + 0.4; r += 0.9) {
          poly(ctx, [
            [r, n - 0.32],
            [r + 0.26, n],
            [r, n + 0.32],
            [r - 0.26, n],
          ]);
          ctx.fill();
        }
      break;
    case "plaid":
      ctx.save();
      ctx.globalAlpha = 0.5;
      for (let r = r0 + 0.2; r < r1; r += 1.4) ctx.fillRect(r, n0, 0.55, n1 - n0);
      for (let n = n0 + 0.2; n < n1; n += 1.4) ctx.fillRect(r0, n, r1 - r0, 0.55);
      ctx.restore();
      ctx.lineWidth = 0.05;
      for (let r = r0 + 0.85; r < r1; r += 1.4) {
        ctx.beginPath();
        ctx.moveTo(r, n0);
        ctx.lineTo(r, n1);
        ctx.stroke();
      }
      for (let n = n0 + 0.85; n < n1; n += 1.4) {
        ctx.beginPath();
        ctx.moveTo(r0, n);
        ctx.lineTo(r1, n);
        ctx.stroke();
      }
      break;
    case "up":
    case "down": {
      // Fat arrows: up the screen (away from the camera) for OVER, down it for UNDER.
      const s = pattern === "up" ? -1 : 1;
      ctx.lineWidth = 0.17;
      for (let n = n0 + 0.55, row = 0; n < n1; n += 1.1, row++)
        for (let r = r0 + 0.55 + (row % 2) * 0.6; r < r1 - 0.2; r += 1.2) {
          ctx.beginPath();
          ctx.moveTo(r - 0.3, n - s * 0.18);
          ctx.lineTo(r, n + s * 0.18);
          ctx.lineTo(r + 0.3, n - s * 0.18);
          ctx.stroke();
        }
      break;
    }
  }
}

/**
 * #96 answer rug (D-29 pad): one per answer, its own colour family and weave (`rugPatternFor`), fringed ends and
 * an ink hem; its label panel sits at the rug's front-left in the darker shade, the big letter (or OVER / UNDER)
 * in ink with a cream stroke. Reveal: a warm glow sized by the vote share, a gold rim and star on the right
 * answer, a dim veil on the rest.
 */
function padMarker(ctx: Ctx, m: FloorMarker, pad: PadShape, i: number, reveal: RevealCue | null) {
  const share = reveal?.share[m.key] ?? 0;
  const correct = reveal?.correct.includes(m.key) ?? false;
  const dim = reveal !== null && reveal.correct.length > 0 && !correct;
  const ramp = padRamp(m, i);
  const rug = clipRect(pad.bed);
  const b = pad.bed;
  const l = pad.lane;
  const R = RUG_RADIUS;
  const shape = () => {
    ctx.beginPath();
    ctx.roundRect(b.r0, b.n0, b.r1 - b.r0, b.n1 - b.n0, R);
  };
  screenFrame(ctx, [0, 0], () => {
    // Paint only on the deck: the glow and fringe within PAD_CLIP, the rug itself within its on-deck part.
    ctx.save();
    poly(ctx, clipRect({ r0: b.r0 - 1.5, r1: b.r1 + 1.5, n0: b.n0 - 1.5, n1: b.n1 + 1.5 }));
    ctx.clip();
    if (reveal && share > 0) {
      ctx.strokeStyle = `rgba(255, 228, 130, ${0.35 + share * 0.6})`;
      ctx.lineWidth = 0.7 + share * 1.8;
      shape();
      ctx.stroke();
    }
    // Fringe tassels on both short ends (screen-left and right), then the rug, its weave and the stitched hem.
    ctx.strokeStyle = CREAM;
    ctx.lineWidth = 0.06;
    for (let n = b.n0 + R; n <= b.n1 - R + 1e-6; n += 0.22)
      for (const [r, d] of [
        [b.r0, -1],
        [b.r1, 1],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(r, n);
        ctx.lineTo(r + d * 0.2, n);
        ctx.stroke();
      }
    ctx.restore();
    ctx.save();
    poly(ctx, rug);
    ctx.clip();
    shape();
    ctx.fillStyle = ramp[200];
    ctx.fill();
    ctx.save();
    shape();
    ctx.clip();
    rugWeave(ctx, rugPatternFor(m.key, i), b, ramp[300]);
    ctx.restore();
    ctx.strokeStyle = "rgba(255, 248, 238, 0.9)";
    ctx.lineWidth = 0.06;
    ctx.setLineDash([0.2, 0.14]);
    ctx.beginPath();
    ctx.roundRect(b.r0 + 0.2, b.n0 + 0.2, b.r1 - b.r0 - 0.4, b.n1 - b.n0 - 0.4, R * 0.6);
    ctx.stroke();
    ctx.setLineDash([]);
    // The label panel: the rug's darker shade, its own cream stitching.
    ctx.fillStyle = ramp[500];
    ctx.beginPath();
    ctx.roundRect(l.r0 + 0.05, l.n0 + 0.05, l.r1 - l.r0 - 0.1, l.n1 - l.n0 - 0.1, 0.24);
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 248, 238, 0.85)";
    ctx.setLineDash([0.2, 0.14]);
    ctx.beginPath();
    ctx.roundRect(l.r0 + 0.2, l.n0 + 0.2, l.r1 - l.r0 - 0.4, l.n1 - l.n0 - 0.4, 0.16);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = INK;
    ctx.lineWidth = RUG_HEM;
    shape();
    ctx.stroke();
    ctx.restore();
    // DER-18: the top pick's gold band rings the rug just outside its hem, whole: no clip, and the layout keeps it
    // on the planks (`rugBounds`).
    if (correct) {
      const o = RIM_OFFSET;
      ctx.strokeStyle = TOY_RAMPS.sunbeam[500];
      ctx.lineWidth = RIM_WIDTH;
      ctx.beginPath();
      ctx.roundRect(b.r0 - o, b.n0 - o, b.r1 - b.r0 + 2 * o, b.n1 - b.n0 + 2 * o, R + o);
      ctx.stroke();
    }
  }, 1);
  padInk.set(m.key, padLabel(ctx, m.label, pad.label));
  screenFrame(ctx, [0, 0], () => {
    if (correct) {
      ctx.fillStyle = TOY_RAMPS.sunbeam[500];
      ctx.strokeStyle = INK;
      const [r, n] = [l.r1 - 0.05, l.n0 + 0.05];
      ctx.save();
      ctx.translate(r, n);
      ctx.font = `700 100px ${FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.scale(0.009, 0.009);
      ctx.lineWidth = 6;
      ctx.strokeText("★", 0, 0);
      ctx.fillText("★", 0, 0);
      ctx.restore();
    }
  }, 1);
  if (dim)
    screenFrame(ctx, [0, 0], () => {
      ctx.save();
      poly(ctx, rug);
      ctx.clip();
      ctx.fillStyle = "rgba(31,29,54,0.32)";
      shape();
      ctx.fill();
      ctx.restore();
    }, 1);
}

/** Act 5's stitched 5×5 Goal Bingo quilt, lit from the live spotlight state. */
function quilt(ctx: Ctx, at: XZ, cell: number, q: QuiltCue, time: number) {
  const inLine = new Set(q.lines.flat());
  screenFrame(ctx, at, () => {
    const half = cell * 2.5;
    ctx.fillStyle = TOY_RAMPS.peach[200];
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.08;
    ctx.beginPath();
    ctx.roundRect(-half - 0.18, -half - 0.18, half * 2 + 0.36, half * 2 + 0.36, 0.2);
    ctx.fill();
    ctx.stroke();
    for (let i = 0; i < 25; i++) {
      const cx = -half + (i % 5) * cell;
      const cy = -half + Math.floor(i / 5) * cell;
      const state = q.cells[i] ?? 0;
      ctx.fillStyle = state === 1 ? TOY_RAMPS.mint[300] : state === 2 ? "#D9D2E6" : state === 3 ? TOY_RAMPS.sunbeam[300] : CREAM;
      ctx.fillRect(cx + 0.05, cy + 0.05, cell - 0.1, cell - 0.1);
      if (inLine.has(i)) {
        // Completed lines ripple along their cells.
        const wave = 0.5 + 0.5 * Math.sin(time * 6 - (i % 5) - Math.floor(i / 5));
        ctx.fillStyle = `rgba(255, 209, 71, ${0.25 + wave * 0.45})`;
        ctx.fillRect(cx + 0.05, cy + 0.05, cell - 0.1, cell - 0.1);
      }
      ctx.strokeStyle = "rgba(31,29,54,0.55)";
      ctx.lineWidth = 0.035;
      ctx.setLineDash([0.08, 0.07]);
      ctx.strokeRect(cx + 0.1, cy + 0.1, cell - 0.2, cell - 0.2);
      ctx.setLineDash([]);
      ctx.fillStyle = INK;
      const mark = state === 1 ? "✓" : state === 3 ? "★" : state === 2 ? "·" : "";
      if (mark) label(ctx, mark, cx + cell / 2, cy + cell / 2 + 0.03, cell * 0.48);
    }
    if (q.spot !== null && q.spot >= 0 && q.spot < 25) {
      const cx = -half + (q.spot % 5) * cell;
      const cy = -half + Math.floor(q.spot / 5) * cell;
      const pulse = 0.5 + 0.5 * Math.sin(time * 5);
      ctx.strokeStyle = TOY_RAMPS.berry[500];
      ctx.lineWidth = 0.1 + pulse * 0.06;
      ctx.strokeRect(cx + 0.02, cy + 0.02, cell - 0.04, cell - 0.04);
      ctx.fillStyle = `rgba(255, 255, 255, ${0.15 + pulse * 0.25})`;
      ctx.fillRect(cx + 0.05, cy + 0.05, cell - 0.1, cell - 0.1);
    }
  }, 1.2);
}

function carpet(ctx: Ctx, c: NonNullable<FloorSpec["carpet"]>) {
  const [ax, ay] = px(c.from[0], c.from[1]);
  const [bx, by] = px(c.to[0], c.to[1]);
  ctx.save();
  ctx.lineCap = "butt";
  ctx.strokeStyle = INK;
  ctx.lineWidth = (c.width + 0.16) * K;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.stroke();
  ctx.strokeStyle = "#D63B3B";
  ctx.lineWidth = c.width * K;
  ctx.stroke();
  ctx.strokeStyle = TOY_RAMPS.sunbeam[500];
  ctx.lineWidth = 0.08 * K;
  ctx.setLineDash([0.2 * K, 0.14 * K]);
  const nx = -(by - ay);
  const ny = bx - ax;
  const l = Math.hypot(nx, ny) || 1;
  for (const s of [-1, 1]) {
    const ox = ((nx / l) * s * (c.width / 2 - 0.15) * K) | 0;
    const oy = ((ny / l) * s * (c.width / 2 - 0.15) * K) | 0;
    ctx.beginPath();
    ctx.moveTo(ax + ox, ay + oy);
    ctx.lineTo(bx + ox, by + oy);
    ctx.stroke();
  }
  ctx.restore();
}

function hazard(ctx: Ctx, h: NonNullable<FloorSpec["hazard"]>) {
  const [cx, cy] = px(h.at[0], h.at[1]);
  const r = h.r * K;
  for (let a = 0; a < 24; a++) {
    ctx.fillStyle = a % 2 === 0 ? TOY_RAMPS.sunbeam[500] : INK;
    ctx.beginPath();
    ctx.arc(cx, cy, r, (a / 24) * Math.PI * 2, ((a + 1) / 24) * Math.PI * 2);
    ctx.arc(cx, cy, r - 0.32 * K, ((a + 1) / 24) * Math.PI * 2, (a / 24) * Math.PI * 2, true);
    ctx.fill();
  }
}

/** Paints a whole set floor into `canvas` (created at the right size on first use). */
export function paintFloor(canvas: HTMLCanvasElement, spec: FloorSpec, state: FloorState, bounds: Rect = DECK_BOUNDS): HTMLCanvasElement {
  frame = bounds;
  PX = Math.round((bounds.x1 - bounds.x0) * K);
  PY = Math.round((bounds.z1 - bounds.z0) * K);
  if (canvas.width !== PX || canvas.height !== PY) {
    canvas.width = PX;
    canvas.height = PY;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  paintBase(ctx, spec.style);
  for (const r of spec.rugs) rug(ctx, r);
  if (spec.hazard) hazard(ctx, spec.hazard);
  if (spec.carpet) carpet(ctx, spec.carpet);
  if (spec.quilt && state.quilt) quilt(ctx, spec.quilt.at, spec.quilt.cell, state.quilt, state.time);
  else
    state.markers.forEach((m, i) => {
      if (m.pad) padMarker(ctx, m, m.pad, i, state.reveal);
      else marker(ctx, m, i, m.key.startsWith("side:") ? "station" : m.key === "text" ? "pad" : spec.look, state.reveal);
    });
  ctx.strokeStyle = INK;
  ctx.lineWidth = 10;
  ctx.strokeRect(0, 0, PX, PY);
  return canvas;
}

/** A sign board painting (ON AIR, the awards rosette banner). */
export function paintSign(kind: "on-air" | "rosette"): HTMLCanvasElement {
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  const font = FONT;
  if (kind === "on-air") {
    c.width = 512;
    c.height = 192;
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(6, 6, 500, 180, 36);
    ctx.fill();
    ctx.fillStyle = "#FF4D4D";
    ctx.beginPath();
    ctx.roundRect(22, 22, 468, 148, 26);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.25)";
    ctx.beginPath();
    ctx.roundRect(36, 30, 440, 40, 20);
    ctx.fill();
    ctx.fillStyle = "#FFF8EE";
    ctx.font = `700 108px ${font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("ON AIR", 256, 102);
    return c;
  }
  c.width = 768;
  c.height = 384;
  ctx.lineJoin = "round";
  // Ribbon banner.
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.moveTo(10, 150);
  ctx.lineTo(758, 150);
  ctx.lineTo(720, 230);
  ctx.lineTo(758, 310);
  ctx.lineTo(10, 310);
  ctx.lineTo(48, 230);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#D63B3B";
  ctx.beginPath();
  ctx.moveTo(26, 162);
  ctx.lineTo(742, 162);
  ctx.lineTo(706, 230);
  ctx.lineTo(742, 298);
  ctx.lineTo(26, 298);
  ctx.lineTo(62, 230);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#FFF8EE";
  ctx.font = `700 54px ${font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("2026 WRAPPED AWARDS", 384, 232);
  // Gold rosette.
  const cx = 384;
  const cy = 96;
  ctx.fillStyle = INK;
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * 62, cy + Math.sin(a) * 62, 28, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = TOY_RAMPS.sunbeam[500];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * 62, cy + Math.sin(a) * 62, 22, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(cx, cy, 62, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#F7C948";
  ctx.beginPath();
  ctx.arc(cx, cy, 55, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = INK;
  ctx.font = `700 64px ${font}`;
  ctx.fillText("★", cx, cy + 4);
  return c;
}
