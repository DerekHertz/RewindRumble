// #97: the show journey's Act 4 phone-fit check (`act4Fit`), each rule pinned with the bad layout Derek's iPhone showed.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-97.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { ACT4_PHONE_SIZES, ACT4_TAP_MIN, ACT4_TOY_MIN, act4Fit } from "./show.mjs";

const rect = (left, top, w, h) => ({ left, top, right: left + w, bottom: top + h });
const SIZE = { width: 360, height: 560 };

/** A dial card that fits: knob and − / + stacked inside a 165px card. */
const dial = (over = {}) => ({
  id: "g3",
  kind: "dial",
  card: rect(10, 300, 165, 200),
  parts: [rect(20, 310, 140, 40), rect(20, 360, 90, 90), rect(116, 360, 44, 44), rect(116, 410, 44, 44)],
  toyPx: 90,
  taps: [44, 44],
  tag: null,
  ...over,
});
const fits = (over = {}) => ({ vw: 360, vh: 560, scrollW: 360, scrollH: 560, gadgets: [dial(), dial({ id: "g1", kind: "crank", card: rect(185, 300, 165, 200), parts: [rect(195, 320, 140, 140)], taps: [] })], ...over });

test("the sizes are the issue's: 390×844, 360×640 and 360×560", () => {
  assert.deepEqual(ACT4_PHONE_SIZES, [{ width: 390, height: 844 }, { width: 360, height: 640 }, { width: 360, height: 560 }]);
});

test("a screen that fits passes", () => {
  assert.deepEqual(act4Fit(fits(), { simple: false, size: SIZE, minGadgets: 2 }), []);
});

test("Derek's iPhone: a dial whose + button runs past its card (and the page scrolls sideways) fails", () => {
  const over = dial({ card: rect(200, 300, 165, 200), parts: [rect(210, 360, 128, 128), rect(340, 400, 48, 48)] });
  const fails = act4Fit(fits({ scrollW: 392, gadgets: [over] }), { simple: false, size: SIZE });
  assert.ok(fails.some((f) => /sideways/.test(f)), fails.join("; "));
  assert.ok(fails.some((f) => /spill out of its card/.test(f)), fails.join("; "));
  assert.ok(fails.some((f) => /off screen/.test(f)), fails.join("; "));
});

test("Derek's iPhone: a third gadget below the fold (the page scrolls down) fails", () => {
  const low = dial({ id: "g6", kind: "squeeze", card: rect(10, 520, 165, 200), parts: [rect(20, 540, 124, 124)], taps: [] });
  const fails = act4Fit(fits({ scrollH: 740, gadgets: [...fits().gadgets, low] }), { simple: false, size: SIZE, minGadgets: 3 });
  assert.ok(fails.some((f) => /scrolls down/.test(f)), fails.join("; "));
  assert.ok(fails.some((f) => /g6: its card is off screen/.test(f)), fails.join("; "));
});

test("Derek's iPhone: SOMEONE NEEDS THIS! on two lines fails; on one line it passes", () => {
  const tagged = (lines) => fits({ gadgets: [dial({ tag: { rect: rect(40, 288, 110, lines * 18 + 6), lines } })] });
  assert.deepEqual(act4Fit(tagged(1), { simple: false, size: SIZE }), []);
  assert.ok(act4Fit(tagged(2), { simple: false, size: SIZE }).some((f) => /needed tag/.test(f)));
});

test("#98 review: a NEEDED! tag over the top of the gadget's name fails; one clear of it passes", () => {
  // Simple 390×844 at d683da4: the tag's bottom 13px sat over the name ("Granama's Slipper" half hidden).
  const named = (tagBottom) => fits({ gadgets: [dial({ name: rect(20, 300, 145, 22), tag: { rect: rect(40, 283, 110, tagBottom - 283), lines: 1 } })] });
  const fails = act4Fit(named(313), { simple: true, size: SIZE });
  assert.ok(fails.some((f) => /needed tag covers \d+px² of the gadget's name/.test(f)), fails.join("; "));
  assert.deepEqual(act4Fit(named(300), { simple: true, size: SIZE }), []);
});

test("#98 review: a wire card that hides its plug but still says to drag it fails", () => {
  const wire = (over) => fits({ gadgets: [dial({ id: "g2", kind: "wire", toyPx: 120, taps: [40, 40, 40], plate: { text: "Drag the plug in", shown: true }, plugShown: false, ...over })] });
  assert.ok(act4Fit(wire({}), { simple: false, size: SIZE }).some((f) => /plug is hidden but its plate says "Drag the plug in"/.test(f)));
  assert.deepEqual(act4Fit(wire({ plate: { text: "Tap a color to plug in", shown: true } }), { simple: false, size: SIZE }), []);
  assert.deepEqual(act4Fit(wire({ plugShown: true }), { simple: false, size: SIZE }), [], "the plug shows: drag it");
  assert.deepEqual(act4Fit(wire({ plate: { text: "Drag the plug in", shown: false } }), { simple: false, size: SIZE }), [], "no plate shown");
});

test("controls shrunk past grandparent size fail: a toy under the floor, a tap target under 40px", () => {
  assert.ok(act4Fit(fits({ gadgets: [dial({ toyPx: ACT4_TOY_MIN.full - 1 })] }), { simple: false }).some((f) => /toy/.test(f)));
  assert.ok(act4Fit(fits({ gadgets: [dial({ toyPx: ACT4_TOY_MIN.full })] }), { simple: true }).some((f) => /toy/.test(f)), "Simple's floor is higher");
  assert.ok(act4Fit(fits({ gadgets: [dial({ taps: [44, ACT4_TAP_MIN - 1] })] }), { simple: false }).some((f) => /tap target/.test(f)));
});

test("too few gadgets, or the wrong viewport, is not a pass", () => {
  assert.ok(act4Fit(fits({ gadgets: [] }), { simple: false, minGadgets: 1 }).some((f) => /0 gadgets/.test(f)));
  assert.ok(act4Fit(fits({ vw: 390 }), { simple: false, size: SIZE }).some((f) => /viewport/.test(f)));
});
