// The merge gate's node-tests step runs this file: every scripts/checks rule must be clean on this tree, and the
// known-instance record may only hold instances the rules also find on origin/master. Rule-specific proofs live
// beside it in scripts/checks/<rule>.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadTree, rulePaths, fixtureTree, runRules, ratchetProblems, readKnown, baseCounts } from './lib.mjs';
import { RULES } from './rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASE = 'origin/master';

test('every scripts/checks rule is clean on this tree (pnpm check:rules prints the same report)', () => {
  const tree = loadTree(ROOT, null, rulePaths(RULES));
  const { problems } = runRules(RULES, tree, readKnown(tree));
  assert.deepEqual(problems, [], `\n${problems.join('\n')}\n`);
});

test('the known-instance record holds only instances origin/master already has', () => {
  assert.equal(spawnSync('git', ['rev-parse', '--verify', '--quiet', `${BASE}^{commit}`], { cwd: ROOT }).status, 0, `${BASE} is missing: git fetch origin`);
  const problems = ratchetProblems(readKnown(loadTree(ROOT, null, rulePaths(RULES))), baseCounts(RULES, ROOT, BASE), BASE);
  assert.deepEqual(problems, [], `\n${problems.join('\n')}\n`);
});

const toy = {
  id: 'toy',
  fix: 'do the other thing',
  files: (p) => p.endsWith('.rs'),
  scan: (files) => files.flatMap((f) => f.text.split('\n').flatMap((l, i) => (l.includes('BAD') ? [{ key: `${f.path} | BAD`, path: f.path, line: i + 1, message: 'BAD' }] : []))),
};
const counts = (files) => runRules([toy], fixtureTree(files), {}).counts;

test('ratchet: a row the base does not have is refused with the rule, key and rr-allow named', () => {
  const base = counts({ 'a.rs': 'BAD one\n' });
  assert.deepEqual(base, { toy: { 'a.rs | BAD | BAD one': 1 } });
  assert.deepEqual(ratchetProblems({ toy: { instances: { 'a.rs | BAD | BAD one': 1 } } }, base), []);
  const grew = ratchetProblems({ toy: { instances: { 'a.rs | BAD | BAD one': 2 } } }, base).join();
  assert.match(grew, /\[toy\] "a\.rs \| BAD \| BAD one" is recorded 2x but origin\/master has 1/);
  assert.match(grew, /rr-allow\(toy\): <why this one is safe> \(expires YYYY-MM-DD\)/);
  assert.match(ratchetProblems({ toy: { instances: { 'b.rs | BAD | BAD two': 1 } } }, base).join(), /has 0/);
});

test('ratchet with no record on the base: a row for an instance this change adds is refused', () => {
  const base = counts({ 'a.rs': 'ok\n' });
  const head = { 'a.rs': 'ok\nBAD new\n' };
  const known = { toy: { instances: { 'a.rs | BAD | BAD new': 1 } } };
  assert.deepEqual(runRules([toy], fixtureTree(head), known).problems, []);
  assert.match(ratchetProblems(known, base).join(), /recorded 1x but origin\/master has 0/);
});

test('a row that matches no current instance fails, record on the base or not', () => {
  const p = runRules([toy], fixtureTree({ 'a.rs': 'ok\n' }), { toy: { instances: { 'a.rs | BAD | BAD gone': 1 } } }).problems;
  assert.match(p.join(), /recorded 1x but found 0x.*Lower or delete it/);
  assert.match(runRules([toy], fixtureTree({ 'a.rs': 'ok\n' }), { gone: { instances: {} } }).problems.join(), /rule "gone", which no longer exists/);
});

test('swapping a recorded instance for a new one in the same file is caught (keys carry the line)', () => {
  const known = { toy: { instances: counts({ 'a.rs': 'ok\nBAD old\n' }).toy } };
  assert.deepEqual(runRules([toy], fixtureTree({ 'a.rs': 'ok\nBAD old\n' }), known).problems, []);
  const p = runRules([toy], fixtureTree({ 'a.rs': 'ok\nBAD new\n' }), known).problems;
  assert.equal(p.length, 2, p.join('\n'));
  assert.match(p[0], /^a\.rs:2: \[toy\] new instance/);
  assert.match(p[1], /"a\.rs \| BAD \| BAD old" is recorded 1x but found 0x/);
});

test('engine: a new instance fails with file:line, rule, the fix and the rr-allow escape; a recorded one passes', () => {
  const tree = fixtureTree({ 'a.rs': 'ok\nBAD\n' });
  const fail = runRules([toy], tree, {}).problems;
  assert.equal(fail.length, 1);
  assert.match(fail[0], /^a\.rs:2: \[toy\] new instance: BAD\n {4}fix: do the other thing\n {4}deliberate\? put `\/\/ rr-allow\(toy\): /);
  assert.deepEqual(runRules([toy], tree, { toy: { instances: { 'a.rs | BAD | BAD': 1 } } }).problems, []);
});

test('every rule names the rr-allow escape in its failure', () => {
  for (const rule of RULES) {
    const fake = { ...rule, scan: (files) => files.slice(0, 1).map((f) => ({ key: f.path, path: f.path, line: 1, message: 'x' })) };
    const p = runRules([fake], fixtureTree({ 'crates/server/src/show.rs': 'x\n', '.claude/skills/verify-rewind-rumble/scripts/journeys/a.mjs': 'x\n', 'packages/protocol/src/a.ts': 'x\n' }), {}).problems;
    assert.ok(p.length > 0, rule.id);
    assert.match(p[0], new RegExp(`rr-allow\\(${rule.id}\\): <why this one is safe> \\(expires YYYY-MM-DD\\)`), rule.id);
  }
});

test('engine: rr-allow needs a reason and a future expiry, and must match something', () => {
  const run = (text) => runRules([toy], fixtureTree({ 'a.rs': text }), {}, { today: '2026-12-08' }).problems;
  assert.deepEqual(run('// rr-allow(toy): the fixture needs this one (expires 2027-01-31)\nBAD\n'), []);
  assert.deepEqual(run('BAD // rr-allow(toy): the fixture needs this one (expires 2027-01-31)\n'), []);
  assert.match(run('// rr-allow(toy): the fixture needs this one (expires 2026-12-01)\nBAD\n').join(), /expired on 2026-12-01/);
  assert.match(run('// rr-allow(toy): short (expires 2027-01-31)\nBAD\n').join(), /needs a real reason/);
  assert.match(run('// rr-allow(toy): nothing is here to allow (expires 2027-01-31)\nok\n').join(), /is unused: it matches nothing/);
  assert.match(run('// rr-allow(toy) because I said so\nBAD\n').join(), /malformed rr-allow/);
  assert.match(run('// rr-allow(nope): a rule that does not exist (expires 2027-01-31)\nBAD\n').join(), /unknown rule "nope"/);
});

test('engine: an rr-allow in a file its rule never scans is unused and fails', () => {
  const p = runRules([toy], fixtureTree({ 'a.rs': 'ok\n', 'apps/web/src/x.ts': '// rr-allow(toy): this rule never reads TypeScript (expires 2027-01-31)\nBAD\n' }), {}, { today: '2026-12-08' }).problems;
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /^apps\/web\/src\/x\.ts:1: rr-allow\(toy\) is unused: that rule does not scan this file/);
});
