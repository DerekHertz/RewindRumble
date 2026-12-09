// `pnpm gameday -DryRun` resolves flags/env/URLs without pulling, building or starting the server.
// The git/exit-code tests copy the script into a throwaway repo and use a fake `-ServerExe`.
//   node --test scripts/gameday.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = fileURLToPath(new URL('./gameday.ps1', import.meta.url));
const skip = process.platform !== 'win32' && 'gameday.ps1 targets Windows PowerShell';
const baseEnv = { RR_CLOUDFLARED_BIN: 'C:\\fake\\cloudflared.exe', RR_QUICK_TUNNEL: '' };

function ps(file, args, env = {}, cwd) {
  return spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...args], {
    encoding: 'utf8',
    cwd,
    env: { ...process.env, ...baseEnv, ...env },
  });
}

function dryRun(args = [], env = {}) {
  const r = ps(script, ['-DryRun', ...args], env);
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

test('printed URLs always use localhost: wildcard/loopback -GmBind only', { skip }, () => {
  for (const bind of ['127.0.0.1:3001', '[::]:3001', '[::1]:3001']) {
    const c = dryRun(['-GmBind', bind]);
    assert.equal(c['url:tv'], 'http://localhost:3001/tv', bind);
    assert.equal(c['url:remote'], 'http://localhost:3001/gm', bind);
  }
});

test('DER-86: a -GmBind to one LAN address is refused (it would lock the laptop out of /gm)', { skip }, () => {
  for (const bind of ['192.168.1.50:3001', '[fe80::1]:4001']) {
    const r = ps(script, ['-DryRun', '-GmBind', bind]);
    assert.notEqual(r.status, 0, bind);
    assert.doesNotMatch(r.stdout, /DRY RUN/, bind);
    assert.match(r.stderr, /lock this laptop out of \/gm/, bind);
    assert.match(r.stderr, /http:\/\/localhost:\d+\/gm/, bind);
    assert.match(r.stderr, /-GmBind 0\.0\.0\.0:\d+/, bind);
  }
});

test('invalid -GmBind / -SubmitBind fail non-zero before any pull/build/dry-run output', { skip }, () => {
  for (const args of [
    ['-GmBind', 'invalid'],
    ['-GmBind', '0.0.0.0:0'],
    ['-GmBind', '0.0.0.0:65536'],
    ['-GmBind', '0.0.0.0:'],
    ['-SubmitBind', '127.0.0.1:abc'],
    ['-SubmitBind', ':3002'],
    ['-GmBind', '0.0.0.0:3001', '-SubmitBind', '127.0.0.1:3001'],
  ]) {
    const r = ps(script, ['-DryRun', ...args]);
    assert.notEqual(r.status, 0, `${args.join(' ')} should fail`);
    assert.doesNotMatch(r.stdout, /DRY RUN/, args.join(' '));
    assert.match(r.stderr + r.stdout, /Bind/, args.join(' '));
  }
});

test('header documents calling the .ps1 directly on a fresh checkout (pnpm auto-install trap)', { skip }, () => {
  const src = fs.readFileSync(script, 'utf8');
  assert.match(src, /powershell -NoProfile -ExecutionPolicy Bypass -File scripts[\\/]gameday\.ps1/);
  assert.match(src, /fresh checkout/i);
  assert.ok(/^[\x00-\x7f]*$/.test(src), 'gameday.ps1 must stay ASCII-only for PS 5.1');
  const pkg = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  assert.equal(pkg.scripts.gameday, 'powershell -NoProfile -ExecutionPolicy Bypass -File scripts/gameday.ps1');
});

// ---- git + exit-code behaviour in a throwaway repo (no build, fake server) ----

function g(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-gameday-'));
  const origin = path.join(root, 'origin.git');
  const repo = path.join(root, 'repo');
  g(root, 'init', '-q', '--bare', '-b', 'master', origin);
  g(root, 'init', '-q', '-b', 'master', repo);
  g(repo, 'config', 'user.email', 't@t');
  g(repo, 'config', 'user.name', 't');
  g(repo, 'config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(repo, 'scripts'));
  fs.copyFileSync(script, path.join(repo, 'scripts', 'gameday.ps1'));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'local.env\nfake-server.cmd\nran.txt\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-q', '-m', 'init');
  g(repo, 'remote', 'add', 'origin', origin);
  g(repo, 'push', '-q', 'origin', 'master');
  const fake = path.join(repo, 'fake-server.cmd');
  fs.writeFileSync(fake, '@echo off\r\necho ran> "%~dp0ran.txt"\r\nexit /b 7\r\n');
  const run = (args = [], env = {}) => ps(path.join(repo, 'scripts', 'gameday.ps1'), ['-SkipBuild', '-LanOnly', '-ServerExe', fake, ...args], env, repo);
  const ran = () => fs.existsSync(path.join(repo, 'ran.txt'));
  return { root, origin, repo, run, ran, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('server exit code is propagated to the caller', { skip }, () => {
  const s = sandbox();
  try {
    const r = s.run(['-NoPull']);
    assert.ok(s.ran(), r.stderr);
    assert.equal(r.status, 7, r.stderr + r.stdout);
  } finally { s.cleanup(); }
});

test('on master: fetch + fast-forward to origin/master, then launch', { skip }, () => {
  const s = sandbox();
  try {
    const other = path.join(s.root, 'other');
    g(s.root, 'clone', '-q', s.origin, other);
    g(other, 'config', 'user.email', 't@t');
    g(other, 'config', 'user.name', 't');
    fs.writeFileSync(path.join(other, 'new.txt'), 'x');
    g(other, 'add', '.');
    g(other, 'commit', '-q', '-m', 'upstream');
    g(other, 'push', '-q', 'origin', 'master');
    const upstream = g(other, 'rev-parse', 'HEAD');
    const r = s.run();
    assert.equal(g(s.repo, 'rev-parse', 'HEAD'), upstream, r.stderr + r.stdout);
    assert.equal(r.status, 7, r.stderr + r.stdout);
  } finally { s.cleanup(); }
});

test('not on master: refuses with a clear message, never switches branch or touches ignored files', { skip }, () => {
  const s = sandbox();
  try {
    g(s.repo, 'checkout', '-q', '-b', 'feature');
    fs.writeFileSync(path.join(s.repo, 'local.env'), 'SECRET=keep');
    const r = s.run();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /Currently on 'feature'.*git checkout master.*-NoPull/s);
    assert.equal(g(s.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature');
    assert.equal(fs.readFileSync(path.join(s.repo, 'local.env'), 'utf8'), 'SECRET=keep');
    assert.ok(!s.ran(), 'server must not start');
  } finally { s.cleanup(); }
});

test('failed git fetch aborts non-zero without launching', { skip }, () => {
  const s = sandbox();
  try {
    g(s.repo, 'remote', 'set-url', 'origin', path.join(s.root, 'missing.git'));
    const r = s.run();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /git fetch failed/);
    assert.ok(!s.ran(), 'server must not start');
  } finally { s.cleanup(); }
});

test('non-fast-forward master aborts non-zero without launching', { skip }, () => {
  const s = sandbox();
  try {
    const other = path.join(s.root, 'other');
    g(s.root, 'clone', '-q', s.origin, other);
    g(other, 'config', 'user.email', 't@t');
    g(other, 'config', 'user.name', 't');
    fs.writeFileSync(path.join(other, 'a.txt'), 'a');
    g(other, 'add', '.');
    g(other, 'commit', '-q', '-m', 'upstream');
    g(other, 'push', '-q', 'origin', 'master');
    fs.writeFileSync(path.join(s.repo, 'b.txt'), 'b');
    g(s.repo, 'add', 'b.txt');
    g(s.repo, 'commit', '-q', '-m', 'local');
    const r = s.run();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /git merge --ff-only failed/);
    assert.ok(!s.ran(), 'server must not start');
  } finally { s.cleanup(); }
});

test('git status failure (not a repo) aborts non-zero without launching', { skip }, () => {
  const s = sandbox();
  try {
    fs.rmSync(path.join(s.repo, '.git'), { recursive: true, force: true });
    const r = s.run([], { GIT_CEILING_DIRECTORIES: s.root });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /git status failed/);
    assert.ok(!s.ran(), 'server must not start');
  } finally { s.cleanup(); }
});

test('-GmBind / -SubmitBind must be numeric SocketAddr (IPv4 dotted-quad or [IPv6]:port)', { skip }, () => {
  for (const args of [
    ['-GmBind', 'localhost:4001'],
    ['-SubmitBind', 'localhost:4002'],
    ['-GmBind', '[::::]:4001'],
    ['-GmBind', 'gameday-pc:4001'],
    ['-GmBind', '1.2.3:4001'],
    ['-GmBind', '256.0.0.1:4001'],
    ['-GmBind', '0x7f.0.0.1:4001'],
    ['-GmBind', '[1.2.3.4]:4001'],
    ['-GmBind', '::1:4001'],
  ]) {
    const r = ps(script, ['-DryRun', ...args]);
    assert.notEqual(r.status, 0, `${args.join(' ')} should fail`);
    assert.doesNotMatch(r.stdout, /DRY RUN/, args.join(' '));
    assert.match(r.stderr, /Invalid -(Gm|Submit)Bind/, args.join(' '));
  }
  assert.equal(dryRun(['-GmBind', '[::]:4001'])['url:tv'], 'http://localhost:4001/tv');
  assert.equal(dryRun(['-SubmitBind', '[::1]:4002'])['env:RR_SUBMIT_BIND'], '[::1]:4002');
});

test('-GmBind / -SubmitBind reject a trailing newline (anchor is \\z, not $)', { skip }, () => {
  for (const args of [
    ['-GmBind', '127.0.0.1:4001\n'],
    ['-SubmitBind', '127.0.0.1:4002\n'],
  ]) {
    const r = ps(script, ['-DryRun', ...args]);
    assert.notEqual(r.status, 0, `${JSON.stringify(args)} should fail`);
    assert.doesNotMatch(r.stdout, /DRY RUN/, JSON.stringify(args));
    assert.match(r.stderr, /Invalid -(Gm|Submit)Bind/, JSON.stringify(args));
  }
});

test('git rev-parse failure for the HEAD sha aborts non-zero without launching', { skip }, () => {
  const s = sandbox();
  try {
    fs.rmSync(path.join(s.repo, '.git'), { recursive: true, force: true });
    const r = s.run(['-NoPull'], { GIT_CEILING_DIRECTORIES: s.root });
    assert.notEqual(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stderr + r.stdout, /git rev-parse failed/);
    assert.doesNotMatch(r.stderr + r.stdout, /HEAD unknown/);
    assert.ok(!s.ran(), 'server must not start');
  } finally { s.cleanup(); }
});

test('fast-forward never overwrites an ignored local file that upstream now tracks', { skip }, () => {
  const s = sandbox();
  try {
    const other = path.join(s.root, 'other');
    g(s.root, 'clone', '-q', s.origin, other);
    g(other, 'config', 'user.email', 't@t');
    g(other, 'config', 'user.name', 't');
    fs.writeFileSync(path.join(other, 'local.env'), 'UPSTREAM=1');
    g(other, 'add', '-f', 'local.env');
    g(other, 'commit', '-q', '-m', 'upstream tracks local.env');
    g(other, 'push', '-q', 'origin', 'master');
    fs.writeFileSync(path.join(s.repo, 'local.env'), 'SECRET=keep');
    const before = g(s.repo, 'rev-parse', 'HEAD');
    const r = s.run();
    assert.notEqual(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stderr + r.stdout, /git merge --ff-only failed/);
    assert.equal(fs.readFileSync(path.join(s.repo, 'local.env'), 'utf8'), 'SECRET=keep');
    assert.equal(g(s.repo, 'rev-parse', 'HEAD'), before);
    assert.ok(!s.ran(), 'server must not start');
  } finally { s.cleanup(); }
});
