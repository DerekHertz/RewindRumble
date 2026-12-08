// Agent-facing skill docs must not restate facts the code owns: the formal
// explorer's property IDs (verification/blind-drop-explorer/src/props.rs),
// run counts (the explorer's stdout) and rr-verify's journey list (JOURNEYS).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORMAL_SKILL = '.claude/skills/formal-verify-rewind-rumble';
const VERIFY_SKILL = '.claude/skills/verify-rewind-rumble';
const PROPS = 'verification/blind-drop-explorer/src/props.rs';
const RR_VERIFY = `${VERIFY_SKILL}/scripts/rr-verify.mjs`;
const LIST_CMD = 'powershell -ExecutionPolicy Bypass -File verification/run.ps1 --list-properties';

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const mdUnder = (dir) =>
  fs.readdirSync(path.join(ROOT, dir), { recursive: true }).filter((f) => f.endsWith('.md')).map((f) => `${dir}/${f.replaceAll('\\', '/')}`);

const PROPERTY_ID = /\b(?:P\d+(?:dir)?|GG|RM\d+|SH\d+)\b/g;
// A run total: a number, optionally in Markdown emphasis, then at most one word, then a noun
// the explorer or rr-verify counts. Procedural numbers ("using 2 requests") pass.
const RESTATED_COUNT = /(?<![\w.])[*_`]*\d[\d,]*[*_`]*\s+(?:[\w-]+\s+)?(?:sequences|states|propert(?:y|ies)|routes|checks|journeys)\b/gi;

/** Problems in one doc: hard-coded property IDs and counts the explorer prints. */
export function docProblems(file, text) {
  const out = [];
  const ids = [...new Set(text.match(PROPERTY_ID) ?? [])];
  if (ids.length) out.push(`${file}: hard-codes property ID(s) ${ids.join(', ')}. The list lives in ${PROPS}; tell agents to run \`${LIST_CMD}\` instead.`);
  const counts = [...new Set(text.match(RESTATED_COUNT) ?? [])];
  if (counts.length) out.push(`${file}: restates run counts (${counts.join('; ')}). The explorer's stdout and \`--help\` are the source; delete them.`);
  return out;
}

/** Problems in props.rs: two properties sharing an ID. */
export function duplicateIdProblems(file, text) {
  const ids = [...text.matchAll(/\bid:\s*"([^"]+)"/g)].map((m) => m[1]);
  const dup = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  return dup.length ? [`${file}: property ID(s) ${dup.join(', ')} registered twice; pick a free ID (\`${LIST_CMD}\`).`] : [];
}

/** The JOURNEYS array in rr-verify.mjs, evaluated (any quote style). The module runs its CLI
 * on import, so only the array literal is evaluated, in an empty context. */
export function journeys(text) {
  const m = text.match(/const JOURNEYS = (\[[^\]]*\])/);
  assert.ok(m, `${RR_VERIFY}: no \`const JOURNEYS = [...]\``);
  const list = vm.runInNewContext(m[1], Object.create(null), { timeout: 100 });
  assert.ok(Array.isArray(list) && list.length && list.every((j) => typeof j === 'string' && j), `${RR_VERIFY}: JOURNEYS is not a non-empty list of names`);
  return [...list];
}

/** Journey names a doc restates: any name in backticks, and hyphenated or numbered names
 * (gm-invites, act4) as bare words. Names that are plain English words (show, lobby) are
 * only caught in backticks; as bare words they are ordinary prose. */
export function namedJourneys(text, names) {
  const esc = (j) => j.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return names.filter((j) => text.includes(`\`${j}\``) || (/[-\d]/.test(j) && new RegExp(`(?<![\\w-])${esc(j)}(?![\\w-])`).test(text)));
}

test('the formal skill docs and verification/README.md restate no property IDs or run counts', () => {
  const files = [...mdUnder(FORMAL_SKILL), 'verification/README.md'];
  assert.deepEqual(files.flatMap((f) => docProblems(f, read(f))), []);
});

test('the explorer registers every property ID once', () => {
  const text = read(PROPS);
  assert.ok(/\bid:\s*"SH1"/.test(text), `${PROPS}: no property rows found; did the table move?`);
  assert.deepEqual(duplicateIdProblems(PROPS, text), []);
});

test('the verify skill names no journeys or counts; rr-verify help owns the list', () => {
  const file = `${VERIFY_SKILL}/SKILL.md`;
  const text = read(file);
  const named = namedJourneys(text, journeys(read(RR_VERIFY)));
  assert.deepEqual(named, [], `${file} names journeys; \`node ${RR_VERIFY}\` prints them from JOURNEYS`);
  assert.deepEqual(docProblems(file, text).filter((p) => p.includes('restates')), []);
});

test('every rr-verify journey has its module', () => {
  const missing = journeys(read(RR_VERIFY)).filter((j) => !fs.existsSync(path.join(ROOT, VERIFY_SKILL, 'scripts', 'journeys', `${j}.mjs`)));
  assert.deepEqual(missing, [], `JOURNEYS in ${RR_VERIFY} lists journeys with no scripts/journeys/<name>.mjs`);
});

// The checks above must fail on the mistakes they exist for.
test('a pasted property table is flagged with the file and the command', () => {
  const [p] = docProblems('SKILL.md', '| SH17 | Finish the Sentence |\n| SH18 | Act 5 |\nCovers RM1–RM7.');
  assert.match(p, /SKILL\.md: hard-codes property ID\(s\) SH17, SH18, RM1, RM7/);
  assert.ok(p.includes(LIST_CMD));
});

test('restated bounds are flagged', () => {
  const p = docProblems('SKILL.md', 'show: 50000 seeded sequences over an alphabet of 61 ops; 23 GM routes x 14 contexts.');
  assert.equal(p.length, 1);
  assert.match(p[0], /50000 seeded sequences; 23 GM routes/);
});

test('procedural numbers pass; emphasised run totals are flagged', () => {
  assert.deepEqual(docProblems('SKILL.md', 'Replay using 2 requests.'), []);
  const [p] = docProblems('SKILL.md', 'The explorer covers **900** checks.');
  assert.match(p, /restates run counts \(\*\*900\*\* checks\)/);
});

test('JOURNEYS parses in any quote style', () => {
  assert.deepEqual(journeys("const JOURNEYS = ['gm-invites', 'show'];"), ['gm-invites', 'show']);
  assert.deepEqual(journeys('const JOURNEYS = [`lobby`, "act4"];'), ['lobby', 'act4']);
});

test('a journey named bare or in backticks is flagged', () => {
  const names = ['gm-invites', 'act4', 'show'];
  assert.deepEqual(namedJourneys('Then drive gm-invites and act4.', names), ['gm-invites', 'act4']);
  assert.deepEqual(namedJourneys('Run `show` last.', names), ['show']);
  assert.deepEqual(namedJourneys('Drive the live show; see gm-invites-old.', names), []);
});

test('two properties both named SH17 are flagged', () => {
  const rows = 'Property { id: "SH17", fails_when: "a" },\nProperty { id: "SH17", fails_when: "b" },\nProperty { id: "SH18", fails_when: "c" },';
  assert.deepEqual(duplicateIdProblems(PROPS, rows), [`${PROPS}: property ID(s) SH17 registered twice; pick a free ID (\`${LIST_CMD}\`).`]);
});
