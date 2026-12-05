// Host-error gate (PR #118): socket exhaustion is a HOST error, never a test FAIL and never a PASS.
// Run: node --test scripts/host.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  HOST_EXIT,
  HOST_LABEL,
  driveExitCode,
  hostErrorLines,
  journeyVerdict,
  parseDynamicPortRange,
  ephemeralPortUse,
  portHeadroom,
  waitForPortHeadroom,
} from "./host.mjs";
import { Proof } from "./lib.mjs";

// The exact console line from review-118 run 10 (20261204-235124-w979).
const NO_BUFFER = "gm: WebSocket connection to 'ws://127.0.0.1:65091/ws/gm' failed: Error in connection establishment: net::ERR_NO_BUFFER_SPACE";

test("classifier: an ERR_NO_BUFFER_SPACE console line is HOST, not FAIL", () => {
  const checks = [
    { name: "TV renders", ok: true, detail: null },
    { name: "zero console errors / page errors across /tv, both /play phones and /gm", ok: false, detail: [NO_BUFFER] },
  ];
  const v = journeyVerdict(checks);
  assert.equal(v.verdict, "HOST");
  assert.equal(v.host, HOST_LABEL);
  assert.deepEqual(v.hostEvidence, [NO_BUFFER]);
});

test("classifier: a normal failure stays FAIL; all-pass stays PASS; no checks is FAIL", () => {
  const fail = journeyVerdict([{ name: "chibi on slab", ok: false, detail: { outcome: "fell" } }]);
  assert.equal(fail.verdict, "FAIL");
  assert.equal(fail.host, null);
  assert.equal(journeyVerdict([{ name: "x", ok: false, detail: ["gm: Uncaught TypeError: x is undefined"] }]).verdict, "FAIL");
  assert.equal(journeyVerdict([{ name: "x", ok: true }]).verdict, "PASS");
  assert.equal(journeyVerdict([]).verdict, "FAIL");
});

test("classifier: a real failure next to a host error stays FAIL (never relabelled), with the host evidence kept", () => {
  const v = journeyVerdict([
    { name: "zero console errors", ok: false, detail: [NO_BUFFER] },
    { name: "the chibi is standing on the slab", ok: false, detail: { outcome: "fell" } },
  ]);
  assert.equal(v.verdict, "FAIL");
  assert.equal(v.host, null);
  assert.deepEqual(v.hostEvidence, [NO_BUFFER]);
});

test("classifier: a host error never turns a run green, even if the failing check is the only one", () => {
  const v = journeyVerdict([{ name: "x", ok: false, detail: "fetch failed (ENOBUFS: connect ENOBUFS 127.0.0.1:5000)" }]);
  assert.equal(v.verdict, "HOST");
  assert.notEqual(v.verdict, "PASS");
});

test("classifier: socket-exhaustion signatures match; look-alikes and app-level errors do not", () => {
  for (const line of [
    NO_BUFFER,
    "Failed to load resource: net::ERR_ADDRESS_IN_USE",
    "fetch failed (ENOBUFS: connect ENOBUFS 127.0.0.1:61234)",
    "connect EADDRNOTAVAIL 127.0.0.1:3000 - Local (0.0.0.0:0)",
    "An operation on a socket could not be performed because the system lacked sufficient buffer space or because a queue was full",
    "WSAENOBUFS (10055)",
    "No buffer space available (os error 105)",
  ]) {
    assert.deepEqual(hostErrorLines([line]), [line], line);
  }
  for (const line of [
    "Failed to load resource: the server responded with a status of 500",
    "net::ERR_CONNECTION_REFUSED",
    "net::ERR_INSUFFICIENT_RESOURCES", // a request flood in the app, not the host
    "listen EADDRINUSE: address already in use 127.0.0.1:3001", // a server bind clash is a real setup bug
    "ERR_NO_BUFFER_SPACEX",
  ]) {
    assert.deepEqual(hostErrorLines([line]), [], line);
  }
});

test("classifier: Proof.finish writes HOST + the label into proof.json (and keeps the failed checks)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rr-host-test-"));
  try {
    const proof = new Proof({ runId: "t", gitHead: "x", gmPort: 1, submitPort: 2, dataDir: dir }, "lobby", { evidenceRoot: dir });
    proof.check("TV renders", true);
    proof.check("zero console errors", false, [NO_BUFFER]);
    const r = proof.finish();
    assert.equal(r.verdict, "HOST");
    assert.equal(r.host, HOST_LABEL);
    assert.equal(r.failed, 1);
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "t", "lobby", "proof.json"), "utf8"));
    assert.equal(onDisk.verdict, "HOST");
    assert.equal(onDisk.host, "host: port exhaustion");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("drive exit code: PASS 0, host-only 75, any real FAIL 1 (a FAIL is never hidden behind HOST)", () => {
  assert.equal(driveExitCode([{ verdict: "PASS" }, { verdict: "PASS" }]), 0);
  assert.equal(driveExitCode([{ verdict: "PASS" }, { verdict: "HOST" }]), HOST_EXIT);
  assert.equal(driveExitCode([{ verdict: "HOST" }, { verdict: "FAIL" }]), 1);
  assert.equal(HOST_EXIT, 75);
});

// ---------------------------------------------------------------- preflight

const NETSH = `
Protocol tcp Dynamic Port Range
---------------------------------
Start Port      : 49152
Number of Ports : 16384
`;

/** Fake `netstat -ano -p TCP` + `-p TCPv6` output. */
function netstat(rows) {
  return [
    "",
    "Active Connections",
    "",
    "  Proto  Local Address          Foreign Address        State           PID",
    ...rows.map(([local, foreign, state, pid]) => `  TCP    ${local.padEnd(22)} ${foreign.padEnd(22)} ${state.padEnd(15)} ${pid}`),
  ].join("\r\n");
}

test("preflight: parses the netsh dynamic port range", () => {
  assert.deepEqual(parseDynamicPortRange(NETSH), { start: 49152, count: 16384 });
  assert.equal(parseDynamicPortRange("garbage"), null);
});

test("preflight: counts distinct local ports inside the dynamic range, by state and pid", () => {
  const range = { start: 49152, count: 16384 };
  const out = netstat([
    ["0.0.0.0:135", "0.0.0.0:0", "LISTENING", 1000], // below the range: ignored
    ["127.0.0.1:50000", "127.0.0.1:65091", "TIME_WAIT", 0],
    ["127.0.0.1:50001", "127.0.0.1:65091", "TIME_WAIT", 0],
    ["127.0.0.1:65091", "0.0.0.0:0", "LISTENING", 42], // our throwaway server sits in the range too
    ["127.0.0.1:65091", "127.0.0.1:50002", "ESTABLISHED", 42], // same local port: counted once
    ["127.0.0.1:50002", "127.0.0.1:65091", "ESTABLISHED", 7],
    ["[::1]:50003", "[::1]:3773", "ESTABLISHED", 7],
    ["[::]:49664", "[::]:0", "LISTENING", 900],
  ]);
  const use = ephemeralPortUse(out, range);
  assert.equal(use.used, 6);
  assert.equal(use.total, 16384);
  assert.equal(use.byState.TIME_WAIT, 2);
  assert.equal(use.byState.ESTABLISHED, 2);
  assert.equal(use.byPid["7"], 2);
});

test("preflight: plenty of free ports is ok; a nearly full range is not", () => {
  const range = { start: 49152, count: 16384 };
  assert.equal(portHeadroom({ used: 300, total: 16384 }).ok, true);
  const tight = portHeadroom({ used: 15_000, total: 16384 });
  assert.equal(tight.ok, false);
  assert.equal(tight.free, 1384);
  assert.equal(tight.minFree, 2048);
  assert.equal(portHeadroom({ used: 15_000, total: 16384 }, { minFree: 1000 }).ok, true);
  // Built from fake netstat output: 15,000 TIME_WAIT ports in the range.
  const rows = Array.from({ length: 15_000 }, (_, i) => [`127.0.0.1:${49152 + i}`, "127.0.0.1:65091", "TIME_WAIT", 0]);
  assert.equal(portHeadroom(ephemeralPortUse(netstat(rows), range)).ok, false);
});

test("preflight: waits on state (re-samples) until headroom comes back, then proceeds", async () => {
  const samples = [{ used: 16_000, total: 16384 }, { used: 15_500, total: 16384 }, { used: 900, total: 16384 }];
  let slept = 0;
  let t = 0;
  const r = await waitForPortHeadroom({
    sample: () => samples.shift(),
    sleep: async (ms) => {
      slept++;
      t += ms;
    },
    now: () => t,
    timeoutMs: 60_000,
    intervalMs: 5000,
    log: () => {},
  });
  assert.equal(r.ok, true);
  assert.equal(r.waitedMs, 10_000);
  assert.equal(slept, 2);
});

test("preflight: headroom that never comes gives a HOST error after the bound (no endless wait)", async () => {
  let t = 0;
  let n = 0;
  const r = await waitForPortHeadroom({
    sample: () => (n++, { used: 16_200, total: 16384, byState: { TIME_WAIT: 16_000 }, byPid: {} }),
    sleep: async (ms) => {
      t += ms;
    },
    now: () => t,
    timeoutMs: 30_000,
    intervalMs: 5000,
    log: () => {},
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, HOST_EXIT);
  assert.match(r.message, /^HOST: /);
  assert.match(r.message, /port exhaustion/);
  assert.match(r.message, /not a test failure/);
  assert.ok(n >= 6 && n <= 8, `sampled ${n} times`);
});

test("preflight: an unreadable host (no netstat/netsh, non-Windows) is reported, not blocked", async () => {
  const r = await waitForPortHeadroom({ sample: () => null, sleep: async () => {}, now: () => 0, log: () => {} });
  assert.equal(r.ok, true);
  assert.equal(r.unchecked, true);
});
