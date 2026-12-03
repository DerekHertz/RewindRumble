/**
 * The island's fixed Rapier colliders, as the exact `<CuboidCollider>` props `IslandBody` (LobbyScene) renders.
 * One source for the shapes, their grip and how that grip combines: the Rapier tests (`sofaSnag.test.ts`) build
 * their world from this same list, so a change here changes both the game and what the tests step.
 */
import { CoefficientCombineRule } from "@react-three/rapier";
import { LOBBY_COLLIDERS, type Cuboid, type DeckLayout } from "./Island";
import type { Ledge } from "../components/lobby/layout";

/** One `<CuboidCollider>`'s props. `IslandBody` spreads them as they are; the tests apply every one of them. */
export interface IslandCollider {
  readonly args: [number, number, number];
  readonly position: [number, number, number];
  readonly friction: number;
  readonly frictionCombineRule: CoefficientCombineRule;
}

/** Grip of the deck and of a furniture top: chibis and props stop and stand there. */
export const FURNITURE_GRIP = 0.8;
/** The cloud ledge is soft: no friction to cling to, its top is the crown chibis bounce on. */
export const LEDGE_GRIP = 0.2;

/** Thickness of a furniture top's grippy cap. */
export const GRIP_SKIN = 0.04;
/**
 * How far the cap stands proud of the slick block's top: just past Rapier's 2 mm contact prediction, so whatever
 * rests on top touches only the cap, at full grip. Kept to a few millimetres (it was 1 cm, PR #66 review): a
 * chibi standing on the rim, outside the cap, rests on the cap's edge, and the taller that step the harder it
 * tips the chibi outward.
 */
export const GRIP_PROUD = 0.003;
/**
 * How far the cap stays in from every side: ten times Rapier's contact prediction, so a body pressed against a
 * side never touches it. Kept to 2 cm (it was 6 cm, PR #66 review): a chibi standing 5 mm inside a tabletop corner
 * then still stands on the cap's edge within a few degrees of level, so a straight-up jump lands back in place.
 */
export const GRIP_INSET = 0.02;

/** The props for a box [x, y, z, hx, hy, hz] with `friction`, combined with the other body's by `rule`. */
export function cuboidCollider(
  [x, y, z, hx, hy, hz]: Cuboid,
  friction: number,
  rule: CoefficientCombineRule = CoefficientCombineRule.Average,
): IslandCollider {
  return { args: [hx, hy, hz], position: [x, y, z], friction, frictionCombineRule: rule };
}

/**
 * Furniture with slick sides and a grippy top (issue #63). Each block is frictionless (Min combine, so nothing
 * touching it clings to it) under a thin grippy cap `GRIP_PROUD` above its top and `GRIP_INSET` in from every
 * side. Standing, landing and props resting on top grip as before. A side never grips: a chibi steering into one
 * slides along it and can jump up it. With grippy sides, a chibi that a toot knocked behind the sofa was pinned to
 * the back rest whatever the player pressed.
 */
export function slickSided(boxes: readonly Cuboid[]): IslandCollider[] {
  return boxes.flatMap(([x, y, z, hx, hy, hz]): IslandCollider[] => [
    cuboidCollider([x, y, z, hx, hy, hz], 0, CoefficientCombineRule.Min),
    cuboidCollider([x, y + hy + GRIP_PROUD - GRIP_SKIN / 2, z, hx - GRIP_INSET, GRIP_SKIN / 2, hz - GRIP_INSET], FURNITURE_GRIP),
  ]);
}

/** The lobby furniture (sofa and coffee table) as Rapier builds it. */
export const LOBBY_FURNITURE_BODIES: readonly IslandCollider[] = slickSided(LOBBY_COLLIDERS);

/** Every collider of the island's fixed body: the deck and posts, the lobby furniture (lobby only), the cloud ledge. */
export function islandColliders(lobby: boolean, deck: DeckLayout, ledge: Ledge): IslandCollider[] {
  return [
    ...deck.baseColliders.map((box) => cuboidCollider(box, FURNITURE_GRIP)),
    ...(lobby ? LOBBY_FURNITURE_BODIES : []),
    cuboidCollider([ledge.x, ledge.top - ledge.hy, ledge.z, ledge.hx, ledge.hy, ledge.hz], LEDGE_GRIP),
  ];
}
