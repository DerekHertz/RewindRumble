/**
 * DER-18 answer rugs polish (Derek's Dec 4 4K preview): on every deck tier and every rug layout (Act 1 A–F, Act 2
 * A–D, Act 5 UNDER / OVER) each rug and its gold top-pick outline sit wholly on the deck with margin, each letter
 * is painted flat on the deck plane inside its own rug, and the gold outline is drawn whole (never clipped).
 *
 * The paint checks run the real `paintFloor` against a recording 2D context that tracks the transform, the path
 * and the clip stack, so they see exactly what lands on the floor texture.
 */
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { TOY_RAMPS } from "@rewind-rumble/design-system";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { tierCamera } from "../../components/lobby/layout";
import { DECK_TIERS, DECK_TOP, deckLayout, onDeck, type DeckLayout } from "../Island";
import { RIGHT, UP } from "../stage";
import { rn, toRn } from "./choreo";
import { stageCueFor, type DestKey, type MarkerSpec } from "./cue";
import { ACT_CAMERA, SET_DEFS } from "./defs";
import { FLOOR_W, paintFloor, type FloorMarker } from "./floor";
import { clipRect, markerPlan, PAD_CLIP, type PadShape, type RnRect } from "./pads";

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

// ---- 1. letters: flat on the deck plane, inside their rug ------------------------------------------------------

describe("DER-18: each rug letter is painted flat on the deck, wholly inside its own rug", () => {
  /** The label draws (fill and its cream stroke) for each lettered rug. */
  function labelDraws(texts: TextDraw[], floorMarkers: FloorMarker[]) {
    return floorMarkers.filter((f) => f.pad).map((f) => ({ f, draws: texts.filter((t) => t.text === f.label) }));
  }

  it("letters are not stretched along the view depth: one world unit across reads as one world unit deep (flat on the plane)", () => {
    const bad: string[] = [];
    for (const { scale } of DECK_TIERS) {
      const deck = deckLayout(scale);
      for (const { name, set, markers } of CASES) {
        const { texts, floorMarkers } = paint(set, markers, deck);
        for (const { f, draws } of labelDraws(texts, floorMarkers)) {
          expect(draws.length, `${name} ${f.label}`).toBeGreaterThan(0);
          for (const t of draws) {
            const o = toRnPx(deck, app(t.m, 0, 0));
            const ux = toRnPx(deck, app(t.m, 1, 0));
            const uy = toRnPx(deck, app(t.m, 0, 1));
            const ax: P = [ux[0] - o[0], ux[1] - o[1]];
            const ay: P = [uy[0] - o[0], uy[1] - o[1]];
            // Glyph x runs along r, glyph y along n (upright on screen), at the same world scale.
            const ratio = Math.abs(ay[1]) / Math.abs(ax[0]);
            if (Math.abs(ax[1]) > 1e-9 || Math.abs(ay[0]) > 1e-9 || Math.abs(ratio - 1) > 0.01) bad.push(`${name} @${scale} ${f.label}: depth/width scale ${ratio.toFixed(2)}`);
          }
        }
      }
    }
    expect(bad, bad.slice(0, 6).join("; ")).toEqual([]);
  });

  it("each letter's ink, cream stroke included, stays inside its label panel and so inside its rug; it still reads on the TV", () => {
    const bad: string[] = [];
    const minPx: Record<string, number> = {};
    for (const { scale } of DECK_TIERS) {
      const deck = deckLayout(scale);
      const P = screen(scale);
      for (const { name, set, markers } of CASES) {
        const { texts, floorMarkers } = paint(set, markers, deck);
        for (const { f, draws } of labelDraws(texts, floorMarkers)) {
          const pad = f.pad as PadShape;
          for (const t of draws) {
            const g = t.lineWidth / 2;
            const { l, r, a, d } = t.metrics;
            const box: P[] = [
              [t.x - l - g, t.y - a - g],
              [t.x + r + g, t.y - a - g],
              [t.x + r + g, t.y + d + g],
              [t.x - l - g, t.y + d + g],
            ];
            const corners = box.map(([x, y]) => toRnPx(deck, app(t.m, x, y)));
            for (const c of corners) {
              if (!within(pad.lane, c)) bad.push(`${name} @${scale} ${f.label} (${t.kind}): (${c[0].toFixed(2)}, ${c[1].toFixed(2)}) outside its panel`);
              if (!within(pad.bed, c)) bad.push(`${name} @${scale} ${f.label} (${t.kind}): off its rug`);
            }
            if (t.kind === "fill") {
              const top = toRnPx(deck, app(t.m, t.x, t.y - a));
              const bottom = toRnPx(deck, app(t.m, t.x, t.y + d));
              const px = P(top[0], bottom[1])[1] - P(top[0], top[1])[1];
              const at = `${f.label.length > 1 ? "word" : "letter"}@${scale}`;
              minPx[at] = Math.min(minPx[at] ?? Infinity, px);
            }
          }
        }
      }
    }
    expect(bad, bad.slice(0, 6).join("; ")).toEqual([]);
    // Flat letters still read at TV distance on every tier: A–F ≥ 16 CSS px tall at 1280×720 (≥ 48 px on a 4K TV),
    // the OVER / UNDER banners ≥ 13.5 px (≥ 40 px on 4K).
    for (const { scale } of DECK_TIERS) {
      expect(minPx[`letter@${scale}`], `letters @${scale}`).toBeGreaterThanOrEqual(16);
      expect(minPx[`word@${scale}`], `OVER / UNDER @${scale}`).toBeGreaterThanOrEqual(13.5);
    }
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

// ---- 4. mid-act late join: rugs held on the old tier while the camera widens -------------------------------------

describe("DER-18: a mid-act late join keeps every rug label readable until the next set swap", () => {
  /** Shortest A–F letter and OVER / UNDER word, in CSS px at 1280×720, with rugs laid out for `layout` seen through `camera`'s act camera. */
  function labelHeights(layout: number, camera: number) {
    const deck = deckLayout(layout);
    const P = screen(camera);
    const min = { letter: Infinity, word: Infinity };
    for (const { set, markers } of CASES) {
      const { texts, floorMarkers } = paint(set, markers, deck);
      for (const f of floorMarkers.filter((q) => q.pad))
        for (const t of texts.filter((q) => q.text === f.label && q.kind === "fill")) {
          const top = toRnPx(deck, app(t.m, t.x, t.y - t.metrics.a));
          const bottom = toRnPx(deck, app(t.m, t.x, t.y + t.metrics.d));
          const px = P(top[0], bottom[1])[1] - P(top[0], top[1])[1];
          const k = f.label.length > 1 ? "word" : "letter";
          min[k] = Math.min(min[k], px);
        }
    }
    return min;
  }

  // `layoutTier.ts` keeps a set's furniture and rugs on the tier it loaded with until the next set swap, so nobody
  // standing on a rug or beside a prop has it move under them; the deck and camera still widen the moment a guest
  // joins. Until that swap, rugs drawn for the smaller tier are seen through the wider camera and read smaller than
  // the steady-state floors above (A–F ≥ 16 px, OVER / UNDER ≥ 13.5 px). These are the pinned transient floors.
  const scales = DECK_TIERS.map((t) => t.scale);
  const pairs = scales.flatMap((layout) => scales.filter((camera) => camera > layout).map((camera) => [layout, camera] as const));

  it("covers every smaller-layout / wider-camera pair", () => {
    expect(pairs.length).toBe((scales.length * (scales.length - 1)) / 2);
  });

  it.each(pairs)("rugs laid out @%s, camera @%s: A–F ≥ 13.5 px, OVER / UNDER ≥ 11.5 px at 1280×720", (layout, camera) => {
    const { letter, word } = labelHeights(layout, camera);
    expect(letter, `letters @${layout}→${camera}`).toBeGreaterThanOrEqual(13.5);
    expect(word, `OVER / UNDER @${layout}→${camera}`).toBeGreaterThanOrEqual(11.5);
  });
});
