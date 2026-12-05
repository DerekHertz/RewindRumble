// Host health for rr-verify (PR #118): ephemeral-port preflight and the HOST verdict.
// A run that hits socket exhaustion proves nothing about the app, so it is reported as HOST: never PASS, never FAIL.
import { spawnSync } from "node:child_process";

/** Exit code for a host error (sysexits EX_TEMPFAIL): distinct from PASS (0) and FAIL (1). merge-gate reads it. */
export const HOST_EXIT = 75;
export const HOST_LABEL = "host: port exhaustion";

/**
 * Socket-exhaustion signatures: Chrome's net errors, Node/libuv codes, Rust/Winsock text. Kept narrow on purpose:
 * `ERR_INSUFFICIENT_RESOURCES` (an in-page request flood) and `EADDRINUSE` on listen (a port clash in setup) are
 * app or harness bugs and stay FAIL.
 */
const HOST_ERROR = new RegExp(
  [
    String.raw`\bERR_NO_BUFFER_SPACE\b`,
    String.raw`\bERR_ADDRESS_IN_USE\b`,
    String.raw`\b(?:WSA)?ENOBUFS\b`,
    String.raw`\bEADDRNOTAVAIL\b`,
    String.raw`\bWSAEADDRINUSE\b`,
    String.raw`no buffer space available`,
    String.raw`lacked sufficient buffer space`,
  ].join("|"),
  "i",
);

const asLines = (v) => {
  if (v == null) return [];
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(asLines);
  return [JSON.stringify(v)];
};

/** The lines in `texts` (strings, arrays or check details) that show socket exhaustion. */
export function hostErrorLines(texts) {
  return asLines(texts).filter((l) => HOST_ERROR.test(l));
}

/**
 * A journey's verdict from its checks. PASS needs at least one check and no failures. HOST needs every failed check
 * to show socket exhaustion in its name or detail. If any failure lacks that evidence, the run is FAIL, so a real
 * failure is never relabelled; the host evidence is still returned for the proof.
 */
export function journeyVerdict(checks) {
  const failed = checks.filter((c) => !c.ok);
  if (checks.length > 0 && failed.length === 0) return { verdict: "PASS", host: null, hostEvidence: [] };
  const perCheck = failed.map((c) => hostErrorLines([c.name, c.detail]));
  const hostEvidence = perCheck.flat();
  const allHost = failed.length > 0 && perCheck.every((lines) => lines.length > 0);
  return { verdict: allHost ? "HOST" : "FAIL", host: allHost ? HOST_LABEL : null, hostEvidence };
}

/** `drive` exit code: 0 all PASS; 1 any real FAIL (it outranks a host error); HOST_EXIT when the only non-passes are host errors. */
export function driveExitCode(summary) {
  if (summary.some((r) => r.verdict !== "PASS" && r.verdict !== "HOST")) return 1;
  return summary.some((r) => r.verdict === "HOST") ? HOST_EXIT : 0;
}

// ---------------------------------------------------------------- ephemeral-port preflight

/** `netsh int ipv4 show dynamicport tcp` → `{ start, count }`, or null. */
export function parseDynamicPortRange(text) {
  const start = Number(/Start Port\s*:\s*(\d+)/i.exec(text ?? "")?.[1]);
  const count = Number(/Number of Ports\s*:\s*(\d+)/i.exec(text ?? "")?.[1]);
  return start > 0 && count > 0 ? { start, count } : null;
}

/**
 * Ports of the dynamic range in use, from `netstat -ano` TCP rows (IPv4 and IPv6). A port counts once however many
 * rows hold it (both ends of a loopback pair, a listener and its accepted sockets). TIME_WAIT rows have pid 0.
 */
export function ephemeralPortUse(netstatText, range) {
  const end = range.start + range.count;
  const ports = new Set();
  const byState = {};
  const byPid = {};
  for (const line of (netstatText ?? "").split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (!/^TCP$/i.test(cols[0] ?? "") || cols.length < 5) continue;
    const port = Number(cols[1].slice(cols[1].lastIndexOf(":") + 1));
    if (!(port >= range.start && port < end) || ports.has(port)) continue;
    ports.add(port);
    byState[cols[3]] = (byState[cols[3]] ?? 0) + 1;
    byPid[cols[4]] = (byPid[cols[4]] ?? 0) + 1;
  }
  return { used: ports.size, total: range.count, range, byState, byPid };
}

/** Free ports needed before a browser run: 1/8 of the range (2048 of Windows' default 16384), at least 1024. */
export const defaultMinFree = (total) => Math.max(1024, Math.floor(total / 8));

/** Whether a port-use sample leaves enough headroom for a run. */
export function portHeadroom(use, { minFree = defaultMinFree(use.total) } = {}) {
  const free = use.total - use.used;
  return { ok: free >= minFree, free, minFree, used: use.used, total: use.total };
}

/** Samples this machine's ephemeral-port use. Null where it can't be read (non-Windows, or netsh/netstat failed). */
export function sampleEphemeralPorts() {
  if (process.platform !== "win32") return null;
  const netsh = spawnSync("netsh", ["int", "ipv4", "show", "dynamicport", "tcp"], { encoding: "utf8", windowsHide: true });
  const range = netsh.status === 0 ? parseDynamicPortRange(netsh.stdout) : null;
  if (!range) return null;
  let rows = "";
  for (const proto of ["TCP", "TCPv6"]) {
    const r = spawnSync("netstat", ["-ano", "-p", proto], { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) return null;
    rows += r.stdout;
  }
  return ephemeralPortUse(rows, range);
}

/** Short "who holds the ports" line for a host-error message: top states and owning pids. */
export function describePortUse(use, nameOf = () => null) {
  const top = (o, n) => Object.entries(o ?? {}).sort((a, b) => b[1] - a[1]).slice(0, n);
  const states = top(use.byState, 3).map(([s, c]) => `${s} ${c}`).join(", ");
  const pids = top(use.byPid, 3)
    .filter(([pid]) => pid !== "0")
    .map(([pid, c]) => `pid ${pid}${nameOf(Number(pid)) ? ` (${nameOf(Number(pid))})` : ""} ${c}`)
    .join(", ");
  return `${use.used}/${use.total} in use${states ? `; by state: ${states}` : ""}${pids ? `; top owners: ${pids}` : ""}`;
}

/**
 * Bounded, state-based wait for ephemeral-port headroom: re-sample every `intervalMs` until enough ports are free,
 * or give up after `timeoutMs` (Windows holds TIME_WAIT ports for up to 240 s). Returns
 * `{ ok: true, waitedMs, headroom }`, `{ ok: true, unchecked: true }` when the host can't be read, or
 * `{ ok: false, code: HOST_EXIT, message }`.
 */
export async function waitForPortHeadroom({
  sample = sampleEphemeralPorts,
  minFree,
  timeoutMs = 300_000,
  intervalMs = 5000,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
  log = (m) => console.log(m),
  nameOf,
} = {}) {
  const t0 = now();
  let use = sample();
  if (!use) return { ok: true, unchecked: true, waitedMs: 0 };
  let h = portHeadroom(use, minFree ? { minFree } : {});
  if (!h.ok) log(`  · host preflight: only ${h.free} of ${h.total} ephemeral ports free (need ${h.minFree}); waiting up to ${Math.round(timeoutMs / 1000)}s for TIME_WAIT to drain`);
  while (!h.ok && now() - t0 < timeoutMs) {
    await sleep(intervalMs);
    use = sample() ?? use;
    h = portHeadroom(use, minFree ? { minFree } : {});
  }
  const waitedMs = now() - t0;
  if (h.ok) return { ok: true, waitedMs, headroom: h };
  return {
    ok: false,
    code: HOST_EXIT,
    headroom: h,
    message: `HOST: port exhaustion: ${h.free} of ${h.total} ephemeral TCP ports free after ${Math.round(waitedMs / 1000)}s (need ${h.minFree}); ${describePortUse(use, nameOf)}. This is a host problem, not a test failure: free ports (close what holds them) and re-run.`,
  };
}
