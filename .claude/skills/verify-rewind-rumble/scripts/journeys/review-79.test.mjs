// PR #79 review: the false passes the show and feud journeys allowed, each pinned with the bad input that slipped
// through. Run: node --test .claude/skills/verify-rewind-rumble/scripts/journeys/review-79.test.mjs (no browser).
import assert from "node:assert/strict";
import test from "node:test";
import { authorBadgeOk, importSummaryCounts, spoilerLeaks, summaryMatches } from "./feud.mjs";
import { newOrderLedger, PHONE_START_MIN_LEFT_MS, phoneMayStart, phoneOrderVerdicts, recordCoop, recordTank } from "./show.mjs";
import { actTargets, loadStageGeometry } from "./stage-geometry.mjs";

// --- feud: public spoilers ---------------------------------------------------------------------------------

const openRound = {
  showState: {
    step: "vote",
    prompt: { kind: "who_wrote_that", quote: "Your leftovers have leftovers", choices: [{ id: "c1", label: "Mom (Claire)", memberId: "mom-claire" }] },
  },
};

test("a clean open Who Wrote That?! round has no spoilers (member tiles carry memberId, that's fine)", () => {
  assert.deepEqual(spoilerLeaks(JSON.stringify(openRound)), []);
});

test("an authorMemberId anywhere in the public payload is a leak, whatever its value", () => {
  const leaked = structuredClone(openRound);
  leaked.showState.prompt.authorMemberId = "dummy-member";
  assert.deepEqual(spoilerLeaks(JSON.stringify(leaked)), ["$.showState.prompt.authorMemberId"]);
  // The reviewers' exact text form.
  assert.notDeepEqual(spoilerLeaks('{"showState":{"prompt":{"authorMemberId":"dummy-member"}}}'), []);
});

test("correctChoiceId, livePicks, survey counts and a `Written by` note are leaks too", () => {
  for (const extra of [{ correctChoiceId: "c1" }, { livePicks: {} }, { surveyCounts: { c1: 3 } }, { surveyTotal: 5 }, { decoyMemberIds: [] }, { note: "Written by Mom (Claire)" }]) {
    assert.equal(spoilerLeaks({ showState: { ...openRound.showState, ...extra } }).length, 1, JSON.stringify(extra));
  }
});

// --- feud: import summary ----------------------------------------------------------------------------------

test("the import summary must report exactly the imported counts", () => {
  const expected = { surveySays: 1, whoWroteThat: 1, mostLikely: 1 };
  assert.equal(summaryMatches("Imported 1 Survey Says, 1 Who Wrote That?!, 1 Most Likely question.", expected), true);
  assert.equal(summaryMatches("Imported 1 Survey Says, 1 Who Wrote That?!, 99 Most Likely question.", expected), false);
  assert.equal(summaryMatches("Imported 1 Survey Says, 1 Who Wrote That?!, 0 Most Likely question.", expected), false);
  assert.equal(summaryMatches("Imported 2 Survey Says, 1 Who Wrote That?!, 1 Most Likely question.", expected), false);
  assert.equal(summaryMatches("Import failed", expected), false);
  assert.deepEqual(importSummaryCounts("Imported 1 Survey Says, 1 Who Wrote That?!, 99 Most Likely"), { surveySays: 1, whoWroteThat: 1, mostLikely: 99 });
});

// --- feud: author badge ------------------------------------------------------------------------------------

test("the author badge must read `Wrote it!`, once, on the author's tile", () => {
  assert.equal(authorBadgeOk({ onAuthorTile: ["Wrote it!"], all: ["Wrote it!"] }), true);
  assert.equal(authorBadgeOk({ onAuthorTile: ["Wrong guess!"], all: ["Wrong guess!"] }), false);
  assert.equal(authorBadgeOk({ onAuthorTile: [], all: ["Wrote it!"] }), false);
  assert.equal(authorBadgeOk({ onAuthorTile: ["Wrote it!"], all: ["Wrote it!", "Wrote it!"] }), false);
});

// --- show Act 4: server-confirmed phone orders ---------------------------------------------------------------

test("a phone gesture the server scored as a miss does not count, however the phone's own dial looked", () => {
  const ledger = newOrderLedger();
  const driven = [{ id: "o7", kind: "dial", how: "twist" }];
  // The PR #79 case: the phone showed the right dial value, the debounced send landed after the deadline.
  recordCoop(ledger, { orders: [], recentOrders: [{ id: "o7", done: false }, { id: "o6", done: true }] });
  assert.equal(phoneOrderVerdicts(driven, ledger.results).some((v) => v.server === "done"), false);
  assert.deepEqual(phoneOrderVerdicts(driven, ledger.results).map((v) => v.server), ["missed"]);
});

test("a phone order the server confirmed done counts; one never seen to end does not", () => {
  const ledger = newOrderLedger();
  recordCoop(ledger, { recentOrders: [{ id: "o3", done: true }] });
  assert.deepEqual(
    phoneOrderVerdicts([{ id: "o3" }, { id: "o4" }], ledger.results).map((v) => v.server),
    ["done", "no result"],
  );
});

test("the first verdict the server gave for an order sticks (recentOrders repeats it in later frames)", () => {
  const ledger = newOrderLedger();
  recordCoop(ledger, { recentOrders: [{ id: "o1", done: true }] });
  recordCoop(ledger, { recentOrders: [{ id: "o1", done: true }, { id: "o2", done: false }] });
  assert.deepEqual([...ledger.results.keys()], ["o1", "o2"]);
});

test("a phone gesture starts only with a safe margin left on its order's clock", () => {
  const ledger = newOrderLedger();
  recordCoop(ledger, { orders: [{ id: "o1", remainingMs: 12_000 }] }, 1_000);
  // A later frame with less time left moves the estimate earlier; a stale frame never moves it later.
  recordCoop(ledger, { orders: [{ id: "o1", remainingMs: 10_000 }] }, 2_500);
  recordCoop(ledger, { orders: [{ id: "o1", remainingMs: 12_000 }] }, 3_000);
  const deadline = ledger.deadlines.get("o1");
  assert.equal(deadline, 12_500);
  assert.equal(phoneMayStart(deadline, deadline - PHONE_START_MIN_LEFT_MS), true);
  // The PR #79 case: a tap started 0.5s before the deadline.
  assert.equal(phoneMayStart(deadline, deadline - 500), false);
  assert.equal(phoneMayStart(deadline, deadline - PHONE_START_MIN_LEFT_MS + 1), false);
  assert.equal(phoneMayStart(undefined, 0), false, "an order with no known deadline is never raced");
});

// --- show Act 4 / Finale: geometry follows the set ---------------------------------------------------------

test("the journey reads the live sets' exports: a chibi on the exported cloud/fin passes, the pad target sits in the pad", async () => {
  const geo = await loadStageGeometry();
  assert.equal(geo.onCloud([geo.cloud.x, geo.cloud.top, geo.cloud.z]), true);
  assert.equal(geo.onFin([geo.fin.x, geo.fin.top, (geo.fin.z0 + geo.fin.z1) / 2], { air: 0, vy: 0 }), true);
  assert.ok(Math.hypot(geo.shutter.x - geo.cloud.x, geo.shutter.z - geo.cloud.z) < Math.hypot(geo.cloud.hx, geo.cloud.hz), "the shutter pad sits on the cloud");
  assert.match(geo.where, /layout\.ts ACT_LEDGE.*defs\.ts SHUTTER/);
});

test("moving the cloud +2.7 on x moves the landing check and the shutter target with it", async () => {
  const live = await loadStageGeometry();
  const base = { ledge: { ...live.cloud, hy: 0.5 }, shutter: live.shutter, rocket: { x: live.fin.x, finTop: live.fin.top, finHalfX: live.fin.halfX }, finZ0: live.fin.z0, finZ1: live.fin.z1 };
  const moved = actTargets({ ...base, ledge: { ...base.ledge, x: base.ledge.x + 2.7 }, shutter: { ...base.shutter, x: base.shutter.x + 2.7 } });
  const landed = [live.cloud.x + 2.7, live.cloud.top + 0.1, live.cloud.z];
  assert.equal(moved.onCloud(landed), true, "a rider on the moved cloud lands");
  assert.equal(moved.onCloud([live.cloud.x, live.cloud.top, live.cloud.z]), false, "the old spot is now off the cloud");
  assert.equal(moved.shutter.x, live.shutter.x + 2.7);
  assert.match(moved.where, new RegExp(`ACT_LEDGE\\) at x=${+(live.cloud.x + 2.7).toFixed(2)} `));
});

// --- show Act 3 Hot Seat: live-pick targets follow the D-29 pads (issue #56) ---------------------------------

const hotSeatVote = (n) => ({
  phase: "act3_hot_seat",
  step: "vote",
  prompt: { kind: "choice", roundId: "r1", allowText: false, choices: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label: `Choice ${i}` })) },
});

test("a Hot Seat target counts only as a landing spot of the tapped choice's own pad, as the TV plans it", async () => {
  const geo = await loadStageGeometry();
  for (const n of [2, 3, 4, 6]) {
    const show = hotSeatVote(n);
    const a = geo.hotSeat(show, "c0");
    const b = geo.hotSeat(show, "c1");
    assert.equal(a.key, "choice:c0");
    assert.ok(a.slots.length > 0, `${n} choices: pad A has standing slots`);
    for (const s of a.slots) assert.equal(a.isLandingSpot(s), true, `${n} choices: pad A's own slot ${s}`);
    // An A voter never lands on B's pad, not even overflow on the tight 3×2 grid (review 1 of #56, finding 1).
    for (const s of b.slots) assert.equal(a.isLandingSpot(s), false, `${n} choices: pad B's slot ${s} is not a spot of pad A`);
    assert.equal(a.isLandingSpot(a.center), true, "a full pad's first ring spot is its centre");
    assert.equal(a.isLandingSpot(null), false);
  }
  // The pre-D-29 marker row put choice A's coaster at (-0.14, 5.09): the TV no longer sends anyone there.
  assert.equal(geo.hotSeat(hotSeatVote(3), "c0").isLandingSpot([-0.14142135623730964, 5.091168824543143]), false);
  assert.throws(() => geo.hotSeat(hotSeatVote(3), "nope"), /no Hot Seat pad for choice "nope"/);
});

test("#96: Hot Seat targets follow the TV's deck tier (the rugs grow with the deck)", async () => {
  const geo = await loadStageGeometry();
  for (const n of [2, 4]) {
    const base = geo.hotSeat(hotSeatVote(n), "c0");
    const big = geo.hotSeat(hotSeatVote(n), "c0", 1.24);
    assert.ok(big.slots.length > base.slots.length, `${n} choices: the 1.24 rug holds more (${big.slots.length} vs ${base.slots.length})`);
    for (const s of big.slots) assert.equal(big.isLandingSpot(s), true, `${n} choices: the 1.24 rug's own slot ${s}`);
    assert.ok(big.slots.some((s) => !base.isLandingSpot(s)), `${n} choices: a base-deck plan would misjudge the 1.24 targets`);
  }
});

// #98 round 2: the journey's per-frame tank check accepts the state machine and rejects each way displays disagreed.
test("#98: recordTank accepts filling → held → full and flags a held tank that drains or a full one that asks for more", () => {
  const visit = 7;
  const frame = (tank, fuel, done, toFill, waiting = 0, missed = 0) => ({ missionVisit: visit, tank, fuel, ordersDone: done, ordersMissed: missed, ordersToFill: toFill, waitingOn: Array.from({ length: waiting }, (_, i) => ({ seatId: `s${i}` })) });
  const ok = newOrderLedger();
  for (const f of [frame("filling", 0, 0, 12, 2), frame("filling", 99, 13, 12, 1, 3), frame("held", 99, 14, 12, 1, 3), frame("held", 99, 14, 12, 1, 4), frame("full", 100, 15, 12, 0, 4), frame("full", 100, 15, 12)]) {
    recordTank(ok, { ...f, ordersMissed: f.ordersMissed });
  }
  assert.deepEqual(ok.tanks.get(`|${visit}`).trail, ["filling", "held", "full"]);
  assert.deepEqual(ok.tankErrors.map((e) => e.why), ["a full tank changed"], "the last frame dropped `missed` back: a full tank never changes");

  const drained = newOrderLedger();
  recordTank(drained, frame("held", 99, 12, 12, 1));
  recordTank(drained, frame("filling", 93, 12, 12, 1, 2));
  assert.deepEqual(drained.tankErrors.map((e) => e.why), ["the tank moved back"]);

  const asks = newOrderLedger();
  recordTank(asks, frame("held", 99, 12, 12, 1));
  recordTank(asks, frame("held", 99, 12, 13, 3));
  recordTank(asks, frame("full", 99, 12, 13, 0));
  assert.deepEqual(asks.tankErrors.map((e) => e.why), ["the target moved outside filling", "full without 100% and nobody waited on"]);

  // Run 1 of round 2: ~30 sockets feed one ledger; a slow socket's older frame must not read as the tank moving back.
  const mixed = newOrderLedger();
  recordTank(mixed, frame("filling", 65, 13, 20, 25), "bot 1");
  recordTank(mixed, frame("held", 99, 27, 20, 2), "bot 2");
  recordTank(mixed, frame("filling", 66, 14, 20, 25), "bot 1");
  recordTank(mixed, frame("held", 99, 28, 20, 1), "bot 1");
  assert.deepEqual(mixed.tankErrors, []);
  assert.deepEqual(mixed.tanks.get(`bot 1|${visit}`).trail, ["filling", "held"]);
  const pooled = newOrderLedger();
  for (const f of [frame("filling", 65, 13, 20, 25), frame("held", 99, 27, 20, 2), frame("filling", 66, 14, 20, 25)]) recordTank(pooled, f);
  assert.deepEqual(pooled.tankErrors.map((e) => e.why), ["the tank moved back"], "pooled into one source, the same frames read as a regression");

  const older = newOrderLedger();
  recordTank(older, { missionVisit: visit, fuel: 99, waitingOn: [{}] });
  assert.equal(older.tanks.size, 0, "a pre-#98 frame without `tank` is not judged");
});
