// #117: the lobby journey's 👑 QR Moon Monarch check (`monarchVerdict`). The crown goes to the slab's longest rider,
// so a second chibi already aboard may legitimately wear it; a crown naming anyone off the slab must still fail.
// "On the slab" is the TV's own rule, read from the app (stage-geometry.mjs `slab`): inside the moon's rim AND at
// its top face, so height above the deck alone (a respawn drop, a jump) never counts (PR #118 review).
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-117.test.mjs (no browser; needs pnpm install).
import assert from "node:assert/strict";
import test from "node:test";
import { monarchVerdict } from "./lobby.mjs";
import { loadStageGeometry } from "./stage-geometry.mjs";

const { slab } = await loadStageGeometry();
const players = [
  { memberId: "lou", name: "Lobby Lou mx1" },
  { memberId: "kai", name: "Lobby Kai mx1" },
];
const STAND = 0.92; // a standing capsule's centre above its feet (layout.ts CHIBI_CAPSULE 0.5 + 0.42)
const KAI_LANDED = [7.09, 4.41, -9.92]; // Kai's real landing in the #117 gate run
const LOU_ON_SLAB = slab.at(-1.2, STAND, 0.8);
const DECK_RESPAWN = [0.9, 4.2, 1.3]; // the deck respawn drop: 4.2 up, like the slab, but over the island
const ON_DECK = [0.5, 0.92, 4.5];
const OVER_DECK = [0.5, 3.6, 4.5]; // mid-air over the deck
const PAST_RIM = slab.at(slab.rim + 0.8, 1.2, 0); // mid-jump just past the slab's edge
const ABOVE_SLAB = slab.at(0, 3.5, 0); // a jump's peak high over the slab top
const crownOf = (name) => `👑 QR Moon Monarch: ${name}`;
const EMPTY = "👑 QR Moon Monarch — jump on the QR!";
const verdict = (crown, lou, kai = KAI_LANDED) => monarchVerdict({ crown, players, positions: { lou, kai }, newcomerId: "kai", onSlab: slab.onSlab });

test("the fixtures sit where they say: the real landing and a standing spot are on the slab, the rest are not", () => {
  assert.equal(slab.onSlab(KAI_LANDED), true);
  assert.equal(slab.onSlab(LOU_ON_SLAB), true);
  for (const [what, p] of Object.entries({ DECK_RESPAWN, ON_DECK, OVER_DECK, PAST_RIM, ABOVE_SLAB })) assert.equal(slab.onSlab(p), false, what);
});

test("Kai alone on the slab and crowned: pass", () => {
  assert.equal(verdict(crownOf("Lobby Kai mx1"), ON_DECK).ok, true);
});

test("#117: both riders on, Lou (aboard first) keeps the crown while Kai rides too: pass", () => {
  const v = verdict(crownOf("Lobby Lou mx1"), LOU_ON_SLAB);
  assert.equal(v.ok, true);
  assert.deepEqual(v.riders.sort(), ["Lobby Kai mx1", "Lobby Lou mx1"]);
});

for (const [where, lou] of Object.entries({ "the deck respawn [0.9, 4.2, 1.3]": DECK_RESPAWN, "mid-air over the deck": OVER_DECK, "mid-jump past the slab's edge": PAST_RIM, "high above the slab top": ABOVE_SLAB, "standing on the deck": ON_DECK })) {
  test(`the crown names Lou at ${where}, off the slab: fail`, () => {
    assert.equal(verdict(crownOf("Lobby Lou mx1"), lou).ok, false);
  });
  test(`Kai at ${where} is not aboard, even with Lou on the slab and crowned: fail`, () => {
    assert.equal(verdict(crownOf("Lobby Lou mx1"), LOU_ON_SLAB, lou).ok, false);
  });
}

test("nobody crowned while Kai rides the slab: fail", () => {
  assert.equal(verdict(EMPTY, ON_DECK).ok, false);
});

test("a crown naming someone not in the room: fail", () => {
  assert.equal(verdict(crownOf("Lobby Bea mx1"), LOU_ON_SLAB).ok, false);
});
