// Class B: check-then-act across separate lock acquisitions.
// Every lock or atomic in the server is a second place shared state can live. A check made under one lock and an
// action applied under another is a race (PR #164: the pairing epoch was checked under the pairing mutex and the
// show changed under the lobby lock, reported three times). New shared state goes inside LobbyState.

import { stripCode, rustTestRanges, lineOf } from '../lib.mjs';

const DECL = /(?:^|[{,])[ \t]*(?:pub(?:\([^)]*\))?\s+)?(?:static\s+)?([A-Za-z_]\w*)\s*:\s*((?:Arc\s*<\s*)?(?:(?:std|tokio|parking_lot)(?:::\w+)*::)?(Mutex(?=\s*<)|RwLock(?=\s*<)|Atomic(?:Bool|U8|U16|U32|U64|Usize|I8|I16|I32|I64|Isize|Ptr)\b(?!\s*::)))/gm;

export default {
  id: 'lock-registry',
  klass: 'B',
  title: 'one lock owns the live room: no new Mutex/RwLock/Atomic in crates/server/src',
  fix:
    'live room or show state (seats, pairing, what a frame may carry) goes inside `LobbyState` (crates/server/src/lobby.rs), checked and changed in the same `state.lobby.state.lock()` critical section as the action it guards; a second lock lets a check pass under one lock while the state changes under the other. State no room or show decision reads (a rate limiter, an id counter, a config cache) may keep its own lock: say so in an rr-allow.',
  files: (p) => p.startsWith('crates/server/src/') && p.endsWith('.rs'),
  scan(files) {
    const out = [];
    for (const f of files) {
      const code = stripCode(f.text, 'rust');
      const tests = rustTestRanges(code);
      for (const m of code.matchAll(DECL)) {
        if (tests.some(([a, b]) => m.index > a && m.index < b)) continue;
        out.push({
          key: `${f.path} | ${m[1]}: ${m[3]}`,
          path: f.path,
          line: lineOf(code, m.index + m[0].indexOf(m[1])),
          message: `\`${m[1]}: ${m[2]}…\` is a second lock (or atomic) beside the lobby lock`,
        });
      }
    }
    return out;
  },
};
