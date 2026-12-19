import { insidePlaza } from "../../kit3d/lobbyIslandColliders";
import { spawnPoint } from "./layout";
import { expect, it } from "vitest";
import { lobbySpawn, TURNTABLE, toyBlocks, landing, orbit, restack, trigger } from "./LobbyPlayground";
import { LOOSE_PROPS } from "../../kit3d/props";
import { BASE_DECK } from "../../kit3d/Island";

it("only springs a hard couch landing", () => {
  expect(landing(-4, 1.5, 1.09, -3.51, 0)).toBe(11.2);
  expect(landing(-4, 1.5, 1.09, -3.5, 0)).toBe(0);
});
it("catapults once per 1200ms", () => {
  expect(landing(-3.44, -3.1, 0.62, 0, 0)).toBe(10.5);
  expect(landing(-3.44, -3.1, 0.62, 0, 1)).toBe(0);
});
it("orbits tangentially", () => {
  expect(orbit(TURNTABLE.x + 1, TURNTABLE.z)).toEqual({ x: 0, z: 1.6 });
  expect(orbit(0, 8.1)).toBeNull();
});
it("debounces the cannon", () => {
  expect(trigger(0.95, -3.15, 2499)).toBe(false);
  expect(trigger(0.95, -3.15, 2500)).toBe(true);
  expect(trigger(0.95, -2.49, 2500)).toBe(false);
});
it("waits for two fallen cups, ten seconds and a clear footprint", () => {
  expect(restack(1, 10000, false)).toBe(false);
  expect(restack(2, 9999, false)).toBe(false);
  expect(restack(2, 10000, true)).toBe(false);
  expect(restack(2, 10000, false)).toBe(true);
});
it("keeps routes open", () => {
  expect(LOOSE_PROPS).toHaveLength(13);
  for (const {
    at: [x, z],
  } of LOOSE_PROPS)
    expect(insidePlaza(BASE_DECK, x, z, 0.6)).toBe(true);
  expect(trigger(2.6, -2.6, 3000)).toBe(false);
  expect(landing(-3.44, -3.1, 0.12, 0, 0)).toBe(0);
  for (let i = 0; i < 12; i++) {
    const { x, z } = lobbySpawn(spawnPoint(i));
    expect(insidePlaza(BASE_DECK, x, z, 0.42)).toBe(true);
    for (const [a, , b, w, , d] of toyBlocks(BASE_DECK)) expect(Math.max(Math.abs(x - a) - w, Math.abs(z - b) - d)).toBeGreaterThan(0.42);
  }
  for (const [x, z] of [
    [2.6, -2.6],
    [4.6, -3.2],
    [4.6, -1.3],
    [0.5, 4.5],
  ] as const) {
    for (const [a, , b, w, , d] of toyBlocks(BASE_DECK)) expect(Math.max(Math.abs(x - a) - w, Math.abs(z - b) - d)).toBeGreaterThan(0.42);
    for (const { at } of LOOSE_PROPS.slice(7)) expect(Math.hypot(x - at[0], z - at[1])).toBeGreaterThan(0.7);
  }
});
