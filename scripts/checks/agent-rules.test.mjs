// Registry of agent-facing rules: every id has an enforcer that resolves, two files cannot
// disagree on a setting, and the prose after a marker says the manifest's sentence for its value.
// The contradiction fixture is two files giving test-prune different modes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkAgentRules } from './agent-rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const MERGE_GATE_BEFORE = `<!-- rr-rule test-prune mode=derek-ok-any-reduction -->
Derek must explicitly approve any deliberate reduction in passing tests or increase
in skips. Record that approval in the gate's --allow-drop reason.
`;
const CLAUDE_BEFORE = `<!-- rr-rule test-prune mode=prune-note-autopilot -->
A PR that adds far more test lines than it removes needs a prune-note line in its body or a commit message (the gate's staleness step).
`;

const only = (id, enforcer = ['judgment'], says) => ({ rules: { [id]: { enforcer, ...(says ? { says } : {}) } } });

const FLOOR = 'Derek must explicitly approve any deliberate reduction in passing tests or increase in skips.';
const PRUNE = "A PR that adds far more test lines than it removes needs a prune-note line in its body or a commit message (the gate's staleness step).";
const MODES = { mode: { 'derek-ok-any-reduction': FLOOR, 'prune-note-autopilot': PRUNE, 'autopilot-with-prune-note': PRUNE } };

test('the MERGE_GATE vs CLAUDE test-prune contradiction fails, naming both files and both values', () => {
  const problems = checkAgentRules({
    root: ROOT,
    manifest: only('test-prune', ['gate:staleness'], MODES),
    files: { 'docs/MERGE_GATE.md': MERGE_GATE_BEFORE, 'CLAUDE.md': CLAUDE_BEFORE },
  });
  const text = problems.join('\n');
  assert.match(text, /rule test-prune setting mode has conflicting values/);
  assert.match(text, /docs\/MERGE_GATE\.md:1: derek-ok-any-reduction/);
  assert.match(text, /CLAUDE\.md:1: prune-note-autopilot/);
  assert.equal(problems.length, 1, text);
});

test('one mode value across both files is not a conflict', () => {
  const same = `<!-- rr-rule test-prune mode=autopilot-with-prune-note -->\n${PRUNE}\n`;
  assert.deepEqual(
    checkAgentRules({
      root: ROOT,
      manifest: only('test-prune', ['gate:staleness'], MODES),
      files: { 'docs/MERGE_GATE.md': same, 'CLAUDE.md': same },
    }),
    [],
  );
});

test('a rule with no enforcer fails', () => {
  for (const rule of [{}, { enforcer: [] }, { enforcer: [''] }, { enforcer: 'gate:staleness' }]) {
    const problems = checkAgentRules({ root: ROOT, manifest: { rules: { bare: rule } }, files: { 'CLAUDE.md': 'bare\n' } });
    assert.match(problems.join('\n'), /rule bare has no enforcer/, JSON.stringify(rule));
  }
});

test('an enforcer that does not resolve fails and names the token', () => {
  const run = (enforcer) =>
    checkAgentRules({ root: ROOT, manifest: only('gone', [enforcer]), files: { 'CLAUDE.md': '<!-- rr-rule gone -->\n' } }).join('\n');
  assert.match(run('scripts/no-such-check.mjs'), /enforcer "scripts\/no-such-check\.mjs" does not resolve \(file not found\)/);
  assert.match(run('gate:not-a-step'), /enforcer "gate:not-a-step" does not resolve \(gate step "not-a-step"/);
  assert.match(run('script:not-a-script'), /enforcer "script:not-a-script" does not resolve \(package\.json has no script "not-a-script"\)/);
  assert.match(run('../package.json'), /not a repo-relative file/);
});

test('judgment, a gate step, a package script, and a file all resolve', () => {
  const files = {
    'CLAUDE.md': '<!-- rr-rule a -->\n<!-- rr-rule b -->\n<!-- rr-rule c -->\n<!-- rr-rule d -->\n',
  };
  const manifest = {
    rules: {
      a: { enforcer: ['judgment'] },
      b: { enforcer: ['gate:staleness'] },
      c: { enforcer: ['script:typecheck'] },
      d: { enforcer: ['scripts/merge-gate-lib.mjs'] },
    },
  };
  assert.deepEqual(checkAgentRules({ root: ROOT, manifest, files }), []);
});

test('an unknown id, a malformed marker, and a double setting fail', () => {
  const files = {
    'CLAUDE.md': ['<!-- rr-rule nope -->', '<!-- rr-rule bare mode -->', '<!-- rr-rule bare mode=a mode=b -->', '<!-- rr-rule bare -->'].join('\n'),
  };
  const problems = checkAgentRules({ root: ROOT, manifest: only('bare'), files });
  const text = problems.join('\n');
  assert.match(text, /CLAUDE\.md:1: rr-rule nope is not in scripts\/checks\/agent-rules\.json/);
  assert.match(text, /CLAUDE\.md:2: malformed rr-rule marker/);
  assert.match(text, /CLAUDE\.md:3: rr-rule bare sets mode twice/);
});

test('a marker enforcer that is not the manifest value fails, and two different ones conflict', () => {
  const manifest = only('test-prune', ['gate:staleness']);
  const one = checkAgentRules({
    root: ROOT,
    manifest,
    files: { 'CLAUDE.md': '<!-- rr-rule test-prune enforcer=judgment -->\n' },
  });
  assert.match(one.join('\n'), /enforcer=judgment does not match scripts\/checks\/agent-rules\.json \(gate:staleness\)/);
  const two = checkAgentRules({
    root: ROOT,
    manifest,
    files: {
      'CLAUDE.md': '<!-- rr-rule test-prune enforcer=judgment -->\n',
      'docs/MERGE_GATE.md': '<!-- rr-rule test-prune enforcer=gate:staleness -->\n',
    },
  });
  assert.match(two.join('\n'), /setting enforcer has conflicting values/);
});

test('a manifest rule that no agent-facing file mentions fails', () => {
  const problems = checkAgentRules({
    root: ROOT,
    manifest: { rules: { cited: { enforcer: ['judgment'] }, orphan: { enforcer: ['judgment'] } } },
    files: { 'CLAUDE.md': 'See cited.\n' },
  });
  assert.deepEqual(problems, ['rule orphan is not referenced from an agent-facing file (CLAUDE.md, AGENTS.md, cos.json, README.md, docs/, .claude/)']);
});

test('prose that contradicts its marker fails, naming the sentence the manifest publishes', () => {
  const manifest = only('no-grant', ['judgment'], { 'pass-grants-approval': { no: 'No passing check grants owner approval.' } });
  const contradicts = checkAgentRules({
    root: ROOT,
    manifest,
    files: { 'docs/MERGE_GATE.md': '<!-- rr-rule no-grant pass-grants-approval=no -->\n\nA passing receipt grants owner approval.\n' },
  });
  assert.deepEqual(contradicts, ['docs/MERGE_GATE.md:1: rule no-grant pass-grants-approval=no: the paragraph after the marker must say "No passing check grants owner approval." (from scripts/checks/agent-rules.json)']);
  // The sentence counts only in the marker's own paragraph, wherever it wraps.
  const later = checkAgentRules({
    root: ROOT,
    manifest,
    files: { 'CLAUDE.md': '<!-- rr-rule no-grant pass-grants-approval=no -->\nA pass grants approval.\n\nNo passing check grants owner approval.\n' },
  });
  assert.equal(later.length, 1, later.join('\n'));
  const wrapped = checkAgentRules({
    root: ROOT,
    manifest,
    files: { 'CLAUDE.md': '<!-- rr-rule no-grant pass-grants-approval=no -->\n<!-- another comment -->\nNo passing check\n  grants owner approval. Ask Derek.\n' },
  });
  assert.deepEqual(wrapped, []);
});

test('a marker value with no sentence in the manifest fails', () => {
  const problems = checkAgentRules({
    root: ROOT,
    manifest: only('no-grant', ['judgment'], { 'pass-grants-approval': { no: 'No passing check grants owner approval.' } }),
    files: { 'CLAUDE.md': '<!-- rr-rule no-grant pass-grants-approval=yes -->\nA passing check grants owner approval.\n' },
  });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /CLAUDE\.md:1: rule no-grant pass-grants-approval=yes has no sentence in scripts\/checks\/agent-rules\.json \(rules\.no-grant\.says\.pass-grants-approval\.yes\)/);
});

test('with a ref, enforcer files and package.json scripts resolve from that ref, not the checkout', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-agent-rules-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  try {
    git('init', '-q');
    git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'user.name', 'fixture');
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { old: 'x' } }));
    git('add', 'package.json');
    git('commit', '-q', '-m', 'fixture');
    // The checkout has both enforcers; the ref has neither.
    fs.mkdirSync(path.join(repo, 'checks'));
    fs.writeFileSync(path.join(repo, 'checks', 'only-here.mjs'), '');
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { old: 'x', fresh: 'y' } }));
    const manifest = { rules: { file: { enforcer: ['checks/only-here.mjs'] }, script: { enforcer: ['script:fresh'] } } };
    const files = { 'CLAUDE.md': 'file script\n' };
    assert.deepEqual(checkAgentRules({ root: repo, manifest, files }), []);
    const atRef = checkAgentRules({ root: repo, ref: 'HEAD', manifest, files }).join('\n');
    assert.match(atRef, /rule file: enforcer "checks\/only-here\.mjs" does not resolve \(file not found at HEAD\)/);
    assert.match(atRef, /rule script: enforcer "script:fresh" does not resolve \(package\.json has no script "fresh" at HEAD\)/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('every registered rule resolves and agrees on this tree', () => {
  const problems = checkAgentRules({ root: ROOT });
  assert.deepEqual(problems, [], `\n${problems.join('\n')}\n`);
});
