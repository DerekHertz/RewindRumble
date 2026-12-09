// Class D: a journey that passes without proving the first try worked.
// The verify journeys are the proof a change works in the real app, so anything that lets a first failure slide
// hides the bug they exist to catch: a tap-again loop (#164 P2 "the journey's wait and retry loop masks this
// first-tap failure"), a reload before the check (#165 P2 "journey calls tablet.reload() before checking"), a wait
// whose timeout is swallowed (#161 P3 "Journey assertions can pass with missing evidence"), and a hard-coded round
// or card index that breaks when the deck order changes (#162: the gate went red on `sh.roundIndex === 0` and a
// fixed Act 5 card order, both removed in d595c5b).

import { stripCode, lineOf, jsLoopAt, matchBracket } from '../lib.mjs';

const DIR = '.claude/skills/verify-rewind-rumble/scripts/';

/** An action a journey takes on the app: a click, tap, key press or raw socket send. */
const ACTION = /\.(?:click|tap|press|dblclick|send|fill)\s*\(|\bpace\s*\(|\btapUntil\s*\(/;
const RETRY_NAME = /\b(?:attempt|attempts|tries|try|retry|retries)\b/;
const RELOAD = /\.reload\s*\(/g;
/** A round, card, clue or tile picked by position (`roundIndex === 0`); a retry or loop counter is not one. */
const FIXED_INDEX = /\b\w*(?:[rR]ound|[cC]ard|[cC]lue|[tT]ile|[sS]quare|[sS]lot|[qQ]uestion)\w*(?:Index|Idx)\s*===?\s*\d+\b/g;

/** Index of the bracket opening the one that closes at `close` (in stripped text), or -1. */
function openerOf(code, close) {
  const o = { ')': '(', ']': '[', '}': '{' }[code[close]];
  let depth = 0;
  for (let k = close; k >= 0; k--) {
    if (code[k] === code[close]) depth++;
    else if (code[k] === o && --depth === 0) return k;
  }
  return -1;
}

/** `.catch(...)` chained straight onto an `until(...)` or `.waitFor*(...)` call: a timeout becomes a value. */
export function swallowedWaits(code) {
  const out = [];
  for (const m of code.matchAll(/\.\s*catch\s*\(/g)) {
    let k = m.index - 1;
    while (/\s/.test(code[k] ?? '')) k--;
    if (code[k] !== ')') continue;
    const open = openerOf(code, k);
    const callee = /([A-Za-z_$][\w$]*)\s*$/.exec(code.slice(Math.max(0, open - 60), open))?.[1];
    if (!callee || !/^(?:until|waitFor\w*)$/.test(callee)) continue;
    const handlerOpen = m.index + m[0].length - 1;
    if (/\bthrow\b/.test(code.slice(handlerOpen, matchBracket(code, handlerOpen)))) continue; // rethrows: still fails
    out.push(m.index);
  }
  return out;
}

/** Loops that repeat an action, either named as retries or waiting with a swallowed timeout between tries. */
function retryLoops(code) {
  const out = [];
  for (const m of code.matchAll(/\b(?:for|while)\s*\(/g)) {
    const loop = jsLoopAt(code, m.index);
    if (!loop || !ACTION.test(loop.body)) continue;
    const overItems = /\b(?:of|in)\b/.test(loop.header) && !loop.header.includes(';'); // walks a list, not tries
    if (RETRY_NAME.test(loop.header) || (!overItems && swallowedWaits(loop.body).length)) out.push(m.index);
  }
  return out;
}

export default {
  id: 'journey-evidence',
  klass: 'D',
  title: 'a journey proves the first try: no tap-again loops, reloads before checks, swallowed waits or fixed indexes',
  fix:
    'act once and wait for the server-confirmed result with a timeout that fails the step (let `until` throw); find a round or card by its id or kind from the snapshot, never by position. If the app needs a second tap or a reload, that is the bug: report it, do not loop around it. A reload that IS the test (state survives a refresh) gets an rr-allow saying so.',
  files: (p) => p.startsWith(DIR) && p.endsWith('.mjs') && !p.endsWith('.test.mjs'),
  scan(files) {
    const out = [];
    for (const f of files) {
      const code = stripCode(f.text, 'js');
      const add = (kind, index, message) => out.push({ key: `${f.path} | ${kind}`, path: f.path, line: lineOf(code, index), message });
      for (const m of code.matchAll(RELOAD)) add('reload', m.index, 'reloads the page, so a first render that failed is never seen');
      for (const m of code.matchAll(FIXED_INDEX)) add('fixed-index', m.index, 'pins a round or card position, which checks the wrong round once the deck order changes');
      for (const i of swallowedWaits(code)) add('swallowed-wait', i, 'turns a wait that timed out into a value, so the step goes on with no evidence');
      for (const i of retryLoops(code)) add('retry-loop', i, 'repeats an action until it works, so a first tap that failed still passes');
    }
    return out;
  },
};
