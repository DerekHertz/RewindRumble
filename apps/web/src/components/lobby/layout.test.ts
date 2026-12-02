import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { clearOfFurniture, DECK_BOUNDS, DECK_TOP, onDeck } from "../../kit3d/Island";
import { CAMERA_QUAT } from "../../kit3d/stage";
import { LOOSE_PROPS } from "../../kit3d/props";
import { RESPAWN_Y } from "../../lib/lobbyMath";
import { GRAVITY, JUMP_COOLDOWN_MS, JUMP_SPEED, respawnPoint, RUN_SPEED, SLAB_HALF, SLAB_POSE, SLAB_TOP_OFFSET, spawnPoint } from "./layout";

describe("/tv spawn points", () => {
  const spots = Array.from({ length: 12 }, (_, i) => spawnPoint(i, 5));

  it("all land on the open deck with room for the capsule, clear of the sofa, table and posts", () => {
    for (const p of spots) {
      expect(onDeck(p.x, p.z, 0.45)).toBe(true);
      expect(clearOfFurniture(p.x, p.z, 0.3)).toBe(true);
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
  const { x0, x1, z0, z1 } = DECK_BOUNDS;
  const deckGap = (p: THREE.Vector3) => Math.hypot(Math.max(0, x0 - p.x, p.x - x1), Math.max(0, z0 - p.z, p.z - z1));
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

describe("/tv POOF! respawn drop", () => {
  it("drops fallers back in high above a clear deck spot, jittered so they never stack", () => {
    let seed = 1;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const drops = Array.from({ length: 200 }, () => respawnPoint(rand));
    for (const p of drops) {
      expect(p.y).toBe(RESPAWN_Y);
      expect(onDeck(p.x, p.z, 0.8)).toBe(true);
      expect(clearOfFurniture(p.x, p.z, 0.6)).toBe(true);
    }
    const distinct = new Set(drops.map((p) => `${p.x.toFixed(2)},${p.z.toFixed(2)}`));
    expect(distinct.size).toBeGreaterThan(190);
  });
});

describe("/tv roomier island", () => {
  it("the deck is at least a third bigger than the old 9.6 × 9.6 square", () => {
    const area = (DECK_BOUNDS.x1 - DECK_BOUNDS.x0) * (DECK_BOUNDS.z1 - DECK_BOUNDS.z0);
    expect(area).toBeGreaterThan(9.6 * 9.6 * 1.3);
  });

  it("keeps the back-right corner (the slab hop-off) exactly where the double jump was tuned", () => {
    expect(DECK_BOUNDS.x1).toBe(4.8);
    expect(DECK_BOUNDS.z0).toBe(-4.8);
  });
});

describe("/tv loose props", () => {
  it("rest on the open deck (the popcorn tub on the coffee table) and off the slab hop-off lane", () => {
    for (const prop of LOOSE_PROPS) {
      const [x, z] = prop.at;
      expect(onDeck(x, z, 0.6)).toBe(true);
      if (prop.name !== "popcorn tub") expect(clearOfFurniture(x, z, 0.5)).toBe(true);
      // The lobby journey runs x ≈ 3.7 north to the back-right edge before the double jump.
      expect(x > 2.6 && x < 4.8 && z < 1.5).toBe(false);
    }
  });
});
