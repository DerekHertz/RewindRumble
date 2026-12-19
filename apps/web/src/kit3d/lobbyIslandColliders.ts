import { DECK_TOP as floor, lobbyColliders, type Cuboid, type DeckLayout } from "./Island";
import { cuboidCollider, slickSkins, LEDGE_GRIP } from "./islandColliders";
import type { Ledge } from "../components/lobby/layout";
export const RISE = 1.35;
// Rapier averages this with the capsule's 0.7. The result must exceed the stairs' 1.35 / 3 grade.
export const SLOPE_FRICTION = 0.75;
export const PLAZA_CENTER = [-1.7, 2.8] as const;
export const PIER_RADIUS = 1.65;
export const CANNON = { x: -0.35, z: -3.55 };
export const DRUM = { x: 0.35, z: 1.95, r: 0.68 };
export const plazaRadius = (deck: DeckLayout) => 7.9 * deck.scale;
export function insidePlaza(deck: DeckLayout, x: number, z: number, r: number) {
  return Math.hypot(x - PLAZA_CENTER[0], z - PLAZA_CENTER[1]) + r < plazaRadius(deck) * 0.96;
}
export function toyBlocks({ room: [x, z] }: DeckLayout): Cuboid[] {
  return [
    [x - 4.6, floor + RISE + 0.48, z - 3.1, 0.82, 0.48, 0.96],
    [x - 3.44, floor + RISE + 0.31, z - 3.1, 0.44, 0.31, 0.6],
    [CANNON.x, floor + 0.42, CANNON.z, 0.46, 0.42, 0.45],
  ];
}
type Vec = [number, number, number];
export function lobbyIslandColliders(deck: DeckLayout, ledge: Ledge) {
  const [x, z] = deck.room;
  const furniture: Cuboid[] = lobbyColliders(deck).map(([a, b, c, ...half]) => [a, b + RISE, c, ...half]);
  const blocks: Cuboid[] = [
    ...furniture,
    ...toyBlocks(deck),
    [x - 3.75, floor + 0.62, z + 0.15, 2.75, 0.73, 4.4],
    [4.48, floor - 0.22, -2.04, 0.94, 0.22, 1.46],
  ];
  const boxes = [
    ...blocks.flatMap((b) => [cuboidCollider(b, 0.8), ...slickSkins(b, blocks)]),
    cuboidCollider([ledge.x, ledge.top - ledge.hy, ledge.z, ledge.hx, ledge.hy, ledge.hz], LEDGE_GRIP),
  ];
  const disc = (a: number, c: number, r: number) => ({ args: [0.65, r] as [number, number], position: [a, floor - 0.65, c] as Vec });
  const discs = [disc(...PLAZA_CENTER, plazaRadius(deck) * 0.98), disc(4.05, -4.05, PIER_RADIUS)];
  // Continuous walking surface through the tread noses. Offset the centre along the slope normal.
  const angle = Math.atan2(RISE, 3);
  const slopes: { position: Vec; rotation: Vec; args: Vec }[] = [
    {
      position: [x + 0.5 - 0.09 * Math.sin(angle), floor + RISE / 2 - 0.09 * Math.cos(angle), z - 0.78],
      rotation: [0, 0, -angle],
      args: [Math.hypot(3, RISE) / 2 + 0.03, 0.09, 1.24],
    },
  ];
  for (const side of [-1, 1]) {
    const a = 2.92 + 0.51 * side;
    slopes.push({ position: [a, floor - 0.01, -a], rotation: [0, Math.PI / 4, -side * 0.095], args: [0.74, 0.08, 1.1] });
  }
  return { boxes, discs, slopes };
}
