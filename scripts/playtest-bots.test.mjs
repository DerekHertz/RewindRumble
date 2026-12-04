// Offline checks for scripts/playtest-bots.mjs (no server, no sockets): `node --test scripts/`.
// Importing the script never runs `main()`, so nothing here can join a room.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { fetchRoomInfo, LIVE_PORTS, missionKey, parseCli, redactUrl, selfTest } from "./playtest-bots.mjs";

test("the bot self-test passes", () => {
  const lines = [];
  assert.equal(selfTest((l) => lines.push(l)), true, lines.filter((l) => l.startsWith("FAIL")).join("\n"));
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

test("the Mission Control visit comes from missionVisit, not the global version", () => {
  const frame = (version, missionVisit) => ({ phase: "act4_save_2026", step: "stage1_switchboard", version, coopState: { missionVisit } });
  assert.equal(missionKey(frame(5, 5)), missionKey(frame(6, 5)), "a GM toggle bumps version, not the visit");
  assert.notEqual(missionKey(frame(5, 5)), missionKey(frame(5, 9)), "a reopened stage is a new visit even at a reused version");
  assert.equal(missionKey({ ...frame(5, 5), step: "stage2_vault_launch" }), null);
});

// PR #61 re-check 3 P2: the port guard must hold for where a request ENDS UP, not just for --url. Every server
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

// PR #61 re-check 4 P2: no error path prints userinfo or a query/fragment value. Dummy values only.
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

// PR #61 re-check 5 P2: a URL passed without --url (or anywhere parseArgs chokes on it) used to come back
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

test("redactUrl prints scheme://host:port/path only", () => {
  const shown = redactUrl(new URL("https://bob:hunter2@family.example:8443/api/room/info?access_token=dummy-token-123#frag-secret"));
  assert.equal(shown, "https://***@family.example:8443/api/room/info?…#…");
  assert.equal(redactUrl(new URL("http://127.0.0.1:4100/api/room/info")), "http://127.0.0.1:4100/api/room/info");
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
