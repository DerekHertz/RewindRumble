// `pnpm gameday -DryRun` resolves flags/env/URLs without pulling, building or starting the server.
//   node --test scripts/gameday.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./gameday.ps1', import.meta.url));
const skip = process.platform !== 'win32' && 'gameday.ps1 targets Windows PowerShell';

function dryRun(args = [], env = {}) {
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-DryRun', ...args], {
    encoding: 'utf8',
    env: { ...process.env, RR_CLOUDFLARED_BIN: 'C:\\fake\\cloudflared.exe', RR_QUICK_TUNNEL: '', ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /DRY RUN: no pull, no build, no server/);
  return Object.fromEntries(r.stdout.split(/\r?\n/).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}

test('-DryRun defaults: quick tunnel, pull + build, GM on :3001, submit on loopback :3002', { skip }, () => {
  const c = dryRun();
  assert.equal(c.pull, 'fetch+ff');
  assert.equal(c.build, 'build');
  assert.equal(c['env:RR_QUICK_TUNNEL'], '1');
  assert.equal(c['env:RR_CLOUDFLARED_BIN'], 'C:\\fake\\cloudflared.exe');
  assert.equal(c['env:RR_GM_BIND'], '0.0.0.0:3001');
  assert.equal(c['env:RR_SUBMIT_BIND'], '127.0.0.1:3002');
  assert.equal(c['env:RR_WEB_DIST'], 'apps\\web\\dist');
  assert.equal(c['url:studio'], 'http://localhost:3001/gm/studio');
});

test('-LanOnly drops the quick tunnel even if RR_QUICK_TUNNEL was inherited', { skip }, () => {
  const c = dryRun(['-LanOnly'], { RR_QUICK_TUNNEL: '1' });
  assert.equal(c.mode, 'Wi-Fi / LAN only');
  assert.equal(c['env:RR_QUICK_TUNNEL'], '');
});

test('-SkipBuild and -NoPull are reflected in the plan', { skip }, () => {
  const c = dryRun(['-SkipBuild', '-NoPull']);
  assert.equal(c.build, 'skip');
  assert.equal(c.pull, 'skip');
});

test('custom -GmBind / -SubmitBind flow into env and every printed URL', { skip }, () => {
  const c = dryRun(['-GmBind', '0.0.0.0:4001', '-SubmitBind', '127.0.0.1:4002']);
  assert.equal(c['env:RR_GM_BIND'], '0.0.0.0:4001');
  assert.equal(c['env:RR_SUBMIT_BIND'], '127.0.0.1:4002');
  assert.equal(c['url:studio'], 'http://localhost:4001/gm/studio');
  assert.equal(c['url:tv'], 'http://localhost:4001/tv');
  assert.equal(c['url:remote'], 'http://localhost:4001/gm');
});
