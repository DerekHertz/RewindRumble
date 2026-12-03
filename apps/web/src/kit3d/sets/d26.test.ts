import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { ACT_LEDGE, CLOUD_LEDGE, PAD_CENTER, padLaunch, flightTo, PAD_TARGET, tierCamera } from "../../components/lobby/layout";
import { BASE_DECK, buildIsland, DECK_TIERS, deckLayout, deckScaleFor, DECK_TOP, JUMP_PAD, onDeck } from "../Island";
import { AutoRun, markerCenters, planScatter, rn, toRn, type XZ } from "./choreo";
import { livePickMoves, LOBBY_CUE, stageCueFor } from "./cue";
import { ACT1_TABLE, clearOf, CROWN_HOLD_MS, crownPlan, FAMILY_PHOTO_CUE, PODIUM, podiumSpots, SET_DEFS, setFootprints, SHUTTER } from "./defs";

const choices = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label: `Choice ${i}` }));
const show = (over: Record<string, unknown>) => ({ version: 1, scores: {}, ...over }) as unknown as ShowStateSnapshot;
const hotSeat = (livePicks?: Record<string, unknown>, roundId = "h1") =>
  show({ phase: "act3_hot_seat", step: "vote", prompt: { roundId, kind: "multiple_choice", title: "?", choices: choices(4), allowText: false }, ...(livePicks ? { livePicks } : {}) });

describe("D-26 deck tiers", () => {
  it("sizes the deck by roster: ≤ 8 base, 9–16 medium, 17+ grand", () => {
    expect([0, 1, 8].map(deckScaleFor)).toEqual([1, 1, 1]);
    expect([9, 12, 16].map(deckScaleFor)).toEqual([1.12, 1.12, 1.12]);
    expect([17, 28, 60].map(deckScaleFor)).toEqual([1.24, 1.24, 1.24]);
    expect(DECK_TIERS.map((t) => t.scale)).toEqual([1, 1.12, 1.24]);
  });

  it("every tier grows front-left from the fixed back-right corner, so the pad and both cloud ledges never move", () => {
    for (const { scale } of DECK_TIERS) {
      const d = deckLayout(scale);
      expect(d).toBe(deckLayout(scale));
      expect(d.bounds.x1).toBe(BASE_DECK.bounds.x1);
      expect(d.bounds.z0).toBe(BASE_DECK.bounds.z0);
      expect(d.bounds.x0).toBeLessThanOrEqual(BASE_DECK.bounds.x0);
      expect(d.bounds.z1).toBeGreaterThanOrEqual(BASE_DECK.bounds.z1);
      expect(onDeck(JUMP_PAD.x, JUMP_PAD.z, JUMP_PAD.r, d.bounds)).toBe(true);
      // The island chunk collider's top is the deck and spans the whole tier.
      const [cx, cy, cz, hx, hy, hz] = d.baseColliders[0]!;
      expect(cy + hy).toBeCloseTo(DECK_TOP);
      expect(cx - hx).toBeCloseTo(d.island.x0);
      expect(cz + hz).toBeCloseTo(d.island.z1);
      // Cloud ledges stay a short hop off the (fixed) right edge.
      for (const c of [CLOUD_LEDGE, ACT_LEDGE]) expect(c.x - c.hx).toBeGreaterThan(d.island.x1);
    }
  });

  it("the jump pad still lands a chibi on the QR Moon at every tier (the pad never moves)", () => {
    const from = PAD_CENTER.clone().setY(DECK_TOP + 0.5);
    const { v } = padLaunch(from);
    const hit = flightTo(from, v, PAD_TARGET.y)!;
    expect(hit.at.distanceTo(PAD_TARGET)).toBeLessThan(0.3);
    for (const { scale } of DECK_TIERS) expect(onDeck(PAD_CENTER.x, PAD_CENTER.z, 0.5, deckLayout(scale).bounds)).toBe(true);
  });

  it("the tier camera widens and slides left with the deck", () => {
    const base = SET_DEFS.act3_hot_seat.camera;
    expect(tierCamera(base, 1)).toBe(base);
    const grand = tierCamera(base, 1.24);
    expect(grand.viewHeight).toBeGreaterThan(base.viewHeight * 1.2);
    const shift = new THREE.Vector3(...grand.target).sub(new THREE.Vector3(...base.target));
    expect(toRn(shift.x, shift.z)[0]).toBeLessThan(-1.5);
  });

  it("bigger tiers keep bunting posts on the rim and as keep-outs", () => {
    for (const { scale } of DECK_TIERS) {
      const d = deckLayout(scale);
      const fp = setFootprints(SET_DEFS.act3_hot_seat, { outlined: [], plain: [], crisp: [], colliders: [], footprints: [] }, d);
      expect(fp).toEqual(d.postFootprints);
      for (const [x, z] of d.posts) expect(onDeck(x, z, 0, d.bounds)).toBe(false);
    }
  });
});

describe("D-26 set floors fit the base deck", () => {
  const corners = (at: XZ, hr: number, hn: number): XZ[] => {
    const [r, n] = toRn(at[0], at[1]);
    return [rn(r - hr, n - hn), rn(r + hr, n - hn), rn(r - hr, n + hn), rn(r + hr, n + hn)];
  };
  it("every rug, the quilt and the red carpet sit fully on the planks", () => {
    for (const def of Object.values(SET_DEFS)) {
      for (const rug of def.floor?.rugs ?? []) for (const [x, z] of corners(rug.at, rug.hr, rug.hn)) expect(onDeck(x, z, 0.05)).toBe(true);
      const q = def.floor?.quilt;
      if (q) for (const [x, z] of corners(q.at, q.cell * 2.5, q.cell * 2.5 * 1.45)) expect(onDeck(x, z, 0)).toBe(true);
      const c = def.floor?.carpet;
      if (c) for (const [x, z] of [c.from, c.to]) expect(onDeck(x, z, 0)).toBe(true);
    }
  });

  it("Act 1's MacBook table stands clear of the couch's front armrest", () => {
    const build = SET_DEFS.act1_receipts.build!();
    const couchArm = build.colliders.filter(([x, , , hx]) => Math.abs(x + 5.3) < 0.2 && Math.abs(hx - 0.975) < 0.01);
    const armFront = Math.max(...couchArm.map(([, , z, , , hz]) => z + hz));
    expect(ACT1_TABLE[1] - 0.5 - armFront).toBeGreaterThan(1.5);
  });
});

describe("D-26 island bunting", () => {
  const island = buildIsland();
  const flag = island.bunting.getAttribute("position") as THREE.BufferAttribute;
  const glow = island.glow.getAttribute("position") as THREE.BufferAttribute;
  const flags: THREE.Box3[] = [];
  for (let i = 0; i < flag.count; i += 4) flags.push(new THREE.Box3().setFromBufferAttribute(new THREE.Float32BufferAttribute(Array.from(flag.array).slice(i * 3, (i + 4) * 3), 3)));

  it("no fairy-light bulb pokes into a pennant", () => {
    for (let i = 0; i < glow.count; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(glow, i);
      for (const f of flags) expect(f.clone().expandByScalar(0.25).containsPoint(p)).toBe(false);
    }
  });

  it("the 2026 pennants hang in front of (toward the camera from) the left fairy-light run", () => {
    const [x0] = BASE_DECK.posts[0]!;
    const leftBulbs: number[] = [];
    for (let i = 0; i < glow.count; i++) if (Math.abs(glow.getX(i) - x0) < 0.6) leftBulbs.push(glow.getX(i));
    expect(leftBulbs.length).toBeGreaterThan(0);
    const leftFlags = flags.filter((f) => f.max.x - f.min.x < 0.1);
    expect(leftFlags.length).toBe(4);
    for (const f of leftFlags) expect(f.min.x).toBeGreaterThan(Math.max(...leftBulbs) + 0.3);
  });
});

describe("D-26 Hot Seat live picks (seam contract)", () => {
  it("an open Hot Seat round maps live picks to coasters; other acts and reveals never carry them", () => {
    const cue = stageCueFor(hotSeat({ ana: { kind: "choice", choiceId: "c2" }, ben: { kind: "choice", choiceId: "nope" } }));
    expect(cue.livePicks).toEqual({ ana: "choice:c2" });
    expect(cue.reveal).toBeNull();
    expect(stageCueFor(hotSeat()).livePicks).toEqual({});
    const act1 = show({ phase: "act1_receipts", step: "vote", prompt: { roundId: "r1", kind: "multiple_choice", title: "?", choices: choices(3), allowText: false }, livePicks: { ana: { kind: "choice", choiceId: "c1" } } });
    expect(stageCueFor(act1).livePicks).toEqual({});
    expect(LOBBY_CUE.livePicks).toEqual({});
  });

  it("sprints a seat when its pick appears or changes, never when it stays put; a new round starts fresh", () => {
    const a = stageCueFor(hotSeat({ ana: { kind: "choice", choiceId: "c0" } }));
    expect(livePickMoves(null, a)).toEqual([{ seat: "ana", dest: "choice:c0" }]);
    const b = stageCueFor(hotSeat({ ana: { kind: "choice", choiceId: "c0" }, ben: { kind: "choice", choiceId: "c1" } }));
    expect(livePickMoves(a, b)).toEqual([{ seat: "ben", dest: "choice:c1" }]);
    const c = stageCueFor(hotSeat({ ana: { kind: "choice", choiceId: "c3" }, ben: { kind: "choice", choiceId: "c1" } }));
    expect(livePickMoves(b, c)).toEqual([{ seat: "ana", dest: "choice:c3" }]);
    expect(livePickMoves(c, c)).toEqual([]);
    const next = stageCueFor(hotSeat({ ana: { kind: "choice", choiceId: "c3" } }, "h2"));
    expect(livePickMoves(c, next)).toEqual([{ seat: "ana", dest: "choice:c3" }]);
  });

  it("the sprint targets are the coaster's open spots, and a manual move interrupts the run", () => {
    const def = SET_DEFS.act3_hot_seat;
    const build = def.build!();
    const fp = setFootprints(def, build);
    const cue = stageCueFor(hotSeat({ ana: { kind: "choice", choiceId: "c1" }, ben: { kind: "choice", choiceId: "c1" } }));
    const centers = markerCenters(cue.markers, { row: def.row, textSpot: def.textSpot });
    const plan = planScatter({ picks: cue.livePicks }, centers, (x, z) => onDeck(x, z, 0.7) && clearOf(fp, x, z, 0.42));
    expect(plan.map((t) => t.seat)).toEqual(["ana", "ben"]);
    for (const t of plan) expect(Math.hypot(t.at[0] - centers["choice:c1"]![0], t.at[1] - centers["choice:c1"]![1])).toBeLessThan(2);
    const run = new AutoRun();
    run.start(plan[0]!.at, 0);
    expect(run.step([0, 0], 16)).not.toBeNull();
    run.stop(); // what the scene does on any manual stick input
    expect(run.step([0, 0], 32)).toBeNull();
  });
});

describe("D-26 finale podium", () => {
  it("stands on the red carpet in front of the couch, clear of the cloud shutter, with step-up colliders", () => {
    const def = SET_DEFS.finale_awards;
    const c = def.floor!.carpet!;
    const [r, n] = toRn(PODIUM.x, PODIUM.z);
    const [r0, n0] = toRn(...c.from);
    const [r1, n1] = toRn(...c.to);
    const along = (n - n0) / (n1 - n0);
    expect(along).toBeGreaterThan(0);
    expect(along).toBeLessThan(1);
    expect(Math.abs(r - (r0 + (r1 - r0) * along))).toBeLessThan(c.width / 2);
    expect(Math.hypot(PODIUM.x - SHUTTER.x, PODIUM.z - SHUTTER.z)).toBeGreaterThan(5);
    expect(onDeck(PODIUM.x, PODIUM.z, PODIUM.r)).toBe(true);
    const build = def.build!();
    const steps = build.colliders.filter(([x, , z]) => Math.hypot(x - PODIUM.x, z - PODIUM.z) < 0.01).map(([, y, , , hy]) => y + hy);
    expect(steps.sort()).toEqual([PODIUM.step, PODIUM.top].map((v) => expect.closeTo(v, 5)));
    expect(PODIUM.step - DECK_TOP).toBeLessThan(0.45);
    expect(PODIUM.top - PODIUM.step).toBeLessThan(0.45);
  });

  it("the champions sprint onto the podium top, then the family-photo scramble is called ~3.5 s later", () => {
    const plan = crownPlan(["zed", "amy"], 1000);
    expect(plan.runs.map((r) => r.seat)).toEqual(["zed", "amy"]);
    expect(plan.photoAt).toBe(1000 + CROWN_HOLD_MS);
    expect(CROWN_HOLD_MS).toBe(3500);
    for (const { at } of plan.runs) expect(Math.hypot(at[0] - PODIUM.x, at[1] - PODIUM.z)).toBeLessThan(PODIUM.topR - 0.2);
    expect(Math.hypot(plan.runs[0]!.at[0] - plan.runs[1]!.at[0], plan.runs[0]!.at[1] - plan.runs[1]!.at[1])).toBeGreaterThan(0.4);
    expect(podiumSpots(1)[0]).toEqual(expect.arrayContaining([expect.closeTo(PODIUM.x, 0), expect.any(Number)]));
    expect(FAMILY_PHOTO_CUE).toBe("📸 FAMILY PHOTO! Jump on the couch & cloud shutter!");
  });
});
