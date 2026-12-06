import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

export function repositoryPolicyViolations(paths) {
  return paths.flatMap((file) => {
    // Windows and macOS file systems are case-insensitive: .Agents/ is .agents/ on disk.
    const folded = file.toLowerCase();
    const name = folded.split('/').at(-1);
    if (['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock'].includes(name)) {
      return [`${file}: remove this lockfile; pnpm-lock.yaml is the JavaScript workspace lockfile`];
    }
    if (folded.startsWith('content/local/') || folded.startsWith('.agents/') || /^\.env(?:\.|$)/.test(name) || name.endsWith('.secret')) {
      return [`${file}: remove this private path from Git; use fictional content/demo fixtures`];
    }
    return [];
  });
}

export function checkRepository(root) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--full-name', '--', ':/'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  return repositoryPolicyViolations(files);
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
