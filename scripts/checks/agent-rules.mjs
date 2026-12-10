// Agent-facing rules: one id, one enforcer, one value for each setting.
//
// scripts/checks/agent-rules.json maps each id to the thing that enforces it:
//   a repo-relative file, gate:<merge-gate step>, script:<package.json script>, or judgment.
// Agent-facing files cite an id by writing it, and state a setting with one HTML comment:
//   <!-- rr-rule <id> <key>=<value> <key>="value with spaces" -->
// This fails when a rule has no enforcer, an enforcer does not resolve, an id is not cited,
// a marker names an unknown id, or two files give the same id and key different values.
//
// Agents read the prose, not the marker, so the checked value and the sentence come from one place:
// the manifest's `says: { <key>: { <value>: "<sentence>" } }`. Every marker setting (other than
// enforcer) needs a sentence for its value, and the paragraph right after the marker must contain
// that sentence word for word (whitespace aside). Prose that says something else fails.
// With --ref, the manifest, the files, package.json and the enforcer files all come from that ref.
// pnpm check:rules runs it, and the merge gate runs scripts/checks/agent-rules.test.mjs.

import fs from 'node:fs';
import path from 'node:path';
import { loadTree } from './lib.mjs';
import { REQUIRED_STEPS } from '../merge-gate-lib.mjs';

export const MANIFEST = 'scripts/checks/agent-rules.json';

/** Tracked files that state rules to agents. */
export const AGENT_FACING = (p) =>
  p === 'CLAUDE.md' || p === 'AGENTS.md' || p === 'cos.json' || p === 'README.md' || p.startsWith('docs/') || p.startsWith('.claude/');

const ID = /^[a-z][a-z0-9-]*$/;
const MARKER = /^<!--\s*rr-rule\s+([a-z][a-z0-9-]*)((?:\s+[a-z][a-z0-9-]*=(?:"[^"]*"|[a-z0-9][a-z0-9._:-]*))*)\s*-->$/;
const ATTR = /([a-z][a-z0-9-]*)=(?:"([^"]*)"|([a-z0-9][a-z0-9._:-]*))/g;

function enforcerTokens(rule) {
  const e = rule?.enforcer;
  if (!Array.isArray(e) || e.length === 0 || e.some((t) => typeof t !== 'string' || !t.trim())) return null;
  return e.map((t) => t.trim());
}

/**
 * Why `token` is not an enforcer, or null when it names a real file, gate step, script, or judgment.
 * `exists(path)` says whether a repo-relative file is in the tree being checked.
 */
export function enforcerProblem(token, exists, scripts, steps) {
  if (token === 'judgment') return null;
  if (token.startsWith('gate:')) {
    const step = token.slice('gate:'.length);
    return steps.includes(step) ? null : `gate step "${step}" is not in REQUIRED_STEPS`;
  }
  if (token.startsWith('script:')) {
    const name = token.slice('script:'.length);
    return Object.prototype.hasOwnProperty.call(scripts, name) ? null : `package.json has no script "${name}"`;
  }
  if (!token || token.startsWith('/') || token.includes('\\') || token.split('/').includes('..')) return 'not a repo-relative file';
  return exists(token) ? null : 'file not found';
}

function readManifest(root, ref) {
  if (!ref) {
    try {
      return { text: fs.readFileSync(path.join(root, MANIFEST), 'utf8') };
    } catch (e) {
      return { error: `${MANIFEST} is missing (${e.message})` };
    }
  }
  const tree = loadTree(root, ref, (p) => p === MANIFEST);
  const text = tree.read(MANIFEST);
  return text == null ? { error: `${MANIFEST} is missing at ${ref}` } : { text };
}

function scannedFiles(root, ref, files) {
  if (files) return Object.entries(files).map(([p, text]) => ({ path: p, text: text ?? '' }));
  const tree = loadTree(root, ref, AGENT_FACING);
  return tree.paths.map((p) => ({ path: p, text: tree.read(p) ?? '' }));
}

const squash = (t) => t.replace(/\s+/g, ' ').trim();

/** The paragraph a marker governs: the text after it, other comments removed, up to the first blank line. */
export function paragraphAfter(text, end) {
  const rest = text.slice(end).replace(/<!--[\s\S]*?-->/g, '').replace(/^\s+/, '');
  const cut = rest.search(/\n[ \t]*\r?\n/);
  return squash(cut < 0 ? rest : rest.slice(0, cut));
}

/** Markers in `text`. A comment that starts a rule but does not match is malformed. */
export function markersIn(file, text) {
  const out = [];
  const problems = [];
  const re = /<!--[\s\S]*?-->/g;
  let m;
  while ((m = re.exec(text))) {
    const raw = m[0].trim();
    if (!/^<!--\s*rr-rule\b/.test(raw)) continue;
    const line = text.slice(0, m.index).split('\n').length;
    const hit = raw.match(MARKER);
    if (!hit) {
      problems.push(`${file}:${line}: malformed rr-rule marker`);
      continue;
    }
    const settings = {};
    for (const a of hit[2].matchAll(ATTR)) {
      const key = a[1];
      const value = a[2] ?? a[3];
      if (Object.prototype.hasOwnProperty.call(settings, key)) {
        problems.push(`${file}:${line}: rr-rule ${hit[1]} sets ${key} twice`);
        continue;
      }
      settings[key] = value;
    }
    out.push({ file, line, id: hit[1], settings, paragraph: paragraphAfter(text, m.index + m[0].length) });
  }
  return { markers: out, problems };
}

/**
 * Problems in the agent-rule registry. `manifest` and `files` override the repo for tests.
 * `files` is `{ 'CLAUDE.md': 'text' }`. Enforcers resolve against `ref`'s tree, or the working checkout without one.
 */
export function checkAgentRules({ root, ref = null, manifest, files } = {}) {
  const problems = [];
  let rules = manifest?.rules;
  if (!manifest) {
    const loaded = readManifest(root, ref);
    if (loaded.error) return [loaded.error];
    try {
      rules = JSON.parse(loaded.text).rules;
    } catch (e) {
      return [`${MANIFEST} is not valid JSON (${e.message})`];
    }
  }
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return [`${MANIFEST} needs a "rules" object`];

  // Enforcer files and package.json come from the same tree as the manifest: --ref checks that ref.
  const fileTokens = new Set(Object.values(rules).flatMap((r) => enforcerTokens(r) ?? []).filter((t) => !/^(judgment|gate:|script:)/.test(t)));
  let exists = (p) => fs.existsSync(path.join(root, p));
  let packageText = null;
  if (ref) {
    const tree = loadTree(root, ref, (p) => p === 'package.json' || fileTokens.has(p));
    const present = new Set(tree.paths);
    exists = (p) => present.has(p);
    packageText = tree.read('package.json');
  } else {
    try {
      packageText = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
    } catch {
      packageText = null;
    }
  }
  let scripts = {};
  try {
    scripts = JSON.parse(packageText).scripts ?? {};
  } catch {
    problems.push('package.json scripts are unreadable, so script: enforcers cannot resolve');
  }
  const steps = REQUIRED_STEPS;

  const canonical = new Map();
  for (const [id, rule] of Object.entries(rules)) {
    if (!ID.test(id)) {
      problems.push(`${MANIFEST}: rule id "${id}" is not a lowercase slug`);
      continue;
    }
    const tokens = enforcerTokens(rule);
    if (!tokens) {
      problems.push(`rule ${id} has no enforcer in ${MANIFEST} (a file path, gate:<step>, script:<name>, or judgment)`);
      continue;
    }
    canonical.set(id, tokens.join('; '));
    for (const token of tokens) {
      const why = enforcerProblem(token, exists, scripts, steps);
      if (why) problems.push(`rule ${id}: enforcer "${token}" does not resolve (${why}${ref ? ` at ${ref}` : ''})`);
    }
  }

  const found = new Map();
  const cited = new Set();
  for (const { path: file, text } of scannedFiles(root, ref, files)) {
    for (const id of canonical.keys()) if (new RegExp(`\\b${id}\\b`).test(text)) cited.add(id);
    const { markers, problems: bad } = markersIn(file, text);
    problems.push(...bad);
    for (const marker of markers) {
      cited.add(marker.id);
      if (!canonical.has(marker.id)) {
        problems.push(`${marker.file}:${marker.line}: rr-rule ${marker.id} is not in ${MANIFEST}`);
        continue;
      }
      for (const [key, value] of Object.entries(marker.settings)) {
        if (key !== 'enforcer') {
          const sentence = rules[marker.id]?.says?.[key]?.[value];
          if (typeof sentence !== 'string' || !sentence.trim()) {
            problems.push(`${marker.file}:${marker.line}: rule ${marker.id} ${key}=${value} has no sentence in ${MANIFEST} (rules.${marker.id}.says.${key}.${value}); agents read the sentence, so every checked value publishes one`);
          } else if (!marker.paragraph.includes(squash(sentence))) {
            problems.push(`${marker.file}:${marker.line}: rule ${marker.id} ${key}=${value}: the paragraph after the marker must say "${squash(sentence)}" (from ${MANIFEST})`);
          }
        }
        if (!found.has(marker.id)) found.set(marker.id, new Map());
        const keys = found.get(marker.id);
        if (!keys.has(key)) keys.set(key, []);
        keys.get(key).push({ file: marker.file, line: marker.line, value });
      }
    }
  }

  for (const id of canonical.keys()) {
    if (!cited.has(id)) problems.push(`rule ${id} is not referenced from an agent-facing file (CLAUDE.md, AGENTS.md, cos.json, README.md, docs/, .claude/)`);
  }

  for (const [id, keys] of found) {
    for (const [key, sites] of keys) {
      const values = [...new Set(sites.map((s) => s.value))];
      if (values.length > 1) {
        const where = [...sites].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.value.localeCompare(b.value));
        problems.push(`rule ${id} setting ${key} has conflicting values:\n${where.map((s) => `  ${s.file}:${s.line}: ${s.value}`).join('\n')}`);
      }
      if (key === 'enforcer') {
        for (const s of sites) {
          if (s.value !== canonical.get(id)) {
            problems.push(`${s.file}:${s.line}: rule ${id} setting enforcer=${s.value} does not match ${MANIFEST} (${canonical.get(id)})`);
          }
        }
      }
    }
  }
  return problems;
}
