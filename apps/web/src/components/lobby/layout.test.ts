import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { clearOfFurniture, DECK_BOUNDS, DECK_TOP, onDeck } from "../../kit3d/Island";
import { CAMERA_QUAT } from "../../kit3d/stage";
import { LOOSE_PROPS } from "../../kit3d/props";
import { RESPAWN_Y } from "../../lib/lobbyMath";
import { footprintRadius } from "../../kit3d/props";
import {
  GRAVITY,
  JUMP_COOLDOWN_MS,
  JUMP_SPEED,
  respawnPoint,
  RESPAWN_STAGGER,
  RUN_SPEED,
  SLAB_HALF,
  SLAB_POSE,
  SLAB_TOP_OFFSET,
  spawnPoint,
  type Occupant,
} from "./layout";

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

/** Park-Miller LCG: deterministic `rand` for the respawn picker. */
function lcg(seed = 1) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

describe("/tv POOF! respawn drop", () => {
  it("drops fallers back in high above a clear deck spot, jittered so they never stack", () => {
    const rand = lcg();
    const drops = Array.from({ length: 200 }, () => respawnPoint({ radius: 0.5, rand }));
    for (const p of drops) {
      expect(p.y).toBe(RESPAWN_Y);
      expect(onDeck(p.x, p.z, 0.8)).toBe(true);
      expect(clearOfFurniture(p.x, p.z, 0.6)).toBe(true);
    }
    const distinct = new Set(drops.map((p) => `${p.x.toFixed(2)},${p.z.toFixed(2)}`));
    expect(distinct.size).toBeGreaterThan(190);
  });
});

describe("/tv same-frame respawns", () => {
  const CHIBI_R = 0.42 + 0.15;
  const footprintsClear = (a: Occupant, b: Occupant) => Math.hypot(a.x - b.x, a.z - b.z) >= a.r + b.r - 1e-9 || Math.abs(a.y - b.y) >= RESPAWN_STAGGER - 1e-9;

  it("hands every chibi and prop falling in the same frame its own clear spot, away from live bodies", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const rand = lcg(seed);
      // Live bodies standing around the open deck, right where the old picker dropped everyone (0.9, 1.3).
      const occupied: Occupant[] = [
        { x: 0.9, y: 0.24, z: 1.3, r: CHIBI_R },
        { x: 1.9, y: 0.24, z: 0.6, r: CHIBI_R },
        { x: 0.2, y: 0.9, z: 2.4, r: 0.83 },
      ];
      const live = occupied.length;
      // Three chibis and every loose prop POOF! together: each reserves its spot before the next picks.
      const fallers = [CHIBI_R, CHIBI_R, CHIBI_R, ...LOOSE_PROPS.map((p) => footprintRadius(p.collider) + 0.15)];
      for (const r of fallers) {
        const p = respawnPoint({ radius: r, occupied, rand });
        expect(onDeck(p.x, p.z, 0.8)).toBe(true);
        expect(clearOfFurniture(p.x, p.z, 0.6)).toBe(true);
        expect(p.y).toBeGreaterThanOrEqual(RESPAWN_Y);
        occupied.push({ x: p.x, y: p.y, z: p.z, r });
      }
      for (let i = live; i < occupied.length; i++) {
        for (let j = 0; j < i; j++) expect(footprintsClear(occupied[i]!, occupied[j]!)).toBe(true);
      }
    }
  });

  it("staggers the drop height when the whole open deck is packed, so two drops never start inside each other", () => {
    const rand = lcg(7);
    // A wall-to-wall crowd: no spot within the respawn rings is clear.
    const occupied: Occupant[] = [];
    for (let x = -3; x <= 4.5; x += 0.6) for (let z = -2.5; z <= 5; z += 0.6) occupied.push({ x, y: 0.24, z, r: 0.5 });
    const crowd = occupied.length;
    const drops = Array.from({ length: 4 }, () => {
      const p = respawnPoint({ radius: 0.6, occupied, rand });
      occupied.push({ x: p.x, y: p.y, z: p.z, r: 0.6 });
      return p;
    });
    for (const p of drops) expect(p.y).toBeGreaterThanOrEqual(RESPAWN_Y);
    for (let i = crowd; i < occupied.length; i++) {
      for (let j = crowd; j < i; j++) expect(footprintsClear(occupied[i]!, occupied[j]!)).toBe(true);
    }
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

  it("the party die rests front-right in plain view: nearer the camera than the first four arrivals, clear of them", () => {
    const die = LOOSE_PROPS.find((p) => p.name === "party die")!;
    const at = new THREE.Vector3(die.at[0], 0, die.at[1]);
    const inv = CAMERA_QUAT.clone().invert();
    const view = (p: THREE.Vector3) => p.clone().setY(0).applyQuaternion(inv);
    const dieView = view(at);
    // Screen-right of the deck centre, and on the camera's side of every early chibi (view z grows toward the camera).
    expect(dieView.x).toBeGreaterThan(view(new THREE.Vector3(0, 0, 1)).x);
    for (let i = 0; i < 4; i++) {
      const s = spawnPoint(i);
      expect(view(s).z).toBeLessThan(dieView.z);
      expect(Math.hypot(s.x - at.x, s.z - at.z)).toBeGreaterThan(footprintRadius(die.collider) + 0.42 + 0.5);
    }
    expect(clearOfFurniture(at.x, at.z, 1)).toBe(true);
  });
});
