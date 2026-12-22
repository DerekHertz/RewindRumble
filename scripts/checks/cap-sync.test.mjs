import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RULES } from './rules.mjs';

const rule = RULES.find((r) => r.id === 'cap-sync');
const gm = 'apps/web/src/components/gm/';
const journeys = '.claude/skills/verify-rewind-rumble/scripts/journeys/';
const mirrors = {
  [gm + 'moderationPlan.ts']: [/RECEIPTS_CAP = \d+/, /FREEZE_CAP = \d+/, /HOT_SEAT_CAP = \d+/],
  [gm + 'SurveyPanel.tsx']: [
    /SHOW_QUESTIONS = \d+/, /MAX_OPEN_WALLS = \d+/, /boards >= \d+/, /Over \d+-board/,
    /classicBudget = Math\.max\(0, \d+/, /Math\.min\(\d+, Math\.max/, /Over \d+-round/,
  ],
  [gm + 'FeudBoardsPanel.tsx']: [/SHOW_BOARDS = \d+/],
  [gm + 'SentenceStartersPanel.tsx']: [/SHOW_STARTERS = \d+/],
  [journeys + 'feud.mjs']: [
    /room = Math\.max\(0, \d+/, /Math\.min\(\d+, \(bank\?\.whoWroteThat/, /localCap = Math\.max\(0, \d+/,
    /the \d+-local/, /and \d+-round/,
  ],
  [journeys + 'show.mjs']: [/"finish_sentence"\)\.length === \d+/, /all \d+ Finish the Sentence/],
};
const files = [
  ...['show', 'feud_boards', 'sentence_starters'].map((name) => 'crates/server/src/' + name + '.rs'),
  ...Object.keys(mirrors),
].map((path) => ({ path, text: readFileSync(new URL('../../' + path, import.meta.url), 'utf8') }));

test('Rule F checks every real cap source and mirror', () => {
  assert.ok(rule);
  assert.ok(files.every((f) => rule.files(f.path)));
  assert.deepEqual(rule.scan(files), []);
  for (const f of files) assert.ok(rule.scan(files.filter((other) => other !== f)).length, f.path);
});

for (const [path, examples] of Object.entries(mirrors)) {
  test('Rule F rejects drift in ' + path, () => {
    for (const pattern of examples) {
      const example = files.find((f) => f.path === path).text.match(pattern)?.[0];
      assert.ok(example, String(pattern));
      for (const delta of [-1, 1]) {
        const drift = example.replace(/\d+(?![^\n]*\d)/, (n) => String(Number(n) + delta));
        const changed = files.map((f) => f.path === path ? { path, text: f.text.replace(example, drift) } : f);
        const issues = rule.scan(changed);
        assert.equal(issues.length, 1, drift);
        assert.equal(issues[0].path, path);
        assert.match(issues[0].message, /MAX_/);
      }
    }
  });
}
