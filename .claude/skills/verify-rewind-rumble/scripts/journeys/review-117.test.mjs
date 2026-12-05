// #117: the lobby journey's 👑 QR Moon Monarch check (`monarchVerdict`). The crown goes to the slab's longest rider,
// so a second chibi already aboard may legitimately wear it; a crown naming anyone off the slab must still fail.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-117.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { monarchVerdict } from "./lobby.mjs";

const players = [
  { memberId: "lou", name: "Lobby Lou mx1" },
  { memberId: "kai", name: "Lobby Kai mx1" },
];
const ON_SLAB = [7.09, 4.41, -9.92]; // Kai's landing in the #117 gate run
const ON_DECK = [0.5, 0.1, 4.5];
const crownOf = (name) => `👑 QR Moon Monarch: ${name}`;
const verdict = (crown, lou, kai = ON_SLAB) => monarchVerdict({ crown, players, positions: { lou, kai }, newcomerId: "kai" });

test("Kai alone on the slab and crowned: pass", () => {
  assert.equal(verdict(crownOf("Lobby Kai mx1"), ON_DECK).ok, true);
});

test("#117: Lou already on the slab keeps the crown (longest rider) while Kai rides too: pass", () => {
  const v = verdict(crownOf("Lobby Lou mx1"), [6.4, 4.38, -9.5]);
  assert.equal(v.ok, true);
  assert.deepEqual(v.riders.sort(), ["Lobby Kai mx1", "Lobby Lou mx1"]);
});

test("the crown names a chibi standing on the deck, not the slab: fail", () => {
  assert.equal(verdict(crownOf("Lobby Lou mx1"), ON_DECK).ok, false);
});

test("nobody crowned while Kai rides the slab: fail", () => {
  assert.equal(verdict("👑 QR Moon Monarch — jump on the QR!", ON_DECK).ok, false);
});

test("Kai never made it onto the slab, even with a real rider crowned: fail", () => {
  assert.equal(verdict(crownOf("Lobby Lou mx1"), ON_SLAB, ON_DECK).ok, false);
});

test("a crown naming someone not in the room: fail", () => {
  assert.equal(verdict(crownOf("Lobby Bea mx1"), ON_SLAB).ok, false);
});
