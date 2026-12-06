// #133: `share-submit.mjs --apply` must only clear (on Ctrl+C) an invite base THIS run saved, and only while
// the GM server still holds exactly that base (round 2: compare-before-clear).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInviteBaseApplier, isQuickTunnelUrl } from './share-submit-lib.mjs';

/** A fake GM API: `post(url | null)` saves (then answers `status`), `current()` reads what is saved. */
function fakeGm({ status = 200, saved = null } = {}) {
  const gm = { posts: [], saved };
  gm.post = async (url) => {
    gm.posts.push(url);
    if (status === 200) gm.saved = url;
    return status;
  };
  gm.current = async () => gm.saved;
  return gm;
}

test('a refused quick-tunnel URL is never saved, so Ctrl+C never wipes the saved permanent invite base', async () => {
  const gm = fakeGm({ saved: 'https://family.example.com' });
  const applier = createInviteBaseApplier(gm.post, gm.current);
  assert.equal(await applier.apply('https://brave-otter.trycloudflare.com'), 'skipped-quick-tunnel');
  assert.equal(await applier.clear(), 'nothing');
  assert.deepEqual(gm.posts, [], 'no POST at all: the permanent base saved earlier stays');
  assert.equal(gm.saved, 'https://family.example.com');
});

test('a URL this run saved is cleared on shutdown, exactly once', async () => {
  const gm = fakeGm();
  const applier = createInviteBaseApplier(gm.post, gm.current);
  assert.equal(await applier.apply('https://rumble.example.ts.net'), 'saved');
  assert.equal(await applier.clear(), 'cleared');
  assert.equal(await applier.clear(), 'nothing');
  assert.deepEqual(gm.posts, ['https://rumble.example.ts.net', null]);
  assert.equal(gm.saved, null);
});

test('a save the GM API rejected (or never reached) is not cleared on shutdown', async () => {
  for (const unreachable of [false, true]) {
    const gm = fakeGm({ status: 400, saved: 'https://family.example.com' });
    const posts = [];
    const post = unreachable ? async (url) => { posts.push(url); throw new Error('ECONNREFUSED'); } : async (url) => (posts.push(url), gm.post(url));
    const applier = createInviteBaseApplier(post, gm.current);
    assert.notEqual(await applier.apply('https://rumble.example.ts.net'), 'saved');
    assert.notEqual(await applier.clear(), 'cleared');
    assert.deepEqual(posts, ['https://rumble.example.ts.net']);
    assert.equal(gm.saved, 'https://family.example.com');
  }
});

test('round 2 (A2 a): a different base the GM saved while the script ran is kept on Ctrl+C', async () => {
  const gm = fakeGm();
  const applier = createInviteBaseApplier(gm.post, gm.current);
  assert.equal(await applier.apply('https://rumble.example.ts.net'), 'saved');
  // The GM pastes a permanent base in GM Studio meanwhile.
  gm.saved = 'https://family.example.com';
  assert.equal(await applier.clear(), 'changed-by-gm');
  assert.deepEqual(gm.posts, ['https://rumble.example.ts.net'], 'no clearing POST');
  assert.equal(gm.saved, 'https://family.example.com');
});

test('round 2 (A2 b): Ctrl+C while the save is in flight waits for it, then clears the committed base', async () => {
  const gm = fakeGm();
  let respond;
  const post = async (url) => {
    gm.posts.push(url);
    gm.saved = url; // committed on the server...
    if (url === null) return 200;
    await new Promise((r) => (respond = r)); // ...but the response has not come back yet
    return 200;
  };
  const applier = createInviteBaseApplier(post, gm.current);
  const applying = applier.apply('https://rumble.example.ts.net');
  await new Promise((r) => setImmediate(r));
  const clearing = applier.clear(); // SIGINT now
  await new Promise((r) => setImmediate(r));
  respond();
  assert.equal(await applying, 'saved');
  assert.equal(await clearing, 'cleared');
  assert.deepEqual(gm.posts, ['https://rumble.example.ts.net', null]);
  assert.equal(gm.saved, null, 'no stopped tunnel left saved');
});

test('round 2 (A2 b): a save that committed but lost its response is still cleared (it is what the GM holds)', async () => {
  const gm = fakeGm();
  const post = async (url) => {
    gm.posts.push(url);
    gm.saved = url === null ? null : url.replace(/\/+$/, '');
    if (url !== null) throw new Error('socket hang up');
    return 200;
  };
  const applier = createInviteBaseApplier(post, gm.current);
  assert.equal(await applier.apply('https://rumble.example.ts.net/'), 'unreachable');
  assert.equal(await applier.clear(), 'cleared');
  assert.deepEqual(gm.posts, ['https://rumble.example.ts.net/', null]);
  assert.equal(gm.saved, null);
});

test('round 2: when the current base cannot be read, nothing is cleared', async () => {
  const gm = fakeGm();
  const applier = createInviteBaseApplier(gm.post, async () => { throw new Error('ECONNREFUSED'); });
  assert.equal(await applier.apply('https://rumble.example.ts.net'), 'saved');
  assert.equal(await applier.clear(), 'unreachable');
  assert.deepEqual(gm.posts, ['https://rumble.example.ts.net']);
});

test('quick-tunnel URLs are recognised; permanent hosts are not', () => {
  for (const yes of ['https://a-b.trycloudflare.com', 'https://A-B.TRYCLOUDFLARE.COM/', 'https://trycloudflare.com']) assert.ok(isQuickTunnelUrl(yes), yes);
  for (const no of ['https://rumble.example.com', 'https://trycloudflare.com.evil.net', 'https://box.tail1234.ts.net', null, '']) assert.ok(!isQuickTunnelUrl(no), String(no));
});
