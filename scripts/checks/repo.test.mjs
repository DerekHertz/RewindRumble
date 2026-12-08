// The merge gate's node-tests step runs this file: every scripts/checks rule must be clean on this tree, and the
// known-instance record may only shrink relative to origin/master. Rule-specific proofs live beside it in
// scripts/checks/<rule>.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadTree, fixtureTree, runRules, ratchetProblems, readKnown, KNOWN_FILE } from './lib.mjs';
import { RULES } from './rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('every scripts/checks rule is clean on this tree (pnpm check:rules prints the same report)', () => {
  const tree = loadTree(ROOT);
  const { problems } = runRules(RULES, tree, readKnown(tree));
  assert.deepEqual(problems, [], `\n${problems.join('\n')}\n`);
});

test('the known-instance record never grows relative to origin/master', () => {
  const has = spawnSync('git', ['cat-file', '-e', `origin/master:${KNOWN_FILE}`], { cwd: ROOT }).status === 0;
  // Before this record exists on master there is nothing to ratchet against.
  const base = has ? readKnown(loadTree(ROOT, 'origin/master')) : readKnown(loadTree(ROOT));
  assert.deepEqual(ratchetProblems(readKnown(loadTree(ROOT)), base), []);
});

test('ratchet: a record that grows is refused with the rule and key named', () => {
  const base = { r: { instances: { 'a.rs | x': 1 } } };
  assert.deepEqual(ratchetProblems({ r: { instances: { 'a.rs | x': 1 } } }, base), []);
  assert.match(ratchetProblems({ r: { instances: { 'a.rs | x': 2 } } }, base).join(), /\[r\] "a\.rs \| x" grew from 1 to 2/);
  assert.match(ratchetProblems({ r: { instances: { 'b.rs | y': 1 } } }, base).join(), /grew from 0 to 1/);
});

const toy = {
  id: 'toy',
  fix: 'do the other thing',
  files: (p) => p.endsWith('.rs'),
  scan: (files) => files.flatMap((f) => f.text.split('\n').flatMap((l, i) => (l.includes('BAD') ? [{ key: `${f.path} | BAD`, path: f.path, line: i + 1, message: 'BAD' }] : []))),
};

test('engine: a new instance fails with file:line, rule and the fix; a recorded one passes', () => {
  const tree = fixtureTree({ 'a.rs': 'ok\nBAD\n' });
  const fail = runRules([toy], tree, {}).problems;
  assert.equal(fail.length, 1);
  assert.match(fail[0], /^a\.rs:2: \[toy\] new instance: BAD\n {4}fix: do the other thing$/);
  assert.deepEqual(runRules([toy], tree, { toy: { instances: { 'a.rs | BAD': 1 } } }).problems, []);
});

test('engine: a fixed instance must be removed from the record', () => {
  const p = runRules([toy], fixtureTree({ 'a.rs': 'ok\n' }), { toy: { instances: { 'a.rs | BAD': 1 } } }).problems;
  assert.match(p.join(), /recorded 1x but found 0x.*Lower or delete it/);
});

test('engine: rr-allow needs a reason and a future expiry, and must match something', () => {
  const run = (text) => runRules([toy], fixtureTree({ 'a.rs': text }), {}, { today: '2026-12-08' }).problems;
  assert.deepEqual(run('// rr-allow(toy): the fixture needs this one (expires 2027-01-31)\nBAD\n'), []);
  assert.deepEqual(run('BAD // rr-allow(toy): the fixture needs this one (expires 2027-01-31)\n'), []);
  assert.match(run('// rr-allow(toy): the fixture needs this one (expires 2026-12-01)\nBAD\n').join(), /expired on 2026-12-01/);
  assert.match(run('// rr-allow(toy): short (expires 2027-01-31)\nBAD\n').join(), /needs a real reason/);
  assert.match(run('// rr-allow(toy): nothing is here to allow (expires 2027-01-31)\nok\n').join(), /matches nothing/);
  assert.match(run('// rr-allow(toy) because I said so\nBAD\n').join(), /malformed rr-allow/);
  assert.match(run('// rr-allow(nope): a rule that does not exist (expires 2027-01-31)\nBAD\n').join(), /unknown rule "nope"/);
});
