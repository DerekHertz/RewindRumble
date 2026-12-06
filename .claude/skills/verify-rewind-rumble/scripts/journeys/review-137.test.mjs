// PR #137 gate runs: two `show` checks failed on a branch with no show/physics changes.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-137.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { CONTACT_SKIN, heldArrowVerdict, navigate, riderPlan } from "./show.mjs";
import { actTargets } from "./stage-geometry.mjs";

const still = { x: 0, y: 0 };
const CHIBI_R = 0.42; // layout.ts CHIBI_RADIUS

/** Readings every 100 ms from the run 20261206-082857-bvk7 proof: still 0.4 s, then 0.38 of slide, stick idle. */
const BVK7 = [
  [2, -0.73], [2, -0.73], [2, -0.73], [2, -0.73], [2.03, -0.73], [2.07, -0.72], [2.08, -0.72], [2.08, -0.7], [2.11, -0.66], [2.22, -0.6], [2.32, -0.53],
];
/** A cousin walking into the chibi from behind (the shove direction), `gap` apart along the slide. */
const shoved = (gap, cousinStill = false) =>
  BVK7.map(([x, z], i) => ({
    p: [x, 0.24, z],
    input: [0, 0],
    autoRun: false,
    near: { cousin: cousinStill ? [BVK7[0][0] - gap, 0.24, BVK7[0][1]] : [x - gap, 0.24, z] },
  }));

test("bvk7 replay: the held chibi slid 0.38 with zero stick and no run of its own while a moving cousin touched it: PASS as a shove", () => {
  const v = heldArrowVerdict({ lastMove: still, sentAfter: [still], samples: shoved(0.8), spot: [2.3, -0.6], chibiR: CHIBI_R });
  assert.equal(v.ok, true);
  assert.equal(v.explainedBy, "shoved");
  assert.ok(Math.abs(v.shove - v.drift) < 0.05, `shove ${v.shove} drift ${v.drift}`);
});

test("the same slide stays unexplained with no cousin in contact, or one that is standing still", () => {
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [still], samples: shoved(1.4), spot: null, chibiR: CHIBI_R }).ok, false, "cousin out of reach");
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [still], samples: shoved(0.8, true), spot: null, chibiR: CHIBI_R }).ok, false, "a still cousin shoves nothing");
  const bare = shoved(0.8).map(({ near, ...t }) => t);
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [still], samples: bare, spot: null, chibiR: CHIBI_R }).ok, false, "no neighbour readings");
});

test("a shove never excuses a live finger: north before the reveal, a north packet after it, or a TV stick still fail", () => {
  const north = { x: 0, y: 1 };
  assert.equal(heldArrowVerdict({ lastMove: north, sentAfter: [], samples: shoved(0.8), spot: null, chibiR: CHIBI_R }).ok, false);
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [north], samples: shoved(0.8), spot: null, chibiR: CHIBI_R }).ok, false);
  const stick = shoved(0.8).map((t) => ({ ...t, input: [0, 1] }));
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [], samples: stick, spot: null, chibiR: CHIBI_R }).ok, false);
});

test("contact means capsules touching: a cousin sliding alongside 0.95 apart (two 0.42 capsules span 0.84) never touched, so the slide fails", () => {
  const side = (gap) =>
    [0, 0.1, 0.2, 0.3].map((z) => ({ p: [0, 0.24, z], input: [0, 0], autoRun: false, near: { cousin: [gap, 0.24, z] } }));
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [still], samples: side(0.95), spot: null, chibiR: CHIBI_R }).ok, false, "0.95 apart");
  assert.ok(2 * CHIBI_R + CONTACT_SKIN < 0.9, `contact ${2 * CHIBI_R + CONTACT_SKIN}`);
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [still], samples: side(0.85), spot: null, chibiR: CHIBI_R }).explainedBy, "shoved", "0.85 apart: touching");
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [still], samples: side(0.85), spot: null }).ok, false, "no capsule size: nothing touches");
});

test("a cousin touching the chibi the whole slide but moving under SHOVE_MIN per step shoves nothing", () => {
  // Beside the slide's midpoint, 0.8 off it, so both ends of every step are in contact; it only wobbles 0.01.
  const [x0, z0] = BVK7[0];
  const [x1, z1] = BVK7.at(-1);
  const len = Math.hypot(x1 - x0, z1 - z0);
  const mid = [(x0 + x1) / 2 - (0.8 * (z1 - z0)) / len, (z0 + z1) / 2 + (0.8 * (x1 - x0)) / len];
  const samples = BVK7.map(([x, z], i) => ({ p: [x, 0.24, z], input: [0, 0], autoRun: false, near: { cousin: [mid[0] + (i % 2) * 0.01, 0.24, mid[1]] } }));
  assert.ok(samples.every((t) => Math.hypot(t.p[0] - t.near.cousin[0], t.p[2] - t.near.cousin[2]) < 2 * CHIBI_R + CONTACT_SKIN), "in contact throughout");
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [still], samples, spot: null, chibiR: CHIBI_R }).ok, false);
});

// D-22 rider: the near fin and the rocket body as the TV builds them (rocket.ts ROCKET, defs.ts gantry, StageSet.tsx RocketBody).
const SETTLED = { air: 0, vy: 0 };
const geo = actTargets({
  ledge: { x: 10.7, z: 4.5, top: 1.19, hx: 1, hz: 1 },
  shutter: { x: 11.25, z: 4.05, r: 0.5, top: 1.4 },
  rocket: { x: -4.6, finTop: 1.89, finHalfX: 0.34 },
  finZ0: -1.23,
  finZ1: -0.23,
});
/** Walkable top under (x, z) on the rocket's column: deck, gantry steps, fin, body roof (0.612 half-width collider). */
function floorAt(x, z) {
  if (Math.abs(x + 4.6) < 0.612 && z > -2.512 && z < -1.288) return 5.04;
  if (Math.abs(x + 4.6) < 0.34 && z > -1.23 && z < -0.23) return 1.89;
  if (Math.abs(x + 4.6) < 0.475 && z > -0.05 && z < 0.75) return 1.44;
  if (Math.abs(x + 4.6) < 0.475 && z > 0.8 && z < 1.6) return 0.84;
  return 0.24;
}

/** A fake TV for `navigate`: one chibi on that column at RUN_SPEED 5.4, JUMP_SPEED 10.5, gravity 22, one air jump. */
function fakeGantry(start) {
  const w = { p: [...start], vy: 0, stick: [0, 0], airJumps: 0, lastJump: -1e9, t: 0, jumps: [], peak: start[1] };
  const grounded = () => w.p[1] <= floorAt(w.p[0], w.p[2]) + 1e-6 && w.vy <= 0;
  const tv = { evaluate: async () => ({ positions: { me: [...w.p] }, props: [], air: w.p[1] - floorAt(w.p[0], w.p[2]), vy: w.vy }) };
  const bot = {
    steer: (dx, dz) => (w.stick = [dx, dz]),
    send: (m) => {
      if (m.type === "move") w.stick = [0, 0];
      if (m.type !== "jump" || w.t - w.lastJump < 380) return;
      const g = grounded();
      if (!g && w.airJumps >= 1) return;
      w.airJumps = g ? 0 : w.airJumps + 1;
      w.vy = 10.5;
      w.lastJump = w.t;
      w.jumps.push({ at: [...w.p], grounded: g });
    },
  };
  const wait = async (ms) => {
    for (let k = 0; k < ms / 10; k++) {
      w.t += 10;
      const dt = 0.01;
      const l = Math.hypot(...w.stick);
      const nx = l ? w.p[0] + (w.stick[0] / l) * 5.4 * dt : w.p[0];
      const nz = l ? w.p[2] + (w.stick[1] / l) * 5.4 * dt : w.p[2];
      if (floorAt(nx, nz) <= w.p[1] + 1e-6) (w.p[0] = nx), (w.p[2] = nz); // a riser taller than the feet is a wall
      w.vy -= 22 * dt;
      w.p[1] += w.vy * dt;
      const f = floorAt(w.p[0], w.p[2]);
      if (w.p[1] <= f) (w.p[1] = f), (w.vy = 0);
      w.peak = Math.max(w.peak, w.p[1]);
    }
  };
  return { w, tv, bot, wait };
}

test("D-22 rider (run 20261206-084105-lb4j): hops only from the ground below the fin, so it boards the fin instead of the 5.04 body roof", async () => {
  const f = fakeGantry([-4.6, 0.24, 2.6]);
  const r = await navigate(f.tv, f.bot, "me", { ...riderPlan(geo), iters: 400, wait: f.wait });
  assert.ok(geo.onFin(r.p, r.world), `ended at ${r.p.map((v) => v.toFixed(2))} (peak ${f.w.peak.toFixed(2)})`);
  assert.ok(f.w.jumps.length >= 1, "it hopped up the gantry");
  assert.ok(f.w.jumps.every((j) => j.grounded && j.at[1] < geo.fin.top - 0.25), JSON.stringify(f.w.jumps));
});

test("D-22 rider: standing on the fin off-centre and wedged (stall escape), it never hops off it", async () => {
  const f = fakeGantry([-4.6, 1.89, -0.3]);
  f.bot.steer = () => {}; // wedged: the stick never moves it, so the walker's stall escape fires
  const r = await navigate(f.tv, f.bot, "me", { ...riderPlan(geo), iters: 120, wait: f.wait });
  assert.deepEqual(f.w.jumps, []);
  assert.ok(geo.onFin(r.p, r.world));
});

test("D-22 check: a rider mid-hop above the fin is not standing on it (TV ridingRocket: feet under finTop + 0.6)", () => {
  assert.equal(geo.onFin([-4.6, 1.89, -0.73], SETTLED), true);
  assert.equal(geo.onFin([-4.6, 3.0, -0.73], SETTLED), false);
  assert.equal(geo.onFin([-4.62, 5.04, -1.38], SETTLED), false, "the lb4j rider on the body roof");
});

test("D-22 check: an airborne or falling rider over the fin is not standing on it, in onFin and riderPlan.done (AutoRun arrival: air <= 0.12, |vy| <= 0.8)", () => {
  const done = riderPlan(geo).done;
  const p = [-4.6, 2.2, -0.73];
  for (const [ws, why] of [[{ air: 0.31, vy: -3 }, "falling onto it"], [{ air: 0.31, vy: 0 }, "hanging at a hop's peak"], [{ air: 0, vy: 3 }, "taking off"], [{ air: 0.2, vy: -0.5 }, "airborne, slow"], [undefined, "no footing read"], [{ air: null, vy: null }, "TV gave no footing"]]) {
    assert.equal(geo.onFin(p, ws), false, why);
    assert.equal(done(p, ws), false, why);
  }
  assert.equal(geo.onFin([-4.6, 1.95, -0.73], { air: 0.06, vy: -0.3 }), true, "settling on it");
  assert.equal(done([-4.6, 1.95, -0.73], { air: 0.06, vy: -0.3 }), true);
});

test("D-22 rider hops only with a ground read: in mid-air, or with no air read at all, it holds the hop", () => {
  const { mayHop } = riderPlan(geo);
  const low = [-4.6, 1.0, 1.0];
  assert.equal(mayHop(low, { air: 0 }), true, "on a gantry step");
  assert.equal(mayHop(low, { air: 0.3 }), false, "mid-air");
  assert.equal(mayHop(low, { air: null }), false, "no air read");
  assert.equal(mayHop([-4.6, 1.89, -0.73], { air: 0 }), false, "on the fin");
});
