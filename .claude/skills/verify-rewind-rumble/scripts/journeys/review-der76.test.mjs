// DER-76: the Family Feud board's spoiler check (`feudBoardLeaks`), its team lookup (`feudTeamOf`) and the fit
// check's `scores: false` (a Feud board scores teams, so it draws no per-player chips), pinned with the failures
// they must catch.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-der76.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { feudBoardLeaks, feudTeamOf, producerAtVersion } from "./feud.mjs";
import { fitFails } from "./hotseat-fit.mjs";

const board = (tiles) => ({ stage: "playing", strikes: 0, roundBank: 0, tiles, teams: { gold: ["sam"], coral: ["rose"] }, teamScores: { gold: 0, coral: 0 } });

test("feud: a board whose only labels sit on flipped tiles leaks nothing", () => {
  assert.deepEqual(feudBoardLeaks(board([{ rank: 1, revealed: true, label: "Pie", points: 40 }, { rank: 2, revealed: false }])), []);
  assert.deepEqual(feudBoardLeaks(undefined), []);
});

test("feud: an unflipped tile carrying its answer or its points leaks", () => {
  assert.deepEqual(feudBoardLeaks(board([{ rank: 1, revealed: false, label: "Pie" }, { rank: 2, revealed: false, points: 30 }])), ['tile 1: "Pie"', "tile 2: 30"]);
});

test("feud: each seat's team, or null for a seat on neither", () => {
  const b = board([]);
  assert.equal(feudTeamOf(b, "sam"), "gold");
  assert.equal(feudTeamOf(b, "rose"), "coral");
  assert.equal(feudTeamOf(b, "ghost"), null);
  assert.equal(feudTeamOf(undefined, "sam"), null);
});

const measured = (extra = {}) => ({ panelOut: 0, clipped: [], cut: [], scores: { count: 0, hidden: 0 }, bubbles: [], feudRows: [], countdown: { visible: true, bottom: 600, panelBottom: 690 }, ...extra });

test("fit: no score chips fails a reveal, but not a Feud board (`scores: false`)", () => {
  assert.deepEqual(fitFails(measured(), { writers: {}, anonymous: [] }), ["no score chips"]);
  assert.deepEqual(fitFails(measured(), { writers: {}, anonymous: [], scores: false }), []);
});

test("fit: a cut Feud tile or survey-split label still fails a Feud board", () => {
  assert.deepEqual(fitFails(measured({ cut: [{ what: "span.rr-hs-fb-label" }] }), { writers: {}, anonymous: [], scores: false }), ["span.rr-hs-fb-label is cut off inside its own box"]);
});

test("feud: the strike loop waits for the producer deck at the server's exact show version (PR #156 Codex P2)", () => {
  assert.equal(producerAtVersion(12), '[data-testid="gm-producer"][data-show-version="12"]');
  assert.equal(producerAtVersion("7"), '[data-testid="gm-producer"][data-show-version="7"]');
  assert.notEqual(producerAtVersion(12), producerAtVersion(13), "a stale deck never matches the next version");
});
