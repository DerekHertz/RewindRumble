import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { ACT_LEDGE, CLOUD_LEDGE, MOON_WORLD_RADIUS, PAD_CENTER, padLaunch, flightTo, PAD_TARGET, SLAB_POSE, tierCamera } from "../../components/lobby/layout";
import { BASE_DECK, buildIsland, DECK_TIERS, deckLayout, deckScaleFor, DECK_TOP, JUMP_PAD, onDeck, type DeckLayout } from "../Island";
import { RIGHT, UP } from "../stage";
import { assignLiveSpots, AutoRun, MIN_SPOT_GAP, planScatter, rn, toRn, type ScatterTarget, type XZ } from "./choreo";
import { livePickMoves, LOBBY_CUE, stageCueFor, type StageCue } from "./cue";
import { ACT1_TABLE, clearOf, CROWN_HOLD_MS, CROWN_RUN_MS, crownPlan, FAMILY_PHOTO_CUE, newClock, PODIUM, PODIUM_GAP, PODIUM_REACH, PODIUM_TOP_SEATS, podiumSpots, SET_DEFS, setFootprints, SHUTTER } from "./defs";
import { markerPlan } from "./pads";
import { photoCaller, StageDirector, type DirectedAvatar, type DirectorContext } from "./director";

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
    const medium = tierCamera(base, 1.12);
    expect(medium.viewHeight).toBeGreaterThan(tierCamera(base, 1).viewHeight);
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

  it("Act 1's MacBook table stands in front of the den couch's seat, with a chibi's legroom between (#96)", () => {
    const build = SET_DEFS.act1_receipts.build!();
    // The couch faces +x along the back-left edge: its seat is the long collider whose span covers the table's z.
    const seat = build.colliders.find(([x, , z, , , hz]) => Math.abs(x + 5.4) < 0.05 && hz > 1 && Math.abs(z - ACT1_TABLE[1]) < hz)!;
    const table = build.colliders.find(([x, , z]) => Math.hypot(x - ACT1_TABLE[0], z - ACT1_TABLE[1]) < 1e-6)!;
    expect(seat).toBeDefined();
    expect(table).toBeDefined();
    expect(table[0] - table[3] - (seat[0] + seat[3])).toBeGreaterThanOrEqual(0.9);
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

  it("the sprint targets are the pad's open slots, and a manual move interrupts the run", () => {
    const def = SET_DEFS.act3_hot_seat;
    const build = def.build!();
    const fp = setFootprints(def, build);
    const cue = stageCueFor(hotSeat({ ana: { kind: "choice", choiceId: "c1" }, ben: { kind: "choice", choiceId: "c1" } }));
    const centers = markerPlan(cue.markers, def.textSpot).centers;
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
    // The carpet runs from the podium's foot out across the deck.
    expect(c.from[0]).toBeCloseTo(PODIUM.x);
    expect(c.from[1]).toBeCloseTo(PODIUM.z);
    expect(Math.hypot(PODIUM.x - SHUTTER.x, PODIUM.z - SHUTTER.z)).toBeGreaterThan(5);
    expect(onDeck(PODIUM.x, PODIUM.z, PODIUM.r)).toBe(true);
    const build = def.build!();
    const levels = [
      DECK_TOP,
      ...new Set(
        build.colliders
          .filter(([x, , z, hx]) => hx > 0.2 && Math.hypot(x - PODIUM.x, z - PODIUM.z) < PODIUM_REACH)
          .map(([, y, , , hy]) => Math.round((y + hy) * 1000) / 1000),
      ),
    ].sort((a, b) => a - b);
    expect(levels.at(-1)).toBeCloseTo(PODIUM.top, 3);
    for (let i = 1; i < levels.length; i++) expect(levels[i]! - levels[i - 1]!).toBeLessThanOrEqual(0.18 + 1e-6);
  });

  it("the champions sprint onto the podium top, then the family-photo scramble is called ~3.5 s later", () => {
    const plan = crownPlan(["zed", "amy"], 1000);
    expect(plan.runs.map((r) => r.seat)).toEqual(["zed", "amy"]);
    expect(plan.photoAt).toBe(1000 + CROWN_HOLD_MS);
    expect(CROWN_HOLD_MS).toBe(3500);
    for (const { at, top } of plan.runs) {
      expect(Math.hypot(at[0] - PODIUM.x, at[1] - PODIUM.z)).toBeLessThan(PODIUM.r * 0.75);
      expect(top).toBe(PODIUM.top);
    }
    expect(Math.hypot(plan.runs[0]!.at[0] - plan.runs[1]!.at[0], plan.runs[0]!.at[1] - plan.runs[1]!.at[1])).toBeGreaterThanOrEqual(PODIUM_GAP);
    expect(podiumSpots(1)[0]!.at[0]).toBeCloseTo(rn(toRn(PODIUM.x, PODIUM.z)[0], toRn(PODIUM.x, PODIUM.z)[1] + 0.1)[0]);
    expect(FAMILY_PHOTO_CUE).toBe("📸 FAMILY PHOTO! Jump on the couch & cloud shutter!");
  });
});

/** Screen-space (right, up) extents of geometry, in world units. */
function screenExtents(geoms: THREE.BufferGeometry[]) {
  const p = new THREE.Vector3();
  const e = { l: Infinity, r: -Infinity, b: Infinity, t: -Infinity };
  for (const g of geoms) {
    const a = g.getAttribute("position");
    for (let i = 0; i < a.count; i++) {
      p.fromBufferAttribute(a, i);
      const x = p.dot(RIGHT);
      const y = p.dot(UP);
      e.l = Math.min(e.l, x);
      e.r = Math.max(e.r, x);
      e.b = Math.min(e.b, y);
      e.t = Math.max(e.t, y);
    }
  }
  return e;
}

describe("D-26 review: every deck tier frames its whole island at 1280×720", () => {
  /** The visible 16:9 frame of a tier camera (StageCamera fits `viewHeight` at 16:9). */
  const frame = (cam: { target: readonly [number, number, number]; viewHeight: number }) => {
    const t = new THREE.Vector3(...cam.target);
    const cx = t.dot(RIGHT);
    const cy = t.dot(UP);
    const hw = (cam.viewHeight * 16) / 9 / 2;
    return { l: cx - hw, r: cx + hw, b: cy - cam.viewHeight / 2, t: cy + cam.viewHeight / 2 };
  };
  const cameras = [...new Set(Object.values(SET_DEFS).map((d) => d.camera))];

  it("the front-left bunting post, the island rim and the QR Moon sit inside the frame with margin", () => {
    for (const { scale } of DECK_TIERS) {
      const deck = deckLayout(scale);
      const island = buildIsland(deck);
      const e = screenExtents([island.body, island.bunting]);
      const [px, pz] = deck.posts[0]!;
      const postLeft = new THREE.Vector3(px, 0, pz).dot(RIGHT) - 0.19 * Math.SQRT2;
      const moon = SLAB_POSE.position.dot(RIGHT);
      for (const cam of cameras) {
        const f = frame(tierCamera(cam, scale));
        expect(e.l - f.l, `rim left @${scale}`).toBeGreaterThan(0.9);
        expect(postLeft - f.l, `front-left post @${scale}`).toBeGreaterThan(1.0);
        expect(e.b - f.b, `rim bottom @${scale}`).toBeGreaterThan(0.5);
        expect(f.t - e.t, `posts top @${scale}`).toBeGreaterThan(2);
        expect(f.r - (moon + MOON_WORLD_RADIUS), `QR Moon right @${scale}`).toBeGreaterThan(1.5);
      }
    }
  });
});

describe("D-26 review: tied champions never stack on the podium", () => {
  const def = SET_DEFS.finale_awards;
  const build = def.build!();
  const openOn = (deck: DeckLayout) => {
    const fp = setFootprints(def, build, deck);
    return (x: number, z: number) => onDeck(x, z, 0.7, deck.bounds) && clearOf(fp, x, z, 0.42);
  };
  const minGap = (spots: readonly XZ[]) => {
    let min = Infinity;
    for (let i = 0; i < spots.length; i++)
      for (let j = i + 1; j < spots.length; j++) min = Math.min(min, Math.hypot(spots[i]![0] - spots[j]![0], spots[i]![1] - spots[j]![1]));
    return min;
  };

  it("1, 4 and 28 champions: every pair of targets is at least PODIUM_GAP apart, ≤ 3 on the top tier, the rest on open deck", () => {
    for (const deck of [deckLayout(1), deckLayout(1.24)]) {
      const open = openOn(deck);
      for (const n of [1, 2, 3, 4, 28]) {
        const spots = podiumSpots(n, open);
        expect(spots).toHaveLength(n);
        if (n > 1) expect(minGap(spots.map((s) => s.at))).toBeGreaterThanOrEqual(PODIUM_GAP);
        const onTop = spots.filter((s) => s.top > DECK_TOP + 0.1);
        expect(onTop).toHaveLength(Math.min(n, PODIUM_TOP_SEATS));
        for (const { at } of spots.slice(PODIUM_TOP_SEATS)) {
          expect(open(at[0], at[1])).toBe(true);
          expect(Math.hypot(at[0] - PODIUM.x, at[1] - PODIUM.z)).toBeGreaterThan(PODIUM_REACH);
        }
      }
    }
    expect(minGap(podiumSpots(28, openOn(BASE_DECK)).map((s) => s.at))).toBeGreaterThanOrEqual(MIN_SPOT_GAP);
  });
});

describe("D-26 review: Hot Seat live picks keep arrival-order slots", () => {
  const def = SET_DEFS.act3_hot_seat;
  const build = def.build!();
  const fp = setFootprints(def, build);
  const open = (x: number, z: number) => onDeck(x, z, 0.7) && clearOf(fp, x, z, 0.42);
  const cueA = stageCueFor(hotSeat({ zed: { kind: "choice", choiceId: "c0" } }));
  const centers = markerPlan(cueA.markers, def.textSpot).centers;

  it("zed picks A, then amy picks A: zed keeps his spot, amy gets a distinct one (no shared target)", () => {
    const first = assignLiveSpots(new Map(), cueA.livePicks, ["zed"], centers, open);
    const zed = first.held.get("zed")!;
    const cueB = stageCueFor(hotSeat({ zed: { kind: "choice", choiceId: "c0" }, amy: { kind: "choice", choiceId: "c0" } }));
    const moves = livePickMoves(cueA, cueB).map((m) => m.seat);
    expect(moves).toEqual(["amy"]);
    const second = assignLiveSpots(first.held, cueB.livePicks, moves, centers, open);
    expect(second.held.get("zed")).toEqual(zed);
    const amy = second.held.get("amy")!;
    expect(second.targets.map((t) => t.seat)).toEqual(["amy"]);
    expect(Math.hypot(amy.at[0] - zed.at[0], amy.at[1] - zed.at[1])).toBeGreaterThanOrEqual(MIN_SPOT_GAP);
  });

  it("a seat switching coasters frees its old spot; a dropped pick gives its spot up", () => {
    const held = new Map<string, ScatterTarget>();
    const a = assignLiveSpots(held, { zed: "choice:c0", amy: "choice:c0" }, ["zed", "amy"], centers, open);
    const b = assignLiveSpots(a.held, { amy: "choice:c0", zed: "choice:c1" }, ["zed"], centers, open);
    expect(b.held.get("amy")).toEqual(a.held.get("amy"));
    expect(b.held.get("zed")!.dest).toBe("choice:c1");
    const c = assignLiveSpots(b.held, { zed: "choice:c1", ben: "choice:c0" }, ["ben"], centers, open);
    expect(c.held.has("amy")).toBe(false);
    expect(c.held.get("ben")!.at).toEqual(centers["choice:c0"]);
  });
});

describe("D-26 review: StageDirector", () => {
  afterEach(() => vi.useRealTimers());

  interface Fake extends DirectedAvatar {
    pos: { x: number; y: number; z: number };
    bubbles: string[];
  }
  const avatar = (x: number, z: number): Fake => {
    const pos = { x, y: DECK_TOP + 0.5, z };
    return {
      pos,
      bubbles: [],
      autoRun: new AutoRun(),
      held: false,
      hold() {},
      kick() {},
      fling() {},
      bubble(text) {
        this.bubbles.push(text);
      },
      body: () => ({
        handle: 1,
        translation: () => pos,
        linvel: () => ({ x: 0, y: 0, z: 0 }),
        setTranslation: (at) => Object.assign(pos, at),
        setLinvel() {},
      }),
    };
  };
  const finale = (champions: string[]): StageCue => ({ ...LOBBY_CUE, set: "finale_awards", step: "podium", champions });
  const act5: StageCue = { ...LOBBY_CUE, set: "act5_wrapped_bingo", step: "intro" };

  function harness(seats: Record<string, Fake>) {
    const registry = new Map<string, Fake>(Object.entries(seats));
    const sfx: string[] = [];
    let stage = { def: SET_DEFS.act5_wrapped_bingo, footprints: setFootprints(SET_DEFS.act5_wrapped_bingo, SET_DEFS.act5_wrapped_bingo.build!()), deck: BASE_DECK };
    const director = new StageDirector();
    /** Applies `cue` on deck tier `deck` (as `LobbyScene` does: a new roster tier re-lays the set and its rugs). */
    const apply = (cue: StageCue, now = 0, deck: DeckLayout = stage.deck) => {
      const def = SET_DEFS[cue.set];
      if (def !== stage.def || deck !== stage.deck) stage = { def, footprints: setFootprints(def, def.build?.(deck) ?? null, deck), deck };
      const ctx: DirectorContext = {
        registry,
        clock: newClock(),
        stage: () => stage,
        plan: markerPlan(cue.markers, def.textSpot, deck),
        respawn: () => ({ x: 0.9, y: 6, z: 1.3 }),
        addFx: () => {},
        sfx: (n) => sfx.push(n),
        debug: {},
        radius: 0.42,
        now,
      };
      director.apply(cue, ctx);
      return ctx;
    };
    return { director, apply, sfx };
  }

  it("entering the Finale with champions swaps the set AND keeps their podium sprint; stale runs are cancelled", () => {
    const zed = avatar(2, 3);
    const amy = avatar(3, 2);
    const { apply } = harness({ zed, amy });
    apply(act5);
    // Mid-act stale sprints (e.g. a reveal run in Act 5) on both chibis.
    zed.autoRun.start([4, 4], 0);
    amy.autoRun.start([4, 4], 0);
    const ctx = apply(finale(["zed"]), 100);
    expect(ctx.debug.crown?.champions).toEqual(["zed"]);
    expect(zed.autoRun.active).toBe(true);
    const spot = podiumSpots(1)[0]!.at;
    expect(zed.autoRun.target![0]).toBeCloseTo(spot[0]);
    expect(zed.autoRun.target![1]).toBeCloseTo(spot[1]);
    // The non-champion's Act 5 run is cancelled by the swap.
    expect(amy.autoRun.active).toBe(false);
    // The sprint really runs (it is not stopped later in the same commit): it is still steering a frame later.
    expect(zed.autoRun.step([zed.pos.x, zed.pos.z], 116)).not.toBeNull();
    expect(CROWN_RUN_MS).toBeGreaterThan(1000);
    // A podium-top run only arrives up top: at the spot but still on the deck it keeps going and hops.
    zed.pos.y = DECK_TOP;
    expect(zed.autoRun.step(spot, 1000)).toMatchObject({ stuck: true });
    zed.pos.y = PODIUM.top;
    expect(zed.autoRun.step(spot, 1100)).toBeNull();
  });

  it("the family-photo cue fires ~3.5 s after the crowning; dispose() clears the pending success / photo timers", () => {
    vi.useFakeTimers();
    const zed = avatar(2, 3);
    const a = harness({ zed });
    a.apply(act5);
    a.apply(finale(["zed"]));
    vi.advanceTimersByTime(CROWN_HOLD_MS + 10);
    expect(a.sfx).toEqual(["whoosh", "fanfare", "success", "whoosh"]);
    expect(zed.bubbles).toContain(FAMILY_PHOTO_CUE);

    const amy = avatar(2, 3);
    const b = harness({ amy });
    b.apply(act5);
    b.apply(finale(["amy"]));
    b.director.dispose();
    vi.advanceTimersByTime(CROWN_HOLD_MS + 10);
    expect(b.sfx).toEqual(["whoosh", "fanfare"]);
    expect(amy.bubbles).not.toContain(FAMILY_PHOTO_CUE);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the family-photo cue is ONE bubble on the lead champion, not one per chibi", () => {
    vi.useFakeTimers();
    const amy = avatar(3, 2);
    const zed = avatar(2, 3);
    const ben = avatar(1, 2);
    const kim = avatar(4, 1);
    const a = harness({ amy, zed, ben, kim });
    a.apply(act5);
    // Lead champion is the first listed one on the island: "gone" left, so zed calls it (not ben, not amy).
    a.apply(finale(["gone", "zed", "ben"]));
    vi.advanceTimersByTime(CROWN_HOLD_MS + 10);
    const callers = Object.entries({ amy, zed, ben, kim }).filter(([, f]) => f.bubbles.includes(FAMILY_PHOTO_CUE));
    expect(callers.map(([id]) => id)).toEqual(["zed"]);
    expect(zed.bubbles.filter((t) => t === FAMILY_PHOTO_CUE)).toHaveLength(1);
  });

  it("photoCaller: lead champion present, else any chibi, else nobody", () => {
    const reg = new Map([["amy", "A"], ["zed", "Z"]]);
    expect(photoCaller(["zed", "amy"], reg)).toBe("Z");
    expect(photoCaller(["gone"], reg)).toBe("A");
    expect(photoCaller([], reg)).toBe("A");
    expect(photoCaller(["zed"], new Map<string, string>())).toBeUndefined();
  });

  it("a set swap within 450 ms of the crowning cancels its pending success sting and photo call", () => {
    vi.useFakeTimers();
    const ben = avatar(2, 3);
    const c = harness({ ben });
    c.apply(act5);
    c.apply(finale(["ben"]));
    vi.advanceTimersByTime(200);
    c.apply({ ...LOBBY_CUE, set: "act5_wrapped_bingo", step: "outro" });
    vi.advanceTimersByTime(CROWN_HOLD_MS + 10);
    expect(c.sfx).toEqual(["whoosh", "fanfare", "whoosh"]);
    expect(ben.bubbles).not.toContain(FAMILY_PHOTO_CUE);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("Hot Seat: zed then amy picking A sprint to distinct spots through the director", () => {
    const zed = avatar(2, 3);
    const amy = avatar(3, 2);
    const { apply } = harness({ zed, amy });
    apply(stageCueFor(hotSeat({ zed: { kind: "choice", choiceId: "c0" } })));
    const zedAt = zed.autoRun.target!;
    const ctx = apply(stageCueFor(hotSeat({ zed: { kind: "choice", choiceId: "c0" }, amy: { kind: "choice", choiceId: "c0" } })));
    expect(Object.keys(ctx.debug.livePicks!.targets)).toEqual(["amy"]);
    expect(zed.autoRun.target).toEqual(zedAt);
    const amyAt = amy.autoRun.target!;
    expect(Math.hypot(amyAt[0] - zedAt[0], amyAt[1] - zedAt[1])).toBeGreaterThanOrEqual(MIN_SPOT_GAP);
  });

  it("Hot Seat through the director: a late A voter past A's 9 slots still runs to A's ground, never onto another pad", () => {
    const seats: Record<string, Fake> = {};
    const picks: Record<string, { kind: "choice"; choiceId: string }> = {};
    for (let i = 0; i < 9; i++) {
      seats[`s${i}`] = avatar(2, 3);
      picks[`s${i}`] = { kind: "choice", choiceId: "c0" };
    }
    const late = (seats.late = avatar(3, 2));
    const { apply } = harness(seats);
    apply(stageCueFor(hotSeat({ ...picks })));
    const cue = stageCueFor(hotSeat({ ...picks, late: { kind: "choice", choiceId: "c0" } }));
    apply(cue);
    const pads = markerPlan(cue.markers, SET_DEFS.act3_hot_seat.textSpot).pads;
    const [r, n] = toRn(...late.autoRun.target!);
    const dist = (q: { r0: number; r1: number; n0: number; n1: number }) => Math.hypot(Math.max(q.r0 - r, 0, r - q.r1), Math.max(q.n0 - n, 0, n - q.n1));
    const padDist = (k: string) => Math.min(dist(pads[k as "choice:c0"]!.lane), dist(pads[k as "choice:c0"]!.bed));
    for (const other of ["choice:c1", "choice:c2", "choice:c3"]) {
      expect(padDist(other), other).toBeGreaterThanOrEqual(0.42);
      expect(padDist(other), other).toBeGreaterThan(padDist("choice:c0"));
    }
  });
  /** True when (x, z) lies on `pad`'s rug (or its label panel). */
  const onRug = (pad: { bed: { r0: number; r1: number; n0: number; n1: number } }, at: XZ) => {
    const [r, n] = toRn(...at);
    return r >= pad.bed.r0 && r <= pad.bed.r1 && n >= pad.bed.n0 && n <= pad.bed.n1;
  };
  const scenario6 = (livePicks: Record<string, unknown>) =>
    show({ phase: "act3_hot_seat", step: "vote", prompt: { roundId: "h6", kind: "multiple_choice", title: "?", choices: choices(6), allowText: false }, livePicks });

  it("Hot Seat: a 9th guest grows the deck mid-vote and an A voter re-runs to A's rug in the new layout (fix round 1, #99)", () => {
    const zed = avatar(-2, 2);
    const { apply } = harness({ zed });
    const cue = stageCueFor(scenario6({ zed: { kind: "choice", choiceId: "c0" } }));
    apply(cue, 0, BASE_DECK);
    const big = deckLayout(1.12);
    const ctx = apply(cue, 100, big);
    const plan = markerPlan(cue.markers, SET_DEFS.act3_hot_seat.textSpot, big);
    const target = zed.autoRun.target!;
    expect(onRug(plan.pads["choice:c0"]!, target), `zed runs to (${target.join(", ")})`).toBe(true);
    // Not inside a chibi's radius of any other answer's rug.
    const [r, n] = toRn(...target);
    for (const [key, pad] of Object.entries(plan.pads)) {
      if (key === "choice:c0") continue;
      const d = Math.hypot(Math.max(pad!.bed.r0 - r, 0, r - pad!.bed.r1), Math.max(pad!.bed.n0 - n, 0, n - pad!.bed.n1));
      expect(d, key).toBeGreaterThanOrEqual(0.42);
    }
    expect(ctx.debug.livePicks!.targets.zed).toEqual([target[0], target[1]]);
  });

  it("Hot Seat: the retarget keeps arrival order and gives every live voter a distinct spot on the new rugs", () => {
    const seats: Record<string, Fake> = {};
    const picks: Record<string, { kind: "choice"; choiceId: string }> = {};
    for (let i = 0; i < 6; i++) {
      seats[`s${i}`] = avatar(-2, 2);
      picks[`s${i}`] = { kind: "choice", choiceId: `c${i % 2}` };
    }
    const { apply } = harness(seats);
    let cue = stageCueFor(scenario6({}));
    apply(cue, 0, BASE_DECK);
    // Picks arrive one at a time, last seat first.
    const order = Object.keys(picks).reverse();
    const so: Record<string, unknown> = {};
    for (const seat of order) {
      so[seat] = picks[seat];
      cue = stageCueFor(scenario6({ ...so }));
      apply(cue, 0, BASE_DECK);
    }
    const big = deckLayout(1.12);
    apply(cue, 100, big);
    const plan = markerPlan(cue.markers, SET_DEFS.act3_hot_seat.textSpot, big);
    const targets = Object.fromEntries(Object.entries(seats).map(([id, a]) => [id, a.autoRun.target!]));
    for (const [id, at] of Object.entries(targets)) expect(onRug(plan.pads[`choice:c${Number(id.slice(1)) % 2}`]!, at), id).toBe(true);
    const all = Object.values(targets);
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(Math.hypot(all[i]![0] - all[j]![0], all[i]![1] - all[j]![1])).toBeGreaterThanOrEqual(MIN_SPOT_GAP);
    // Arrival order: the first A voter (s4) still gets A's best slot.
    expect(targets.s4).toEqual(plan.slots["choice:c0"]![0]);
  });

  it("a reveal on screen when the deck grows: every voter re-runs to its own rug in the new layout", () => {
    const zed = avatar(-2, 2);
    const amy = avatar(1, 1);
    const { apply } = harness({ zed, amy });
    const open6 = stageCueFor(show({ phase: "act1_receipts", step: "vote", prompt: { roundId: "r6", kind: "multiple_choice", title: "?", choices: choices(6), allowText: false } }));
    apply(open6, 0, BASE_DECK);
    const picks = { zed: "choice:c0", amy: "choice:c4" } as const;
    const revealed: StageCue = { ...open6, step: "reveal", reveal: { key: open6.round!, picks: { ...picks }, share: {}, correct: [] } };
    apply(revealed, 10, BASE_DECK);
    expect(zed.autoRun.active).toBe(true);
    const big = deckLayout(1.24);
    const ctx = apply(revealed, 100, big);
    const plan = markerPlan(revealed.markers, SET_DEFS.act1_receipts.textSpot, big);
    expect(onRug(plan.pads[picks.zed]!, zed.autoRun.target!)).toBe(true);
    expect(onRug(plan.pads[picks.amy]!, amy.autoRun.target!)).toBe(true);
    expect(ctx.debug.scatter!.targets.zed).toEqual([...zed.autoRun.target!]);
  });

  it("a plain cue re-apply on the same deck re-runs nobody (the retarget only follows a real layout change)", () => {
    const zed = avatar(-2, 2);
    const { apply } = harness({ zed });
    const cue = stageCueFor(scenario6({ zed: { kind: "choice", choiceId: "c0" } }));
    apply(cue, 0, BASE_DECK);
    zed.autoRun.stop();
    apply(cue, 100, BASE_DECK);
    expect(zed.autoRun.active).toBe(false);
  });
});
