/**
 * DER-18 answer rugs polish (Derek's Dec 4 4K preview): on every deck tier and every rug layout (Act 1 A–F, Act 2
 * A–D, Act 5 UNDER / OVER) each rug and its gold top-pick outline sit wholly on the deck with margin and the gold
 * outline is drawn whole (never clipped). DER-74: a letter flat on the deck read squashed on the iso TV, so the
 * floor carries none; each rug's letter stands upright on a camera-facing household-item sign at its front-left
 * corner, TV-card badge colours, art only (no collider), clear of the crowd, legible at TV distance on every tier.
 *
 * The paint checks run the real `paintFloor` against a recording 2D context that tracks the transform, the path
 * and the clip stack, so they see exactly what lands on the floor texture.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { CHIBI_RADIUS, tierCamera } from "../../components/lobby/layout";
import { DECK_TIERS, DECK_TOP, deckLayout, onDeck, type DeckLayout } from "../Island";
import { RIGHT, UP } from "../stage";
import { rn, toRn } from "./choreo";
import { stageCueFor, type DestKey, type MarkerSpec, type RevealCue } from "./cue";
import { ACT_CAMERA, SET_DEFS } from "./defs";
import { FLOOR_W, paintFloor, type FloorMarker } from "./floor";
import { INK } from "../look";
import { clipRect, markerPlan, PAD_CLIP, RUG_HEM, type RnRect } from "./pads";
import { BADGE, badgeFill, paintRugSigns, rugSignGeometry, rugSigns, SIGN_PPU, SIGN_PROPS, SIGN_W, signCells, signPropFor, type RugSign } from "./rugSigns";

const choices = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label: `Choice ${i}` }));
const vote = (phase: string, n: number) =>
  stageCueFor({
    version: 1,
    scores: {},
    phase,
    step: "vote",
    prompt: { roundId: "r1", kind: "multiple_choice", title: "?", choices: choices(n), allowText: false },
  } as unknown as ShowStateSnapshot).markers;
const overUnder = () =>
  stageCueFor({
    version: 1,
    scores: {},
    phase: "act5_wrapped_bingo",
    step: "vote",
    prompt: { roundId: "o1", kind: "over_under", title: "?", choices: [], allowText: false },
  } as unknown as ShowStateSnapshot).markers;

/** Act 1 A–F, Act 2 A–D, Act 5 UNDER / OVER, plus every other choice count the grids host. */
const CASES: ReadonlyArray<{ name: string; set: keyof typeof SET_DEFS; markers: MarkerSpec[] }> = [
  ...[2, 3, 4, 5, 6].map((n) => ({ name: `Act 1 ${n} choices`, set: "act1_receipts" as const, markers: vote("act1_receipts", n) })),
  ...[2, 3, 4].map((n) => ({ name: `Act 2 ${n} choices`, set: "act2_freeze_frame" as const, markers: vote("act2_freeze_frame", n) })),
  { name: "Act 5 Over / Under", set: "act5_wrapped_bingo", markers: overUnder() },
];

/** How far inside the plank deck (island units) every painted rug edge, outline included, must stay. */
const DECK_MARGIN = 0.3;
const GOLD = TOY_RAMPS.sunbeam[500].toLowerCase();

// ---- a recording CanvasRenderingContext2D -------------------------------------------------------------------

type M = [number, number, number, number, number, number];
type P = [number, number];
const mul = (m: M, n: M): M => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const app = (m: M, x: number, y: number): P => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Glyph metrics at 100 px (Fredoka 700 caps are ~70 px tall and 52–74 px wide). */
const GLYPH_W: Record<string, number> = { A: 72, B: 62, C: 64, D: 66, E: 54, F: 52, O: 74, V: 70, R: 62, U: 66, N: 68 };

interface TextDraw {
  text: string;
  kind: "fill" | "stroke";
  m: M;
  x: number;
  y: number;
  lineWidth: number;
  metrics: { l: number; r: number; a: number; d: number };
}
interface StrokeDraw {
  style: string;
  /** Path outline sampled in canvas px, with the line half-width in canvas px. */
  pts: P[];
  half: number;
  clips: P[][];
}

function recorder() {
  let m: M = [1, 0, 0, 1, 0, 0];
  let clips: P[][] = [];
  let path: P[][] = [];
  const stack: Array<{ m: M; clips: P[][]; state: Record<string, unknown> }> = [];
  const state: Record<string, unknown> = { lineWidth: 1, strokeStyle: "#000", fillStyle: "#000", font: "10px sans-serif" };
  const texts: TextDraw[] = [];
  const strokes: StrokeDraw[] = [];
  const scaleOf = (mm: M) => Math.sqrt(Math.abs(mm[0] * mm[3] - mm[1] * mm[2]));
  const sub = () => {
    if (!path.length || path[path.length - 1]!.length === 0) path.push([]);
    return path[path.length - 1]!;
  };
  const metrics = (text: string) => {
    const px = Number(/(\d+(?:\.\d+)?)px/.exec(String(state.font))?.[1] ?? 10) / 100;
    const w = [...text].reduce((s, ch) => s + (GLYPH_W[ch] ?? 66), 0) * px;
    return { l: 0, r: w, a: 70 * px, d: 0 };
  };
  const roundRect = (x: number, y: number, w: number, h: number, rad: number) => {
    const s: P[] = [];
    const rr = Math.max(0, Math.min(rad, Math.abs(w) / 2, Math.abs(h) / 2));
    const corners: Array<[number, number, number]> = [
      [x + w - rr, y + rr, -Math.PI / 2],
      [x + w - rr, y + h - rr, 0],
      [x + rr, y + h - rr, Math.PI / 2],
      [x + rr, y + rr, Math.PI],
    ];
    for (const [cx, cy, a0] of corners) for (let k = 0; k <= 8; k++) s.push(app(m, cx + rr * Math.cos(a0 + (k * Math.PI) / 16), cy + rr * Math.sin(a0 + (k * Math.PI) / 16)));
    path.push(s, []);
  };
  const ctx: Record<string, unknown> = {
    save: () => stack.push({ m: [...m] as M, clips: [...clips], state: { ...state } }),
    restore: () => {
      const s = stack.pop();
      if (!s) return;
      m = s.m;
      clips = s.clips;
      Object.assign(state, s.state);
    },
    translate: (x: number, y: number) => (m = mul(m, [1, 0, 0, 1, x, y])),
    scale: (x: number, y: number) => (m = mul(m, [x, 0, 0, y, 0, 0])),
    rotate: (a: number) => (m = mul(m, [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0])),
    beginPath: () => (path = []),
    closePath: () => {},
    moveTo: (x: number, y: number) => path.push([app(m, x, y)]),
    lineTo: (x: number, y: number) => sub().push(app(m, x, y)),
    rect: (x: number, y: number, w: number, h: number) => path.push([app(m, x, y), app(m, x + w, y), app(m, x + w, y + h), app(m, x, y + h)], []),
    roundRect,
    arc: (cx: number, cy: number, r: number) => {
      const s: P[] = [];
      for (let k = 0; k < 24; k++) s.push(app(m, cx + r * Math.cos((k * Math.PI) / 12), cy + r * Math.sin((k * Math.PI) / 12)));
      path.push(s, []);
    },
    clip: () => clips.push(path.flat()),
    stroke: () => strokes.push({ style: String(state.strokeStyle).toLowerCase(), pts: path.flat(), half: (Number(state.lineWidth) * scaleOf(m)) / 2, clips: [...clips] }),
    measureText: (t: string) => {
      const q = metrics(t);
      return { width: q.r, actualBoundingBoxLeft: q.l, actualBoundingBoxRight: q.r, actualBoundingBoxAscent: q.a, actualBoundingBoxDescent: q.d };
    },
    fillText: (text: string, x: number, y: number) => texts.push({ text, kind: "fill", m: [...m] as M, x, y, lineWidth: 0, metrics: metrics(text) }),
    strokeText: (text: string, x: number, y: number) => texts.push({ text, kind: "stroke", m: [...m] as M, x, y, lineWidth: Number(state.lineWidth), metrics: metrics(text) }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
  };
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (_t, k: string, v) => {
      state[k] = v;
      return true;
    },
  });
  return { ctx: proxy as unknown as CanvasRenderingContext2D, texts, strokes };
}

/** Paints `markers`' floor on `deck` (optionally revealing `correct`) and returns what was drawn. */
function paint(set: keyof typeof SET_DEFS, markers: MarkerSpec[], deck: DeckLayout, correct: DestKey[] = []) {
  const def = SET_DEFS[set];
  const plan = markerPlan(markers, def.textSpot, deck);
  const floorMarkers: FloorMarker[] = markers.flatMap((mk) => (plan.centers[mk.key] ? [{ key: mk.key, label: mk.label, at: plan.centers[mk.key]!, pad: plan.pads[mk.key] }] : []));
  const rec = recorder();
  const canvas = { width: 0, height: 0, getContext: () => rec.ctx } as unknown as HTMLCanvasElement;
  const share = Object.fromEntries(correct.map((k) => [k, 0.5]));
  paintFloor(canvas, def.floor!, { markers: floorMarkers, reveal: correct.length ? ({ key: "r", share, correct } as never) : null, quilt: null, time: 0 }, deck.bounds);
  return { ...rec, plan, floorMarkers };
}

/** Floor canvas px → island (x, z) → screen ground (r, n). */
const K = 1024 / FLOOR_W;
const toWorld = (deck: DeckLayout, [X, Y]: P): P => [X / K + deck.bounds.x0, Y / K + deck.bounds.z0];
const toRnPx = (deck: DeckLayout, p: P): P => toRn(...toWorld(deck, p)) as P;

/** True when `p` lies inside convex polygon `poly` (either winding), with `eps` slack. */
function insideConvex(poly: P[], p: P, eps = 1e-6): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const c = ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / len;
    if (Math.abs(c) <= eps) continue;
    const s = Math.sign(c);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** Every point `half` out from `pts` (the outer edge of a stroke along them), sampled in 16 directions. */
const fattened = (pts: P[], half: number): P[] => pts.flatMap(([x, y]) => Array.from({ length: 16 }, (_, k): P => [x + half * Math.cos((k * Math.PI) / 8), y + half * Math.sin((k * Math.PI) / 8)]));

/** Ground (r, n) → CSS px at 1280×720 through a deck tier's act camera. */
function screen(scale: number) {
  const cam = tierCamera(ACT_CAMERA, scale);
  const t = new THREE.Vector3(...cam.target);
  const k = 720 / cam.viewHeight;
  return (r: number, n: number) => {
    const [x, z] = rn(r, n);
    const p = new THREE.Vector3(x, DECK_TOP, z);
    return [640 + (p.dot(RIGHT) - t.dot(RIGHT)) * k, 360 - (p.dot(UP) - t.dot(UP)) * k] as const;
  };
}

const within = (q: RnRect, [r, n]: P, eps = 1e-6) => r >= q.r0 - eps && r <= q.r1 + eps && n >= q.n0 - eps && n <= q.n1 + eps;

// ---- 2. rugs (and their outline) stay on the deck ---------------------------------------------------------------

describe("DER-18: every rug and its outline sit on the deck with margin, on every tier", () => {
  it("no rug is clipped by the deck's front-right edge (Act 1's F, Act 2's right-hand rugs) on any tier", () => {
    const clipped: string[] = [];
    for (const { scale } of DECK_TIERS)
      for (const { name, set, markers } of CASES)
        for (const [key, pad] of Object.entries(markerPlan(markers, SET_DEFS[set].textSpot, deckLayout(scale)).pads))
          if (clipRect(pad!.bed).length !== 4 || pad!.bed.r1 + pad!.bed.n1 > PAD_CLIP) clipped.push(`${name} @${scale} ${key}: r+n ${(pad!.bed.r1 + pad!.bed.n1).toFixed(2)}`);
    expect(clipped, clipped.join("; ")).toEqual([]);
  });

  it("every painted rug edge (fringe, hem and gold outline) stays ≥ 0.3 inside the plank deck on every tier", () => {
    const off: string[] = [];
    for (const { scale } of DECK_TIERS) {
      const deck = deckLayout(scale);
      for (const { name, set, markers } of CASES) {
        const keys = markers.filter((mk) => mk.key !== "text").map((mk) => mk.key);
        const { strokes } = paint(set, markers, deck, keys);
        // Every stroke the rugs drew (the gold outline on each rug, its ink hem, the stitching), at its outer edge.
        for (const s of strokes.filter((q) => q.style === GOLD)) {
          const worst = fattened(s.pts, s.half)
            .map((p) => toWorld(deck, p))
            .find(([x, z]) => !onDeck(x, z, DECK_MARGIN, deck.bounds));
          if (worst) off.push(`${name} @${scale}: gold outline at (${worst[0].toFixed(2)}, ${worst[1].toFixed(2)})`);
        }
        for (const [key, pad] of Object.entries(markerPlan(markers, SET_DEFS[set].textSpot, deck).pads)) {
          const b = pad!.bed;
          // The rug's fringe runs 0.2 past its short ends.
          for (const [r, n] of [[b.r0 - 0.2, b.n0], [b.r1 + 0.2, b.n0], [b.r1 + 0.2, b.n1], [b.r0 - 0.2, b.n1]] as const) {
            const [x, z] = rn(r, n);
            if (!onDeck(x, z, DECK_MARGIN, deck.bounds)) off.push(`${name} @${scale} ${key}: rug corner (${r.toFixed(2)}, ${n.toFixed(2)})`);
          }
        }
      }
    }
    expect(off, off.slice(0, 6).join("; ")).toEqual([]);
  });
});

// ---- 1. DER-74: no floor letter; an upright household-item sign at each rug's front-left corner -------------------

/** Every answer rug's sign on `deck` for one case, with the plan it stands in. */
function signsOf(set: keyof typeof SET_DEFS, markers: MarkerSpec[], deck: DeckLayout) {
  const plan = markerPlan(markers, SET_DEFS[set].textSpot, deck);
  const floorMarkers: FloorMarker[] = markers.flatMap((mk) => (plan.centers[mk.key] ? [{ key: mk.key, label: mk.label, at: plan.centers[mk.key]!, pad: plan.pads[mk.key] }] : []));
  return { plan, floorMarkers, signs: rugSigns(floorMarkers) };
}

/** A sign's quad in CSS px at 1280×720 through `scale`'s act camera: its feet (bottom-centre) and its size. */
function signOnScreen(sign: RugSign, scale: number) {
  const P = screen(scale);
  const k = 720 / tierCamera(ACT_CAMERA, scale).viewHeight;
  const [x, y] = P(sign.r, sign.n);
  return { x, y, k, x0: x - (sign.w / 2) * k, x1: x + (sign.w / 2) * k, top: y - sign.h * k };
}

/** A chibi figure is ~2.9 tall: an upright sign may hide at most the legs (this much) of one standing behind it. */
const LEGS = 0.9;

describe("DER-74: answer rug letters stand upright on household-item signs", () => {
  it("the floor paints no rug letter (nothing squashed flat on the deck); the rug, its weave, hem and fringe remain", () => {
    const bad: string[] = [];
    for (const { scale } of DECK_TIERS) {
      const deck = deckLayout(scale);
      for (const { name, set, markers } of CASES) {
        const { texts, strokes, floorMarkers } = paint(set, markers, deck);
        const labels = new Set(floorMarkers.filter((f) => f.pad).map((f) => f.label));
        const drawn = texts.filter((t) => labels.has(t.text));
        if (drawn.length) bad.push(`${name} @${scale}: ${drawn.map((t) => t.text).join(",")} painted on the floor`);
        if (!strokes.some((q) => q.style === INK.toLowerCase())) bad.push(`${name} @${scale}: no ink hem`);
      }
    }
    expect(bad, bad.slice(0, 6).join("; ")).toEqual([]);
  });

  it("each rug gets one sign, the household items cycling easel → frame → cutting board → clipboard → sticky note → pizza box", () => {
    const { signs } = signsOf("act1_receipts", vote("act1_receipts", 6), deckLayout(1));
    expect(signs.map((q) => q.label)).toEqual(["A", "B", "C", "D", "E", "F"]);
    expect(signs.map((q) => q.prop)).toEqual([...SIGN_PROPS]);
    expect(new Set(signs.map((q) => q.prop)).size).toBe(6);
    expect(signPropFor(6)).toBe(SIGN_PROPS[0]);
    expect(signsOf("act5_wrapped_bingo", overUnder(), deckLayout(1)).signs.map((q) => q.label)).toEqual(["UNDER", "OVER"]);
  });

  it("signs face the camera squarely (screen right × screen up), so letters keep their true proportions on the TV", () => {
    const { signs } = signsOf("act1_receipts", vote("act1_receipts", 6), deckLayout(1));
    const atlas = signCells(signs);
    const g = rugSignGeometry(signs, atlas.cells, atlas);
    const pos = g.getAttribute("position");
    const uv = g.getAttribute("uv");
    const back = new THREE.Vector3().crossVectors(RIGHT, UP);
    signs.forEach((sign, i) => {
      const p = [0, 1, 2, 3].map((j) => new THREE.Vector3().fromBufferAttribute(pos, i * 4 + j));
      const across = p[1]!.clone().sub(p[0]!);
      const up = p[3]!.clone().sub(p[0]!);
      // Its width runs along the screen's right, its height along the screen's up: nothing foreshortened.
      expect(across.dot(back), `${sign.label} across`).toBeCloseTo(0, 6);
      expect(up.dot(back), `${sign.label} up`).toBeCloseTo(0, 6);
      expect(across.length()).toBeCloseTo(sign.w, 6);
      expect(up.length()).toBeCloseTo(sign.h, 6);
      // Its feet on the deck, its top above it.
      expect(p[0]!.y).toBeCloseTo(DECK_TOP + 0.01, 6);
      expect(p[3]!.y - DECK_TOP).toBeGreaterThan(1.2);
      // The atlas maps the same texels per world unit both ways (no squash in the texture either).
      const du = (uv.getX(i * 4 + 1) - uv.getX(i * 4)) * atlas.width;
      const dv = (uv.getY(i * 4 + 3) - uv.getY(i * 4)) * atlas.height;
      expect(du / sign.w).toBeCloseTo(SIGN_PPU, 3);
      expect(dv / sign.h).toBeCloseTo(SIGN_PPU, 3);
    });
    g.dispose();
  });

  it("each sign's letter is painted at one uniform scale (never stretched), ink on the TV card's badge", () => {
    const { signs } = signsOf("act1_receipts", vote("act1_receipts", 6), deckLayout(1));
    const rec = recorder();
    const fills: string[] = [];
    const ctx = new Proxy(rec.ctx as unknown as Record<string, unknown>, {
      get: (t, k: string) => (k === "fill" ? () => fills.push(String((t as { fillStyle: string }).fillStyle).toLowerCase()) : (t as Record<string, unknown>)[k]),
      set: (t, k: string, v) => ((t as Record<string, unknown>)[k] = v) !== undefined,
    });
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
    paintRugSigns(canvas, signs, null);
    for (const sign of signs) {
      const draws = rec.texts.filter((t) => t.text === sign.label);
      expect(draws.length, sign.label).toBe(1);
      const m = draws[0]!.m;
      expect(Math.abs(m[1]) + Math.abs(m[2]), `${sign.label} skew`).toBeLessThan(1e-9);
      expect(m[0] / m[3], `${sign.label} aspect`).toBeCloseTo(1, 9);
    }
    expect(fills.filter((f) => f === BADGE.fill.toLowerCase()).length).toBe(signs.length);
    expect(rec.strokes.filter((q) => q.style === BADGE.ink.toLowerCase()).length).toBeGreaterThanOrEqual(signs.length);
  });

  it("badges match the TV choice card: sunbeam fill, mint winner, cream when dimmed, 3px ink outline", () => {
    const css = readFileSync(resolve(__dirname, "../../acts/acts.css"), "utf8");
    const rule = (sel: string) => new RegExp(`${sel.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    const fallback = (body: string, prop: string) => new RegExp(`${prop}:[^;]*?(#[0-9a-f]{6})`, "i").exec(body)?.[1]?.toLowerCase();
    expect(fallback(rule(".rr-act-letter"), "background")).toBe(BADGE.fill.toLowerCase());
    expect(fallback(rule(".rr-act-letter"), "border")).toBe(BADGE.ink.toLowerCase());
    expect(fallback(rule(".rr-act-choice.is-winner .rr-act-letter"), "background")).toBe(BADGE.winner.toLowerCase());
    expect(fallback(rule(".rr-act-choice.is-dim .rr-act-letter"), "background")).toBe(BADGE.dim.toLowerCase());
    const reveal = { key: "r", picks: {}, share: {}, correct: ["choice:c1"] } as unknown as RevealCue;
    expect(badgeFill("choice:c1" as DestKey, reveal)).toBe(BADGE.winner);
    expect(badgeFill("choice:c0" as DestKey, reveal)).toBe(BADGE.dim);
    expect(badgeFill("choice:c0" as DestKey, null)).toBe(BADGE.fill);
  });

  it("every sign stands inside its rug's label lane (the strip no chibi stands in front of), clear of the hem", () => {
    const bad: string[] = [];
    for (const { scale } of DECK_TIERS) {
      const deck = deckLayout(scale);
      for (const { name, set, markers } of CASES) {
        const { plan, signs } = signsOf(set, markers, deck);
        for (const sign of signs) {
          const pad = plan.pads[sign.key]!;
          const l = pad.lane;
          if (sign.r - sign.w / 2 < l.r0 - 1e-9 || sign.r + sign.w / 2 > l.r1 + 1e-9) bad.push(`${name} @${scale} ${sign.label}: wider than its lane`);
          if (sign.n < l.n0 || sign.n > pad.bed.n1 - RUG_HEM) bad.push(`${name} @${scale} ${sign.label}: feet off its lane`);
          // The board leans back with the camera: its top's ground shadow stays on its own rug, on the deck.
          const backN = sign.n + sign.h * toRn(UP.x, UP.z)[1];
          if (backN < pad.bed.n0) bad.push(`${name} @${scale} ${sign.label}: leans off its rug`);
          for (const [r, n] of [[sign.r - sign.w / 2, sign.n], [sign.r + sign.w / 2, sign.n], [sign.r - sign.w / 2, backN], [sign.r + sign.w / 2, backN]] as const)
            if (!onDeck(...rn(r, n), DECK_MARGIN, deck.bounds)) bad.push(`${name} @${scale} ${sign.label}: off the deck`);
        }
      }
    }
    expect(bad, bad.slice(0, 6).join("; ")).toEqual([]);
  });

  it("is art only: the sign mesh carries no collider, so chibis walk onto and through the rug corner freely", () => {
    const src = readFileSync(resolve(__dirname, "StageSet.tsx"), "utf8");
    const body = src.slice(src.indexOf("function RugSigns("), src.indexOf("export function StageSet("));
    expect(body).toContain('name="rug-signs"');
    expect(body).not.toMatch(/Collider|RigidBody/);
    expect(readFileSync(resolve(__dirname, "rugSigns.ts"), "utf8")).not.toMatch(/Collider|RigidBody|rapier/);
  });

  it("no chibi stands where a sign covers its feet, and a sign hides at most the legs of the chibi behind it", () => {
    const bad: string[] = [];
    for (const { scale } of DECK_TIERS) {
      const deck = deckLayout(scale);
      for (const { name, set, markers } of CASES) {
        const { plan, signs } = signsOf(set, markers, deck);
        const slots = Object.values(plan.slots).flatMap((q) => q!.map(([x, z]) => toRn(x, z)));
        for (const sign of signs) {
          const q = signOnScreen(sign, scale);
          for (const [r, n] of slots) {
            const [sx, sy] = screen(scale)(r, n);
            if (sx < q.x0 - CHIBI_RADIUS * q.k || sx > q.x1 + CHIBI_RADIUS * q.k) continue;
            if (n >= sign.n) bad.push(`${name} @${scale} ${sign.label}: a slot at (${r}, ${n}) stands in front of its sign`);
            else if (sy - LEGS * q.k > q.top + 1e-6) bad.push(`${name} @${scale} ${sign.label}: hides more than the legs of (${r}, ${n})`);
          }
        }
      }
    }
    expect(bad, bad.slice(0, 6).join("; ")).toEqual([]);
  });
});

// ---- 3. the top pick's gold outline is drawn whole ---------------------------------------------------------------

describe("DER-18: the top pick's gold outline is drawn whole on every rug", () => {
  it("on every tier and layout, each rug's gold outline is stroked with nothing clipping it", () => {
    const bad: string[] = [];
    for (const { scale } of DECK_TIERS) {
      const deck = deckLayout(scale);
      for (const { name, set, markers } of CASES)
        for (const mk of markers) {
          if (mk.key === "text") continue;
          const { strokes } = paint(set, markers, deck, [mk.key]);
          const gold = strokes.filter((s) => s.style === GOLD);
          if (gold.length === 0) {
            bad.push(`${name} @${scale} ${mk.label}: no gold outline`);
            continue;
          }
          for (const s of gold) {
            const edge = fattened(s.pts, s.half);
            const cut = s.clips.findIndex((c) => edge.some((p) => !insideConvex(c, p, 0.5)));
            if (cut >= 0) bad.push(`${name} @${scale} ${mk.label}: outline clipped by clip #${cut}`);
          }
        }
    }
    expect(bad, bad.slice(0, 6).join("; ")).toEqual([]);
  });

  it("the gold outline rings the rug outside its ink hem (the hem never paints over it) and wholly encloses the rug", () => {
    const deck = deckLayout(1);
    const markers = vote("act1_receipts", 4);
    const key = markers[1]!.key; // rug B, where Derek saw it clipped
    const { strokes, plan } = paint("act1_receipts", markers, deck, [key]);
    const b = plan.pads[key]!.bed;
    const gold = strokes.filter((s) => s.style === GOLD);
    expect(gold.length).toBeGreaterThan(0);
    // Signed distance from the rug's rounded outline (its ink hem's centreline), in world units.
    const R = Math.min(0.38, (b.r1 - b.r0) / 2, (b.n1 - b.n0) / 2);
    const sdf = ([r, n]: P) => {
      const qx = Math.abs(r - (b.r0 + b.r1) / 2) - ((b.r1 - b.r0) / 2 - R);
      const qy = Math.abs(n - (b.n0 + b.n1) / 2) - ((b.n1 - b.n0) / 2 - R);
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - R;
    };
    const hemHalf = 0.08;
    for (const s of gold) {
      const half = s.half / K;
      // The band's inner edge clears the hem's outer edge all the way round, so the whole band shows.
      const inner = Math.min(...s.pts.map((p) => sdf(toRnPx(deck, p)) - half));
      expect(inner, "gold band's inner edge vs the ink hem").toBeGreaterThanOrEqual(hemHalf - 0.01);
      expect(half * 2, "gold band width").toBeGreaterThanOrEqual(0.25);
    }
  });
});

// ---- 4. legibility at TV distance, steady state and a mid-act late join --------------------------------------

describe("DER-74: every sign's letter reads at TV distance, including a mid-act late join", () => {
  /** Shortest A–F letter and OVER / UNDER word cap, in CSS px at 1280×720, rugs laid out for `layout`, seen through `camera`. */
  function capHeights(layout: number, camera: number) {
    const deck = deckLayout(layout);
    const min = { letter: Infinity, word: Infinity };
    for (const { set, markers } of CASES)
      for (const sign of signsOf(set, markers, deck).signs) {
        const k = sign.label.length > 1 ? "word" : "letter";
        min[k] = Math.min(min[k], sign.cap * signOnScreen(sign, camera).k);
      }
    return min;
  }

  it.each(DECK_TIERS.map((t) => t.scale))("@%s: A–F caps ≥ 20 px, OVER / UNDER ≥ 14 px at 1280×720 (≥ 60 / 42 px on 4K)", (scale) => {
    const { letter, word } = capHeights(scale, scale);
    expect(letter).toBeGreaterThanOrEqual(20);
    expect(word).toBeGreaterThanOrEqual(14);
  });

  // `layoutTier.ts` keeps a set's rugs on the tier it loaded with until the next set swap while the camera widens.
  const scales = DECK_TIERS.map((t) => t.scale);
  const pairs = scales.flatMap((layout) => scales.filter((camera) => camera > layout).map((camera) => [layout, camera] as const));

  it("covers every smaller-layout / wider-camera pair", () => {
    expect(pairs.length).toBe((scales.length * (scales.length - 1)) / 2);
  });

  it.each(pairs)("rugs laid out @%s, camera @%s: A–F ≥ 20 px, OVER / UNDER ≥ 14 px at 1280×720", (layout, camera) => {
    const { letter, word } = capHeights(layout, camera);
    expect(letter, `letters @${layout}→${camera}`).toBeGreaterThanOrEqual(20);
    expect(word, `OVER / UNDER @${layout}→${camera}`).toBeGreaterThanOrEqual(14);
  });

  it("signs stay compact props: under 1.7 tall and no wider than their lane (≤ 1.24 for a letter)", () => {
    for (const { scale } of DECK_TIERS)
      for (const { set, markers } of CASES)
        for (const sign of signsOf(set, markers, deckLayout(scale)).signs) {
          expect(sign.h).toBeLessThanOrEqual(1.7);
          if (sign.label.length === 1) expect(sign.w).toBeLessThanOrEqual(SIGN_W);
        }
  });
});
