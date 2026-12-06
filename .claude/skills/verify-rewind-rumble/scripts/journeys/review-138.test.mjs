// PR #138 (Codex B): the act4 journey must not stop at TANK FULL. After the fill, each live run charges the vault
// from its bots and waits for the server's own launch. Run:
// node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-138.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { chargeAndLaunch, launchedOk, withRoomRestored } from "./act4.mjs";

/** A fake room: the vault opens after `vaultAfter` polls, mashes charge it, a charged vault launches on the next poll. */
function fakeRoom({ target = 7, vaultAfter = 2, launches = true } = {}) {
  let polls = 0;
  let charge = 0;
  const sent = [];
  const state = () => {
    polls += 1;
    if (polls <= vaultAfter) return { step: "stage1_switchboard", coopState: { tank: "full" } };
    const charged = charge >= target;
    const launched = launches && charged && polls > vaultAfter + 1;
    return {
      step: launched ? "launched" : "stage2_vault_launch",
      coopState: { tank: "full", vaultCharge: charge, vaultTarget: target, vaultCharged: charged, launched, launchForced: false, switchboardForced: false },
    };
  };
  const bots = [0, 1, 2].map((i) => ({
    send: (m) => {
      sent.push({ i, m });
      if (m.stage === "vault" && m.controlId === "mash") charge += 1;
    },
  }));
  const wait = async (fn, { what }) => {
    for (let k = 0; k < 50; k++) {
      const v = await fn();
      if (v) return v;
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  return { show: async () => state(), bots, wait, sent, pause: async () => {} };
}

test("after TANK FULL the journey waits for the vault, mashes it to its target from every bot, then sees the launch", async () => {
  const room = fakeRoom({ target: 7 });
  const r = await chargeAndLaunch(room);
  assert.equal(r.mashes, 7);
  assert.deepEqual(new Set(room.sent.map((x) => x.i)), new Set([0, 1, 2]), "every bot mashes");
  assert.ok(room.sent.every((x) => x.m.type === "show-coop-input" && x.m.stage === "vault" && x.m.controlId === "mash" && x.m.value === true));
  assert.equal(r.done.launched, true);
  assert.equal(launchedOk(r.done), true);
});

test("a vault that never launches fails the run instead of passing at TANK FULL", async () => {
  await assert.rejects(chargeAndLaunch(fakeRoom({ launches: false })), /launched/);
});

test("launchedOk: only an earned, charged, unforced launch passes", () => {
  const ok = { launched: true, vaultCharged: true, vaultCharge: 60, vaultTarget: 60, launchForced: false, switchboardForced: false };
  assert.equal(launchedOk(ok), true);
  for (const bad of [{ launched: false }, { vaultCharged: false }, { vaultCharge: 59 }, { launchForced: true }, { switchboardForced: true }]) {
    assert.equal(launchedOk({ ...ok, ...bad }), false, JSON.stringify(bad));
  }
  assert.equal(launchedOk(undefined), false);
});

test("PR #138 re-check: a live run that aborts mid-way (GPU lost in Sync Squads) still resets the lobby and restores the spice", async () => {
  const log = [];
  const room = {
    getSpice: async () => "cozy",
    setSpice: async (v) => void log.push(`spice ${v}`),
    resetRoom: async () => void log.push("reset"),
  };
  await assert.rejects(
    withRoomRestored(room, async () => {
      log.push("open Sync Squads");
      await room.setSpice("unhinged");
      throw new Error("WebGL context lost");
    }),
    /WebGL context lost/,
  );
  assert.deepEqual(log, ["open Sync Squads", "spice unhinged", "reset", "spice cozy"]);
});

test("PR #138 re-check: a failing cleanup never hides the run's own error; a clean run that fails cleanup still fails", async () => {
  const log = [];
  const room = {
    getSpice: async () => "unhinged",
    setSpice: async (v) => void log.push(`spice ${v}`),
    resetRoom: async () => {
      throw new Error("/ws/gm refused");
    },
  };
  await assert.rejects(withRoomRestored(room, async () => Promise.reject(new Error("GPU lost"))), /GPU lost/);
  assert.deepEqual(log, ["spice unhinged"], "the spice is restored even when the reset fails");
  await assert.rejects(withRoomRestored(room, async () => "ok"), /\/ws\/gm refused/);
  const fine = { getSpice: async () => null, setSpice: async () => assert.fail("no spice to restore"), resetRoom: async () => {} };
  assert.equal(await withRoomRestored(fine, async () => 42), 42);
});

test("PR #138 final re-check: a cleanup that rejects with null never masks the run's own error", async (t) => {
  const warned = [];
  t.mock.method(console, "warn", (msg) => void warned.push(msg));
  const room = { getSpice: async () => null, setSpice: async () => {}, resetRoom: () => Promise.reject(null) };
  await assert.rejects(withRoomRestored(room, async () => Promise.reject(new Error("GPU lost"))), /GPU lost/);
  assert.deepEqual(warned, ["act4 cleanup after an aborted run: null"]);
});
