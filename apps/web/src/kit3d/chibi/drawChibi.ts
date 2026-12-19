/**
 * Canvas2D illustrator for the Paper-Mario-style chibi standees.
 *
 * Every frame is drawn like a cel: flat base fill, a shade crescent left behind by shifting the base
 * toward the light, a soft highlight, then a bold `#1F1D36` ink line that is a touch heavier on the
 * shadow side. Units: a 200 × 300 cell, character drawn facing right (3/4), feet on y = 288; the extra
 * headroom keeps tall hats on a big selfie head inside the cell in every pose.
 *
 * The head is deliberately generous (~45% of the figure) so a player's cropped selfie can be stitched onto
 * it: the photo fills a round face window, the chosen hair frames it and the hat sits on top.
 */
import type { ToyHatId } from "@rewind-rumble/protocol";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import {
  HAIR_COLORS,
  INK,
  PANTS,
  SHOE,
  SKIN_TONES,
  shirtTone,
  type ChibiFace,
  type ChibiLook,
  type HairStyleId,
  type Tone,
} from "../look";

export const CELL_UNITS_W = 200;
export const CELL_UNITS_H = 300;
/** Rigs are authored on a 250-unit cell; everything is shifted down by this much. */
const HEADROOM = 50;
export const GROUND_Y = 238 + HEADROOM;
/** Head size relative to the authored rig (bigger = more room for the selfie). */
const HEAD_SCALE = 1.14;

const LINE = 5;
/** Light comes from the upper right (the side the chibi faces), so shade pools behind them. */
const LIGHT_X = 3.2;
const LIGHT_Y = -3.6;

type Ctx = CanvasRenderingContext2D;
type Pt = readonly [number, number];

export interface Rig {
  hipX: number;
  hipY: number;
  /** Torso rotation, + leans toward the facing side. */
  lean: number;
  headTilt: number;
  /** [shoulder angle from straight down (+ = forward), elbow bend]. */
  armBack: readonly [number, number];
  armFront: readonly [number, number];
  /** [hip angle from straight down (+ = forward), knee bend (− folds the shin back)]. */
  legBack: readonly [number, number];
  legFront: readonly [number, number];
  blink?: boolean;
  /** Squats: knees poke out in front of the shirt instead of tucking behind it. */
  legsOver?: boolean;
}

const STAND: Rig = {
  hipX: 0,
  hipY: 204,
  lean: 0,
  headTilt: 0,
  armBack: [-0.32, 0.25],
  armFront: [0.3, 0.3],
  legBack: [-0.12, 0.08],
  legFront: [0.14, -0.06],
};

export type FrameId =
  | "idle"
  | "blink"
  | "run0"
  | "run1"
  | "run2"
  | "run3"
  | "jump"
  | "toot0"
  | "toot1"
  | "yeet"
  | "cling0"
  | "cling1";

export const FRAME_IDS: readonly FrameId[] = [
  "idle",
  "blink",
  "run0",
  "run1",
  "run2",
  "run3",
  "jump",
  "toot0",
  "toot1",
  "yeet",
  "cling0",
  "cling1",
];

export const FRAME_RIGS: Record<FrameId, Rig> = {
  idle: STAND,
  blink: { ...STAND, blink: true },
  run0: { ...STAND, hipY: 200, lean: 0.2, headTilt: -0.04, armBack: [0.75, 1.1], armFront: [-0.8, 0.9], legBack: [-0.75, -0.9], legFront: [0.7, -0.25] },
  run1: { ...STAND, hipY: 204, lean: 0.18, armBack: [0.15, 1.0], armFront: [-0.2, 1.0], legBack: [-0.15, -1.3], legFront: [0.1, -0.1] },
  run2: { ...STAND, hipY: 200, lean: 0.2, headTilt: -0.04, armBack: [-0.8, 0.9], armFront: [0.75, 1.1], legBack: [0.7, -0.25], legFront: [-0.75, -0.9] },
  run3: { ...STAND, hipY: 204, lean: 0.18, armBack: [-0.2, 1.0], armFront: [0.15, 1.0], legBack: [0.1, -0.1], legFront: [-0.15, -1.3] },
  jump: { ...STAND, hipY: 198, lean: -0.05, headTilt: -0.08, armBack: [-2.5, -0.35], armFront: [2.45, 0.35], legBack: [-0.35, -1.0], legFront: [0.95, -1.5] },
  toot0: { ...STAND, hipX: -10, hipY: 214, lean: 0.5, headTilt: -0.14, armBack: [-0.35, 0.9], armFront: [-0.5, 0.8], legBack: [1.25, -1.6], legFront: [1.5, -1.75], legsOver: true },
  toot1: { ...STAND, hipX: -12, hipY: 215, lean: 0.55, headTilt: -0.18, armBack: [-0.3, 1.0], armFront: [-0.45, 0.9], legBack: [1.3, -1.65], legFront: [1.55, -1.8], legsOver: true },
  yeet: { ...STAND, hipY: 204, lean: -0.15, headTilt: 0.1, armBack: [-2.3, 0.4], armFront: [2.0, -0.5], legBack: [-0.6, -0.5], legFront: [0.45, -0.9] },
  cling0: { ...STAND, hipY: 206, headTilt: -0.05, armBack: [-2.45, 0.3], armFront: [2.4, -0.3], legBack: [-0.1, -0.35], legFront: [0.25, -0.5] },
  cling1: { ...STAND, hipY: 206, headTilt: 0.04, armBack: [-2.4, 0.35], armFront: [2.45, -0.25], legBack: [0.2, -0.6], legFront: [-0.05, -0.25] },
};

// ---------------------------------------------------------------------------
// Cel primitives
// ---------------------------------------------------------------------------

function cel(ctx: Ctx, path: Path2D, tone: Tone, opts: { line?: number; gloss?: Path2D | null; shift?: number } = {}) {
  const shift = opts.shift ?? 1;
  ctx.save();
  ctx.clip(path);
  ctx.fillStyle = tone.shade;
  ctx.fill(path);
  ctx.translate(LIGHT_X * shift, LIGHT_Y * shift);
  ctx.fillStyle = tone.base;
  ctx.fill(path);
  ctx.restore();
  if (opts.gloss) {
    ctx.save();
    ctx.clip(path);
    ctx.fillStyle = tone.light;
    ctx.fill(opts.gloss);
    ctx.restore();
  }
  ink(ctx, path, opts.line ?? LINE);
}

/** Bold ink line, slightly heavier on the shadow side for a brush-pen feel. */
function ink(ctx: Ctx, path: Path2D, w = LINE) {
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = INK;
  ctx.save();
  ctx.translate(-0.9, 1.1);
  ctx.lineWidth = w;
  ctx.stroke(path);
  ctx.restore();
  ctx.lineWidth = w;
  ctx.stroke(path);
}

function line(ctx: Ctx, pts: readonly Pt[], w: number, color: string = INK) {
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.stroke();
}

/** A shaded tube limb: ink casing, shade core, base core nudged toward the light. */
function tube(ctx: Ctx, pts: readonly Pt[], w: number, tone: Tone) {
  line(ctx, pts, w + LINE * 2, INK);
  line(ctx, pts, w, tone.shade);
  ctx.save();
  ctx.translate(w * 0.13, -w * 0.13);
  line(ctx, pts, w * 0.62, tone.base);
  ctx.restore();
}

function ellipse(cx: number, cy: number, rx: number, ry: number, rot = 0): Path2D {
  const p = new Path2D();
  p.ellipse(cx, cy, rx, ry, rot, 0, Math.PI * 2);
  return p;
}

function poly(pts: readonly Pt[]): Path2D {
  const p = new Path2D();
  p.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) p.lineTo(pts[i]![0], pts[i]![1]);
  p.closePath();
  return p;
}

const dir = (a: number): Pt => [Math.sin(a), Math.cos(a)];

function limb(origin: Pt, a: number, bend: number, l1: number, l2: number): [Pt, Pt, Pt] {
  const d1 = dir(a);
  const mid: Pt = [origin[0] + d1[0] * l1, origin[1] + d1[1] * l1];
  const d2 = dir(a + bend);
  const end: Pt = [mid[0] + d2[0] * l2, mid[1] + d2[1] * l2];
  return [origin, mid, end];
}

/** Rotate a point by `lean` around `about` (canvas y is down, so lean > 0 tips the top toward +x). */
function tip(p: Pt, lean: number, about: Pt): Pt {
  const x = p[0] - about[0];
  const y = p[1] - about[1];
  const c = Math.cos(lean);
  const s = Math.sin(lean);
  return [about[0] + x * c - y * s, about[1] + x * s + y * c];
}

// ---------------------------------------------------------------------------
// Body parts
// ---------------------------------------------------------------------------

function drawArm(ctx: Ctx, shoulder: Pt, a: number, bend: number, shirt: Tone, skin: Tone, sleeveTone: Tone) {
  const [s, e, h] = limb(shoulder, a, bend, 17, 15);
  // Short sleeve on the upper arm, skin forearm, round mitten hand.
  const sleeveEnd: Pt = [s[0] + (e[0] - s[0]) * 0.75, s[1] + (e[1] - s[1]) * 0.75];
  tube(ctx, [sleeveEnd, e, h], 10, skin);
  tube(ctx, [s, sleeveEnd], 15, sleeveTone);
  void shirt;
  const hand = ellipse(h[0], h[1], 8, 7.5);
  cel(ctx, hand, skin, { line: 4.5, shift: 0.6 });
}

const SHOE_RX = 12.5;
const SHOE_RY = 8;
const SHOE_LINE = 4.5;

/** One leg's joints and shoe (centre + tilt), shared by the painter and the sole measurement below. */
function legOf(hip: Pt, a: number, bend: number) {
  const [h, k, f] = limb(hip, a, bend, 17, 16);
  // Shoe points forward relative to the shin.
  const shin = Math.atan2(f[1] - k[1], f[0] - k[0]);
  const foot = shin - Math.PI / 2;
  return { h, k, f, foot, fx: f[0] + Math.cos(foot) * 5, fy: f[1] + Math.sin(foot) * 5 + 1 };
}

function drawLeg(ctx: Ctx, hip: Pt, a: number, bend: number) {
  const { h, k, f, foot, fx, fy } = legOf(hip, a, bend);
  tube(ctx, [h, k, f], 15, PANTS);
  const shoe = ellipse(fx, fy, SHOE_RX, SHOE_RY, foot);
  cel(ctx, shoe, SHOE, { line: SHOE_LINE, gloss: ellipse(fx + 3, fy - 3.5, 5, 2.2, foot), shift: 0.5 });
}

/** Both hips of a rig (frame-local, before `HEADROOM`): the legs hang off the hip line, not the leaning torso. */
const hipsOf = (rig: Rig): [Pt, Pt] => [
  [100 + rig.hipX - 11, rig.hipY + 2],
  [100 + rig.hipX + 11, rig.hipY + 2],
];

/**
 * Lowest inked point of a rig's shoes, in cell units: the tilted shoe ellipse's bottom plus its ink line, which
 * `ink` offsets 1.1 toward the shadow side. The rig's `GROUND_Y` is the ankle line; the soles reach ~12 units below.
 */
export function soleY(rig: Rig): number {
  const [back, front] = hipsOf(rig);
  const legs = [legOf(back, rig.legBack[0], rig.legBack[1]), legOf(front, rig.legFront[0], rig.legFront[1])];
  const low = Math.max(...legs.map((l) => l.fy + Math.hypot(SHOE_RX * Math.sin(l.foot), SHOE_RY * Math.cos(l.foot))));
  return low + 1.1 + SHOE_LINE / 2 + HEADROOM;
}

/** Where a standing chibi's soles bottom out in its cell (clipped to the cell: the atlas draws nothing lower). */
export const SOLE_Y = Math.min(CELL_UNITS_H, soleY(FRAME_RIGS.idle));

/**
 * Local Y of the centre of a `height`-tall standee quad that puts its soles (`SOLE_Y`), not the ankle line, on the
 * origin, so a chibi standing on the deck shows its whole shoe on top of the planks instead of sinking into them.
 */
export function standeeCenterY(height: number): number {
  return height / 2 - height * ((CELL_UNITS_H - SOLE_Y) / CELL_UNITS_H);
}

function torsoPath(): Path2D {
  const p = new Path2D();
  p.moveTo(-17, -44);
  p.quadraticCurveTo(0, -48, 17, -44);
  p.quadraticCurveTo(25, -42, 26, -32);
  p.lineTo(28, -2);
  p.quadraticCurveTo(28, 5, 21, 5);
  p.quadraticCurveTo(0, 8, -21, 5);
  p.quadraticCurveTo(-28, 5, -28, -2);
  p.lineTo(-26, -32);
  p.quadraticCurveTo(-25, -42, -17, -44);
  p.closePath();
  return p;
}

function drawTorso(ctx: Ctx, look: ChibiLook, tone: Tone) {
  // Seat of the pants peeks below the hem.
  const seat = new Path2D();
  seat.roundRect(-25, -6, 50, 18, 8);
  cel(ctx, seat, PANTS, { line: 4.5 });
  const body = torsoPath();
  cel(ctx, body, tone, { gloss: ellipse(12, -30, 7, 11, 0.3) });
  if (look.outfit === "chef-coat") {
    // Double-breasted buttons + a cherry neckerchief.
    for (const y of [-26, -14, -3]) {
      for (const x of [-7, 9]) {
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.arc(x, y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const scarf = poly([
      [-14, -45],
      [16, -45],
      [3, -30],
    ]);
    cel(ctx, scarf, { base: "#E8453C", shade: "#B4281F", light: "#FF7A70" }, { line: 4 });
  } else {
    // Tee collar.
    const collar = new Path2D();
    collar.moveTo(-11, -45);
    collar.quadraticCurveTo(1, -36, 13, -45);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3.5;
    ctx.lineCap = "round";
    ctx.stroke(collar);
  }
}

// ---------------------------------------------------------------------------
// Head, hair, face, hats (head-local: centre at 0,0, top of skull at y ≈ −45)
// ---------------------------------------------------------------------------

const HEAD_RX = 49;
const HEAD_RY = 44;
const FACE_X = 9;

/** Round face window the selfie fills (head-local units, nudged toward the side the chibi faces). */
export const SELFIE_WINDOW = { cx: 4, cy: 4, r: 34 } as const;

function selfieWindow(): Path2D {
  return ellipse(SELFIE_WINDOW.cx, SELFIE_WINDOW.cy, SELFIE_WINDOW.r, SELFIE_WINDOW.r);
}

/** Stitches the cropped selfie into the face window: photo, a strong skin-tone feather, then a faint ink seam. */
function drawSelfie(ctx: Ctx, selfie: CanvasImageSource, skin: Tone) {
  const { cx, cy, r } = SELFIE_WINDOW;
  const win = selfieWindow();
  ctx.save();
  ctx.clip(win);
  // Slight overscan so the feather never shows a hard photo edge.
  const s = r * 2.08;
  ctx.drawImage(selfie, cx - s / 2, cy - s / 2, s, s);
  const feather = ctx.createRadialGradient(cx, cy, r * 0.68, cx, cy, r);
  feather.addColorStop(0, "rgba(0,0,0,0)");
  feather.addColorStop(1, hexAlpha(skin.base, 0.82));
  ctx.fillStyle = feather;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  // A faint warm gloss so the photo reads as part of the cel, not a pasted sticker.
  const gloss = ctx.createLinearGradient(cx - r, cy - r, cx + r * 0.4, cy + r * 0.4);
  gloss.addColorStop(0, "rgba(255,248,238,0.22)");
  gloss.addColorStop(0.5, "rgba(255,248,238,0)");
  ctx.fillStyle = gloss;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  ctx.restore();
  // A faint seam, not a porthole frame: the feather does the stitching.
  ctx.strokeStyle = hexAlpha(INK, 0.45);
  ctx.lineWidth = 1.8;
  ctx.stroke(win);
}

function hexAlpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function headPath(): Path2D {
  // Slightly squarer cheeks than an ellipse: soft chibi bun.
  const p = new Path2D();
  p.moveTo(0, -HEAD_RY);
  p.bezierCurveTo(30, -HEAD_RY, HEAD_RX, -26, HEAD_RX, 2);
  p.bezierCurveTo(HEAD_RX, 28, 30, HEAD_RY, 2, HEAD_RY);
  p.bezierCurveTo(-28, HEAD_RY, -HEAD_RX, 28, -HEAD_RX, 2);
  p.bezierCurveTo(-HEAD_RX, -26, -30, -HEAD_RY, 0, -HEAD_RY);
  p.closePath();
  return p;
}

/** Point on the skull outline at angle a (0 = right, −π/2 = top), pushed out by `pad`. */
function skull(a: number, pad = 0): Pt {
  return [Math.cos(a) * (HEAD_RX + pad), Math.sin(a) * (HEAD_RY + pad)];
}

function hairCap(fringe: (p: Path2D) => void, pad = 4, from = Math.PI * 1.04, to = Math.PI * 1.98): Path2D {
  const p = new Path2D();
  const start = skull(from, pad);
  p.moveTo(start[0], start[1]);
  const steps = 18;
  for (let i = 1; i <= steps; i++) {
    const a = from + ((to - from) * i) / steps;
    const q = skull(a, pad);
    p.lineTo(q[0], q[1]);
  }
  fringe(p);
  p.closePath();
  return p;
}

function drawHairBack(ctx: Ctx, style: HairStyleId, tone: Tone, tucked: boolean) {
  if (style === "space-buns") {
    for (const side of [-1, 1]) {
      const x = side * 40;
      const y = tucked ? -21 : -45;
      cel(ctx, ellipse(x, y, 19, 19), tone, { gloss: ellipse(x + 4, y - 9, 8, 3, 0.3) });
      cel(ctx, ellipse(x, y, 10, 8, side * 0.6), tone, { line: 2.5 });
    }
  } else if (style === "braids") {
    for (const side of [-1, 1]) {
      for (let i = 4; i >= 0; i--) {
        const x = side * (46 + i * 2);
        const y = 2 + i * 12;
        const tilt = side * (i % 2 ? -0.65 : 0.65);
        cel(ctx, ellipse(x, y, 13 - i, 9, tilt), tone, { line: 3, gloss: ellipse(x + 2, y - 3, 5, 2, tilt) });
      }
      cel(ctx, ellipse(side * 53, 42, 10, 4), shirtTone("coral"), { line: 3 });
    }
  } else if (style === "mullet") {
    const tail = new Path2D();
    tail.moveTo(-48, -22);
    tail.quadraticCurveTo(-44, 28, -66, 42);
    tail.lineTo(-49, 39);
    tail.lineTo(-56, 56);
    tail.quadraticCurveTo(-15, 46, 18, 15);
    tail.closePath();
    cel(ctx, tail, tone);
  } else if (style === "beehive" && !tucked) {
    for (let i = 0; i < 3; i++) {
      const y = -75 + i * 16;
      cel(ctx, ellipse(0, y, 23 + 9 * i, 17), tone, { gloss: ellipse(9, y - 9, 10, 3, 0.2) });
    }
  } else if (style === "bob" || style === "drama-bob") {
    const p = new Path2D();
    p.moveTo(-56, 30);
    p.bezierCurveTo(-64, -40, -30, -58, 0, -56);
    p.bezierCurveTo(34, -58, 64, -36, 56, 26);
    p.quadraticCurveTo(52, 36, 42, 32);
    p.lineTo(-42, 34);
    p.quadraticCurveTo(-54, 38, -56, 30);
    p.closePath();
    cel(ctx, p, tone);
  } else if (style === "bun") {
    cel(ctx, ellipse(-6, -54, 17, 15), tone, { gloss: ellipse(-1, -60, 6, 3, -0.2) });
  } else if (style === "curly") {
    const p = new Path2D();
    for (const [x, y, r] of [
      [-50, 4, 15],
      [-46, 22, 13],
      [50, 2, 14],
      [-40, -30, 17],
    ] as const) {
      p.moveTo(x + r, y);
      p.arc(x, y, r, 0, Math.PI * 2);
    }
    cel(ctx, p, tone);
  }
}

function drawHairFront(ctx: Ctx, style: HairStyleId, tone: Tone, hatCovers: boolean) {
  if (style === "bald" || style === "combover") {
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(4, -6, 33, -2.2, -1.5);
    ctx.stroke();
    ctx.restore();
    if (style === "combover") {
      cel(ctx, ellipse(-47, -9, 7, 16, 0.3), tone, { line: 3 });
      for (let i = 0; i < 3; i++) {
        const strand = new Path2D();
        strand.moveTo(-48, -6);
        strand.bezierCurveTo(-45, -62 - i * 11, 10, -28 - i * 12, 34 + i * 6, -24 - i * 11);
        ink(ctx, strand, 4);
        ctx.strokeStyle = tone.light;
        ctx.lineWidth = 2;
        ctx.stroke(strand);
      }
    }
    return;
  }
  const gloss = ellipse(14, -36, 14, 4.5, 0.25);
  if (style === "pompadour" || style === "mohawk" || style === "mullet") {
    cel(ctx, hairCap((p) => p.quadraticCurveTo(4, -39, -50, -4)), tone, { gloss });
    if (hatCovers) return;
    const crest = new Path2D();
    if (style === "pompadour") {
      crest.moveTo(-48, -14);
      crest.bezierCurveTo(-44, -72, 56, -94, 53, -51);
      crest.bezierCurveTo(51, -26, 19, -27, 27, -47);
      crest.quadraticCurveTo(8, -32, -48, -14);
    } else if (style === "mohawk") {
      crest.moveTo(-19, -41);
      for (const [x, y] of [[-30, -78], [-10, -64], [1, -95], [11, -66], [29, -79], [19, -43], [4, -23]] as const) {
        crest.lineTo(x, y);
      }
    } else {
      crest.moveTo(-48, -13);
      crest.lineTo(-57, -49);
      crest.lineTo(-36, -43);
      crest.lineTo(-44, -64);
      crest.quadraticCurveTo(28, -63, 47, -22);
      crest.lineTo(12, -32);
      crest.lineTo(21, -20);
      crest.lineTo(-19, -30);
    }
    crest.closePath();
    cel(ctx, crest, tone, { gloss: style === "mohawk" ? ellipse(3, -61, 4, 13) : ellipse(14, -55, 16, 4, -0.3) });
  } else if (style === "bowl" || style === "drama-bob") {
    const cap = hairCap((p) => {
      if (style === "bowl") {
        p.lineTo(55, -13);
        p.quadraticCurveTo(0, -8, -55, -13);
      } else {
        p.lineTo(45, 31);
        p.quadraticCurveTo(31, 8, 29, -32);
        p.quadraticCurveTo(12, -12, -34, -10);
        p.lineTo(-48, 13);
      }
    }, 6);
    cel(ctx, cap, tone, { gloss });
  } else if (style === "tuft") {
    const cap = hairCap((p) => {
      p.quadraticCurveTo(44, -10, 36, -16);
      p.lineTo(26, -10);
      p.lineTo(20, -20);
      p.lineTo(8, -12);
      p.lineTo(2, -22);
      p.lineTo(-12, -14);
      p.lineTo(-20, -22);
      p.quadraticCurveTo(-38, -14, -50, 0);
    });
    cel(ctx, cap, tone, { gloss });
    if (!hatCovers) {
      const tuft = new Path2D();
      tuft.moveTo(-8, -44);
      tuft.quadraticCurveTo(-10, -62, 4, -66);
      tuft.quadraticCurveTo(-2, -56, 8, -48);
      tuft.quadraticCurveTo(14, -60, 26, -60);
      tuft.quadraticCurveTo(16, -52, 18, -44);
      tuft.closePath();
      cel(ctx, tuft, tone, { line: 4.5 });
    }
  } else if (style === "bob" || style === "bun" || style === "braids" || style === "space-buns" || style === "beehive") {
    const cap = hairCap((p) => {
      p.quadraticCurveTo(50, -6, 40, -10);
      p.quadraticCurveTo(14, -22, -6, -16);
      p.quadraticCurveTo(-30, -8, -50, 4);
    });
    cel(ctx, cap, tone, { gloss });
  } else if (style === "curly" || style === "afro") {
    const p = new Path2D();
    const bumps: Array<readonly [number, number, number]> = [
      [-42, -14, 14],
      [-30, -34, 15],
      [-8, -44, 16],
      [16, -42, 15],
      [36, -28, 14],
      [46, -10, 11],
      [26, -18, 11],
      [4, -22, 12],
      [-18, -18, 12],
    ];
    if (style === "afro") {
      for (let i = 0; i <= 12; i++) {
        const angle = Math.PI * (0.9 + i / 10);
        bumps.push([Math.cos(angle) * 50, Math.sin(angle) * (hatCovers ? 37 : 56), 16 + (i % 2)]);
      }
    }
    for (const [x, y, r] of bumps) {
      p.moveTo(x + r, y);
      p.arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.save();
    // Union of bumps: fill as one silhouette, ink only the outer rim.
    ctx.lineWidth = LINE * 2 + 1;
    ctx.strokeStyle = INK;
    ctx.stroke(p);
    ctx.fillStyle = tone.shade;
    ctx.fill(p);
    ctx.translate(LIGHT_X * 0.8, LIGHT_Y * 0.8);
    ctx.clip(p);
    ctx.fillStyle = tone.base;
    ctx.fill(p);
    ctx.restore();
    ctx.save();
    ctx.clip(p);
    ctx.fillStyle = tone.light;
    for (const [x, y, r] of bumps.slice(0, 6)) {
      ctx.beginPath();
      ctx.ellipse(x + r * 0.25, y - r * 0.45, r * 0.38, r * 0.16, 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  } else if (style === "spiky") {
    const p = new Path2D();
    const s0 = skull(Math.PI * 1.02, 2);
    p.moveTo(s0[0], s0[1] + 6);
    const spikes: Pt[] = [
      [-62, -30],
      [-36, -40],
      [-40, -70],
      [-12, -50],
      [2, -80],
      [16, -52],
      [42, -70],
      [38, -38],
      [62, -30],
      [48, -8],
    ];
    for (const s of spikes) p.lineTo(s[0], s[1]);
    p.lineTo(36, -16);
    p.lineTo(24, -8);
    p.lineTo(16, -20);
    p.lineTo(2, -10);
    p.lineTo(-6, -22);
    p.lineTo(-22, -12);
    p.lineTo(-30, -22);
    p.quadraticCurveTo(-42, -8, -50, 6);
    p.closePath();
    cel(ctx, p, tone, { gloss: ellipse(6, -52, 5, 14, 0.1) });
  }
}

function drawEar(ctx: Ctx, skin: Tone) {
  const ear = ellipse(-47, 6, 10, 12, -0.2);
  cel(ctx, ear, skin, { line: 4.5, shift: 0.5 });
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(-47, 7, 4.5, -1.2, 1.6);
  ctx.stroke();
}

function eyeDot(ctx: Ctx, x: number, y: number, rx = 6.5, ry = 9) {
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.arc(x + 1.8, y - 3.4, 2.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x - 2, y + 3.4, 1.1, 0, Math.PI * 2);
  ctx.fill();
}

function drawFace(ctx: Ctx, face: ChibiFace, blink: boolean, shades: boolean) {
  const L = FACE_X - 17;
  const R = FACE_X + 17;
  const ey = 6;
  // Blush.
  ctx.save();
  ctx.globalAlpha = face === "shocked" ? 0.25 : 0.5;
  ctx.fillStyle = TOY_RAMPS.coral[300];
  ctx.beginPath();
  ctx.ellipse(L - 10, 22, 8, 4.5, 0, 0, Math.PI * 2);
  ctx.ellipse(R + 11, 21, 7, 4.2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const showEyes = !shades;
  if (showEyes) {
    if (blink && face !== "shocked") {
      line(ctx, [[L - 6, ey + 2], [L, ey + 4], [L + 6, ey + 2]], 3.6);
      line(ctx, [[R - 6, ey + 2], [R, ey + 4], [R + 6, ey + 2]], 3.6);
    } else if (face === "idle") {
      eyeDot(ctx, L, ey);
      eyeDot(ctx, R, ey);
    } else if (face === "happy") {
      line(ctx, [[L - 7, ey + 4], [L, ey - 4], [L + 7, ey + 4]], 4.2);
      line(ctx, [[R - 7, ey + 4], [R, ey - 4], [R + 7, ey + 4]], 4.2);
    } else if (face === "mischievous") {
      for (const [x, flip] of [
        [L, -1],
        [R, 1],
      ] as const) {
        const e = new Path2D();
        e.moveTo(x - 8, ey - 2 + flip * 2.5);
        e.lineTo(x + 8, ey - 2 - flip * 2.5);
        e.quadraticCurveTo(x + 6, ey + 9, x, ey + 8);
        e.quadraticCurveTo(x - 7, ey + 8, x - 8, ey - 2 + flip * 2.5);
        e.closePath();
        ctx.fillStyle = INK;
        ctx.fill(e);
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.arc(x + 2, ey + 2.5, 1.9, 0, Math.PI * 2);
        ctx.fill();
      }
      line(ctx, [[L - 10, ey - 14], [L + 7, ey - 7]], 4.6);
      line(ctx, [[R + 10, ey - 15], [R - 7, ey - 7]], 4.6);
    } else {
      for (const x of [L, R]) {
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.ellipse(x, ey - 1, 9, 10.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3.6;
        ctx.stroke();
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.arc(x + 1, ey, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3.8;
      ctx.beginPath();
      ctx.arc(L, ey - 13, 8, -2.6, -0.6);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(R, ey - 13, 8, -2.5, -0.5);
      ctx.stroke();
    }
  }

  // Mouth.
  const mx = FACE_X + 1;
  if (face === "idle") {
    line(ctx, [[mx - 7, 25], [mx, 29], [mx + 7, 25]], 3.6);
  } else if (face === "happy") {
    const m = new Path2D();
    m.moveTo(mx - 12, 22);
    m.quadraticCurveTo(mx, 25, mx + 12, 22);
    m.quadraticCurveTo(mx + 10, 38, mx, 38);
    m.quadraticCurveTo(mx - 10, 38, mx - 12, 22);
    m.closePath();
    ctx.fillStyle = "#7A2335";
    ctx.fill(m);
    ctx.save();
    ctx.clip(m);
    ctx.fillStyle = TOY_RAMPS.coral[500];
    ctx.beginPath();
    ctx.ellipse(mx + 1, 38, 8, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ink(ctx, m, 3.6);
  } else if (face === "mischievous") {
    const m = new Path2D();
    m.moveTo(mx - 17, 19);
    m.quadraticCurveTo(mx, 25, mx + 17, 16);
    m.quadraticCurveTo(mx + 13, 34, mx - 1, 34);
    m.quadraticCurveTo(mx - 13, 34, mx - 17, 19);
    m.closePath();
    ctx.fillStyle = "#FFFFFF";
    ctx.fill(m);
    ctx.save();
    ctx.clip(m);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(mx - 18, 26.5);
    ctx.quadraticCurveTo(mx, 29, mx + 18, 24);
    for (const x of [-9, -2, 5, 11]) {
      ctx.moveTo(mx + x, 16);
      ctx.lineTo(mx + x, 36);
    }
    ctx.stroke();
    ctx.restore();
    ink(ctx, m, 3.6);
  } else {
    const m = ellipse(mx, 30, 6.5, 8.5);
    ctx.fillStyle = "#7A2335";
    ctx.fill(m);
    ink(ctx, m, 3.6);
    // Sweat drop.
    const d = new Path2D();
    d.moveTo(-40, -16);
    d.quadraticCurveTo(-31, -4, -36, 1);
    d.quadraticCurveTo(-42, 4, -45, -3);
    d.quadraticCurveTo(-46, -8, -40, -16);
    d.closePath();
    cel(ctx, d, { base: "#9FD8FF", shade: "#5FAEE8", light: "#E6F6FF" }, { line: 3.2, shift: 0.4 });
  }
}

const GOLD: Tone = { base: TOY_RAMPS.sunbeam[500], shade: TOY_RAMPS.sunbeam[600], light: TOY_RAMPS.sunbeam[200] };
const WHITE: Tone = { base: "#FFFFFF", shade: "#D9DAEA", light: "#FFFFFF" };
const CONE: Tone = { base: TOY_RAMPS.tangerine[500], shade: TOY_RAMPS.tangerine[600], light: TOY_RAMPS.tangerine[300] };

function drawHat(ctx: Ctx, hat: ToyHatId, hair: Tone) {
  switch (hat) {
    case "none":
    case "sunglasses":
      return;
    case "crown": {
      ctx.save();
      ctx.translate(0, -36);
      ctx.rotate(-0.12);
      const p = new Path2D();
      p.moveTo(-34, 4);
      p.lineTo(-38, -26);
      p.lineTo(-20, -12);
      p.lineTo(-10, -34);
      p.lineTo(2, -14);
      p.lineTo(16, -34);
      p.lineTo(24, -12);
      p.lineTo(40, -26);
      p.lineTo(36, 4);
      p.quadraticCurveTo(0, 10, -34, 4);
      p.closePath();
      cel(ctx, p, GOLD, { gloss: ellipse(16, -8, 12, 3.5, -0.1) });
      const band = new Path2D();
      band.moveTo(-35, -2);
      band.quadraticCurveTo(1, 4, 36, -3);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.stroke(band);
      for (const [x, y, c] of [
        [-38, -27, TOY_RAMPS.sky[500]],
        [-10, -35, TOY_RAMPS.coral[500]],
        [16, -35, TOY_RAMPS.mint[500]],
        [40, -27, TOY_RAMPS.sky[500]],
        [1, -3, TOY_RAMPS.coral[500]],
      ] as const) {
        const gem = ellipse(x, y, 5, 5);
        cel(ctx, gem, { base: c, shade: c, light: "#FFFFFF" }, { line: 3, gloss: ellipse(x + 1.5, y - 2, 1.6, 1.2) });
      }
      ctx.restore();
      return;
    }
    case "beanie": {
      const tone: Tone = { base: TOY_RAMPS.sky[300], shade: TOY_RAMPS.sky[500], light: TOY_RAMPS.sky[100] };
      const dome = new Path2D();
      dome.moveTo(-52, -6);
      dome.bezierCurveTo(-54, -54, -18, -66, 2, -66);
      dome.bezierCurveTo(28, -66, 56, -52, 52, -10);
      dome.closePath();
      cel(ctx, dome, tone, { gloss: ellipse(18, -50, 14, 5, 0.3) });
      ctx.save();
      ctx.clip(dome);
      ctx.strokeStyle = tone.shade;
      ctx.lineWidth = 2.5;
      for (let x = -40; x <= 40; x += 10) {
        ctx.beginPath();
        ctx.moveTo(x, -10);
        ctx.quadraticCurveTo(x * 0.6, -40, x * 0.2, -66);
        ctx.stroke();
      }
      ctx.restore();
      ink(ctx, dome, LINE);
      const band = new Path2D();
      band.moveTo(-56, -18);
      band.quadraticCurveTo(0, -30, 56, -22);
      band.lineTo(56, -4);
      band.quadraticCurveTo(0, -12, -56, 0);
      band.closePath();
      cel(ctx, band, { base: TOY_RAMPS.sky[500], shade: TOY_RAMPS.sky[600], light: TOY_RAMPS.sky[300] });
      ctx.save();
      ctx.clip(band);
      ctx.strokeStyle = TOY_RAMPS.sky[600];
      ctx.lineWidth = 2.6;
      for (let x = -52; x <= 54; x += 7) {
        ctx.beginPath();
        ctx.moveTo(x, -30);
        ctx.lineTo(x, 4);
        ctx.stroke();
      }
      ctx.restore();
      ink(ctx, band, LINE);
      cel(ctx, ellipse(4, -70, 13, 12), { base: "#F2F8FF", shade: TOY_RAMPS.sky[200], light: "#FFFFFF" });
      return;
    }
    case "chef": {
      const puff = new Path2D();
      for (const [x, y, r] of [
        [-24, -62, 20],
        [0, -76, 25],
        [24, -62, 20],
        [-8, -58, 20],
        [10, -58, 20],
      ] as const) {
        puff.moveTo(x + r, y);
        puff.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.save();
      ctx.strokeStyle = INK;
      ctx.lineWidth = LINE * 2;
      ctx.stroke(puff);
      ctx.fillStyle = WHITE.shade;
      ctx.fill(puff);
      ctx.clip(puff);
      ctx.translate(LIGHT_X, LIGHT_Y);
      ctx.fillStyle = WHITE.base;
      ctx.fill(puff);
      ctx.restore();
      ctx.strokeStyle = WHITE.shade;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(-12, -60, 12, 0.2, 1.4);
      ctx.moveTo(18, -56);
      ctx.arc(10, -62, 10, 0.4, 1.6);
      ctx.stroke();
      const band = new Path2D();
      band.moveTo(-36, -44);
      band.quadraticCurveTo(0, -52, 38, -46);
      band.lineTo(38, -26);
      band.quadraticCurveTo(0, -32, -36, -24);
      band.closePath();
      cel(ctx, band, WHITE);
      ctx.save();
      ctx.clip(band);
      ctx.strokeStyle = WHITE.shade;
      ctx.lineWidth = 2.5;
      for (let x = -26; x <= 30; x += 12) {
        ctx.beginPath();
        ctx.moveTo(x, -52);
        ctx.lineTo(x, -20);
        ctx.stroke();
      }
      ctx.restore();
      ink(ctx, band, LINE);
      return;
    }
    case "cone": {
      ctx.save();
      ctx.translate(2, -34);
      ctx.rotate(0.16);
      const body = new Path2D();
      body.moveTo(-30, -2);
      body.lineTo(-7, -86);
      body.quadraticCurveTo(0, -92, 7, -86);
      body.lineTo(30, -2);
      body.closePath();
      cel(ctx, body, CONE, { gloss: poly([[2, -80], [8, -82], [22, -14], [14, -12]]) });
      ctx.save();
      ctx.clip(body);
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(-40, -60, 80, 12);
      ctx.fillRect(-40, -32, 80, 13);
      ctx.restore();
      ink(ctx, body, LINE);
      const base = new Path2D();
      base.roundRect(-40, -6, 80, 13, 5);
      cel(ctx, base, CONE);
      ctx.restore();
      return;
    }
    case "party": {
      ctx.save();
      ctx.translate(-4, -36);
      ctx.rotate(-0.2);
      const body = poly([
        [-24, 2],
        [0, -62],
        [24, 0],
      ]);
      ctx.save();
      ctx.clip(body);
      ctx.fillStyle = TOY_RAMPS.berry[500];
      ctx.fillRect(-40, -70, 80, 80);
      ctx.fillStyle = TOY_RAMPS.sunbeam[500];
      for (let i = -4; i < 6; i++) {
        ctx.beginPath();
        ctx.moveTo(-40, i * 16);
        ctx.lineTo(40, i * 16 - 30);
        ctx.lineTo(40, i * 16 - 22);
        ctx.lineTo(-40, i * 16 + 8);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = "rgba(31,29,54,0.18)";
      ctx.fill(poly([[-24, 2], [0, -62], [-6, 4]]));
      ctx.restore();
      ink(ctx, body, LINE);
      cel(ctx, ellipse(0, -66, 9, 9), { base: TOY_RAMPS.mint[300], shade: TOY_RAMPS.mint[500], light: "#FFFFFF" }, { line: 4 });
      ctx.restore();
      return;
    }
    case "cat-ears": {
      for (const [x, r] of [
        [-28, -0.35],
        [30, 0.35],
      ] as const) {
        ctx.save();
        ctx.translate(x, -36);
        ctx.rotate(r);
        const ear = poly([
          [-15, 6],
          [-2, -26],
          [15, 6],
        ]);
        cel(ctx, ear, hair, { line: 4.5 });
        const inner = poly([
          [-7, 2],
          [-1, -14],
          [7, 2],
        ]);
        ctx.fillStyle = TOY_RAMPS.berry[300];
        ctx.fill(inner);
        ctx.restore();
      }
      return;
    }
  }
}

function drawShades(ctx: Ctx) {
  const L = FACE_X - 17;
  const R = FACE_X + 17;
  const lens = new Path2D();
  lens.roundRect(L - 13, -2, 24, 16, [3, 3, 9, 9]);
  lens.roundRect(R - 11, -2, 24, 16, [3, 3, 9, 9]);
  ctx.fillStyle = INK;
  ctx.fill(lens);
  ink(ctx, lens, 3.5);
  line(ctx, [[L + 10, 2], [R - 10, 2]], 3.5);
  line(ctx, [[L - 12, 2], [-44, -2]], 3.5);
  ctx.save();
  ctx.clip(lens);
  ctx.strokeStyle = "rgba(160, 210, 255, 0.75)";
  ctx.lineWidth = 3;
  for (const x of [L - 4, R - 2]) {
    ctx.beginPath();
    ctx.moveTo(x, 12);
    ctx.lineTo(x + 9, 0);
    ctx.stroke();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Whole frame
// ---------------------------------------------------------------------------

export function drawChibi(ctx: Ctx, look: ChibiLook, rig: Rig, face: ChibiFace, selfie: CanvasImageSource | null = null) {
  ctx.save();
  ctx.translate(0, HEADROOM);
  const skin = SKIN_TONES[look.skin];
  const hair = HAIR_COLORS[look.hairColor];
  const shirt = look.outfit === "chef-coat" ? WHITE : shirtTone(look.shirt);
  const hip: Pt = [100 + rig.hipX, rig.hipY];
  const at = (x: number, y: number): Pt => tip([hip[0] + x, hip[1] + y], rig.lean, hip);
  const shoulderB = at(-21, -33);
  const shoulderF = at(21, -33);
  // Lowered arms tuck under the head; raised arms (cling, jump, yeet) are drawn over it so hands show.
  const raisedB = Math.abs(rig.armBack[0] + rig.lean) > 1.6;
  const raisedF = Math.abs(rig.armFront[0] + rig.lean) > 1.6;
  const armB = () => drawArm(ctx, shoulderB, rig.armBack[0] + rig.lean, rig.armBack[1], shirt, skin, shirt);
  const armF = () => drawArm(ctx, shoulderF, rig.armFront[0] + rig.lean, rig.armFront[1], shirt, skin, shirt);
  const neck = at(0, -42);

  // Contact shadow is drawn in 3D; the cel only carries the figure.
  const legs = () => {
    const [back, front] = hipsOf(rig);
    drawLeg(ctx, back, rig.legBack[0], rig.legBack[1]);
    drawLeg(ctx, front, rig.legFront[0], rig.legFront[1]);
  };
  if (!raisedB) armB();
  if (!rig.legsOver) legs();

  ctx.save();
  ctx.translate(hip[0], hip[1]);
  ctx.rotate(rig.lean);
  drawTorso(ctx, look, shirt);
  ctx.restore();
  if (rig.legsOver) legs();
  if (!raisedF) armF();

  const headAngle = rig.lean * 0.55 + rig.headTilt;
  const lift = 40 * HEAD_SCALE;
  ctx.save();
  ctx.translate(neck[0] + Math.sin(headAngle) * lift, neck[1] - Math.cos(headAngle) * lift);
  ctx.rotate(headAngle);
  ctx.scale(HEAD_SCALE, HEAD_SCALE);
  const tucked = look.hat !== "none" && look.hat !== "sunglasses";
  const hatCovers = look.hair === "tuft" ? look.hat === "beanie" || look.hat === "chef" : tucked;
  drawHairBack(ctx, look.hair, hair, tucked);
  drawEar(ctx, skin);
  cel(ctx, headPath(), skin, { gloss: selfie ? null : ellipse(22, -24, 12, 7, 0.5), shift: 0.9 });
  if (selfie) {
    drawSelfie(ctx, selfie, skin);
    if (look.hat === "sunglasses") drawShades(ctx);
    // Keep the entire circular photo clear, including the forehead.
    ctx.save();
    const keep = new Path2D();
    keep.rect(-120, -140, 240, 240);
    keep.addPath(selfieWindow());
    ctx.clip(keep, "evenodd");
    drawHairFront(ctx, look.hair, hair, hatCovers);
    ctx.restore();
    // A beanie's cuff would hide the eyes: perch it a touch higher on a real face.
    if (look.hat === "beanie") ctx.translate(0, -8);
  } else {
    drawFace(ctx, face, rig.blink === true, look.hat === "sunglasses");
    if (look.hat === "sunglasses") drawShades(ctx);
    drawHairFront(ctx, look.hair, hair, hatCovers);
  }
  drawHat(ctx, look.hat, look.hair === "bald" ? { base: TOY_RAMPS.berry[500], shade: TOY_RAMPS.berry[600], light: TOY_RAMPS.berry[300] } : hair);
  ctx.restore();

  if (raisedB) armB();
  if (raisedF) armF();
  ctx.restore();
}
