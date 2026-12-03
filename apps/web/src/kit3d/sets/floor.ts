/**
 * Painted deck floors for the act sets (one Canvas2D texture covering the whole deck = one draw call):
 * the set's floor finish, its rugs / blankets / carpet, the round's lettered markers with proportional
 * reveal lighting, and Act 5's stitched Goal Bingo quilt. Repainted only when the cue changes (and at a
 * few Hz while the quilt animates).
 *
 * Floor glyphs are drawn in screen-aligned frames (rotated −45°, stretched along the view depth) so letters
 * read upright on the iso TV.
 */
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { DECK_BOUNDS, type Rect } from "../Island";
import { CREAM, INK } from "../look";
import type { DestKey, QuiltCue, RevealCue } from "./cue";
import type { XZ } from "./choreo";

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
  else state.markers.forEach((m, i) => marker(ctx, m, i, m.key.startsWith("side:") ? "station" : m.key === "text" ? "pad" : spec.look, state.reveal));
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
