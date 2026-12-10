// merge-gate-lib.mjs: the pure half of scripts/merge-gate.mjs. Parsers for each suite's
// machine-readable output, the pass/fail rule for a step, and the receipt digest + checker.
// No git, no processes, no file system: everything here is unit-tested by merge-gate.test.mjs.

import crypto from 'node:crypto';

export const SCHEMA = 'rr-merge-gate/1';

// Every receipt must carry these steps, in this order (tree-clean runs after verify has built
// and driven the tree). `verify` may be "skipped" only on a --no-browser run, and such a
// receipt is never mergeable (checkReceipt rejects it by default).
export const REQUIRED_STEPS = [
  'merge',
  'install',
  'typecheck',
  'lint',
  'vitest:web',
  'vitest:design-system',
  'cargo',
  'node-tests',
  'bot-self-test',
  'formal:show',
  'formal:gm-guard',
  'staleness',
  'verify',
  'baseline-upkeep',
  'tree-clean',
];

// Suites whose counts are compared with the recorded baseline (fewer tests or more skips fail).
export const COUNTED_STEPS = ['vitest:web', 'vitest:design-system', 'cargo', 'node-tests', 'bot-self-test', 'verify'];

/** The committed baseline. The merge gate is the only writer; a PR that changes it is a hand edit. */
export const BASELINE_PATH = 'scripts/merge-gate.baseline.json';

// ---------------------------------------------------------------- parsers
// Each returns { counts, problems }. A parser that cannot find its machine-readable result
// reports a problem, so "no output" is a failure, never a silent pass.

/** Vitest `--reporter=json`. A suite that failed to load (import/setup error) can report its
 *  tests as skipped with 0 failed; it still counts as a failed suite. */
export function parseVitestJson(text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch (e) {
    return { counts: null, problems: [`vitest JSON report unreadable: ${e.message}`] };
  }
  const files = Array.isArray(j.testResults) ? j.testResults : [];
  const brokenFiles = files.filter((f) => f.status !== 'passed');
  const failedSuites = Math.max(Number(j.numFailedTestSuites) || 0, brokenFiles.length);
  const counts = {
    passed: Number(j.numPassedTests) || 0,
    failed: Number(j.numFailedTests) || 0,
    skipped: (Number(j.numPendingTests) || 0) + (Number(j.numTodoTests) || 0),
    total: Number(j.numTotalTests) || 0,
    suites: Number(j.numTotalTestSuites) || files.length,
    failedSuites,
  };
  const problems = [];
  if (j.success !== true) problems.push('vitest reported success=false');
  for (const f of brokenFiles) {
    const msg = String(f.message || '').split('\n')[0].slice(0, 200);
    problems.push(`suite ${f.status ?? 'unknown'}: ${f.name}${msg ? ` (${msg})` : ''}`);
  }
  if (files.length === 0) problems.push('vitest ran no test files');
  return { counts, problems };
}

/** `cargo test` text. Sums every "test result:" line and checks each binary's "running N tests"
 *  against its result, so a test binary that crashed mid-run is caught. */
export function parseCargoTest(text) {
  const running = [...text.matchAll(/^running (\d+) tests?$/gm)].map((m) => Number(m[1]));
  const results = [...text.matchAll(/^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out/gm)];
  const problems = [];
  if (results.length === 0) return { counts: null, problems: ['no "test result:" line (did it compile?)'] };
  const counts = { passed: 0, failed: 0, skipped: 0, binaries: results.length, filteredOut: 0 };
  for (const m of results) {
    counts.passed += Number(m[2]);
    counts.failed += Number(m[3]);
    counts.skipped += Number(m[4]);
    counts.filteredOut += Number(m[6]);
    if (m[1] !== 'ok') problems.push(`a test binary reported FAILED`);
  }
  if (running.length !== results.length) problems.push(`${running.length} test binaries started but ${results.length} reported a result (crash?)`);
  else {
    const started = running.reduce((a, b) => a + b, 0);
    const finished = counts.passed + counts.failed + counts.skipped;
    if (started !== finished) problems.push(`${started} tests started but ${finished} reported`);
  }
  if (counts.filteredOut > 0) problems.push(`${counts.filteredOut} tests filtered out (the gate runs the full set)`);
  return { counts, problems };
}

/** `node --test --test-reporter=tap` summary block. Cancelled tests (a file that threw at load,
 *  a timeout) count as failures. */
export function parseNodeTap(text) {
  const n = (k) => {
    const m = text.match(new RegExp(`^# ${k} (\\d+)$`, 'm'));
    return m ? Number(m[1]) : null;
  };
  const tests = n('tests');
  if (tests === null) return { counts: null, problems: ['no TAP summary ("# tests N")'] };
  const counts = { passed: n('pass') ?? 0, failed: (n('fail') ?? 0) + (n('cancelled') ?? 0), skipped: (n('skipped') ?? 0) + (n('todo') ?? 0), total: tests };
  const problems = [];
  if ((n('cancelled') ?? 0) > 0) problems.push(`${n('cancelled')} test(s) cancelled`);
  if (tests === 0) problems.push('node --test ran no tests');
  return { counts, problems };
}

/** `node scripts/playtest-bots.mjs --self-test`: "all N self-tests passed" or "F of N self-tests FAILED". */
export function parseBotSelfTest(text) {
  const ok = text.match(/^all (\d+) self-tests passed$/m);
  if (ok) return { counts: { passed: Number(ok[1]), failed: 0, skipped: 0 }, problems: [] };
  const bad = text.match(/^(\d+) of (\d+) self-tests FAILED$/m);
  if (bad) return { counts: { passed: Number(bad[2]) - Number(bad[1]), failed: Number(bad[1]), skipped: 0 }, problems: [] };
  return { counts: null, problems: ['no self-test summary line'] };
}

/** verification/run.ps1: the explorer ends with "RESULT: PASS ..." or "RESULT: FAIL". */
export function parseFormal(text) {
  const m = [...text.matchAll(/^RESULT: (PASS|FAIL)\b(.*)$/gm)];
  if (m.length === 0) return { counts: null, problems: ['no "RESULT:" line'] };
  const last = m[m.length - 1];
  return { counts: { result: last[1] + last[2] }, problems: last[1] === 'PASS' ? [] : ['formal verification RESULT: FAIL'] };
}

/** test-staleness.mjs --json output. */
export function parseStaleness(text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch (e) {
    return { counts: null, problems: [`staleness JSON unreadable: ${e.message}`] };
  }
  const findings = Array.isArray(j.findings) ? j.findings : [];
  return {
    counts: { findings: findings.length, testFilesScanned: j.testFilesScanned ?? null, growth: j.growth ?? null },
    problems: findings.slice(0, 20).map((f) => `${f.file}:${f.line} [${f.check}] ${f.message}`),
  };
}

/** `rr-verify drive all` summary lines: "PASS lobby (86 pass, 0 fail)". passed/failed count
 *  journeys; checks are kept for the record. */
export function parseVerifyDrive(text) {
  const rows = [...text.matchAll(/^(PASS|FAIL)\s+(\S+) \((\d+) pass, (\d+) fail\)$/gm)];
  if (rows.length === 0) return { counts: null, problems: ['no journey summary lines'] };
  const journeys = rows.map((r) => ({ journey: r[2], verdict: r[1], checksPassed: Number(r[3]), checksFailed: Number(r[4]) }));
  const counts = {
    passed: journeys.filter((j) => j.verdict === 'PASS').length,
    failed: journeys.filter((j) => j.verdict !== 'PASS').length,
    skipped: 0,
    checksPassed: journeys.reduce((a, j) => a + j.checksPassed, 0),
    checksFailed: journeys.reduce((a, j) => a + j.checksFailed, 0),
    journeys,
  };
  return { counts, problems: journeys.filter((j) => j.verdict !== 'PASS').map((j) => `journey ${j.journey} FAIL (${j.checksFailed} failed checks)`) };
}

// ---------------------------------------------------------------- the pass rule

/**
 * Decide a step's status from its raw facts. The receipt stores the raw facts and the checker
 * re-runs this, so a hand-edited status is caught even when the digest was recomputed.
 * step: { id, exitCode, counts, problems, skipped? }  baseline: { [id]: { tests, skipped } }
 * allowances: { [id]: reason } lets Derek approve a lower count or extra skips for one suite.
 *
 * baseline-upkeep does not ask a human to edit the baseline file. The merge tree must still
 * carry the base commit's floors (a different file is a hand edit). ratchetFloors says what
 * the gate commits on top of a passing merge: test floors only rise, skip ceilings only
 * rise with an allowance.
 */
export function evaluateStep(step, baseline = {}, allowances = {}) {
  if (step.skipped) return { status: 'skipped', reasons: [step.skipped] };
  const reasons = [...(step.problems ?? [])];
  if (step.exitCode !== 0) reasons.push(`exit code ${step.exitCode}`);
  const c = step.counts;
  if (step.id === 'baseline-upkeep') {
    if (!Array.isArray(step.measuredSuites)) reasons.push('missing measured suites for baseline upkeep');
    // Lowering is judged against the floors committed at the base commit (null: the base has no
    // file yet). A base receipt's measured counts are not committed floors, so a PR is never
    // told it lowered a floor that nobody committed.
    if (step.baseFloors === undefined) reasons.push('missing base branch floors for baseline upkeep');
    else {
      const hand = handEditedBaseline(step.baseFloors, step.candidateBaseline);
      if (hand) reasons.push(hand);
      for (const problem of ratchetFloors(step.baseFloors, step.measuredSuites ?? [], allowances).problems) reasons.push(problem);
    }
  }
  if (COUNTED_STEPS.includes(step.id)) {
    if (!c) reasons.push('no machine-readable counts');
    else {
      if (c.failed > 0) reasons.push(`${c.failed} failed`);
      if (c.failedSuites > 0) reasons.push(`${c.failedSuites} failed suite(s)`);
      const b = baseline[step.id];
      const allowed = allowances[step.id];
      if (!b) reasons.push(`no recorded baseline for ${step.id}`);
      else if (!allowed) {
        if (c.passed < b.tests) reasons.push(`passing tests fell below baseline (${c.passed} < ${b.tests})`);
        if (c.skipped > b.skipped) reasons.push(`skips rose above baseline (${c.skipped} > ${b.skipped})`);
      }
    }
  }
  return { status: reasons.length ? 'fail' : 'pass', reasons };
}

/** Tightest of several baselines: the highest test floor, the lowest skip ceiling. */
export function mergeBaselines(...sources) {
  const out = {};
  for (const src of sources.filter(Boolean)) {
    for (const [id, b] of Object.entries(src)) {
      if (!b || typeof b.tests !== 'number' || typeof b.skipped !== 'number') continue;
      out[id] = out[id] ? { tests: Math.max(out[id].tests, b.tests), skipped: Math.min(out[id].skipped, b.skipped) } : { tests: b.tests, skipped: b.skipped };
    }
  }
  return out;
}

/** The counts a passing receipt proves, as a baseline for the next gate. */
export function baselineFromReceipt(r) {
  const out = {};
  for (const s of r.steps ?? []) {
    if (COUNTED_STEPS.includes(s.id) && s.counts && s.status === 'pass') out[s.id] = { tests: s.counts.passed, skipped: s.counts.skipped };
  }
  return out;
}

/**
 * The committed text of scripts/merge-gate.baseline.json: one line per suite, no BOM, LF, trailing newline.
 * The gate writes this exact text when it ratchets floors. A hand reformat fails the format check
 * (e245ff9, b4b485d, 0f2cac2 and d289ee0 only restored the format or stripped a BOM).
 */
export function formatBaseline(suites) {
  const rows = Object.entries(suites).map(([id, b]) => `    ${JSON.stringify(id)}: { "tests": ${b.tests}, "skipped": ${b.skipped} }`);
  return `{\n  "suites": {\n${rows.join(',\n')}\n  }\n}\n`;
}

const floorNumbers = (b) => b && Number.isSafeInteger(b.tests) && b.tests >= 0 && Number.isSafeInteger(b.skipped) && b.skipped >= 0;

/**
 * The merge tree's baseline compared with the base commit's. Same suites means the PR left the
 * file alone. null base and null candidate is a bootstrap (the gate creates the file).
 * Returns a problem string, or null when the file was not edited by hand.
 */
export function handEditedBaseline(baseFloors, candidateBaseline) {
  if (baseFloors === null) {
    if (candidateBaseline != null) return `${BASELINE_PATH} was added by hand; the merge gate writes it when a passing merge measures the suites`;
    return null;
  }
  if (candidateBaseline == null || canonicalJson(candidateBaseline) !== canonicalJson(baseFloors)) {
    return `${BASELINE_PATH} differs from the base commit; the merge gate raises floors when the run passes, so revert the hand edit`;
  }
  return null;
}

/**
 * Floors the gate commits after a passing merge. Test floors rise to the measured passing
 * count and never fall. Skip ceilings stay put. Derek's `--allow-drop` reason for a suite
 * sets that suite to the measured tests and skips, which is the only way down (or the only
 * way a skip ceiling rises). Suites that did not pass keep their committed floors.
 * baseFloors null builds the file from the passing measurements (bootstrap).
 * Returns { suites, text, changes, problems }. problems means do not commit.
 */
export function ratchetFloors(baseFloors, measuredSuites, allowances = {}) {
  if (baseFloors === undefined) return { suites: null, text: null, changes: [], problems: ['missing base branch floors for baseline upkeep'] };
  if (baseFloors !== null && (typeof baseFloors !== 'object' || Array.isArray(baseFloors))) {
    return { suites: null, text: null, changes: [], problems: ['base branch floors are not an object'] };
  }
  const problems = [];
  const measured = new Map();
  for (const suite of measuredSuites ?? []) {
    if (COUNTED_STEPS.includes(suite.id)) measured.set(suite.id, suite);
  }
  const ids = [...COUNTED_STEPS];
  for (const id of Object.keys(baseFloors ?? {})) if (!ids.includes(id)) ids.push(id);
  const suites = {};
  for (const id of ids) {
    const base = baseFloors?.[id];
    const hasBase = floorNumbers(base);
    if (base && !hasBase) {
      problems.push(`${id}: record valid tests/skipped floors in ${BASELINE_PATH}`);
      continue;
    }
    const suite = measured.get(id);
    if (!suite || suite.status !== 'pass') {
      if (hasBase) suites[id] = { tests: base.tests, skipped: base.skipped };
      continue;
    }
    const passed = suite.counts?.passed;
    const skipped = suite.counts?.skipped;
    if (!Number.isSafeInteger(passed) || passed < 0 || !Number.isSafeInteger(skipped) || skipped < 0) {
      problems.push(`${id}: invalid measured passing count`);
      if (hasBase) suites[id] = { tests: base.tests, skipped: base.skipped };
      continue;
    }
    const allowed = typeof allowances[id] === 'string' && allowances[id].trim();
    if (!hasBase) {
      suites[id] = { tests: passed, skipped };
      continue;
    }
    if (passed < base.tests && !allowed) problems.push(`${id}: refusing to lower the test floor from ${base.tests} to ${passed} without Derek's explicit approval recorded with --allow-drop`);
    if (skipped > base.skipped && !allowed) problems.push(`${id}: refusing to raise the skip ceiling from ${base.skipped} to ${skipped} without Derek's explicit approval recorded with --allow-drop`);
    // A refusal keeps the committed numbers. Math.max is the ratchet; the allowance is the override.
    suites[id] = allowed ? { tests: passed, skipped } : { tests: Math.max(base.tests, passed), skipped: base.skipped };
  }
  const changes = Object.keys(suites).filter((id) => {
    const base = baseFloors?.[id];
    return !floorNumbers(base) || base.tests !== suites[id].tests || base.skipped !== suites[id].skipped;
  });
  return { suites, text: formatBaseline(suites), changes, problems };
}

/** The ratchet implied by a receipt's measured steps and the base floors it recorded. */
export function floorRatchetFromReceipt(r) {
  const steps = Array.isArray(r?.steps) ? r.steps : [];
  const upkeep = steps.find((s) => s.id === 'baseline-upkeep');
  if (!upkeep) return null;
  return ratchetFloors(upkeep.baseFloors, steps.filter((s) => COUNTED_STEPS.includes(s.id)), r.allowances ?? {});
}

/** Commit subject the gate uses for a floor ratchet. */
export function floorCommitMessage(baseFloors, ratchet) {
  const lines = ratchet.changes.map((id) => {
    const from = baseFloors?.[id];
    const to = ratchet.suites[id];
    const skips = floorNumbers(from) && from.skipped !== to.skipped ? `, skipped ${from.skipped} -> ${to.skipped}` : '';
    return `${id}: tests ${from?.tests ?? 'none'} -> ${to.tests}${skips}`;
  });
  return `merge-gate: ratchet test floors\n\n${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------- digest

export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** sha256 over the canonical receipt (minus `digest`) plus the merge commit's tree SHA. */
export function receiptDigest(receipt) {
  const { digest: _omit, ...body } = receipt;
  return crypto.createHash('sha256').update(canonicalJson(body)).update('\n').update(String(receipt.mergeTree ?? '')).digest('hex');
}

export function sealReceipt(receipt) {
  return { ...receipt, digest: receiptDigest(receipt) };
}

// ---------------------------------------------------------------- checker

/**
 * Validate a receipt against the live repo. `facts` are read by the caller from git:
 *   expectedHead  the head SHA the CoS wants to merge (the receipt file name)
 *   currentHead   what the PR/branch points at now (null if unknown)
 *   currentBase   origin/master now
 *   mergeTree     `git rev-parse <mergeSha>^{tree}` now (null if the commit is missing)
 *   mergeParents  `git rev-parse <mergeSha>^1 <mergeSha>^2` now
 *   candidateBaseline / baseFloors  the baseline file's suites at the merge / base commit
 * Returns a list of problems; empty means mergeable.
 */
export function checkReceipt(r, facts, { allowNoBrowser = false } = {}) {
  const p = [];
  if (!r || typeof r !== 'object') return ['receipt is not a JSON object'];
  if (r.schema !== SCHEMA) p.push(`schema is ${JSON.stringify(r.schema)}, expected ${SCHEMA}`);
  if (r.digest !== receiptDigest(r)) p.push('digest mismatch: the receipt was edited after the gate wrote it');
  if (facts.expectedHead && r.headSha !== facts.expectedHead) p.push(`receipt is for head ${r.headSha}, not ${facts.expectedHead}`);
  if (facts.currentHead && facts.currentHead !== r.headSha) p.push(`stale head: ${describeTarget(r)} is now at ${facts.currentHead}, the receipt gated ${r.headSha}`);
  if (facts.currentBase !== r.baseSha) p.push(`stale base: origin/master is now ${facts.currentBase}, the receipt merged onto ${r.baseSha}; re-run the gate`);
  if (!facts.mergeTree) p.push(`merge commit ${r.mergeSha} is not in this repo`);
  else {
    if (facts.mergeTree !== r.mergeTree) p.push(`merge commit tree is ${facts.mergeTree}, the receipt says ${r.mergeTree}`);
    const want = [r.baseSha, r.headSha].join(' ');
    if ((facts.mergeParents ?? []).join(' ') !== want) p.push(`merge commit parents are ${(facts.mergeParents ?? []).join(' ')}, expected base+head ${want}`);
  }
  if (r.ranOnTree && r.ranOnTree !== r.mergeTree) p.push(`tests ran on tree ${r.ranOnTree}, not the merge tree ${r.mergeTree}`);

  const steps = Array.isArray(r.steps) ? r.steps : [];
  const byId = new Map(steps.map((s) => [s.id, s]));
  for (const id of REQUIRED_STEPS) if (!byId.has(id)) p.push(`missing step: ${id}`);
  const measured = steps.filter((x) => COUNTED_STEPS.includes(x.id));
  const upkeep = byId.get('baseline-upkeep');
  if (upkeep && facts.candidateBaseline !== undefined && canonicalJson(upkeep.candidateBaseline ?? null) !== canonicalJson(facts.candidateBaseline)) {
    p.push('baseline-upkeep committed floors do not match the merge tree');
  }
  if (upkeep && facts.baseFloors !== undefined && canonicalJson(upkeep.baseFloors ?? null) !== canonicalJson(facts.baseFloors)) {
    p.push('baseline-upkeep base floors do not match the base commit');
  }
  let upkeepEval = null;
  for (const s of steps) {
    const input = s.id === 'baseline-upkeep' ? { ...s, measuredSuites: measured } : s;
    const again = evaluateStep(input, r.baseline?.values ?? {}, r.allowances ?? {});
    if (s.id === 'baseline-upkeep') upkeepEval = again;
    if (again.status !== s.status) p.push(`step ${s.id} says "${s.status}" but its own counts say "${again.status}" (${again.reasons.join('; ')})`);
    if (again.status === 'fail') p.push(`step ${s.id} failed: ${again.reasons.join('; ')}`);
    if (again.status === 'skipped' && !(s.id === 'verify' && allowNoBrowser)) p.push(`step ${s.id} was skipped (${again.reasons.join('; ')}); not mergeable`);
  }
  // A mergeable receipt (every step passed) owes the tree a ratchet. The floor commit, when
  // floors moved, has the merge as its only parent and changes only the baseline file.
  // A failed or skipped run does not: the gate writes the commit only after a fully passing merge.
  const mergeableRun = r.passed === true && steps.every((s) => s.status === 'pass');
  if (upkeep && upkeepEval?.status === 'pass' && mergeableRun) {
    const ratchet = ratchetFloors(upkeep.baseFloors, measured, r.allowances ?? {});
    if (canonicalJson(r.floorBaseline ?? null) !== canonicalJson(ratchet.suites)) {
      p.push('floor baseline does not match the ratchet of the measured counts');
    } else if (facts.floorBaseline !== undefined && canonicalJson(facts.floorBaseline) !== canonicalJson(r.floorBaseline ?? null)) {
      p.push('floor baseline on the floor commit does not match the receipt');
    }
    if (ratchet.changes.length === 0) {
      if (r.floorSha !== r.mergeSha) p.push('floor commit is present but the measured counts did not move a floor');
    } else if (!r.floorSha || r.floorSha === r.mergeSha) {
      p.push('measured counts moved a floor but the receipt has no floor commit on top of the merge');
    } else {
      if (!Array.isArray(facts.floorParents) || facts.floorParents.join(' ') !== r.mergeSha) {
        p.push(`floor commit parents are ${(facts.floorParents ?? []).join(' ') || 'unknown'}, expected ${r.mergeSha}`);
      }
      if (!Array.isArray(facts.floorPaths) || facts.floorPaths.join('\n') !== BASELINE_PATH) {
        p.push(`floor commit must change only ${BASELINE_PATH}`);
      }
    }
  }
  const anyFail = steps.some((s) => evaluateStep(s.id === 'baseline-upkeep' ? { ...s, measuredSuites: steps.filter((x) => COUNTED_STEPS.includes(x.id)) } : s, r.baseline?.values ?? {}, r.allowances ?? {}).status === 'fail');
  if (r.passed !== !anyFail || (r.passed && r.exitCode !== 0)) p.push(`receipt verdict passed=${r.passed} exitCode=${r.exitCode} disagrees with its steps`);
  for (const [id, why] of Object.entries(r.allowances ?? {})) p.push(`NOTE allowance on ${id}: ${why} (needs Derek's explicit OK)`);
  return p;
}

/** Problems that block a merge (allowance NOTEs are informational). */
export const blocking = (problems) => problems.filter((x) => !x.startsWith('NOTE '));

export function describeTarget(r) {
  const t = r.target ?? {};
  if (t.pr) return `PR #${t.pr}`;
  return t.branch ? `branch ${t.branch}${t.local ? ' (local)' : ''}` : 'the target';
}

/** Markdown for the PR comment. */
export function receiptMarkdown(r, receiptPath) {
  const rows = r.steps.map((s) => {
    const c = s.counts;
    const counts = c && 'passed' in c ? `${c.passed} pass / ${c.failed} fail / ${c.skipped} skip${c.failedSuites ? ` / ${c.failedSuites} failed suites` : ''}` : c?.result ?? (c?.findings !== undefined ? `${c.findings} findings` : '');
    return `| ${s.id} | ${s.status} | ${s.exitCode ?? ''} | ${counts} | ${s.status === 'pass' ? '' : (s.reasons ?? []).join('; ').replace(/\|/g, '\\|').slice(0, 300)} |`;
  });
  return [
    `### merge-gate ${r.passed ? (r.steps.some((s) => s.status === 'skipped') ? 'PASSED (incomplete: a step was skipped, not mergeable)' : 'PASSED') : 'FAILED'}`,
    '',
    `- head \`${r.headSha}\` · base \`${r.baseSha}\` (origin/master) · merge \`${r.mergeSha ?? 'none'}\` · tree \`${r.mergeTree ?? 'none'}\``,
    `- fast-forward \`${r.floorSha ?? r.mergeSha ?? 'none'}\`${r.floorSha && r.mergeSha && r.floorSha !== r.mergeSha ? ' (floor ratchet committed on the merge)' : ''}`,
    `- gate script \`${r.gate?.gitSha}\`${r.gate?.dirty ? ' (dirty checkout)' : ''} · ${r.startedAt} -> ${r.finishedAt}`,
    `- baseline: ${r.baseline?.source}`,
    ...(r.cargoTarget ? [`- cargo target \`${r.cargoTarget}\` (gate-owned)`] : []),
    r.verifyRun ? `- verify run \`${r.verifyRun.runId}\`, evidence \`${r.verifyRun.evidenceDir}\`` : '- verify: not run',
    `- receipt \`${receiptPath}\` · digest \`${r.digest}\``,
    '',
    '| step | status | exit | counts | reasons |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}
