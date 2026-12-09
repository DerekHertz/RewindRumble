// Class A: points attributed at payout time instead of earn time.
// A payout that looks up who is on a team (or seated, or connected) when it pays sends the points to whoever is
// there now: a team shuffle, a Swap Rep or a guest who took a seat moves points someone else earned (#164 round 1
// P2 "Shuffling teams can transfer points already earned", round 2 P2 "A guest replacement can still redirect
// unpaid board points"; #161 P2 a new phone inheriting a writer's ballot). The safe shape already exists:
// `award_team` pays `coop.contributors`, `sentence_reveal` pays `p.ballot`, both recorded when the points were earned.

import { stripCode, rustFns, lineOf } from '../lib.mjs';

/** Markers of a function that hands out points (it must also take `&mut`: a `&self` scoreboard only reads). */
const PAYOUT = /\bRevealData\s*\{|BTreeMap\s*<\s*String\s*,\s*i64\s*>|\bscores\s*\.\s*entry\s*\(|\bpoints\s*\.\s*insert\s*\(/;
/** Live rosters: who is on a team, seated or connected right now. */
const LIVE = /\.\s*(feud_teams|seats|conns)\b/g;

export default {
  id: 'late-attribution',
  klass: 'A',
  title: 'points go to the seats that earned them, recorded when they were earned',
  fix:
    'record the earning seats when the points are earned (e.g. the team members at buzz/flip/judge time, kept in the round state like `coop.contributors` or `p.ballot`) and pay that record. Never look up `feud_teams`, `seats` or `conns` while paying: a shuffle, Swap Rep or a guest taking a seat in between moves the points.',
  files: (p) => p.startsWith('crates/server/src/') && p.endsWith('.rs'),
  scan(files) {
    const out = [];
    for (const f of files) {
      const code = stripCode(f.text, 'rust');
      for (const fn of rustFns(code)) {
        const body = code.slice(fn.open, fn.end);
        if (!/&\s*mut\b/.test(code.slice(fn.start, fn.open)) || !PAYOUT.test(body)) continue; // read-only: a summary, not a payout
        for (const m of body.matchAll(LIVE)) {
          const at = fn.open + m.index + m[0].indexOf(m[1]);
          out.push({
            key: `${f.path} | fn ${fn.name} reads ${m[1]}`,
            path: f.path,
            line: lineOf(code, at),
            message: `\`${fn.name}\` pays points and reads \`${m[1]}\` (who is there now, not who earned them)`,
          });
        }
      }
    }
    return out;
  },
};
