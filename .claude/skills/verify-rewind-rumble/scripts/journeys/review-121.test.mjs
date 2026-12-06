// #121: the two walker flakes that blocked PR #137's gates, each pinned with the layout from its failing run.
// (1) lobby: the east-lip lane picker treated every body as a point and looked only before the walk, so a lane with a
//     beach ball's edge in it, or a bystander Kai shoved to the brink on the way, read as clear.
// (2) show D-22 Finale: the shutter presser ran for the lip at the pad's own z straight into a crowd chibi planted at
//     the brink, and after the first press a bot bounced off the cloud was steered flat from the deck (no hop) for a
//     fixed loop, so the second press never came.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-121.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { LIP_LANES } from "./lobby.mjs";
import { navigate } from "./show.mjs";
import { clearLanes, inShutterZone, LipRun, secondPressDeadline, SHUTTER_COOLDOWN_MS, Walker, worldBodies } from "./walker.mjs";

const CHIBI_R = 0.42; // layout.ts CHIBI_RADIUS
const BALL_R = 0.68; // props.ts beach ball

// --- lobby: east-lip lanes -----------------------------------------------------------------------------------

test("lobby lanes: a beach ball's footprint blocks the lane its centre is 1.0 from (the #121 repro)", () => {
  const ball = { p: [5, 0.92, -1.3], r: BALL_R };
  const lanes = clearLanes({ bodies: [ball], lanes: LIP_LANES, self: CHIBI_R }).map((l) => l.z);
  assert.ok(!lanes.includes(-2.3), "Kai's capsule (0.42) + the ball (0.68) overlap at 1.0 apart");
  assert.ok(!lanes.includes(-1.3));
  assert.deepEqual(lanes, [-3.2]);
  // The same centre as a chibi (0.42 + 0.42 < 1.0) leaves -2.3 clear: the footprint, not the centre, decides.
  assert.deepEqual(clearLanes({ bodies: [{ p: ball.p, r: CHIBI_R }], lanes: LIP_LANES, self: CHIBI_R }).map((l) => l.z), [-2.3, -3.2]);
});

test("lobby lanes: toys get their own footprint from __rrLobby.props order; the walker itself is never a body", () => {
  const bodies = worldBodies({ positions: { kai: [4.6, 0.24, -2.3], lou: [0, 0.24, 0] }, props: [[4.9, 0.22, -3.2], null], selfId: "kai", chibiR: CHIBI_R, propRadii: [0.78, 0.68] });
  assert.deepEqual(bodies.map((b) => [b.kind, b.r]), [["chibi", CHIBI_R], ["toy", 0.78]]);
  // The cushion (0.78 across) at -3.2 also reaches -2.3, 0.9 away; a chibi there would not.
  assert.deepEqual(clearLanes({ bodies, lanes: LIP_LANES, self: CHIBI_R }).map((l) => l.z), [-1.3]);
});

test("lobby lanes: a bystander shoved into the lane on the way blocks it when Kai arrives (the r81x gate run)", () => {
  // Gate run 20261205-224004-r81x: lane -2.3 was clear at the pick (Lou at 3.8, -0.3); Kai's walk to the run-up spot
  // brushed Lou, who planted at the brink ahead of Kai, and the run east timed out at x 4.7.
  const lou = { p: [5.15, 0.24, -2.35], r: CHIBI_R };
  assert.deepEqual(clearLanes({ bodies: [{ p: [3.8, 0.24, -0.3], r: CHIBI_R }], lanes: [-2.3], self: CHIBI_R }).map((l) => l.z), [-2.3]);
  assert.deepEqual(clearLanes({ bodies: [lou], lanes: [-2.3], self: CHIBI_R, x0: 4.7 }), [], "re-checked from where Kai stands");
});

test("lobby lanes: lanes Kai can reach without walking through anyone come first", () => {
  const lou = { p: [3.0, 0.24, -2.0], r: CHIBI_R };
  const lanes = clearLanes({ bodies: [lou], lanes: LIP_LANES, self: CHIBI_R, from: [2.2, 0.24, -0.5] });
  assert.deepEqual(lanes.map((l) => [l.z, l.approach.length]), [[-1.3, 0], [-2.3, 1], [-3.2, 1]]);
});

// --- show D-22 Finale: shutter pad -----------------------------------------------------------------------------

const SHUTTER = { x: 11.25, z: 4.05, r: 0.6, top: 1.75 };
const CLOUD = { x: 10.7, z: 4.5, top: 1.19, hx: 1.85, hz: 1.4 };
const ZONE = { shutter: SHUTTER, cloudTop: CLOUD.top };
const FINALE_LANES = [4.05, 4.6, 3.5, 5.15];
const newRun = () => new LipRun({ lanes: FINALE_LANES, target: [SHUTTER.x, SHUTTER.z], self: CHIBI_R });

test("Finale run-up: a crowd chibi planted at the lip in the pad's lane sends the presser down another lane", () => {
  const run = newRun();
  const braced = { p: [5.1, 0.24, 4.1], r: CHIBI_R };
  // The v2mb gate run: the presser came from (1.97, 3.32) and stalled at (4.8, 4.35) for its whole budget.
  const g = run.goal([1.97, 0.24, 3.32], [braced]);
  assert.equal(run.lane, 5.15);
  assert.deepEqual(g, [4.0, 5.15]);
  assert.deepEqual(run.goal([4.2, 0.24, 5.0], [braced]), [SHUTTER.x, 5.15], "aligned: run east along the lane");
  assert.deepEqual(run.goal([6.5, 1.4, 5.0], [braced]), [SHUTTER.x, SHUTTER.z], "past the lip: steer for the pad");
  // Stalled anyway (something the walker can't see): another lane next, the one that failed last.
  run.stalled();
  run.goal([4.2, 0.24, 5.0], []);
  assert.equal(run.lane, 4.05);
});

test("Finale run-up: a presser bounced off the cloud back onto the deck runs up and hops on again", () => {
  const run = newRun();
  let p = [3, 0.24, 1];
  let hopped = false;
  for (let i = 0; i < 200 && !inShutterZone(p, ZONE); i++) {
    const [tx, tz] = run.goal(p, []);
    const l = Math.hypot(tx - p[0], tz - p[2]) || 1;
    const s = Math.min(0.25, l);
    p = [p[0] + ((tx - p[0]) / l) * s, p[1], p[2] + ((tz - p[2]) / l) * s];
    if (p[1] < 0.6 && p[0] > 5.3) p = [p[0], -5, p[2]]; // ran off the lip without a jump: falls
    if (p[1] < -1) break;
    if (run.jump(p)) {
      hopped = true;
      p = [8.4, CLOUD.top, p[2]]; // the hop lands on the cloud's west edge
    }
  }
  assert.ok(hopped, "it jumps at the lip");
  assert.ok(inShutterZone(p, ZONE), `reached the pad zone, ended at ${p}`);
});

test("Finale hold: standing still on the pad is the goal, never a stall (no sidestep or hop off it)", () => {
  const on = [11.3, 1.75, 4.05];
  assert.ok(inShutterZone(on, ZONE, 0.25));
  let stalls = 0;
  const w = new Walker({ onStall: () => stalls++ });
  for (let i = 0; i < 200; i++) assert.deepEqual(w.step(on, {}, "me", [SHUTTER.x, SHUTTER.z], { hold: true }), { move: null, jump: false });
  assert.equal(stalls, 0);
  // Without the hold a walker standing still 26 steps calls it a stall and sidesteps + hops: off the pad.
  const free = new Walker({ onStall: () => stalls++ });
  let hop = false;
  for (let i = 0; i < 40; i++) hop = free.step(on, {}, "me", [SHUTTER.x, SHUTTER.z]).jump || hop;
  assert.equal(stalls, 1);
  assert.ok(hop);
});

test("inShutterZone mirrors the TV's rule: pad radius + 0.35 across, feet between crown − 0.3 and button top + 0.3", () => {
  assert.ok(inShutterZone([11.25 + 0.9, 1.3, 4.05], ZONE));
  assert.ok(!inShutterZone([11.25 + 1.0, 1.3, 4.05], ZONE));
  assert.ok(!inShutterZone([11.25, 0.24, 4.05], ZONE), "under the cloud");
  assert.ok(!inShutterZone([11.25, 2.2, 4.05], ZONE), "mid-bounce above it");
  assert.ok(!inShutterZone([11.25 + 0.9, 1.3, 4.05], ZONE, 0.25), "the hold zone sits inside the TV's");
});

/**
 * A fake TV for `navigate`: the bot's chibi on a strip of deck, a gap and the cloud, and the TV's shutter rule on a
 * fake clock (one press per SHUTTER_COOLDOWN_MS of scene time). `wait` advances the clock and moves the chibi.
 */
function fakeFinale({ start, firstAt }) {
  const w = { t: firstAt, p: [...start], stick: [0, 0], count: 1, photoAt: firstAt, falls: 0 };
  const tv = { evaluate: async () => ({ positions: { me: [...w.p] }, props: [] }) };
  const bot = {
    steer: (dx, dz) => (w.stick = [dx, dz]),
    send: (m) => {
      if (m.type === "move") w.stick = [0, 0];
      if (m.type === "jump" && w.p[1] < 0.6 && w.p[0] > 4.9) w.p = [8.4, CLOUD.top, w.p[2]];
    },
  };
  const wait = async (ms) => {
    w.t += ms;
    const l = Math.hypot(...w.stick);
    if (l > 0) w.p = [w.p[0] + (w.stick[0] / l) * 0.25, w.p[1], w.p[2] + (w.stick[1] / l) * 0.25];
    if (w.p[1] < 0.6 && w.p[0] > 5.3) (w.p = [2, 0.24, 1]), w.falls++; // off the lip: POOF! back on the deck
    if (w.p[1] > 1 && Math.abs(w.p[0] - CLOUD.x) > CLOUD.hx + 0.3) (w.p = [2, 0.24, 1]), w.falls++;
    if (w.t - w.photoAt > SHUTTER_COOLDOWN_MS && inShutterZone(w.p, ZONE)) (w.photoAt = w.t), w.count++;
  };
  return { w, tv, bot, wait, now: () => w.t };
}

test("second press: a presser flung off the cloud after the first press walks back, hops on and waits out the cooldown", async () => {
  const firstAt = 1_000_000;
  // The oq4b gate run: count 1 after the first press, then nothing for the whole hold loop (the presser was off the cloud).
  const f = fakeFinale({ start: [2.5, 0.24, 2.5], firstAt });
  const run = newRun();
  const r = await navigate(f.tv, f.bot, "me", {
    goal: (p) => run.goal(p, []),
    jump: (p) => run.jump(p),
    hold: (p) => inShutterZone(p, ZONE, 0.25),
    onStall: () => run.stalled(),
    done: async () => f.w.count !== 1,
    iters: Infinity,
    deadline: secondPressDeadline(firstAt),
    now: f.now,
    wait: f.wait,
  });
  assert.equal(f.w.count, 2, `pressed again (ended at ${r.p}, t+${f.w.t - firstAt} ms)`);
  assert.ok(f.w.photoAt - firstAt > SHUTTER_COOLDOWN_MS, "the second press came only after the full cooldown");
  assert.equal(f.w.falls, 0);
});

test("second press: a presser that can't get back waits until the deadline (cooldown + slack), never less", async () => {
  const firstAt = 0;
  const f = fakeFinale({ start: [2.5, 0.24, 2.5], firstAt });
  f.bot.send = () => {}; // its jumps never land: it can't reach the cloud
  const r = await navigate(f.tv, f.bot, "me", { goal: () => [2.5, 2.5], done: async () => f.w.count !== 1, iters: Infinity, deadline: secondPressDeadline(firstAt), now: f.now, wait: f.wait });
  assert.equal(f.w.count, 1);
  assert.ok(f.w.t >= firstAt + SHUTTER_COOLDOWN_MS + 10_000, `gave up at t+${f.w.t} ms`);
  assert.ok(r.i > 0);
});
