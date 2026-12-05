import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateStep, REQUIRED_STEPS } from './merge-gate-lib.mjs';

const previous = { 'vitest:web': { tests: 3, skipped: 0 } };
const step = (candidate = 3, passed = 4) => ({
  id: 'baseline-upkeep', exitCode: 0, problems: [],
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

test('lowering a committed floor needs a recorded owner allowance even if the tests still pass', () => {
  const lowered = step(2, 3);
  const rejected = evaluateStep(lowered, previous);
  assert.equal(rejected.status, 'fail');
  assert.match(rejected.reasons.join('\n'), /Derek.*allow-drop/);
  assert.equal(evaluateStep(lowered, previous, { 'vitest:web': 'fixture: owner-approved deliberate reduction' }).status, 'pass');
});

test('raising the committed skip ceiling also needs the owner allowance', () => {
  const weakened = step(3, 3);
  weakened.candidateBaseline['vitest:web'].skipped = 1;
  assert.equal(evaluateStep(weakened, previous).status, 'fail');
  assert.equal(evaluateStep(weakened, previous, { 'vitest:web': 'fixture: owner-approved skip ceiling' }).status, 'pass');
});
