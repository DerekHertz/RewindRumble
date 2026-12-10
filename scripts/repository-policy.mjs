import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

// Trailing slash so `git check-ignore` matches the directory rule even when the
// directory is absent (a probe without the slash is not ignored until it exists).
export const PRIVATE_DIR_PROBES = [
  {
    probe: 'content/local/',
    fix: 'add a "content/local/" line to .gitignore so family invite tokens and member data stay local',
  },
  {
    probe: '.agents/',
    fix: 'add a ".agents/" line to .gitignore so local agent notes stay untracked',
  },
];

export function repositoryPolicyViolations(paths) {
  return paths.flatMap((file) => {
    // Windows and macOS file systems are case-insensitive: .Agents/ is .agents/ on disk.
    const folded = file.toLowerCase();
    const name = folded.split('/').at(-1);
    if (['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock'].includes(name)) {
      return [`${file}: remove this lockfile; pnpm-lock.yaml is the JavaScript workspace lockfile`];
    }
    if (folded.startsWith('content/local/') || folded.startsWith('.agents/') || /^\.env(?:\.|$)/.test(name) || name.endsWith('.secret')) {
      return [`${file}: remove this private path from Git with \`git rm --cached -- ${file}\`; use fictional content/demo fixtures`];
    }
    return [];
  });
}

/** `git check-ignore -v --no-index` stdout. Each probe must be decided by this repo's .gitignore. */
export function gitignoreCoverageViolations(checkIgnoreStdout, probes = PRIVATE_DIR_PROBES) {
  const decidedBy = new Map();
  for (const raw of String(checkIgnoreStdout).split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line) continue;
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const pathname = line.slice(tab + 1).replaceAll('\\', '/');
    const source = line.slice(0, tab).split(':')[0];
    for (const key of pathname.endsWith('/') ? [pathname, pathname.slice(0, -1)] : [pathname, `${pathname}/`]) {
      decidedBy.set(key, source);
    }
  }
  return probes.flatMap(({ probe, fix }) => {
    const source = decidedBy.get(probe);
    if (source === '.gitignore') return [];
    if (!source) return [`${probe} is not ignored by .gitignore: ${fix}`];
    return [`${probe} is ignored by ${source}, not by .gitignore: ${fix}`];
  });
}

function git(cwd, args, okStatuses) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (!okStatuses.includes(r.status)) {
    const detail = (r.stderr || r.stdout || '').trim();
    throw new Error(`git ${args.join(' ')} exited ${r.status}${detail ? `: ${detail}` : ''}`);
  }
  return r.stdout ?? '';
}

export function checkRepository(start) {
  const root = git(start, ['rev-parse', '--show-toplevel'], [0]).trim();
  const files = git(root, ['ls-files', '-z', '--cached', '--full-name', '--', ':/'], [0]).split('\0').filter(Boolean);
  const violations = repositoryPolicyViolations(files);
  // Same listing a reviewer runs. Case-aliased paths are reported by the scan above;
  // anything this pathspec still lists must be in the violations.
  for (const file of git(root, ['ls-files', '-z', '--', 'content/local', '.agents'], [0]).split('\0').filter(Boolean)) {
    if (!violations.some((message) => message.startsWith(`${file}:`))) {
      violations.push(`${file}: remove this private path from Git with \`git rm --cached -- ${file}\`; use fictional content/demo fixtures`);
    }
  }
  // --no-index: a force-added file is tracked, but the ignore rule must still be present.
  // Exit 1 means nothing matched, which is a violation, not a git failure.
  const ignore = git(root, ['check-ignore', '-v', '--no-index', '--', ...PRIVATE_DIR_PROBES.map((p) => p.probe)], [0, 1]);
  violations.push(...gitignoreCoverageViolations(ignore));
  return violations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const violations = checkRepository(process.cwd());
  if (violations.length) {
    console.error(violations.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Repository paths comply with pnpm and private-path policy.');
  }
}
