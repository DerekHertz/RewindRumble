/**
 * Issue #68: the furniture's slick skins (PR #66) must never close a gap a chibi could walk through. Every gap
 * between two lobby blocks (sofa parts, coffee table, bunting posts), straight across or corner to corner, that
 * is wide enough for the capsule without skins stays wide enough with them.
 */
import { describe, expect, it } from "vitest";
import { CHIBI_CAPSULE } from "../components/lobby/layout";
import { BASE_DECK, DECK_TIERS, deckLayout, LOBBY_COLLIDERS, lobbyColliders, onDeck, type Cuboid } from "./Island";
import { islandColliders, LOBBY_FURNITURE_SKINS, lobbyObstacles, slickSkins, type IslandCollider } from "./islandColliders";
import { SET_DEFS } from "./sets/defs";

/** The capsule's width: the narrowest gap a chibi fits through. */
const DIAMETER = 2 * CHIBI_CAPSULE[1];

const box = (c: IslandCollider): Cuboid => [...c.position, ...c.args];
/** Clear horizontal distance between two boxes' footprints (0 when they touch or overlap). */
const clearance = (a: Cuboid, b: Cuboid) =>
  Math.hypot(Math.max(0, Math.abs(a[0] - b[0]) - a[3] - b[3]), Math.max(0, Math.abs(a[2] - b[2]) - a[5] - b[5]));
/** Clear horizontal distance between two pieces, each a block and its skins. */
const gapBetween = (a: readonly Cuboid[], b: readonly Cuboid[]) => Math.min(...a.flatMap((p) => b.map((q) => clearance(p, q))));

/** Each of `blocks` with the skins `slickSkins` gives it among `blocks` (`skinned`: only these get skins). */
const pieces = (blocks: readonly Cuboid[], skinned: readonly Cuboid[] = blocks) =>
  blocks.map((b) => [b, ...(skinned.includes(b) ? slickSkins(b, blocks).map(box) : [])]);

/** Every pair's gap without skins and with them: [label, bare, skinned]. */
function gaps(blocks: readonly Cuboid[], skinned: readonly Cuboid[] = blocks) {
  const withSkins = pieces(blocks, skinned);
  const out: Array<[string, number, number]> = [];
  for (let i = 0; i < blocks.length; i++) {
    for (let j = i + 1; j < blocks.length; j++) {
      out.push([`#${i}–#${j}`, clearance(blocks[i]!, blocks[j]!), gapBetween(withSkins[i]!, withSkins[j]!)]);
    }
  }
  return out;
}

/** Two 1×1×1 blocks on the deck, `dx` apart in x and `dz` apart in z (face to face). */
const pair = (dx: number, dz: number): Cuboid[] => [
  [0, 0.74, 0, 0.5, 0.5, 0.5],
  [1 + dx, 0.74, dz === 0 ? 0 : 1 + dz, 0.5, 0.5, 0.5],
];

describe("skins never close a passable gap (issue #68)", () => {
  it("a straight gap 1 mm wider than the capsule still fits it", () => {
    for (const [label, bare, skinned] of gaps(pair(DIAMETER + 0.001, 0))) {
      expect(bare, label).toBeCloseTo(0.841, 9);
      expect(skinned, label).toBeGreaterThanOrEqual(DIAMETER);
    }
  });

  it("corner-to-corner neighbours 0.60 apart on each axis (0.8485 clear) still fit it", () => {
    for (const [label, bare, skinned] of gaps(pair(0.6, 0.6))) {
      expect(bare, label).toBeCloseTo(Math.hypot(0.6, 0.6), 9);
      expect(skinned, label).toBeGreaterThanOrEqual(DIAMETER);
    }
  });

  it("from just wider than the capsule to four full skins' worth, every straight and diagonal gap keeps the capsule's width", () => {
    const cases = {
      straight: (spare: number) => [DIAMETER + spare, 0],
      "diagonal 45°": (spare: number) => [(DIAMETER + spare) / Math.SQRT2, (DIAMETER + spare) / Math.SQRT2],
      "diagonal, 0.3 off in z": (spare: number) => [Math.sqrt((DIAMETER + spare) ** 2 - 0.3 ** 2), 0.3],
    } as const;
    for (const [name, offsets] of Object.entries(cases)) {
      let checked = 0;
      for (let spare = 0; spare <= 0.1; spare += 0.0005) {
        const [dx, dz] = offsets(spare) as [number, number];
        for (const [label, bare, skinned] of gaps(pair(dx, dz))) {
          if (bare < DIAMETER) continue;
          expect(skinned, `${name} ${label} dx ${dx} dz ${dz}`).toBeGreaterThanOrEqual(DIAMETER);
          checked++;
        }
      }
      expect(checked, name).toBeGreaterThan(150); // ~200 spares each: the case really ran
    }
  });

  it("a face with no room to spare loses its skin instead of getting a thin one", () => {
    const [a, b] = pair(DIAMETER + 0.001, 0);
    const faces = slickSkins(a!, [a!, b!]).map((s) => s.position[0]);
    expect(faces).toHaveLength(3); // −x, −z, +z: the +x face toward the 0.841 gap stays bare
    expect(Math.max(...faces)).toBeLessThanOrEqual(a![0]);
  });
});

describe("the lobby room on the bigger decks (#96)", () => {
  it("moves whole with the grown deck: every piece keeps its distance to the back-left edge and stays on the planks", () => {
    for (const { scale } of DECK_TIERS) {
      const deck = deckLayout(scale);
      lobbyColliders(deck).forEach(([x, , z, hx, , hz], i) => {
        const [bx, , bz] = LOBBY_COLLIDERS[i]!;
        expect(x - deck.bounds.x0, `@${scale}`).toBeCloseTo(bx - BASE_DECK.bounds.x0, 9);
        expect(z - bz, `@${scale}`).toBeCloseTo(deck.room[1], 9);
        for (const [cx, cz] of [[x - hx, z - hz], [x + hx, z + hz]] as const) expect(onDeck(cx, cz, 0.3, deck.bounds), `@${scale}`).toBe(true);
      });
      if (scale > 1) expect(deck.room[0]).toBeLessThan(0);
    }
  });
});

describe("the live lobby layout (issue #68)", () => {
  /** Every deck tier's lobby: the furniture and that tier's bunting posts. */
  const tiers = DECK_TIERS.map(({ scale }) => ({ scale, deck: deckLayout(scale) }));

  it("islandColliders gives each furniture block exactly the skins slickSkins makes among the tier's furniture and posts", () => {
    for (const { scale, deck } of tiers) {
      const want = lobbyColliders(deck).flatMap((b) => slickSkins(b, lobbyObstacles(deck)));
      expect(islandColliders(true, deck, SET_DEFS.lobby.ledge).filter((c) => c.friction === 0), `scale ${scale}`).toEqual(want);
    }
    expect(LOBBY_FURNITURE_SKINS).toEqual(LOBBY_COLLIDERS.flatMap((b) => slickSkins(b, lobbyObstacles(deckLayout(1)))));
  });

  it("the obstacles are the furniture plus the tier's three bunting posts, never the deck slab", () => {
    for (const { deck } of tiers) {
      expect(lobbyObstacles(deck)).toEqual([...lobbyColliders(deck), ...deck.baseColliders.slice(1)]);
    }
  });

  it("every gap between furniture blocks and posts, diagonals included, is shut (parts of one piece) or fits the capsule, skins and all", () => {
    for (const { scale, deck } of tiers) {
      for (const [label, bare, skinned] of gaps(lobbyObstacles(deck), lobbyColliders(deck))) {
        const where = `scale ${scale} ${label}: bare ${bare.toFixed(4)}, skinned ${skinned.toFixed(4)}`;
        if (bare === 0) continue; // the sofa's seat, back and arms overlap: one piece
        expect(bare, where).toBeGreaterThanOrEqual(DIAMETER);
        expect(skinned, where).toBeGreaterThanOrEqual(DIAMETER);
      }
    }
  });

  it("the sofa–table gap: 0.85 bare, 0.845 between the skins (as since PR #66), wider than the capsule", () => {
    const [label, bare, skinned] = gaps(lobbyObstacles(deckLayout(1)), LOBBY_COLLIDERS).find(([l]) => l === "#0–#4")!;
    expect(bare, label).toBeCloseTo(0.85, 6);
    expect(skinned, label).toBeCloseTo(0.845, 6);
    expect(skinned).toBeGreaterThanOrEqual(DIAMETER);
  });
});
