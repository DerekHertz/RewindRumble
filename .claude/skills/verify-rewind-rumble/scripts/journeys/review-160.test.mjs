// PR #160: the `show` journey's How to Play fit verdict (`howToFit`), pinned with the failures it must catch, so the
// rendered DOM-rect check at 1280×720, 1920×1080 and 360×640 can't pass vacuously.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-160.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { howToFit } from "./show.mjs";

const fits = {
  vw: 1280,
  vh: 720,
  scrollW: 1280,
  scrollH: 720,
  card: { left: 40, right: 640, top: 120, bottom: 560 },
  cardOver: [0, 0],
  clip: { left: 0, right: 660, top: 100, bottom: 700 },
  linePxs: [22, 22, 22],
  texts: [{ text: "Tap your answer", rect: { left: 120, right: 600, top: 200, bottom: 230 }, overX: 0, overY: 0, clipped: false }],
};
const tv = { minLinePx: 22 };

test("a card inside its zone with a 22px step line and no overflow: no failures", () => {
  assert.deepEqual(howToFit(fits, tv), []);
});

test("a missing card fails", () => {
  assert.deepEqual(howToFit({ missing: true, vw: 1280, vh: 720 }, tv), ["the How to Play card is not on screen"]);
});

test("a step line under 22px fails at 720p", () => {
  assert.match(howToFit({ ...fits, linePxs: [20, 22, 22] }, tv).join("\n"), /step 1's line is 20px/);
});

test("a later step's line under the floor fails too, not only the first", () => {
  assert.match(howToFit({ ...fits, linePxs: [22, 18, 22] }, tv).join("\n"), /step 2's line is 18px/);
});

test("a card with no step lines fails", () => {
  assert.match(howToFit({ ...fits, linePxs: [] }, tv).join("\n"), /no step lines/);
});

test("a card taller than its zone or the viewport fails", () => {
  const fails = howToFit({ ...fits, card: { ...fits.card, bottom: 730 } }, tv).join("\n");
  assert.match(fails, /clipped by its zone/);
  assert.match(fails, /leaves the 1280×720 viewport/);
});

test("text that overflows, is ellipsised, or spills out of the card fails", () => {
  const t = fits.texts[0];
  assert.match(howToFit({ ...fits, texts: [{ ...t, overY: 6 }] }, tv).join("\n"), /overflows its box by 0×6px/);
  assert.match(howToFit({ ...fits, texts: [{ ...t, clipped: true }] }, tv).join("\n"), /clamped/);
  assert.match(howToFit({ ...fits, texts: [{ ...t, rect: { ...t.rect, right: 660 } }] }, tv).join("\n"), /spills out of the card/);
});

test("a card that scrolls inside itself or a page that scrolls sideways fails", () => {
  assert.match(howToFit({ ...fits, cardOver: [0, 12] }, tv).join("\n"), /overflows itself by 0×12px/);
  assert.match(howToFit({ ...fits, scrollW: 1300 }, tv).join("\n"), /scrolls sideways/);
});
