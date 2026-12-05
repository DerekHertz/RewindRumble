// #111: the TV reveal's who-picked-what check (`pickerFails`) and the option C write-in parade check (`paradeFails`:
// at most 4 bubbles, 2 whole long answers, one "+N more write-ins" with the rest's faces), pinned with the failures
// they must catch.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-111.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { UNBROKEN_WRITE_IN, feudTvSize, longWriteIn, paradeFails, pickerFails } from "./feud.mjs";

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

const words = { s0: "Nana", s1: "Tita", s2: "Lolo", s3: "Pops", s4: "Mimi", s5: "Abby" };
const writers = Object.fromEntries(Object.entries(words).map(([seat, w]) => [seat, longWriteIn(w)]));
const bubble = (seat, extra = {}) => ({ text: writers[seat], seats: [seat], faces: [seat], more: false, inside: true, clipped: false, facesInside: true, faceClear: true, ...extra });
const moreBubble = (n, seats, extra = {}) => ({ text: `+${n} more write-${n === 1 ? "in" : "ins"}`, seats, faces: seats, more: true, inside: true, clipped: false, facesInside: true, faceClear: true, ...extra });
/** Six long answers and 2 anonymous survey ones: s0 and s1 whole, the other 4 authors' faces in "+6 more write-ins". */
const good = () => ({ bubbles: [bubble("s0"), bubble("s1"), moreBubble(6, ["s2", "s3", "s4", "s5"])], hidden: 0 });

test("the long write-ins are 140 characters and differ only in their last word; the unbroken one has no spaces", () => {
  const [a, b] = [longWriteIn("Nana"), longWriteIn("Tita")];
  assert.equal(a.length, 140);
  assert.equal(b.length, 140);
  assert.equal(a.slice(0, -4), b.slice(0, -4));
  assert.equal(UNBROKEN_WRITE_IN.length, 140);
  assert.doesNotMatch(UNBROKEN_WRITE_IN, /s/);
});

test("two whole long answers plus one '+N more write-ins' wearing the rest's faces: no failures", () => {
  assert.deepEqual(paradeFails(good(), writers, 2), []);
  // Nothing left over: no "+N more" needed.
  assert.deepEqual(paradeFails({ bubbles: [bubble("s0"), bubble("s1")] }, { s0: writers.s0, s1: writers.s1 }, 0), []);
});

test("paging, too many bubbles, or more than 2 whole long answers fails", () => {
  assert.deepEqual(paradeFails({ ...good(), hidden: 2 }, writers, 2), ["2 hidden bubble list(s): the parade pages"]);
  const five = { bubbles: [bubble("s0"), bubble("s1"), bubble("s2"), bubble("s3"), moreBubble(4, ["s4", "s5"])] };
  assert.deepEqual(paradeFails(five, writers, 2), ["5 bubbles on screen, at most 4", "4 long answers in full, at most 2"]);
});

test("a whole answer beside the wrong face, a wrong count, a missing face, or a second '+N more' fails", () => {
  const swapped = { bubbles: [bubble("s0", { seats: ["s1"], faces: ["s1"] }), bubble("s1", { seats: ["s0"], faces: ["s0"] }), moreBubble(6, ["s2", "s3", "s4", "s5"])] };
  assert.equal(paradeFails(swapped, writers, 2).length, 2);
  assert.deepEqual(paradeFails({ bubbles: [bubble("s0"), bubble("s1"), moreBubble(4, ["s2", "s3", "s4", "s5"])] }, writers, 2), ['the "+N more" bubble reads "+4 more write-ins", not "+6 more write-ins"']);
  assert.deepEqual(paradeFails({ bubbles: [bubble("s0"), bubble("s1"), moreBubble(6, ["s2", "s3", "s4", "s5"], { faces: ["s2", "s3"] })] }, writers, 2), ['the "+N more" bubble draws faces ["s2","s3"], not ["s2","s3","s4","s5"]']);
  assert.deepEqual(paradeFails({ bubbles: [bubble("s0"), bubble("s1"), moreBubble(6, ["s2", "s3"]), moreBubble(6, ["s4", "s5"])] }, writers, 2), ['2 "+N more" bubbles for 6 answers past the room']);
});

test("a clipped answer, a bubble off the panel, a stray face, or a face over the text fails", () => {
  const tail = `"…${writers.s1.slice(-14)}"`;
  const one = (extra) => ({ bubbles: [bubble("s0"), bubble("s1", extra), moreBubble(6, ["s2", "s3", "s4", "s5"])] });
  assert.deepEqual(paradeFails(one({ clipped: true }), writers, 2), [`${tail} is cut off`]);
  assert.deepEqual(paradeFails(one({ inside: false }), writers, 2), [`${tail} sits outside the TV panel`]);
  assert.deepEqual(paradeFails(one({ facesInside: false }), writers, 2), [`${tail}: a face sits outside its bubble`]);
  assert.deepEqual(paradeFails(one({ faceClear: false }), writers, 2), [`${tail}: a face covers the text`]);
});

test("RR_FEUD_TV picks the TV size of the auto-advance write-in reveal (1280×720 by default)", () => {
  assert.deepEqual(feudTvSize("1920x1080"), { width: 1920, height: 1080 });
  assert.deepEqual(feudTvSize(undefined), { width: 1280, height: 720 });
  assert.deepEqual(feudTvSize("big"), { width: 1280, height: 720 });
});
