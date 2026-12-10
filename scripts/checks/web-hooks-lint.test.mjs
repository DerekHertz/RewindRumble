// The apps/web hooks lint actually runs, and it fails on a stale dependency or a bad disable
// taken from this tree (not a toy rule with the check commented out).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REQUIRED_STEPS } from '../merge-gate-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WEB = path.join(ROOT, 'apps/web');
const ESLINT = path.join(WEB, 'node_modules', 'eslint', 'bin', 'eslint.js');

const LINT_SCRIPT = 'eslint src --max-warnings 0 --report-unused-disable-directives';

function lintStdin(filename, code) {
  return spawnSync(process.execPath, [ESLINT, '--stdin', '--stdin-filename', filename, '--max-warnings', '0', '--report-unused-disable-directives'], {
    cwd: WEB,
    input: code,
    encoding: 'utf8',
  });
}

const output = (r) => `${r.stdout}\n${r.stderr}`;

test('apps/web lint script reports unused disable directives and is what the merge gate runs', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(WEB, 'package.json'), 'utf8'));
  const root = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.lint, LINT_SCRIPT);
  assert.equal(root.scripts.lint, 'pnpm --filter @rewind-rumble/web lint');
  const gate = fs.readFileSync(path.join(ROOT, 'scripts', 'merge-gate.mjs'), 'utf8');
  assert.match(gate, /run\('lint', 'pnpm', \['lint'\]\)/);
  assert.equal(REQUIRED_STEPS[REQUIRED_STEPS.indexOf('typecheck') + 1], 'lint');
});

test('removing capacity from ChibiCrowd\'s slot memo fails react-hooks/exhaustive-deps', () => {
  const file = path.join(WEB, 'src/components/lobby/ChibiCrowd.tsx');
  const src = fs.readFileSync(file, 'utf8');
  const needle = 'const slots = useMemo(() => new LayerSlots(capacity), [capacity]);';
  assert.equal(src.includes(needle), true);
  const broken = src.replace(needle, 'const slots = useMemo(() => new LayerSlots(capacity), []);');
  const r = lintStdin('src/components/lobby/ChibiCrowd.tsx', broken);
  assert.notEqual(r.status, 0, output(r));
  assert.match(output(r), /react-hooks\/exhaustive-deps/);
  assert.match(output(r), /capacity/);
});

test('a disable directive with no -- reason fails, and one with a reason is accepted', () => {
  const bare = `
import { useMemo } from "react";
export function Widget({ n }: { n: number }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => n + 1, []);
}
`;
  const bareRun = lintStdin('src/Widget.tsx', bare);
  assert.notEqual(bareRun.status, 0, output(bareRun));
  assert.match(output(bareRun), /rr\/require-disable-reason/);
  assert.match(output(bareRun), /-- reason/);

  const reasoned = `
import { useMemo } from "react";
export function Widget({ n }: { n: number }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- n is the mount's value; rebuilding would reset the widget
  return useMemo(() => n + 1, []);
}
`;
  const reasonedRun = lintStdin('src/Widget.tsx', reasoned);
  assert.equal(reasonedRun.status, 0, output(reasonedRun));
});

test('ChibiCrowd\'s upload-cache disable fails without its reason, and without the directive', () => {
  const file = path.join(WEB, 'src/components/lobby/ChibiCrowd.tsx');
  const src = fs.readFileSync(file, 'utf8');
  const line = 'const uploaded = useMemo(() => new Map<string, Uploaded>(), [built]); // eslint-disable-line react-hooks/exhaustive-deps -- invalidation signal: a new crowd texture starts with no uploads';
  assert.equal(src.includes(line), true);
  const noReason = src.replace(line, 'const uploaded = useMemo(() => new Map<string, Uploaded>(), [built]); // eslint-disable-line react-hooks/exhaustive-deps');
  const noReasonRun = lintStdin('src/components/lobby/ChibiCrowd.tsx', noReason);
  assert.notEqual(noReasonRun.status, 0, output(noReasonRun));
  assert.match(output(noReasonRun), /rr\/require-disable-reason/);

  const noDirective = src.replace(line, 'const uploaded = useMemo(() => new Map<string, Uploaded>(), [built]);');
  const noDirectiveRun = lintStdin('src/components/lobby/ChibiCrowd.tsx', noDirective);
  assert.notEqual(noDirectiveRun.status, 0, output(noDirectiveRun));
  assert.match(output(noDirectiveRun), /react-hooks\/exhaustive-deps/);
  assert.match(output(noDirectiveRun), /built/);
});

test('an unused disable directive fails under --report-unused-disable-directives', () => {
  const unused = `
import { useMemo } from "react";
export function Widget({ n }: { n: number }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- n is already a dependency
  return useMemo(() => n + 1, [n]);
}
`;
  const r = lintStdin('src/Widget.tsx', unused);
  assert.notEqual(r.status, 0, output(r));
  assert.match(output(r), /Unused eslint-disable directive \(no problems were reported from 'react-hooks\/exhaustive-deps'\)/);
});
