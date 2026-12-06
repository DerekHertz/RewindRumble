// #117 / PR #118: the lobby journey's 👑 QR Moon Monarch check and the hops around it. "On the slab" is the TV's own
// decision (the crown's `data-slab-riders`, current with the scene's `__rrLobby.slab`), read in ONE evaluate per sample.
// The fake TV below runs the journey's real in-page sampler against one frame per evaluate, so a verdict can never
// stitch two frames together. Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-117.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { hopOutcome, LIP_LANES, monarchVerdict, sampleSlab, settled, steadyVerdict } from "./lobby.mjs";
import { clearLanes as pickLanes } from "./walker.mjs";

/** #121: the walker's lane picker with every body a chibi (radius 0.42). */
const clearLanes = ({ others }) => pickLanes({ bodies: others.map((p) => ({ p, r: 0.42 })), lanes: LIP_LANES, self: 0.42 });

const names = { lou: "Lobby Lou mx1", kai: "Lobby Kai mx1" };
const STILL = { air: 0.02, vel: [0, 0.05, 0] };
const KAI_ABOARD = [7.09, 4.41, -9.92]; // Kai's real landing in the #117 gate run
const LOU_ABOARD = [6.2, 4.6, -10.4];
const LOU_ON_DECK = [3.5, 1.1, -3.1];

/** One TV frame: the crown element, the scene's latest rider decision and Kai's body. */
function frame({ crowned = null, riders = [], judged = riders, positions = {}, kai = { p: KAI_ABOARD, ...STILL }, falls = 0 }) {
  const text = crowned ? `👑 QR Moon Monarch: ${names[crowned]}` : "👑 QR Moon Monarch — jump on the QR!";
  const attrs = { "data-monarch": crowned ?? "", "data-slab-riders": riders.join(" ") };
  return {
    el: { textContent: text, getAttribute: (k) => attrs[k] ?? null },
    hook: {
      positions: { kai: kai.p, ...positions },
      slab: { riders: judged, positions: { kai: kai.p, ...positions } },
      inspect: (id) => (id === "kai" ? { air: kai.air, vel: kai.vel } : null),
      falls: Array.from({ length: falls }, () => ({ id: "kai" })),
    },
  };
}

/** A /tv page whose every `evaluate` (and every crown `innerText()`) reads the next frame; the last one repeats. */
function fakeTv(frames) {
  let i = 0;
  const next = () => frames[Math.min(i++, frames.length - 1)];
  return {
    reads: () => i,
    evaluate(fn, arg) {
      const f = next();
      globalThis.document = { querySelector: (sel) => (sel === '[data-testid="tv-monarch"]' ? f.el : null) };
      globalThis.window = { __rrLobby: f.hook };
      try {
        return Promise.resolve(fn(arg));
      } finally {
        delete globalThis.document;
        delete globalThis.window;
      }
    },
    getByTestId: () => ({ innerText: async () => next().el.textContent }),
  };
}

const judge = (s) => monarchVerdict(s, { names, newcomerId: "kai" });
const verdictOf = async (f) => judge(await sampleSlab(fakeTv([f]), "kai"));
const outcomeOf = async (f) => hopOutcome(await sampleSlab(fakeTv([f]), "kai"), "kai");
const steady = (frames) => steadyVerdict(() => sampleSlab(fakeTv.current, "kai"), judge, { timeout: 400, interval: 5 });

test("Kai alone on the slab and crowned: pass", async () => {
  assert.equal((await verdictOf(frame({ crowned: "kai", riders: ["kai"] }))).ok, true);
});

test("#117: Lou, aboard first, keeps the crown while Kai rides too: pass", async () => {
  const v = await verdictOf(frame({ crowned: "lou", riders: ["kai", "lou"], positions: { lou: LOU_ABOARD } }));
  assert.equal(v.ok, true);
  assert.deepEqual(v.riders, ["Lobby Kai mx1", "Lobby Lou mx1"]);
});

test("the crown names Lou, whom the TV does not count aboard: fail", async () => {
  assert.equal((await verdictOf(frame({ crowned: "lou", riders: ["kai"], positions: { lou: LOU_ON_DECK } }))).ok, false);
});

test("Kai is not a rider by the TV's rule, even with Lou aboard and crowned: fail", async () => {
  assert.equal((await verdictOf(frame({ crowned: "lou", riders: ["lou"], positions: { lou: LOU_ABOARD } }))).ok, false);
});

test("nobody crowned while Kai rides: fail", async () => {
  assert.equal((await verdictOf(frame({ riders: ["kai"] }))).ok, false);
});

test("the crown's name is not the member it says it crowned (data-monarch): fail", async () => {
  const f = frame({ crowned: "kai", riders: ["kai", "lou"], positions: { lou: LOU_ABOARD } });
  f.el.getAttribute = (k) => ({ "data-monarch": "lou", "data-slab-riders": "kai lou" })[k];
  assert.equal((await verdictOf(f)).ok, false);
});

test("a crown render behind the scene's latest rider decision is not judged yet", async () => {
  assert.equal((await verdictOf(frame({ crowned: "kai", riders: ["kai"], judged: ["kai", "lou"], positions: { lou: LOU_ABOARD } }))).ok, false);
});

// PR #118 recheck: the verifier's own `onSlab` ignored the slab's live bob (±0.14). At bob +0.14 the TV counts
// [8.317, 5.663, -11.886] aboard and not [8.144, 2.988, -12.210]; the old verifier judged both the other way round
// (stopping the re-hop loop on a TV-rejected spot). The TV's decision, sampled with the crown, is now the verdict.
test("bob +0.14, TV counts Kai aboard at [8.317, 5.663, -11.886]: the hop is aboard and the crown check passes", async () => {
  const f = frame({ crowned: "kai", riders: ["kai"], kai: { p: [8.317, 5.663, -11.886], ...STILL } });
  assert.equal(await outcomeOf(f), "aboard");
  assert.equal((await verdictOf(f)).ok, true);
});

test("bob +0.14, TV rejects Kai at [8.144, 2.988, -12.210]: the hop is a miss (re-hop) and the crown check fails", async () => {
  const f = frame({ riders: [], kai: { p: [8.144, 2.988, -12.21], ...STILL } });
  assert.equal(await outcomeOf(f), "missed");
  assert.equal((await verdictOf(f)).ok, false);
});

test("a hop is undecided while Kai is airborne, or before the TV has judged the spot he stopped at", async () => {
  assert.equal(await outcomeOf(frame({ riders: [], kai: { p: [6, 6, -8], air: 2.5, vel: [1, -4, -1] } })), null);
  const stale = frame({ riders: [], kai: { p: [3.5, 1.1, -3.1], ...STILL } });
  stale.hook.slab.positions = { kai: [4.05, 1.2, -4.05] }; // judged a beat earlier, elsewhere
  assert.equal(await outcomeOf(stale), null);
  // A rider the scene counts but the crown has not rendered yet is not "aboard" yet either.
  assert.equal(await outcomeOf(frame({ riders: [], judged: ["kai"] })), null);
});

test("settled: grounded and not going anywhere (a slab rider bobs at ≤ 0.16 u/s)", () => {
  assert.equal(settled({ air: 0.02, vel: [0, 0.15, 0] }), true);
  assert.equal(settled({ air: 0.6, vel: [0, 0, 0] }), false);
  assert.equal(settled({ air: 0.02, vel: [2, 0, 0] }), false);
  assert.equal(settled(null), false);
});

// PR #118 stability review: snapshot 1 crowns off-slab Lou; in snapshot 2 Lou is inside the rim and the crown is
// empty. Each frame fails on its own; the old polling read the crown from one frame and positions from the next.
test("two failing frames never combine into a pass: crowned-but-off-slab Lou, then aboard-but-uncrowned Lou", async () => {
  const offSlabCrowned = frame({ crowned: "lou", riders: ["kai"], positions: { lou: LOU_ON_DECK } });
  const aboardUncrowned = frame({ riders: ["kai", "lou"], positions: { lou: LOU_ABOARD } });
  const frames = Array.from({ length: 200 }, (_, i) => (i % 2 ? aboardUncrowned : offSlabCrowned));
  fakeTv.current = fakeTv(frames);
  const v = await steady();
  assert.equal(v.ok, false);
  assert.ok(fakeTv.current.reads() > 2, "polled more than once");
});

test("steadyVerdict passes on two agreeing samples, and not on one passing sample between failures", async () => {
  const good = frame({ crowned: "kai", riders: ["kai"] });
  const bad = frame({ riders: ["kai"] });
  fakeTv.current = fakeTv([bad, good, good]);
  assert.equal((await steady()).ok, true);
  fakeTv.current = fakeTv(Array.from({ length: 200 }, (_, i) => (i % 2 ? good : bad)));
  assert.equal((await steady()).ok, false);
});

test("east lip: a lane another chibi or toy stands in is skipped; nothing near the lip leaves every lane clear", () => {
  assert.deepEqual(clearLanes({ others: [] }).map((l) => l.z), LIP_LANES);
  assert.deepEqual(clearLanes({ others: [[-3, 1.1, 4], [1, 1.1, -2.3]] }).map((l) => l.z), LIP_LANES); // far west of the lip
  const lou = [5.0, 1.1, -2.3]; // planted at the brink in the default lane
  assert.deepEqual(clearLanes({ others: [lou] }).map((l) => l.z), [-1.3, -3.2]);
  assert.deepEqual(clearLanes({ others: [lou, [5.2, 0.4, -3.0], [4.8, 1.1, -1.3]] }), []);
});
