import { expect, it } from "vitest";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { pickTomatoTarget, shouldHeckleGlass, tomatoArc } from "./tomatoMath";

it("prefers a forward target, then a nearby rival, then the deck", () => {
  const aim = (x: number[]) =>
    pickTomatoTarget(
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      x.map((n) => ({ x: n, z: 0, id: String(n) })),
    );
  expect(aim([-1, 14]).id).toBe("14");
  expect(aim([10, 4]).id).toBe("4");
  expect(aim([-7.5, 15]).id).toBe("-7.5");
  expect(aim([-8, 15]).id).toBeNull();
  expect(aim([]).x).toBe(6.5);
});

it("clears both endpoints even on a steep lob", () => {
  for (const d of [0, 7, 30]) {
    const { lift, flightMs } = tomatoArc(d, 9, 1);
    expect(flightMs).toBeGreaterThanOrEqual(420);
    expect(flightMs).toBeLessThanOrEqual(620);
    expect(5 + lift).toBeGreaterThanOrEqual(10.6);
  }
});

it("routes reveals, Hot Seat, spotlight and awards to the glass", () => {
  for (const show of [
    { phase: "finale_awards" },
    { step: "bingo_spotlight" },
    { revealData: {} },
    { sentence: { phase: "voting" } },
    { sentence: { stage: "revealed" } },
    ...["vote", "voting", "result", "reveal"].map((step) => ({ phase: "act3_hot_seat", step })),
  ]) {
    expect(shouldHeckleGlass(show as ShowStateSnapshot)).toBe(true);
  }
  expect(shouldHeckleGlass({ phase: "lobby", step: "idle", version: 1, scores: {} })).toBe(false);
});
