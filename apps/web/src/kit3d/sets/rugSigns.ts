/**
 * DER-74 upright answer-rug signs. A letter painted flat on the deck reads squashed on the 30°-elevation iso TV, so
 * each answer rug instead gets a little household-item sign standing on its front-left label corner (the `lane` the
 * crowd already keeps clear in front of, `pads.ts`): a chalkboard easel, a framed picture, a cutting board, a
 * clipboard, a sticky-note pad or a pizza-box lid, cycling A–F. Each holds the TV card's letter badge (sunbeam fill,
 * ink outline, ink letter; mint on the winner, cream when dimmed), so the rug and the card read as one answer.
 *
 * The signs are art only: no collider, so chibis walk on and through the rug corner freely. All of them are camera-
 * facing cut-outs (the billboard standees' `CAMERA_QUAT` basis) painted into one atlas and drawn as one mesh, so
 * the letters keep their true proportions on screen.
 */
import * as THREE from "three";
import { NEUTRALS, TOY_RAMPS } from "@rewind-rumble/design-system";
import { DECK_TOP } from "../Island";
import { INK } from "../look";
import { RIGHT, UP } from "../stage";
import { rn, type XZ } from "./choreo";
import type { DestKey, RevealCue } from "./cue";
import type { FloorMarker } from "./floor";
import type { RnRect } from "./pads";

type Ctx = CanvasRenderingContext2D;

/** The household items a rug's letter stands on, in rug order (A easel, B frame, … F pizza box, then round again). */
export const SIGN_PROPS = ["easel", "frame", "cuttingBoard", "clipboard", "stickyNote", "pizzaBox"] as const;
export type SignProp = (typeof SIGN_PROPS)[number];
export const signPropFor = (i: number): SignProp => SIGN_PROPS[i % SIGN_PROPS.length]!;

/** The TV choice card's letter badge (`.rr-act-letter`): sunbeam fill, mint on the winner, cream when dimmed, ink outline. */
export const BADGE = {
  fill: TOY_RAMPS.sunbeam[500],
  winner: TOY_RAMPS.mint[500],
  dim: NEUTRALS.paper[200],
  ink: INK,
} as const;

/** A sign's height above the deck along the screen's up (world units), board and stand together. */
export const SIGN_H = 1.6;
/** The stand / feet under the board. */
const STAND_H = 0.28;
/** A lettered sign's width at most, and an OVER / UNDER banner's. */
export const SIGN_W = 1.24;
const WORD_W = 3.3;
/** The sign stands this far behind its rug's front edge (on the rug, its feet clear of the ink hem). */
export const SIGN_SETBACK = 0.3;
/** Its feet stay this far inside its label lane's sides. */
const LANE_PAD = 0.05;
/** A letter's cap height on its badge (world units, true proportions on screen), and an OVER / UNDER word's. */
export const LETTER_CAP = 0.72;
export const WORD_CAP = 0.55;
/** The badge's ink outline (≈ the TV card's 3 px on its 1.75em badge) and corner radius, in world units. */
const BADGE_STROKE = 0.065;
const BADGE_RADIUS = 0.16;
/** Board left showing around the badge (both sides together), and a word badge's padding beside its ink. */
const BADGE_SIDE = 0.24;
const BADGE_PAD = 0.3;
/** Atlas texels per world unit. */
export const SIGN_PPU = 160;

const FONT = '"Fredoka Variable", "Fredoka", "Nunito Variable", sans-serif';
/** Fredoka 700 caps: cap height ≈ 0.7 of the font size, glyphs ≈ 0.66 of it wide. */
const CAP = 0.7;
const GLYPH = 0.66;

export interface RugSign {
  key: DestKey;
  label: string;
  prop: SignProp;
  /** Feet centre on the ground, in screen-ground (r, n) and island (x, z). */
  r: number;
  n: number;
  at: XZ;
  /** Board width and total height (world units, along screen right / up). */
  w: number;
  h: number;
  /** The letter badge (world units): its size and its centre's height above the feet along screen up. */
  badge: { w: number; h: number; y: number };
  /** The letter's cap height (world units along screen up). */
  cap: number;
}

/** Where each answer rug's sign stands and how big it is, in marker order (rugs only, never the ✎ write-in). */
export function rugSigns(markers: readonly FloorMarker[]): RugSign[] {
  return markers.flatMap((m, i) => (m.pad ? [signFor(m.key, m.label, i, m.pad.lane)] : []));
}

/** The sign for the `i`th answer rug, labelled `label`, standing in its label `lane`. */
export function signFor(key: DestKey, label: string, i: number, lane: RnRect): RugSign {
  const word = label.length > 1;
  const room = lane.r1 - lane.r0 - 2 * LANE_PAD;
  const w = Math.min(word ? WORD_W : SIGN_W, room);
  // Hug the rug's front-left corner: the lane's left end on the wide two-rug banners, its middle on the grids.
  const r = Math.min((lane.r0 + lane.r1) / 2, lane.r0 + LANE_PAD + w / 2);
  const n = lane.n1 - SIGN_SETBACK;
  // The badge keeps BADGE_SIDE of board showing either side; a word's caps shrink to fit its banner.
  const cap = word ? Math.min(WORD_CAP, ((w - BADGE_SIDE - BADGE_PAD) * CAP) / (label.length * GLYPH)) : LETTER_CAP;
  const bh = cap / CAP + 0.04;
  const bw = word ? (label.length * GLYPH * cap) / CAP + BADGE_PAD : Math.min(w - BADGE_SIDE, bh);
  const board = SIGN_H - STAND_H;
  return { key, label, prop: signPropFor(i), r, n, at: rn(r, n), w, h: SIGN_H, badge: { w: bw, h: bh, y: STAND_H + board / 2 }, cap };
}

/** Each sign's atlas cell, in texels. */
export interface SignCell {
  x: number;
  w: number;
  h: number;
}

/** The atlas layout: cells side by side, each `w × h` world units at `SIGN_PPU`. */
export function signCells(signs: readonly RugSign[]): { cells: SignCell[]; width: number; height: number } {
  let x = 0;
  const cells = signs.map((s) => {
    const c = { x, w: Math.ceil(s.w * SIGN_PPU), h: Math.ceil(s.h * SIGN_PPU) };
    x += c.w + 2;
    return c;
  });
  return { cells, width: Math.max(2, x), height: Math.max(2, ...cells.map((c) => c.h)) };
}

/** The badge colour for `key` under `reveal`: the TV card's winner mint, its dimmed cream, else sunbeam. */
export function badgeFill(key: DestKey, reveal: RevealCue | null): string {
  if (!reveal || reveal.correct.length === 0) return BADGE.fill;
  return reveal.correct.includes(key) ? BADGE.winner : BADGE.dim;
}

/** Paints every sign into `canvas` (resized to the atlas) and returns the cells. */
export function paintRugSigns(canvas: HTMLCanvasElement, signs: readonly RugSign[], reveal: RevealCue | null): SignCell[] {
  const { cells, width, height } = signCells(signs);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return cells;
  ctx.clearRect(0, 0, width, height);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  signs.forEach((s, i) => {
    const c = cells[i]!;
    ctx.save();
    // One uniform scale: world units → texels, y down from the sign's top.
    ctx.translate(c.x, height - c.h);
    ctx.scale(SIGN_PPU, SIGN_PPU);
    paintSign(ctx, s, badgeFill(s.key, reveal), reveal?.correct.includes(s.key) ?? false);
    ctx.restore();
  });
  return cells;
}

const WOOD = "#C98B52";
const WOOD_DARK = "#9A6235";
const ink = (ctx: Ctx, lw = 0.05) => {
  ctx.strokeStyle = INK;
  ctx.lineWidth = lw;
  ctx.stroke();
};
const rrect = (ctx: Ctx, x: number, y: number, w: number, h: number, rad: number) => {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, rad);
};

/** One sign in world units, (0, 0) its top-left, `s.w × s.h`. */
function paintSign(ctx: Ctx, s: RugSign, fill: string, star: boolean) {
  const { w, h } = s;
  const top = 0.04;
  const board = h - STAND_H - top;
  const bx = 0.06;
  const bw = w - 0.12;
  switch (s.prop) {
    case "easel": {
      // Wooden A-frame legs, the slate board with a chalk tray.
      ctx.beginPath();
      ctx.moveTo(w * 0.3, top + 0.1);
      ctx.lineTo(w * 0.12, h - 0.03);
      ctx.moveTo(w * 0.7, top + 0.1);
      ctx.lineTo(w * 0.88, h - 0.03);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 0.13;
      ctx.stroke();
      ctx.strokeStyle = WOOD;
      ctx.lineWidth = 0.07;
      ctx.stroke();
      rrect(ctx, bx, top, bw, board, 0.08);
      ctx.fillStyle = WOOD;
      ctx.fill();
      ink(ctx);
      rrect(ctx, bx + 0.08, top + 0.08, bw - 0.16, board - 0.16, 0.04);
      ctx.fillStyle = "#2F5D50";
      ctx.fill();
      rrect(ctx, bx - 0.03, top + board - 0.02, bw + 0.06, 0.09, 0.03);
      ctx.fillStyle = WOOD_DARK;
      ctx.fill();
      ink(ctx, 0.04);
      break;
    }
    case "frame": {
      // A gilt tabletop frame on its kickstand feet, a cream mat inside.
      for (const x of [w * 0.28, w * 0.72]) {
        rrect(ctx, x - 0.06, top + board - 0.1, 0.12, STAND_H + 0.06, 0.04);
        ctx.fillStyle = TOY_RAMPS.sunbeam[600];
        ctx.fill();
        ink(ctx, 0.04);
      }
      rrect(ctx, bx, top, bw, board, 0.06);
      ctx.fillStyle = "#E9B949";
      ctx.fill();
      ink(ctx);
      rrect(ctx, bx + 0.06, top + 0.06, bw - 0.12, board - 0.12, 0.03);
      ctx.strokeStyle = TOY_RAMPS.sunbeam[600];
      ctx.lineWidth = 0.03;
      ctx.stroke();
      rrect(ctx, bx + 0.11, top + 0.11, bw - 0.22, board - 0.22, 0.02);
      ctx.fillStyle = NEUTRALS.paper[100];
      ctx.fill();
      break;
    }
    case "cuttingBoard": {
      // A round-shouldered chopping board with its hanging-hole handle, on a little plate stand.
      rrect(ctx, w * 0.2, h - STAND_H + 0.02, w * 0.6, STAND_H - 0.06, 0.06);
      ctx.fillStyle = "#8D93A6";
      ctx.fill();
      ink(ctx, 0.04);
      rrect(ctx, w / 2 - 0.17, top, 0.34, 0.22, 0.1);
      ctx.fillStyle = WOOD;
      ctx.fill();
      ink(ctx);
      rrect(ctx, bx, top + 0.12, bw, board - 0.12, 0.22);
      ctx.fillStyle = WOOD;
      ctx.fill();
      ink(ctx);
      ctx.beginPath();
      ctx.arc(w / 2, top + 0.08, 0.045, 0, Math.PI * 2);
      ctx.fillStyle = INK;
      ctx.fill();
      ctx.strokeStyle = WOOD_DARK;
      ctx.lineWidth = 0.025;
      for (const y of [0.35, 0.55, 0.8]) {
        ctx.beginPath();
        ctx.moveTo(bx + 0.14, top + board * y);
        ctx.quadraticCurveTo(w / 2, top + board * y - 0.06, bw - 0.08, top + board * y);
        ctx.stroke();
      }
      break;
    }
    case "clipboard": {
      // A clipboard propped on a wedge, paper sheet and a silver clip.
      ctx.beginPath();
      ctx.moveTo(w * 0.25, h - 0.03);
      ctx.lineTo(w * 0.75, h - 0.03);
      ctx.lineTo(w * 0.62, h - STAND_H);
      ctx.lineTo(w * 0.38, h - STAND_H);
      ctx.closePath();
      ctx.fillStyle = WOOD_DARK;
      ctx.fill();
      ink(ctx, 0.04);
      rrect(ctx, bx, top + 0.06, bw, board - 0.06, 0.08);
      ctx.fillStyle = "#A86B3C";
      ctx.fill();
      ink(ctx);
      rrect(ctx, bx + 0.08, top + 0.16, bw - 0.16, board - 0.22, 0.02);
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      rrect(ctx, w / 2 - 0.22, top, 0.44, 0.16, 0.05);
      ctx.fillStyle = "#C9CED6";
      ctx.fill();
      ink(ctx, 0.04);
      break;
    }
    case "stickyNote": {
      // A pink sticky-note pad on a wooden block, its top sheet curling.
      rrect(ctx, w * 0.15, h - STAND_H, w * 0.7, STAND_H - 0.03, 0.05);
      ctx.fillStyle = WOOD;
      ctx.fill();
      ink(ctx, 0.04);
      rrect(ctx, bx + 0.04, top + 0.05, bw - 0.04, board - 0.02, 0.03);
      ctx.fillStyle = TOY_RAMPS.berry[300];
      ctx.fill();
      ink(ctx, 0.04);
      ctx.beginPath();
      ctx.moveTo(bx, top);
      ctx.lineTo(bw + bx - 0.24, top);
      ctx.quadraticCurveTo(bw + bx - 0.02, top + 0.06, bw + bx - 0.02, top + 0.26);
      ctx.lineTo(bw + bx - 0.02, top + board - 0.06);
      ctx.lineTo(bx, top + board - 0.06);
      ctx.closePath();
      ctx.fillStyle = TOY_RAMPS.berry[200];
      ctx.fill();
      ink(ctx);
      break;
    }
    case "pizzaBox": {
      // A pizza-box lid propped open on its base, a red-check trim.
      rrect(ctx, 0.02, h - STAND_H + 0.04, w - 0.04, STAND_H - 0.08, 0.04);
      ctx.fillStyle = "#D8B98C";
      ctx.fill();
      ink(ctx, 0.04);
      rrect(ctx, bx, top, bw, board, 0.04);
      ctx.fillStyle = "#E2C597";
      ctx.fill();
      ink(ctx);
      ctx.save();
      rrect(ctx, bx, top, bw, board, 0.04);
      ctx.clip();
      ctx.fillStyle = "#E5484D";
      const sq = 0.1;
      for (let x = bx, k = 0; x < bx + bw; x += sq, k++) {
        if (k % 2 === 0) ctx.fillRect(x, top, sq, sq);
        if (k % 2 === 1) ctx.fillRect(x, top + board - sq, sq, sq);
      }
      ctx.restore();
      break;
    }
  }
  badge(ctx, s, fill);
  if (star) {
    ctx.save();
    ctx.translate(w - 0.16, 0.16);
    ctx.scale(0.0042, 0.0042);
    ctx.font = `700 100px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 14;
    ctx.strokeStyle = INK;
    ctx.fillStyle = TOY_RAMPS.sunbeam[500];
    ctx.strokeText("★", 0, 0);
    ctx.fillText("★", 0, 0);
    ctx.restore();
  }
}

/** The TV card's letter badge centred on the board: rounded square, ink outline, big ink letter. */
function badge(ctx: Ctx, s: RugSign, fill: string) {
  const { w: bw, h: bh, y } = s.badge;
  const cx = s.w / 2;
  const cy = s.h - y;
  rrect(ctx, cx - bw / 2, cy - bh / 2, bw, bh, BADGE_RADIUS);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = BADGE.ink;
  ctx.lineWidth = BADGE_STROKE;
  ctx.stroke();
  ctx.save();
  ctx.translate(cx, cy);
  // Rasterise at 100 px per cap/CAP, then scale back: one uniform scale, never stretched.
  const k = s.cap / CAP / 100;
  ctx.scale(k, k);
  ctx.font = `700 100px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = BADGE.ink;
  ctx.fillText(s.label, 0, (CAP * 100) / 2);
  ctx.restore();
}

/**
 * One quad per sign in the camera's basis (screen right × screen up, facing the TV), its feet on the deck, UVs into
 * the atlas. Island-local positions.
 */
export function rugSignGeometry(signs: readonly RugSign[], cells: readonly SignCell[], atlas: { width: number; height: number }): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const p = new THREE.Vector3();
  signs.forEach((s, i) => {
    const c = cells[i]!;
    const base = new THREE.Vector3(s.at[0], DECK_TOP + 0.01, s.at[1]);
    const u0 = c.x / atlas.width;
    const u1 = (c.x + s.w * SIGN_PPU) / atlas.width;
    const v1 = 1 - (atlas.height - c.h) / atlas.height;
    const v0 = v1 - (s.h * SIGN_PPU) / atlas.height;
    const k = pos.length / 3;
    for (const [dx, dy, u, v] of [
      [-s.w / 2, 0, u0, v0],
      [s.w / 2, 0, u1, v0],
      [s.w / 2, s.h, u1, v1],
      [-s.w / 2, s.h, u0, v1],
    ] as const) {
      p.copy(base).addScaledVector(RIGHT, dx).addScaledVector(UP, dy);
      pos.push(p.x, p.y, p.z);
      uv.push(u, v);
    }
    idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
