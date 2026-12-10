#!/usr/bin/env node
// merge-gate.mjs: merge a PR or branch onto the latest origin/master in a throwaway worktree,
// run every test suite and the verify skill on that exact merge commit, and write a sealed
// receipt to .agents/gates/<head-sha>.json. When the run passes with higher counts, the gate
// commits the raised floors on top of that merge (floors never fall without --allow-drop).
// The CoS fast-forwards master to the receipt's floor commit, and only after `--check` passes.
// See docs/MERGE_GATE.md.
//
//   node scripts/merge-gate.mjs <pr-number|branch> [--no-browser] [--no-comment]
//        [--pr-body <file>] [--allow-drop <suite>=<reason>]... [--work-root <dir>] [--receipt-dir <dir>]
//   (the owner's work root is F:\gate\RewindRumble, run with TEMP/TMP=F:\gate\RewindRumble\tmp; see docs/MERGE_GATE.md)
//   node scripts/merge-gate.mjs --check <head-sha|pr-number|branch> [--allow-no-browser] [--receipt-dir <dir>]
//   node scripts/merge-gate.mjs --print-baseline <receipt.json>
//
// Exit: 0 every step passed (and, for --check, the receipt is current and mergeable),
//       1 a step failed or the receipt is rejected, 2 usage error or the gate could not start.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA,
  COUNTED_STEPS,
  parseVitestJson,
  parseCargoTest,
  parseNodeTap,
  parseBotSelfTest,
  parseFormal,
  parseStaleness,
  parseVerifyDrive,
  evaluateStep,
  mergeBaselines,
  baselineFromReceipt,
  ratchetFloors,
  floorRatchetFromReceipt,
  floorCommitMessage,
  BASELINE_PATH,
  sealReceipt,
  receiptDigest,
  checkReceipt,
  blocking,
  describeTarget,
  receiptMarkdown,
} from './merge-gate-lib.mjs';

const SCRIPT = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(SCRIPT);
const IS_WIN = process.platform === 'win32';
const BASE_BRANCH = 'master';
const BASELINE_FILE = BASELINE_PATH;
const USER_PORTS = new Set([3001, 3002, 5173]);
const STEP_TIMEOUT_MS = 45 * 60 * 1000;
const STALENESS_TEMPLATE = path.join(os.homedir(), '.claude', 'skills', 'chief-of-staff', 'templates', 'test-staleness.mjs');
const RR_VERIFY = '.claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs';

class UsageError extends Error {}

// ---------------------------------------------------------------- small helpers

function git(args, opts = {}) {
  const r = spawnSync('git', args, { encoding: 'utf8', cwd: opts.cwd, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && !opts.allowFail) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  return r.status === 0 ? r.stdout.trim() : null;
}

const sha256File = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const isSha = (s) => /^[0-9a-f]{40}$/.test(s);
const now = () => new Date().toISOString();

function mainCheckoutRoot() {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: SCRIPT_DIR });
  return path.dirname(common);
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function killTree(pid) {
  if (IS_WIN) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  }
}

/** Processes whose command line contains `needle` (excluding this process and the query itself). */
function processesMatching(needle) {
  let rows = [];
  if (IS_WIN) {
    const ps = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains(${psQuote(needle)}) } | ForEach-Object { "$($_.ProcessId)\`t$($_.CommandLine)" }`;
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' });
    rows = (r.stdout || '').split(/\r?\n/).filter(Boolean).map((l) => {
      const i = l.indexOf('\t');
      return { pid: Number(l.slice(0, i)), cmd: l.slice(i + 1) };
    });
  } else {
    const r = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
    rows = (r.stdout || '').split('\n').map((l) => l.trim().match(/^(\d+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: Number(m[1]), cmd: m[2] })).filter((p) => p.cmd.includes(needle));
  }
  return rows.filter((p) => p.pid !== process.pid && !p.cmd.includes('Get-CimInstance Win32_Process'));
}

/**
 * The env for every gate step. CARGO_TARGET_DIR is always the gate's own <workRoot>/cargo-target:
 * an inherited one is ignored, because a dir shared with other checkouts lets cargo reuse their builds.
 * Exported for tests.
 */
export function gateStepEnv(cargoTarget, base = process.env) {
  const env = Object.fromEntries(Object.entries(base).filter(([k]) => k.toUpperCase() !== 'CARGO_TARGET_DIR'));
  Object.assign(env, { CARGO_TARGET_DIR: cargoTarget, FORCE_COLOR: '0', NO_COLOR: '1' });
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = `${path.join(os.homedir(), '.cargo', 'bin')}${path.delimiter}${env[pathKey] ?? ''}`;
  return env;
}

const psQuote = (s) => `'${s.replace(/'/g, "''")}'`;

/** Why the browser slot is taken, from `rr-verify runs` output and rr-verify processes. Exported for tests. */
export function verifyBusyReasons(runsText, procs) {
  const reasons = [];
  for (const m of runsText.matchAll(/^live\s+(\S+)\s+pid (\d+) \(([^)]*)\)/gm)) {
    if (m[3] !== 'gone') reasons.push(`rr-verify run ${m[1]} is live (pid ${m[2]})`);
  }
  for (const p of procs) reasons.push(`another rr-verify process is running: pid ${p.pid} ${p.cmd}`);
  return reasons;
}

// ---------------------------------------------------------------- argument parsing

function parseArgs(argv) {
  const a = { allowDrop: {} };
  const takes = { '--check': 'check', '--pr-body': 'prBody', '--work-root': 'workRoot', '--receipt-dir': 'receiptDir', '--print-baseline': 'printBaseline' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--no-browser') a.noBrowser = true;
    else if (k === '--no-comment') a.noComment = true;
    else if (k === '--allow-no-browser') a.allowNoBrowser = true;
    else if (k === '--help' || k === '-h') a.help = true;
    else if (k === '--allow-drop') {
      const v = argv[++i] ?? '';
      const m = v.match(/^([\w:-]+)=(.+)$/);
      if (!m) throw new UsageError('--allow-drop needs <suite>=<reason> (Derek\'s explicit OK)');
      a.allowDrop[m[1]] = m[2];
    } else if (takes[k]) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${k} needs a value`);
      a[takes[k]] = v;
    } else if (k.startsWith('-')) throw new UsageError(`unknown option ${k}`);
    else if (a.target) throw new UsageError(`unexpected argument ${k}`);
    else a.target = k;
  }
  if (!a.help && !a.check && !a.printBaseline && !a.target) throw new UsageError('give a PR number or branch, --check <head>, or --print-baseline <receipt>');
  for (const t of [a.target, a.check]) if (t && !/^[\w./-]+$/.test(t)) throw new UsageError(`not a PR number, branch or SHA: ${t}`);
  return a;
}

const USAGE = fs.readFileSync(SCRIPT, 'utf8').split('\n').slice(8, 16).map((l) => l.replace(/^\/\/ ?/, '')).join('\n');

// ---------------------------------------------------------------- target resolution

function fetchBase(cwd) {
  git(['fetch', '--quiet', 'origin', `+refs/heads/${BASE_BRANCH}:refs/remotes/origin/${BASE_BRANCH}`], { cwd });
  return git(['rev-parse', `refs/remotes/origin/${BASE_BRANCH}`], { cwd });
}

function resolveTarget(target, cwd) {
  if (/^\d+$/.test(target)) {
    const ref = `refs/merge-gate/pr-${target}`;
    git(['fetch', '--quiet', 'origin', `+refs/pull/${target}/head:${ref}`], { cwd });
    return { target: { pr: Number(target) }, headSha: git(['rev-parse', ref], { cwd }) };
  }
  if (git(['fetch', '--quiet', 'origin', `+refs/heads/${target}:refs/remotes/origin/${target}`], { cwd, allowFail: true }) !== null) {
    return { target: { branch: target }, headSha: git(['rev-parse', `refs/remotes/origin/${target}`], { cwd }) };
  }
  const local = git(['rev-parse', '--verify', '-q', `refs/heads/${target}`], { cwd, allowFail: true });
  if (local) return { target: { branch: target, local: true }, headSha: local };
  throw new UsageError(`no PR, remote branch or local branch named ${target}`);
}

/** Where the target points right now, without moving any local ref. */
function currentHeadOf(t, cwd) {
  if (t.pr) return (git(['ls-remote', 'origin', `refs/pull/${t.pr}/head`], { cwd }) || '').split(/\s/)[0] || null;
  if (t.local) return git(['rev-parse', '--verify', '-q', `refs/heads/${t.branch}`], { cwd, allowFail: true });
  if (t.branch) return (git(['ls-remote', 'origin', `refs/heads/${t.branch}`], { cwd }) || '').split(/\s/)[0] || null;
  return null;
}

// ---------------------------------------------------------------- step runner

function quoteForShell(a) {
  return /[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a;
}

function runLogged(cmd, args, { cwd, env, logFile, timeoutMs = STEP_TIMEOUT_MS, started }) {
  return new Promise((resolve) => {
    const fd = fs.openSync(logFile, 'w');
    fs.writeSync(fd, `$ ${cmd} ${args.join(' ')}\n# cwd ${cwd}\n`);
    const useShell = IS_WIN && /^(pnpm|npm|npx)$/.test(cmd);
    const child = useShell
      ? spawn([cmd, ...args].map(quoteForShell).join(' '), { cwd, env, stdio: ['ignore', fd, fd], shell: true, windowsHide: true })
      : spawn(cmd, args, { cwd, env, stdio: ['ignore', fd, fd], windowsHide: true, detached: !IS_WIN });
    started.add(child.pid);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    const done = (code) => {
      clearTimeout(timer);
      fs.closeSync(fd);
      const text = fs.readFileSync(logFile, 'utf8');
      resolve({ exitCode: timedOut ? 124 : code, text, timedOut });
    };
    child.on('error', (e) => {
      fs.writeSync(fd, `\nspawn error: ${e.message}\n`);
      done(127);
    });
    child.on('exit', (code) => {
      started.delete(child.pid);
      done(code ?? 1);
    });
  });
}

// ---------------------------------------------------------------- the gate

async function runGate(args) {
  const startedAt = now();
  const invokeCwd = SCRIPT_DIR;
  const mainRoot = mainCheckoutRoot();
  const receiptDir = path.resolve(args.receiptDir ?? path.join(mainRoot, '.agents', 'gates'));
  const workRoot = path.resolve(args.workRoot ?? path.join(os.tmpdir(), 'rr-merge-gate'));
  fs.mkdirSync(workRoot, { recursive: true });

  const lock = acquireLock(path.join(workRoot, 'gate.lock'));
  const started = new Set();
  let wt = null;
  let verifyRunId = null;
  const cargoTarget = path.join(workRoot, 'cargo-target');
  const cleanup = { killed: [], leftover: [], worktreeRemoved: null, verifyCleanup: null };
  try {
    const baseSha = fetchBase(invokeCwd);
    const { target, headSha } = resolveTarget(args.target, invokeCwd);
    const gateId = `${headSha.slice(0, 8)}-${startedAt.replace(/[-:]/g, '').replace(/\..*/, '')}`;
    const logsDir = path.join(workRoot, 'logs', gateId);
    fs.mkdirSync(logsDir, { recursive: true });
    wt = path.join(workRoot, `wt-${gateId}`);
    console.log(`merge-gate ${describeTarget({ target })}: head ${headSha}, base origin/${BASE_BRANCH} ${baseSha}`);
    console.log(`  worktree ${wt}\n  logs     ${logsDir}\n  cargo    ${cargoTarget} (gate-owned)`);

    const gateFiles = ['merge-gate.mjs', 'merge-gate-lib.mjs'].map((f) => path.join(SCRIPT_DIR, f));
    const gate = {
      gitSha: git(['rev-parse', 'HEAD'], { cwd: SCRIPT_DIR }),
      dirty: (git(['status', '--porcelain', '--', ...gateFiles], { cwd: SCRIPT_DIR }) || '') !== '',
      files: Object.fromEntries(gateFiles.map((f) => [path.basename(f), sha256File(f)])),
      node: process.version,
    };

    const steps = [];
    let baseline = { source: 'none', values: {} };
    let verifyRun = null;
    const record = (id, raw) => {
      const s = { id, ...raw };
      const ev = evaluateStep(s, baseline.values, args.allowDrop);
      Object.assign(s, ev);
      steps.push(s);
      console.log(`  ${s.status.padEnd(7)} ${id}${s.status === 'pass' ? '' : `: ${s.reasons.join('; ').slice(0, 400)}`}`);
      return s;
    };

    // 1. merge
    git(['worktree', 'add', '--quiet', '--detach', wt, baseSha], { cwd: invokeCwd });
    const message = target.pr ? `Merge pull request #${target.pr} (merge-gate)` : `Merge branch '${target.branch}' (merge-gate)`;
    const m = spawnSync('git', ['merge', '--no-ff', '--no-edit', '-m', message, headSha], { cwd: wt, encoding: 'utf8' });
    fs.writeFileSync(path.join(logsDir, 'merge.log'), `${m.stdout}\n${m.stderr}`);
    let mergeSha = null;
    let mergeTree = null;
    let ranOnTree = null;
    let floorSha = null;
    let floorBaseline = null;
    if (m.status !== 0) {
      spawnSync('git', ['merge', '--abort'], { cwd: wt });
      record('merge', { exitCode: m.status, counts: null, problems: [`merge conflict or merge error: ${(m.stdout + m.stderr).trim().split('\n').slice(-3).join(' | ')}`] });
    } else {
      mergeSha = git(['rev-parse', 'HEAD'], { cwd: wt });
      mergeTree = git(['rev-parse', 'HEAD^{tree}'], { cwd: wt });
      ranOnTree = mergeTree;
      floorSha = mergeSha;
      // Keep the merge commit reachable after the worktree goes, so master can fast-forward to it.
      git(['update-ref', `refs/merge-gate/${headSha}`, mergeSha], { cwd: wt });
      record('merge', { exitCode: 0, counts: { mergeSha }, problems: [] });

      baseline = resolveBaseline({ baseSha, receiptDir, wt });
      console.log(`  baseline from ${baseline.source}`);

      const env = gateStepEnv(cargoTarget);
      const log = (name) => path.join(logsDir, `${name.replace(/[:]/g, '-')}.log`);
      const run = (id, cmd, cmdArgs, extra = {}) => runLogged(cmd, cmdArgs, { cwd: wt, env: extra.env ?? env, logFile: log(id), started });

      // 2. install, then every suite even if one fails (the receipt shows the whole picture)
      const inst = await run('install', 'pnpm', ['install', '--frozen-lockfile', '--config.strict-dep-builds=false']);
      record('install', { exitCode: inst.exitCode, counts: null, problems: inst.timedOut ? ['timed out'] : [] });

      const tc = await run('typecheck', 'pnpm', ['-r', 'typecheck']);
      record('typecheck', { exitCode: tc.exitCode, counts: null, problems: [] });

      // apps/web hooks lint (react-hooks + unused-disable + a -- reason on every disable).
      const lint = await run('lint', 'pnpm', ['lint']);
      record('lint', { exitCode: lint.exitCode, counts: null, problems: [] });

      for (const [id, dir] of [['vitest:web', 'apps/web'], ['vitest:design-system', 'packages/design-system']]) {
        const json = path.join(logsDir, `${id.replace(':', '-')}.json`);
        fs.rmSync(json, { force: true });
        const r = await run(id, 'pnpm', ['--dir', dir, 'exec', 'vitest', 'run', '--reporter=default', '--reporter=json', `--outputFile.json=${json}`]);
        record(id, { exitCode: r.exitCode, ...parseVitestJson(fs.existsSync(json) ? fs.readFileSync(json, 'utf8') : '') });
      }

      // The workspace-wide cargo test fails in the Tauri desktop build script; test the crates.
      const cg = await run('cargo', 'cargo', ['test', '--locked', '-p', 'rewind-rumble-server', '-p', 'rewind-rumble-chat-parser']);
      record('cargo', { exitCode: cg.exitCode, ...parseCargoTest(cg.text) });

      const nodeTests = (git(['ls-files', '--', '*.test.mjs'], { cwd: wt }) || '').split('\n').filter((f) => f && !/^(apps|packages)\//.test(f));
      const tap = path.join(logsDir, 'node-tests.tap');
      const nt = await run('node-tests', process.execPath, ['--test', '--test-reporter=tap', `--test-reporter-destination=${tap}`, '--test-reporter=spec', '--test-reporter-destination=stdout', ...nodeTests]);
      record('node-tests', { exitCode: nt.exitCode, ...parseNodeTap(fs.existsSync(tap) ? fs.readFileSync(tap, 'utf8') : ''), files: nodeTests });

      const bot = await run('bot-self-test', process.execPath, ['scripts/playtest-bots.mjs', '--self-test']);
      record('bot-self-test', { exitCode: bot.exitCode, ...parseBotSelfTest(bot.text) });

      for (const mode of ['show', 'gm-guard']) {
        const r = IS_WIN
          ? await run(`formal:${mode}`, 'powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'verification/run.ps1', '--mode', mode])
          : await run(`formal:${mode}`, 'bash', ['verification/run.sh', '--mode', mode]);
        record(`formal:${mode}`, { exitCode: r.exitCode, ...parseFormal(r.text) });
      }

      // Base-aware test staleness, with the PR body for the Prune-note rule.
      const repoStaleness = path.join(wt, 'scripts', 'test-staleness.mjs');
      const stalenessScript = fs.existsSync(repoStaleness) ? repoStaleness : STALENESS_TEMPLATE;
      const prBody = args.prBody ? path.resolve(args.prBody) : target.pr ? writePrBody(target.pr, logsDir, invokeCwd) : null;
      const sj = path.join(logsDir, 'staleness.json');
      fs.rmSync(sj, { force: true });
      if (!fs.existsSync(stalenessScript)) record('staleness', { exitCode: 2, counts: null, problems: [`staleness script missing: ${stalenessScript}`] });
      else {
        const st = await run('staleness', process.execPath, [stalenessScript, '--root', wt, '--base', baseSha, ...(prBody ? ['--pr-body', prBody] : []), '--json', sj]);
        const parsed = parseStaleness(fs.existsSync(sj) ? fs.readFileSync(sj, 'utf8') : '');
        record('staleness', { exitCode: st.exitCode, ...parsed, script: { path: stalenessScript, sha256: sha256File(stalenessScript), fromRepo: stalenessScript === repoStaleness }, prBody: prBody ? path.basename(prBody) : null });
      }

      // 3. verify: one `drive all` on GPU Chrome (rr-verify launches it with --use-angle=d3d11).
      if (args.noBrowser) record('verify', { skipped: '--no-browser', exitCode: null, counts: null, problems: [] });
      else if (steps.some((s) => s.status === 'fail')) record('verify', { skipped: 'an earlier step failed; the browser slot was not used', exitCode: null, counts: null, problems: [] });
      else {
        const vEnv = { ...env, RR_VERIFY_SERVER_BIN: path.join(env.CARGO_TARGET_DIR, 'debug', IS_WIN ? 'rewind-rumble-server.exe' : 'rewind-rumble-server'), RR_VERIFY_EVIDENCE: path.join(workRoot, 'evidence', gateId), RR_VERIFY_HEADED: '0' };
        if (IS_WIN && process.env.LOCALAPPDATA) vEnv.TEMP = vEnv.TMP = path.join(process.env.LOCALAPPDATA, 'Temp'); // runbook: reuse the cached playwright-core
        const rv = (id, a) => runLogged(process.execPath, [RR_VERIFY, ...a], { cwd: wt, env: vEnv, logFile: log(id), started });
        const runs = await rv('verify-runs', ['runs']);
        const busy = verifyBusyReasons(runs.text, processesMatching('rr-verify.mjs'));
        if (busy.length) record('verify', { exitCode: 3, counts: null, problems: [`browser slot busy, refusing to start: ${busy.join('; ')}`] });
        else {
          const b = await rv('verify-build', ['build']);
          const l = b.exitCode === 0 ? await rv('verify-launch', ['launch']) : null;
          const launched = l && l.exitCode === 0 ? JSON.parse(l.text.slice(l.text.indexOf('{'), l.text.lastIndexOf('}') + 1)) : null;
          verifyRunId = launched?.runId ?? null;
          const ports = [launched?.gmUrl, launched?.submitUrl].map((u) => Number(new URL(u ?? 'http://x:0').port));
          if (!launched) record('verify', { exitCode: b.exitCode || l?.exitCode || 1, counts: null, problems: [b.exitCode ? 'rr-verify build failed' : 'rr-verify launch failed'] });
          else if (ports.some((p) => USER_PORTS.has(p))) record('verify', { exitCode: 3, counts: null, problems: [`launched on a user port ${ports.join('/')}`] });
          else {
            const d = await rv('verify-drive', ['drive', 'all', '--run-id', verifyRunId]);
            verifyRun = { runId: verifyRunId, ports, evidenceDir: path.join(vEnv.RR_VERIFY_EVIDENCE, verifyRunId) };
            record('verify', { exitCode: d.exitCode, ...parseVerifyDrive(d.text), runId: verifyRunId });
          }
          if (verifyRunId) {
            const c = await rv('verify-cleanup', ['cleanup', '--run-id', verifyRunId]);
            cleanup.verifyCleanup = { runId: verifyRunId, exitCode: c.exitCode };
            verifyRunId = null;
          }
        }
      }

      let candidateBaseline = null;
      const upkeepProblems = [];
      const baselinePath = path.join(wt, BASELINE_FILE);
      if (fs.existsSync(baselinePath)) {
        try {
          candidateBaseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')).suites;
          if (!candidateBaseline || typeof candidateBaseline !== 'object' || Array.isArray(candidateBaseline)) throw new Error('missing suites');
        } catch (error) {
          upkeepProblems.push(`read ${BASELINE_FILE}: ${error.message}`);
        }
      }
      record('baseline-upkeep', { exitCode: upkeepProblems.length ? 1 : 0, counts: null, problems: upkeepProblems, candidateBaseline, baseFloors: baseFloorsAt(baseSha, wt),
        measuredSuites: steps.filter((s) => COUNTED_STEPS.includes(s.id)) });

      // 4. the tree the tests ran on is still the merge tree, untouched
      const dirty = git(['status', '--porcelain', '--untracked-files=no'], { cwd: wt }) || '';
      const headNow = git(['rev-parse', 'HEAD'], { cwd: wt });
      record('tree-clean', { exitCode: dirty || headNow !== mergeSha ? 1 : 0, counts: null, problems: [...(dirty ? [`tests modified tracked files: ${dirty.split('\n').slice(0, 5).join(', ')}`] : []), ...(headNow !== mergeSha ? [`HEAD moved to ${headNow}`] : [])] });

      // 5. ratchet floors onto a child of the merge, only after the tested tree is still that merge.
      //    A failing step or a hand-edited baseline never writes. tests ran on mergeTree; this commit changes the baseline file only.
      const counted = steps.filter((s) => COUNTED_STEPS.includes(s.id));
      const upkeep = steps.find((s) => s.id === 'baseline-upkeep');
      const green = steps.every((s) => s.status === 'pass');
      if (green && upkeep && upkeep.baseFloors !== undefined) {
        const ratchet = ratchetFloors(upkeep.baseFloors, counted, args.allowDrop);
        if (ratchet.problems.length === 0) {
          floorBaseline = ratchet.suites;
          if (ratchet.changes.length) {
            const applied = applyFloorRatchet({ cwd: wt, baseFloors: upkeep.baseFloors, measuredSuites: counted, allowances: args.allowDrop });
            if (!applied.committed) {
              upkeep.problems = [...(upkeep.problems ?? []), ...(applied.problems.length ? applied.problems : ['floor commit was not written'])];
              Object.assign(upkeep, evaluateStep({ ...upkeep, measuredSuites: counted }, baseline.values, args.allowDrop));
              floorBaseline = upkeep.baseFloors;
            } else {
              floorSha = applied.sha;
              git(['update-ref', `refs/merge-gate/${headSha}`, floorSha], { cwd: wt });
            }
          }
        }
      }
    }

    // 6. cleanup before sealing, so the receipt records it
    await doCleanup({ wt, started, cleanup, invokeCwd, verifyRunId, cargoTarget });
    wt = null;
    record('cleanup', {
      exitCode: cleanup.leftover.length || cleanup.worktreeRemoved === false || (cleanup.verifyCleanup && cleanup.verifyCleanup.exitCode !== 0) ? 1 : 0,
      counts: null,
      problems: [...cleanup.leftover.map((p) => `left running: pid ${p.pid} ${p.cmd.slice(0, 120)}`), ...(cleanup.worktreeRemoved === false ? ['worktree not removed'] : []), ...(cleanup.verifyCleanup && cleanup.verifyCleanup.exitCode !== 0 ? ['rr-verify cleanup failed'] : [])],
      killed: cleanup.killed,
    });

    const passed = steps.every((s) => s.status !== 'fail');
    const receipt = sealReceipt({
      schema: SCHEMA,
      target,
      headSha,
      baseSha,
      baseRef: `origin/${BASE_BRANCH}`,
      mergeSha,
      mergeTree,
      mergeRef: mergeSha ? `refs/merge-gate/${headSha}` : null,
      ranOnTree,
      floorSha,
      floorBaseline,
      gate,
      cargoTarget,
      baseline,
      allowances: args.allowDrop,
      verifyRun: verifyRun ?? null,
      logsDir,
      steps,
      startedAt,
      finishedAt: now(),
      passed,
      exitCode: passed ? 0 : 1,
    });
    fs.mkdirSync(receiptDir, { recursive: true });
    const receiptPath = path.join(receiptDir, `${headSha}.json`);
    fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
    const md = receiptMarkdown(receipt, receiptPath);
    fs.writeFileSync(path.join(logsDir, 'receipt.md'), md + '\n');
    console.log(`\n${md}\n`);
    if (target.pr && !args.noComment) {
      const c = spawnSync('gh', ['pr', 'comment', String(target.pr), '--body-file', path.join(logsDir, 'receipt.md')], { cwd: invokeCwd, encoding: 'utf8' });
      console.log(c.status === 0 ? `posted: ${c.stdout.trim()}` : `could not post the PR comment: ${c.stderr.trim()}`);
    }
    console.log(`receipt ${receiptPath}`);
    return receipt.exitCode;
  } finally {
    if (wt) await doCleanup({ wt, started, cleanup, invokeCwd, verifyRunId, cargoTarget });
    lock.release();
  }
}

function writePrBody(pr, logsDir, cwd) {
  const r = spawnSync('gh', ['pr', 'view', String(pr), '--json', 'body', '-q', '.body'], { cwd, encoding: 'utf8' });
  if (r.status !== 0) return null;
  const f = path.join(logsDir, 'pr-body.md');
  fs.writeFileSync(f, r.stdout);
  return f;
}

/** The tightest of: the passing receipt whose merge commit IS the base (drift-free), and the
 *  baseline file committed at the base. Only when neither exists (bootstrap) is the merge
 *  tree's own file used, and the receipt says so. */
function resolveBaseline({ baseSha, receiptDir, wt }) {
  const sources = [];
  const values = [];
  if (fs.existsSync(receiptDir)) {
    for (const f of fs.readdirSync(receiptDir).filter((n) => n.endsWith('.json'))) {
      try {
        const r = JSON.parse(fs.readFileSync(path.join(receiptDir, f), 'utf8'));
        if (r.mergeSha === baseSha && r.passed && r.digest === receiptDigest(r)) {
          values.push(baselineFromReceipt(r));
          sources.push(`receipt ${f}`);
        }
      } catch {}
    }
  }
  const atBase = git(['show', `${baseSha}:${BASELINE_FILE}`], { cwd: wt, allowFail: true });
  if (atBase) {
    values.push(JSON.parse(atBase).suites);
    sources.push(`${BASELINE_FILE} at base ${baseSha.slice(0, 8)}`);
  }
  if (!values.length && fs.existsSync(path.join(wt, BASELINE_FILE))) {
    values.push(JSON.parse(fs.readFileSync(path.join(wt, BASELINE_FILE), 'utf8')).suites);
    sources.push(`${BASELINE_FILE} in the merge tree (bootstrap: the base has none)`);
  }
  return { source: sources.join(' + ') || 'none', values: mergeBaselines(...values) };
}

/** The floors committed in ${BASELINE_FILE} at the base commit, or null when the base has none. */
function baseFloorsAt(baseSha, cwd) {
  const atBase = git(['show', `${baseSha}:${BASELINE_FILE}`], { cwd, allowFail: true });
  return atBase ? JSON.parse(atBase).suites ?? null : null;
}

/**
 * Write the ratchet and commit it on HEAD. Refuses to write when the ratchet has problems or
 * nothing moved. On a failed commit the worktree file is restored. Exported for the replay test.
 */
export function applyFloorRatchet({ cwd, baseFloors, measuredSuites, allowances = {}, baselineFile = BASELINE_FILE }) {
  const ratchet = ratchetFloors(baseFloors, measuredSuites, allowances);
  if (ratchet.problems.length || ratchet.changes.length === 0) return { ...ratchet, committed: false, sha: null };
  const rel = baselineFile;
  fs.writeFileSync(path.join(cwd, rel), ratchet.text);
  git(['add', '--', rel], { cwd });
  const commit = spawnSync('git', ['commit', '-m', floorCommitMessage(baseFloors, ratchet)], { cwd, encoding: 'utf8' });
  if (commit.status !== 0) {
    spawnSync('git', ['checkout', 'HEAD', '--', rel], { cwd, encoding: 'utf8' });
    const why = (commit.stderr || commit.stdout || 'git commit failed').trim();
    return { ...ratchet, committed: false, sha: null, problems: [...ratchet.problems, `floor commit failed: ${why}`] };
  }
  return { ...ratchet, committed: true, sha: git(['rev-parse', 'HEAD'], { cwd }) };
}

async function doCleanup({ wt, started, cleanup, invokeCwd, verifyRunId, cargoTarget }) {
  if (verifyRunId && wt && fs.existsSync(path.join(wt, RR_VERIFY))) {
    const c = spawnSync(process.execPath, [RR_VERIFY, 'cleanup', '--run-id', verifyRunId], { cwd: wt, encoding: 'utf8' });
    cleanup.verifyCleanup = { runId: verifyRunId, exitCode: c.status };
  }
  // `started` only holds children that have not exited yet, so a recycled pid is never hit.
  for (const pid of started) {
    killTree(pid);
    cleanup.killed.push({ pid, cmd: 'gate child still running' });
  }
  if (wt) {
    // Anything still running out of the throwaway worktree or the gate's cargo target dir was
    // started by this gate (one gate at a time holds the lock). Neither path is in the gate's argv.
    const ours = () => [...processesMatching(wt), ...processesMatching(cargoTarget)];
    for (const p of ours()) {
      killTree(p.pid);
      cleanup.killed.push(p);
    }
    await new Promise((r) => setTimeout(r, 1000));
    cleanup.leftover = ours();
    const rm = removeWorktree(wt, invokeCwd);
    cleanup.worktreeRemoved = rm.removed;
    if (!rm.removed) console.error(`could not remove worktree ${wt}: ${rm.reason} (left for a human; never --force)`);
  }
}

/**
 * `git worktree remove` without --force. On Windows git cannot delete pnpm's node_modules
 * junctions: it deregisters the worktree, then fails with "Directory not empty" and leaves a
 * half-deleted folder. So when git's own safety check passes (no modified or untracked files),
 * delete the ignored paths first (fs.rmSync unlinks a junction, it never follows it), then let
 * git remove the clean tree. A worktree with modified or untracked files is left for a human.
 * Exported for tests.
 */
export function removeWorktree(wt, cwd) {
  const status = git(['status', '--porcelain'], { cwd: wt, allowFail: true });
  if (status === null) return { removed: false, reason: 'git status failed in the worktree' };
  if (status) return { removed: false, reason: `modified or untracked files: ${status.split('\n').slice(0, 5).join(', ')}` };
  const ignored = (git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { cwd: wt }) || '').split('\0').filter(Boolean);
  for (const rel of ignored) fs.rmSync(path.join(wt, rel), { recursive: true, force: true, maxRetries: 5 });
  const rm = spawnSync('git', ['worktree', 'remove', wt], { cwd, encoding: 'utf8' });
  if (rm.status !== 0) return { removed: false, reason: rm.stderr.trim() };
  return { removed: !fs.existsSync(wt), reason: fs.existsSync(wt) ? 'git removed the worktree but the folder is still there' : null };
}

function acquireLock(file) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      return { release: () => fs.rmSync(file, { force: true }) };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const pid = Number(fs.readFileSync(file, 'utf8'));
      if (pid && pidAlive(pid)) throw new UsageError(`another merge-gate (pid ${pid}) holds ${file}; one gate at a time`);
      fs.rmSync(file, { force: true });
    }
  }
  throw new UsageError(`could not take ${file}`);
}

// ---------------------------------------------------------------- --check

function runCheck(args) {
  const cwd = SCRIPT_DIR;
  const receiptDir = path.resolve(args.receiptDir ?? path.join(mainCheckoutRoot(), '.agents', 'gates'));
  let headSha = args.check;
  if (!isSha(headSha)) {
    const t = /^\d+$/.test(args.check) ? { pr: Number(args.check) } : { branch: args.check, local: !git(['ls-remote', '--exit-code', 'origin', `refs/heads/${args.check}`], { cwd, allowFail: true }) };
    headSha = currentHeadOf(t, cwd);
    if (!headSha) throw new UsageError(`cannot resolve ${args.check}`);
  }
  const file = path.join(receiptDir, `${headSha}.json`);
  if (!fs.existsSync(file)) {
    console.log(`REJECT: no receipt for head ${headSha} (${file}); run the gate`);
    return 1;
  }
  let r;
  try {
    r = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.log(`REJECT: ${file} is not JSON (${e.message})`);
    return 1;
  }
  const currentBase = (git(['ls-remote', 'origin', `refs/heads/${BASE_BRANCH}`], { cwd }) || '').split(/\s/)[0];
  const mergeOk = r.mergeSha && isSha(r.mergeSha);
  let candidateBaseline = null;
  try {
    if (mergeOk) candidateBaseline = JSON.parse(git(['show', `${r.mergeSha}:${BASELINE_FILE}`], { cwd, allowFail: true })).suites ?? null;
  } catch { /* A missing/invalid file cannot match recorded committed floors. */ }
  let baseFloors;
  try {
    if (r.baseSha && isSha(r.baseSha)) baseFloors = baseFloorsAt(r.baseSha, cwd);
  } catch { baseFloors = { invalid: 'unreadable baseline file at base' }; }
  const floorSha = r.floorSha && isSha(r.floorSha) ? r.floorSha : null;
  let floorBaseline;
  let floorParents;
  let floorPaths;
  if (floorSha) {
    try {
      const text = git(['show', `${floorSha}:${BASELINE_FILE}`], { cwd, allowFail: true });
      floorBaseline = text ? JSON.parse(text).suites ?? null : null;
    } catch { floorBaseline = null; }
    if (r.mergeSha && floorSha !== r.mergeSha) {
      floorParents = (git(['rev-list', '--parents', '-n', '1', floorSha], { cwd, allowFail: true }) || '').split(' ').slice(1);
      floorPaths = (git(['diff-tree', '--no-commit-id', '--name-only', '-r', r.mergeSha, floorSha], { cwd, allowFail: true }) || '').split('\n').filter(Boolean);
    }
  }
  const facts = {
    expectedHead: headSha,
    currentHead: r.target ? currentHeadOf(r.target, cwd) : null,
    currentBase,
    mergeTree: mergeOk ? git(['rev-parse', '--verify', '-q', `${r.mergeSha}^{tree}`], { cwd, allowFail: true }) : null,
    mergeParents: mergeOk ? (git(['rev-list', '--parents', '-n', '1', r.mergeSha], { cwd, allowFail: true }) || '').split(' ').slice(1) : [],
    candidateBaseline,
    baseFloors,
    floorBaseline,
    floorParents,
    floorPaths,
  };
  const problems = checkReceipt(r, facts, { allowNoBrowser: args.allowNoBrowser });
  const block = blocking(problems);
  for (const p of problems) console.log(`  ${p}`);
  if (block.length) {
    console.log(`REJECT ${file} (${block.length} problem${block.length > 1 ? 's' : ''})`);
    return 1;
  }
  const tip = r.floorSha ?? r.mergeSha;
  console.log(`OK ${file}: fast-forward ${BASE_BRANCH} ${r.baseSha} -> ${tip}  (git push origin ${tip}:refs/heads/${BASE_BRANCH})`);
  return 0;
}

// ---------------------------------------------------------------- main

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(`merge-gate: ${e.message}\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  try {
    if (args.printBaseline) {
      const r = JSON.parse(fs.readFileSync(path.resolve(args.printBaseline), 'utf8'));
      if (r.digest !== receiptDigest(r) || !r.passed) throw new UsageError('only a sealed, passing receipt can become a baseline');
      const ratchet = floorRatchetFromReceipt(r);
      if (!ratchet || ratchet.problems.length) throw new UsageError(ratchet?.problems?.join('; ') || 'receipt has no baseline upkeep');
      console.error(`merge-gate: ratchet for ${r.headSha}; the gate writes ${BASELINE_FILE} on a passing merge. Do not copy it into a PR by hand.`);
      process.stdout.write(ratchet.text);
      return 0;
    }
    if (args.check) return runCheck(args);
    return await runGate(args);
  } catch (e) {
    console.error(`merge-gate: ${e instanceof UsageError ? '' : 'error: '}${e.message}`);
    return 2;
  }
}

const invokedDirectly = process.argv[1] && process.argv[1] !== '-' && path.resolve(process.argv[1]) === SCRIPT;
if (invokedDirectly) process.exitCode = await main(process.argv.slice(2));

