import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkRepository, gitignoreCoverageViolations, repositoryPolicyViolations } from './repository-policy.mjs';

test('tracked paths comply with repository policy', () => {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  assert.equal(execFileSync('git', ['ls-files', '--', 'content/local', '.agents'], { cwd: root, encoding: 'utf8' }), '');
  assert.deepEqual(checkRepository(process.cwd()), []);
});

test('a subdirectory invocation still rejects prohibited files at the repository root', () => {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const temporary = mkdtempSync(path.join(tmpdir(), 'rr-policy-index-'));
  const index = path.join(temporary, 'index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    execFileSync('git', ['read-tree', 'HEAD'], { cwd: root, env });
    const run = () => spawnSync(process.execPath, [path.join(root, 'scripts/repository-policy.mjs')], {
      cwd: path.join(root, 'scripts'), env, encoding: 'utf8',
    });
    assert.equal(run().status, 0);
    const blob = execFileSync('git', ['rev-parse', 'HEAD:pnpm-lock.yaml'], { cwd: root, encoding: 'utf8' }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},package-lock.json`], { cwd: root, env });
    const rejected = run();
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /package-lock\.json: remove this lockfile/);
    execFileSync('git', ['update-index', '--force-remove', 'package-lock.json'], { cwd: root, env });
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},.agents/MEMORY.md`], { cwd: root, env });
    const ownerRecord = run();
    assert.equal(ownerRecord.status, 1);
    assert.match(ownerRecord.stderr, /\.agents\/MEMORY\.md: remove this private path/);
    execFileSync('git', ['update-index', '--force-remove', '.agents/MEMORY.md'], { cwd: root, env });
    // Windows and macOS file systems treat these as content/local and .agents.
    for (const alias of ['content/Local/dummy.json', '.Agents/dummy.md']) {
      execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${alias}`], { cwd: root, env });
      const aliased = run();
      assert.equal(aliased.status, 1, alias);
      assert.ok(aliased.stderr.includes(`${alias}: remove this private path`), aliased.stderr);
      execFileSync('git', ['update-index', '--force-remove', alias], { cwd: root, env });
    }
  } finally {
    unlinkSync(index);
    rmdirSync(temporary);
  }
});

test('rejects alternate lockfiles and private paths, including forced tracked files', () => {
  const violations = repositoryPolicyViolations([
    'package-lock.json', 'apps/web/yarn.lock', 'npm-shrinkwrap.json',
    'content/local/family.json', '.env', 'apps/web/.env.production', 'invite.secret', '.agents/MEMORY.md',
  ]);
  assert.equal(violations.length, 8);
  assert.ok(violations.every((message) => message.includes('remove')));
});

test('private paths and alternate lockfiles match regardless of letter case', () => {
  const violations = repositoryPolicyViolations([
    'content/Local/dummy.json', 'CONTENT/LOCAL/family.json', '.Agents/dummy.md', '.AGENTS/STATE.md',
    'apps/web/.ENV', '.Env.local', 'invite.SECRET', 'Package-Lock.json', 'apps/web/Yarn.lock',
  ]);
  assert.equal(violations.length, 9, violations.join('\n'));
});

test('keeps fictional fixtures, pnpm lockfile, and names that are not private paths', () => {
  assert.deepEqual(repositoryPolicyViolations([
    'pnpm-lock.yaml', 'content/demo/family.json', 'docs/environment.md',
    'content/localized/messages.json', 'apps/web/src/secrets.ts',
  ]), []);
});

// `git check-ignore -z -v` record: source, line, pattern, path, each NUL-terminated.
const hit = (source, line, pattern, pathname) => `${source}\0${line}\0${pattern}\0${pathname}\0`;

test('gitignore coverage names the line to add, and refuses a match that is not this repo\'s .gitignore', () => {
  const covered = hit('.gitignore', 10, 'content/local/', 'content/local/') + hit('.gitignore', 12, '.agents/', '.agents/');
  assert.deepEqual(gitignoreCoverageViolations(covered), []);
  // `git check-ignore` omits the trailing slash when the directory exists on disk.
  assert.deepEqual(gitignoreCoverageViolations(hit('.gitignore', 10, 'content/local/', 'content/local') + hit('.gitignore', 12, '.agents/', '.agents')), []);
  const missing = gitignoreCoverageViolations(hit('.gitignore', 12, '.agents/', '.agents/'));
  assert.equal(missing.length, 1);
  assert.match(missing[0], /^content\/local\/ is not ignored by \.gitignore: add a "content\/local\/" line/);
  const foreign = gitignoreCoverageViolations(hit('/home/owner/.gitignore', 1, 'content/local/', 'content/local/') + hit('.git/info/exclude', 1, '.agents/', '.agents/'));
  assert.match(foreign[0], /content\/local\/ is ignored by \/home\/owner\/\.gitignore, not by \.gitignore: add a "content\/local\/" line/);
  assert.match(foreign[1], /\.agents\/ is ignored by \.git\/info\/exclude, not by \.gitignore: add a "\.agents\/" line/);
});

test('a Windows drive-letter ignore source is named whole, not cut at its colon', () => {
  const [problem] = gitignoreCoverageViolations(hit('F:\\Users\\owner\\global-exclude', 1, 'content/local/', 'content/local/') + hit('.gitignore', 2, '.agents/', '.agents/'));
  assert.equal(problem, 'content/local/ is ignored by F:\\Users\\owner\\global-exclude, not by .gitignore: add a "content/local/" line to .gitignore so family invite tokens and member data stay local');
});

test('the check fails when content/local is force-added or a private ignore line is removed', () => {
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const root = mkdtempSync(path.join(tmpdir(), 'rr-private-paths-'));
  const run = () => spawnSync(process.execPath, [path.join(repo, 'scripts/repository-policy.mjs')], { cwd: root, encoding: 'utf8' });
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    writeFileSync(path.join(root, '.gitignore'), 'content/local/\n.agents/\n');
    execFileSync('git', ['add', '.gitignore'], { cwd: root });
    const clean = run();
    assert.equal(clean.status, 0, clean.stderr);

    mkdirSync(path.join(root, 'content', 'local'), { recursive: true });
    writeFileSync(path.join(root, 'content', 'local', 'invites.json'), '{"token":"local"}\n');
    execFileSync('git', ['add', '-f', 'content/local/invites.json'], { cwd: root });
    const staged = run();
    assert.equal(staged.status, 1);
    assert.match(staged.stderr, /content\/local\/invites\.json: remove this private path from Git with `git rm --cached -- content\/local\/invites\.json`/);
    assert.doesNotMatch(staged.stderr, /is not ignored by \.gitignore/);

    execFileSync('git', ['rm', '-f', '--cached', 'content/local/invites.json'], { cwd: root });
    writeFileSync(path.join(root, '.gitignore'), '.agents/\n');
    const droppedLocal = run();
    assert.equal(droppedLocal.status, 1);
    assert.match(droppedLocal.stderr, /content\/local\/ is not ignored by \.gitignore: add a "content\/local\/" line to \.gitignore so family invite tokens and member data stay local/);

    writeFileSync(path.join(root, '.gitignore'), 'content/local/\n');
    const droppedAgents = run();
    assert.equal(droppedAgents.status, 1);
    assert.match(droppedAgents.stderr, /\.agents\/ is not ignored by \.gitignore: add a "\.agents\/" line to \.gitignore so local agent notes stay untracked/);

    const exclude = path.join(root, 'global-exclude');
    writeFileSync(exclude, 'content/local/\n.agents/\n');
    writeFileSync(path.join(root, '.gitignore'), '');
    execFileSync('git', ['config', 'core.excludesFile', exclude], { cwd: root });
    const globalOnly = run();
    assert.equal(globalOnly.status, 1);
    assert.match(globalOnly.stderr, /content\/local\/ is ignored by .*global-exclude, not by \.gitignore/);
    assert.match(globalOnly.stderr, /\.agents\/ is ignored by .*global-exclude, not by \.gitignore/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
