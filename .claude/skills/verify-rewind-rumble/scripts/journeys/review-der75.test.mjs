// DER-75: Act 4 has seven Sync Squads controls; the verify journeys know every one (act4.mjs deals each into the fit
// check, show.mjs's `workControl` drives each with a real gesture). No browser: a fake page records the mouse.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-der75.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { CONTROL_KINDS } from "./act4.mjs";
import { workControl } from "./show.mjs";

const root = new URL("../../../../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const quoted = (s) => [...s.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);

test("the journey's control kinds mirror the server, the protocol and the web app", () => {
  assert.deepEqual(CONTROL_KINDS, ["lever", "button", "crank", "hold", "pump", "switches", "slider"]);
  const server = read("crates/server/src/show.rs").match(/pub const CONTROL_KINDS: \[ControlKind; \d+\] = \[([^\]]*)\]/)[1];
  assert.deepEqual([...server.matchAll(/ControlKind::(\w+)/g)].map((m) => m[1].toLowerCase()), CONTROL_KINDS);
  assert.deepEqual(quoted(read("apps/web/src/acts/save2026/model.ts").match(/CONTROL_KINDS: readonly ControlKind\[\] = \[([^\]]*)\]/)[1]), CONTROL_KINDS);
  assert.deepEqual(quoted(read("packages/protocol/src/show.ts").match(/export type ControlKind = ([^;]*);/)[1]), CONTROL_KINDS);
});

const box = (x, y, width, height) => ({ x, y, width, height });
const loc = (b, more = {}) => ({ boundingBox: async () => b, ...more });
/** A 320px control at (20, 200) working `kind`, its parts where the CSS puts them; `calls` is the mouse's log. */
function fakePage(kind) {
  const calls = [];
  const parts = {
    ".s26-lever-handle": loc(box(122, 200, 116, 116)),
    ".s26-slider-knob": loc(box(29, 306, 109, 109)),
    ".s26-switch": { count: async () => 3, nth: (i) => loc(box(33 + i * 105, 230, 84, 186)) },
  };
  const control = loc(box(20, 200, 320, 320), { getAttribute: async () => kind, locator: (sel) => parts[sel] });
  const log = (name) => async (...a) => void calls.push([name, ...a.filter((x) => typeof x === "number")]);
  return { page: { getByTestId: () => control, mouse: { move: log("move"), down: log("down"), up: log("up"), click: log("click") } }, calls };
}

test("workControl drives every control kind with a gesture", async () => {
  for (const kind of CONTROL_KINDS) {
    const { page, calls } = fakePage(kind);
    const how = await workControl(page);
    assert.ok(how, `${kind}: no gesture`);
    assert.ok(calls.length > 0, `${kind}: the mouse never moved`);
  }
});

test("pump: five taps on the pump", async () => {
  const { page, calls } = fakePage("pump");
  assert.equal(await workControl(page), "pump 5×");
  assert.deepEqual(calls, Array.from({ length: 5 }, () => ["click", 180, 360]));
});

test("switches: one tap on each of the three switches", async () => {
  const { page, calls } = fakePage("switches");
  assert.equal(await workControl(page), "flip 3");
  assert.deepEqual(calls, [["click", 75, 323], ["click", 180, 323], ["click", 285, 323]]);
});

test("slider: grabs the knob and drags it level to the control's right edge, past the 85% lock", async () => {
  const { page, calls } = fakePage("slider");
  assert.equal(await workControl(page), "slide");
  assert.deepEqual(calls[0], ["move", 83.5, 360.5]);
  assert.deepEqual(calls[1], ["down"]);
  const moves = calls.slice(2, -1);
  assert.equal(moves.length, 10);
  assert.ok(moves.every(([name, , y]) => name === "move" && y === 360.5));
  assert.equal(moves.at(-1)[1], 340);
  assert.deepEqual(calls.at(-1), ["up"]);
  // Travel = the track (94% of 320) less the knob (34%): the drag must cover 85% of it.
  const travel = 320 * (0.94 - 0.34);
  assert.ok((340 - 83.5) / travel >= 0.85);
});
