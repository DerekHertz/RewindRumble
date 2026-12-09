// Class E proof: the room-gm-urls rule fails on the real code behind #165 P2-1 (GM URLs in room frames).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureTree, runRules } from './lib.mjs';
import rule from './rules/room-gm-urls.mjs';

// crates/server/src/lobby.rs on master: the room roster and the show deck both render GM-listener URLs, which every
// guest phone receives in room frames.
const LOBBY_RS = `
pub async fn roster(state: &AppState) -> Roster {
    let store = state.store.lock().await;
    Roster {
        members: store
            .members
            .iter()
            .map(|m| {
                // Selfie URLs point at the GM-guarded GM listener (\`/api/gm/...\`),
                // the same origin that serves \`/tv\` and \`/play\`.
                let api = m.to_api(UrlScope::Gm);
                (api.id, api.name, api.avatar)
            })
            .collect(),
    }
}

pub async fn deck_source(state: &AppState) -> DeckSource {
    DeckSource {
        media: store.media.iter().map(|m| m.to_api(UrlScope::Gm)).collect(),
    }
}
`;

const run = (files) => runRules([rule], fixtureTree(files), {}, { today: '2026-12-08' }).problems;

test('#165 P2-1: GM-scoped selfie and media URLs in room payloads are refused, by function', () => {
  const p = run({ 'crates/server/src/lobby.rs': LOBBY_RS });
  assert.deepEqual(p.map((x) => x.split(': [')[0]), ['crates/server/src/lobby.rs:11', 'crates/server/src/lobby.rs:20']);
  assert.match(p[0], /`roster` renders `UrlScope::Gm` outside the GM handlers/);
  assert.match(p[1], /`deck_source`/);
  assert.match(p[0], /fix: only the GM handler modules \(gm\.rs, gm_\*\.rs, gm\/\) render `UrlScope::Gm`/);
});

test('a hand-built /api/gm/ URL outside the GM handlers is refused too', () => {
  const p = run({ 'crates/server/src/show.rs': 'fn photo(id: &str) -> String {\n    format!("/api/gm/media/{id}/file")\n}\n' });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /show\.rs:2: .*`photo` renders a `\/api\/gm\/` URL/);
});

test('GM handlers, the scope definition, token scopes, tests and comments pass', () => {
  const files = {
    'crates/server/src/gm.rs': 'fn list() { m.to_api(UrlScope::Gm); }\n',
    'crates/server/src/model.rs': 'fn to_api() { match s { UrlScope::Gm => format!("/api/gm/members/{}/selfie", id) } }\n',
    'crates/server/src/submit.rs': 'fn me() { member.to_api(UrlScope::Token(&token)); }\n',
    'crates/server/src/show.rs': '// UrlScope::Gm\n#[cfg(test)]\nmod tests {\n    fn media() { format!("/api/gm/media/{id}/file"); }\n}\n',
    'crates/server/src/tunnel.rs': 'fn probe() { for path in ["/api/gm/state"] {} }\n',
  };
  assert.deepEqual(run(files), []);
});

test('a GM-only handler module beside gm.rs may render GM URLs; a room module may not', () => {
  const gmOnly = 'pub async fn list_devices(state: &AppState) -> Json<Vec<Member>> {\n    Json(store.members.iter().map(|m| m.to_api(UrlScope::Gm)).collect())\n}\n';
  assert.deepEqual(run({ 'crates/server/src/gm_device.rs': gmOnly, 'crates/server/src/gm/studio.rs': gmOnly }), []);
  assert.equal(run({ 'crates/server/src/lobby.rs': gmOnly, 'crates/server/src/gmx.rs': gmOnly }).length, 2);
});
