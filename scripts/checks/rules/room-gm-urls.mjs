// Class E: GM-only URLs in payloads that guests receive.
// `/api/gm/*` is served only on the GM listener (laptop), so a URL built for it and put into a room frame or a guest
// response is a dead link on every guest phone (the guest listener 404s it) and points guests at the GM API (#165
// P2-1: room frames carry `/api/gm/...` selfie and media URLs from lobby.rs `roster()` and `deck_source`; the web
// worked around it in #131/#137 with `withoutGmSelfies` in apps/web/src/lib/roomSocket.ts: "A guest phone can't load
// GM-served selfies").
// GM URLs belong to the GM handlers in gm.rs; model.rs only defines how each scope spells them.

import { stripCode, rustFns, enclosingFn, rustTestRanges, lineOf } from '../lib.mjs';

/** GM handler modules (gm.rs, gm_*.rs, gm/) and model.rs, which defines how each scope spells its URLs. */
const OWNER = /^crates\/server\/src\/(?:gm(?:_\w+)?\.rs|gm\/.*\.rs|model\.rs)$/;

export default {
  id: 'room-gm-urls',
  klass: 'E',
  title: 'GM-only URLs stay in GM handlers; room and guest payloads never carry /api/gm/',
  fix:
    'only the GM handler modules (gm.rs, gm_*.rs, gm/) render `UrlScope::Gm`. For anything a room frame or guest response carries, use a URL the guest listener serves (a token scope, or a room scope and route served on both listeners), so guest phones can load it without the GM API.',
  files: (p) => p.startsWith('crates/server/src/') && p.endsWith('.rs') && !OWNER.test(p),
  scan(files) {
    const out = [];
    for (const f of files) {
      const code = stripCode(f.text, 'rust');
      const tests = rustTestRanges(code);
      const fns = rustFns(code);
      const hits = [
        ...[...code.matchAll(/\bUrlScope\s*::\s*Gm\b/g)].map((m) => ({ index: m.index, what: '`UrlScope::Gm`' })),
        ...[...f.text.matchAll(/\bformat!\s*\(\s*"\/api\/gm\//g)].filter((m) => code.startsWith('format!', m.index)).map((m) => ({ index: m.index, what: 'a `/api/gm/` URL' })),
      ];
      for (const h of hits) {
        if (tests.some(([a, b]) => h.index > a && h.index < b)) continue;
        const fn = enclosingFn(fns, h.index)?.name ?? '(top level)';
        out.push({
          key: `${f.path} | fn ${fn}`,
          path: f.path,
          line: lineOf(code, h.index),
          message: `\`${fn}\` renders ${h.what} outside the GM handlers; guest phones can't load it`,
        });
      }
    }
    return out;
  },
};
