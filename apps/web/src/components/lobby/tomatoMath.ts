import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { revealOf } from "../../acts/registry";

type Point = { x: number; z: number };

export function pickTomatoTarget(from: Point, heading: Point, others: readonly (Point & { id: string })[]) {
  let best, nearest;
  let score = Infinity,
    distance = 7.5;
  for (const other of others) {
    const dx = other.x - from.x,
      dz = other.z - from.z;
    const d = Math.hypot(dx, dz);
    if (d <= distance) {
      nearest = other;
      distance = d;
    }
    if (d < 1 || d > 14) continue;
    const dot = (dx * heading.x + dz * heading.z) / d;
    const cost = d + 5 * (1 - dot);
    if (dot >= Math.cos((65 * Math.PI) / 180) && cost < score) {
      best = other;
      score = cost;
    }
  }
  return best ?? nearest ?? { id: null, x: from.x + 6.5 * heading.x, z: from.z + 6.5 * heading.z };
}

export function tomatoArc(distance: number, start: number, end: number) {
  return {
    flightMs: Math.min(620, 420 + Math.max(0, distance) * 16),
    lift: 1.8 + Math.abs(end - start) / 2,
  };
}

export function shouldHeckleGlass(show?: ShowStateSnapshot | null) {
  if (!show) return false;
  const state = "sentence" in show ? show.sentence : undefined;
  const sentence = state && "phase" in state ? state.phase : state?.stage;
  return (
    !!revealOf(show) ||
    show.phase === "finale_awards" ||
    show.step === "bingo_spotlight" ||
    (show.phase === "act3_hot_seat" && ["vote", "voting", "result", "reveal"].includes(show.step)) ||
    sentence === "voting" ||
    sentence === "reveal" ||
    sentence === "revealed"
  );
}
