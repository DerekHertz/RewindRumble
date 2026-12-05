// Shared helpers for rr-verify: paths, run state, process/port checks, HTTP, proof recording, browser.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import nodeHttp from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describePortUse, journeyVerdict, sampleEphemeralPorts } from "./host.mjs";

export const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO = path.resolve(SKILL_DIR, "..", "..", "..");
export const IS_WIN = process.platform === "win32";

/** Throwaway instance state (data dirs, logs, pid files). Deleted by cleanup. */
export const VERIFY_HOME = path.resolve(process.env.RR_VERIFY_HOME || path.join(os.tmpdir(), "rr-verify"));
export const RUNS_DIR = path.join(VERIFY_HOME, "runs");
/** Browser driver cache (playwright-core). Kept across runs. */
export const TOOLS_DIR = path.join(VERIFY_HOME, "tools");
/** Proof artifacts. Gitignored, never deleted by cleanup. */
export const EVIDENCE_ROOT = path.resolve(process.env.RR_VERIFY_EVIDENCE || path.join(SKILL_DIR, "artifacts"));
export const PLAYWRIGHT_VERSION = "1.57.0";
export const JSQR_VERSION = "1.4.0";

export const SERVER_BIN = path.resolve(
  process.env.RR_VERIFY_SERVER_BIN ||
    path.join(REPO, "target", "debug", IS_WIN ? "rewind-rumble-server.exe" : "rewind-rumble-server"),
);
export const WEB_DIST = path.join(REPO, "apps", "web", "dist");
export const DEMO_PATH = path.join(REPO, "content", "demo", "family.json");
export const USER_DATA_DIR = path.join(REPO, "content", "local");

export function die(msg, code = 1) {
  console.error(`rr-verify: ${msg}`);
  process.exit(code);
}

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) out[key] = true;
      else {
        out[key] = next;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Run state
// ---------------------------------------------------------------------------

export function newRunId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
}

export const runDir = (id) => path.join(RUNS_DIR, id);
const statePath = (id) => path.join(runDir(id), "state.json");

export function listRuns() {
  if (!fs.existsSync(RUNS_DIR)) return [];
  return fs
    .readdirSync(RUNS_DIR)
    .filter((id) => fs.existsSync(statePath(id)))
    .sort();
}

export function loadState(runId) {
  const id = runId && runId !== true ? runId : listRuns().at(-1);
  if (!id) die("no live verification run. Start one with: node scripts/rr-verify.mjs launch");
  if (!fs.existsSync(statePath(id))) die(`run ${id} has no state.json (already cleaned up?)`);
  return JSON.parse(fs.readFileSync(statePath(id), "utf8"));
}

export function saveState(state) {
  fs.mkdirSync(runDir(state.runId), { recursive: true });
  fs.writeFileSync(statePath(state.runId), JSON.stringify(state, null, 2));
}

// ---------------------------------------------------------------------------
// Processes and ports
// ---------------------------------------------------------------------------

export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

/** Executable name of `pid`, or null when it is gone. */
export function pidImage(pid) {
  if (IS_WIN) {
    const r = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" });
    const m = (r.stdout || "").match(/^"([^"]+)","(\d+)"/m);
    return m && Number(m[2]) === pid ? m[1] : null;
  }
  const r = spawnSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8" });
  const name = (r.stdout || "").trim();
  return name ? path.basename(name) : null;
}

export const isOurServerImage = (img) => !!img && /^rewind-rumble-server(\.exe)?$/i.test(img);

/** PID listening on TCP `port`, or null (undefined when the OS tool is unavailable). */
export function listenerPid(port) {
  if (IS_WIN) {
    const r = spawnSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8" });
    if (r.status !== 0) return undefined;
    for (const line of r.stdout.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length >= 5 && cols[3] === "LISTENING" && cols[1].endsWith(`:${port}`)) return Number(cols[4]);
    }
    return null;
  }
  const r = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" });
  if (r.error) return undefined;
  const pid = Number((r.stdout || "").trim().split(/\s+/)[0]);
  return pid || null;
}

export function killTree(pid) {
  if (IS_WIN) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
}

export function countProcesses(imageRe) {
  if (IS_WIN) {
    const r = spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" });
    return (r.stdout || "").split(/\r?\n/).filter((l) => imageRe.test(l.split(",")[0]?.replace(/"/g, "") ?? "")).length;
  }
  const r = spawnSync("ps", ["-A", "-o", "comm="], { encoding: "utf8" });
  return (r.stdout || "").split("\n").filter((l) => imageRe.test(path.basename(l.trim()))).length;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export async function http(url, init = {}) {
  // fetch() silently replaces a custom Host header, so Host spoofing goes through node:http.
  const hasHost = Object.keys(init.headers ?? {}).some((k) => k.toLowerCase() === "host");
  if (hasHost) return rawHttp(url, init);
  let res;
  try {
    res = await fetch(url, { redirect: "manual", ...init, signal: AbortSignal.timeout(init.timeout ?? 8000) });
  } catch (e) {
    // undici hides the socket error in `cause` ("fetch failed"); surface its code so a host error (ENOBUFS) is visible.
    const c = e.cause;
    throw c ? new Error(`${e.message} (${c.code ? `${c.code}: ` : ""}${c.message ?? c})`, { cause: e }) : e;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString("utf8");
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, headers: Object.fromEntries(res.headers), text, json, buf };
}

function rawHttp(url, init) {
  return new Promise((resolve, reject) => {
    const req = nodeHttp.request(url, { method: init.method ?? "GET", headers: init.headers, timeout: init.timeout ?? 8000 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString("utf8");
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json, buf });
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}

export const gmUrl = (s, p = "") => `http://127.0.0.1:${s.gmPort}${p}`;
export const submitUrl = (s, p = "") => `http://127.0.0.1:${s.submitPort}${p}`;

export async function overview(s) {
  const r = await http(gmUrl(s, "/api/gm/overview"));
  if (r.status !== 200) throw new Error(`GET /api/gm/overview → ${r.status}`);
  return r.json;
}

export function readDataJson(s, file) {
  const p = path.join(s.dataDir, file);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null;
}

/** Every file under `dir` (relative paths). */
export function walk(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, base) : [path.relative(base, p).replace(/\\/g, "/")];
  });
}

// ---------------------------------------------------------------------------
// Proof recorder
// ---------------------------------------------------------------------------

/** One-line ephemeral-port reading for HOST evidence. */
export function portSnapshot() {
  const use = sampleEphemeralPorts();
  return use ? describePortUse(use, pidImage) : "unreadable on this host";
}

export class Proof {
  constructor(state, journey, { evidenceRoot = EVIDENCE_ROOT } = {}) {
    this.state = state;
    this.journey = journey;
    this.dir = path.join(evidenceRoot, state.runId, journey);
    fs.mkdirSync(this.dir, { recursive: true });
    this.checks = [];
    this.notes = [];
    this.n = 0;
    this.page = null;
    this.startedAt = new Date().toISOString();
  }

  file(name) {
    return path.join(this.dir, name);
  }

  writeJson(name, data) {
    fs.writeFileSync(this.file(name), JSON.stringify(data, null, 2));
    return this.file(name);
  }

  note(msg) {
    this.notes.push(msg);
    console.log(`  · ${msg}`);
  }

  check(name, ok, detail) {
    this.checks.push({ name, ok: !!ok, detail: detail ?? null });
    console.log(`  ${ok ? "PASS" : "FAIL"} ${name}${detail !== undefined ? `  ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
    return !!ok;
  }

  /** Screenshot + ARIA snapshot of `scope` (default <body>) labelled with a step number. */
  async capture(label, scope) {
    if (!this.page) return;
    const tag = `${String(++this.n).padStart(2, "0")}-${label}`;
    await this.page.screenshot({ path: this.file(`${tag}.png`), fullPage: true });
    try {
      const aria = await (scope ?? this.page.locator("body")).ariaSnapshot();
      fs.writeFileSync(this.file(`${tag}.aria.yml`), `# ${this.page.url()}\n${aria}\n`);
    } catch (e) {
      fs.writeFileSync(this.file(`${tag}.aria.yml`), `# aria snapshot failed: ${e.message}\n`);
    }
  }

  /**
   * Runs one user step; a thrown error becomes a FAIL plus a failure screenshot. A GPU failure (a software renderer
   * or a lost WebGL context on a watched page) is rethrown as `GpuFailure` so the journey aborts.
   */
  async step(name, fn) {
    let err = null;
    try {
      await fn();
    } catch (e) {
      err = e;
    }
    const lost = activeGpuLoss();
    if (!err && !lost) return true;
    if (lost && !(err instanceof GpuFailure)) err = gpuLostError(lost);
    if (!err.recorded) this.check(name, false, err.message.split("\n")[0]);
    await this.capture(`FAILED-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`).catch(() => {});
    if (err instanceof GpuFailure) throw err;
    return false;
  }

  finish(extra = {}) {
    const failed = this.checks.filter((c) => !c.ok);
    // Socket exhaustion is the host's fault: HOST, never PASS, and not a test FAIL (PR #118). Evidence is kept even
    // when a real failure makes the run FAIL.
    const { verdict, host, hostEvidence } = journeyVerdict(this.checks);
    const hostFacts = hostEvidence.length ? { ...(host ? { host } : {}), hostEvidence, portsAtFinish: portSnapshot() } : {};
    const result = {
      journey: this.journey,
      runId: this.state.runId,
      gitHead: this.state.gitHead,
      gmUrl: gmUrl(this.state),
      submitUrl: submitUrl(this.state),
      dataDir: this.state.dataDir,
      startedAt: this.startedAt,
      finishedAt: new Date().toISOString(),
      verdict,
      passed: this.checks.length - failed.length,
      failed: failed.length,
      checks: this.checks,
      notes: this.notes,
      ...hostFacts,
      ...extra,
    };
    this.writeJson("proof.json", result);
    console.log(`\n${result.verdict}: ${this.journey} — ${result.passed}/${this.checks.length} checks.${host ? ` ${host}, not a test failure (ports now: ${hostFacts.portsAtFinish}).` : hostEvidence.length ? ` Socket-exhaustion errors were also seen (ports now: ${hostFacts.portsAtFinish}).` : ""} Evidence: ${this.dir}`);
    return result;
  }
}

// ---------------------------------------------------------------------------
// Browser (playwright-core driving an installed Chrome/Edge/Chromium)
// ---------------------------------------------------------------------------

export function loadPlaywright() {
  const req = createRequire(path.join(TOOLS_DIR, "package.json"));
  try {
    return req("playwright-core");
  } catch {
    die(`playwright-core is not installed in ${TOOLS_DIR}. Run: node scripts/rr-verify.mjs setup`);
  }
}

/**
 * GPU flags for every verify browser (issue #58). Windows renders WebGL through ANGLE on Direct3D 11, i.e. the real
 * GPU. Software WebGL (SwiftShader) burned about 9 CPU cores per 3D run, so it is never allowed. Other platforms keep
 * Chrome's default hardware ANGLE backend.
 */
export const GPU_ARGS = IS_WIN ? ["--use-angle=d3d11", "--ignore-gpu-blocklist"] : ["--ignore-gpu-blocklist"];

/**
 * Playwright default switches that enable software WebGL. 1.57 adds `--enable-unsafe-swiftshader` on macOS; every
 * launch path drops them so a missing GPU fails the renderer check instead of quietly falling back to the CPU.
 */
export const SOFTWARE_GL_DEFAULT_ARGS = ["--enable-unsafe-swiftshader"];

/**
 * Renderer substrings that always mean WebGL fell back to the CPU (SwiftShader, Mesa llvmpipe/softpipe/OpenSWR, the
 * Microsoft Basic Render Driver, WARP, and any standalone word "software", e.g. "Apple Software Renderer", which
 * Chromium's software_rendering_list treats as a fallback), whatever vendor is named. Matched against the normalized
 * renderer (see `normalizeRenderer`), so "SWR_AVX2", "Software\tRasterizer" and "Basic  Render Driver" all hit.
 */
const SOFTWARE_RENDERER = /\bsoftware\b|basic render driver|\b(?:open)?swr\b|\bwarp\b/i;
/**
 * Software rasterizer names matched against the compacted renderer (see `compactRenderer`), so a separator inside the
 * name ("Swift-Shader", "LLVM_pipe", "Soft-Pipe", "Open SWR") can't split it.
 */
const SOFTWARE_COMPACT = /swiftshader|llvmpipe|softpipe|openswr/i;
/**
 * Tokens that mean software only when no GPU vendor is named. Mesa's hardware drivers print their LLVM version too,
 * e.g. "AMD Radeon RX 7600 (radeonsi, navi33, LLVM 17.0.6, ...)", so a recognized GPU vendor wins over this.
 */
const SOFTWARE_HINT = /\bllvm\b/i;
/** Renderer strings that name no GPU at all (masked, placeholder or stringified nothing). */
const GENERIC_RENDERER = /^(?:null|undefined|webkit webgl|webkit|webgl(?: ?[12](?:\.0)?)?|mozilla|google inc\.?|angle|unknown|n\/a|generic(?: renderer)?)$/i;
/** Real GPU vendor tokens. A renderer must name one of these to pass (an allowlist, so new software paths fail). */
const GPU_VENDOR = /\b(?:nvidia|geforce|quadro|amd|ati|radeon|intel|apple|qualcomm|adreno|arm|mali)\b/i;
/** A vendor named as the CPU ("ARM CPU", "AMD host CPU") is CPU evidence, not GPU evidence, so it is dropped first. */
const CPU_MENTION = new RegExp(`${GPU_VENDOR.source}(?: host)? cpu\\b`, "gi");

/** Collapses runs of whitespace, `_` and `-` to one space, so a separator can't hide a software marker. */
const normalizeRenderer = (s) => s.replace(/[\s_-]+/g, " ").trim();
/** Drops every space, `_` and `-`, so a deny-list name matches however it is split. */
const compactRenderer = (s) => s.replace(/[\s_-]+/g, "");
/** Whether `s` (already normalized) names a GPU vendor once CPU mentions are dropped. */
const namesGpuVendor = (s) => GPU_VENDOR.test(s.replace(CPU_MENTION, " "));

/**
 * Decides whether a WebGL probe (see `probeWebGL`) proves a hardware GPU. Fails closed: no context, a lost context,
 * a hidden `WEBGL_debug_renderer_info`, an empty/null/generic renderer, a software rasterizer, an ANGLE string with
 * an Unknown vendor or device, or a renderer that names no known GPU vendor all fail.
 * The rule, in order: normalize separators, deny-list software markers (the word "software" always; rasterizer names
 * also with separators removed), then require GPU vendor evidence (a vendor named only as the CPU doesn't count).
 * Returns `{ ok: true, renderer }` or `{ ok: false, reason }`.
 */
export function classifyWebGL(info) {
  if (!info || info.error) return { ok: false, reason: `WebGL is unavailable${info?.error ? ` (${info.error})` : ""}` };
  if (info.kind !== "webgl2" && info.kind !== "webgl") return { ok: false, reason: "WebGL is unavailable (no webgl2 or webgl context)" };
  if (info.lost) return { ok: false, reason: "GPU context lost (the WebGL context reports isContextLost())" };
  if (!info.debugInfo) return { ok: false, reason: "WEBGL_debug_renderer_info is hidden, so the GPU can't be proven" };
  const renderer = typeof info.renderer === "string" ? info.renderer.trim() : "";
  const norm = normalizeRenderer(renderer);
  if (!norm || GENERIC_RENDERER.test(norm)) {
    return { ok: false, reason: `the unmasked renderer names no GPU (${JSON.stringify(info.renderer ?? null)})` };
  }
  if (SOFTWARE_RENDERER.test(norm) || SOFTWARE_COMPACT.test(compactRenderer(norm)) || (SOFTWARE_HINT.test(norm) && !namesGpuVendor(norm))) {
    return { ok: false, reason: `WebGL is on a software renderer (${renderer})` };
  }
  // ANGLE reports "ANGLE (<vendor>, <device>, <backend>)"; judge the vendor and device, not the backend.
  const angle = /^ANGLE \((.*)\)$/i.exec(norm);
  let gpu = norm;
  if (angle) {
    const [vendor = "", device = ""] = angle[1].split(",").map((field) => field.trim());
    if (!vendor || !device || /^unknown$/i.test(vendor) || /^unknown$/i.test(device)) {
      return { ok: false, reason: `the unmasked renderer names no GPU (ANGLE vendor or device is Unknown: ${renderer})` };
    }
    gpu = `${vendor} ${device}`;
  }
  if (!namesGpuVendor(gpu)) return { ok: false, reason: `the unmasked renderer names no known GPU vendor (${renderer})` };
  return { ok: true, renderer };
}

/**
 * Raw WebGL facts from `page`. With `selector`, reads the context the page's own canvas already holds (so it is the
 * scene's real renderer and context-loss state); without, probes a fresh canvas.
 */
export async function probeWebGL(page, selector = null) {
  return page.evaluate((sel) => {
    let canvas;
    if (sel) {
      canvas = document.querySelector(sel);
      if (!canvas) return { error: `no canvas matches ${sel}` };
    } else canvas = document.createElement("canvas");
    // On a canvas that already has a context, getContext returns that one (or null for the other type).
    let kind = "webgl2";
    let gl = canvas.getContext("webgl2");
    if (!gl) {
      kind = "webgl";
      gl = canvas.getContext("webgl");
    }
    if (!gl) return { error: sel ? `${sel} has no WebGL context` : "getContext returned null for webgl2 and webgl" };
    const lost = gl.isContextLost();
    const ext = lost ? null : gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
    return { kind, lost, debugInfo: !!ext, renderer: renderer == null ? null : String(renderer) };
  }, selector);
}

/** Throws unless WebGL in `page` (optionally its `selector` canvas) is on a hardware GPU. Returns the renderer. */
export async function assertHardwareWebGL(page, selector = null) {
  const verdict = classifyWebGL(await probeWebGL(page, selector));
  if (!verdict.ok) throw new Error(`${verdict.reason}; verify must run on the real GPU with --use-angle=d3d11 (issue #58)`);
  return verdict.renderer;
}

/**
 * A renderer or GPU failure on a watched 3D page. `Proof.step` rethrows it so the journey stops at once (its
 * `finally` closes the browser) instead of driving a dead scene. `recorded` means a failing check already names it.
 */
export class GpuFailure extends Error {
  constructor(message, { recorded = false } = {}) {
    super(message);
    this.name = "GpuFailure";
    this.recorded = recorded;
  }
}

/** Live GPU watchers (one per watched page). A watcher leaves this set when its page closes or it is disposed. */
const gpuWatches = new Set();

/** The first WebGL context loss on a page that is still being watched, or null. */
export function activeGpuLoss() {
  for (const w of gpuWatches) if (w.lost) return w.lost;
  return null;
}

function gpuLostError(lost) {
  return new GpuFailure(`GPU context lost on ${lost.page} (${lost.path} at ${lost.at}); the 3D scene stopped rendering (issue #58)`);
}

/**
 * In-page probe (an init script; also runs on a mock window in tests). Hooks every WebGL canvas when its context is
 * created, so a loss is caught even if React detached the canvas before the queued `webglcontextlost` fired. A loss
 * the page asked for (`WEBGL_lose_context.loseContext()`, i.e. three.js disposing a renderer) is not a GPU failure.
 * Must stay self-contained: Playwright serializes it.
 */
export function installGpuLossProbe(w = globalThis) {
  if (w.__rrGpuProbe) return;
  w.__rrGpuProbe = true;
  const watched = new WeakSet();
  const deliberate = new WeakSet();
  const watch = (canvas) => {
    if (!canvas?.addEventListener || watched.has(canvas)) return;
    watched.add(canvas);
    canvas.addEventListener("webglcontextlost", () => {
      if (deliberate.has(canvas)) return;
      const info = { path: w.location?.pathname ?? "", at: new Date().toISOString(), connected: !!canvas.isConnected };
      w.__rrGpuLoss ??= info;
      try {
        w.__rrGpuContextLost?.(info)?.catch?.(() => {});
      } catch {}
    });
    canvas.addEventListener("webglcontextrestored", () => deliberate.delete(canvas));
  };
  for (const C of [w.HTMLCanvasElement, w.OffscreenCanvas]) {
    const getContext = C?.prototype?.getContext;
    if (!getContext) continue;
    C.prototype.getContext = function (type, ...rest) {
      const ctx = getContext.call(this, type, ...rest);
      if (ctx && /webgl/i.test(String(type))) watch(this);
      return ctx;
    };
  }
  const wrapped = new WeakSet();
  for (const G of [w.WebGLRenderingContext, w.WebGL2RenderingContext]) {
    const getExtension = G?.prototype?.getExtension;
    if (!getExtension || G.prototype.getExtension.__rrGpuProbe) continue;
    const patched = function (name) {
      const ext = getExtension.call(this, name);
      if (ext && String(name).toLowerCase() === "webgl_lose_context" && !wrapped.has(ext)) {
        wrapped.add(ext);
        const canvas = this.canvas;
        const loseContext = ext.loseContext;
        ext.loseContext = function (...args) {
          deliberate.add(canvas);
          return loseContext.apply(this, args);
        };
      }
      return ext;
    };
    patched.__rrGpuProbe = true;
    G.prototype.getExtension = patched;
  }
}

/**
 * Watches `page` for WebGL context loss (call before its first goto). The record belongs to this page: it leaves the
 * shared set when the page closes (or on `dispose()`), so it can't fail a later journey. While it is live, `until`,
 * `guardGpu` and `Proof.step` fail with "GPU context lost" within one poll instead of a generic timeout.
 * Returns `{ page, lost, dispose() }`.
 */
export async function watchGpuContext(page, name) {
  const watch = { page: name, lost: null, dispose: () => gpuWatches.delete(watch) };
  gpuWatches.add(watch);
  page.on("close", watch.dispose);
  await page.exposeFunction("__rrGpuContextLost", (info) => {
    watch.lost ??= { page: name, ...info };
  });
  await page.addInitScript(installGpuLossProbe);
  return watch;
}

/**
 * Races a long Playwright wait (scene ready, a 120s screenshot) against the GPU-loss flag, checked every `interval`
 * ms, so a captured loss fails the wait at once instead of after its own timeout.
 */
export function guardGpu(promise, { interval = 250 } = {}) {
  const wait = Promise.resolve(promise);
  wait.catch(() => {}); // a wait abandoned for a GPU loss may still reject later
  let timer;
  const lost = new Promise((_, reject) => {
    const tick = () => {
      const l = activeGpuLoss();
      if (l) reject(gpuLostError(l));
      else timer = setTimeout(tick, interval);
    };
    tick();
  });
  return Promise.race([wait, lost]).finally(() => clearTimeout(timer));
}

/** The /tv 3D scene's canvas. */
export const TV_CANVAS = ".rr-tv-canvas canvas";

/**
 * Proves the mounted /tv scene's own WebGL context is live and on a hardware GPU. On failure it records the check
 * and throws `GpuFailure`, which aborts the journey (no more steps run on a software or dead renderer).
 */
export async function checkSceneGpu(proof, page, label) {
  const verdict = classifyWebGL(await probeWebGL(page, TV_CANVAS));
  const name = `${label}: the mounted 3D scene renders on a hardware GPU (issue #58)`;
  proof.check(name, verdict.ok, verdict.ok ? verdict.renderer : verdict.reason);
  if (!verdict.ok) throw new GpuFailure(`${name}: ${verdict.reason}`, { recorded: true });
  proof.note(`${label} WebGL renderer: ${verdict.renderer}`);
  return verdict;
}

/** Reads an on/off env var: unset, "", "0", "false", "no" and "off" are off; anything else is on. */
export function envFlag(name, env = process.env) {
  const v = String(env[name] ?? "").trim().toLowerCase();
  return !["", "0", "false", "no", "off"].includes(v);
}

/** True when `RR_VERIFY_HEADED` asks for a visible browser window. */
export const isHeaded = (env = process.env) => envFlag("RR_VERIFY_HEADED", env);

/**
 * Headless system Chrome (or Edge) on the real GPU. Tries Playwright's `chrome` channel, then `msedge`;
 * `RR_VERIFY_BROWSER=<exe>` overrides both. Fails loudly if WebGL lands on a software renderer.
 */
export async function launchChromium() {
  const { chromium } = loadPlaywright();
  const base = { headless: !isHeaded(), args: GPU_ARGS, ignoreDefaultArgs: SOFTWARE_GL_DEFAULT_ARGS };
  const override = process.env.RR_VERIFY_BROWSER;
  const attempts = override
    ? [{ label: override, opts: { ...base, executablePath: override } }]
    : [
        { label: "chrome", opts: { ...base, channel: "chrome" } },
        { label: "msedge", opts: { ...base, channel: "msedge" } },
      ];
  const errors = [];
  let browser = null;
  let executablePath = null;
  for (const { label, opts } of attempts) {
    try {
      browser = await chromium.launch(opts);
      executablePath = label;
      break;
    } catch (e) {
      errors.push(`${label}: ${String(e.message).split("\n")[0]}`);
    }
  }
  if (!browser) {
    die(
      override
        ? `the configured RR_VERIFY_BROWSER (${override}) failed to launch: ${errors.join("; ")}. Point it at a working Chrome/Edge executable or unset it to use the system chrome/msedge channel.`
        : `no system Chrome or Edge could be launched (${errors.join("; ")}). Set RR_VERIFY_BROWSER to a Chrome/Edge executable.`,
    );
  }
  try {
    const page = await browser.newPage();
    try {
      await page.goto("about:blank");
      const renderer = await assertHardwareWebGL(page);
      executablePath = `${executablePath} [${renderer}]`;
    } finally {
      await page.close();
    }
  } catch (e) {
    await browser.close().catch(() => {});
    die(String(e.message ?? e));
  }
  return { browser, executablePath };
}

export async function openBrowser(proof) {
  const { browser, executablePath } = await launchChromium();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const consoleLog = [];
  page.on("console", (m) => consoleLog.push(`[${m.type()}] ${m.text()}`));
  page.on("pageerror", (e) => consoleLog.push(`[pageerror] ${e.message}`));
  proof.page = page;
  proof.note(`browser: ${executablePath} ${browser.version()} (headless=${!isHeaded()})`);
  return {
    browser,
    context,
    page,
    close: async () => {
      fs.writeFileSync(proof.file("browser-console.log"), consoleLog.join("\n") + "\n");
      await browser.close();
    },
  };
}

/** Path to jsQR's browser build in the tools cache, or null if `setup` predates it. */
export function jsqrPath() {
  const p = path.join(TOOLS_DIR, "node_modules", "jsqr", "dist", "jsQR.js");
  return fs.existsSync(p) ? p : null;
}

/**
 * Decodes a QR code from PNG bytes inside `page` (a scratch tab) with jsQR. Small images are upscaled
 * with nearest-neighbour first. Returns the decoded text, or null if no code was found.
 */
export async function decodeQrPng(page, png) {
  const lib = jsqrPath();
  if (!lib) throw new Error("jsqr missing from the tools cache; run: node scripts/rr-verify.mjs setup");
  if (!(await page.evaluate(() => typeof window.jsQR === "function"))) await page.addScriptTag({ path: lib });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const k = Math.max(1, Math.ceil(600 / Math.min(img.width, img.height)));
    const c = document.createElement("canvas");
    c.width = img.width * k;
    c.height = img.height * k;
    const g = c.getContext("2d");
    g.imageSmoothingEnabled = false;
    g.drawImage(img, 0, 0, c.width, c.height);
    const data = g.getImageData(0, 0, c.width, c.height);
    return window.jsQR(data.data, c.width, c.height, { inversionAttempts: "attemptBoth" })?.data ?? null;
  }, png.toString("base64"));
}

/** Tries a WebSocket handshake; resolves "open" or "refused" (any error / close before open). */
export function wsProbe(url, timeout = 5000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      resolve(v);
    };
    const ws = new WebSocket(url);
    const t = setTimeout(() => finish("timeout"), timeout);
    ws.onopen = () => finish("open");
    ws.onerror = () => finish("refused");
    ws.onclose = () => finish("refused");
  });
}

/** Clicks `trigger` and feeds the resulting native file picker (the real user path for hidden inputs). */
export async function pickFile(page, trigger, file) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 10_000 }), trigger.click()]);
  await chooser.setFiles(file);
}

/** Polls `fn` until it returns truthy (or throws after `timeout`). */
export async function until(fn, { timeout = 10_000, interval = 200, what = "condition" } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    const lost = activeGpuLoss();
    if (lost) throw gpuLostError(lost);
    last = await fn();
    if (last) return last;
    await sleep(interval);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// ---------------------------------------------------------------------------
// Fixtures (fictional, generated per run — never real family data)
// ---------------------------------------------------------------------------

export const EXIF_MARKER = "RRVERIFY-GPS-37.7749N-122.4194W";

/** Draws a fictional image in the page and returns it as a Buffer. */
export async function renderImage(page, kind, mime) {
  const b64 = await page.evaluate(
    ({ kind, mime }) => {
      const c = document.createElement("canvas");
      c.width = 640;
      c.height = 480;
      const g = c.getContext("2d");
      if (kind === "face") {
        g.fillStyle = "#ffe8cc";
        g.fillRect(0, 0, 640, 480);
        g.fillStyle = "#f2b48a";
        g.beginPath();
        g.arc(320, 240, 170, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = "#222";
        for (const x of [260, 380]) {
          g.beginPath();
          g.arc(x, 210, 18, 0, Math.PI * 2);
          g.fill();
        }
        g.lineWidth = 10;
        g.beginPath();
        g.arc(320, 270, 70, 0.15 * Math.PI, 0.85 * Math.PI);
        g.stroke();
      } else {
        const grad = g.createLinearGradient(0, 0, 0, 480);
        grad.addColorStop(0, "#3aa6ff");
        grad.addColorStop(0.6, "#ffd147");
        grad.addColorStop(1, "#ff9a76");
        g.fillStyle = grad;
        g.fillRect(0, 0, 640, 480);
        g.fillStyle = "#fff";
        g.font = "bold 48px sans-serif";
        g.fillText("rr-verify beach", 140, 250);
      }
      return c.toDataURL(mime, 0.9).split(",")[1];
    },
    { kind, mime },
  );
  return Buffer.from(b64, "base64");
}

/** Inserts an APP1 Exif segment (minimal TIFF + a fake GPS marker string) right after the JPEG SOI. */
export function withExif(jpeg) {
  const tiff = Buffer.concat([
    Buffer.from("II*\0", "latin1"),
    Buffer.from([8, 0, 0, 0]), // IFD0 offset
    Buffer.from([0, 0]), // 0 entries
    Buffer.from([0, 0, 0, 0]), // no next IFD
    Buffer.from(EXIF_MARKER, "latin1"),
  ]);
  const payload = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const len = payload.length + 2;
  const seg = Buffer.concat([Buffer.from([0xff, 0xe1, len >> 8, len & 0xff]), payload]);
  return Buffer.concat([jpeg.subarray(0, 2), seg, jpeg.subarray(2)]);
}

/**
 * Journey SETUP only (not the behavior under test): adds a member through the GM API, exactly what
 * the GM Studio "Add & Create Invite" button calls. The gm-invites journey proves that button itself.
 */
export async function setupMember(s, name, nickname) {
  const r = await http(gmUrl(s, "/api/gm/members"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, nickname }),
  });
  if (r.status !== 200) throw new Error(`setup: POST /api/gm/members → ${r.status} ${r.text}`);
  return { member: r.json.member, token: r.json.invite.token };
}
