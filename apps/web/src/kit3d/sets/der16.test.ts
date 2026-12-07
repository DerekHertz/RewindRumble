/**
 * DER-16 (Derek's Dec 4 preview check): the Finale's podium and red carpet stand under the 2026 Wrapped Awards
 * arch, the arch's posts double as the podium torches (no extra posts beside the bunting posts), the couch and
 * the brown lounger keep their distance, and the bunting string ends in lights (no lone sky pennant).
 */
import { describe, expect, it } from "vitest";
import { DECK_TIERS, deckLayout, buildIsland, onDeck } from "../Island";
import { toRn, type XZ } from "./choreo";
import { ARCH_POSTS, clearOf, PODIUM, PODIUM_REACH, SET_DEFS, setFootprints } from "./defs";

const finale = SET_DEFS.finale_awards;
const sign = finale.sign!;
const [signR, signN] = toRn(sign.at[0], sign.at[2]);
const [podR, podN] = toRn(PODIUM.x, PODIUM.z);
const tiers = DECK_TIERS.map((t) => t.scale);

/** Nearest distance from point (x, z) to an axis-aligned footprint [cx, cz, hx, hz]. */
const toRect = ([x, z]: XZ, [cx, cz, hx, hz]: readonly [number, number, number, number]) =>
  Math.hypot(Math.max(0, Math.abs(x - cx) - hx), Math.max(0, Math.abs(z - cz) - hz));

describe("DER-16 Finale arch, podium and carpet", () => {
  it("the arch keeps its spot and the podium stands centred under it, on the planks", () => {
    expect(signR).toBeCloseTo(-0.6, 5);
    expect(signN).toBeCloseTo(-6.3, 5);
    expect(Math.abs(podR - signR)).toBeLessThan(0.05);
    // Just in front of the arch line (toward the camera), so the arch frames it from behind.
    expect(podN - signN).toBeGreaterThan(0.3);
    expect(podN - signN).toBeLessThan(1.5);
    expect(onDeck(PODIUM.x, PODIUM.z, PODIUM.r)).toBe(true);
  });

  it("the arch's two posts flank the drum, clear of its stairs", () => {
    expect(ARCH_POSTS).toHaveLength(2);
    const rs = ARCH_POSTS.map(([x, z]) => toRn(x, z)[0]).sort((a, b) => a - b);
    expect(rs[0]!).toBeLessThan(podR - PODIUM.r - 0.3);
    expect(rs[1]!).toBeGreaterThan(podR + PODIUM.r + 0.3);
    // No post inside the stair flight (+x from the drum).
    for (const [x, z] of ARCH_POSTS) {
      const dx = x - PODIUM.x;
      const dz = z - PODIUM.z;
      expect(dx > -0.1 && dx < PODIUM_REACH + 0.3 && Math.abs(dz) < PODIUM.stairW / 2 + 0.3).toBe(false);
    }
  });

  it("the red carpet runs from the podium's foot out toward the camera, on the planks", () => {
    const c = finale.floor!.carpet!;
    expect(c.from[0]).toBeCloseTo(PODIUM.x);
    expect(c.from[1]).toBeCloseTo(PODIUM.z);
    expect(onDeck(c.to[0], c.to[1], 0)).toBe(true);
    expect(toRn(c.to[0], c.to[1])[1]).toBeGreaterThan(podN + 2);
  });

  it("the arch posts (now carrying the torches) are art only: no collider in a champion's sprint, but spawns keep clear", () => {
    const build = finale.build!();
    // PR #149 review (Codex): a solid post in a champion's straight line stalled the crown sprint on the big decks.
    expect(build.colliders.filter(([, , , hx, hy, hz]) => hy >= 1 && hx <= 0.2 && hz <= 0.2)).toEqual([]);
    for (const at of ARCH_POSTS) expect(clearOf(build.footprints, at[0], at[1])).toBe(false);
  });

  for (const scale of tiers) {
    it(`no arch post crowds a string-light / bunting post (tier ${scale})`, () => {
      const deck = deckLayout(scale);
      for (const [ax, az] of ARCH_POSTS) for (const [px, pz] of deck.posts) expect(Math.hypot(ax - px, az - pz)).toBeGreaterThan(2.5);
    });

    it(`the couch and the brown lounger stand well clear of the podium and the arch (tier ${scale})`, () => {
      const deck = deckLayout(scale);
      const build = finale.build!(deck);
      // The two gold platforms: the couch's long one and the lounger's square one.
      const plats = build.footprints.filter(([, , hx, hz]) => (Math.abs(hx - 1.25) < 0.01 && Math.abs(hz - 2.65) < 0.01) || (Math.abs(hx - 1.25) < 0.01 && Math.abs(hz - 1.25) < 0.01));
      expect(plats).toHaveLength(2);
      for (const p of plats) {
        expect(toRect([PODIUM.x, PODIUM.z], p)).toBeGreaterThan(PODIUM.r + 1.5);
        for (const at of ARCH_POSTS) expect(toRect(at, p)).toBeGreaterThan(1.0);
        // Off the red carpet: its strip (from the podium out along +x) never runs under a platform.
        const c = finale.floor!.carpet!;
        const strip = [(c.from[0] + c.to[0]) / 2, c.from[1], Math.abs(c.to[0] - c.from[0]) / 2, c.width / 2] as const;
        expect(Math.abs(p[0] - strip[0]) > p[2] + strip[2] + 0.1 || Math.abs(p[1] - strip[1]) > p[3] + strip[3] + 0.1).toBe(true);
        expect(p[0] - p[2] >= deck.bounds.x0 && p[0] + p[2] <= deck.bounds.x1 && p[1] - p[3] >= deck.bounds.z0 && p[1] + p[3] <= deck.bounds.z1).toBe(true);
      }
      expect(setFootprints(finale, build, deck).length).toBeGreaterThan(plats.length);
    });
  }
});

describe("DER-16 bunting ends in lights", () => {
  for (const scale of tiers) {
    it(`only the 2 0 2 6 pennants hang (left run), and the right run's bulbs have no gap (tier ${scale})`, () => {
      const deck = deckLayout(scale);
      const { bunting, glow } = buildIsland(deck);
      const pos = bunting.getAttribute("position");
      // Every pennant hangs on the left run's cable, square to x (the camera-facing side of the left posts).
      const leftX = deck.posts[0]![0] + 0.34;
      for (let i = 0; i < pos.count; i++) expect(Math.abs(pos.getX(i) - leftX)).toBeLessThan(0.05);
      // Right run: all 8 bulbs; left fairy lights: 7.
      expect(glow.getAttribute("position").count).toBe(15);
    });
  }
});
