/**
 * D-29 floor pads (#96 answer rugs): two big side-by-side rugs for 2 choices (and Under / Over), a 2×2 A/B/C/D
 * grid for 3–4, each with a big letter no chibi can stand in front of, room for every crowd on every round set and
 * deck tier, real gaps between rugs, and nothing painted past the deck or under the TV act card.
 */
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { tierCamera } from "../../components/lobby/layout";
import { DECK_TIERS, DECK_TOP, deckLayout, onDeck } from "../Island";
import { RIGHT, UP } from "../stage";
import { assignLiveSpots, landingSpots, MIN_SPOT_GAP, planScatter, rn, toRn, type XZ } from "./choreo";
import { stageCueFor, STAGE_SET_IDS, type DestKey } from "./cue";
import { ACT_CAMERA, clearOf, SET_DEFS, setFootprints } from "./defs";
import { rugPatternFor } from "./floor";
import { setTier, stageDecks } from "./layoutTier";
import { blocks, clipRect, LABEL_INSET, markerPlan, PAD_CLIP, padLayout, padSlots, SLOT_PITCH_N, SLOT_PITCH_R } from "./pads";

/** The chibi capsule (`LobbyChibi`'s CHIBI_RADIUS): what a body occupies on the deck. */
const CHIBI_WIDTH = 0.84;
/** Half a chibi head's width on the TV (~63 px at 33.4 px/unit, measured): what a crowd hides behind it. */
const HEAD_HALF = 0.95;
/** The TV act card's left edge and the roster dock's top at 1280×720 (CSS px, measured on /tv). */
const CARD_LEFT = 625;
const DOCK_TOP = 540;

const choices = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label: `Choice ${i}` }));
const open = (n: number) =>
  stageCueFor({
    version: 1,
    scores: {},
    phase: "act1_receipts",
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

/** The sets that host answer rounds (Act 4's co-op steps and the finale's podium never lay rugs). */
const ROUND_SETS = STAGE_SET_IDS.filter((s) => ["act1_receipts", "act2_freeze_frame", "act3_hot_seat", "act5_wrapped_bingo"].includes(s));

const LAYOUTS = [
  { name: "2 choices", markers: open(2) },
  { name: "3 choices", markers: open(3) },
  { name: "4 choices", markers: open(4) },
  { name: "Over / Under", markers: overUnder() },
];

describe("D-29 floor pads: layout", () => {
  it("2 choices get two rugs (A, B); 3–4 get the A/B/C/D grid; Under takes the left rug, Over the right (#96)", () => {
    expect(ROUND_SETS).toHaveLength(4);
    expect(Object.keys(markerPlan(open(2), [0, 0]).pads)).toEqual(["choice:c0", "choice:c1"]);
    expect(Object.keys(markerPlan(open(4), [0, 0]).pads)).toHaveLength(4);
    for (const { scale } of DECK_TIERS) {
      const ou = markerPlan(overUnder(), [0, 0], deckLayout(scale)).pads;
      // Clearly separate sides: an aisle of at least a chibi and a half between UNDER and OVER.
      expect(ou["side:over"]!.bed.r0 - ou["side:under"]!.bed.r1).toBeGreaterThan(1.3);
      // The banner labels are wide enough for OVER / UNDER.
      for (const side of ["side:over", "side:under"] as const) expect(ou[side]!.lane.r1 - ou[side]!.lane.r0).toBeGreaterThan(3.9);
    }
  });

  it("every letter is ≥ 48 CSS px tall at 1280×720 on the base deck (and reports the bigger tiers)", () => {
    const heights: Record<string, number> = {};
    for (const { scale } of DECK_TIERS) {
      const P = screen(scale);
      for (const { name, markers } of LAYOUTS) {
        for (const pad of Object.values(markerPlan(markers, [0, 0], deckLayout(scale)).pads)) {
          const mid = (pad!.label.r0 + pad!.label.r1) / 2;
          const px = P(mid, pad!.label.n1)[1] - P(mid, pad!.label.n0)[1];
          heights[`${scale}`] = Math.min(heights[`${scale}`] ?? Infinity, px);
          if (scale === 1) expect(px, name).toBeGreaterThanOrEqual(48);
        }
      }
    }
    // Bigger tiers zoom the camera out; the pads keep their world size (same furniture clearances).
    expect(heights["1.12"]).toBeGreaterThan(44);
    expect(heights["1.24"]).toBeGreaterThan(40);
  });

  it("pads stay on the deck, inside the front-right edge, left of the act card and above the roster dock, at every tier", () => {
    for (const { scale } of DECK_TIERS) {
      const P = screen(scale);
      const bounds = deckLayout(scale).bounds;
      for (const { markers } of LAYOUTS) {
        for (const pad of Object.values(markerPlan(markers, [0, 0], deckLayout(scale)).pads)) {
          for (const q of [pad!.lane, pad!.bed]) {
            for (const [r, n] of clipRect(q)) {
              const [x, z] = rn(r, n);
              expect(onDeck(x, z, 0.25, bounds)).toBe(true);
              expect(r + n).toBeLessThanOrEqual(PAD_CLIP + 1e-9);
              const [sx, sy] = P(r, n);
              expect(sx, `pad edge @${scale}`).toBeLessThan(CARD_LEFT);
              expect(sy, `pad edge @${scale}`).toBeLessThan(DOCK_TOP);
            }
          }
          // The letter's lane is never clipped (the whole letter shows).
          expect(clipRect(pad!.lane)).toHaveLength(4);
          expect(pad!.lane.r1 + pad!.lane.n1).toBeLessThanOrEqual(PAD_CLIP);
        }
      }
    }
  });

  it("rugs never overlap each other and keep a real gap between them, for every choice count on every tier; each label lies on its own rug", () => {
    const all = [...LAYOUTS, { name: "5 choices", markers: open(5) }, { name: "6 choices", markers: open(6) }];
    for (const { scale } of DECK_TIERS)
      for (const { name, markers } of all) {
        const pads = Object.values(markerPlan(markers, [0, 0], deckLayout(scale)).pads);
        for (const p of pads) {
          const { lane: l, bed: b } = p!;
          expect(l.r0 >= b.r0 && l.r1 <= b.r1 && l.n0 >= b.n0 && l.n1 <= b.n1, name).toBe(true);
        }
        for (let i = 0; i < pads.length; i++)
          for (let j = i + 1; j < pads.length; j++) {
            const a = pads[i]!.bed;
            const b = pads[j]!.bed;
            const gap = Math.max(Math.max(a.r0, b.r0) - Math.min(a.r1, b.r1), Math.max(a.n0, b.n0) - Math.min(a.n1, b.n1));
            expect(gap, `${name} @${scale}`).toBeGreaterThanOrEqual(0.9 - 1e-9);
          }
      }
  });
});

/** True when footprint `[x, z, hx, hz]` (an island-axis box) comes within `margin` of rect `q` (separating axes). */
function fpNear([x, z, hx, hz]: readonly number[], q: { r0: number; r1: number; n0: number; n1: number }, margin: number): boolean {
  const box = [[x - hx!, z - hz!], [x + hx!, z - hz!], [x + hx!, z + hz!], [x - hx!, z + hz!]].map(([a, b]) => toRn(a!, b!));
  const rect = [[q.r0 - margin, q.n0 - margin], [q.r1 + margin, q.n0 - margin], [q.r1 + margin, q.n1 + margin], [q.r0 - margin, q.n1 + margin]];
  const S = Math.SQRT1_2;
  for (const [ar, an] of [[1, 0], [0, 1], [S, S], [-S, S]] as const) {
    const p = (pts: ReadonlyArray<readonly number[]>) => pts.map(([r, n]) => r! * ar + n! * an);
    const a = p(box);
    const b = p(rect);
    if (Math.max(...a) <= Math.min(...b) || Math.max(...b) <= Math.min(...a)) return false;
  }
  return true;
}

describe("#96 rugs and set furniture share the deck", () => {
  it("on every round set and deck tier, no prop stands on (or within 0.3 of) a rug, the write-in spot is off the rugs, and every prop is on the planks", () => {
    const hits: string[] = [];
    for (const id of ROUND_SETS) {
      const def = SET_DEFS[id];
      for (const { scale } of DECK_TIERS) {
        const deck = deckLayout(scale);
        const build = def.build!(deck);
        for (const [x, z, hx, hz] of build.footprints)
          for (const [cx, cz] of [[x - hx, z - hz], [x + hx, z + hz]] as const) expect(onDeck(cx, cz, 0, deck.bounds), `${id} @${scale} (${x}, ${z})`).toBe(true);
        for (const { name, markers } of [...LAYOUTS, { name: "6 choices", markers: open(6) }]) {
          const plan = markerPlan(markers, def.textSpot, deck);
          for (const [key, pad] of Object.entries(plan.pads))
            for (const fp of build.footprints) if (fpNear(fp, pad!.bed, 0.3)) hits.push(`${id} @${scale} ${name} ${key}: prop at (${fp[0]}, ${fp[1]})`);
        }
      }
    }
    expect(hits, hits.slice(0, 5).join("; ")).toEqual([]);
  });

  it("each answer's rug has its own weave (Over / Under wear arrows)", () => {
    const six = Array.from({ length: 6 }, (_, i) => rugPatternFor(`choice:c${i}` as DestKey, i));
    expect(new Set(six).size).toBe(6);
    expect(rugPatternFor("side:over", 1)).not.toBe(rugPatternFor("side:under", 0));
  });
});

describe("D-29 floor pads: slots", () => {
  it("slot spacing is at least a chibi's width (and the scatter gap); no slot stands in front of any letter", () => {
    expect(Math.min(SLOT_PITCH_R, SLOT_PITCH_N)).toBeGreaterThanOrEqual(CHIBI_WIDTH);
    expect(Math.min(SLOT_PITCH_R, SLOT_PITCH_N)).toBeGreaterThanOrEqual(MIN_SPOT_GAP);
    for (const count of [2, 3, 4, 5, 6]) {
      const layout = padLayout(count).slice(0, count);
      const lanes = layout.map((d) => d.lane);
      const all = layout.flatMap((d) => padSlots(d, lanes));
      for (let i = 0; i < all.length; i++)
        for (let j = i + 1; j < all.length; j++) expect(Math.hypot(all[i]![0] - all[j]![0], all[i]![1] - all[j]![1])).toBeGreaterThanOrEqual(CHIBI_WIDTH);
      for (const [r, n] of all) for (const l of lanes) expect(blocks(l, r, n, layout[0]!.clear)).toBe(false);
      // 2–4 choices: every slot is a full head's half-width clear of every letter lane it stands in front of.
      if (count <= 4) expect(layout[0]!.clear).toBeGreaterThanOrEqual(HEAD_HALF - LABEL_INSET);
    }
  });

  it("every rug holds its crowd on open deck on every round set: ≥ 7 on the base deck (≤ 8 players), ≥ 12 on the bigger tiers (#96: a 10–12 party)", () => {
    for (const id of ROUND_SETS) {
      const def = SET_DEFS[id];
      for (const { scale } of DECK_TIERS) {
        const deck = deckLayout(scale);
        const fp = setFootprints(def, def.build!(deck), deck);
        const ok = (x: number, z: number) => onDeck(x, z, 0.7, deck.bounds) && clearOf(fp, x, z, 0.42);
        for (const { name, markers } of LAYOUTS) {
          const plan = markerPlan(markers, def.textSpot, deck);
          for (const [key, slots] of Object.entries(plan.slots)) {
            const free = slots!.filter((s) => ok(s[0], s[1]));
            expect(free.length, `${id} @${scale} ${name} ${key}`).toBeGreaterThanOrEqual(scale === 1 ? 7 : 12);
          }
        }
      }
    }
  });

  it("12 votes on one rug (a 10–12 party's deck) land on its own slots, front row first, ≥ 0.9 apart", () => {
    const def = SET_DEFS.act3_hot_seat;
    const deck = deckLayout(1.12);
    const fp = setFootprints(def, def.build!(deck), deck);
    const ok = (x: number, z: number) => onDeck(x, z, 0.7, deck.bounds) && clearOf(fp, x, z, 0.42);
    for (const { markers } of LAYOUTS) {
      const plan = markerPlan(markers, def.textSpot, deck);
      for (const key of Object.keys(plan.pads) as DestKey[]) {
        const picks: Record<string, DestKey> = {};
        for (let i = 0; i < 12; i++) picks[`s${String(i).padStart(2, "0")}`] = key;
        const spots = planScatter({ picks }, plan.centers, ok, plan.slots);
        const own = new Set(plan.slots[key]!.map((s) => s.join()));
        for (const t of spots) expect(own.has(t.at.join())).toBe(true);
        expect(toRn(...spots[0]!.at)[1]).toBeCloseTo(Math.max(...plan.slots[key]!.map((s) => toRn(...s)[1])));
      }
    }
  });

  it("the write-in spot of every round set stays clear of every rug, on every tier", () => {
    for (const id of ROUND_SETS) {
      const [r, n] = toRn(...(SET_DEFS[id].textSpot as XZ));
      for (const { scale } of DECK_TIERS)
      for (const { markers } of LAYOUTS)
        for (const pad of Object.values(markerPlan(markers, SET_DEFS[id].textSpot, deckLayout(scale)).pads)) {
          const l = pad!.bed;
          const inside = r > l.r0 - 0.6 && r < l.r1 + 0.6 && n > l.n0 - 0.6 && n < l.n1 + 0.6;
          expect(inside, id).toBe(false);
        }
    }
  });
});

/** Distance from screen-ground (r, n) to a pad rect (0 inside). */
const rectDist = (q: { r0: number; r1: number; n0: number; n1: number }, r: number, n: number) =>
  Math.hypot(Math.max(q.r0 - r, 0, r - q.r1), Math.max(q.n0 - n, 0, n - q.n1));
const padDist = (p: { lane: Parameters<typeof rectDist>[0]; bed: Parameters<typeof rectDist>[0] }, r: number, n: number) =>
  Math.min(rectDist(p.lane, r, n), rectDist(p.bed, r, n));

/** Why a `key` voter at `at` stands on another answer's pad (its capsule touches that paint), or null. */
function onOtherPad(plan: ReturnType<typeof markerPlan>, key: DestKey, at: XZ): string | null {
  const [r, n] = toRn(...at);
  for (const [other, p] of Object.entries(plan.pads))
    if (other !== key && padDist(p!, r, n) < CHIBI_WIDTH / 2) return `${key} chibi at (r=${r.toFixed(2)}, n=${n.toFixed(2)}) stands on ${other}`;
  return null;
}

/** Why a `key` voter at `at` is not on (or around) its OWN pad: on another pad, or nearer another pad. Or null. */
function wrongPad(plan: ReturnType<typeof markerPlan>, key: DestKey, at: XZ): string | null {
  const on = onOtherPad(plan, key, at);
  if (on) return on;
  const [r, n] = toRn(...at);
  const own = plan.pads[key];
  for (const [other, p] of Object.entries(plan.pads))
    if (other !== key && own && padDist(own, r, n) > padDist(p!, r, n)) return `${key} chibi at (r=${r.toFixed(2)}, n=${n.toFixed(2)}) is nearer ${other} than its own pad`;
  return null;
}

describe("D-29 floor pads: overflow stays on its own pad (review 1, finding 1)", () => {
  const def = SET_DEFS.act3_hot_seat;
  const fp = setFootprints(def, def.build!());
  const ok = (x: number, z: number) => onDeck(x, z, 0.7) && clearOf(fp, x, z, 0.42);

  it("10 unanimous Over votes: the 10th chibi never lands on Under (reviewer: r=1.97, n=2.10)", () => {
    const plan = markerPlan(overUnder(), def.textSpot);
    const picks: Record<string, DestKey> = {};
    for (let i = 0; i < 10; i++) picks[`s${i}`] = "side:over";
    const spots = planScatter({ picks }, plan.centers, ok, plan.slots, plan.pads);
    expect(spots).toHaveLength(10);
    for (const t of spots) expect(wrongPad(plan, "side:over", t.at)).toBeNull();
  });

  it("Hot Seat live picks: nine A voters, one drops, a late A vote still runs to A (never B)", () => {
    const plan = markerPlan(open(2), def.textSpot);
    const A: DestKey = "choice:c0";
    const picks: Record<string, DestKey> = {};
    for (let i = 0; i < 9; i++) picks[`s${i}`] = A;
    let { held } = assignLiveSpots(new Map(), picks, Object.keys(picks), plan.centers, ok, plan.slots, plan.pads);
    // s4's phone disconnects (its pick stays on the server), then a late voter picks A.
    picks.late = A;
    const step = assignLiveSpots(held, picks, ["late"], plan.centers, ok, plan.slots, plan.pads);
    held = step.held;
    expect(step.targets).toHaveLength(1);
    expect(wrongPad(plan, A, step.targets[0]!.at)).toBeNull();
    for (const t of held.values()) expect(wrongPad(plan, A, t.at)).toBeNull();
  });

  it("sweep: a full roster (8 / 16 / 28 by deck tier) voting one pad never stands on another pad, ≥ 0.9 apart; the base roster stays around its own pad", () => {
    const layouts = [...LAYOUTS, { name: "5 choices", markers: open(5) }, { name: "6 choices", markers: open(6) }];
    // How many voters stand nearer their own pad than any other before a crowd must spill wider: a base (≤ 8) roster
    // on 2–4 choices; on the 3×2 grid, 6 (its short front-right pad has 2 slots and the deck's front edge).
    const ownGround = (name: string) => (name.startsWith("5") || name.startsWith("6") ? 6 : 8);
    for (const id of ROUND_SETS) {
      const sd = SET_DEFS[id];
      for (const { scale, upTo } of DECK_TIERS) {
        const seats = Math.min(upTo, 28);
        const deck = deckLayout(scale);
        const sfp = setFootprints(sd, sd.build!(deck), deck);
        const okd = (x: number, z: number) => onDeck(x, z, 0.7, deck.bounds) && clearOf(sfp, x, z, 0.42);
        for (const { name, markers } of layouts) {
          const plan = markerPlan(markers, sd.textSpot, deck);
          for (const key of Object.keys(plan.pads) as DestKey[]) {
            const picks: Record<string, DestKey> = {};
            for (let i = 0; i < seats; i++) picks[`s${String(i).padStart(2, "0")}`] = key;
            const spots = planScatter({ picks }, plan.centers, okd, plan.slots, plan.pads);
            expect(spots).toHaveLength(seats);
            spots.forEach((t, i) => {
              expect(onOtherPad(plan, key, t.at), `${id} @${scale} ${name}`).toBeNull();
              if (i < ownGround(name)) expect(wrongPad(plan, key, t.at), `${id} @${scale} ${name} #${i + 1}`).toBeNull();
            });
            for (let i = 0; i < spots.length; i++)
              for (let j = i + 1; j < spots.length; j++)
                expect(Math.hypot(spots[i]!.at[0] - spots[j]!.at[0], spots[i]!.at[1] - spots[j]!.at[1]), `${id} @${scale} ${name}`).toBeGreaterThanOrEqual(MIN_SPOT_GAP);
          }
        }
      }
    }
  }, 30_000);

  it("rugs laid out for ≤ 8 hold 9–12 voters each after a mid-act deck growth (#99 round 2: the layout keeps its tier)", () => {
    const layouts = [...LAYOUTS, { name: "5 choices", markers: open(5) }, { name: "6 choices", markers: open(6) }];
    const ownGround = (name: string) => (name.startsWith("5") || name.startsWith("6") ? 6 : 8);
    for (const id of ROUND_SETS) {
      const sd = SET_DEFS[id];
      for (const scale of [1.12, 1.24]) {
        // The set loaded on the base tier, then the deck grew: base-tier props and rugs on the grown planks.
        const { deck, layout } = stageDecks(setTier(setTier(null, id, 1), id, scale), scale);
        const sfp = setFootprints(sd, sd.build!(layout), deck);
        const okd = (x: number, z: number) => onDeck(x, z, 0.7, deck.bounds) && clearOf(sfp, x, z, 0.42);
        for (const { name, markers } of layouts) {
          const plan = markerPlan(markers, sd.textSpot, layout);
          for (const N of [9, 12])
            for (const key of Object.keys(plan.pads) as DestKey[]) {
              const picks: Record<string, DestKey> = {};
              for (let i = 0; i < N; i++) picks[`s${String(i).padStart(2, "0")}`] = key;
              const spots = planScatter({ picks }, plan.centers, okd, plan.slots, plan.pads);
              const at = `${id} @1→${scale} ${name} ×${N}`;
              expect(spots, at).toHaveLength(N);
              spots.forEach((t, i) => {
                expect(onOtherPad(plan, key, t.at), at).toBeNull();
                if (i < ownGround(name)) expect(wrongPad(plan, key, t.at), `${at} #${i + 1}`).toBeNull();
              });
              for (let i = 0; i < spots.length; i++)
                for (let j = i + 1; j < spots.length; j++)
                  expect(Math.hypot(spots[i]!.at[0] - spots[j]!.at[0], spots[i]!.at[1] - spots[j]!.at[1]), at).toBeGreaterThanOrEqual(MIN_SPOT_GAP);
            }
        }
      }
    }
  }, 30_000);

  it("6 choices, 10 / 12 votes on one pad (review 2 of #56): overflow stands nearest its own pad whenever a free spot allows it", () => {
    // Reviewer's sweep: every set × deck tier × pad, all N voters on that pad. Before: 75 / 1080 (6.9 %) and
    // 120 / 1296 (9.3 %) voters stood nearer another pad than their own; worst an E voter 3.31 from E, 0.86 from F.
    const plan6 = (textSpot: XZ, deck: ReturnType<typeof deckLayout>) => markerPlan(open(6), textSpot, deck);
    for (const N of [10, 12]) {
      let voters = 0;
      const misplaced: string[] = [];
      for (const id of ROUND_SETS) {
        const sd = SET_DEFS[id];
        for (const { scale } of DECK_TIERS) {
          const deck = deckLayout(scale);
          const sfp = setFootprints(sd, sd.build!(deck), deck);
          const okd = (x: number, z: number) => onDeck(x, z, 0.7, deck.bounds) && clearOf(sfp, x, z, 0.42);
          const plan = plan6(sd.textSpot, deck);
          for (const key of Object.keys(plan.pads) as DestKey[]) {
            const picks: Record<string, DestKey> = {};
            for (let i = 0; i < N; i++) picks[`s${String(i).padStart(2, "0")}`] = key;
            const spots = planScatter({ picks }, plan.centers, okd, plan.slots, plan.pads);
            for (const t of spots) {
              voters++;
              const [r, n] = toRn(...t.at);
              const own = padDist(plan.pads[key]!, r, n);
              // How much nearer the closest OTHER pad is than its own (≤ 0: on its own ground).
              const lead = own - Math.min(...Object.entries(plan.pads).filter(([k]) => k !== key).map(([, p]) => padDist(p!, r, n)));
              if (lead <= 0) continue;
              // Nearer another pad: only fair when the whole deck had no free spot nearer its own pad than this.
              const others = spots.filter((o) => o !== t);
              let room = false;
              for (let gx = -9; gx <= 9 && !room; gx += 0.12)
                for (let gz = -9; gz <= 9 && !room; gz += 0.12) {
                  const [gr, gn] = toRn(gx, gz);
                  if (!okd(gx, gz) || others.some((o) => Math.hypot(o.at[0] - gx, o.at[1] - gz) < MIN_SPOT_GAP)) continue;
                  if (Object.entries(plan.pads).some(([k, p]) => k !== key && padDist(p!, gr, gn) < 0.45)) continue;
                  const l = padDist(plan.pads[key]!, gr, gn) - Math.min(...Object.entries(plan.pads).filter(([k]) => k !== key).map(([, p]) => padDist(p!, gr, gn)));
                  if (l < lead - 0.35) room = true;
                }
              if (room) misplaced.push(`${id}@${scale} ${key} N=${N}: ${own.toFixed(2)} from its pad, ${(own - lead).toFixed(2)} from another`);
            }
          }
        }
      }
      expect(voters).toBe(ROUND_SETS.length * 3 * 6 * N);
      expect(misplaced, misplaced.slice(0, 5).join("; ")).toEqual([]);
    }
  }, 30_000);

  it("every live Hot Seat target, overflow included, is on `landingSpots` (the list the verify show journey checks)", () => {
    for (const n of [2, 4, 6]) {
      const plan = markerPlan(open(n), def.textSpot);
      for (const key of Object.keys(plan.pads) as DestKey[]) {
        const picks: Record<string, DestKey> = {};
        for (let i = 0; i < 16; i++) picks[`s${String(i).padStart(2, "0")}`] = key;
        const { targets } = assignLiveSpots(new Map(), picks, Object.keys(picks), plan.centers, ok, plan.slots, plan.pads);
        const spots = landingSpots(plan.centers[key]!, plan.slots[key], plan.pads, key);
        for (const t of targets) expect(spots.some((q) => Math.hypot(q[0] - t.at[0], q[1] - t.at[1]) < 1e-9), `${n} choices ${key}`).toBe(true);
      }
    }
  });

  it("a split vote: every seat on every layout lands on its own pad", () => {
    for (const { name, markers } of [...LAYOUTS, { name: "6 choices", markers: open(6) }]) {
      const plan = markerPlan(markers, def.textSpot);
      const keys = Object.keys(plan.pads) as DestKey[];
      const picks: Record<string, DestKey> = {};
      for (let i = 0; i < 28; i++) picks[`s${String(i).padStart(2, "0")}`] = keys[i % keys.length]!;
      for (const t of planScatter({ picks }, plan.centers, ok, plan.slots, plan.pads)) expect(wrongPad(plan, t.dest, t.at), name).toBeNull();
    }
  });
});
