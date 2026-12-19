/**
 * Hand-painted (Canvas2D) cel textures for the diorama: deck planks, rug, 2026 bunting, sky clouds and
 * the comic FX. Everything shares the same recipe as the chibis: flat fill, shade band, highlight, ink.
 */
import * as THREE from "three";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import { CREAM, INK } from "./look";

type Ctx = CanvasRenderingContext2D;

function canvas(w: number, h: number): [HTMLCanvasElement, Ctx] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("2D canvas unavailable");
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  return [c, ctx];
}

export function toTexture(c: HTMLCanvasElement, anisotropy = 8): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
}

/** Deterministic noise so every reload paints the same planks. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    s = Math.imul(s ^ (s >>> 13), 3266489917) >>> 0;
    return ((s ^ (s >>> 16)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Deck + rug
// ---------------------------------------------------------------------------

export function paintDeck(): HTMLCanvasElement {
  const S = 1024;
  const [c, ctx] = canvas(S, S);
  const rand = rng(7);
  const rows = 8;
  const h = S / rows;
  const woods = ["#DA9152", "#CC8144", "#EDB468", "#DE995B"];
  for (let r = 0; r < rows; r++) {
    const y = r * h;
    let x = -rand() * 300;
    while (x < S) {
      const len = 300 + rand() * 360;
      const wood = woods[Math.floor(rand() * woods.length)]!;
      ctx.fillStyle = wood;
      ctx.fillRect(x, y, len, h);
      // Top-edge sheen + bottom shade: each plank reads as a rounded board.
      ctx.fillStyle = "rgba(255, 236, 190, 0.55)";
      ctx.fillRect(x, y + 4, len, 9);
      ctx.fillStyle = "rgba(150, 80, 30, 0.22)";
      ctx.fillRect(x, y + h - 18, len, 14);
      // Grain.
      ctx.strokeStyle = "rgba(160, 92, 38, 0.42)";
      ctx.lineWidth = 3;
      for (let g = 0; g < 3; g++) {
        const gy = y + 26 + g * 30 + rand() * 10;
        ctx.beginPath();
        ctx.moveTo(x + 20, gy);
        ctx.bezierCurveTo(x + len * 0.3, gy - 8, x + len * 0.6, gy + 8, x + len - 30, gy - 2);
        ctx.stroke();
      }
      if (rand() > 0.55) {
        const kx = x + 60 + rand() * (len - 120);
        const ky = y + 30 + rand() * (h - 60);
        ctx.strokeStyle = "rgba(140, 78, 30, 0.55)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.ellipse(kx, ky, 14, 7, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      // Board end seam + nails.
      ctx.strokeStyle = "#6B3B1F";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + h);
      ctx.stroke();
      ctx.fillStyle = "#7A4526";
      for (const ny of [y + 26, y + h - 26]) {
        ctx.beginPath();
        ctx.arc(x + 14, ny, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      x += len;
    }
    ctx.strokeStyle = "#6B3B1F";
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(S, y);
    ctx.stroke();
  }
  ctx.strokeStyle = INK;
  ctx.lineWidth = 10;
  ctx.strokeRect(0, 0, S, S);
  return c;
}

export function paintRug(): HTMLCanvasElement {
  const W = 640;
  const H = 820;
  const [c, ctx] = canvas(W, H);
  const fr = 46;
  // Fringe on the short ends.
  ctx.strokeStyle = CREAM;
  ctx.lineWidth = 7;
  for (let x = 40; x <= W - 40; x += 22) {
    for (const [y0, y1] of [
      [4, fr + 8],
      [H - fr - 8, H - 4],
    ] as const) {
      ctx.strokeStyle = INK;
      ctx.lineWidth = 11;
      ctx.beginPath();
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
      ctx.stroke();
      ctx.strokeStyle = CREAM;
      ctx.lineWidth = 6;
      ctx.stroke();
    }
  }
  const lav = { 200: "#FFD49C", 300: "#DB7657", 500: "#923F43" };
  ctx.fillStyle = lav[300];
  ctx.beginPath();
  ctx.roundRect(14, fr, W - 28, H - fr * 2, 18);
  ctx.fill();
  ctx.fillStyle = lav[200];
  ctx.beginPath();
  ctx.roundRect(52, fr + 40, W - 104, H - fr * 2 - 80, 14);
  ctx.fill();
  ctx.strokeStyle = lav[500];
  ctx.lineWidth = 10;
  ctx.stroke();
  ctx.fillStyle = lav[300];
  ctx.beginPath();
  ctx.roundRect(110, fr + 100, W - 220, H - fr * 2 - 200, 10);
  ctx.fill();
  ctx.strokeStyle = CREAM;
  ctx.lineWidth = 5;
  ctx.setLineDash([16, 14]);
  ctx.stroke();
  ctx.setLineDash([]);
 ctx.fillStyle = "rgba(255,233,178,.2)";
 for (let y = fr + 16; y < H - fr - 16; y += 6) ctx.fillRect(26, y, W - 52, 2);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.roundRect(14, fr, W - 28, H - fr * 2, 18);
  ctx.stroke();
  return c;
}

// ---------------------------------------------------------------------------
// Bunting: the 4 numbered swallowtail pennants (2 0 2 6), laid out 4 × 1
// ---------------------------------------------------------------------------

export const BUNTING_CELLS = 4;

export function paintBunting(): HTMLCanvasElement {
  const cw = 200;
  const ch = 260;
  const [c, ctx] = canvas(cw * BUNTING_CELLS, ch);
  const flags: Array<{ color: { base: string; shade: string }; label: string }> = [
    { color: { base: TOY_RAMPS.coral[500], shade: TOY_RAMPS.coral[600] }, label: "2" },
    { color: { base: TOY_RAMPS.sunbeam[500], shade: TOY_RAMPS.sunbeam[600] }, label: "0" },
    { color: { base: TOY_RAMPS.mint[500], shade: TOY_RAMPS.mint[600] }, label: "2" },
    { color: { base: TOY_RAMPS.berry[300], shade: TOY_RAMPS.berry[500] }, label: "6" },
  ];
  flags.forEach((f, i) => {
    ctx.save();
    ctx.translate(i * cw, 0);
    const p = new Path2D();
    p.moveTo(18, 14);
    p.lineTo(cw - 18, 14);
    p.lineTo(cw - 18, ch - 18);
    p.lineTo(cw / 2, ch - 78);
    p.lineTo(18, ch - 18);
    p.closePath();
    ctx.save();
    ctx.clip(p);
    ctx.fillStyle = f.color.shade;
    ctx.fill(p);
    ctx.translate(10, -8);
    ctx.fillStyle = f.color.base;
    ctx.fill(p);
    ctx.restore();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 11;
    ctx.stroke(p);
    if (f.label) {
      ctx.font = `700 120px "Fredoka Variable", "Fredoka", system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 12;
      ctx.strokeStyle = INK;
      ctx.strokeText(f.label, cw / 2, 100);
      ctx.fillStyle = CREAM;
      ctx.fillText(f.label, cw / 2, 100);
    }
    ctx.restore();
  });
  return c;
}

// ---------------------------------------------------------------------------
// Sky clouds (atlas of 4 silhouettes)
// ---------------------------------------------------------------------------

/** Warm buttery sunset clouds: cream crowns over a golden belly, inked in soft toffee instead of plum. */
type Puff = readonly [x: number, y: number, r: number];

function cloudPath(puffs: readonly Puff[]): Path2D {
  const p = new Path2D();
  for (const [x, y, r] of puffs) {
    p.moveTo(x + r, y);
    p.arc(x, y, r, 0, Math.PI * 2);
  }
  return p;
}

export interface AtlasCell {
  /** UV rect in the atlas: [u0, v0, u1, v1] (v from the bottom). */
  uv: [number, number, number, number];
  aspect: number;
}

// ---------------------------------------------------------------------------
// Comic FX atlas: toot cloud, impact starburst, speed lines, glow dot
// ---------------------------------------------------------------------------

export interface FxCells {
  confetti: AtlasCell;
  toot: AtlasCell;
  burst: AtlasCell;
  speed: AtlasCell;
  glow: AtlasCell;
  shadow: AtlasCell;
  poof: AtlasCell;
  dust: AtlasCell;
}

/** Display face for comic lettering painted into the FX atlas (bundled with the design system). */
export const FX_LETTERING_FONT = '700 132px "Fredoka Variable", "Fredoka", "Nunito Variable", sans-serif';

/** A puffy cel cloud: ink rim, shade belly, base, highlight lozenges (same recipe as the toot cloud). */
function puffCloud(ctx: Ctx, puffs: readonly Puff[], tone: { deep: string; shade: string; base: string; light: string }, ink = 14) {
  const shape = cloudPath(puffs);
  ctx.save();
  ctx.lineWidth = ink;
  ctx.strokeStyle = INK;
  ctx.stroke(shape);
  ctx.fillStyle = tone.deep;
  ctx.fill(shape);
  ctx.clip(shape);
  ctx.translate(-8, -14);
  ctx.fillStyle = tone.shade;
  ctx.fill(shape);
  ctx.translate(-8, -16);
  ctx.fillStyle = tone.base;
  ctx.fill(shape);
  ctx.restore();
  ctx.save();
  ctx.clip(shape);
  ctx.fillStyle = tone.light;
  for (const [x, y, r] of puffs) {
    ctx.beginPath();
    ctx.ellipse(x - r * 0.28, y - r * 0.5, r * 0.38, r * 0.14, -0.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function star(ctx: Ctx, x: number, y: number, r: number, fill: string, rot = 0) {
  const p = new Path2D();
  for (let i = 0; i < 10; i++) {
    const a = rot + (i / 10) * Math.PI * 2 - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * 0.45;
    const px = x + Math.cos(a) * rr;
    const py = y + Math.sin(a) * rr;
    if (i === 0) p.moveTo(px, py);
    else p.lineTo(px, py);
  }
  p.closePath();
  ctx.fillStyle = fill;
  ctx.fill(p);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.stroke(p);
}

export function paintFx(): { canvas: HTMLCanvasElement; cells: FxCells } {
  const W = 2048;
  const H = 1024;
  const [c, ctx] = canvas(W, H);

  // --- Toot cloud (0..1024 × 0..768): puff cluster + green trail + tiny stars.
  const green = { base: "#79D86A", shade: "#3FA552", light: "#C2F5A6", deep: "#2E8443" };
  ctx.save();
  ctx.lineCap = "round";
  for (const [y, w] of [
    [520, 26],
    [470, 18],
    [570, 16],
  ] as const) {
    ctx.strokeStyle = INK;
    ctx.lineWidth = w + 12;
    ctx.beginPath();
    ctx.moveTo(60, y + 30);
    ctx.quadraticCurveTo(200, y - 10, 330, y - 30);
    ctx.stroke();
    ctx.strokeStyle = green.base;
    ctx.lineWidth = w;
    ctx.stroke();
  }
  ctx.restore();
  const puffs: Puff[] = [
    [470, 450, 130],
    [610, 360, 140],
    [760, 430, 130],
    [640, 540, 125],
    [820, 560, 100],
    [480, 590, 95],
    [370, 500, 80],
  ];
  const shape = cloudPath(puffs);
  ctx.save();
  ctx.lineWidth = 16;
  ctx.strokeStyle = INK;
  ctx.stroke(shape);
  ctx.fillStyle = green.deep;
  ctx.fill(shape);
  ctx.clip(shape);
  ctx.translate(-14, -22);
  ctx.fillStyle = green.shade;
  ctx.fill(shape);
  ctx.translate(-14, -26);
  ctx.fillStyle = green.base;
  ctx.fill(shape);
  ctx.restore();
  ctx.save();
  ctx.clip(shape);
  ctx.fillStyle = green.light;
  for (const [x, y, r] of puffs.slice(0, 5)) {
    ctx.beginPath();
    ctx.ellipse(x - r * 0.3, y - r * 0.5, r * 0.4, r * 0.15, -0.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = green.deep;
  ctx.lineWidth = 9;
  for (const [x, y, r] of [
    [600, 440, 60],
    [740, 520, 46],
  ] as const) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0.6, 2.4);
    ctx.stroke();
  }
  ctx.restore();
  star(ctx, 300, 300, 40, TOY_RAMPS.coral[500], 0.2);
  star(ctx, 900, 230, 34, TOY_RAMPS.mint[300], -0.3);
  star(ctx, 980, 640, 30, TOY_RAMPS.sunbeam[500], 0.4);
  star(ctx, 420, 700, 26, TOY_RAMPS.sunbeam[300], 0);
  star(ctx, 160, 420, 22, TOY_RAMPS.mint[500], 0.5);

  // --- Starburst (1024..1536 × 0..512).
  ctx.save();
  ctx.translate(1280, 256);
  const burst = (r0: number, r1: number, n: number, jitter: number, seed: number) => {
    const rand = rng(seed);
    const p = new Path2D();
    for (let i = 0; i < n * 2; i++) {
      const a = (i / (n * 2)) * Math.PI * 2;
      const r = i % 2 === 0 ? r1 * (1 - jitter * rand()) : r0 * (1 - jitter * 0.5 * rand());
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (i === 0) p.moveTo(x, y);
      else p.lineTo(x, y);
    }
    p.closePath();
    return p;
  };
  const outer = burst(120, 240, 13, 0.32, 3);
  ctx.lineWidth = 16;
  ctx.strokeStyle = INK;
  ctx.stroke(outer);
  ctx.fillStyle = "#E8453C";
  ctx.fill(outer);
  const mid = burst(80, 170, 13, 0.3, 4);
  ctx.fillStyle = TOY_RAMPS.tangerine[500];
  ctx.fill(mid);
  const inner = burst(50, 110, 11, 0.28, 5);
  ctx.fillStyle = "#FFF3D6";
  ctx.fill(inner);
  ctx.restore();

  // --- Speed lines (1024..2048 × 512..768).
  ctx.save();
  ctx.translate(1024, 512);
  for (const [y, len, w] of [
    [40, 860, 16],
    [100, 700, 12],
    [150, 900, 18],
    [205, 640, 11],
  ] as const) {
    const x0 = 1000 - len;
    const p = new Path2D();
    p.moveTo(x0, y);
    p.quadraticCurveTo(x0 + len * 0.5, y - w * 0.5, 1000, y - w / 2);
    p.lineTo(1000, y + w / 2);
    p.quadraticCurveTo(x0 + len * 0.5, y + w * 0.5, x0, y);
    p.closePath();
    ctx.lineWidth = 9;
    ctx.strokeStyle = INK;
    ctx.stroke(p);
    ctx.fillStyle = "#FFFFFF";
    ctx.fill(p);
  }
  ctx.restore();

  // --- Confetti pop (1536..2048 × 256..512): stars, streamers and dots.
  ctx.save();
  ctx.beginPath();
  ctx.rect(1538, 258, 508, 252);
  ctx.clip();
  const confetti = rng(11);
  const palette = [TOY_RAMPS.coral[500], TOY_RAMPS.sunbeam[500], TOY_RAMPS.mint[500], TOY_RAMPS.sky[500], TOY_RAMPS.berry[500], TOY_RAMPS.lavender[500]];
  for (let i = 0; i < 26; i++) {
    const x = 1570 + confetti() * 440;
    const y = 285 + confetti() * 200;
    const fill = palette[i % palette.length]!;
    if (i % 3 === 0) star(ctx, x, y, 16 + confetti() * 10, fill, confetti());
    else {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(confetti() * Math.PI);
      ctx.fillStyle = fill;
      ctx.strokeStyle = INK;
      ctx.lineWidth = 4;
      ctx.beginPath();
      if (i % 3 === 1) ctx.roundRect(-14, -5, 28, 10, 4);
      else ctx.arc(0, 0, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();

  // --- Fairy-light glow (1536..1792 × 0..256).
  const g = ctx.createRadialGradient(1664, 128, 0, 1664, 128, 128);
  g.addColorStop(0, "rgba(255, 228, 150, 0.95)");
  g.addColorStop(0.25, "rgba(255, 205, 110, 0.5)");
  g.addColorStop(1, "rgba(255, 190, 90, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(1536, 0, 256, 256);

  // --- Contact shadow (1792..2048 × 0..256).
  const s = ctx.createRadialGradient(1920, 128, 0, 1920, 128, 128);
  s.addColorStop(0, "rgba(31, 29, 54, 0.55)");
  s.addColorStop(0.6, "rgba(31, 29, 54, 0.4)");
  s.addColorStop(1, "rgba(31, 29, 54, 0)");
  ctx.fillStyle = s;
  ctx.fillRect(1792, 0, 256, 256);

  // --- POOF! cloud (0..576 × 768..1024): a cream comic cloud burst with ink lettering.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 768, 576, 256);
  ctx.clip();
  const poofTone = { deep: "#CBBFE0", shade: "#E4DCF1", base: "#FFFDF6", light: "#FFFFFF" };
  puffCloud(
    ctx,
    [
      [150, 905, 78],
      [262, 860, 92],
      [384, 878, 86],
      [472, 920, 62],
      [96, 952, 50],
      [320, 948, 74],
      [196, 960, 64],
    ],
    poofTone,
  );
  star(ctx, 46, 822, 24, TOY_RAMPS.sunbeam[500], 0.3);
  star(ctx, 540, 830, 20, TOY_RAMPS.coral[300], -0.2);
  ctx.font = FX_LETTERING_FONT;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.translate(292, 908);
  ctx.rotate(-0.06);
  ctx.lineWidth = 22;
  ctx.strokeStyle = "#FFFDF6";
  ctx.strokeText("POOF!", 0, 0);
  ctx.fillStyle = INK;
  ctx.fillText("POOF!", 0, 0);
  ctx.restore();

  // --- Landing dust (576..1024 × 768..1024): a low row of tan puffs that hug the deck.
  ctx.save();
  ctx.beginPath();
  ctx.rect(576, 768, 448, 256);
  ctx.clip();
  const dustTone = { deep: "#C9A47A", shade: "#E2C9A6", base: "#F7E9CF", light: "#FFF8EC" };
  puffCloud(
    ctx,
    [
      [650, 960, 44],
      [720, 930, 58],
      [800, 918, 66],
      [880, 934, 56],
      [950, 962, 42],
      [770, 972, 40],
      [860, 976, 38],
    ],
    dustTone,
    11,
  );
  ctx.restore();

  const cell = (x: number, y: number, w: number, h: number): AtlasCell => ({
    uv: [x / W, 1 - (y + h) / H, (x + w) / W, 1 - y / H],
    aspect: w / h,
  });
  return {
    canvas: c,
    cells: {
      confetti: cell(1536, 256, 512, 256),
      toot: cell(0, 0, 1024, 768),
      burst: cell(1024, 0, 512, 512),
      speed: cell(1024, 512, 1024, 256),
      glow: cell(1536, 0, 256, 256),
      shadow: cell(1792, 0, 256, 256),
      poof: cell(0, 768, 576, 256),
      dust: cell(576, 848, 448, 176),
    },
  };
}

/** A camera-facing quad (built in the XY plane) mapped to one atlas cell; `anchor` = bottom-centre or centre. */
export function cellQuad(cell: AtlasCell, height: number, anchor: "center" | "bottom" = "center"): THREE.PlaneGeometry {
  const g = new THREE.PlaneGeometry(height * cell.aspect, height);
  if (anchor === "bottom") g.translate(0, height / 2, 0);
  const uv = g.getAttribute("uv") as THREE.BufferAttribute;
  const [u0, v0, u1, v1] = cell.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  }
  return g;
}

/** Radially cut oak boards with a terrazzo compass rose and two brass stringers. */
export function paintCircularPlaza(){
 const [c,g]=canvas(1536,1536),rand=rng(32);
 g.translate(768,768);
 const tau=Math.PI*2;
 for(let i=0;i<36;i++){
 g.save();g.rotate(tau*i/36);
 for(let j=0;j<4;j++){
 const a=140+j*148,b=a+148;
 g.beginPath();g.arc(0,0,b,0,tau/36);g.arc(0,0,a,tau/36,0,true);g.closePath();
 g.fillStyle=["#DC9959","#DA9052","#E5AA68","#E8AB67"][Math.floor(rand()*4)]!;g.fill();
 g.strokeStyle="#945330";g.lineWidth=3;g.stroke();
 for(let n=0;n<6;n++){g.rotate(.022);g.fillStyle="rgba(114,61,40,.13)";g.fillRect(a+rand()*64,0,25+rand()*42,2);}
 g.rotate(-.132);
 }
 g.restore();
 }
 for(const r of [165,552,713]){
 g.beginPath();g.arc(0,0,r,0,tau);g.lineWidth=29;g.strokeStyle="#8A5038";g.stroke();g.lineWidth=20;g.strokeStyle="#FFE0A1";g.stroke();
 }
 g.fillStyle="#FFF0C6";g.beginPath();g.arc(0,0,151,0,tau);g.fill();
 for(let i=0;i<320;i++){
 const a=rand()*tau,r=Math.sqrt(rand())*150;
 g.fillStyle=i%2?"#DB9973":"#A6AAA2";g.fillRect(r*Math.cos(a),r*Math.sin(a),5,4);
 }
 for(let i=0;i<16;i++){
 g.rotate(tau/16);g.beginPath();g.moveTo(0,-29);g.lineTo(i%2?136:304,0);g.lineTo(0,29);g.closePath();
 g.fillStyle=i%2?"#CA654B":"#FFF3CC";g.fill();g.strokeStyle="#915937";g.lineWidth=4;g.stroke();
 }
 return c;
}
