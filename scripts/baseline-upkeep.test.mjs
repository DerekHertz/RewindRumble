import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateStep, REQUIRED_STEPS } from './merge-gate-lib.mjs';

const previous = { 'vitest:web': { tests: 3, skipped: 0 } };
const step = (candidate = 3, passed = 4, baseFloors = previous) => ({
  id: 'baseline-upkeep', exitCode: 0, problems: [],
  baseFloors,
  candidateBaseline: { 'vitest:web': { tests: candidate, skipped: 0 } },
  measuredSuites: [{ id: 'vitest:web', status: 'pass', counts: { passed, failed: 0, skipped: 0 } }],
});

test('adding a passing test without raising its committed floor is rejected', () => {
  const result = evaluateStep(step(), previous);
  assert.equal(result.status, 'fail');
  assert.match(result.reasons.join('\n'), /vitest:web.*raise.*4/);
});

test('raising the committed floor to the measured count passes', () => {
  assert.deepEqual(evaluateStep(step(4), previous), { status: 'pass', reasons: [] });
});

test('unchanged measured count does not demand a floor increase', () => {
  assert.equal(evaluateStep(step(3, 3), previous).status, 'pass');
});

test('a missing committed floor or fabricated count cannot authorize new tests', () => {
  const missing = step(); missing.candidateBaseline = {};
  assert.equal(evaluateStep(missing, previous).status, 'fail');
  const malformed = step(4); malformed.measuredSuites[0].counts.passed = NaN;
  assert.equal(evaluateStep(malformed, previous).status, 'fail');
});

test('test-floor upkeep is a required receipt step', () => {
  assert.ok(REQUIRED_STEPS.includes('baseline-upkeep'));
});

test('lowering a committed floor needs a recorded --allow-drop reason even if the tests still pass', () => {
  const lowered = step(2, 3);
  const rejected = evaluateStep(lowered, previous);
  assert.equal(rejected.status, 'fail');
  assert.match(rejected.reasons.join('\n'), /recorded --allow-drop reason/);
  assert.equal(evaluateStep(lowered, previous, { 'vitest:web': 'fixture: owner-approved deliberate reduction' }).status, 'pass');
});

test('raising the committed skip ceiling also needs a recorded --allow-drop reason', () => {
  const weakened = step(3, 3);
  weakened.candidateBaseline['vitest:web'].skipped = 1;
  assert.equal(evaluateStep(weakened, previous).status, 'fail');
  assert.equal(evaluateStep(weakened, previous, { 'vitest:web': 'fixture: owner-approved skip ceiling' }).status, 'pass');
});

test('floors below the base receipt counts but not below the base branch file are not a lowering', () => {
  // PR #103 retargeted after #98 lands: master's file says 826/242/73, #98's passing receipt
  // proved 936/251/110, and the PR commits 926/245/102. No committed base floor was lowered.
  const baseFile = { 'vitest:web': { tests: 826, skipped: 0 }, cargo: { tests: 242, skipped: 0 }, 'node-tests': { tests: 73, skipped: 0 } };
  const tightest = { 'vitest:web': { tests: 936, skipped: 0 }, cargo: { tests: 251, skipped: 0 }, 'node-tests': { tests: 110, skipped: 0 } };
  const upkeep = {
    id: 'baseline-upkeep', exitCode: 0, problems: [], baseFloors: baseFile,
    candidateBaseline: { 'vitest:web': { tests: 926, skipped: 0 }, cargo: { tests: 245, skipped: 0 }, 'node-tests': { tests: 102, skipped: 0 } },
    measuredSuites: Object.entries(tightest).map(([id, b]) => ({ id, status: 'pass', counts: { passed: b.tests, failed: 0, skipped: 0 } })),
  };
  const result = evaluateStep(upkeep, tightest);
  assert.doesNotMatch(result.reasons.join('\n'), /allow-drop/);
  assert.equal(result.status, 'pass');
});

test('a floor below the base branch file is a lowering even when no receipt raised the floor', () => {
  const lowered = step(3, 4, { 'vitest:web': { tests: 4, skipped: 0 } });
  assert.match(evaluateStep(lowered, previous).reasons.join('\n'), /recorded --allow-drop reason/);
});

test('upkeep without the base branch floors on record fails instead of skipping the lowering check', () => {
  const unknown = step(3, 3); delete unknown.baseFloors;
  assert.match(evaluateStep(unknown, previous).reasons.join('\n'), /base branch floors/);
  assert.equal(evaluateStep(step(3, 3, null), previous).status, 'pass', 'a base without a baseline file is a bootstrap, not an error');
});

test('a committed floor above the passing tests this run measured is rejected', () => {
  const tooHigh = evaluateStep(step(4, 3), previous);
  assert.equal(tooHigh.status, 'fail');
  assert.match(tooHigh.reasons.join('\n'), /vitest:web: committed floor 4 is above the 3 passing tests this run measured/);
});

test('a committed skip ceiling below the skips this run measured is rejected', () => {
  const ceiling = { 'vitest:web': { tests: 3, skipped: 2 } };
  const s = step(3, 3, ceiling);
  s.candidateBaseline['vitest:web'].skipped = 1;
  s.measuredSuites[0].counts.skipped = 2;
  assert.match(evaluateStep(s, ceiling).reasons.join('\n'), /vitest:web: committed skip ceiling 1 is below the 2 skips this run measured/);
});
