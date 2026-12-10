// DER-127: the show journey's D-26 Hot Seat run verdict (`hotSeatRunVerdict`), pinned with the runs it must fail:
// the merge-gate failure (a crowd voting at the same instant shoved the chibi away until its auto-run timed out),
// a wrong pad, a second target, a chibi that never moved or ran the wrong way, and a crowd that was not held.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-der127.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { hotSeatRunVerdict } from "./show.mjs";

// Slot 21 of choice c0's pad on the 28-player deck, where the Full phone's chibi was sent in every gate run.
const TARGET = [-6.8964124369123985, 3.3990622971637343];
/** A clean solo run: target handed out 80 ms after the tap, the chibi ran 2.1 units and stands 0.3 from its spot. */
const solo = { lagMs: 80, targetOnTapped: true, from: [-6.815, 5.819], to: [-6.95, 3.69], target: TARGET, retargets: [], crowdPicks: 0, voting: true };

test("a solo run toward its own pad's spot passes", () => {
  const v = hotSeatRunVerdict(solo);
  assert.deepEqual(v.fails, []);
  assert.ok(v.endGap < v.startGap && v.displacement >= 0.25);
});

test("the merge-gate failure (PR #175 run 3): shoved away by the crowd, auto-run timed out, still fails", () => {
  // `from`/`to` straight from evidence/615a2733-20261210T202218/20261210-123330-utot/show/proof.json; the crowd
  // voted with the phones, so all 26 bots' picks were live.
  const gate = { ...solo, lagMs: 74, from: [-6.814882755279541, 5.8189263343811035], to: [-6.4714789390563965, 6.760732650756836], crowdPicks: 26 };
  const v = hotSeatRunVerdict(gate);
  assert.ok(v.endGap > v.startGap);
  assert.deepEqual(v.fails, ["other seats' picks were live during the run (the crowd was not held)", "the chibi ended no nearer its spot"]);
  // The same shove with the crowd held is still a failure: the verdict judges the chibi, not the gate.
  assert.deepEqual(hotSeatRunVerdict({ ...gate, crowdPicks: 0 }).fails, ["the chibi ended no nearer its spot"]);
});

test("a chibi that runs away from its spot fails", () => {
  const away = hotSeatRunVerdict({ ...solo, to: [-6.6, 7.2] });
  assert.ok(away.displacement >= 0.25);
  assert.deepEqual(away.fails, ["the chibi ended no nearer its spot"]);
});

test("a chibi that never moves fails, even standing near its spot", () => {
  const near = [TARGET[0] + 0.1, TARGET[1] + 0.1];
  assert.ok(hotSeatRunVerdict({ ...solo, from: near, to: near }).fails.includes("the chibi moved less than 0.25"));
  assert.ok(hotSeatRunVerdict({ ...solo, to: null }).fails.includes("the chibi moved less than 0.25"));
});

test("a wrong pad, a late or missing target, a re-target or a closed vote each fail", () => {
  assert.deepEqual(hotSeatRunVerdict({ ...solo, targetOnTapped: false }).fails, ["the target is not a landing spot of the tapped choice's own pad"]);
  assert.deepEqual(hotSeatRunVerdict({ ...solo, lagMs: null }).fails, ["no live-pick target within 4 s of the tap"]);
  assert.deepEqual(hotSeatRunVerdict({ ...solo, lagMs: 4_000 }).fails, ["no live-pick target within 4 s of the tap"]);
  assert.deepEqual(hotSeatRunVerdict({ ...solo, retargets: [{ ms: 900, to: [-8.24, 4.74] }] }).fails, ["the director re-targeted the seat"]);
  assert.deepEqual(hotSeatRunVerdict({ ...solo, voting: false }).fails, ["the vote was no longer open"]);
});

test("no target at all fails the distance condition instead of passing on nulls", () => {
  const v = hotSeatRunVerdict({ ...solo, lagMs: null, targetOnTapped: false, target: null });
  assert.equal(v.startGap, null);
  assert.ok(v.fails.includes("the chibi ended no nearer its spot"));
});
