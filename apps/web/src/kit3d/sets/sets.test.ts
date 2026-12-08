import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { ACT_LEDGE, CLOUD_LEDGE, flightAt, flightTo, onCloudTop } from "../../components/lobby/layout";
import { DECK_TOP, onDeck, POST_FOOTPRINTS } from "../Island";
import { footprintRadius } from "../props";
import { MAX_RIGID_BODIES } from "../toon";
import { act2Frozen, act2Reveal } from "../../acts/receipts/testFixtures";
import { AutoRun, ARRIVE_DIST, MIN_SPOT_GAP, planScatter, SLOT_GAP, slotAround, toRn, type XZ } from "./choreo";
import { CueTracker, completedLines, LOBBY_CUE, STAGE_SET_IDS, stageCueFor, type DestKey } from "./cue";
import { markerPlan } from "./pads";
import { BEAM_HALF, BEAM_PIVOT, clearOf, newClock, PAN_DISH, panColliders, panPivot, SET_DEFS, setFootprints, SHUTTER, type PoseOpts } from "./defs";
import { CLOUD_CONTACT_VY, FIN_Z0, FIN_Z1, hasLandedOnCloud, LIFT_DELAY, PEEL_AT, PEEL_RELEASE_EARLY, PEEL_VY, peelLaunch, ridingRocket, ROCKET, rocketClimbSpeed, rocketLift, rocketSolid } from "./rocket";

const choices = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label: `Choice ${i}` }));

function show(over: Record<string, unknown>): ShowStateSnapshot {
  return { version: 1, scores: {}, ...over } as unknown as ShowStateSnapshot;
}

const openReceipts = (n = 3, allowText = false) =>
  show({ phase: "act1_receipts", step: "vote", prompt: { roundId: "r1", kind: "multiple_choice", title: "?", choices: choices(n), allowText } });

/** DER-78: an Act 5 Goal Count Guess reveal: Rose crushed 9 of 24 (bracket B), three bets on B and one on A. */
const goalReveal = () =>
  show({
    phase: "act5_wrapped_bingo",
    step: "goal_guess_reveal",
    prompt: {
      roundId: "r1-a5-0",
      kind: "goal_guess",
      title: "How many 2026 goals did Rose crush?",
      choices: ["0–6 goals", "7–12 goals", "13–18 goals", "19–24 goals"].map((label, i) => ({ id: `c${i}`, label })),
      allowText: false,
    },
    revealData: {
      correctChoiceId: "c1",
      actualValue: 9,
      tally: [
        { choiceId: "c0", count: 1 },
        { choiceId: "c1", count: 3 },
        { choiceId: "c2", count: 0 },
        { choiceId: "c3", count: 0 },
      ],
      customAnswers: [],
      textAnswers: [],
      seatPicks: { a: { kind: "choice", choiceId: "c1" }, b: { kind: "choice", choiceId: "c0" } },
    },
  });

const revealReceipts = (picks: Record<string, unknown>, n = 3) =>
  show({
    phase: "act1_receipts",
    step: "reveal",
    prompt: { roundId: "r1", kind: "multiple_choice", title: "?", choices: choices(n), allowText: false },
    revealData: {
      correctChoiceId: "c1",
      tally: [
        { choiceId: "c0", count: 1 },
        { choiceId: "c1", count: 2 },
        { choiceId: "c2", count: 0 },
      ],
      customAnswers: [],
      textAnswers: [],
      seatPicks: picks,
    },
  });

describe("D-22 stage cue (the TV → 3D contract)", () => {
  it("has a set for every show phase, lobby included", () => {
    expect(new Set(STAGE_SET_IDS).size).toBe(7);
    for (const id of STAGE_SET_IDS) expect(SET_DEFS[id].id).toBe(id);
    expect(stageCueFor(null)).toBe(LOBBY_CUE);
  });

  it("an open round shows lettered markers in phone order and never seat picks (spoiler-safe)", () => {
    const cue = stageCueFor(openReceipts(4, true));
    expect(cue.set).toBe("act1_receipts");
    expect(cue.markers.map((m) => m.label)).toEqual(["A", "B", "C", "D", "✎"]);
    expect(cue.markers.map((m) => m.key)).toEqual(["choice:c0", "choice:c1", "choice:c2", "choice:c3", "text"]);
    expect(cue.reveal).toBeNull();
  });

  it("a reveal maps every seat pick to its marker, with vote shares and the correct answer", () => {
    const cue = stageCueFor(
      revealReceipts({ ana: { kind: "choice", choiceId: "c1" }, ben: { kind: "choice", choiceId: "c1" }, cy: { kind: "choice", choiceId: "c0" }, dee: { kind: "text", text: "lol" } }),
    );
    expect(cue.reveal?.picks).toEqual({ ana: "choice:c1", ben: "choice:c1", cy: "choice:c0", dee: "text" });
    expect(cue.reveal?.share["choice:c1"]).toBeCloseTo(2 / 3);
    expect(cue.reveal?.correct).toEqual(["choice:c1"]);
    expect(cue.reveal?.key).toBe("act1_receipts:r1");
  });

  it("Goal Count Guess rounds lay their four brackets on the A–D rugs; picks, shares and the winning bracket map from the reveal (DER-78)", () => {
    const cue = stageCueFor(goalReveal());
    expect(cue.markers.map((m) => m.label)).toEqual(["A", "B", "C", "D"]);
    expect(cue.markers.map((m) => m.key)).toEqual(["choice:c0", "choice:c1", "choice:c2", "choice:c3"]);
    expect(cue.reveal?.picks).toEqual({ a: "choice:c1", b: "choice:c0" });
    expect(cue.reveal?.share["choice:c1"]).toBeCloseTo(0.75);
    expect(cue.reveal?.correct).toEqual(["choice:c1"]);
    expect(cue.reveal?.key).toBe("act5_wrapped_bingo:r1-a5-0");
  });

  it("finds completed bingo lines (free space counts)", () => {
    const cells = Array.from({ length: 25 }, () => 0);
    [0, 1, 2, 3, 4].forEach((i) => (cells[i] = 1));
    cells[12] = 3;
    expect(completedLines(cells)).toEqual([[0, 1, 2, 3, 4]]);
  });
});

const minPairwise = (spots: readonly XZ[]) => {
  let min = Infinity;
  for (let i = 0; i < spots.length; i++)
    for (let j = i + 1; j < spots.length; j++) min = Math.min(min, Math.hypot(spots[i]![0] - spots[j]![0], spots[i]![1] - spots[j]![1]));
  return min;
};

const act4 = (launched: boolean, version: number) =>
  show({
    phase: "act4_save_2026",
    step: launched ? "launched" : "stage2_vault_launch",
    version,
    coopState: { power: 100, stability: 100, vaultCharge: 10, vaultTarget: 10, vaultCharged: true, launched },
  });

describe("D-22 cue tracking: live vs settled", () => {
  it("a TV that missed the open round (lobby → disconnect → reconnect into the reveal) settles; open(r1) → reveal(r1) plays live", () => {
    const reveal = stageCueFor(revealReceipts({ a: { kind: "choice", choiceId: "c0" } }));
    const missed = new CueTracker();
    missed.observe(LOBBY_CUE);
    expect(missed.observe(reveal)).toEqual([
      { key: "set:act1_receipts", mode: "live" },
      { key: "reveal:act1_receipts:r1", mode: "settled" },
    ]);
    const watched = new CueTracker();
    watched.observe(LOBBY_CUE);
    watched.observe(stageCueFor(openReceipts()));
    expect(watched.observe(reveal)).toEqual([{ key: "reveal:act1_receipts:r1", mode: "live" }]);
  });

  it("a reveal straight after a DIFFERENT open round (missed r1's open) settles", () => {
    const t = new CueTracker();
    t.observe(stageCueFor(show({ phase: "act1_receipts", step: "vote", prompt: { roundId: "r0", kind: "multiple_choice", title: "?", choices: choices(3), allowText: false } })));
    expect(t.observe(stageCueFor(revealReceipts({ a: { kind: "choice", choiceId: "c0" } })))).toEqual([{ key: "reveal:act1_receipts:r1", mode: "settled" }]);
  });

  it("Act 4 → lobby → Act 4 plays two full live liftoffs", () => {
    const t = new CueTracker();
    t.observe(LOBBY_CUE);
    t.observe(stageCueFor(act4(false, 2)));
    expect(t.observe(stageCueFor(act4(true, 3)))).toEqual([{ key: "launch:act4", mode: "live" }]);
    expect(t.observe(stageCueFor(act4(true, 4)))).toEqual([]);
    t.observe(LOBBY_CUE);
    t.observe(stageCueFor(act4(false, 6)));
    expect(t.observe(stageCueFor(act4(true, 7)))).toEqual([{ key: "launch:act4", mode: "live" }]);
  });

  it("a TV joining after the launch (or straight from the lobby into a launched act) shows the rocket gone", () => {
    const late = new CueTracker();
    expect(late.observe(stageCueFor(act4(true, 3)))).toContainEqual({ key: "launch:act4", mode: "settled" });
    const jumped = new CueTracker();
    jumped.observe(LOBBY_CUE);
    expect(jumped.observe(stageCueFor(act4(true, 3)))).toContainEqual({ key: "launch:act4", mode: "settled" });
  });
});

describe("D-22 Act 2 freeze follows the real clip", () => {
  const clip = { mediaId: "v", kind: "video" as const, url: "/v", freezeAtSec: 5 };

  it("a video lead-in keeps the reel and bulbs alive until the clip really pauses, then freezes, then unfreezes on the reveal", () => {
    const frozenStep = act2Frozen({ media: clip });
    expect(stageCueFor(frozenStep).frozen).toBe(false);
    expect(stageCueFor(frozenStep, { roundId: "a2-0", paused: false }).frozen).toBe(false);
    // A stale pause from another round doesn't count.
    expect(stageCueFor(frozenStep, { roundId: "a2-other", paused: true }).frozen).toBe(false);
    expect(stageCueFor(frozenStep, { roundId: "a2-0", paused: true }).frozen).toBe(true);
    expect(stageCueFor(act2Reveal({ media: clip }), { roundId: "a2-0", paused: true }).frozen).toBe(false);
  });

  it("stills, imaginary tapes and 0s freezes freeze at once", () => {
    expect(stageCueFor(act2Frozen({ media: { mediaId: "p", kind: "photo", url: "/p" } })).frozen).toBe(true);
    expect(stageCueFor(act2Frozen({ media: undefined })).frozen).toBe(true);
    expect(stageCueFor(act2Frozen({ media: { ...clip, freezeAtSec: 0 } })).frozen).toBe(true);
  });
});

describe("D-22 reveal scatter", () => {
  const centers = markerPlan(stageCueFor(openReceipts(3, true)).markers, [-3.7, 4.6]).centers;

  it("pads read like a page in phone-letter order (A B on top, C D below); the write-in sits at its spot", () => {
    const c = markerPlan(stageCueFor(openReceipts(4)).markers, [0, 0]).centers;
    const [a, b, cc, d] = ["choice:c0", "choice:c1", "choice:c2", "choice:c3"].map((k) => toRn(...c[k as "text"]!));
    expect(a![0]).toBeLessThan(b![0]);
    expect(cc![0]).toBeLessThan(d![0]);
    expect(a![1]).toBeLessThan(cc![1]);
    expect(b![1]).toBeLessThan(d![1]);
    expect(centers.text).toEqual([-3.7, 4.6]);
  });

  it("sends every answering seat to a distinct landing spot around its own marker; abstainers stay put", () => {
    const picks: Record<string, "choice:c0" | "choice:c1" | "text"> = {};
    for (let i = 0; i < 28; i++) picks[`seat${String(i).padStart(2, "0")}`] = i < 20 ? "choice:c1" : i < 26 ? "choice:c0" : "text";
    const plan = planScatter({ picks }, centers);
    expect(plan).toHaveLength(28);
    expect(plan.map((t) => t.seat)).toEqual(Object.keys(picks).sort());
    for (const t of plan) {
      const c = centers[t.dest]!;
      // Rings of 6, 12, 18 around the marker.
      expect(Math.hypot(t.at[0] - c[0], t.at[1] - c[1])).toBeLessThanOrEqual(SLOT_GAP * 3 + 1e-6);
    }
    for (let i = 0; i < plan.length; i++) {
      for (let j = i + 1; j < plan.length; j++) {
        if (plan[i]!.dest !== plan[j]!.dest) continue;
        expect(Math.hypot(plan[i]!.at[0] - plan[j]!.at[0], plan[i]!.at[1] - plan[j]!.at[1])).toBeGreaterThan(0.84);
      }
    }
    expect(planScatter({ picks: { solo: "choice:c9" as "text" } }, centers)).toEqual([]);
  });

  it("18 votes on A + 1 on B: every spot (across markers) is at least 0.90 apart, on open deck", () => {
    for (const id of STAGE_SET_IDS.filter((s) => SET_DEFS[s].build)) {
      const def = SET_DEFS[id];
      const fp = setFootprints(def, def.build!());
      const open = (x: number, z: number) => onDeck(x, z, 0.7) && clearOf(fp, x, z, 0.42);
      for (const n of [2, 3, 4]) {
        const p = markerPlan(stageCueFor(openReceipts(n)).markers, def.textSpot);
        const picks: Record<string, DestKey> = {};
        for (let i = 0; i < 18; i++) picks[`a${String(i).padStart(2, "0")}`] = "choice:c0";
        picks.b = "choice:c1";
        const plan = planScatter({ picks }, p.centers, open, p.slots);
        expect(plan).toHaveLength(19);
        expect(minPairwise(plan.map((t) => t.at))).toBeGreaterThanOrEqual(MIN_SPOT_GAP);
        expect(MIN_SPOT_GAP).toBeGreaterThanOrEqual(0.9);
        for (const t of plan) expect(open(t.at[0], t.at[1])).toBe(true);
      }
    }
  });

  it("28 seats split across every marker and the write-in MacBook never overlap", () => {
    const c = markerPlan(stageCueFor(openReceipts(4, true)).markers, SET_DEFS.act1_receipts.textSpot).centers;
    const keys: DestKey[] = ["choice:c0", "choice:c1", "choice:c2", "choice:c3", "text"];
    const picks: Record<string, DestKey> = {};
    for (let i = 0; i < 28; i++) picks[`s${String(i).padStart(2, "0")}`] = keys[i % 3 === 0 ? 1 : i % keys.length]!;
    const plan = planScatter({ picks }, c);
    expect(minPairwise(plan.map((t) => t.at))).toBeGreaterThanOrEqual(0.9);
  });

  it("is deterministic, so a reloaded TV settles everyone exactly where a live one ran them", () => {
    const picks = { b: "choice:c0" as const, a: "choice:c0" as const, c: "choice:c2" as const };
    expect(planScatter({ picks }, centers)).toEqual(planScatter({ picks: { c: "choice:c2", a: "choice:c0", b: "choice:c0" } }, centers));
  });

  it("first ring lands toward the camera (never behind the marker)", () => {
    const c: XZ = [0, 0];
    const [, n] = toRn(...slotAround(c, 1));
    expect(n).toBeGreaterThan(0.5);
  });

  it("plays each reveal live once; a TV that joins (or reloads) into a revealed round renders it settled", () => {
    const live = new CueTracker();
    expect(live.observe(stageCueFor(openReceipts()))).toEqual([{ key: "set:act1_receipts", mode: "settled" }]);
    const reveal = stageCueFor(revealReceipts({ a: { kind: "choice", choiceId: "c0" } }));
    expect(live.observe(reveal)).toEqual([{ key: "reveal:act1_receipts:r1", mode: "live" }]);
    expect(live.observe(reveal)).toEqual([]);
    const late = new CueTracker();
    expect(late.observe(reveal)).toEqual([
      { key: "set:act1_receipts", mode: "settled" },
      { key: "reveal:act1_receipts:r1", mode: "settled" },
    ]);
  });

  it("auto-runs to the spot, and any manual move / jump (stop) takes over immediately", () => {
    const run = new AutoRun();
    run.start([5, 0], 0);
    const first = run.step([0, 0], 16)!;
    expect(first.x).toBeCloseTo(1);
    expect(first.z).toBeCloseTo(0);
    run.stop();
    expect(run.active).toBe(false);
    expect(run.step([0, 0], 32)).toBeNull();
    run.start([1, 0], 100);
    expect(run.step([1 - ARRIVE_DIST / 2, 0], 120)).toBeNull();
    expect(run.active).toBe(false);
    run.start([9, 0], 0, 1000);
    expect(run.step([0, 0], 1001)).toBeNull();
  });

  it("hops when it stops making progress", () => {
    const run = new AutoRun();
    run.start([5, 0], 0);
    expect(run.step([0, 0], 10)!.stuck).toBe(false);
    expect(run.step([0, 0], 800)!.stuck).toBe(true);
  });
});

describe("D-22 act sets", () => {
  for (const id of STAGE_SET_IDS) {
    const def = SET_DEFS[id];
    const build = def.build?.() ?? null;
    const fp = setFootprints(def, build);

    it(`${id}: toys and rig fit one rigid draw call each`, () => {
      expect(def.toys.props.length).toBe(def.toys.art.length);
      expect(def.toys.props.length).toBeLessThanOrEqual(MAX_RIGID_BODIES);
      expect(def.rig?.bodies.length ?? 0).toBeLessThanOrEqual(MAX_RIGID_BODIES);
    });

    if (!build) continue;

    // Act 4 (co-op steps) and the finale (podium) host no answer rounds, so they lay no rugs (#96).
    if (id !== "act4_save_2026" && id !== "finale_awards")
    it(`${id}: every pad centre and the write-in spot are open deck, and 28 seats on one pad all find open spots`, () => {
      const open = (x: number, z: number) => onDeck(x, z, 0.7) && clearOf(fp, x, z, 0.3);
      for (const count of [2, 3, 4]) {
        const p = markerPlan(stageCueFor(openReceipts(count)).markers, def.textSpot);
        for (const [key, c] of Object.entries(p.centers) as Array<[DestKey, XZ]>) {
          expect(open(c[0], c[1])).toBe(true);
          const picks: Record<string, DestKey> = {};
          for (let i = 0; i < 28; i++) picks[`s${String(i).padStart(2, "0")}`] = key as DestKey;
          const plan = planScatter({ picks }, p.centers, open, p.slots);
          expect(plan).toHaveLength(28);
          for (const t of plan) expect(open(t.at[0], t.at[1])).toBe(true);
        }
      }
      expect(clearOf(fp, def.textSpot[0], def.textSpot[1], 0.3)).toBe(true);
      expect(onDeck(def.textSpot[0], def.textSpot[1], 0.4)).toBe(true);
    });

    it(`${id}: furniture stays on the deck, back and left (the right ~45% belongs to the act card)`, () => {
      for (const [x, z, hx, hz] of build.footprints) {
        if (id === "finale_awards" && x > 6) continue; // the tripod rides the cloud
        expect(onDeck(x, z, -Math.max(hx, hz))).toBe(true);
        // Screen-right coordinate of the footprint's centre: left of the act card's edge.
        expect(toRn(x, z)[0]).toBeLessThan(4.5);
      }
    });

    it(`${id}: toys start on open deck`, () => {
      for (const p of def.toys.props) {
        expect(onDeck(p.at[0], p.at[1], footprintRadius(p.collider))).toBe(true);
        expect(clearOf(fp, p.at[0], p.at[1], 0.2)).toBe(true);
      }
    });
  }

  it("acts use the front-right foreground cloud (clear of the act card), the lobby keeps its slab-side one", () => {
    expect(SET_DEFS.lobby.ledge).toBe(CLOUD_LEDGE);
    for (const id of STAGE_SET_IDS.filter((s) => s !== "lobby")) {
      expect(SET_DEFS[id].ledge).toBe(ACT_LEDGE);
      expect(SET_DEFS[id].pad).toBe(false);
    }
    expect(toRn(ACT_LEDGE.x, ACT_LEDGE.z)[0]).toBeLessThan(4.5);
    expect(POST_FOOTPRINTS.length).toBe(3);
  });
});

describe("D-22 Act 4 rocket", () => {
  it("rumbles on the pad, then climbs ever faster", () => {
    expect(rocketLift(0)).toBe(0);
    expect(rocketLift(LIFT_DELAY)).toBe(0);
    let last = 0;
    for (let t = LIFT_DELAY + 0.1; t < 4; t += 0.1) {
      const y = rocketLift(t);
      expect(y).toBeGreaterThan(last);
      last = y;
    }
  });

  it("boards a chibi on the near fin, never one on the upper gantry step in front of its tip", () => {
    const finMid = (FIN_Z0 + FIN_Z1) / 2;
    expect(FIN_Z1).toBeCloseTo(-0.23);
    expect(ridingRocket({ x: ROCKET.x, y: ROCKET.finTop, z: finMid })).toBe(true);
    expect(ridingRocket({ x: ROCKET.x + 0.3, y: ROCKET.finTop + 0.05, z: FIN_Z1 - 0.05 })).toBe(true);
    // The upper gantry step: x = -4.6, z = 0.24, top at DECK_TOP + 1.2 (the fin ends at z = -0.23).
    const gantryY = DECK_TOP + 1.2;
    expect(ridingRocket({ x: -4.6, y: gantryY, z: 0.24 })).toBe(false);
    expect(ridingRocket({ x: -4.6, y: gantryY, z: 0.0 })).toBe(false);
    // Even mid-hop over the step, out past the fin tip.
    expect(ridingRocket({ x: -4.6, y: ROCKET.finTop + 0.2, z: 0.24 })).toBe(false);
  });

  it("counts fin riders, not chibis on the deck beside it", () => {
    expect(ridingRocket({ x: ROCKET.x, y: ROCKET.finTop, z: ROCKET.z + ROCKET.radius + 0.5 })).toBe(true);
    expect(ridingRocket({ x: ROCKET.x, y: DECK_TOP, z: ROCKET.z + ROCKET.radius + 0.5 })).toBe(false);
    expect(ridingRocket({ x: ROCKET.x + 4, y: ROCKET.finTop, z: ROCKET.z })).toBe(false);
  });

  it("peels every rider off safely onto the foreground cloud's crown", () => {
    const y = ROCKET.finTop + rocketLift(PEEL_AT);
    for (let i = 0; i < 4; i++) {
      for (const dx of [-0.3, 0, 0.3]) {
        const from = new THREE.Vector3(ROCKET.x + dx, y, ROCKET.z + ROCKET.radius + 0.5);
        const hop = peelLaunch(from, ACT_LEDGE, i);
        const hit = flightTo(from, hop.v, ACT_LEDGE.top)!;
        expect(hit).not.toBeNull();
        expect(onCloudTop({ x: hit.at.x, y: ACT_LEDGE.top, z: hit.at.z }, ACT_LEDGE)).toBe(true);
        expect(hop.flightMs).toBeGreaterThan(300);
        expect(hop.flightMs).toBeLessThan(3000);
        // The scene flies the hop on this arc and lets go a frame or two early: just above the crown, over the
        // cloud, falling onto it (the same integration as the solve, so it ends where the solve said).
        const release = flightAt(from, hop.v, hop.flightMs / 1000 - PEEL_RELEASE_EARLY);
        expect(release.at.y).toBeGreaterThan(ACT_LEDGE.top);
        expect(release.at.y).toBeLessThan(ACT_LEDGE.top + 1);
        expect(release.vel.y).toBeLessThan(0);
        expect(onCloudTop({ x: release.at.x, y: ACT_LEDGE.top, z: release.at.z }, ACT_LEDGE)).toBe(true);
        expect(flightAt(from, hop.v, 0).at.distanceTo(from)).toBe(0);
      }
    }
  });

  it("is solid only on its pad, so the faster-climbing fin can't ram a peeled rider out of its hop", () => {
    expect(rocketSolid(rocketLift(0))).toBe(true);
    expect(rocketSolid(rocketLift(LIFT_DELAY))).toBe(true);
    // At the peel the fin climbs faster than the hop's upward kick: a solid fin would catch the rider from below.
    expect(rocketClimbSpeed(PEEL_AT)).toBeGreaterThan(PEEL_VY);
    expect(rocketSolid(rocketLift(PEEL_AT))).toBe(false);
    expect(rocketSolid(rocketLift(LIFT_DELAY + 0.05))).toBe(false);
  });
});

describe("D-22 Act 5 scale pans", () => {
  const rig = SET_DEFS.act5_wrapped_bingo.rig!;
  const overReveal = stageCueFor(goalReveal());

  it("both pans have colliders that track the dishes the rig draws (they ride the beam tips: tilt, sway and landing rock)", () => {
    const clock = newClock();
    for (const [cue, wall, hits] of [
      [LOBBY_CUE, 0.3, [-1e9, -1e9]],
      [overReveal, 2.0, [-1e9, -1e9]],
      [overReveal, 3.1, [3.0, 2.9]],
    ] as const) {
      clock.wall = wall;
      clock.revealAt = cue === overReveal ? 0 : null;
      clock.panHitAt = [hits[0], hits[1]];
      const poses = new Map<number, PoseOpts>();
      rig.pose({ clock, cue: { ...cue, set: "act5_wrapped_bingo" }, set: (i, o = {}) => poses.set(i, o) });
      const cols = panColliders(clock, { ...cue, set: "act5_wrapped_bingo" });
      expect(cols.map((c) => c.side)).toEqual([-1, 1]);
      cols.forEach((c, k) => {
        const pv = panPivot(c.side);
        const { dx, dy, dz } = poses.get(1 + k)!;
        expect(c.at[0]).toBeCloseTo(pv[0] + dx!);
        expect(c.at[1]).toBeCloseTo(pv[1] - PAN_DISH.drop + dy!);
        expect(c.at[2]).toBeCloseTo(pv[2] + dz!);
        expect(c.r).toBe(PAN_DISH.r);
      });
    }
  });

  it("each pan hangs from its own beam tip at every tilt: the chains' hook rides the tip the beam turns to (#96)", () => {
    const clock = newClock();
    const lastBracket = { ...overReveal, reveal: { ...overReveal.reveal!, correct: ["choice:c3" as DestKey] } };
    const tips: Record<string, [number, number]> = {};
    for (const [name, cue, wall, hits] of [
      ["idle", LOBBY_CUE, 0.3, [-1e9, -1e9]],
      ["over", overReveal, 2.0, [-1e9, -1e9]],
      ["under", lastBracket, 2.0, [-1e9, -1e9]],
      ["landing", overReveal, 3.1, [3.0, 2.9]],
    ] as const) {
      clock.wall = wall;
      clock.revealAt = cue === LOBBY_CUE ? null : 0;
      clock.panHitAt = [hits[0], hits[1]];
      const poses = new Map<number, PoseOpts>();
      rig.pose({ clock, cue: { ...cue, set: "act5_wrapped_bingo" }, set: (i, o = {}) => poses.set(i, { ...o, q: o.q?.clone() }) });
      const q = poses.get(0)!.q!;
      const y: number[] = [];
      for (const side of [-1, 1] as const) {
        const pv = panPivot(side);
        // The pan's pivot sits on the resting beam's tip, BEAM_HALF out along the beam.
        expect(Math.hypot(pv[0] - BEAM_PIVOT[0], pv[1] - BEAM_PIVOT[1], pv[2] - BEAM_PIVOT[2])).toBeCloseTo(BEAM_HALF, 9);
        const tip = new THREE.Vector3(pv[0] - BEAM_PIVOT[0], pv[1] - BEAM_PIVOT[1], pv[2] - BEAM_PIVOT[2]).applyQuaternion(q).add(new THREE.Vector3(...BEAM_PIVOT));
        const o = poses.get(side < 0 ? 1 : 2)!;
        // The pan only translates (it hangs plumb), so its chains' hook at the pivot is pivot + offset.
        expect(o.q).toBeUndefined();
        const hook = new THREE.Vector3(pv[0] + (o.dx ?? 0), pv[1] + (o.dy ?? 0), pv[2] + (o.dz ?? 0));
        expect(hook.distanceTo(tip), `${name} side ${side}`).toBeLessThan(1e-9);
        y.push(tip.y);
      }
      tips[name] = [y[0]!, y[1]!];
    }
    // DER-78: no Over / Under side to lean toward any more, so whichever bracket wins the beam only sways gently.
    for (const name of ["idle", "over", "under"]) expect(Math.abs(tips[name]![1] - tips[name]![0]), name).toBeLessThan(0.3);
    expect(tips.over).toEqual(tips.under);
  });

  it("a Goal Count Guess reveal leaves the pans near level (DER-78: the old OVER lean is gone); a landing dips a pan", () => {
    const clock = newClock();
    clock.wall = 2;
    clock.revealAt = 0;
    const [left, right] = panColliders(clock, overReveal);
    expect(Math.abs(right!.at[1] - left!.at[1])).toBeLessThan(0.3);
    const still = panColliders(clock, LOBBY_CUE)[0]!.at[1];
    clock.panHitAt = [clock.wall - 0.02, -1e9];
    expect(panColliders(clock, LOBBY_CUE)[0]!.at[1]).toBeLessThan(still - 0.1);
  });
});

describe("D-22 Finale cloud props", () => {
  it("the shutter pad and tripod stand clear above the cloud crown, with a walkable button top", () => {
    const build = SET_DEFS.finale_awards.build!();
    expect(SHUTTER.base).toBeGreaterThanOrEqual(ACT_LEDGE.top + 0.24);
    expect(SHUTTER.top).toBeGreaterThan(SHUTTER.base);
    const pad = build.colliders.find(([x, , z]) => Math.hypot(x - SHUTTER.x, z - SHUTTER.z) < 1e-6)!;
    expect(pad).toBeDefined();
    expect(pad[1] + pad[4]).toBeCloseTo(SHUTTER.top);
    // Every tripod / shutter piece's lowest vertex sits on or above the crown clearance.
    const cloud = [...build.outlined, ...build.plain].filter((g) => {
      g.computeBoundingBox();
      const b = g.boundingBox!;
      return (b.min.x + b.max.x) / 2 > ACT_LEDGE.x - ACT_LEDGE.hx;
    });
    expect(cloud.length).toBeGreaterThan(6);
    for (const g of cloud) expect(g.boundingBox!.min.y).toBeGreaterThanOrEqual(ACT_LEDGE.top + 0.24 - 0.05);
  });
});

describe("Act 4 rider landing needs real cloud contact", () => {
  const crown = { x: ACT_LEDGE.x, y: ACT_LEDGE.top, z: ACT_LEDGE.z };

  it("a rider falling through the cloud's height band at free-fall speed has not landed", () => {
    expect(hasLandedOnCloud(crown, { y: -5.5 }, ACT_LEDGE, true)).toBe(false);
    expect(hasLandedOnCloud({ ...crown, y: ACT_LEDGE.top + 0.2 }, { y: -9 }, ACT_LEDGE, true)).toBe(false);
  });

  it("a rider resting on or bouncing off the crown has landed", () => {
    expect(hasLandedOnCloud(crown, { y: 0 }, ACT_LEDGE, true)).toBe(true);
    expect(hasLandedOnCloud(crown, { y: -0.5 }, ACT_LEDGE, true)).toBe(true);
    expect(hasLandedOnCloud({ ...crown, y: ACT_LEDGE.top + 0.1 }, { y: 2.4 }, ACT_LEDGE, true)).toBe(true);
    expect(hasLandedOnCloud(crown, { y: CLOUD_CONTACT_VY }, ACT_LEDGE, true)).toBe(true);
  });

  it("a rider still held on the peel arc, or off the cloud, has not landed", () => {
    expect(hasLandedOnCloud(crown, { y: 0 }, ACT_LEDGE, false)).toBe(false);
    expect(hasLandedOnCloud({ ...crown, y: ACT_LEDGE.top - 0.6 }, { y: 0 }, ACT_LEDGE, true)).toBe(false);
    expect(hasLandedOnCloud({ ...crown, x: ACT_LEDGE.x + ACT_LEDGE.hx + 1 }, { y: 0 }, ACT_LEDGE, true)).toBe(false);
  });
});

describe("D-28 uncrowded Act 3 side table", () => {
  it("the laptop and the mug both sit on the tabletop with clear wood between them (no lumpia stacked on the laptop)", async () => {
    const { ACT3_TABLE, ACT3_TABLE_DEPTH, ACT3_LAPTOP_Z, ACT3_MUG_Z } = await import("./defs");
    const { MUG_REACH } = await import("./kit");
    const [z0, z1] = [ACT3_TABLE[1] - ACT3_TABLE_DEPTH / 2, ACT3_TABLE[1] + ACT3_TABLE_DEPTH / 2];
    // The open MacBook faces +x, so its 0.9-long side runs along z.
    const laptop = [ACT3_LAPTOP_Z - 0.45, ACT3_LAPTOP_Z + 0.45];
    const mugZ = [ACT3_MUG_Z - MUG_REACH, ACT3_MUG_Z + MUG_REACH];
    expect(laptop[0]!).toBeGreaterThanOrEqual(z0);
    expect(mugZ[1]!).toBeLessThanOrEqual(z1);
    expect(mugZ[0]! - laptop[1]!).toBeGreaterThanOrEqual(0.3);
    const src = (await import("./defs?raw" as string)) as { default: string };
    // CRLF-tolerant: Windows checkouts (core.autocrlf) end lines with \r\n.
    const act3 = /function buildAct3[\s\S]*?\r?\n}\r?\n/.exec(src.default)?.[0] ?? "";
    expect(act3).toContain("macbook(");
    expect(act3).not.toContain("lumpia(");
  });
});

describe("D-28 Act 3 mug: no coplanar (z-fighting) faces", () => {
  it("every flat face of the mug (up- or down-facing) sits at its own height, strictly apart from every other", async () => {
    const { mug } = await import("./kit");
    const b = { outlined: [], plain: [], crisp: [], colliders: [], footprints: [] } as unknown as import("./kit").SetBuild;
    mug(b, 0, 0, 0);
    /** Every flat (horizontal) face plane: its height, which way it faces, and which drawn piece owns it. */
    const planes: { y: number; up: boolean; piece: number }[] = [];
    const [a, c, d] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    // Drawn pieces only (ink hulls are inverted shells, never coplanar caps).
    [...b.outlined, ...b.plain].forEach((g, piece) => {
      const geo = g.index ? g.toNonIndexed() : g;
      const pos = geo.getAttribute("position");
      for (let i = 0; i < pos.count; i += 3) {
        a.fromBufferAttribute(pos, i);
        c.fromBufferAttribute(pos, i + 1);
        d.fromBufferAttribute(pos, i + 2);
        if (Math.abs(a.y - c.y) > 1e-6 || Math.abs(a.y - d.y) > 1e-6) continue;
        const up = new THREE.Vector3().subVectors(c, a).cross(new THREE.Vector3().subVectors(d, a)).y > 0;
        if (!planes.some((q) => q.piece === piece && q.up === up && Math.abs(q.y - a.y) < 1e-6)) planes.push({ y: a.y, up, piece });
      }
    });
    // Coaster top + bottom, mug top + bottom, coffee top + bottom.
    expect(planes).toHaveLength(6);
    for (const p of planes)
      for (const q of planes) {
        if (p.piece === q.piece) continue;
        // Same-facing OR back-to-back (opposite-normal) planes alike: at least 1 mm apart.
        expect(Math.abs(p.y - q.y), `piece ${p.piece} (${p.up ? "up" : "down"}) and piece ${q.piece} (${q.up ? "up" : "down"}) share y = ${p.y.toFixed(4)}`).toBeGreaterThan(0.001);
      }
    const at = (up: boolean, y: number) => planes.some((p) => p.up === up && Math.abs(p.y - y) < 1e-6);
    // Coaster top 0.03 under the mug's base 0.032; the mug's rim cap 0.27 under the coffee's bottom 0.272, top 0.28.
    expect([at(true, 0.03), at(false, 0.032), at(true, 0.27), at(false, 0.272), at(true, 0.28)]).toEqual([true, true, true, true, true]);
    expect(Math.max(...planes.map((p) => p.y))).toBeCloseTo(0.28, 6);
  });
});
