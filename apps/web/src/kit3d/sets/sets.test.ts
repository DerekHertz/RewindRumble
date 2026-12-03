import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { ACT_LEDGE, CLOUD_LEDGE, flightTo, onCloudTop } from "../../components/lobby/layout";
import { DECK_TOP, onDeck, POST_FOOTPRINTS } from "../Island";
import { footprintRadius } from "../props";
import { MAX_RIGID_BODIES } from "../toon";
import { AutoRun, ARRIVE_DIST, markerCenters, planScatter, rowCenters, SLOT_GAP, slotAround, toRn, type XZ } from "./choreo";
import { CueTracker, completedLines, LOBBY_CUE, STAGE_SET_IDS, stageCueFor } from "./cue";
import { clearOf, ROW, SET_DEFS, setFootprints } from "./defs";
import { LIFT_DELAY, PEEL_AT, peelLaunch, ridingRocket, ROCKET, rocketLift } from "./rocket";

const choices = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label: `Choice ${i}` }));

function show(over: Record<string, unknown>): ShowStateSnapshot {
  return { version: 1, scores: {}, ...over } as unknown as ShowStateSnapshot;
}

const openReceipts = (n = 3, allowText = false) =>
  show({ phase: "act1_receipts", step: "vote", prompt: { roundId: "r1", kind: "multiple_choice", title: "?", choices: choices(n), allowText } });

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

  it("Over/Under rounds put UNDER left and OVER right; sides map from the picks", () => {
    const cue = stageCueFor(
      show({
        phase: "act5_wrapped_bingo",
        step: "over_under_reveal",
        prompt: { roundId: "ou1", kind: "over_under", title: "?", choices: [], allowText: false, line: 4.5 },
        revealData: { correctSide: "over", tally: [], sideTally: { over: 3, under: 1 }, customAnswers: [], textAnswers: [], seatPicks: { a: { kind: "over_under", side: "under" } } },
      }),
    );
    expect(cue.markers.map((m) => m.label)).toEqual(["UNDER", "OVER"]);
    expect(cue.reveal?.picks).toEqual({ a: "side:under" });
    expect(cue.reveal?.share["side:over"]).toBeCloseTo(0.75);
    expect(cue.reveal?.correct).toEqual(["side:over"]);
  });

  it("finds completed bingo lines (free space counts)", () => {
    const cells = Array.from({ length: 25 }, () => 0);
    [0, 1, 2, 3, 4].forEach((i) => (cells[i] = 1));
    cells[12] = 3;
    expect(completedLines(cells)).toEqual([[0, 1, 2, 3, 4]]);
  });
});

describe("D-22 reveal scatter", () => {
  const centers = markerCenters(stageCueFor(openReceipts(3, true)).markers, { row: ROW, textSpot: [-3.7, 4.6] });

  it("markers run left → right across the TV in phone-letter order", () => {
    const r = ["choice:c0", "choice:c1", "choice:c2"].map((k) => toRn(...centers[k as "text"]!)[0]);
    expect(r[0]).toBeLessThan(r[1]!);
    expect(r[1]).toBeLessThan(r[2]!);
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

    it(`${id}: every marker and the write-in spot are open deck, and 28 seats on one marker all find open spots`, () => {
      const open = (x: number, z: number) => onDeck(x, z, 0.7) && clearOf(fp, x, z, 0.3);
      for (const count of [2, 3, 4]) {
        for (const c of rowCenters(ROW, count)) {
          expect(open(c[0], c[1])).toBe(true);
          const picks: Record<string, "choice:c0"> = {};
          for (let i = 0; i < 28; i++) picks[`s${String(i).padStart(2, "0")}`] = "choice:c0";
          const plan = planScatter({ picks }, { "choice:c0": c }, open);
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
      }
    }
  });
});
