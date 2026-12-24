import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RULES } from './rules.mjs';

const rule = RULES.find((r) => r.id === 'cap-sync');
const gm = 'apps/web/src/components/gm/';
const journeys = '.claude/skills/verify-rewind-rumble/scripts/journeys/';
const drift = {
  'crates/server/src/show.rs': [
    ...['RECEIPTS', 'FREEZE', 'SHOW_SURVEY', 'OPEN_WALL', 'HOT_SEAT', 'FEUD_HOT_SEAT'].map((name) => 'const MAX_' + name + '_ROUNDS: usize = 9;'),
    'ml_boards.truncate(MAX_MOST_LIKELY_FEUD_BOARDS);',
    ['.filter(|m| is_freeze(m))', '.take(5)'],
    ['let mut classic = hot_from(&src.survey_questions);', 'classic.truncate(22);'],
    ['playable_surveys(feud).count()', '.min(10)'],
    ['.map(Receipt::Prompt))', '.take(10)'],
  ],
  'crates/server/src/feud_boards.rs': ['picks.truncate(MAX_SHOW_BOARDS);', ['picks.sort_by_key(rank);', 'picks.truncate(3);']],
  'crates/server/src/sentence_starters.rs': ['picks.truncate(MAX_SHOW_STARTERS);', ['picks.sort_by_key(rank);', 'picks.truncate(3);']],
  [gm + 'moderationPlan.ts']: ['RECEIPTS_CAP', 'FREEZE_CAP', 'HOT_SEAT_CAP', 'hot.slice(0, slots)'],
  [gm + 'ModerationPanel.tsx']: ['{hot.length} / 10', 'Over cap — won’t play'],
  [gm + 'SurveyPanel.tsx']: ['SHOW_QUESTIONS', 'MAX_OPEN_WALLS', 'boards >= 4', 'Over 4-board cap', 'classicBudget', 'Math.min(10, Math.max(0, importedHotSeatRounds))', 'Over 22-round cap'],
  [gm + 'FeudBoardsPanel.tsx']: ['SHOW_BOARDS', 'boards.slice(0, 3)'],
  [gm + 'SentenceStartersPanel.tsx']: ['SHOW_STARTERS', 'starters.slice(0, 3)'],
  [journeys + 'feud.mjs']: ['room = Math.max(0, 22)', 'Math.min(10, (bank?.whoWroteThat ?? []).length)', 'localCap', 'within the 8-local', '22-round combined caps', 'classicPrompts.slice(0, 8)'],
  [journeys + 'show.mjs']: ['order.filter((k) => k === "finish_sentence").length === 3', 'all 3 Finish the Sentence rounds'],
};
const files = Object.keys(drift).map((path) => ({ path, text: readFileSync(new URL('../../' + path, import.meta.url), 'utf8') }));

test('Rule F checks every real lineup source and mirror', () => {
  assert.ok(rule);
  assert.ok(files.every((f) => rule.files(f.path)));
  assert.deepEqual(rule.scan(files), []);
  for (const f of files) assert.ok(rule.scan(files.filter((other) => other !== f)).length, f.path);
});

for (const [path, examples] of Object.entries(drift)) {
  test('Rule F rejects show caps in ' + path, () => {
    for (const sample of examples) {
      const [anchor, insertion] = Array.isArray(sample) ? sample : ['', sample + '\n'];
      const changed = files.map((f) => f.path === path ? { path, text: f.text.replace(anchor, anchor + insertion) } : f);
      const issues = rule.scan(changed);
      assert.ok(issues.length, insertion);
      assert.ok(issues.every((issue) => issue.path === path && issue.line > 0), insertion);
    }
  });
}
