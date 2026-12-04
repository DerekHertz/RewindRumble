// `node --test .claude/skills/verify-rewind-rumble/scripts/journeys/pace-tap.test.mjs` (no browser: a fake producer).
import assert from "node:assert/strict";
import test from "node:test";
import { paceTap } from "./show.mjs";

/** A stand-in for the GM producer page: `locked` = how many locked pacing buttons it reports. */
function fakeProducer({ locked = 0, countError = null, clickError = null } = {}) {
  const clicks = [];
  const group = {
    locator: () => ({
      count: async () => {
        if (countError) throw countError;
        return locked;
      },
    }),
    getByRole: (_role, { name }) => ({
      click: async () => {
        if (clickError) throw clickError;
        clicks.push(name);
      },
    }),
  };
  return { clicks, producer: { getByRole: () => group } };
}

test("an unlocked pacing button is tapped", async () => {
  const { producer, clicks } = fakeProducer();
  await paceTap(producer, "NEXT");
  assert.deepEqual(clicks, ["NEXT"]);
});

test("a lockout that never clears fails as a lock timeout", async () => {
  const { producer, clicks } = fakeProducer({ locked: 1 });
  await assert.rejects(paceTap(producer, "NEXT", { lockTimeout: 300 }), /"NEXT" is still locked \(data-pace-locked\) after 300ms/);
  assert.deepEqual(clicks, []);
});

test("a locator failure surfaces as itself, not as a lock timeout", async () => {
  const boom = new Error("Target page, context or browser has been closed");
  const { producer } = fakeProducer({ countError: boom });
  await assert.rejects(paceTap(producer, "NEXT", { lockTimeout: 300 }), (err) => {
    assert.doesNotMatch(err.message, /still locked/);
    assert.ok(err === boom || err.cause === boom, `lost the original error: ${err.message}`);
    assert.match(err.message, /browser has been closed/);
    return true;
  });
});
