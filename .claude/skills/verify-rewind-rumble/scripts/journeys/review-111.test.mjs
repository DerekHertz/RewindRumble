// #111: the TV reveal's who-picked-what check (`pickerFails`) and the paged write-in parade check (`paradeFails`,
// PR #116 round 2), pinned with the failures they must catch.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-111.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { longWriteIn, paradeFails, pickerFails } from "./feud.mjs";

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

const bubble = (text, seats, extra = {}) => ({ text, seats, more: false, inside: true, clipped: false, facesInside: true, faceClear: true, ...extra });
const answers = ["Nana", "Tita", "Lolo", "Pops", "Mimi", "Abby"].map((w, i) => bubble(longWriteIn(w), [`s${i}`]));
const parade = (over = {}) => ({
  pageCount: 2,
  visits: { 0: { label: "Page 1/2", bubbles: answers.slice(0, 4) }, 1: { label: "Page 2/2", bubbles: answers.slice(4) } },
  ...over,
});

test("the long write-ins are 140 characters and differ only in their last word", () => {
  const [a, b] = [longWriteIn("Nana"), longWriteIn("Tita")];
  assert.equal(a.length, 140);
  assert.equal(b.length, 140);
  assert.equal(a.slice(0, -4), b.slice(0, -4));
});

test("six answers on two visited pages of four, all whole and inside: no failures", () => {
  assert.deepEqual(paradeFails(parade(), 6), []);
});

test("a page never seen, a wrong page count or counter, or five answers at once fails", () => {
  assert.deepEqual(paradeFails(parade({ visits: { 0: parade().visits[0] } }), 6), ["page 2 never came on screen"]);
  assert.deepEqual(paradeFails(parade({ pageCount: 1, visits: { 0: { label: null, bubbles: answers } } }), 6), ["1 pages for 6 answers, at most 4 a page", "page 1 shows 6 answers at once"]);
  assert.deepEqual(paradeFails(parade({ visits: { ...parade().visits, 1: { label: "Page 1/2", bubbles: answers.slice(4) } } }), 6), ['page 2\'s counter reads "Page 1/2"']);
});

test("a clipped answer, a bubble off the panel, a stray face, a face over the text, or a faced +N more fails", () => {
  const page = (b) => parade({ visits: { ...parade().visits, 1: { label: "Page 2/2", bubbles: [b] } } });
  const tail = `"…${longWriteIn("Mimi").slice(-14)}"`;
  assert.deepEqual(paradeFails(page(bubble(longWriteIn("Mimi"), ["s4"], { clipped: true })), 6), [`page 2 ${tail} is cut off`]);
  assert.deepEqual(paradeFails(page(bubble(longWriteIn("Mimi"), ["s4"], { inside: false })), 6), [`page 2 ${tail} sits outside the TV panel`]);
  assert.deepEqual(paradeFails(page(bubble(longWriteIn("Mimi"), ["s4"], { facesInside: false })), 6), [`page 2 ${tail}: a face sits outside its bubble`]);
  assert.deepEqual(paradeFails(page(bubble(longWriteIn("Mimi"), ["s4"], { faceClear: false })), 6), [`page 2 ${tail}: a face covers the answer`]);
  assert.deepEqual(paradeFails(page(bubble("+2 more", ["s9"], { more: true })), 6), ['page 2 "…+2 more": the "+N more" bubble wears a face']);
});
