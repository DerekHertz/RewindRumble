// Unit tests for the merge gate's pass rule, parsers and receipt checker.
//   node --test scripts/merge-gate.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REQUIRED_STEPS,
  parseVitestJson,
  parseCargoTest,
  parseNodeTap,
  parseBotSelfTest,
  parseFormal,
  parseVerifyDrive,
  evaluateStep,
  mergeBaselines,
  baselineFromReceipt,
  sealReceipt,
  receiptDigest,
  checkReceipt,
  blocking,
} from './merge-gate-lib.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { verifyBusyReasons, removeWorktree, resolveCargoTarget, gateOwnedPaths, snapshotServerBin } from './merge-gate.mjs';

const BASE = 'b'.repeat(40);
const HEAD = 'h'.repeat(40);
const MERGE = 'm'.repeat(40);
const TREE = 't'.repeat(40);
const BASELINE = {
  'vitest:web': { tests: 3, skipped: 0 },
  'vitest:design-system': { tests: 2, skipped: 1 },
  cargo: { tests: 5, skipped: 0 },
  'node-tests': { tests: 4, skipped: 0 },
  'bot-self-test': { tests: 6, skipped: 0 },
  verify: { tests: 2, skipped: 0 },
};

const vitest = (over = {}) =>
  JSON.stringify({
    numTotalTestSuites: 2, numFailedTestSuites: 0, numTotalTests: 3, numPassedTests: 3, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, success: true,
    testResults: [{ name: 'a.test.ts', status: 'passed' }, { name: 'b.test.ts', status: 'passed' }],
    ...over,
  });

const CARGO_OK = ['running 3 tests', 'test a ... ok', 'test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.1s', '', 'running 2 tests', 'test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.0s'].join('\n');
const TAP = (pass, fail = 0, skipped = 0, cancelled = 0) => `TAP version 13\n# tests ${pass + fail + skipped + cancelled}\n# suites 0\n# pass ${pass}\n# fail ${fail}\n# cancelled ${cancelled}\n# skipped ${skipped}\n# todo 0\n# duration_ms 5\n`;

/** One passing step per required id, built through the real parsers. */
function passingSteps() {
  const raw = {
    merge: { exitCode: 0, counts: null, problems: [] },
    install: { exitCode: 0, counts: null, problems: [] },
    typecheck: { exitCode: 0, counts: null, problems: [] },
    'vitest:web': { exitCode: 0, ...parseVitestJson(vitest()) },
    'vitest:design-system': { exitCode: 0, ...parseVitestJson(vitest({ numTotalTests: 3, numPassedTests: 2, numPendingTests: 1 })) },
    cargo: { exitCode: 0, ...parseCargoTest(CARGO_OK) },
    'node-tests': { exitCode: 0, ...parseNodeTap(TAP(4)) },
    'bot-self-test': { exitCode: 0, ...parseBotSelfTest('ok\nall 6 self-tests passed\n') },
    'formal:show': { exitCode: 0, ...parseFormal('...\nRESULT: PASS (no violations)\n') },
    'formal:gm-guard': { exitCode: 0, ...parseFormal('RESULT: PASS (no violations)\n') },
    staleness: { exitCode: 0, counts: { findings: 0 }, problems: [] },
    'tree-clean': { exitCode: 0, counts: null, problems: [] },
    verify: { exitCode: 0, ...parseVerifyDrive('PASS gm-invites (10 pass, 0 fail)\nPASS lobby (86 pass, 0 fail)\n') },
  };
  raw['baseline-upkeep'] = { exitCode: 0, counts: null, problems: [], baseFloors: BASELINE, candidateBaseline: BASELINE,
    measuredSuites: Object.entries(raw).map(([id, s]) => ({ id, ...s, status: 'pass' })) };
  return REQUIRED_STEPS.map((id) => {
    const s = { id, ...raw[id] };
    return { ...s, ...evaluateStep(s, BASELINE) };
  });
}

function receipt(over = {}) {
  const steps = over.steps ?? passingSteps();
  const passed = steps.every((s) => s.status !== 'fail');
  return sealReceipt({
    schema: 'rr-merge-gate/1',
    target: { branch: 'feat/x' },
    headSha: HEAD,
    baseSha: BASE,
    mergeSha: MERGE,
    mergeTree: TREE,
    ranOnTree: TREE,
    baseline: { source: 'test', values: structuredClone(BASELINE) },
    allowances: {},
    steps,
    passed,
    exitCode: passed ? 0 : 1,
    ...over,
  });
}

const FACTS = { expectedHead: HEAD, currentHead: HEAD, currentBase: BASE, mergeTree: TREE, mergeParents: [BASE, HEAD] };
const step = (steps, id) => steps.find((s) => s.id === id);
/** Re-run the pass rule on edited steps and reseal, as a forger who copied the script would. */
const reseal = (r) => sealReceipt({ ...r });

// ---------------------------------------------------------------- parsers + pass rule

test('vitest: a suite that failed to load fails the step even with 0 failed and its tests skipped', () => {
  const text = vitest({
    numFailedTestSuites: 0, numPassedTests: 3, numFailedTests: 0, numPendingTests: 4, numTotalTests: 7, success: false,
    testResults: [{ name: 'a.test.ts', status: 'passed' }, { name: 'broken.test.ts', status: 'failed', message: 'Error: Failed to load url ./gone.ts\n at ...' }],
  });
  const parsed = parseVitestJson(text);
  assert.equal(parsed.counts.failed, 0);
  assert.equal(parsed.counts.failedSuites, 1);
  const r = evaluateStep({ id: 'vitest:web', exitCode: 0, ...parsed }, { 'vitest:web': { tests: 3, skipped: 4 } });
  assert.equal(r.status, 'fail');
  assert.match(r.reasons.join('\n'), /broken\.test\.ts \(Error: Failed to load url/);
  assert.match(r.reasons.join('\n'), /1 failed suite/);
});

test('vitest: unreadable report is a failure, not a pass', () => {
  const r = evaluateStep({ id: 'vitest:web', exitCode: 0, ...parseVitestJson('') }, BASELINE);
  assert.equal(r.status, 'fail');
});

test('skipped test: one more skip than the baseline fails, and the pass count drops with it', () => {
  const parsed = parseVitestJson(vitest({ numPassedTests: 2, numPendingTests: 1 }));
  const r = evaluateStep({ id: 'vitest:web', exitCode: 0, ...parsed }, BASELINE);
  assert.equal(r.status, 'fail');
  assert.ok(r.reasons.includes('skips rose above baseline (1 > 0)'));
  assert.ok(r.reasons.includes('passing tests fell below baseline (2 < 3)'));
});

test('removed test: fewer passing tests than the baseline fails', () => {
  const parsed = parseCargoTest('running 4 tests\ntest result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.1s\n');
  const r = evaluateStep({ id: 'cargo', exitCode: 0, ...parsed }, BASELINE);
  assert.deepEqual(r, { status: 'fail', reasons: ['passing tests fell below baseline (4 < 5)'] });
});

test('failing test: a broken assertion fails the step', () => {
  const parsed = parseNodeTap(TAP(3, 1));
  const r = evaluateStep({ id: 'node-tests', exitCode: 1, ...parsed }, BASELINE);
  assert.equal(r.status, 'fail');
  assert.ok(r.reasons.includes('1 failed'));
  assert.ok(r.reasons.includes('exit code 1'));
});

test('node: a cancelled test (file threw at load) is a failure', () => {
  const r = evaluateStep({ id: 'node-tests', exitCode: 1, ...parseNodeTap(TAP(4, 0, 0, 1)) }, BASELINE);
  assert.equal(r.status, 'fail');
  assert.match(r.reasons.join(';'), /1 test\(s\) cancelled/);
});

test('cargo: a test binary that crashed before its result line fails', () => {
  const parsed = parseCargoTest('running 3 tests\ntest result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0s\nrunning 2 tests\nerror: test failed, to rerun pass `--test api`\n');
  assert.match(parsed.problems.join(';'), /2 test binaries started but 1 reported/);
});

test('cargo: #[ignore] counts as a skip', () => {
  const parsed = parseCargoTest('running 5 tests\ntest result: ok. 4 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0s\n');
  assert.deepEqual(evaluateStep({ id: 'cargo', exitCode: 0, ...parsed }, BASELINE).reasons, ['passing tests fell below baseline (4 < 5)', 'skips rose above baseline (1 > 0)']);
});

test('more tests than the baseline pass; a suite with no baseline fails', () => {
  assert.equal(evaluateStep({ id: 'node-tests', exitCode: 0, ...parseNodeTap(TAP(9)) }, BASELINE).status, 'pass');
  assert.deepEqual(evaluateStep({ id: 'node-tests', exitCode: 0, ...parseNodeTap(TAP(9)) }, {}).reasons, ['no recorded baseline for node-tests']);
});

test('an allowance (Derek OK) lifts only the baseline rule for that suite', () => {
  const s = { id: 'cargo', exitCode: 0, ...parseCargoTest('running 4 tests\ntest result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0s\n') };
  assert.equal(evaluateStep(s, BASELINE, { cargo: 'dropped a duplicate test' }).status, 'pass');
  assert.equal(evaluateStep({ ...s, ...parseCargoTest('running 4 tests\ntest result: FAILED. 3 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0s\n') }, BASELINE, { cargo: 'x' }).status, 'fail');
});

test('formal, bot and verify parsers read their summary lines', () => {
  assert.deepEqual(parseFormal('RESULT: FAIL\n').problems, ['formal verification RESULT: FAIL']);
  assert.deepEqual(parseBotSelfTest('2 of 30 self-tests FAILED\n').counts, { passed: 28, failed: 2, skipped: 0 });
  const v = parseVerifyDrive('PASS lobby (86 pass, 0 fail)\nFAIL show (115 pass, 5 fail)\n');
  assert.equal(v.counts.passed, 1);
  assert.equal(v.counts.checksFailed, 5);
  assert.equal(evaluateStep({ id: 'verify', exitCode: 1, ...v }, BASELINE).status, 'fail');
});

test('baselines: the tightest of base file and base receipt wins', () => {
  assert.deepEqual(mergeBaselines({ cargo: { tests: 5, skipped: 2 } }, { cargo: { tests: 7, skipped: 3 }, x: { tests: 1, skipped: 0 } }), { cargo: { tests: 7, skipped: 2 }, x: { tests: 1, skipped: 0 } });
  assert.deepEqual(baselineFromReceipt(receipt()).cargo, { tests: 5, skipped: 0 });
});

test('receipt checker rejects added tests with an unchanged committed floor, then accepts the raised floor', () => {
  const facts = { expectedHead: HEAD, currentHead: HEAD, currentBase: BASE, mergeTree: TREE, mergeParents: [BASE, HEAD] };
  const steps = passingSteps();
  const suite = step(steps, 'vitest:web');
  suite.counts = { ...suite.counts, passed: 4, total: 4 };
  const upkeep = step(steps, 'baseline-upkeep');
  upkeep.candidateBaseline = structuredClone(BASELINE);
  Object.assign(upkeep, evaluateStep({ ...upkeep, measuredSuites: steps }, BASELINE));
  assert.equal(upkeep.status, 'fail');
  assert.match(checkReceipt(receipt({ steps }), facts).join('\n'), /baseline-upkeep failed: vitest:web: raise.*4/);
  upkeep.candidateBaseline['vitest:web'].tests = 4;
  Object.assign(upkeep, evaluateStep({ ...upkeep, measuredSuites: steps }, BASELINE));
  assert.deepEqual(checkReceipt(receipt({ steps }), { ...facts, candidateBaseline: upkeep.candidateBaseline }), []);
});

test('receipt upkeep cannot hide real suite counts or substitute floors absent from the merge tree', () => {
  const facts = { expectedHead: HEAD, currentHead: HEAD, currentBase: BASE, mergeTree: TREE, mergeParents: [BASE, HEAD] };
  const steps = passingSteps();
  step(steps, 'vitest:web').counts.passed = 4;
  const upkeep = step(steps, 'baseline-upkeep');
  upkeep.measuredSuites = [];
  assert.match(checkReceipt(receipt({ steps }), facts).join('\n'), /raise scripts\/merge-gate.baseline.json tests to at least 4/);
  assert.ok(checkReceipt(receipt(), { ...facts, candidateBaseline: {} }).includes('baseline-upkeep committed floors do not match the merge tree'));
});

test('receipt checker rejects a committed floor the run never met', () => {
  // 3 web tests pass; the merge tree commits a floor of 4, so the next gate would reject 3 passes.
  const steps = passingSteps();
  const upkeep = step(steps, 'baseline-upkeep');
  upkeep.candidateBaseline = structuredClone(BASELINE);
  upkeep.candidateBaseline['vitest:web'].tests = 4;
  const forged = checkReceipt(receipt({ steps }), { ...FACTS, candidateBaseline: upkeep.candidateBaseline }).join('\n');
  assert.match(forged, /baseline-upkeep failed: vitest:web: committed floor 4 is above the 3 passing tests this run measured/);
  Object.assign(upkeep, evaluateStep({ ...upkeep, measuredSuites: steps }, BASELINE));
  assert.equal(upkeep.status, 'fail');
  assert.notDeepEqual(checkReceipt(receipt({ steps }), { ...FACTS, candidateBaseline: upkeep.candidateBaseline }), []);
});

test('receipt checker rejects base floors that differ from the base commit\'s baseline file', () => {
  assert.deepEqual(checkReceipt(receipt(), { ...FACTS, baseFloors: BASELINE }), []);
  const lowerBase = structuredClone(BASELINE);
  lowerBase['vitest:web'].tests = 1;
  assert.ok(checkReceipt(receipt(), { ...FACTS, baseFloors: lowerBase }).includes('baseline-upkeep base floors do not match the base commit'));
});

// ---------------------------------------------------------------- receipt checker

test('a fresh passing receipt checks clean', () => {
  assert.deepEqual(checkReceipt(receipt(), FACTS), []);
});

test('stale head: the branch moved after the gate ran', () => {
  const p = checkReceipt(receipt(), { ...FACTS, currentHead: 'n'.repeat(40) });
  assert.equal(p.length, 1);
  assert.match(p[0], /^stale head: branch feat\/x is now at n{40}/);
});

test('stale base: origin/master moved after the gate ran', () => {
  assert.match(checkReceipt(receipt(), { ...FACTS, currentBase: 'c'.repeat(40) })[0], /^stale base/);
});

test('wrong head: the receipt file is for a different head than asked', () => {
  assert.match(checkReceipt(receipt(), { ...FACTS, expectedHead: 'n'.repeat(40) })[0], /receipt is for head h{40}/);
});

test('missing merge commit or a different tree is rejected', () => {
  assert.match(checkReceipt(receipt(), { ...FACTS, mergeTree: null }).join(';'), /is not in this repo/);
  assert.match(checkReceipt(receipt(), { ...FACTS, mergeTree: 'u'.repeat(40) }).join(';'), /merge commit tree is u{40}/);
  assert.match(checkReceipt(receipt(), { ...FACTS, mergeParents: [HEAD, BASE] }).join(';'), /expected base\+head/);
});

test('failed suite: a receipt whose vitest step had a failed suite is rejected', () => {
  const steps = passingSteps();
  const s = step(steps, 'vitest:web');
  Object.assign(s, parseVitestJson(vitest({ testResults: [{ name: 'a.test.ts', status: 'passed' }, { name: 'boom.test.ts', status: 'failed', message: 'SyntaxError' }] })));
  Object.assign(s, evaluateStep(s, BASELINE));
  const p = checkReceipt(receipt({ steps }), FACTS);
  assert.ok(p.some((x) => /^step vitest:web failed: .*boom\.test\.ts/.test(x)), p.join('\n'));
});

test('missing step: a receipt without the cargo step is rejected', () => {
  const steps = passingSteps().filter((s) => s.id !== 'cargo');
  assert.deepEqual(checkReceipt(receipt({ steps }), FACTS), ['missing step: cargo']);
});

test('hand-edited receipt: changing a count without the gate breaks the digest', () => {
  const r = receipt();
  step(r.steps, 'cargo').counts.passed = 500;
  const p = checkReceipt(r, FACTS);
  assert.ok(p.includes('digest mismatch: the receipt was edited after the gate wrote it'));
  assert.ok(p.some((x) => x.includes('raise scripts/merge-gate.baseline.json tests to at least 500')));
});

test('hand-edited receipt: flipping a failed step to "pass" is caught even with a recomputed digest', () => {
  const steps = passingSteps();
  const s = step(steps, 'node-tests');
  Object.assign(s, parseNodeTap(TAP(3, 1)), { exitCode: 1 });
  Object.assign(s, evaluateStep(s, BASELINE));
  const honest = receipt({ steps });
  assert.equal(honest.passed, false);
  const forged = reseal({ ...honest, steps: honest.steps.map((x) => (x.id === 'node-tests' ? { ...x, status: 'pass', reasons: [] } : x)), passed: true, exitCode: 0 });
  assert.equal(forged.digest, receiptDigest(forged));
  const p = checkReceipt(forged, FACTS);
  assert.ok(p.some((x) => x.startsWith('step node-tests says "pass" but its own counts say "fail"')), p.join('\n'));
  assert.ok(p.some((x) => x.startsWith('receipt verdict passed=true')), p.join('\n'));
});

test('hand-edited receipt: lowering the recorded baseline still has to match the digest', () => {
  const r = receipt();
  r.baseline.values.cargo.tests = 1;
  assert.match(checkReceipt(r, FACTS)[0], /^digest mismatch/);
});

test('--no-browser receipt is not mergeable unless explicitly allowed', () => {
  const steps = passingSteps().map((s) => (s.id === 'verify' ? { id: 'verify', skipped: '--no-browser', exitCode: null, counts: null, problems: [], status: 'skipped', reasons: ['--no-browser'] } : s));
  const r = receipt({ steps });
  assert.deepEqual(checkReceipt(r, FACTS), ['step verify was skipped (--no-browser); not mergeable']);
  assert.deepEqual(checkReceipt(r, FACTS, { allowNoBrowser: true }), []);
});

test('tests that ran on a tree other than the merge tree are rejected', () => {
  assert.match(checkReceipt(receipt({ ranOnTree: 'u'.repeat(40) }), FACTS)[0], /tests ran on tree u{40}/);
});

test('allowances are surfaced as notes and do not block on their own', () => {
  const r = receipt({ allowances: { cargo: 'Derek OK 2026-12-03' } });
  const p = checkReceipt(r, FACTS);
  assert.deepEqual(blocking(p), []);
  assert.match(p[0], /^NOTE allowance on cargo/);
});

// ---------------------------------------------------------------- browser slot

test('verify refuses to start while another rr-verify run or drive is live', () => {
  const runs = 'VERIFY_HOME  C:\\t\\rr-verify\nlive  20261203-1  pid 4242 (rewind-rumble-server.exe)  GM :50001  submit :50002\nlive  20261203-0  pid 77 (gone)  GM :1  submit :2\nproof 20261203-1  lobby\n';
  assert.deepEqual(verifyBusyReasons(runs, []), ['rr-verify run 20261203-1 is live (pid 4242)']);
  assert.deepEqual(verifyBusyReasons('', [{ pid: 9, cmd: 'node C:\\x\\rr-verify.mjs drive all --run-id y' }]), ['another rr-verify process is running: pid 9 node C:\\x\\rr-verify.mjs drive all --run-id y']);
  assert.deepEqual(verifyBusyReasons(runs.replace('rewind-rumble-server.exe', 'gone'), []), []);
});

// ---------------------------------------------------------------- worktree cleanup

/** A repo plus a detached worktree whose ignored node_modules holds a pnpm-style junction. */
function repoWithWorktree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-gate-wt-'));
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  g(repo, 'init', '-q');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  g(repo, 'add', '.');
  g(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init');
  const wt = path.join(root, 'wt');
  g(repo, 'worktree', 'add', '-q', '--detach', wt);
  const outside = path.join(root, 'outside-store');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'keep.js'), 'x');
  fs.mkdirSync(path.join(wt, 'node_modules', '.pnpm', 'pkg@1'), { recursive: true });
  fs.symlinkSync(outside, path.join(wt, 'node_modules', 'pkg'), 'junction');
  return { root, repo, wt, outside, worktrees: () => g(repo, 'worktree', 'list') };
}

test('cleanup: a worktree with pnpm junctions in node_modules is removed, without following the junction', () => {
  const t = repoWithWorktree();
  try {
    const r = removeWorktree(t.wt, t.repo);
    assert.deepEqual(r, { removed: true, reason: null });
    assert.equal(fs.existsSync(t.wt), false);
    assert.equal(t.worktrees().trim().split('\n').length, 1, 'only the main worktree is left registered');
    assert.equal(fs.readFileSync(path.join(t.outside, 'keep.js'), 'utf8'), 'x');
  } finally {
    fs.rmSync(t.root, { recursive: true, force: true });
  }
});

test('cleanup: a worktree with untracked or modified files is left alone for a human', () => {
  const t = repoWithWorktree();
  try {
    fs.writeFileSync(path.join(t.wt, 'stray.txt'), 'made by a test');
    const r = removeWorktree(t.wt, t.repo);
    assert.equal(r.removed, false);
    assert.match(r.reason, /stray\.txt/);
    assert.ok(fs.existsSync(path.join(t.wt, 'node_modules', 'pkg')));
  } finally {
    execFileSync('git', ['worktree', 'prune'], { cwd: t.repo });
    fs.rmSync(t.root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- cargo target dir

test('cargo target: an inherited CARGO_TARGET_DIR is used, resolved to an absolute path, and marked shared', () => {
  const shared = path.join(os.tmpdir(), 'shared-cargo-target');
  assert.deepEqual(resolveCargoTarget('/gate', { CARGO_TARGET_DIR: shared }), { dir: path.resolve(shared), shared: true });
  assert.deepEqual(resolveCargoTarget('/gate', { CARGO_TARGET_DIR: 'rel-target' }), { dir: path.resolve('rel-target'), shared: true });
  assert.ok(path.isAbsolute(resolveCargoTarget('/gate', { CARGO_TARGET_DIR: 'rel-target' }).dir));
});

test('cargo target: unset, empty or blank CARGO_TARGET_DIR falls back to the gate-owned <workRoot>/cargo-target', () => {
  const own = { dir: path.join(path.resolve('/gate'), 'cargo-target'), shared: false };
  assert.deepEqual(resolveCargoTarget('/gate', {}), own);
  assert.deepEqual(resolveCargoTarget('/gate', { CARGO_TARGET_DIR: '' }), own);
  assert.deepEqual(resolveCargoTarget('/gate', { CARGO_TARGET_DIR: '   ' }), own);
});

test('cargo target: cleanup never sweeps processes in a shared dir, only gate-owned paths', () => {
  const shared = resolveCargoTarget('/gate', { CARGO_TARGET_DIR: '/caches/cargo-target' });
  assert.deepEqual(gateOwnedPaths({ wt: '/gate/wt-1', cargoTarget: shared, serverBinDir: '/gate/bin/1' }), ['/gate/wt-1', '/gate/bin/1']);
  const own = resolveCargoTarget('/gate', {});
  assert.deepEqual(gateOwnedPaths({ wt: '/gate/wt-1', cargoTarget: own, serverBinDir: null }), ['/gate/wt-1', own.dir]);
});

test('cargo target: removing the gate worktree and its binary copy leaves a shared target dir intact', () => {
  const t = repoWithWorktree();
  try {
    const shared = path.join(t.root, 'shared-target');
    const exe = process.platform === 'win32' ? 'rewind-rumble-server.exe' : 'rewind-rumble-server';
    fs.mkdirSync(path.join(shared, 'debug'), { recursive: true });
    fs.writeFileSync(path.join(shared, 'debug', exe), 'built from the gate merge');
    const bin = snapshotServerBin(shared, path.join(t.root, 'bin', 'gate-1'));
    // Another checkout's build overwrites the shared binary: the gate's copy is unaffected.
    fs.writeFileSync(path.join(shared, 'debug', exe), 'built from another checkout');
    assert.equal(fs.readFileSync(bin.path, 'utf8'), 'built from the gate merge');
    assert.equal(bin.from, path.join(shared, 'debug', exe));
    assert.match(bin.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(removeWorktree(t.wt, t.repo), { removed: true, reason: null });
    assert.equal(fs.readFileSync(path.join(shared, 'debug', exe), 'utf8'), 'built from another checkout');
  } finally {
    fs.rmSync(t.root, { recursive: true, force: true });
  }
});
