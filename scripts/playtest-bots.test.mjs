// Offline checks for scripts/playtest-bots.mjs (no server, no sockets): `node --test scripts/`.
// Importing the script never runs `main()`, so nothing here can join a room.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { answerable, describeError, fetchRoomInfo, LIVE_PORTS, missionKey, parseCli, printableUrl, selfTest, SQUAD_PRESS_MS, squadMove, UNPRINTABLE_URL } from "./playtest-bots.mjs";

test("the bot self-test passes", () => {
  const lines = [];
  assert.equal(selfTest((l) => lines.push(l)), true, lines.filter((l) => l.startsWith("FAIL")).join("\n"));
});

test("#112: a bot presses only for its own squad, inside the sync window", () => {
  const coop = {
    missionVisit: 3,
    tank: "filling",
    orders: [
      { id: "s1", control: "crank", attempt: 1, phase: "open", windowMs: 2500, members: [{ seatId: "bot", name: "Bot", acted: false }, { seatId: "human", name: "Nana", acted: false }] },
      { id: "s2", control: "hold", attempt: 1, phase: "open", windowMs: 2500, members: [{ seatId: "other", name: "Max", acted: false }] },
    ],
  };
  assert.deepEqual(squadMove(coop, "bot")?.msg, { type: "show-coop-input", stage: "switchboard", controlId: "s1", value: true, missionVisit: 3, attempt: 1 });
  assert.equal(squadMove(coop, "nobody"), null, "a seat in no squad waits for the TV");
  // A bot's thumb lands within one tick plus the press delay: well inside the shortest (2.5 s) window.
  assert.ok(850 + SQUAD_PRESS_MS[1] < 2500, `${JSON.stringify(SQUAD_PRESS_MS)} too slow for the window`);
});

test("there is no default server: --url or RR_URL is required", () => {
  assert.throws(() => parseCli([], {}), /--url is required/);
  assert.throws(() => parseCli(["--bots", "2"], { RR_URL: "  " }), /--url is required/);
  assert.equal(parseCli(["--url", "http://127.0.0.1:4100"], {}).url, "http://127.0.0.1:4100");
  assert.equal(parseCli([], { RR_URL: "http://127.0.0.1:4100" }).url, "http://127.0.0.1:4100");
});

test("the real room's ports are refused without --live", () => {
  assert.deepEqual(LIVE_PORTS, ["3001", "3002"]);
  for (const url of ["http://127.0.0.1:3001", "http://localhost:3001", "http://[::1]:3002", "https://family.example:3001/"]) {
    assert.throws(() => parseCli(["--url", url], {}), /--live/, url);
    assert.throws(() => parseCli([], { RR_URL: url }), /--live/, `RR_URL ${url}`);
    assert.equal(parseCli(["--url", url, "--live"], {}).live, true, url);
  }
});

test("--self-test and --help need no server", () => {
  assert.equal(parseCli(["--self-test"], {}).url, null);
  assert.equal(parseCli(["--help"], {}).url, null);
});

test("PR #160: a bot never answers the Goal Count Guess about its own card", () => {
  const guess = (owner) => ({ phase: "act5_wrapped_bingo", step: "goal_guess", answeredSeatIds: [], prompt: { roundId: "r1-a5-0", choices: [{ id: "c0" }], cardOwnerSeatId: owner } });
  assert.equal(answerable(guess("grandma-rose"), "grandma-rose"), false, "the owner sits it out");
  assert.equal(answerable(guess("grandma-rose"), "bot-1"), true);
  assert.equal(answerable({ ...guess("x"), step: "goal_guess_reveal" }, "bot-1"), false);
  assert.equal(answerable({ ...guess("x"), answeredSeatIds: ["bot-1"] }, "bot-1"), false);
});

test("the Mission Control visit comes from missionVisit, not the global version", () => {
  const frame = (version, missionVisit) => ({ phase: "act4_save_2026", step: "stage1_switchboard", version, coopState: { missionVisit } });
  assert.equal(missionKey(frame(5, 5)), missionKey(frame(6, 5)), "a GM toggle bumps version, not the visit");
  assert.notEqual(missionKey(frame(5, 5)), missionKey(frame(5, 9)), "a reopened stage is a new visit even at a reused version");
  assert.equal(missionKey({ ...frame(5, 5), step: "stage2_vault_launch" }), null);
});

// The port guard must hold for where a request ENDS UP, not just for --url. Every server
// here is a throwaway on an OS-assigned port; nothing ever contacts 3001/3002. `noLiveFetch` refuses (without
// touching the network) any request to a live port or any request that would let fetch follow a redirect
// internally, so even a regressed fetchRoomInfo cannot reach the real room from this test.
const noLiveFetch = (seen) => (url, init = {}) => {
  seen.push({ url: String(url), redirect: init.redirect });
  if (LIVE_PORTS.includes(new URL(url).port)) throw new Error(`test refused to contact live port: ${url}`);
  if (init.redirect !== "manual" && init.redirect !== "error") throw new Error(`test refused redirect: ${init.redirect ?? "follow"}`);
  return fetch(url, init);
};

async function throwaway(handler) {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  assert.ok(!LIVE_PORTS.includes(String(port)), `throwaway landed on live port ${port}`);
  return { url: `http://127.0.0.1:${port}`, hits, close: () => new Promise((resolve) => server.close(resolve)) };
}

const redirectTo = (target) => (_req, res) => {
  res.writeHead(302, { location: target });
  res.end();
};

test("a redirect from an allowed server to the real room is refused without following it", async () => {
  for (const target of ["http://127.0.0.1:3001/api/room/info", "http://localhost:3002/api/room/info", "//[::1]:3001/api/room/info"]) {
    const hop = await throwaway(redirectTo(target));
    const seen = [];
    try {
      await assert.rejects(fetchRoomInfo(hop.url, { fetchImpl: noLiveFetch(seen) }), (err) => /--live/.test(err.message) && /300[12]/.test(err.message), target);
      assert.deepEqual(seen.map((r) => r.url), [`${hop.url}/api/room/info`], `only the allowed server was asked (${target})`);
      assert.deepEqual(hop.hits, ["/api/room/info"]);
    } finally {
      await hop.close();
    }
  }
});

test("a redirect's Location credentials never reach the error message", async () => {
  for (const target of ["http://bob:hunter2@127.0.0.1:4999/api/room/info", "http://bob:hunter2@127.0.0.1:3001/api/room/info", "http://only-a-token@127.0.0.1:4999/"]) {
    const hop = await throwaway(redirectTo(target));
    try {
      await assert.rejects(fetchRoomInfo(hop.url, { fetchImpl: noLiveFetch([]) }), (err) => {
        assert.doesNotMatch(err.message, /hunter2|bob|only-a-token/, target);
        assert.match(err.message, /127\.0\.0\.1/, "still names where it pointed");
        return true;
      });
    } finally {
      await hop.close();
    }
  }
});

// No error path prints userinfo or a query/fragment value. Dummy values only.
const DUMMY_SECRETS = /hunter2|bob|dummy-token-123|frag-secret/;

test("a --url that does not parse, or is not http(s), is never echoed", () => {
  for (const url of [
    "http://bob:hunter2@127.0.0.1:99999/?access_token=dummy-token-123",
    "http://bob:hunter2@[not-a-host/?access_token=dummy-token-123#frag-secret",
    "ftp://bob:hunter2@127.0.0.1/?access_token=dummy-token-123#frag-secret",
  ]) {
    for (const parse of [() => parseCli(["--url", url], {}), () => parseCli([], { RR_URL: url })]) {
      assert.throws(parse, (err) => {
        assert.doesNotMatch(err.message, DUMMY_SECRETS, url);
        assert.match(err.message, /--url must/);
        return true;
      });
    }
  }
});

// A URL passed without --url (or anywhere parseArgs chokes on it) used to come back
// verbatim in Node's parse error, which the CLI printed. Runs the real CLI as a subprocess with dummy values
// and no RR_* env, so every case stops at argument parsing (exit 2) and nothing is ever contacted.
test("the CLI never prints raw arguments when it cannot parse them", () => {
  const script = fileURLToPath(new URL("./playtest-bots.mjs", import.meta.url));
  const url = "http://bob:hunter2@127.0.0.1:4100/?access_token=dummy-token-123#frag-secret";
  for (const argv of [[url], ["--bots", "2", url], [`--${url}`], [`--wat=${url}`], [`--live=${url}`], ["--bots", url], ["-m", url, "--url", "http://127.0.0.1:4100"]]) {
    const r = spawnSync(process.execPath, [script, ...argv], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(r.status, 2, `${argv.length} args: stopped at parsing`);
    assert.doesNotMatch(r.stdout, DUMMY_SECRETS);
    assert.doesNotMatch(r.stderr, DUMMY_SECRETS);
    assert.match(r.stderr, /Usage:/);
  }
});

// Every printed URL goes through `printableUrl`, which keeps scheme://host:port only.
test("printableUrl prints scheme://host:port and nothing else", () => {
  const secret = "https://bob:hunter2@family.example:8443/invite/dummy-token-123?access_token=dummy-token-123#frag-secret";
  assert.equal(printableUrl(new URL(secret)), "https://family.example:8443");
  assert.equal(printableUrl(secret), "https://family.example:8443");
  assert.equal(printableUrl("http://127.0.0.1/invite/dummy-token-123"), "http://127.0.0.1:80");
  assert.equal(printableUrl("http://[::1]:4100/x"), "http://[::1]:4100");
  for (const bad of ["view-source:https://bob:hunter2@127.0.0.1:4100/invite/dummy-token-123", "ftp://bob:hunter2@127.0.0.1/", "http://bob:hunter2@[not-a-host/", "dummy-token-123", null, undefined]) {
    assert.equal(printableUrl(bad), UNPRINTABLE_URL, String(bad));
  }
});

test("describeError never repeats a foreign error's message or cause", () => {
  const leak = new TypeError("fetch failed for http://bob:hunter2@127.0.0.1:4100/invite/dummy-token-123", {
    cause: Object.assign(new Error("connect ECONNREFUSED /invite/dummy-token-123"), { code: "ECONNREFUSED" }),
  });
  assert.equal(describeError(leak, "connection failed"), "connection failed: ECONNREFUSED");
  assert.equal(describeError(Object.assign(new Error("x"), { code: "dummy-token-123" }), "nope"), "nope");
  assert.equal(describeError("http://bob:hunter2@x/"), "request failed");
});

/** Runs the real CLI as a subprocess (async, so a throwaway server in this process can still answer it). */
function runCli(argv) {
  const script = fileURLToPath(new URL("./playtest-bots.mjs", import.meta.url));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...argv], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("CLI did not exit"));
    }, 20_000);
    child.on("error", reject);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

/** A port the OS just handed out and that nothing listens on any more (never 3001/3002). */
async function unusedPort() {
  const s = createServer();
  await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  assert.ok(!LIVE_PORTS.includes(String(port)), `unused port landed on live port ${port}`);
  return port;
}

// The reviewer's cases, end to end through the real CLI. Dummy secrets ride in the
// userinfo, an `/invite/<token>` path, an `?access_token=` query and a fragment; whatever fails (parsing, the
// connection, a redirect), none of them may appear in stdout or stderr.
const SECRET_BITS = /hunter2|bob|dummy-token-123|frag-secret|invite|access_token/;
const secretUrl = (hostPort) => `http://bob:hunter2@${hostPort}/invite/dummy-token-123?access_token=dummy-token-123#frag-secret`;

test("the CLI never prints a URL's userinfo, path, query or fragment on any failure", async () => {
  const dead = await unusedPort();
  const hop = await throwaway(redirectTo(secretUrl("127.0.0.1:4999")));
  const hopPort = new URL(hop.url).port;
  try {
    const cases = [
      ["parse failure", ["--url", "http://bob:hunter2@[not-a-host/invite/dummy-token-123?access_token=dummy-token-123"], 2, /--url must/],
      ["view-source URL", ["--url", "view-source:https://bob:hunter2@127.0.0.1:4100/invite/dummy-token-123?access_token=dummy-token-123"], 2, /--url must start with http/],
      ["connection failure", ["--url", secretUrl(`127.0.0.1:${dead}`)], 1, new RegExp(String.raw`Can't reach .* at http://127\.0\.0\.1:${dead} \(connection failed`)],
      ["redirect", ["--url", secretUrl(`127.0.0.1:${hopPort}`)], 1, new RegExp(String.raw`127\.0\.0\.1:${hopPort} redirected to http://127\.0\.0\.1:4999`)],
    ];
    for (const [how, argv, status, says] of cases) {
      const r = await runCli(argv);
      assert.equal(r.status, status, `${how}: ${r.stderr}`);
      assert.doesNotMatch(r.stdout, SECRET_BITS, how);
      assert.doesNotMatch(r.stderr, SECRET_BITS, how);
      assert.match(r.stderr, says, how);
    }
    assert.deepEqual(hop.hits, ["/invite/dummy-token-123/api/room/info"], "the redirect server was asked once and never followed");
  } finally {
    await hop.close();
  }
});

test("a redirect's query string, fragment and unparseable Location never reach the error message", async () => {
  for (const target of [
    "http://127.0.0.1:4999/api/room/info?access_token=dummy-token-123",
    "http://127.0.0.1:3001/api/room/info?access_token=dummy-token-123#frag-secret",
    "/elsewhere?access_token=dummy-token-123",
    "http://bob:hunter2@127.0.0.1:99999/?access_token=dummy-token-123",
  ]) {
    const hop = await throwaway(redirectTo(target));
    try {
      await assert.rejects(fetchRoomInfo(hop.url, { fetchImpl: noLiveFetch([]) }), (err) => {
        assert.doesNotMatch(err.message, DUMMY_SECRETS, target);
        assert.match(err.message, /redirect/, target);
        return true;
      });
    } finally {
      await hop.close();
    }
  }
});

test("bots never follow a redirect, even to another throwaway server or with --live", async () => {
  const other = await throwaway((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  const hop = await throwaway(redirectTo(`${other.url}/api/room/info`));
  try {
    await assert.rejects(fetchRoomInfo(hop.url), /redirect/);
    await assert.rejects(fetchRoomInfo(hop.url, { live: true }), /redirect/);
    assert.deepEqual(other.hits, [], "the redirect target was contacted");
    // The allowed server itself still works.
    assert.deepEqual(await fetchRoomInfo(other.url), {});
  } finally {
    await hop.close();
    await other.close();
  }
});

test("a bot waits for the relay leader and safety holders", () => {
  const members = [{seatId:"lead", holder:true, acted:false}, {seatId:"bot", acted:false}];
  for (const orderKind of ["sequence", "hold_unlock"]) {
    const coop = {missionVisit: 1, orders: [{id:"q", attempt:1, phase:"open", orderKind, members}]};
    members[0].acted = false;
    assert.equal(squadMove(coop,"bot"),null);
    members[0].acted = true;
    assert.equal(squadMove(coop,"bot").msg.value,true);
  }
});
