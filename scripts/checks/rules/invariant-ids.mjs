// Class F: hand-synced copies of one list drift.
// The explorer's invariant IDs live in three places kept in step by hand: the `v.push(("SH17", e))` emitters, the
// `title()` match in main.rs that names a finding, and the property table in the formal-verify skill. Two PRs took
// the same next ID in parallel (#160 c535a4d and #161 4e0fed7 both added "SH17"; renamed to SH18 at merge), #160's
// SH17 shipped with no title (printed as "other"), and SH15/SH16 still had none on master when this rule landed.

import { stripCode, rustFns } from '../lib.mjs';

const SRC = 'verification/blind-drop-explorer/src/';
const MAIN = `${SRC}main.rs`;
const SKILL = '.claude/skills/formal-verify-rewind-rumble/SKILL.md';
const ID = String.raw`(?:P\d+|P6dir|GG|RM\d+|SH\d+)`;

const lineAt = (text, i) => text.slice(0, i).split('\n').length;

/** `{ id, path, line }` for every ID an explorer source emits as a finding key (outside main.rs's `title`). */
function emitted(tree) {
  const out = [];
  for (const path of tree.paths.filter((p) => p.startsWith(SRC) && p.endsWith('.rs'))) {
    const text = tree.read(path);
    const code = stripCode(text, 'rust');
    const title = path === MAIN ? rustFns(code).find((f) => f.name === 'title') : null;
    for (const m of text.matchAll(new RegExp(String.raw`\(\s*"(${ID})(?:\||")`, 'g'))) {
      if (code[m.index] !== '(') continue; // in a comment
      if (/\b(?:starts_with|contains|ends_with|strip_prefix)\s*$/.test(code.slice(Math.max(0, m.index - 30), m.index))) continue; // a filter, not a finding
      if (title && m.index > title.open && m.index < title.end) continue;
      out.push({ id: m[1], path, line: lineAt(text, m.index) });
    }
  }
  return out;
}

/** `title()` match arms in main.rs: `{ id, line }`. */
function titled(tree) {
  const text = tree.read(MAIN) ?? '';
  const fn = rustFns(stripCode(text, 'rust')).find((f) => f.name === 'title');
  if (!fn) return [];
  const body = text.slice(fn.open, fn.end);
  return [...body.matchAll(/"(\w+)"\s*=>/g)].map((m) => ({ id: m[1], line: lineAt(text, fn.open + m.index) }));
}

/** Property table rows in the skill: `{ label, id, line }` (label keeps a qualifier like "GG (room)"). */
function documented(tree) {
  const text = tree.read(SKILL) ?? '';
  return [...text.matchAll(new RegExp(String.raw`^\| (${ID})((?: \([^)|]*\))?) \|`, 'gm'))].map((m) => ({ id: m[1], label: m[1] + m[2], line: lineAt(text, m.index), row: text.slice(m.index, text.indexOf('\n', m.index)) }));
}

export default {
  id: 'invariant-ids',
  klass: 'F',
  title: 'every explorer invariant ID is emitted, titled in main.rs and documented in the skill, exactly once',
  fix:
    'an explorer invariant ID needs all three: the emitter (`v.push(("SHn", e))`), one `title()` arm in verification/blind-drop-explorer/src/main.rs and one row in .claude/skills/formal-verify-rewind-rumble/SKILL.md. Take the next free number after rebasing on master (two PRs both took SH17), and never reuse one.',
  files: (p) => (p.startsWith(SRC) && p.endsWith('.rs')) || p === SKILL,
  scan(files, tree) {
    if (!tree.read(MAIN) || !tree.read(SKILL)) return [];
    const out = [];
    const add = (key, path, line, message) => out.push({ key, path, line, message });
    const em = emitted(tree);
    const ti = titled(tree);
    const doc = documented(tree);
    const docText = tree.read(SKILL);
    const emittedIds = new Set(em.map((e) => e.id));
    const titledIds = new Set(ti.map((t) => t.id));
    const seen = new Set();
    for (const e of em) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      if (!titledIds.has(e.id)) add(`no title | ${e.id}`, e.path, e.line, `${e.id} is reported but main.rs \`title()\` has no arm for it, so it prints as "other"`);
      if (!doc.some((d) => d.id === e.id) && !docText.includes(`\`${e.id}\``)) add(`undocumented | ${e.id}`, e.path, e.line, `${e.id} is reported but has no row in ${SKILL}`);
    }
    const dupes = (list, label) => {
      const at = new Map();
      for (const x of list) at.set(x[label], [...(at.get(x[label]) ?? []), x]);
      return [...at.values()].filter((v) => v.length > 1);
    };
    for (const group of dupes(ti, 'id')) for (const t of group.slice(1)) add(`duplicate title | ${t.id}`, MAIN, t.line, `main.rs \`title()\` has ${group.length} arms for ${t.id}; the later one never matches`);
    for (const group of dupes(doc, 'label')) for (const d of group.slice(1)) add(`duplicate row | ${d.label}`, SKILL, d.line, `${SKILL} has ${group.length} rows for ${d.label}: two invariants share an ID`);
    for (const t of ti) if (!emittedIds.has(t.id)) add(`stale title | ${t.id}`, MAIN, t.line, `main.rs \`title()\` names ${t.id}, which no check reports any more`);
    for (const d of doc) if (!emittedIds.has(d.id)) add(`stale row | ${d.label}`, SKILL, d.line, `${SKILL} documents ${d.label}, which no check reports`);
    return out;
  },
};
