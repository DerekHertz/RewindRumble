#!/usr/bin/env node
// pnpm check:rules [--ref <git-ref>] [--base <git-ref> | --no-base] [--list]
//
// Runs every rule in scripts/checks/rules.mjs over the working tree (or a git ref) and prints each instance that
// is not covered by scripts/checks/known-instances.json or an inline rr-allow, and each record row that matches
// nothing. It also fails if the record holds an instance the rules do not find on the base (default
// origin/master). `--list` prints every instance found, recorded or not, in the record's format.
// The merge gate runs the same checks through scripts/checks/*.test.mjs (its node-tests step).
// It also runs scripts/checks/agent-rules.mjs: every agent-facing rule id has an enforcer, and no two files disagree.
// Exit: 0 clean, 1 problems, 2 usage error.

import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadTree, rulePaths, runRules, ratchetProblems, readKnown, baseCounts } from './lib.mjs';
import { checkAgentRules } from './agent-rules.mjs';
import { RULES } from './rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const USAGE = 'usage: node scripts/checks/run.mjs [--ref <git-ref>] [--base <git-ref> | --no-base] [--list]';

export function main(argv) {
  const opts = { ref: null, base: 'origin/master', list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ref' || a === '--base') opts[a.slice(2)] = argv[++i];
    else if (a === '--no-base') opts.base = null;
    else if (a === '--list') opts.list = true;
    else {
      console.error(`unknown argument ${a}\n${USAGE}`);
      return 2;
    }
  }
  if (opts.base && spawnSync('git', ['rev-parse', '--verify', '--quiet', `${opts.base}^{commit}`], { cwd: ROOT }).status !== 0) {
    console.error(`check:rules: base ${opts.base} not found (git fetch origin, or pass --no-base)`);
    return 2;
  }
  const tree = loadTree(ROOT, opts.ref, rulePaths(RULES));
  const known = readKnown(tree);
  const { problems, counts } = runRules(RULES, tree, known);
  if (opts.base) problems.push(...ratchetProblems(known, baseCounts(RULES, ROOT, opts.base), opts.base));
  problems.push(...checkAgentRules({ root: ROOT, ref: opts.ref }));
  if (opts.list) {
    const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
    console.log(JSON.stringify(Object.fromEntries(Object.entries(counts).map(([id, c]) => [id, { instances: sorted(c) }])), null, 2));
  }
  if (problems.length) {
    console.error(problems.join('\n'));
    console.error(`\n${problems.length} problem(s) in ${tree.label}. Rules and what enforces them: CLAUDE.md.`);
    return 1;
  }
  console.log(`check:rules: ${RULES.length} rules clean on ${tree.label}${opts.base ? `; record within ${opts.base}` : ''}; agent-rules clean`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
