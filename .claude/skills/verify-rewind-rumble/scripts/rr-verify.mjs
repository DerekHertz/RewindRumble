#!/usr/bin/env node
// rr-verify — launch, check, drive and tear down an isolated Rewind Rumble instance.
//
//   node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs <command> [options]
//
//   setup                      install playwright-core + jsqr into the tools cache (once per machine)
//   build                      pnpm install + build apps/web/dist + cargo build the server
//                              (server binary: RR_VERIFY_SERVER_BIN, else $CARGO_TARGET_DIR/debug, else target/debug)
//   launch [--gm-port N --submit-port N] [--lan-gm]
//                              start rewind-rumble-server on free ports with a throwaway RR_DATA_DIR
//                              --lan-gm: GM port on 0.0.0.0 so host-remote can visit it from this machine's Wi-Fi
//                              address as a second, non-loopback device (DER-86); otherwise 127.0.0.1 only
//   doctor [--run-id ID]       read-only health check of a launched run
//   drive <journey|all> [--run-id ID]
//                              journeys: <JOURNEYS>
//   fit [--case id,id] [--size 1280x720,1920x1080]
//                              #111: render the worst-case Hot Seat reveals (no server) and check the TV panel fits
//   cleanup [--run-id ID | --all]
//                              stop our server(s), delete scratch data, keep evidence
//   runs                       list live runs and evidence folders
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  DEMO_PATH,
  EVIDENCE_ROOT,
  IS_WIN,
  JSQR_VERSION,
  PLAYWRIGHT_VERSION,
  REPO,
  RUNS_DIR,
  SERVER_BIN,
  TOOLS_DIR,
  USER_DATA_DIR,
  VERIFY_HOME,
  WEB_DIST,
  countProcesses,
  die,
  gmUrl,
  http,
  isOurServerImage,
  killTree,
  listRuns,
  listenerPid,
  loadState,
  newRunId,
  parseArgs,
  pidAlive,
  pidImage,
  runDir,
  saveState,
  sleep,
  submitUrl,
} from "./lib.mjs";

const JOURNEYS = ["gm-invites", "submit-portal", "bobblehead", "chat-stats", "tunnel-isolation", "survey", "lobby", "feud", "act4", "show", "host-remote"];
const USER_PORTS = new Set([3001, 3002, 5173]);

function run(cmd, args, opts = {}) {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { cwd: REPO, stdio: "inherit", shell: IS_WIN, ...opts });
  return r.status ?? 1;
}

function cargoVersion() {
  const toml = fs.readFileSync(path.join(REPO, "Cargo.toml"), "utf8");
  return toml.match(/\[workspace\.package\][^[]*?version\s*=\s*"([^"]+)"/)?.[1] ?? "unknown";
}

function gitHead() {
  const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO, encoding: "utf8" });
  return (r.stdout || "").trim() || "unknown";
}

function newestMtime(dir, filter = () => true) {
  let newest = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    if (!fs.existsSync(d)) continue;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (filter(p)) newest = Math.max(newest, fs.statSync(p).mtimeMs);
    }
  }
  return newest;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

// ---------------------------------------------------------------------------

function cmdSetup() {
  fs.mkdirSync(TOOLS_DIR, { recursive: true });
  const pkg = path.join(TOOLS_DIR, "package.json");
  if (!fs.existsSync(pkg)) fs.writeFileSync(pkg, JSON.stringify({ name: "rr-verify-tools", private: true }, null, 2));
  // jsQR decodes the TV's QR codes from screenshots (lobby journey: proves the 3D slab really scans).
  const code = run("npm", ["install", `playwright-core@${PLAYWRIGHT_VERSION}`, `jsqr@${JSQR_VERSION}`, "--no-audit", "--no-fund"], { cwd: TOOLS_DIR });
  if (code !== 0) die("npm install playwright-core jsqr failed");
  console.log(`playwright-core ${PLAYWRIGHT_VERSION} + jsqr ${JSQR_VERSION} ready in ${TOOLS_DIR}`);
}

function cmdBuild() {
  // pnpm 12 exits 1 with ERR_PNPM_IGNORED_BUILDS (esbuild) even though the install is complete;
  // strict-dep-builds=false keeps the exit code honest without editing the workspace config.
  if (run("pnpm", ["install", "--frozen-lockfile", "--config.strict-dep-builds=false"]) !== 0) die("pnpm install failed");
  if (run("pnpm", ["--filter", "@rewind-rumble/web", "build"]) !== 0) die("web build failed");
  if (run("cargo", ["build", "-p", "rewind-rumble-server"]) !== 0) die("cargo build failed (is ~/.cargo/bin on PATH?)");
  console.log(`built: ${WEB_DIST} and ${SERVER_BIN}`);
}

async function cmdLaunch(args) {
  if (!fs.existsSync(SERVER_BIN)) die(`server binary missing at ${SERVER_BIN}. Run: node scripts/rr-verify.mjs build`);
  if (!fs.existsSync(path.join(WEB_DIST, "index.html"))) die(`apps/web/dist is missing. Run: node scripts/rr-verify.mjs build`);
  const gmPort = Number(args["gm-port"]) || (await freePort());
  let submitPort = Number(args["submit-port"]) || (await freePort());
  while (submitPort === gmPort) submitPort = await freePort();
  for (const p of [gmPort, submitPort]) {
    if (USER_PORTS.has(p)) die(`port ${p} belongs to the user's own session; pick another`);
    if (listenerPid(p)) die(`port ${p} is already in use`);
  }

  // DER-86: the GM port only ever sees loopback peers when it is bound to 127.0.0.1. --lan-gm also listens on the
  // Wi-Fi address (throwaway port, throwaway data) so a journey can be a second device that has to pair.
  const lanHost = args["lan-gm"] ? privateIpv4() : null;
  if (args["lan-gm"] && !lanHost) die("--lan-gm: this machine has no private (10/8, 172.16/12, 192.168/16) IPv4 address");
  const runId = newRunId();
  const dir = runDir(runId);
  const dataDir = path.join(dir, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const logPath = path.join(dir, "server.log");
  const log = fs.openSync(logPath, "a");
  const env = {
    ...process.env,
    RR_DATA_DIR: dataDir,
    RR_DEMO_PATH: DEMO_PATH,
    RR_WEB_DIST: WEB_DIST,
    RR_GM_BIND: `${lanHost ? "0.0.0.0" : "127.0.0.1"}:${gmPort}`,
    RR_SUBMIT_BIND: `127.0.0.1:${submitPort}`,
    RUST_LOG: process.env.RUST_LOG || "info",
  };
  delete env.RR_LAN_SUBMIT_BASE_URL; // links must point at THIS run's submit port
  // #131: the TV QR must point at THIS run, never a real tunnel; DER-71: never publish a live Quick Tunnel
  // mid-journey. Case-insensitive: Windows env names are, and `process.env` keeps the original casing.
  for (const k of Object.keys(env)) {
    const upper = k.toUpperCase();
    if (upper === "RR_PUBLIC_BASE_URL" || upper === "RR_QUICK_TUNNEL") delete env[k];
  }
  const child = spawn(SERVER_BIN, [], { cwd: REPO, env, detached: true, stdio: ["ignore", log, log], windowsHide: true });
  child.unref();
  const state = {
    runId,
    pid: child.pid,
    gmPort,
    submitPort,
    lanHost,
    dataDir,
    logPath,
    evidenceDir: path.join(EVIDENCE_ROOT, runId),
    serverBin: SERVER_BIN,
    webDist: WEB_DIST,
    version: cargoVersion(),
    gitHead: gitHead(),
    startedAt: new Date().toISOString(),
  };
  saveState(state);
  fs.mkdirSync(state.evidenceDir, { recursive: true });

  // Ready = both listeners answer with the right mode AND the GM API + built SPA are usable.
  const deadline = Date.now() + 30_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (!pidAlive(child.pid)) break;
    try {
      const [g, s, o, page] = await Promise.all([
        http(gmUrl(state, "/api/health")),
        http(submitUrl(state, "/api/health")),
        http(gmUrl(state, "/api/gm/overview")),
        http(gmUrl(state, "/gm/studio")),
      ]);
      if (g.json?.mode === "gm" && s.json?.mode === "submit-only" && o.status === 200 && page.text.includes('id="root"')) {
        ready = true;
        break;
      }
    } catch {
      /* not listening yet */
    }
    await sleep(250);
  }
  if (!ready) {
    console.error(fs.readFileSync(logPath, "utf8").slice(-2000));
    die(`server did not become ready (run ${runId}). Clean up with: node scripts/rr-verify.mjs cleanup --run-id ${runId}`);
  }
  console.log(JSON.stringify({ ready: true, ...state, gmUrl: gmUrl(state), submitUrl: submitUrl(state) }, null, 2));
}

/** This machine's first private IPv4 (the address another device on the same Wi-Fi would use). */
function privateIpv4() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      const [x, y] = a.address.split(".").map(Number);
      if (x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168)) return a.address;
    }
  }
  return null;
}

async function cmdDoctor(args) {
  const s = loadState(args["run-id"]);
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push({ name, ok });
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  };
  const img = pidImage(s.pid);
  check("server process alive and is rewind-rumble-server", isOurServerImage(img), `pid ${s.pid} → ${img ?? "gone"}`);
  for (const [label, port] of [["GM", s.gmPort], ["submit", s.submitPort]]) {
    const owner = listenerPid(port);
    if (owner === undefined) check(`${label} port ${port} owner`, true, "netstat/lsof unavailable — skipped");
    else check(`${label} port ${port} owned by our pid`, owner === s.pid, `listener pid ${owner}`);
  }
  const want = cargoVersion();
  try {
    const g = await http(gmUrl(s, "/api/health"));
    check("GM /api/health mode=gm", g.json?.mode === "gm" && g.json?.status === "ok", JSON.stringify(g.json));
    check("server version matches Cargo.toml", g.json?.version === want, `${g.json?.version} vs ${want}`);
    const sub = await http(submitUrl(s, "/api/health"));
    check("submit /api/health mode=submit-only", sub.json?.mode === "submit-only", JSON.stringify(sub.json));
    const o = await http(gmUrl(s, "/api/gm/overview"));
    check("GM API answers from loopback", o.status === 200, `HTTP ${o.status}, ${o.json?.members?.length ?? "?"} members`);
    const page = await http(gmUrl(s, "/gm/studio"));
    const distIndex = fs.readFileSync(path.join(s.webDist, "index.html"), "utf8");
    const bundle = distIndex.match(/assets\/index-[\w-]+\.js/)?.[0];
    check("served SPA is the current apps/web/dist build", !!bundle && page.text.includes(bundle), bundle ?? "no bundle in dist");
  } catch (e) {
    check("HTTP reachable", false, e.message);
  }
  const data = path.resolve(s.dataDir);
  check("data dir is a throwaway temp dir (not content/local)", data.startsWith(path.resolve(RUNS_DIR)) && !data.startsWith(path.resolve(USER_DATA_DIR)), data);
  const srcNewest = newestMtime(path.join(REPO, "apps", "web", "src"));
  const distTime = fs.statSync(path.join(s.webDist, "index.html")).mtimeMs;
  check("web dist is newer than apps/web/src", distTime >= srcNewest, distTime >= srcNewest ? "" : "rebuild: node scripts/rr-verify.mjs build");
  const binTime = fs.statSync(s.serverBin).mtimeMs;
  const rsNewest = newestMtime(path.join(REPO, "crates"), (p) => p.endsWith(".rs"));
  check("server binary is newer than crates/**/*.rs", binTime >= rsNewest, binTime >= rsNewest ? "" : "rebuild: node scripts/rr-verify.mjs build");
  const userGm = listenerPid(3001);
  console.log(`info user's default ports: 3001 ${userGm ? `in use by pid ${userGm} (not ours — never drive it)` : "free"}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\nDOCTOR FAIL (${failed}) — run ${s.runId}` : `\nDOCTOR OK — run ${s.runId}  GM ${gmUrl(s)}  submit ${submitUrl(s)}`);
  process.exitCode = failed ? 1 : 0;
}

async function cmdDrive(args) {
  const name = args._[1];
  const list = name === "all" ? JOURNEYS : [name];
  if (!name || list.some((j) => !JOURNEYS.includes(j))) die(`drive needs one of: ${JOURNEYS.join(", ")}, all`);
  const s = loadState(args["run-id"]);
  if (!isOurServerImage(pidImage(s.pid))) die(`run ${s.runId} server (pid ${s.pid}) is not running; run doctor`);
  const summary = [];
  for (const j of list) {
    console.log(`\n=== ${j} (run ${s.runId}) ===`);
    const mod = await import(new URL(`./journeys/${j}.mjs`, import.meta.url));
    const result = await mod.default(loadState(s.runId));
    summary.push({ journey: j, verdict: result.verdict, passed: result.passed, failed: result.failed });
  }
  console.log("\n" + summary.map((r) => `${r.verdict.padEnd(4)} ${r.journey} (${r.passed} pass, ${r.failed} fail)`).join("\n"));
  process.exitCode = summary.every((r) => r.verdict === "PASS") ? 0 : 1;
}

async function cmdFit(args) {
  const mod = await import(new URL("./journeys/hotseat-fit.mjs", import.meta.url));
  const list = (v) => (typeof v === "string" && v ? v.split(",").map((x) => x.trim()).filter(Boolean) : null);
  const sizes = list(args.size)?.map((v) => {
    const m = /^(\d{3,4})x(\d{3,4})$/.exec(v);
    if (!m) die(`--size wants WIDTHxHEIGHT, got ${v}`);
    return { width: Number(m[1]), height: Number(m[2]) };
  });
  const result = await mod.default({ cases: list(args.case), ...(sizes ? { sizes } : {}) });
  process.exitCode = result.verdict === "PASS" ? 0 : 1;
}

async function cleanupRun(id) {
  const statePath = path.join(runDir(id), "state.json");
  const s = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : null;
  if (s) {
    const img = pidImage(s.pid);
    if (isOurServerImage(img)) {
      killTree(s.pid);
      for (let i = 0; i < 40 && pidAlive(s.pid) && isOurServerImage(pidImage(s.pid)); i++) await sleep(250);
    } else if (img) console.log(`pid ${s.pid} is now "${img}", not our server — not killing it`);
    const stillUp = isOurServerImage(pidImage(s.pid));
    const ports = [s.gmPort, s.submitPort].filter((p) => listenerPid(p) === s.pid);
    fs.mkdirSync(s.evidenceDir, { recursive: true });
    if (fs.existsSync(s.logPath)) fs.copyFileSync(s.logPath, path.join(s.evidenceDir, "server.log"));
    fs.writeFileSync(
      path.join(s.evidenceDir, "cleanup.json"),
      JSON.stringify({ runId: id, pid: s.pid, stopped: !stillUp, portsStillOwned: ports, at: new Date().toISOString() }, null, 2),
    );
    if (stillUp) die(`could not stop pid ${s.pid}; data left in ${runDir(id)}`);
  }
  fs.rmSync(runDir(id), { recursive: true, force: true });
  console.log(`cleaned ${id}${s ? ` (pid ${s.pid} stopped, ports ${s.gmPort}/${s.submitPort} released)` : ""}; evidence kept in ${path.join(EVIDENCE_ROOT, id)}`);
}

async function cmdCleanup(args) {
  const ids = args.all ? (fs.existsSync(RUNS_DIR) ? fs.readdirSync(RUNS_DIR) : []) : [loadState(args["run-id"]).runId];
  if (ids.length === 0) console.log("nothing to clean");
  for (const id of ids) await cleanupRun(id);
  const left = countProcesses(/^rewind-rumble-server(\.exe)?$/i);
  console.log(`rewind-rumble-server processes still running on this machine: ${left}${left ? " (not started by rr-verify, or another live run — left alone)" : ""}`);
}

function cmdRuns() {
  console.log(`VERIFY_HOME  ${VERIFY_HOME}`);
  console.log(`evidence     ${EVIDENCE_ROOT}`);
  for (const id of listRuns()) {
    const s = loadState(id);
    console.log(`live  ${id}  pid ${s.pid} (${pidImage(s.pid) ?? "gone"})  GM :${s.gmPort}  submit :${s.submitPort}`);
  }
  if (fs.existsSync(EVIDENCE_ROOT)) for (const id of fs.readdirSync(EVIDENCE_ROOT)) console.log(`proof ${id}  ${fs.readdirSync(path.join(EVIDENCE_ROOT, id)).join(", ")}`);
}

const args = parseArgs(process.argv.slice(2));
const commands = { setup: cmdSetup, build: cmdBuild, launch: cmdLaunch, doctor: cmdDoctor, drive: cmdDrive, fit: cmdFit, cleanup: cmdCleanup, runs: cmdRuns };
const cmd = commands[args._[0]];
if (!cmd) {
  // The leading comment is the help; <JOURNEYS> comes from JOURNEYS so the list cannot drift.
  const lines = fs.readFileSync(new URL(import.meta.url), "utf8").split(/\r?\n/).slice(1);
  const help = lines.slice(0, lines.findIndex((l) => !l.startsWith("//"))).map((l) => l.replace(/^\/\/ ?/, ""));
  console.log(help.join("\n").replace("<JOURNEYS>", JOURNEYS.join(", ")));
  process.exit(args._[0] ? 1 : 0);
}
await cmd(args);
