// DER-110: the show and feud journeys' Act 3 phase-order check (`act3PhaseProblem`), pinned with the failures it
// must catch.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-der110.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { ACT3_PHASES, act3PhaseProblem } from "./show.mjs";

const strip = [
  { phase: "would_you_rather" },
  { kind: "spot_the_minority" },
  { kind: "wyr" },
  { phase: "finish_sentence" },
  { kind: "finish_sentence" },
  { kind: "who_wrote_that" },
  { phase: "most_likely" },
  { kind: "most_likely" },
  { kind: "family_feud" },
  { phase: "family_feud" },
  { kind: "family_feud" },
  { kind: "survey_says" },
  { kind: "personal_jeopardy" },
];

test("a phase-by-phase strip passes, Personal Jeopardy pinned under no label", () => {
  assert.equal(act3PhaseProblem(strip), null);
  assert.deepEqual(ACT3_PHASES, ["would_you_rather", "finish_sentence", "most_likely", "family_feud", "personal_jeopardy"]);
});

test("a phase that comes back, or out of order, fails", () => {
  assert.match(act3PhaseProblem([...strip.slice(0, 5), { phase: "would_you_rather" }, { kind: "wyr" }]), /comes after/);
  assert.match(act3PhaseProblem([{ phase: "finish_sentence" }, { kind: "finish_sentence" }, { phase: "would_you_rather" }, { kind: "wyr" }]), /comes after/);
});

test("a round under another phase's label fails (the old spread-out deck)", () => {
  assert.match(act3PhaseProblem([{ phase: "would_you_rather" }, { kind: "family_feud" }, { kind: "wyr" }]), /family_feud plays in would_you_rather/);
  assert.match(act3PhaseProblem([{ phase: "family_feud" }, { kind: "who_wrote_that" }]), /who_wrote_that plays in family_feud/);
});

test("a strip without labels, or a chip before the first label, fails", () => {
  assert.equal(act3PhaseProblem([{ kind: "wyr" }, { kind: "personal_jeopardy" }].slice(1)), "no phase labels");
  assert.match(act3PhaseProblem([{ kind: "wyr" }, { phase: "would_you_rather" }]), /before any phase label/);
});
