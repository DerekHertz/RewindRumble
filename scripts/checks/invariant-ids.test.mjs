// Class F proof: the invariant-ids rule fails on the real SH17 collision (#160 c535a4d vs #161 4e0fed7) and on the
// SH15/SH16 titles master was missing when it landed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureTree, runRules } from './lib.mjs';
import rule from './rules/invariant-ids.mjs';

const MAIN = 'verification/blind-drop-explorer/src/main.rs';
const SHOW = 'verification/blind-drop-explorer/src/show.rs';
const SKILL = '.claude/skills/formal-verify-rewind-rumble/SKILL.md';

const main = (arms) => `
fn title(key: &str) -> &'static str {
    match key.split('|').next().unwrap_or("") {
${arms.map((a) => `        "${a}" => "live show: ${a}",`).join('\n')}
        _ => "other",
    }
}
fn report() { if k.starts_with("GG|") { println!("{}", title(k)); } }
`;
const table = (rows) => `| ID | Property | Harm |\n| --- | --- | --- |\n${rows.map((r) => `| ${r} | prop | harm |`).join('\n')}\n`;
const emits = (ids) => `fn check(v: &mut Vec<(&str, String)>) {\n${ids.map((i) => `    v.push(("${i}", e));`).join('\n')}\n    // v.push(("SH99", e));\n}\n`;

const run = (files) => runRules([rule], fixtureTree(files), {}, { today: '2026-12-08' }).problems;

test('#160 c535a4d: SH17 reported and documented but never titled prints as "other"', () => {
  const p = run({ [MAIN]: main(['SH16']), [SHOW]: emits(['SH16', 'SH17']), [SKILL]: table(['SH16', 'SH17']) });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /^verification\/blind-drop-explorer\/src\/show\.rs:3: \[invariant-ids\] new instance: SH17 is reported but main\.rs `title\(\)` has no arm/);
  assert.match(p[0], /fix: .*next free number/);
});

test('#160 + #161 merged as written: two invariants named SH17 are refused in the table and in title()', () => {
  const p = run({
    [MAIN]: main(['SH16', 'SH17', 'SH17']),
    [SHOW]: emits(['SH16', 'SH17']),
    [SKILL]: table(['SH16', 'SH17', 'SH17']),
  });
  assert.equal(p.length, 2, p.join('\n'));
  assert.match(p[0], /main\.rs:6: .*has 2 arms for SH17/);
  assert.match(p[1], /SKILL\.md:5: .*has 2 rows for SH17: two invariants share an ID/);
});

test('undocumented, stale and qualified rows', () => {
  const p = run({ [MAIN]: main(['GG', 'SH1', 'SH2']), [SHOW]: emits(['SH1', 'SH3']) + 'fn g() { k.starts_with("GG|"); f(("GG|x", 1)); }\n', [SKILL]: table(['GG', 'GG (room)', 'SH1', 'SH4']) });
  const msgs = p.map((x) => x.split('new instance: ')[1].split('\n')[0]);
  assert.deepEqual(msgs.sort(), [
    `${SKILL} documents SH4, which no check reports`,
    `SH3 is reported but has no row in ${SKILL}`,
    'SH3 is reported but main.rs `title()` has no arm for it, so it prints as "other"',
    'main.rs `title()` names SH2, which no check reports any more',
  ]);
});
