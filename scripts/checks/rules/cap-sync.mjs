// Class F: the show plays every eligible round. Storage and per-question limits are separate.
import { lineOf, rustFns, stripCode } from '../lib.mjs';

const gm = 'apps/web/src/components/gm/';
const journeys = '.claude/skills/verify-rewind-rumble/scripts/journeys/';
const builders = {
  'crates/server/src/show.rs': ['plan_receipts', 'playable_imported_feud_rounds', 'build'],
  'crates/server/src/feud_boards.rs': ['show_boards'],
  'crates/server/src/sentence_starters.rs': ['show_starters'],
};
const mirrors = {
  [gm + 'moderationPlan.ts']: /function moderationPlan\b/,
  [gm + 'ModerationPanel.tsx']: /\bmoderationPlan\(/,
  [gm + 'SurveyPanel.tsx']: /function classifySurvey\b/,
  [gm + 'FeudBoardsPanel.tsx']: /function playingBoardIds\b/,
  [gm + 'SentenceStartersPanel.tsx']: /function playingStarterIds\b/,
  [journeys + 'feud.mjs']: /await checkAct3Lineup\(/,
  [journeys + 'show.mjs']: /await checkAct3Lineup\(/,
};
const retired = /\bMAX_(?:(?:RECEIPTS|FREEZE|SHOW_SURVEY|OPEN_WALL|HOT_SEAT|FEUD_HOT_SEAT)_ROUNDS|MOST_LIKELY_FEUD_BOARDS|SHOW_BOARDS|SHOW_STARTERS)\b/;
const budgets = /\b(?:RECEIPTS_CAP|FREEZE_CAP|HOT_SEAT_CAP|SHOW_QUESTIONS|MAX_OPEN_WALLS|SHOW_BOARDS|SHOW_STARTERS|classicBudget|localCap)\b|\b(?:boards|openWalls|local)\s*>=\s*\d+|\broom\s*=\s*Math\.max|Math\.min\(\d+,\s*(?:Math\.max|\(bank\?\.whoWroteThat)/;
const stale = /\bOver (?:\d+-(?:round|board) )?cap\b|separate cap|combined caps|within the \d+-local|all \d+ Finish the Sentence|["']finish_sentence["']\)\.length\s*===?\s*\d+|(?:receipts|freeze|hot)\.length\}\s*\/\s*\d+|Up to \d+ approved (?:boards|starters)/i;

export default {
  id: 'cap-sync',
  klass: 'F',
  title: 'The Rust deck, GM panels and journeys include every eligible show round',
  fix: 'Keep the full playable lineup and derive counts from it. Limit inputs and choices separately.',
  files: (path) => Object.hasOwn(builders, path) || Object.hasOwn(mirrors, path),
  scan(files) {
    const sources = new Map(files.map((f) => [f.path, f.text]));
    const issues = [];
    for (const path of [...Object.keys(builders), ...Object.keys(mirrors)]) {
      const raw = sources.get(path) ?? '';
      const code = stripCode(raw, builders[path] ? 'rust' : 'js');
      function report(message, index = 0) {
        issues.push({ path, line: lineOf(raw, index), key: path + ' | ' + message, message });
      }
      const cap = retired.exec(code);
      if (cap) report('retired show limit ' + cap[0], cap.index);
      if (builders[path]) {
        const functions = rustFns(code);
        for (const name of builders[path]) {
          const fn = functions.find((f) => f.name === name);
          if (!fn) {
            report('missing deck builder ' + name);
            continue;
          }
          const body = code.slice(fn.open, fn.end);
          // In build, choices, decoys, ranked answers and bingo cards/cells still have bounds.
          const allowed = /\.min\(MAX_SAFE_COUNT\)|others\.into_iter\(\)\.take\(3\)|shuffled\(members\.iter\(\)[^;]+?\.take\(6\)|\.take\((?:MAX_BINGO_CARDS|BINGO_CELLS|MAX_CHOICE_MEMBERS)\)|(?:picks|ranked)\.truncate\(/g;
          const rounds = name === 'build' ? body.replace(allowed, (s) => ' '.repeat(s.length)) : body;
          const limit = /\.(?:take|truncate|min)\s*\(|\b(?:boards|local)\s*>=/.exec(rounds);
          if (limit) report('round truncation in ' + name, fn.open + limit.index);
        }
      } else {
        if (!mirrors[path].test(code)) report('missing lineup check');
        const drift = budgets.exec(code) ?? stale.exec(raw);
        if (drift) report('stale show cap ' + drift[0], drift.index);
        const slice = path.startsWith(journeys)
          ? /\b(?:classicPrompts|polls|expectedClassics|lineup|starters|boards|chips)\b[^;\n]*\.slice\(\s*0\s*,/
          : /(?<!choices)(?<!\])\.slice\(\s*0\s*,/;
        const limit = slice.exec(code);
        if (limit) report('partial show lineup', limit.index);
      }
    }
    return issues;
  },
};
