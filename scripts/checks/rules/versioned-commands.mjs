// Class C: a guard that only the client enforces.
// A host command that changes the show must name the show version it was made on, so the server refuses a double
// tap, a late tap or a second device (`stale_version`). Optional versions let a client leave it out and the server
// apply the command anyway (#159 ShowJumpAct; #164 show-start restarted a live show, reported twice; #164 double-tap
// judging; #165 "the page gate is only UX"). The TypeScript protocol makes `expectVersion` required, this rule keeps
// it that way and covers what the type checker can't see: the Rust command enums and the journeys' raw `send`s.

import { stripCode, lineOf, matchBracket, rustEnumVariants } from '../lib.mjs';

const ENUM = /\benum\s+(\w*(?:Gm|Host)Command)\b/g;
const PROTOCOL_SHOW = 'packages/protocol/src/show.ts';

const isRust = (p) => p.startsWith('crates/server/src/') && p.endsWith('.rs');
const isProtocol = (p) => p.startsWith('packages/protocol/src/') && p.endsWith('.ts') && !p.endsWith('.typecheck.ts');
const isScript = (p) =>
  p.endsWith('.mjs') && !p.endsWith('.test.mjs') && !p.startsWith('scripts/checks/') && (p.startsWith('scripts/') || p.startsWith('.claude/skills/'));

/** Calls whose object arguments are expected values, not messages sent to the server. */
const ASSERTION = /^(?:deepEqual|deepStrictEqual|notDeepEqual|equal|strictEqual|notEqual|partialDeepStrictEqual|toEqual|toStrictEqual|toMatchObject|expect)$/;

/** Name of the call whose argument list holds `index` directly (in stripped JS), or null. */
export function calleeOf(code, index) {
  let depth = 0;
  for (let k = index - 1; k >= 0; k--) {
    const ch = code[k];
    if (ch === ')' || ch === ']' || ch === '}') depth++;
    else if (ch === '(' || ch === '[' || ch === '{') {
      if (depth === 0) return ch === '(' ? (/([A-Za-z_$][\w$]*)\s*$/.exec(code.slice(Math.max(0, k - 60), k))?.[1] ?? null) : null;
      depth--;
    }
  }
  return null;
}

/** Message types whose protocol shape carries `expectVersion` (read from the protocol, so new ones join by themselves). */
export function pacedTypes(showTs) {
  const out = new Set();
  for (const m of (showTs ?? '').matchAll(/\{\s*type:\s*"([\w-]+)";[^}]*\bexpectVersion\??\s*:/g)) out.add(m[1]);
  return out;
}

function rustFindings(f) {
  const out = [];
  const code = stripCode(f.text, 'rust');
  for (const e of code.matchAll(ENUM)) {
    for (const v of rustEnumVariants(code, e[1]) ?? []) {
      const state = /\bexpect_version\s*:\s*Option\s*</.test(v.fields)
        ? 'optional'
        : /#\[serde\([^\]]*\bdefault\b[^\]]*\]\s*(?:pub\s+)?expect_version\s*:/.test(v.fields)
          ? 'defaulted'
          : /\bexpect_version\s*:/.test(v.fields)
            ? null
            : 'missing';
      if (!state) continue;
      out.push({
        key: `${f.path} | ${e[1]}::${v.name}: ${state}`,
        path: f.path,
        line: lineOf(code, v.index),
        message:
          state === 'missing'
            ? `\`${e[1]}::${v.name}\` carries no \`expect_version\`: a double or late tap applies twice`
            : `\`${e[1]}::${v.name}\` takes ${state === 'optional' ? '`expect_version: Option<u64>`' : 'a `#[serde(default)]` `expect_version`'}: a client that leaves it out skips the stale-tap check`,
      });
    }
  }
  return out;
}

function protocolFindings(f) {
  const out = [];
  const code = stripCode(f.text, 'js');
  for (const m of code.matchAll(/\bexpectVersion\s*\?\s*:/g)) {
    const lineStart = f.text.lastIndexOf('\n', m.index) + 1;
    const type = /type:\s*"([\w-]+)"/.exec(f.text.slice(lineStart, m.index))?.[1] ?? '?';
    out.push({
      key: `${f.path} | ${type}: expectVersion?`,
      path: f.path,
      line: lineOf(code, m.index),
      message: `\`${type}\` makes \`expectVersion\` optional, so a client can send it unversioned`,
    });
  }
  return out;
}

function scriptFindings(f, paced) {
  const out = [];
  const code = stripCode(f.text, 'js');
  for (const m of f.text.matchAll(/\btype\s*:\s*(['"])(show-[\w-]+)\1/g)) {
    if (!paced.has(m[2]) || code.slice(m.index, m.index + 4) !== 'type') continue; // inside a comment or string
    let depth = 0;
    let open = -1;
    for (let k = m.index; k >= 0; k--) {
      if (code[k] === '}') depth++;
      else if (code[k] === '{') {
        if (depth === 0) {
          open = k;
          break;
        }
        depth--;
      }
    }
    if (open < 0 || ASSERTION.test(calleeOf(code, open) ?? '')) continue;
    const body = code.slice(open + 1, matchBracket(code, open));
    if (/\bexpectVersion\b|\.\.\./.test(body)) continue;
    out.push({
      key: `${f.path} | ${m[2]}`,
      path: f.path,
      line: lineOf(code, m.index),
      message: `sends \`{ type: "${m[2]}" }\` without \`expectVersion\`; real clients always version it, so the journey proves a path no phone takes`,
    });
  }
  return out;
}

export default {
  id: 'versioned-commands',
  klass: 'C',
  title: 'every show-changing host command carries a required expect_version',
  fix:
    'give the command a required version: Rust `expect_version: u64` (no `Option`, no `#[serde(default)]`), checked against the show version inside the lobby lock where the command applies; TypeScript `expectVersion: number`; journeys send `expectVersion` read from the last snapshot. Never rely on the page disabling a button.',
  files: (p) => isRust(p) || isProtocol(p) || isScript(p),
  scan(files, tree) {
    const paced = pacedTypes(tree.read(PROTOCOL_SHOW));
    return files.flatMap((f) => (isRust(f.path) ? rustFindings(f) : isProtocol(f.path) ? protocolFindings(f) : scriptFindings(f, paced)));
  },
};
