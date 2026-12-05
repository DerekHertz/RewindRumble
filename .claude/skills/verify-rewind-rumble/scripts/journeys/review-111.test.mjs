// #111: the TV reveal's who-picked-what check (`pickerFails`), pinned with the failures it must catch.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-111.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { pickerFails } from "./feud.mjs";

const group = (forId, seats, extra = {}) => ({ for: forId, seats, faces: seats.length, more: 0, onScreen: true, ...extra });
const expected = { sam: "c1", rose: "c2" };

test("each seat once, beside its own pick, inside the panel: no failures", () => {
  assert.deepEqual(pickerFails([group("c1", ["sam"]), group("c2", ["rose"])], expected), []);
});

test("a missing picker fails", () => {
  assert.deepEqual(pickerFails([group("c1", ["sam"])], expected), ["rose shows 0 times"]);
});

test("a picker beside the wrong option, or twice, fails", () => {
  assert.deepEqual(pickerFails([group("c1", ["sam", "rose"])], expected), ["rose sits beside c1, not c2"]);
  assert.deepEqual(pickerFails([group("c1", ["sam"]), group("c2", ["rose", "sam"])], expected), ["sam shows 2 times"]);
});

test("a face outside the panel, a +N that doesn't add up, or a stranger fails", () => {
  assert.deepEqual(pickerFails([group("c1", ["sam"], { onScreen: false }), group("c2", ["rose"])], expected), ["c1: a face sits outside the TV panel"]);
  assert.deepEqual(pickerFails([group("c1", ["sam"]), group("c2", ["rose"], { faces: 0 })], expected), ["c2: 0 faces + 0 ≠ 1 pickers"]);
  assert.deepEqual(pickerFails([group("c1", ["sam"]), group("c2", ["rose", "ghost"], { faces: 2 })], expected), ["ghost shows but never picked"]);
});
