// PR #138 (Codex B): the act4 journey must not stop at TANK FULL. After the fill, each live run charges the vault
// from its bots and waits for the server's own launch. Run:
// node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-138.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { chargeAndLaunch, launchedOk } from "./act4.mjs";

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
