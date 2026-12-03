/**
 * D-26 PR #38 fixes: the Winner's Podium is wide, tiered and climbable (spacing + a real Rapier climb), the set
 * swap never cancels the crowning, and Hot Seat live picks never hand a second seat a spot someone stands on.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { GRAVITY, JUMP_COOLDOWN_MS, JUMP_SPEED, RUN_SPEED } from "../../components/lobby/layout";
import { DECK_TOP, deckLayout, onDeck } from "../Island";
import { assignLiveSpots, AutoRun, markerCenters, toRn, type ScatterTarget, type XZ } from "./choreo";
import { stageCueFor } from "./cue";
import { clearOf, CROWN_RUN_MS, crownPlan, PODIUM, PODIUM_GAP, PODIUM_REACH, podiumSpots, SET_DEFS, setFootprints, SHUTTER } from "./defs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the compat build ships no types reachable from apps/web
type Rapier = any;

const dist = (a: XZ, b: XZ) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const finale = SET_DEFS.finale_awards;
const finaleBuild = finale.build!();
const finaleFp = setFootprints(finale, finaleBuild);
const finaleOpen = (x: number, z: number) => onDeck(x, z, 0.7) && clearOf(finaleFp, x, z, 0.42);
/** Colliders whose centre sits on the podium (drum + stairs): everything within its footprint reach. */
const podiumColliders = finaleBuild.colliders.filter(([x, , z, hx]) => hx > 0.2 && Math.hypot(x - PODIUM.x, z - PODIUM.z) <= PODIUM_REACH);

describe("D-26 Winner's Podium (Codex #2, Hydrogen #8)", () => {
  it("is a wide gold drum, tall, with a flight of ≤ 0.18 steps up from the red carpet", () => {
    expect(PODIUM.r).toBeGreaterThanOrEqual(1.3);
    expect(PODIUM.top - DECK_TOP).toBeGreaterThanOrEqual(0.7);
    const tops = [...new Set(podiumColliders.map(([, y, , , hy]) => +(y + hy).toFixed(4)))].sort((a, b) => a - b);
    expect(tops.at(-1)).toBeCloseTo(PODIUM.top, 4);
    // Every walkable level, from the deck up, is at most one 0.18 rise above the one below.
    const levels = [DECK_TOP, ...tops];
    for (let i = 1; i < levels.length; i++) expect(levels[i]! - levels[i - 1]!).toBeLessThanOrEqual(0.18 + 1e-6);
    expect(levels.length).toBeGreaterThanOrEqual(5);
    // The podium stands on the red carpet, which runs on the planks; well clear of the cloud shutter and the couch.
    const c = finale.floor!.carpet!;
    expect(dist(c.from, [PODIUM.x, PODIUM.z])).toBeLessThan(0.01);
    for (const [x, z] of [c.from, c.to]) expect(onDeck(x, z, 0)).toBe(true);
    expect(onDeck(PODIUM.x, PODIUM.z, PODIUM.r)).toBe(true);
    expect(Math.hypot(PODIUM.x - SHUTTER.x, PODIUM.z - SHUTTER.z)).toBeGreaterThan(5);
  });

  it("tied champions stand ≥ 0.95 apart: three across the top, the rest spill to open deck around it", () => {
    for (let count = 1; count <= 9; count++) {
      const spots = podiumSpots(count, finaleOpen);
      expect(spots).toHaveLength(count);
      for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) expect(dist(spots[i]!.at, spots[j]!.at)).toBeGreaterThanOrEqual(PODIUM_GAP - 1e-9);
      spots.forEach((s, i) => {
        const [r, n] = toRn(s.at[0] - PODIUM.x, s.at[1] - PODIUM.z);
        if (i < 3) {
          // On the top, inside the drum's collider (a capsule's centre is held up), in one screen row.
          expect(s.top).toBeCloseTo(PODIUM.top);
          expect(Math.hypot(r, n)).toBeLessThan(PODIUM.r * 0.75);
        } else {
          expect(s.top).toBeCloseTo(DECK_TOP);
          expect(finaleOpen(s.at[0], s.at[1])).toBe(true);
          expect(Math.hypot(r, n)).toBeGreaterThan(PODIUM_REACH);
        }
      });
    }
    // Two tied champions read side by side across the screen.
    const [a, b] = podiumSpots(2, finaleOpen);
    expect(Math.abs(toRn(...a!.at)[1] - toRn(...b!.at)[1])).toBeLessThan(0.01);
    expect(crownPlan(["zed", "amy", "bo", "cy"], 0, finaleOpen).runs.map((r) => r.top > DECK_TOP + 0.1)).toEqual([true, true, true, false]);
  });

  it("two champions sprinting from (-0.46, 4.50) and (0.49, 4.50) climb onto the podium top (Rapier)", async () => {
    const req = createRequire(createRequire(import.meta.url).resolve("@react-three/rapier"));
    const RAPIER = req("@dimforge/rapier3d-compat") as Rapier;
    await RAPIER.init();
    const world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
    for (const [x, y, z, hx, hy, hz] of [...deckLayout(1).baseColliders, ...finaleBuild.colliders]) {
      world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.7));
    }
    const plan = crownPlan(["zed", "amy"], 0, finaleOpen);
    const ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    const chibis = ([[-0.46, 4.5], [0.49, 4.5]] as const).map(([x, z], i) => {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, DECK_TOP + 0.02, z).lockRotations().setLinearDamping(0.3).setCcdEnabled(true));
      world.createCollider(RAPIER.ColliderDesc.capsule(0.5, 0.42).setTranslation(0, 0.92, 0).setFriction(0.7).setRestitution(0.1), body);
      const run = new AutoRun();
      const { at, top } = plan.runs[i]!;
      run.start(at, 0, CROWN_RUN_MS, { y: () => body.translation().y, top, center: [PODIUM.x, PODIUM.z], reach: PODIUM_REACH + 0.9 });
      return { body, run, at, lastJump: -Infinity, air: 0, arrivedAt: null as number | null };
    });
    const castDown = (b: (typeof chibis)[number]["body"], max: number) => {
      const p = b.translation();
      ray.origin = { x: p.x, y: p.y + 0.2, z: p.z };
      const hit = world.castRay(ray, max, true, undefined, undefined, undefined, b);
      return hit ? hit.timeOfImpact - 0.2 : null;
    };
    const dt = 1 / 60;
    world.timestep = dt;
    for (let f = 0, now = 0; now < CROWN_RUN_MS + 1500; f++, now = f * dt * 1000) {
      for (const c of chibis) {
        const p = c.body.translation();
        const v = c.body.linvel();
        const stick = c.run.step([p.x, p.z], now);
        if (!stick) {
          c.arrivedAt ??= now;
          continue;
        }
        if (stick.stuck && now - c.lastJump >= JUMP_COOLDOWN_MS) {
          // LobbyChibi's jump: a ground jump, plus one double jump in the air.
          const gap = castDown(c.body, 0.45);
          if (gap !== null) c.air = 0;
          if (gap !== null || c.air < 1) {
            if (gap === null) c.air += 1;
            c.lastJump = now;
            c.body.setLinvel({ x: v.x, y: JUMP_SPEED, z: v.z }, true);
          }
        }
        const k = Math.min(1, dt * 9);
        const w = c.body.linvel();
        c.body.setLinvel({ x: w.x + (stick.x * RUN_SPEED - w.x) * k, y: w.y, z: w.z + (stick.z * RUN_SPEED - w.z) * k }, true);
      }
      world.step();
    }
    for (const c of chibis) {
      const p = c.body.translation();
      expect(c.arrivedAt, "arrived before the run timed out").not.toBeNull();
      expect(c.arrivedAt!).toBeLessThan(CROWN_RUN_MS);
      expect(p.y).toBeGreaterThan(PODIUM.top - 0.05);
      expect(p.y).toBeLessThan(PODIUM.top + 0.1);
      expect(Math.hypot(p.x - PODIUM.x, p.z - PODIUM.z)).toBeLessThan(PODIUM.r);
    }
    const [a, b] = chibis.map((c) => c.body.translation());
    // Side by side, not stacked: two capsules (0.84 wide) shoulder to shoulder at most.
    expect(Math.hypot(a!.x - b!.x, a!.z - b!.z)).toBeGreaterThan(0.8);
    world.free();
  });
});

describe("D-26 Hot Seat live-pick spots (Codex #3)", () => {
  const def = SET_DEFS.act3_hot_seat;
  const fp = setFootprints(def, def.build!());
  const open = (x: number, z: number) => onDeck(x, z, 0.7) && clearOf(fp, x, z, 0.42);
  const cue = stageCueFor({
    version: 1,
    scores: {},
    phase: "act3_hot_seat",
    step: "vote",
    prompt: { roundId: "h1", kind: "multiple_choice", title: "?", choices: [0, 1, 2, 3].map((i) => ({ id: `c${i}`, label: `C${i}` })), allowText: false },
  } as unknown as ShowStateSnapshot);
  const centers = markerCenters(cue.markers, { row: def.row, textSpot: def.textSpot });

  it("Zed picks A, then Amy picks A: Amy gets a spot ≥ 0.90 from Zed's, and Zed is not re-dispatched", () => {
    const first = assignLiveSpots(new Map(), { zed: "choice:c0" }, ["zed"], centers, open);
    expect(first.targets.map((t) => t.seat)).toEqual(["zed"]);
    const zed = first.held.get("zed")!.at;
    const second = assignLiveSpots(first.held, { zed: "choice:c0", amy: "choice:c0" }, ["amy"], centers, open);
    expect(second.targets.map((t) => t.seat)).toEqual(["amy"]);
    expect(second.held.get("zed")!.at).toEqual(zed);
    expect(dist(second.held.get("amy")!.at, zed)).toBeGreaterThanOrEqual(0.9);
  });

  it("a seat that switches coasters frees its old spot; everyone stays ≥ 0.90 apart", () => {
    let spots = new Map<string, ScatterTarget>();
    const picks: Record<string, `choice:${string}`> = {};
    const seats = ["amy", "bo", "cy", "dee", "eve", "fay", "gus", "hal"];
    for (const [i, seat] of seats.entries()) {
      picks[seat] = `choice:c${i % 2}`;
      spots = assignLiveSpots(spots, picks, [seat], centers, open).held;
    }
    picks.amy = "choice:c3";
    const sw = assignLiveSpots(spots, picks, ["amy"], centers, open);
    expect(sw.targets.map((t) => t.seat)).toEqual(["amy"]);
    expect(sw.held.get("amy")!.dest).toBe("choice:c3");
    const all = [...sw.held.values()];
    expect(all).toHaveLength(seats.length);
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(dist(all[i]!.at, all[j]!.at)).toBeGreaterThanOrEqual(0.9);
  });
});
