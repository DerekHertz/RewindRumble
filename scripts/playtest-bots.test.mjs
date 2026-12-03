// Offline checks for scripts/playtest-bots.mjs (no server, no sockets): `node --test scripts/`.
// Importing the script never runs `main()`, so nothing here can join a room.
import assert from "node:assert/strict";
import { test } from "node:test";

import { LIVE_PORTS, missionKey, parseCli, selfTest } from "./playtest-bots.mjs";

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
