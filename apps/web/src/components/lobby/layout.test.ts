import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { DECK, DECK_TOP } from "../../kit3d/Island";
import { CAMERA_QUAT } from "../../kit3d/stage";
import { GRAVITY, JUMP_COOLDOWN_MS, JUMP_SPEED, RUN_SPEED, SLAB_HALF, SLAB_POSE, SLAB_TOP_OFFSET, spawnPoint } from "./layout";

describe("/tv spawn points", () => {
  const spots = Array.from({ length: 12 }, (_, i) => spawnPoint(i, 5));

  it("all land on the deck with room for the capsule", () => {
    for (const p of spots) {
      expect(Math.abs(p.x)).toBeLessThan(DECK - 0.45);
      expect(Math.abs(p.z)).toBeLessThan(DECK - 0.45);
      expect(p.y).toBe(5);
    }
  });

  it("the first four arrivals stand side by side on screen, not behind each other", () => {
    const inv = CAMERA_QUAT.clone().invert();
    const screenX = spots.slice(0, 4).map((p) => p.clone().applyQuaternion(inv).x);
    for (let i = 1; i < screenX.length; i++) expect(screenX[i]! - screenX[i - 1]!).toBeGreaterThan(2.5);
  });
});

describe("/tv QR slab reachability (👑 QR Moon Monarch)", () => {
  // Sample the slab's top-face rim in world space and take the point nearest the deck.
  const rim: THREE.Vector3[] = [];
  for (let i = 0; i <= 40; i++) {
    const u = -SLAB_HALF + (2 * SLAB_HALF * i) / 40;
    for (const [x, z] of [[u, SLAB_HALF], [u, -SLAB_HALF], [SLAB_HALF, u], [-SLAB_HALF, u]] as const) {
      rim.push(new THREE.Vector3(x, SLAB_TOP_OFFSET, z).applyQuaternion(SLAB_POSE.quaternion).add(SLAB_POSE.position));
    }
  }
  const deckGap = (p: THREE.Vector3) => Math.hypot(Math.max(0, Math.abs(p.x) - DECK), Math.max(0, Math.abs(p.z) - DECK));
  const near = rim.reduce((a, b) => (deckGap(b) < deckGap(a) ? b : a));
  const gap = deckGap(near);
  const rise = near.y - DECK_TOP;

  /** Height above the take-off point `t` seconds after jumping, with an optional double jump at `second`. */
  const height = (t: number, second: number | null) => {
    if (second === null || t <= second) return JUMP_SPEED * t - (GRAVITY / 2) * t * t;
    const h0 = JUMP_SPEED * second - (GRAVITY / 2) * second * second;
    const dt = t - second;
    return h0 + JUMP_SPEED * dt - (GRAVITY / 2) * dt * dt;
  };

  it("sits a short hop off the deck edge, above it", () => {
    expect(gap).toBeGreaterThan(1);
    expect(gap).toBeLessThan(3);
    expect(rise).toBeGreaterThan(2);
  });

  it("a single jump can't reach the slab top", () => {
    const apex = (JUMP_SPEED * JUMP_SPEED) / (2 * GRAVITY);
    expect(apex).toBeLessThan(rise);
  });

  it("a running double jump (after the cooldown) is still above the slab top when it crosses the gap", () => {
    const second = JUMP_COOLDOWN_MS / 1000;
    // Jump half a unit before the edge; must still be above the near edge a unit past it.
    const t = (gap + 1.5) / RUN_SPEED;
    expect(height(t, second)).toBeGreaterThan(rise + 0.3);
  });
});
