// Rule engine for scripts/checks: runs each rule in rules.mjs over a tree (the working tree or any git ref),
// applies inline `rr-allow` exceptions, and compares what is left with known-instances.json. A rule fails on any
// instance the record does not hold, and on any record row no instance matches. The record may only hold
// instances the same rules find on the base (origin/master), so it never grows.
//
// Exception syntax, on the offending line or the line above it:
//   // rr-allow(<rule-id>): <why this instance is safe> (expires YYYY-MM-DD)

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const KNOWN_FILE = 'scripts/checks/known-instances.json';

/** Files where an `rr-allow` is honoured or reported. scripts/checks itself only quotes the syntax. */
export const ALLOW_SCOPE = (p) => /\.(?:rs|ts|tsx|mjs|js|cjs)$/.test(p) && !p.startsWith('scripts/checks/');

function git(args, cwd, input) {
  const r = spawnSync('git', args, { cwd, input, maxBuffer: 512 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

/** Contents of `paths` at `ref`, read with one `git cat-file --batch`. */
function readAtRef(root, ref, paths) {
  const out = new Map();
  if (!paths.length) return out;
  const buf = git(['cat-file', '--batch'], root, paths.map((p) => `${ref}:${p}`).join('\n') + '\n');
  if (buf === null) throw new Error(`cannot read files at ${ref}`);
  let at = 0;
  for (const p of paths) {
    const nl = buf.indexOf(10, at);
    const header = buf.toString('utf8', at, nl);
    at = nl + 1;
    if (header.endsWith(' missing')) {
      out.set(p, null);
      continue;
    }
    const size = Number(header.split(' ')[2]);
    out.set(p, buf.toString('utf8', at, at + size));
    at += size + 1;
  }
  return out;
}

/**
 * The tracked files of the working tree at `root`, or of `ref` when given. `include` limits which paths the
 * tree lists (a ref's contents are read up front, in one git call).
 */
export function loadTree(root, ref = null, include = () => true) {
  const out = ref ? git(['ls-tree', '-r', '-z', '--name-only', ref], root) : git(['ls-files', '-z', '--cached'], root);
  if (out === null) throw new Error(ref ? `cannot list ${ref}` : `not a git checkout: ${root}`);
  const paths = out.toString('utf8').split('\0').filter((p) => p && include(p));
  if (ref) {
    const texts = readAtRef(root, ref, paths);
    return { paths, read: (p) => texts.get(p) ?? null, label: ref };
  }
  const cache = new Map();
  const read = (p) => {
    if (!cache.has(p)) {
      let text = null;
      try {
        text = fs.readFileSync(path.join(root, p), 'utf8');
      } catch {
        text = null;
      }
      cache.set(p, text);
    }
    return cache.get(p);
  };
  return { paths, read, label: 'working tree' };
}

/** The paths `rules` read: their scopes, every file an rr-allow can sit in, and the record. */
export const rulePaths = (rules) => (p) => p === KNOWN_FILE || ALLOW_SCOPE(p) || rules.some((r) => r.files(p));

/** A tree made of literal files, for tests: `{ 'path': 'text' }`. */
export function fixtureTree(files) {
  return { paths: Object.keys(files), read: (p) => files[p] ?? null, label: 'fixture' };
}

export const lineOf = (text, index) => text.slice(0, index).split('\n').length;

// ---------------------------------------------------------------- source scanners

/**
 * Blanks comments and the contents of string and char literals (newlines and offsets kept), so code regexes
 * and brace matching never see them. `lang` is 'rust' or 'js'. Template literal contents are blanked too.
 */
export function stripCode(text, lang) {
  const out = text.split('');
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    const d = text[i + 1];
    if (c === '/' && d === '/') {
      const e = text.indexOf('\n', i);
      const end = e === -1 ? n : e;
      blank(i, end);
      i = end;
    } else if (c === '/' && d === '*') {
      const e = text.indexOf('*/', i + 2);
      const end = e === -1 ? n : e + 2;
      blank(i, end);
      i = end;
    } else if (lang === 'rust' && c === 'r' && (d === '"' || d === '#') && !/[\w]/.test(text[i - 1] ?? '')) {
      const m = /^r(#*)"/.exec(text.slice(i, i + 40));
      if (!m) {
        i++;
        continue;
      }
      const close = `"${m[1]}`;
      const e = text.indexOf(close, i + m[0].length);
      const end = e === -1 ? n : e + close.length;
      blank(i + m[0].length, end - close.length);
      i = end;
    } else if (c === '"' || (lang === 'js' && (c === "'" || c === '`'))) {
      let j = i + 1;
      while (j < n && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      blank(i + 1, Math.min(j, n));
      i = j + 1;
    } else if (lang === 'rust' && c === "'") {
      const m = /^'(?:\\.[^']{0,8}|[^\\'])'/.exec(text.slice(i, i + 12));
      if (m) {
        blank(i + 1, i + m[0].length - 1);
        i += m[0].length;
      } else i++; // a lifetime
    } else i++;
  }
  return out.join('');
}

/** Index of the bracket closing the one at `open` (in stripped text), or -1. */
export function matchBracket(code, open) {
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const o = code[open];
  const c = pairs[o];
  let depth = 0;
  for (let k = open; k < code.length; k++) {
    if (code[k] === o) depth++;
    else if (code[k] === c && --depth === 0) return k;
  }
  return -1;
}

/** `[start, end]` ranges of `#[cfg(test)] mod x { ... }` blocks in stripped Rust. */
export function rustTestRanges(code) {
  const ranges = [];
  for (const m of code.matchAll(/#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    ranges.push([m.index, matchBracket(code, open)]);
  }
  return ranges;
}

/** Every `fn` with a body in stripped Rust, test modules excluded: `{ name, start, end, open }`. */
export function rustFns(code) {
  const tests = rustTestRanges(code);
  const fns = [];
  for (const m of code.matchAll(/\bfn\s+([A-Za-z_]\w*)/g)) {
    if (tests.some(([a, b]) => m.index > a && m.index < b)) continue;
    let k = m.index + m[0].length;
    let depth = 0;
    for (; k < code.length; k++) {
      const ch = code[k];
      if (ch === '(' || ch === '<' || ch === '[') depth++;
      else if (ch === ')' || ch === ']' || (ch === '>' && code[k - 1] !== '-' && code[k - 1] !== '=')) depth--;
      else if (depth <= 0 && (ch === '{' || ch === ';')) break;
    }
    if (code[k] !== '{') continue;
    fns.push({ name: m[1], start: m.index, open: k, end: matchBracket(code, k) });
  }
  return fns;
}

/** The innermost fn containing `index`, or null. */
export function enclosingFn(fns, index) {
  let best = null;
  for (const f of fns) if (index > f.open && index < f.end && (!best || f.open > best.open)) best = f;
  return best;
}

/** Variants of `enum <name> { ... }` in stripped Rust: `{ name, fields, index }` (fields = inner text of `{}`/`()`). */
export function rustEnumVariants(code, enumName) {
  const m = new RegExp(`\\benum\\s+${enumName}\\b[^{;]*\\{`).exec(code);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  const close = matchBracket(code, open);
  const variants = [];
  let k = open + 1;
  while (k < close) {
    const ch = code[k];
    if (/\s|,/.test(ch)) k++;
    else if (ch === '#') {
      const b = code.indexOf('[', k);
      k = matchBracket(code, b) + 1;
    } else {
      const id = /^[A-Za-z_]\w*/.exec(code.slice(k, k + 200));
      if (!id) {
        k++;
        continue;
      }
      const at = k;
      k += id[0].length;
      while (k < close && /\s/.test(code[k])) k++;
      let fields = '';
      if (code[k] === '{' || code[k] === '(') {
        const e = matchBracket(code, k);
        fields = code.slice(k + 1, e);
        k = e + 1;
      }
      while (k < close && code[k] !== ',') k++;
      variants.push({ name: id[0], fields, index: at });
    }
  }
  return variants;
}

/** The statement or block a JS loop header at `index` controls, in stripped JS: `{ header, body, end }`. */
export function jsLoopAt(code, index) {
  const open = code.indexOf('(', index);
  const closeHeader = matchBracket(code, open);
  if (closeHeader < 0) return null;
  const header = code.slice(open + 1, closeHeader);
  let k = closeHeader + 1;
  while (/\s/.test(code[k] ?? '')) k++;
  if (code[k] === '{') {
    const e = matchBracket(code, k);
    return { header, body: code.slice(k + 1, e), end: e };
  }
  const e = code.indexOf(';', k);
  return { header, body: code.slice(k, e === -1 ? code.length : e), end: e };
}

// ---------------------------------------------------------------- exceptions and the known-instance record

const ALLOW = /rr-allow\(([\w-]+)\):\s*(.*?)\s*\(expires (\d{4}-\d{2}-\d{2})\)/;

/** `rr-allow` comments in raw text: `{ rule, line, reason, expires }`, plus malformed ones as `{ line, error }`. */
export function allowsIn(text) {
  const out = [];
  text.split('\n').forEach((l, i) => {
    if (!l.includes('rr-allow')) return;
    const m = ALLOW.exec(l);
    if (!m) out.push({ line: i + 1, error: 'malformed rr-allow: write `rr-allow(<rule-id>): <reason> (expires YYYY-MM-DD)`' });
    else out.push({ rule: m[1], line: i + 1, reason: m[2], expires: m[3] });
  });
  return out;
}

/** The offending line, whitespace collapsed: the part of a record key that tells two instances in one file apart. */
export const snippetAt = (text, line) => (text.split('\n')[line - 1] ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);

export const escapeHatch = (id) => `deliberate? put \`// rr-allow(${id}): <why this one is safe> (expires YYYY-MM-DD)\` on the line or the line above`;

const countKeys = (found) => {
  const counts = {};
  for (const x of found) counts[x.key] = (counts[x.key] ?? 0) + 1;
  return counts;
};

/**
 * Runs `rules` over `tree` and checks the result against `known` ({ ruleId: { instances: { key: count } } }).
 * Returns `{ problems, instances, counts }`; problems are strings ready to print. Each instance's key is the
 * rule's key plus the offending line (see snippetAt).
 */
export function runRules(rules, tree, known, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const problems = [];
  const instances = {};
  const counts = {};
  const byId = new Map(rules.map((r) => [r.id, r]));
  for (const p of tree.paths.filter((x) => ALLOW_SCOPE(x) || rules.some((r) => r.files(x)))) {
    for (const a of allowsIn(tree.read(p) ?? '')) {
      if (a.error) problems.push(`${p}:${a.line}: ${a.error}`);
      else if (!byId.has(a.rule)) problems.push(`${p}:${a.line}: rr-allow names an unknown rule "${a.rule}" (rules: ${[...byId.keys()].join(', ')})`);
      else if (!byId.get(a.rule).files(p)) problems.push(`${p}:${a.line}: rr-allow(${a.rule}) is unused: that rule does not scan this file; delete it`);
    }
  }
  for (const id of Object.keys(known)) {
    if (!id.startsWith('$') && !byId.has(id)) problems.push(`${KNOWN_FILE}: records rule "${id}", which no longer exists; delete its section`);
  }
  for (const rule of rules) {
    const files = tree.paths.filter(rule.files).map((p) => ({ path: p, text: tree.read(p) ?? '' }));
    const text = new Map(files.map((f) => [f.path, f.text]));
    let found = rule.scan(files, tree).map((x) => ({ ...x, key: `${x.key} | ${snippetAt(text.get(x.path) ?? '', x.line)}` }));
    for (const f of files) {
      for (const a of allowsIn(f.text)) {
        if (a.error || a.rule !== rule.id) continue;
        const tag = `${f.path}:${a.line}`;
        if (a.reason.length < 12) problems.push(`${tag}: rr-allow(${rule.id}) needs a real reason (12+ characters)`);
        if (a.expires < today) problems.push(`${tag}: rr-allow(${rule.id}) expired on ${a.expires}: fix the instance or renew the exception with a new reason`);
        const before = found.length;
        found = found.filter((x) => !(x.path === f.path && (x.line === a.line || x.line === a.line + 1)));
        if (found.length === before) problems.push(`${tag}: rr-allow(${rule.id}) is unused: it matches nothing on this line or the next; delete it`);
      }
    }
    instances[rule.id] = found;
    counts[rule.id] = countKeys(found);
    const record = known[rule.id]?.instances ?? {};
    for (const [key, n] of Object.entries(counts[rule.id])) {
      const allowed = record[key] ?? 0;
      if (n <= allowed) continue;
      const head = allowed ? `${n} instances of a line recorded ${allowed} times` : 'new instance';
      for (const x of found.filter((y) => y.key === key)) {
        problems.push(`${x.path}:${x.line}: [${rule.id}] ${head}: ${x.message}\n    fix: ${rule.fix}\n    ${escapeHatch(rule.id)}`);
      }
    }
    for (const [key, n] of Object.entries(record)) {
      const have = counts[rule.id][key] ?? 0;
      if (have < n) problems.push(`${KNOWN_FILE}: [${rule.id}] "${key}" is recorded ${n}x but found ${have}x in the ${tree.label}. Lower or delete it (the record only shrinks).`);
    }
  }
  return { problems, instances, counts };
}

/** Instance counts the rules find on `ref` (its own rr-allows applied, its record ignored). */
export function baseCounts(rules, root, ref) {
  return runRules(rules, loadTree(root, ref, rulePaths(rules)), {}).counts;
}

/**
 * Problems if `known` records any instance more often than the same rules find it on the base. The record
 * holds only instances that predate the change, so it can never grow, with or without a record on the base.
 */
export function ratchetProblems(known, base, baseLabel = 'origin/master') {
  const problems = [];
  for (const [rule, { instances = {} } = {}] of Object.entries(known)) {
    if (rule.startsWith('$')) continue;
    for (const [key, n] of Object.entries(instances)) {
      const was = base?.[rule]?.[key] ?? 0;
      if (n > was) {
        problems.push(
          `${KNOWN_FILE}: [${rule}] "${key}" is recorded ${n}x but ${baseLabel} has ${was}. The record never grows: fix the code, or put \`// rr-allow(${rule}): <why this one is safe> (expires YYYY-MM-DD)\` on the line.`,
        );
      }
    }
  }
  return problems;
}

export function readKnown(tree) {
  const text = tree.read(KNOWN_FILE);
  return text ? JSON.parse(text) : {};
}
