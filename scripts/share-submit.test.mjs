// #133 round 1: `share-submit.mjs --apply` must only clear (on Ctrl+C) an invite base THIS run saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInviteBaseApplier, isQuickTunnelUrl } from './share-submit-lib.mjs';

function fakeGm(status = 200) {
  const posts = [];
  return { posts, post: async (url) => (posts.push(url), status) };
}

test('a refused quick-tunnel URL is never saved, so Ctrl+C never wipes the saved permanent invite base', async () => {
  const gm = fakeGm();
  const applier = createInviteBaseApplier(gm.post);
  assert.equal(await applier.apply('https://brave-otter.trycloudflare.com'), 'skipped-quick-tunnel');
  assert.equal(await applier.clear(), false);
  assert.deepEqual(gm.posts, [], 'no POST at all: the permanent base saved earlier stays');
});

test('a URL this run saved is cleared on shutdown, exactly once', async () => {
  const gm = fakeGm();
  const applier = createInviteBaseApplier(gm.post);
  assert.equal(await applier.apply('https://rumble.example.ts.net'), 'saved');
  assert.equal(await applier.clear(), true);
  assert.equal(await applier.clear(), false);
  assert.deepEqual(gm.posts, ['https://rumble.example.ts.net', null]);
});

test('a save the GM API rejected (or never reached) is not cleared on shutdown', async () => {
  for (const post of [fakeGm(400).post, async () => { throw new Error('ECONNREFUSED'); }]) {
    const posts = [];
    const applier = createInviteBaseApplier(async (url) => (posts.push(url), post(url)));
    assert.notEqual(await applier.apply('https://rumble.example.ts.net'), 'saved');
    assert.equal(await applier.clear(), false);
    assert.deepEqual(posts, ['https://rumble.example.ts.net']);
  }
});

test('quick-tunnel URLs are recognised; permanent hosts are not', () => {
  for (const yes of ['https://a-b.trycloudflare.com', 'https://A-B.TRYCLOUDFLARE.COM/', 'https://trycloudflare.com']) assert.ok(isQuickTunnelUrl(yes), yes);
  for (const no of ['https://rumble.example.com', 'https://trycloudflare.com.evil.net', 'https://box.tail1234.ts.net', null, '']) assert.ok(!isQuickTunnelUrl(no), String(no));
});
