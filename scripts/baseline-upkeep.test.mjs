import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { evaluateStep, REQUIRED_STEPS, ratchetFloors, formatBaseline, BASELINE_PATH } from './merge-gate-lib.mjs';
import { applyFloorRatchet } from './merge-gate.mjs';

const previous = { 'vitest:web': { tests: 3, skipped: 0 } };
const step = (candidate = 3, passed = 4, baseFloors = previous) => ({
  id: 'baseline-upkeep', exitCode: 0, problems: [],
  baseFloors,
  candidateBaseline: baseFloors === null ? null : { 'vitest:web': { tests: candidate, skipped: baseFloors['vitest:web'].skipped } },
  measuredSuites: [{ id: 'vitest:web', status: 'pass', counts: { passed, failed: 0, skipped: 0 } }],
});

test('a higher measured count passes while the merge tree still has the old floor; the ratchet raises it', () => {
  const result = evaluateStep(step(), previous);
  assert.deepEqual(result, { status: 'pass', reasons: [] });
  const ratchet = ratchetFloors(previous, step().measuredSuites);
  assert.deepEqual(ratchet.problems, []);
  assert.deepEqual(ratchet.suites['vitest:web'], { tests: 4, skipped: 0 });
  assert.deepEqual(ratchet.changes, ['vitest:web']);
});

test('a hand-raised floor in the merge tree is rejected even when it matches the measurement', () => {
  const result = evaluateStep(step(4), previous);
  assert.equal(result.status, 'fail');
  assert.match(result.reasons.join('\n'), /differs from the base commit/);
});

test('unchanged measured count does not move a floor', () => {
  const ratchet = ratchetFloors(previous, step(3, 3).measuredSuites);
  assert.equal(evaluateStep(step(3, 3), previous).status, 'pass');
  assert.deepEqual(ratchet.changes, []);
  assert.equal(ratchet.text, formatBaseline(previous));
});

test('a missing committed floor or fabricated count cannot authorize new tests', () => {
  const missing = step(); missing.candidateBaseline = {};
  assert.equal(evaluateStep(missing, previous).status, 'fail');
  assert.match(evaluateStep(missing, previous).reasons.join('\n'), /differs from the base commit/);
  const malformed = step(3, 3); malformed.measuredSuites[0].counts.passed = NaN;
  assert.equal(evaluateStep(malformed, previous).status, 'fail');
  assert.match(evaluateStep(malformed, previous).reasons.join('\n'), /invalid measured passing count/);
});

test('test-floor upkeep is a required receipt step', () => {
  assert.ok(REQUIRED_STEPS.includes('baseline-upkeep'));
});

test('lowering a committed floor needs a recorded owner allowance even if the tests still pass', () => {
  const lowered = step(3, 2);
  const rejected = evaluateStep(lowered, previous);
  assert.equal(rejected.status, 'fail');
  assert.match(rejected.reasons.join('\n'), /Derek.*allow-drop/);
  assert.equal(ratchetFloors(previous, lowered.measuredSuites).suites['vitest:web'].tests, 3, 'a refusal does not emit the lower floor');
  const allowed = evaluateStep(lowered, previous, { 'vitest:web': 'fixture: owner-approved deliberate reduction' });
  assert.equal(allowed.status, 'pass');
  assert.equal(ratchetFloors(previous, lowered.measuredSuites, { 'vitest:web': 'fixture: owner-approved deliberate reduction' }).suites['vitest:web'].tests, 2);
});

test('raising the committed skip ceiling also needs the owner allowance', () => {
  const weakened = step(3, 3);
  weakened.measuredSuites[0].counts.skipped = 1;
  assert.match(evaluateStep(weakened, previous).reasons.join('\n'), /skip ceiling/);
  assert.equal(evaluateStep(weakened, previous, { 'vitest:web': 'fixture: owner-approved skip ceiling' }).status, 'pass');
  assert.equal(ratchetFloors(previous, weakened.measuredSuites, { 'vitest:web': 'fixture: owner-approved skip ceiling' }).suites['vitest:web'].skipped, 1);
});

test('a merge tree that keeps the base file is not a lowering; the ratchet raises floors to the measured counts', () => {
  // PR #103 retargeted after #98 lands: master's file says 826/242/73 and the passing run
  // measured 936/251/110. The in-between hand bump (926/245/102) is not how floors move.
  const baseFile = { 'vitest:web': { tests: 826, skipped: 0 }, cargo: { tests: 242, skipped: 0 }, 'node-tests': { tests: 73, skipped: 0 } };
  const measured = { 'vitest:web': { tests: 936, skipped: 0 }, cargo: { tests: 251, skipped: 0 }, 'node-tests': { tests: 110, skipped: 0 } };
  const measuredSuites = Object.entries(measured).map(([id, b]) => ({ id, status: 'pass', counts: { passed: b.tests, failed: 0, skipped: b.skipped } }));
  const upkeep = { id: 'baseline-upkeep', exitCode: 0, problems: [], baseFloors: baseFile, candidateBaseline: baseFile, measuredSuites };
  const result = evaluateStep(upkeep, measured);
  assert.doesNotMatch(result.reasons.join('\n'), /allow-drop/);
  assert.equal(result.status, 'pass');
  assert.deepEqual(ratchetFloors(baseFile, measuredSuites).suites, measured);
  const hand = { ...upkeep, candidateBaseline: { 'vitest:web': { tests: 926, skipped: 0 }, cargo: { tests: 245, skipped: 0 }, 'node-tests': { tests: 102, skipped: 0 } } };
  assert.match(evaluateStep(hand, measured).reasons.join('\n'), /differs from the base commit/);
});

test('a measured count below the base branch file is a lowering even when the merge tree left the file alone', () => {
  const base = { 'vitest:web': { tests: 4, skipped: 0 } };
  const lowered = step(4, 3, base);
  assert.match(evaluateStep(lowered, previous).reasons.join('\n'), /Derek.*allow-drop/);
  assert.equal(ratchetFloors(base, lowered.measuredSuites).suites['vitest:web'].tests, 4);
});

test('upkeep without the base branch floors on record fails instead of skipping the lowering check', () => {
  const unknown = step(3, 3); delete unknown.baseFloors;
  assert.match(evaluateStep(unknown, previous).reasons.join('\n'), /base branch floors/);
  const bootstrap = step(3, 3, null);
  bootstrap.candidateBaseline = null;
  assert.equal(evaluateStep(bootstrap, previous).status, 'pass', 'a base without a baseline file is a bootstrap, not an error');
  assert.equal(ratchetFloors(null, bootstrap.measuredSuites).suites['vitest:web'].tests, 3);
  bootstrap.candidateBaseline = { 'vitest:web': { tests: 3, skipped: 0 } };
  assert.match(evaluateStep(bootstrap, previous).reasons.join('\n'), /added by hand/);
});

test('a committed floor the run did not meet is not lowered, and a hand edit above the measurement is rejected', () => {
  const base = { 'vitest:web': { tests: 4, skipped: 0 } };
  const tooHigh = evaluateStep(step(4, 3, base), base);
  assert.equal(tooHigh.status, 'fail');
  assert.match(tooHigh.reasons.join('\n'), /refusing to lower the test floor from 4 to 3/);
  assert.match(evaluateStep(step(4, 3), previous).reasons.join('\n'), /differs from the base commit/);
});

test('a measured skip count above the committed ceiling is rejected', () => {
  const ceiling = { 'vitest:web': { tests: 3, skipped: 1 } };
  const s = step(3, 3, ceiling);
  s.measuredSuites[0].counts.skipped = 2;
  assert.match(evaluateStep(s, ceiling).reasons.join('\n'), /skip ceiling from 1 to 2/);
  assert.equal(ratchetFloors(ceiling, s.measuredSuites).suites['vitest:web'].skipped, 1);
});

test('the baseline in this checkout is untouched relative to origin/master', () => {
  let base;
  try {
    base = execFileSync('git', ['merge-base', 'HEAD', 'origin/master'], { encoding: 'utf8' }).trim();
  } catch (error) {
    assert.fail(`origin/master is required so a hand edit of ${BASELINE_PATH} can be rejected (${error.message})`);
  }
  for (const args of [['diff', '--exit-code', base, 'HEAD', '--', BASELINE_PATH], ['diff', '--exit-code', 'HEAD', '--', BASELINE_PATH]]) {
    const diff = spawnSync('git', args, { encoding: 'utf8' });
    assert.equal(diff.status, 0, `revert the hand edit; the merge gate ratchets ${BASELINE_PATH} when a passing merge measures more tests\n${diff.stdout}`);
  }
});

// 1f20d9a61195 hand-bumped cargo 398 -> 435 and vitest:web 1336 -> 1352 and left the other suites.
// The measured counts are the numbers that commit wrote. The ratchet must emit that same file,
// and must refuse to publish a lower cargo floor.
const REPLAY = '1f20d9a61195';
const showBaseline = (rev) => execFileSync('git', ['show', `${rev}:${BASELINE_PATH}`], { encoding: 'utf8' });

test('replaying 1f20d9a: the ratchet writes the same baseline that commit hand-edited, and refuses to lower a floor', () => {
  const beforeText = showBaseline(`${REPLAY}^`);
  const afterText = showBaseline(REPLAY);
  const before = JSON.parse(beforeText).suites;
  const after = JSON.parse(afterText).suites;
  const measuredSuites = Object.entries(after).map(([id, b]) => ({ id, status: 'pass', counts: { passed: b.tests, failed: 0, skipped: b.skipped } }));
  const ratchet = ratchetFloors(before, measuredSuites);
  assert.deepEqual(ratchet.problems, []);
  assert.deepEqual(ratchet.changes, ['vitest:web', 'cargo']);
  assert.equal(ratchet.text, afterText.replace(/\r\n/g, '\n'));

  const upkeep = { id: 'baseline-upkeep', exitCode: 0, problems: [], baseFloors: before, candidateBaseline: before, measuredSuites };
  assert.equal(evaluateStep(upkeep, before).status, 'pass');
  assert.match(evaluateStep({ ...upkeep, candidateBaseline: after }, before).reasons.join('\n'), /differs from the base commit/);

  const lowered = measuredSuites.map((s) => s.id === 'cargo' ? { ...s, counts: { ...s.counts, passed: before.cargo.tests - 1 } } : s);
  const refused = ratchetFloors(before, lowered);
  assert.match(refused.problems.join('\n'), /cargo: refusing to lower the test floor from 398 to 397/);
  assert.equal(refused.suites.cargo.tests, before.cargo.tests);
  const allowed = ratchetFloors(before, lowered, { cargo: 'Derek OK: fixture reduction' });
  assert.deepEqual(allowed.problems, []);
  assert.equal(allowed.suites.cargo.tests, 397);
});

test('replaying 1f20d9a through the gate writer commits that baseline and does not commit a lower floor', () => {
  const beforeText = showBaseline(`${REPLAY}^`);
  const afterText = showBaseline(REPLAY).replace(/\r\n/g, '\n');
  const before = JSON.parse(beforeText).suites;
  const after = JSON.parse(afterText).suites;
  const measuredSuites = Object.entries(after).map(([id, b]) => ({ id, status: 'pass', counts: { passed: b.tests, failed: 0, skipped: b.skipped } }));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-ratchet-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  try {
    git('init', '-q');
    git('config', 'user.email', 't@example.invalid');
    git('config', 'user.name', 't');
    git('config', 'core.hooksPath', path.join(root, '.empty-hooks'));
    fs.mkdirSync(path.join(root, '.empty-hooks'));
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.writeFileSync(path.join(root, BASELINE_PATH), beforeText);
    git('add', BASELINE_PATH);
    git('commit', '-qm', 'base floors');
    const base = git('rev-parse', 'HEAD').trim();
    const applied = applyFloorRatchet({ cwd: root, baseFloors: before, measuredSuites });
    assert.equal(applied.committed, true);
    assert.notEqual(applied.sha, base);
    assert.equal(git('rev-parse', 'HEAD^').trim(), base);
    assert.equal(git('show', `HEAD:${BASELINE_PATH}`), afterText);
    assert.equal(git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD^', 'HEAD').trim(), BASELINE_PATH);
    const lowered = measuredSuites.map((s) => s.id === 'cargo' ? { ...s, counts: { ...s.counts, passed: before.cargo.tests - 1 } } : s);
    const head = git('rev-parse', 'HEAD').trim();
    const refused = applyFloorRatchet({ cwd: root, baseFloors: before, measuredSuites: lowered });
    assert.equal(refused.committed, false);
    assert.match(refused.problems.join('\n'), /refusing to lower/);
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
    assert.equal(git('show', `HEAD:${BASELINE_PATH}`), afterText);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
