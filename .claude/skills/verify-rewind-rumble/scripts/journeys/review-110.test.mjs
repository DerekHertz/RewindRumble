// #110: the act4-fit journey's forced deals cover every gadget kind in every card slot, and each mocked room is what
// the phone's own model (apps/web model.ts) turns into that many cards of that kind, a held order and the nudge.
// Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-110.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { FIT_SEAT, FULL_COUNTS, act4FitLayouts, act4FitRoom, loadAct4Model } from "./act4-fit.mjs";
import { ACT4_TOY_SELECTOR } from "./show.mjs";
import { withWebModules } from "./stage-geometry.mjs";

const model = await withWebModules((load) => load("/src/acts/save2026/model.ts"));
const { kinds, simpleMax } = await loadAct4Model();

test("the kinds are the app's own, and each has a toy the fit check measures", () => {
  assert.deepEqual([...kinds].sort(), ["big_button", "crank", "dial", "lever", "squeeze", "wire"]);
  for (const kind of kinds) assert.ok(ACT4_TOY_SELECTOR[kind], `no toy selector for ${kind}`);
});

test("every kind fills every slot: Full dealt 3 and 4, Simple showing 1 up to its cap", () => {
  const layouts = act4FitLayouts(kinds, simpleMax);
  for (const kind of kinds) {
    const mine = layouts.filter((l) => l.kind === kind);
    assert.deepEqual(mine.filter((l) => !l.simple).map((l) => l.count), FULL_COUNTS, kind);
    assert.deepEqual(mine.filter((l) => l.simple).map((l) => l.count), Array.from({ length: simpleMax }, (_, i) => i + 1), kind);
  }
  assert.equal(layouts.length, kinds.length * (FULL_COUNTS.length + simpleMax));
});

test("each mocked room is the tightest Mission Control screen: all cards of the kind, a held order, the nudge", () => {
  for (const [i, layout] of act4FitLayouts(kinds, simpleMax).entries()) {
    const room = act4FitRoom(layout, i + 2);
    const state = room.showState.coopState;
    const cards = model.gadgetsForSeat(state, FIT_SEAT.id, layout.simple);
    const what = `${layout.simple ? "Simple" : "Full"} ${layout.kind} x${layout.count}`;
    assert.equal(room.showState.step, "stage1_switchboard", what);
    assert.equal(cards.length, layout.count, what);
    assert.ok(cards.every((g) => g.kind === layout.kind), what);
    assert.equal(new Set(cards.map((g) => g.id)).size, layout.count, `${what}: ids are unique`);
    const wanted = model.wantedGadgetIds(state, FIT_SEAT.id);
    assert.equal(wanted.size, Math.min(2, layout.count), `${what}: the server targets at most 2 of a phone's gadgets`);
    assert.ok(model.heldOrder(state, FIT_SEAT.id)?.text, `${what}: the phone holds an order to shout`);
    assert.ok(model.myWait(state, FIT_SEAT.id)?.needsShout, `${what}: the rocket still needs this phone`);
  }
});

test("each deal is a new Mission Control visit, so the phone remounts its cards", () => {
  const a = act4FitRoom({ kind: "dial", count: 2 }, 5).showState;
  const b = act4FitRoom({ kind: "wire", count: 2 }, 6).showState;
  assert.notEqual(a.coopState.missionVisit, b.coopState.missionVisit);
  assert.ok(b.version > a.version);
});
