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
    for (const suite of step.measuredSuites ?? []) {
      if (!COUNTED_STEPS.includes(suite.id) || suite.status !== 'pass') continue;
      const passed = suite.counts?.passed;
      if (!Number.isSafeInteger(passed) || passed < 0) {
        reasons.push(`${suite.id}: invalid measured passing count`);
        continue;
      }
      const prior = baseline[suite.id]?.tests;
      const candidate = step.candidateBaseline?.[suite.id];
      if (!candidate || !Number.isSafeInteger(candidate.tests) || candidate.tests < 0 || !Number.isSafeInteger(candidate.skipped) || candidate.skipped < 0) {
        reasons.push(`${suite.id}: record valid tests/skipped floors in scripts/merge-gate.baseline.json`);
        continue;
      }
      const allowance = allowances[suite.id];
      const committed = step.baseFloors?.[suite.id];
      if (committed && (candidate.tests < committed.tests || candidate.skipped > committed.skipped) && !(typeof allowance === 'string' && allowance.trim())) {
        reasons.push(`${suite.id}: lowering a test floor or raising a skip ceiling requires Derek's explicit approval recorded with --allow-drop`);
      }
      if (candidate.tests > passed) {
        reasons.push(`${suite.id}: committed floor ${candidate.tests} is above the ${passed} passing tests this run measured; set it to at most ${passed}`);
      }
      const skippedNow = suite.counts?.skipped;
      if (Number.isSafeInteger(skippedNow) && candidate.skipped < skippedNow) {
        reasons.push(`${suite.id}: committed skip ceiling ${candidate.skipped} is below the ${skippedNow} skips this run measured; set it to at least ${skippedNow}`);
      }
      if (Number.isSafeInteger(prior) && passed > prior) {
        const floor = step.candidateBaseline?.[suite.id]?.tests;
        if (!Number.isSafeInteger(floor) || floor < passed) {
          reasons.push(`${suite.id}: raise scripts/merge-gate.baseline.json tests to at least ${passed} (${passed - prior} added passing tests)`);
        }
      }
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
 * `--print-baseline` prints exactly this, so a floor bump is a copy, never a hand reformat (e245ff9, b4b485d,
 * 0f2cac2 and d289ee0 only restored the format or stripped a BOM).
 */
export function formatBaseline(suites) {
  const rows = Object.entries(suites).map(([id, b]) => `    ${JSON.stringify(id)}: { "tests": ${b.tests}, "skipped": ${b.skipped} }`);
  return `{\n  "suites": {\n${rows.join(',\n')}\n  }\n}\n`;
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
  const upkeep = byId.get('baseline-upkeep');
  if (upkeep && facts.candidateBaseline !== undefined && canonicalJson(upkeep.candidateBaseline) !== canonicalJson(facts.candidateBaseline)) {
    p.push('baseline-upkeep committed floors do not match the merge tree');
  }
  if (upkeep && facts.baseFloors !== undefined && canonicalJson(upkeep.baseFloors ?? null) !== canonicalJson(facts.baseFloors)) {
    p.push('baseline-upkeep base floors do not match the base commit');
  }
  for (const s of steps) {
    const input = s.id === 'baseline-upkeep' ? { ...s, measuredSuites: steps.filter((x) => COUNTED_STEPS.includes(x.id)) } : s;
    const again = evaluateStep(input, r.baseline?.values ?? {}, r.allowances ?? {});
    if (again.status !== s.status) p.push(`step ${s.id} says "${s.status}" but its own counts say "${again.status}" (${again.reasons.join('; ')})`);
    if (again.status === 'fail') p.push(`step ${s.id} failed: ${again.reasons.join('; ')}`);
    if (again.status === 'skipped' && !(s.id === 'verify' && allowNoBrowser)) p.push(`step ${s.id} was skipped (${again.reasons.join('; ')}); not mergeable`);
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
