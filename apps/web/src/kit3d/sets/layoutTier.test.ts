/**
 * #99 fix round 2: a deck-tier change mid-set grows the deck but moves no prop, rug or furniture collider; the
 * next set swap lays the new set out for the bigger tier. With no tier change the stage is exactly the tier's deck.
 */
import { describe, expect, it } from "vitest";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { DECK_TIERS, deckLayout, lobbyColliders } from "../Island";
import { islandColliders } from "../islandColliders";
import { stageCueFor, STAGE_SET_IDS } from "./cue";
import { SET_DEFS, setFootprints } from "./defs";
import { markerPlan } from "./pads";
import { setTier, stageDecks } from "./layoutTier";

const SCALES = DECK_TIERS.map((t) => t.scale);
/** Every (loaded tier → grown tier) pair a roster can climb mid-set. */
const GROWTH = SCALES.flatMap((a) => SCALES.filter((b) => b > a).map((b) => [a, b] as const));

const vote = (n: number) =>
  stageCueFor({
    version: 1,
    scores: {},
    phase: "act1_receipts",
    step: "vote",
    prompt: { roundId: "r1", kind: "multiple_choice", title: "?", choices: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label: `${i}` })), allowText: false },
  } as unknown as ShowStateSnapshot).markers;

describe("#99 round 2: a set keeps the layout tier it loaded with", () => {
  it("setTier holds the loaded tier while the set stays up and takes the live tier on a set swap", () => {
    const loaded = setTier(null, "act1_receipts", 1);
    expect(setTier(loaded, "act1_receipts", 1.24)).toBe(loaded);
    expect(setTier(loaded, "act2_freeze_frame", 1.24)).toEqual({ set: "act2_freeze_frame", scale: 1.24 });
    expect(setTier(setTier(loaded, "lobby", 1.12), "act1_receipts", 1.24)).toEqual({ set: "act1_receipts", scale: 1.24 });
  });

  it("with no tier change the stage is exactly that tier's deck (the #96 layout, unchanged)", () => {
    for (const scale of SCALES) {
      const { deck, layout } = stageDecks(setTier(null, "lobby", scale), scale);
      expect(deck).toBe(deckLayout(scale));
      expect(layout).toBe(deckLayout(scale));
    }
  });

  it("a mid-set tier change grows the planks, posts and island collider, and moves no prop, rug or furniture block", () => {
    for (const [a, b] of GROWTH)
      for (const id of STAGE_SET_IDS) {
        const def = SET_DEFS[id];
        const at = `${id} ${a}→${b}`;
        const loaded = stageDecks(setTier(null, id, a), a);
        const grown = stageDecks(setTier(setTier(null, id, a), id, b), b);
        const live = deckLayout(b);
        // The deck itself is the live tier's.
        expect(grown.deck.bounds, at).toEqual(live.bounds);
        expect(grown.deck.plane, at).toEqual(live.plane);
        expect(grown.deck.posts, at).toEqual(live.posts);
        expect(grown.deck.baseColliders, at).toEqual(live.baseColliders);
        // The lobby living room and its colliders stay where the set loaded them.
        expect(lobbyColliders(grown.deck), at).toEqual(lobbyColliders(loaded.deck));
        const furniture = (d: typeof live) => islandColliders(true, d, def.ledge).slice(d.baseColliders.length);
        expect(furniture(grown.deck), at).toEqual(furniture(loaded.deck));
        // Act set props, their colliders and keep-outs, and every rug layout stay put.
        expect(grown.layout, at).toBe(loaded.layout);
        if (def.build) {
          const before = def.build(loaded.layout);
          const after = def.build(grown.layout);
          expect(after.colliders, at).toEqual(before.colliders);
          expect(setFootprints(def, after, grown.deck), at).toEqual([...before.footprints, ...live.postFootprints]);
        }
        for (const n of [2, 3, 4, 5, 6]) expect(markerPlan(vote(n), def.textSpot, grown.layout), `${at} ${n}`).toEqual(markerPlan(vote(n), def.textSpot, loaded.layout));
      }
  });

  it("the furniture a set loaded with stays on the grown deck's planks", () => {
    for (const [a, b] of GROWTH) {
      const { deck } = stageDecks(setTier(setTier(null, "lobby", a), "lobby", b), b);
      for (const [x, , z, hx, , hz] of lobbyColliders(deck)) {
        expect(x - hx, `${a}→${b}`).toBeGreaterThanOrEqual(deck.bounds.x0);
        expect(z + hz, `${a}→${b}`).toBeLessThanOrEqual(deck.bounds.z1);
      }
    }
  });
});
