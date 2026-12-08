#!/usr/bin/env node
// pnpm check:rules [--ref <git-ref>] [--base <git-ref>] [--list]
//
// Runs every rule in scripts/checks/rules.mjs over the working tree (or a git ref) and prints each instance that
// is not covered by scripts/checks/known-instances.json or an inline rr-allow. `--base` also fails if the record
// grew relative to that ref. `--list` prints every instance found, recorded or not (to write the record).
// The merge gate runs the same checks through scripts/checks/*.test.mjs (its node-tests step).
// Exit: 0 clean, 1 problems, 2 usage error.

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadTree, runRules, ratchetProblems, readKnown } from './lib.mjs';
import { RULES } from './rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function main(argv) {
  const opts = { ref: null, base: null, list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ref' || a === '--base') opts[a.slice(2)] = argv[++i];
    else if (a === '--list') opts.list = true;
    else {
      console.error(`unknown argument ${a}\nusage: node scripts/checks/run.mjs [--ref <git-ref>] [--base <git-ref>] [--list]`);
      return 2;
    }
  }
  const tree = loadTree(ROOT, opts.ref);
  const known = readKnown(tree);
  const { problems, instances } = runRules(RULES, tree, known);
  if (opts.base) problems.push(...ratchetProblems(known, readKnown(loadTree(ROOT, opts.base))));
  if (opts.list) {
    for (const [rule, found] of Object.entries(instances)) {
      const counts = {};
      for (const x of found) counts[x.key] = (counts[x.key] ?? 0) + 1;
      console.log(JSON.stringify({ [rule]: counts }, null, 2));
    }
  }
  if (problems.length) {
    console.error(problems.join('\n'));
    console.error(`\n${problems.length} problem(s) in ${tree.label}. Rules and what enforces them: CLAUDE.md.`);
    return 1;
  }
  console.log(`check:rules: ${RULES.length} rules clean on ${tree.label}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
