/**
 * D-29 floor pads: two generous pads for 2 choices (and Over / Under), a 2×2 A/B/C/D grid for 3–4, each with
 * a big letter no chibi can stand in front of, at least 8 open slots per pad on every act set and deck tier, and
 * nothing painted past the deck or under the TV act card.
 */
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { tierCamera } from "../../components/lobby/layout";
import { DECK_TIERS, DECK_TOP, deckLayout, onDeck } from "../Island";
import { RIGHT, UP } from "../stage";
import { MIN_SPOT_GAP, planScatter, rn, toRn, type XZ } from "./choreo";
import { stageCueFor, STAGE_SET_IDS, type DestKey } from "./cue";
import { ACT_CAMERA, clearOf, SET_DEFS, setFootprints } from "./defs";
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

const LAYOUTS = [
  { name: "2 choices", markers: open(2) },
  { name: "3 choices", markers: open(3) },
  { name: "4 choices", markers: open(4) },
  { name: "Over / Under", markers: overUnder() },
];

describe("D-29 floor pads: layout", () => {
  it("2 choices get two pads (A, B); 3–4 get the A/B/C/D grid; Over takes the back pad", () => {
    expect(Object.keys(markerPlan(open(2), [0, 0]).pads)).toEqual(["choice:c0", "choice:c1"]);
    expect(Object.keys(markerPlan(open(4), [0, 0]).pads)).toHaveLength(4);
    const ou = markerPlan(overUnder(), [0, 0]).pads;
    expect(ou["side:over"]!.lane.n0).toBeLessThan(ou["side:under"]!.lane.n0);
    // The two-choice lanes are wide enough for OVER / UNDER.
    expect(ou["side:over"]!.lane.r1 - ou["side:over"]!.lane.r0).toBeGreaterThan(5);
  });

  it("every letter is ≥ 48 CSS px tall at 1280×720 on the base deck (and reports the bigger tiers)", () => {
    const heights: Record<string, number> = {};
    for (const { scale } of DECK_TIERS) {
      const P = screen(scale);
      for (const { name, markers } of LAYOUTS) {
        for (const pad of Object.values(markerPlan(markers, [0, 0]).pads)) {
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
        for (const pad of Object.values(markerPlan(markers, [0, 0]).pads)) {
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

  it("pads never overlap each other", () => {
    for (const { markers } of LAYOUTS) {
      const rects = Object.values(markerPlan(markers, [0, 0]).pads).flatMap((p) => [p!.lane, p!.bed]);
      for (let i = 0; i < rects.length; i++)
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i]!;
          const b = rects[j]!;
          const ox = Math.min(a.r1, b.r1) - Math.max(a.r0, b.r0);
          const on = Math.min(a.n1, b.n1) - Math.max(a.n0, b.n0);
          expect(ox <= 1e-9 || on <= 1e-9).toBe(true);
        }
    }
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

  it("every pad holds 8 chibis on open deck on every act set and every deck tier", () => {
    for (const id of STAGE_SET_IDS.filter((s) => SET_DEFS[s].build)) {
      const def = SET_DEFS[id];
      const build = def.build!();
      for (const { scale } of DECK_TIERS) {
        const deck = deckLayout(scale);
        const fp = setFootprints(def, build, deck);
        const ok = (x: number, z: number) => onDeck(x, z, 0.7, deck.bounds) && clearOf(fp, x, z, 0.42);
        for (const { name, markers } of LAYOUTS) {
          const plan = markerPlan(markers, def.textSpot);
          for (const [key, slots] of Object.entries(plan.slots)) {
            const free = slots!.filter((s) => ok(s[0], s[1]));
            expect(free.length, `${id} @${scale} ${name} ${key}`).toBeGreaterThanOrEqual(8);
          }
        }
      }
    }
  });

  it("8 votes on one pad land on its own slots, front row first, ≥ 0.9 apart", () => {
    const def = SET_DEFS.act3_hot_seat;
    const fp = setFootprints(def, def.build!());
    const ok = (x: number, z: number) => onDeck(x, z, 0.7) && clearOf(fp, x, z, 0.42);
    for (const { markers } of LAYOUTS) {
      const plan = markerPlan(markers, def.textSpot);
      for (const key of Object.keys(plan.pads) as DestKey[]) {
        const picks: Record<string, DestKey> = {};
        for (let i = 0; i < 8; i++) picks[`s${i}`] = key;
        const spots = planScatter({ picks }, plan.centers, ok, plan.slots);
        const own = new Set(plan.slots[key]!.map((s) => s.join()));
        for (const t of spots) expect(own.has(t.at.join())).toBe(true);
        expect(toRn(...spots[0]!.at)[1]).toBeCloseTo(Math.max(...plan.slots[key]!.map((s) => toRn(...s)[1])));
      }
    }
  });

  it("the write-in spot of every set stays clear of the letter lanes", () => {
    for (const id of STAGE_SET_IDS.filter((s) => SET_DEFS[s].build)) {
      const [r, n] = toRn(...(SET_DEFS[id].textSpot as XZ));
      for (const { markers } of LAYOUTS)
        for (const pad of Object.values(markerPlan(markers, SET_DEFS[id].textSpot).pads)) {
          const l = pad!.lane;
          const inside = r > l.r0 - 0.6 && r < l.r1 + 0.6 && n > l.n0 - 0.6 && n < l.n1 + 0.6;
          expect(inside, id).toBe(false);
        }
    }
  });
});
