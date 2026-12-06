import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkRepository, repositoryPolicyViolations } from './repository-policy.mjs';

test('tracked paths comply with repository policy', () => {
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
