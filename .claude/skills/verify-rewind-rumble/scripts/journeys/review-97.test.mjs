// the Act 4 phone-fit check (`act4Fit`) for the one big Sync Squads control, each rule pinned with a
// bad layout. Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-97.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { ACT4_PHONE_SIZES, ACT4_TAP_MIN, ACT4_TOY_MIN, measureAct4Screen, act4Fit } from "./show.mjs";

const rect = (left, top, w, h) => ({ left, top, right: left + w, bottom: top + h });
const SIZE = { width: 360, height: 560 };

/** A lever that fits a 360×560 phone under its squad line. */
const lever = (over = {}) => ({
  kind: "lever",
  rect: rect(40, 120, 280, 280),
  px: 280,
  parts: [rect(40, 120, 280, 280), rect(162, 150, 36, 220), rect(130, 120, 100, 100)],
  taps: [100],
  label: "PULL!",
  ...over,
});
const fits = (over = {}) => ({ vw: 360, vh: 560, scrollW: 360, scrollH: 560, line: rect(16, 16, 328, 60), control: lever(), ...over });

test("the sizes are the issue's: 390×844, 360×640 and 360×560", () => {
  assert.deepEqual(ACT4_PHONE_SIZES, [{ width: 390, height: 844 }, { width: 360, height: 640 }, { width: 360, height: 560 }]);
});

test("a screen that fits passes, in Full and Simple", () => {
  assert.deepEqual(act4Fit(fits(), { simple: false, size: SIZE, kind: "lever" }), []);
  assert.deepEqual(act4Fit(fits(), { simple: true, size: SIZE }), []);
});

test("a page that scrolls either way fails", () => {
  const fails = act4Fit(fits({ scrollW: 392, scrollH: 700 }), { simple: false, size: SIZE });
  assert.ok(fails.some((f) => /sideways/.test(f)), fails.join("; "));
  assert.ok(fails.some((f) => /scrolls down/.test(f)), fails.join("; "));
});

test("a control below the fold, or a handle that spills off the screen, fails", () => {
  const low = act4Fit(fits({ control: lever({ rect: rect(40, 400, 280, 280) }) }), { simple: false, size: SIZE });
  assert.ok(low.some((f) => /control is off screen/.test(f)), low.join("; "));
  const spill = act4Fit(fits({ control: lever({ parts: [rect(40, 120, 280, 280), rect(130, 500, 100, 100)] }) }), { simple: false, size: SIZE });
  assert.ok(spill.some((f) => /1 part\(s\) spill off the screen/.test(f)), spill.join("; "));
});

test("a control shrunk past grandparent size fails: under 64px Full, under 72px Simple, a handle under 40px", () => {
  assert.ok(act4Fit(fits({ control: lever({ px: ACT4_TOY_MIN.full - 1 }) }), { simple: false }).some((f) => /control 63px < 64px/.test(f)));
  assert.deepEqual(act4Fit(fits({ control: lever({ px: ACT4_TOY_MIN.full }) }), { simple: false }), []);
  assert.ok(act4Fit(fits({ control: lever({ px: ACT4_TOY_MIN.full }) }), { simple: true }).some((f) => /< 72px/.test(f)), "Simple's floor is higher");
  assert.ok(act4Fit(fits({ control: lever({ taps: [ACT4_TAP_MIN - 1] }) }), { simple: false }).some((f) => /tap target/.test(f)));
});

test("the squad line must be on screen and the control may not ride up over it", () => {
  assert.ok(act4Fit(fits({ line: null }), { simple: false }).some((f) => /squad line/.test(f)));
  assert.ok(act4Fit(fits({ line: rect(16, 16, 328, 140) }), { simple: false }).some((f) => /rides up over the squad line/.test(f)));
});

test("a squadmate's name pushed past the squad line (clipped) fails", () => {
  assert.deepEqual(act4Fit(fits({ names: [rect(28, 22, 150, 24), rect(28, 48, 300, 24)] }), { simple: false }), []);
  const clip = act4Fit(fits({ names: [rect(28, 22, 150, 24), rect(190, 22, 230, 24)] }), { simple: false });
  assert.ok(clip.some((f) => /1 squadmate name\(s\) clipped/.test(f)), clip.join("; "));
});

test("no control, the wrong control, a hidden label or the wrong viewport is not a pass", () => {
  assert.ok(act4Fit(fits({ control: null }), { simple: false }).some((f) => /no squad control/.test(f)));
  assert.ok(act4Fit(fits(), { simple: false, kind: "crank" }).some((f) => /dealt a crank but measured a lever/.test(f)));
  assert.ok(act4Fit(fits({ control: lever({ label: "" }) }), { simple: false }).some((f) => /label is hidden/.test(f)));
  assert.ok(act4Fit(fits({ vw: 390 }), { simple: false, size: SIZE }).some((f) => /viewport/.test(f)));
});

test("the dependency text itself is measured even when the banner fits", () => {
  const line = {getBoundingClientRect: () => rect(16, 16, 328, 60), querySelectorAll: () => []};
  const document = {
    documentElement: {scrollWidth:360, scrollHeight:560},
    querySelector: selector => selector.includes("squad-line") ? line : null,
    createRange: () => ({
      selectNodeContents: node => assert.equal(node, line),
      getClientRects: () => [rect(20, 22, 340, 24)],
    }),
  };
  const measure = Function("document", "innerWidth", "innerHeight", "return (" + measureAct4Screen.toString() + ")()");
  const seen = measure(document, 360, 560);
  assert.ok(act4Fit({...seen, control:lever()}, {simple:false}).some(f => f.includes("clipped")));
});
