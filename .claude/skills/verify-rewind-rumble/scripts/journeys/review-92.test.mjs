// PR #92 review 2: the feud journey's phone-fit checks, each pinned with the bad layout the review found.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-92.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { padFits, phoneFit } from "./feud.mjs";

const rect = (left, top, w, h) => ({ left, top, right: left + w, bottom: top + h });

/** One 60px arrow with a 4px border, a 21px icon and its label, all inside; `over` overrides any field. */
const arrow = (over = {}) => ({
  box: rect(0, 0, 60, 60),
  border: 4,
  parts: [rect(19, 12, 21, 21), rect(18, 35, 24, 14)],
  scrolls: [{ w: 52, h: 52, cw: 52, ch: 52 }],
  ...over,
});

test("padFits: arrows whose icon and label sit inside their border fit", () => {
  assert.equal(padFits([arrow(), arrow()]), true);
});

test("padFits: a 56px-tall label in a 36px arrow fails (its text runs past the border)", () => {
  const small = { box: rect(0, 0, 36, 36), border: 4, parts: [rect(8, -10, 20, 56)], scrolls: [{ w: 28, h: 28, cw: 28, ch: 28 }] };
  assert.equal(padFits([arrow(), small]), false);
});

test("padFits: a 56px label clipped inside a 36px box fails too (it scrolls even though its box looks fine)", () => {
  const clipped = { box: rect(0, 0, 36, 36), border: 4, parts: [rect(4, 4, 28, 28)], scrolls: [{ w: 28, h: 56, cw: 28, ch: 28 }] };
  assert.equal(padFits([clipped]), false);
});

test("padFits: an icon spilling past the border fails, and no arrows at all is not a pass", () => {
  assert.equal(padFits([arrow({ parts: [rect(-3, 12, 21, 21)] })]), false);
  assert.equal(padFits([]), false);
  assert.equal(padFits(undefined), false);
});

/** A 360×560 Simple phone that fits, with the one round-2 line. */
const LINE = "A 3-way tie! +1,000 points!";
const fits = {
  text: LINE,
  vw: 360,
  vh: 560,
  onScreen: true,
  cutOff: false,
  leadVisible: false,
  bannerClips: false,
  reactions: 2,
  scrollH: 560,
  controlsOnScreen: true,
  controlsBottom: 552,
  lowest: "HONK!",
  fontPx: 20,
  arrowPx: 60,
  padFits: true,
  ringPx: null,
};
const simple = { line: LINE, simple: true, size: { width: 360, height: 560 } };

test("phoneFit: a 360×560 Simple screen with every control on screen and 60px arrows fits", () => {
  assert.deepEqual(phoneFit(fits, simple), []);
});

test("phoneFit: the reviewer's 360×560 phone fails (HONK! at y≈573 off a 560px screen, 46px arrows, a scroll)", () => {
  const fails = phoneFit({ ...fits, controlsOnScreen: false, controlsBottom: 573, scrollH: 581, arrowPx: 46 }, simple);
  assert.ok(fails.some((f) => /control is off screen.*573/.test(f)), fails.join("; "));
  assert.ok(fails.some((f) => /arrows 46px/.test(f)), fails.join("; "));
  assert.ok(fails.some((f) => /scrolls/.test(f)), fails.join("; "));
});

test("phoneFit: Simple fails when an arrow's label spills out, and Full fails on a ring under 114px", () => {
  assert.ok(phoneFit({ ...fits, padFits: false }, simple).some((f) => /spills/.test(f)));
  assert.ok(phoneFit({ ...fits, ringPx: 100 }, { ...simple, simple: false }).some((f) => /ring 100px/.test(f)));
  assert.deepEqual(phoneFit({ ...fits, ringPx: 148, arrowPx: null, padFits: null }, { ...simple, simple: false }), []);
});

test("phoneFit: a clamped line passes only when its lead (the tie and the points) is visible", () => {
  const tie = "Tie! +1,000 points! Survey says: The shoebox of birthday cards Grandpa wrote & Our big squeaky orange rescue dog!";
  const opts = { ...simple, line: tie, lead: "Tie! +1,000 points!" };
  assert.deepEqual(phoneFit({ ...fits, text: tie, cutOff: true, leadVisible: true }, opts), []);
  assert.ok(phoneFit({ ...fits, text: tie, cutOff: true, leadVisible: false }, opts).some((f) => /lead is hidden/.test(f)));
  // Without a lead, any clamp fails: a short line must be shown whole.
  assert.ok(phoneFit({ ...fits, cutOff: true, leadVisible: true }, simple).some((f) => /clamped/.test(f)));
  // The banner clipping the line (rather than the clamp's ellipsis) fails, lead or not.
  assert.ok(phoneFit({ ...fits, text: tie, cutOff: true, leadVisible: true, bannerClips: true }, opts).some((f) => /banner clips/.test(f)));
});

test("phoneFit: the line must be one of the accepted texts (a 2-way tie may list its answers in either order)", () => {
  const a = "Tie! +500 points! Survey says: A & B!";
  const b = "Tie! +500 points! Survey says: B & A!";
  assert.deepEqual(phoneFit({ ...fits, text: b }, { ...simple, line: [a, b] }), []);
  assert.ok(phoneFit({ ...fits, text: "+500 points! You called it." }, { ...simple, line: [a, b] }).some((f) => /is not/.test(f)));
});
