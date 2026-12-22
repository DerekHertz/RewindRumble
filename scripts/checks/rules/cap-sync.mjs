// Class F: the Rust deck builder owns show caps. Submission limits are separate.
import { lineOf, stripCode } from '../lib.mjs';

const sources = {
  'crates/server/src/show.rs': [
    'MAX_RECEIPTS_ROUNDS', 'MAX_FREEZE_ROUNDS', 'MAX_SHOW_SURVEY_ROUNDS', 'MAX_OPEN_WALL_ROUNDS',
    'MAX_HOT_SEAT_ROUNDS', 'MAX_FEUD_HOT_SEAT_ROUNDS', 'MAX_MOST_LIKELY_FEUD_BOARDS',
  ],
  'crates/server/src/feud_boards.rs': ['MAX_SHOW_BOARDS'],
  'crates/server/src/sentence_starters.rs': ['MAX_SHOW_STARTERS'],
};
const gm = 'apps/web/src/components/gm/';
const journeys = '.claude/skills/verify-rewind-rumble/scripts/journeys/';
const mirrors = {
  [gm + 'moderationPlan.ts']: [
    ['MAX_RECEIPTS_ROUNDS', /\bconst RECEIPTS_CAP\s*=\s*(\d+);/],
    ['MAX_FREEZE_ROUNDS', /\bconst FREEZE_CAP\s*=\s*(\d+);/],
    ['MAX_FEUD_HOT_SEAT_ROUNDS', /\bconst HOT_SEAT_CAP\s*=\s*(\d+);/],
  ],
  [gm + 'SurveyPanel.tsx']: [
    ['MAX_SHOW_SURVEY_ROUNDS', /\bconst SHOW_QUESTIONS\s*=\s*(\d+);/],
    ['MAX_OPEN_WALL_ROUNDS', /\bconst MAX_OPEN_WALLS\s*=\s*(\d+);/],
    ['MAX_MOST_LIKELY_FEUD_BOARDS', /\bboards\s*>=\s*(\d+)\)/],
    ['MAX_MOST_LIKELY_FEUD_BOARDS', /return "Over (\d+)-board cap/, 'label'],
    ['MAX_HOT_SEAT_ROUNDS', /classicBudget\s*=\s*Math\.max\(0,\s*(\d+)\s*-/],
    ['MAX_FEUD_HOT_SEAT_ROUNDS', /Math\.min\((\d+),\s*Math\.max\(0,\s*importedHotSeatRounds/],
    ['MAX_HOT_SEAT_ROUNDS', /"Over (\d+)-round cap/, 'label'],
  ],
  [gm + 'FeudBoardsPanel.tsx']: [['MAX_SHOW_BOARDS', /\bconst SHOW_BOARDS\s*=\s*(\d+);/]],
  [gm + 'SentenceStartersPanel.tsx']: [['MAX_SHOW_STARTERS', /\bconst SHOW_STARTERS\s*=\s*(\d+);/]],
  [journeys + 'feud.mjs']: [
    ['MAX_HOT_SEAT_ROUNDS', /room\s*=\s*Math\.max\(0,\s*(\d+)\s*-/],
    ['MAX_FEUD_HOT_SEAT_ROUNDS', /Math\.min\((\d+),\s*\(bank\?\.whoWroteThat/],
    ['MAX_SHOW_SURVEY_ROUNDS', /localCap\s*=\s*Math\.max\(0,\s*(\d+)\s*-/],
    ['MAX_SHOW_SURVEY_ROUNDS', /within the (\d+)-local/, 'label'],
    ['MAX_HOT_SEAT_ROUNDS', /and (\d+)-round combined caps/, 'label'],
  ],
  [journeys + 'show.mjs']: [
    ['MAX_SHOW_STARTERS', /"finish_sentence"\)\.length\s*===\s*(\d+)\s*&&/, 'label'],
    ['MAX_SHOW_STARTERS', /all (\d+) Finish the Sentence rounds/, 'label'],
  ],
};

export default {
  id: 'cap-sync',
  klass: 'F',
  title: 'GM and journey show caps match the Rust deck',
  fix: 'Match the named Rust cap in the GM panel and journey, updating the selector if the expression moved.',
  files: (path) => Object.hasOwn(sources, path) || Object.hasOwn(mirrors, path),
  scan(files) {
    const text = new Map(files.map((f) => [f.path, f.text]));
    const caps = new Map();
    const issues = [];
    function report(path, name, line, reason) {
      issues.push({ path, line, key: path + ' | ' + name, message: name + ': ' + reason });
    }
    for (const [path, names] of Object.entries(sources)) {
      const rust = stripCode(text.get(path) ?? '', 'rust');
      for (const name of names) {
        const match = new RegExp('\\bconst\\s+' + name + '\\s*:\\s*usize\\s*=\\s*(\\d+)\\s*;').exec(rust);
        if (match) caps.set(name, Number(match[1]));
        else report(path, name, 1, 'missing Rust cap');
      }
    }
    for (const [path, checks] of Object.entries(mirrors)) {
      const raw = text.get(path) ?? '';
      const code = stripCode(raw, 'js');
      for (const [name, pattern, label] of checks) {
        const match = pattern.exec(label ? raw : code);
        if (!match) report(path, name, 1, 'missing mirror ' + pattern);
        else if (caps.has(name) && Number(match[1]) !== caps.get(name)) {
          report(path, name, lineOf(raw, match.index), 'expected ' + caps.get(name) + ', found ' + match[1]);
        }
      }
    }
    return issues;
  },
};
