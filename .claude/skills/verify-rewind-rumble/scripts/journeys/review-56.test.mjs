// PR #56 review 1, finding 3: the Act 5 held-arrow check passed a chibi that moved with no input and no auto-run.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-56.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { heldArrowVerdict } from "./show.mjs";

const north = { x: 0, y: 1 };
const still = { x: 0, y: 0 };
/** TV readings every 100 ms along a straight line from `from` to `to` (island x, z), stick input and auto-run fixed. */
function walk(from, to, { autoRun, input = [0, 0], n = 8 }) {
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return { p: [from[0] + (to[0] - from[0]) * t, 0.5, from[1] + (to[1] - from[1]) * t], input, autoRun: typeof autoRun === "function" ? autoRun(i) : autoRun };
  });
}

test("reviewer replay: north → reveal → zero packets, zero TV stick, autoRun=false, the chibi moves 1 unit: FAIL", () => {
  const v = heldArrowVerdict({ lastMove: still, sentAfter: [still, still], samples: walk([2, 3], [3, 3], { autoRun: false }), spot: [5, 3] });
  assert.equal(v.ok, false);
  // Even moving TOWARD a scatter spot is not explained when no scatter run is active.
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [], samples: walk([2, 3], [3, 3], { autoRun: false }), spot: [3, 3] }).ok, false);
});

test("the original 0.32 drift (run 20261203-211841-73ta) is the D-22 scatter run: zero stick, autoRun=true, 0.09 farther from its spot: PASS", () => {
  // Wedged in the crowd, the run sidesteps: 0.32 of motion that ends 0.09 farther from the spot.
  const v = heldArrowVerdict({ lastMove: still, sentAfter: [still], samples: walk([0, 0], [0.0428, 0.3171], { autoRun: true }), spot: [-1, 0] });
  assert.equal(v.ok, true);
  assert.equal(v.explainedBy, "scatter run");
  assert.ok(Math.abs(v.drift - 0.32) < 1e-3, `drift ${v.drift}`);
  assert.ok(Math.abs(v.toSpot[1] - v.toSpot[0] - 0.09) < 1e-3, `toSpot ${v.toSpot}`);
  // The same 0.32 with the run already over is unexplained.
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [still], samples: walk([0, 0], [0.0428, 0.3171], { autoRun: false }), spot: [-1, 0] }).ok, false);
});

test("a chibi standing still with no run passes, explained as still", () => {
  const v = heldArrowVerdict({ lastMove: still, sentAfter: [still], samples: walk([1, 1], [1.01, 1], { autoRun: false }), spot: null });
  assert.equal(v.ok, true);
  assert.equal(v.explainedBy, "still");
});

test("the run arrives mid-window, then the chibi keeps going 1 unit with no run: FAIL", () => {
  const arrive = walk([0, 0], [0.3, 0], { autoRun: (i) => i < 3, n: 4 });
  const after = walk([0.3, 0], [1.3, 0], { autoRun: false, n: 6 }).slice(1);
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [], samples: [...arrive, ...after], spot: [0.3, 0] }).ok, false);
  // The same arrival followed by a short settle (a few cm) passes.
  const settle = walk([0.3, 0], [0.33, 0], { autoRun: false, n: 6 }).slice(1);
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [], samples: [...arrive, ...settle], spot: [0.3, 0] }).ok, true);
});

test("still rejects a dead arrow before the reveal, north packets after it, and a non-zero TV stick", () => {
  const run = walk([0, 0], [0, 0.32], { autoRun: true });
  assert.equal(heldArrowVerdict({ lastMove: north, sentAfter: [], samples: run, spot: [0, 1] }).ok, false, "last move before the reveal is north");
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [still, north], samples: run, spot: [0, 1] }).ok, false, "north packets after the reveal");
  const pushed = walk([0, 0], [0, 0.32], { autoRun: true, input: [0, 1] });
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [], samples: pushed, spot: [0, 1] }).ok, false, "the TV applies a stick");
  assert.equal(heldArrowVerdict({ lastMove: still, sentAfter: [], samples: [], spot: null }).ok, false, "no TV readings");
});
