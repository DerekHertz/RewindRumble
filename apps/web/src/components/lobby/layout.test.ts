import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { clearOfFurniture, DECK_BOUNDS, DECK_TOP, FURNITURE, ISLAND, JUMP_PAD, onDeck } from "../../kit3d/Island";
import { CAMERA_QUAT } from "../../kit3d/stage";
import { LOOSE_PROPS } from "../../kit3d/props";
import { RESPAWN_Y } from "../../lib/lobbyMath";
import { footprintRadius } from "../../kit3d/props";
import { cityMatrix, linkDna, MOON_RADIUS, planCity, SLAB_SCALE } from "../../kit3d/qrCity";
import { MOON_GRID, MOON_SEGMENTS, moonMorphGeometry } from "../../kit3d/QrSlab";
import {
  CLOUD_BOUNCE,
  CLOUD_LEDGE,
  flightTo,
  GRAVITY,
  isRidingSlab,
  JUMP_COOLDOWN_MS,
  JUMP_SPEED,
  MOON_WORLD_RADIUS,
  onCloudTop,
  onJumpPad,
  PAD_CENTER,
  padLaunch,
  respawnPoint,
  RESPAWN_STAGGER,
  RUN_SPEED,
  SLAB_POSE,
  slabColliders,
  SLAB_TOP_OFFSET,
  spawnPoint,
  toSlabLocal,
  TV_VIEW_HEIGHT,
  overFlatQr,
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
  // Sample the round moon's rim in world space and take the point nearest the deck.
  const rim: THREE.Vector3[] = [];
  for (let i = 0; i < 160; i++) {
    const a = (i / 160) * Math.PI * 2;
    const [x, z] = [Math.cos(a) * MOON_WORLD_RADIUS, Math.sin(a) * MOON_WORLD_RADIUS];
    rim.push(new THREE.Vector3(x, SLAB_TOP_OFFSET, z).applyQuaternion(SLAB_POSE.quaternion).add(SLAB_POSE.position));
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

  it("the jump pad sits on the deck's back-right corner, facing the slab, clear of the furniture", () => {
    expect(onDeck(JUMP_PAD.x, JUMP_PAD.z, JUMP_PAD.r)).toBe(true);
    expect(clearOfFurniture(JUMP_PAD.x, JUMP_PAD.z, JUMP_PAD.r)).toBe(true);
    expect(DECK_BOUNDS.x1 - JUMP_PAD.x).toBeLessThan(1.6);
    expect(JUMP_PAD.z - DECK_BOUNDS.z0).toBeLessThan(1.6);
    // Nearer the slab than any other deck corner.
    const d = (x: number, z: number) => Math.hypot(x - SLAB_POSE.position.x, z - SLAB_POSE.position.z);
    expect(d(JUMP_PAD.x, JUMP_PAD.z)).toBeLessThan(Math.min(d(x0, z1), d(x1, z1), d(x0, z0)));
  });

  it("a pad launch flies a big, high arc and lands well inside the round moon's rim", () => {
    // From anywhere on the cushion: centre and the rim nearest / farthest from the slab.
    for (const [dx, dz] of [[0, 0], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]] as const) {
      const from = PAD_CENTER.clone().add(new THREE.Vector3(dx, 0, dz));
      expect(onJumpPad(from)).toBe(true);
      const { v, flightMs } = padLaunch(from);
      const top = new THREE.Vector3(0, SLAB_TOP_OFFSET, 0).applyQuaternion(SLAB_POSE.quaternion).add(SLAB_POSE.position).y;
      const hit = flightTo(from, v, top)!;
      expect(hit).not.toBeNull();
      const local = toSlabLocal(hit.at, 0, new THREE.Vector3());
      expect(Math.hypot(local.x, local.z)).toBeLessThan(MOON_WORLD_RADIUS - 1);
      expect(isRidingSlab(local.setY(SLAB_TOP_OFFSET + 0.1))).toBe(true);
      expect(hit.apex - rise - DECK_TOP).toBeGreaterThan(1.5);
      expect(flightMs).toBeGreaterThan(700);
      expect(flightMs).toBeLessThan(1500);
    }
    expect(onJumpPad(PAD_CENTER.clone().setY(DECK_TOP + 1))).toBe(false);
  });

  it("the cloud ledge is one easy hop off the island's right edge, and its bounce carries a chibi on to the slab", () => {
    const c = CLOUD_LEDGE;
    // Island collider edge → cloud: a short running hop up onto a crown a single jump clears.
    expect(c.x - c.hx - ISLAND.x1).toBeGreaterThan(0.4);
    expect(c.x - c.hx - ISLAND.x1).toBeLessThan(1.5);
    const apex = (JUMP_SPEED * JUMP_SPEED) / (2 * GRAVITY);
    expect(c.top - DECK_TOP).toBeGreaterThan(0.5);
    expect(c.top - DECK_TOP).toBeLessThan(apex - 0.8);
    expect(onCloudTop({ x: c.x, y: c.top, z: c.z })).toBe(true);
    expect(onCloudTop({ x: c.x, y: c.top + 1, z: c.z })).toBe(false);
    // Nearest slab rim from the cloud: bounce, then run at the slab (no double jump needed, though it helps).
    const cloudGap = (p: THREE.Vector3) => Math.hypot(Math.max(0, Math.abs(p.x - c.x) - c.hx), Math.max(0, Math.abs(p.z - c.z) - c.hz));
    const nearC = rim.reduce((a, b) => (cloudGap(b) < cloudGap(a) ? b : a));
    const t = (cloudGap(nearC) + 1) / RUN_SPEED;
    expect(CLOUD_BOUNCE * t - (GRAVITY / 2) * t * t).toBeGreaterThan(nearC.y - c.top + 0.3);
    // And the bounce is bigger than a jump, so it reads as a real boing.
    expect(CLOUD_BOUNCE).toBeGreaterThan(JUMP_SPEED);
  });
});

describe("/tv round QR Moon collider (Codex: no invisible deck past the rim)", () => {
  const SHORT_JOIN = "http://192.168.1.20:5173/play?room=RR26";
  const LONG_JOIN = `http://${["a", "b", "c", "d"].map((ch) => ch.repeat(52)).join(".")}.test/play`;
  const feet = (x: number, z: number) => new THREE.Vector3(x, SLAB_TOP_OFFSET + 0.1, z);

  it("the world radius is the drawn dome's rim: the morph mesh's moon-pose sheet reaches exactly that far", async () => {
    expect(MOON_WORLD_RADIUS).toBeCloseTo(MOON_RADIUS * SLAB_SCALE, 9);
    const city = planCity(cityMatrix(SHORT_JOIN), await linkDna(SHORT_JOIN));
    const moon = moonMorphGeometry(city.moon, MOON_GRID, MOON_SEGMENTS).getAttribute("aMoon");
    let sheet = 0;
    for (let i = 0; i < MOON_GRID * MOON_GRID; i++) sheet = Math.max(sheet, Math.hypot(moon.getX(i), moon.getZ(i)));
    expect(sheet * SLAB_SCALE).toBeCloseTo(MOON_WORLD_RADIUS, 6);
  });

  it("slab-local (3.9, 3.9), off the disc where the old square deck's corner was, is not riding the moon", () => {
    expect(Math.hypot(3.9, 3.9)).toBeGreaterThan(MOON_WORLD_RADIUS + 0.35);
    expect(isRidingSlab(feet(3.9, 3.9))).toBe(false);
    // Every old square-corner spot beyond the rim's reach, all four corners.
    for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) expect(isRidingSlab(feet(4.4 * sx, 4.4 * sz))).toBe(false);
  });

  it("points on the disc (centre, mid-dome, just inside the rim in every direction) ride the moon", () => {
    expect(isRidingSlab(feet(0, 0))).toBe(true);
    expect(isRidingSlab(feet(2, -1.5))).toBe(true);
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const r = MOON_WORLD_RADIUS - 0.05;
      expect(isRidingSlab(feet(Math.cos(a) * r, Math.sin(a) * r))).toBe(true);
    }
    // Too far above or below the face never counts.
    expect(isRidingSlab(new THREE.Vector3(0, SLAB_TOP_OFFSET + 3, 0))).toBe(false);
    expect(isRidingSlab(new THREE.Vector3(0, SLAB_TOP_OFFSET - 1, 0))).toBe(false);
  });

  it("every SlabBody collider stays inside the visible moon disc: a round deck, steps strictly inside its rim", async () => {
    for (const url of [SHORT_JOIN, LONG_JOIN]) {
      const colliders = slabColliders(planCity(cityMatrix(url), await linkDna(url)));
      const [deck, ...steps] = colliders;
      expect(deck).toEqual({ kind: "deck", halfHeight: SLAB_TOP_OFFSET, radius: MOON_WORLD_RADIUS, position: [0, 0, 0] });
      expect(steps.length).toBeGreaterThan(40);
      for (const c of steps) {
        if (c.kind !== "step") throw new Error("only the first collider is the deck");
        const [x, , z] = c.position;
        const [hx, hy, hz] = c.half;
        expect(Math.hypot(Math.abs(x) + hx, Math.abs(z) + hz)).toBeLessThan(MOON_WORLD_RADIUS);
        // Each step stands on the deck's top face.
        expect(c.position[1] - hy).toBeCloseTo(SLAB_TOP_OFFSET, 9);
      }
      // A vertical ray at Codex's repro spot hits no collider at all.
      const hit = colliders.some((c) =>
        c.kind === "deck" ? Math.hypot(3.9, 3.9) <= c.radius : Math.abs(3.9 - c.position[0]) <= c.half[0] && Math.abs(3.9 - c.position[2]) <= c.half[2],
      );
      expect(hit).toBe(false);
    }
    // Before Link DNA resolves, only the deck.
    expect(slabColliders(null)).toHaveLength(1);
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

describe("/tv big island, close camera", () => {
  it("the deck is noticeably bigger than the 10.6 × 11.6 deck it replaced", () => {
    const area = (DECK_BOUNDS.x1 - DECK_BOUNDS.x0) * (DECK_BOUNDS.z1 - DECK_BOUNDS.z0);
    expect(area).toBeGreaterThan(10.6 * 11.6 * 1.15);
  });

  it("frames the stage closer than the old 22-unit view", () => {
    expect(TV_VIEW_HEIGHT).toBeGreaterThanOrEqual(18);
    expect(TV_VIEW_HEIGHT).toBeLessThanOrEqual(19.5);
  });

  it("stands every bunting post on the outer grass lip, with no gap behind it a chibi could get wedged in", () => {
    const posts = FURNITURE.slice(2);
    expect(posts).toHaveLength(3);
    for (const [x, z, hx, hz] of posts) {
      expect(onDeck(x, z)).toBe(false);
      // Distance from the post's outer faces to the island rim (whichever rim it backs onto).
      const behind = Math.min(x - hx - ISLAND.x0, ISLAND.x1 - x - hx, z - hz - ISLAND.z0, ISLAND.z1 - z - hz);
      expect(behind).toBeLessThan(0.2);
      // And well clear of the jump pad.
      expect(Math.hypot(x - JUMP_PAD.x, z - JUMP_PAD.z)).toBeGreaterThan(3);
    }
  });
});

describe("/tv loose props", () => {
  it("rest on the open deck (the popcorn tub on the coffee table) and off the slab hop-off lane", () => {
    for (const prop of LOOSE_PROPS) {
      const [x, z] = prop.at;
      expect(onDeck(x, z, 0.6)).toBe(true);
      if (prop.name !== "popcorn tub") expect(clearOfFurniture(x, z, 0.5)).toBe(true);
      // The lane to the jump pad and the back-right hop-off stays clear.
      expect(x > 2.6 && x < DECK_BOUNDS.x1 && z < 1.5).toBe(false);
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

describe("loud bubbles vs the snapped flat QR", () => {
  // 1280 × 720 TV: the card is 0.62 × 720 ≈ 446 px square in the middle (≈ 417…863 × 137…583).
  const W = 1280;
  const H = 720;
  const ndc = (px: number, py: number): [number, number] => [px / (W / 2) - 1, 1 - py / (H / 2)];
  it("hides a bubble over the card or straddling its finder corner", () => {
    expect(overFlatQr(...ndc(640, 360), W, H)).toBe(true);
    expect(overFlatQr(...ndc(500, 250), W, H)).toBe(true); // the top-left finder, as seen live
    expect(overFlatQr(...ndc(400, 150), W, H)).toBe(true); // bubble edge overlaps the card rim
  });
  it("keeps a bubble clear of the card", () => {
    expect(overFlatQr(...ndc(200, 300), W, H)).toBe(false);
    expect(overFlatQr(...ndc(1000, 360), W, H)).toBe(false);
    expect(overFlatQr(...ndc(640, 40), W, H)).toBe(false);
  });
});
