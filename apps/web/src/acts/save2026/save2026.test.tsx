import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  CoopGadget,
  CoopOrder,
  CoopState,
  LobbyPlayer,
  LobbySnapshot,
  ShowReaction,
  ShowRoomClientMessage,
  ShowStateSnapshot,
} from "@rewind-rumble/protocol";
import { save2026Module, Save2026PlayView, Save2026TvStage } from "./index";
import { bigButtonHandlers, crankHandlers, watchWindowForHold, DIAL_RESEND_MS, dialHandlers, LEVER_TRAVEL, leverTravel, ORDER_DEADLINE_MARGIN_MS, squeezeHandlers } from "./Gadgets";
import { OutcomeFlash } from "./Save2026PlayView";
import {
  angleAround,
  angleDelta,
  BURST_IDLE_MS,
  crankGrab,
  crankMove,
  crankTurns,
  createHold,
  dialAngle,
  dialFromAngle,
  holdDone,
  holdProgress,
  leverProgress,
  leverYanked,
  socketAt,
  SQUEEZE_IDLE_MS,
  SQUEEZE_MAX,
} from "./gestures";
import {
  bonusLine,
  clampDial,
  freshOutcomes,
  fuelOf,
  GADGET_HOW,
  gadgetInput,
  gadgetOrder,
  gadgetsForSeat,
  heldForCrew,
  tankOf,
  heldOrder,
  isSoloOrder,
  MASH_INPUT,
  MISS_HONK_GAP_MS,
  missHonkDue,
  myWait,
  needYouLine,
  orderLeft,
  orderSeconds,
  outcomeCopy,
  OUTCOME_FLASH_MS,
  splitOrder,
  tickerLine,
  vaultPercent,
  waitingLine,
  wantedGadgetIds,
  wireHow,
} from "./model";
import type { Save2026Show, Save2026Step } from "./types";

function player(memberId: string, name: string, connected = true): LobbyPlayer {
  return {
    memberId,
    name,
    isGuest: false,
    avatar: { bodyColor: "sky", hat: "none" } as LobbyPlayer["avatar"],
    connected,
    connectedAt: connected ? "2026-12-31T20:00:00Z" : null,
    tootCooldownUntilMs: 0,
  };
}

const PLAYERS = [player("ann", "Aunt Ann"), player("bob", "Grandpa Bob"), player("cy", "Cousin Cy", false)];

const ORDER_TEXT = "Grandpa Bob: CRANK THE TURBO NOODLE 3 TIMES!";

function gadget(id: string, seatId: string, kind: CoopGadget["kind"], label: string, extra: Partial<CoopGadget> = {}): CoopGadget {
  return { id, seatId, kind, label, ...extra };
}

/** Aunt Ann's four gadgets (what Ann's phone receives: only her own). */
const ANN_GADGETS: CoopGadget[] = [
  gadget("g1", "ann", "crank", "Turbo Noodle"),
  gadget("g2", "ann", "lever", "Fancy Mitten"),
  gadget("g3", "ann", "dial", "Gravy Knob", { dialValue: 4 }),
  gadget("g4", "ann", "wire", "Spaghetti Port", { wireColors: ["red", "blue", "green"] }),
];

/** Ann holds an order for Bob's gadget (with text); Bob holds an order for Ann's lever (no text for Ann). */
const ANN_ORDERS: CoopOrder[] = [
  { id: "o1", gadgetId: "g7", ownerSeatId: "bob", shownToSeatId: "ann", text: ORDER_TEXT, want: { kind: "crank", count: 3 }, totalMs: 12000, remainingMs: 9000 },
  { id: "o2", gadgetId: "g2", ownerSeatId: "ann", shownToSeatId: "bob", totalMs: 12000, remainingMs: 3000 },
];

/** The TV's view: who holds what, never the text or the gadgets. */
const TV_ORDERS: CoopOrder[] = ANN_ORDERS.map(({ text: _t, want: _w, ...o }) => o);

function coop(over: Partial<CoopState> = {}): CoopState {
  return {
    gadgets: ANN_GADGETS,
    orders: ANN_ORDERS,
    fuel: 42,
    fuelTarget: 100,
    ordersDone: 5,
    ordersMissed: 1,
    ordersToFill: 12,
    recentOrders: [
      { id: "o0", ownerSeatId: "bob", shownToSeatId: "ann", gadgetLabel: "Wobble Horn", kind: "lever", done: true },
      { id: "o-1", ownerSeatId: "ann", shownToSeatId: "bob", gadgetLabel: "Gravy Knob", kind: "dial", done: false },
    ],
    power: 42,
    stability: 42,
    switchboardCleared: false,
    switchboardForced: false,
    vaultCharge: 0,
    vaultTarget: 60,
    vaultCharged: false,
    launched: false,
    launchForced: false,
    contributorSeatIds: [],
    ...over,
  };
}

function show(step: Save2026Step, state: Partial<CoopState> = {}): Save2026Show {
  return { phase: "act4_save_2026", step, coopState: coop(state), version: 7, scores: {} };
}

function snapshot(s: Save2026Show, players = PLAYERS): LobbySnapshot {
  return {
    eventTitle: "Rewind Rumble",
    year: 2026,
    phase: "act-4-coop",
    paused: false,
    tvMuted: false,
    qrSnapped: false,
    joinUrl: "http://10.0.0.2:3001/play",
    players,
    rosterChoices: [],
    showState: s,
  };
}

function tv(s: Save2026Show): string {
  return renderToStaticMarkup(<Save2026TvStage show={s} snapshot={snapshot(s)} membersById={{ cy: { name: "Cousin Cy" } }} reactions={[]} />);
}

function play(s: Save2026Show, seatId = "ann", simpleMode = false, sent: ShowRoomClientMessage[] = []): string {
  return renderToStaticMarkup(
    <Save2026PlayView show={s} snapshot={snapshot(s)} seatId={seatId} simpleMode={simpleMode} acceptedRoundId={null} sendShow={(m) => void sent.push(m)} />,
  );
}

/** The shared shell's props, verbatim from `.agents/contracts/act-modules.md` (member record = lobby player). */
interface ContractTvActProps {
  show: Extract<ShowStateSnapshot, { phase: "act4_save_2026" }>;
  snapshot: LobbySnapshot;
  membersById: Record<string, LobbyPlayer>;
  reactions: Array<{ id: number; memberId: string; name: string; reaction: ShowReaction; at: number }>;
}
interface ContractPlayActProps {
  show: Extract<ShowStateSnapshot, { phase: "act4_save_2026" }>;
  snapshot: LobbySnapshot;
  seatId: string;
  simpleMode: boolean;
  acceptedRoundId: string | null;
  sendShow: (msg: ShowRoomClientMessage) => void;
}
// Compile-time: the registry can store these views as the shell's component types without a cast.
const tvAsContract: ComponentType<ContractTvActProps> = save2026Module.TvStage;
const playAsContract: ComponentType<ContractPlayActProps> = save2026Module.PlayView;

describe("save2026Module", () => {
  it("registers the Act 4 phase with both views", () => {
    expect(tvAsContract).toBe(Save2026TvStage);
    expect(playAsContract).toBe(Save2026PlayView);
    expect(save2026Module.phase).toBe("act4_save_2026");
    expect(save2026Module.TvStage).toBe(Save2026TvStage);
    expect(save2026Module.PlayView).toBe(Save2026PlayView);
  });
});

describe("gestures", () => {
  it("measures angles clockwise from straight up", () => {
    expect(angleAround(0, 0, 0, -10)).toBeCloseTo(0);
    expect(angleAround(0, 0, 10, 0)).toBeCloseTo(90);
    expect(Math.abs(angleAround(0, 0, 0, 10))).toBeCloseTo(180);
    expect(angleDelta(170, -170)).toBeCloseTo(20);
    expect(angleDelta(-170, 170)).toBeCloseTo(-20);
  });

  it("crank: counts full turns either way and ignores jumps across the hub", () => {
    // Walk the pointer clockwise round a circle of radius 50, 30° per event, for 2.5 turns.
    let g = crankGrab(0, 0, 0, -50);
    for (let i = 1; i <= 30; i++) {
      const a = (i * 30 * Math.PI) / 180;
      g = crankMove(g, Math.sin(a) * 50, -Math.cos(a) * 50);
    }
    expect(crankTurns(g)).toBe(2);
    // Counter-clockwise turns count too.
    let back = crankGrab(0, 0, 0, -50);
    for (let i = 1; i <= 13; i++) {
      const a = (-i * 30 * Math.PI) / 180;
      back = crankMove(back, Math.sin(a) * 50, -Math.cos(a) * 50);
    }
    expect(crankTurns(back)).toBe(1);
    // A teleport straight across (180°) is noise, not half a turn.
    const jump = crankMove(crankGrab(0, 0, 0, -50), 0, 50);
    expect(jump.total).toBe(0);
  });

  it("lever: a pull past the catch yanks; a nudge does not", () => {
    expect(leverProgress(100, 100 + 60, 120)).toBeCloseTo(0.5);
    expect(leverProgress(100, 40, 120)).toBe(0);
    expect(leverProgress(100, 400, 120)).toBe(1);
    expect(leverYanked(leverProgress(100, 160, 120))).toBe(false);
    expect(leverYanked(leverProgress(100, 190, 120))).toBe(true);
  });

  it("big button: only a full 2-second hold counts", () => {
    expect(holdProgress(1000, 2000)).toBeCloseTo(0.5);
    expect(holdDone(1000, 2999)).toBe(false);
    expect(holdDone(1000, 3000)).toBe(true);
    expect(holdProgress(1000, 9000)).toBe(1);
  });

  it("big button (PR #61 fix 6): a 2s hold released before the next 50ms poll still counts, once", () => {
    const hold = createHold();
    expect(hold.press(1000)).toBe(true);
    expect(hold.press(1010)).toBe(false);
    expect(hold.poll(2990)).toBe("holding");
    // Released at 2,001ms held, before the interval's next tick: the completion is sent on release.
    expect(hold.release(3001)).toBe("done");
    expect(hold.poll(3050)).toBe("idle");
    expect(hold.release(3060)).toBe("idle");
    // A short hold is still early; a poll past 2s completes it and a late release adds nothing.
    hold.press(5000);
    expect(hold.release(6999)).toBe("early");
    hold.press(8000);
    expect(hold.progress(9000)).toBeCloseTo(0.5);
    expect(hold.poll(10_000)).toBe("done");
    expect(hold.release(10_010)).toBe("idle");
    expect(hold.progress(10_020)).toBe(0);
  });

  it("dial: the knob sweeps 270° from 0 to 10 and the bottom dead zone pins to an end", () => {
    expect(dialAngle(0)).toBe(-135);
    expect(dialAngle(5)).toBe(0);
    expect(dialAngle(10)).toBe(135);
    expect(dialFromAngle(0)).toBe(5);
    expect(dialFromAngle(-135)).toBe(0);
    expect(dialFromAngle(135)).toBe(10);
    expect(dialFromAngle(-170)).toBe(0);
    expect(dialFromAngle(170)).toBe(10);
    expect(dialFromAngle(dialAngle(7))).toBe(7);
    expect(clampDial(12)).toBe(10);
    expect(clampDial(-1)).toBe(0);
    expect(clampDial(Number.NaN)).toBe(0);
  });

  it("wire: a drop near a socket plugs into the closest one; a drop in the open misses", () => {
    const sockets = [
      { left: 0, top: 0, right: 60, bottom: 60 },
      { left: 100, top: 0, right: 160, bottom: 60 },
    ];
    expect(socketAt(sockets, 30, 30)).toBe(0);
    expect(socketAt(sockets, 130, 70)).toBe(1);
    expect(socketAt(sockets, 80, 30)).toBe(0);
    expect(socketAt(sockets, 300, 300)).toBe(-1);
  });
});

/** Drives the crank's real pointer handlers the way the browser does: a 100px crank at (0, 0). */
function crankRig() {
  let clock = 10_000;
  const sent: number[] = [];
  /** The order each send named, in step with `sent`. */
  const ids: Array<string | null> = [];
  const shown: number[] = [];
  const crank = crankHandlers({
    now: () => clock,
    spin: () => {},
    turns: (n) => shown.push(n),
    send: (n, orderId) => {
      sent.push(n);
      ids.push(orderId);
    },
  });
  const box = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
  const at = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return { clientX: 50 + Math.sin(a) * 40, clientY: 50 - Math.cos(a) * 40, currentTarget: box };
  };
  /** One grab: press at the top, sweep `turns` full turns (and a bit) clockwise in 30° steps (100ms apart), let go. */
  const drag = (turns: number) => {
    crank.down(at(0));
    for (let d = 30; d <= turns * 360 + 30; d += 30) {
      clock += 100;
      crank.move(at(d));
    }
    clock += 100;
    crank.up();
  };
  return { crank, sent, ids, shown, drag, wait: (ms: number) => (clock += ms) };
}

/**
 * #102: the Greasy Toenail big button reset while a finger was still on it (iPhone). The button's props are fired
 * the way a phone fires them: the finger drifting off the dome (or the card re-laying out under a still finger)
 * fires pointerleave; a second finger fires its own pointerdown / pointerup.
 */
describe("Big button gadget (#102: a held finger keeps holding)", () => {
  /** `capture`: how the button's `setPointerCapture` behaves (`"absent"`, `"throws"`, or it works). */
  function setup(capture: "ok" | "absent" | "throws" = "ok") {
    let now = 0;
    const log: string[] = [];
    let ticking = false;
    const fill: number[] = [];
    /** The window: listeners live while a hold is live (`null`: none). */
    let win: { pointerEnd(id: number): void; blur(): void } | null = null;
    let watches = 0;
    const h = bigButtonHandlers({
      now: () => now,
      ticking: (on) => (ticking = on),
      progress: (p) => fill.push(p),
      done: () => log.push("done"),
      early: () => log.push("early"),
      watch: (on) => {
        expect(win).toBeNull();
        win = on;
        watches += 1;
        return () => (win = null);
      },
    });
    const props = h.props as Record<string, ((e: unknown) => void) | undefined>;
    const captured: number[] = [];
    const target =
      capture === "absent"
        ? {}
        : {
            setPointerCapture: (id: number) => {
              if (capture === "throws") throw new DOMException("no active pointer", "NotFoundError");
              captured.push(id);
            },
          };
    const fire = (name: string, pointerId: number, at: number) => {
      now = at;
      props[name]?.({ pointerId, currentTarget: target });
    };
    /** A window-level event (the finger lifting off somewhere else, or the window losing focus). */
    const onWindow = (ev: "pointerup" | "pointercancel" | "blur", at: number, pointerId = 0) => {
      now = at;
      if (ev === "blur") win?.blur();
      else win?.pointerEnd(pointerId);
    };
    /** The 50ms progress poll, from `from` to `to`. */
    const poll = (from: number, to: number) => {
      for (let t = from; t <= to; t += 50) {
        now = t;
        if (ticking) h.tick();
      }
    };
    const key = (name: "onKeyDown" | "onKeyUp", k: string, at: number, repeat = false) => {
      now = at;
      props[name]?.({ key: k, repeat, preventDefault: () => {} });
    };
    return { h, log, fill, fire, poll, key, onWindow, captured, isTicking: () => ticking, isWatching: () => win !== null, watches: () => watches };
  }

  it("a finger that drifts off the dome (pointerleave) keeps holding, and the 2s hold sends once", () => {
    const b = setup();
    b.fire("onPointerDown", 1, 0);
    expect(b.captured).toEqual([1]);
    b.poll(50, 600);
    b.fire("onPointerLeave", 1, 650);
    b.fire("onPointerLeave", 1, 900);
    b.poll(950, 1950);
    expect(b.log).toEqual([]);
    expect(b.fill.at(-1)).toBeCloseTo(0.975);
    b.poll(2000, 2200);
    b.fire("onPointerUp", 1, 2300);
    expect(b.log).toEqual(["done"]);
    expect(b.isTicking()).toBe(false);
  });

  it("a second finger landing and lifting does not end the first finger's hold", () => {
    const b = setup();
    b.fire("onPointerDown", 1, 0);
    b.poll(50, 400);
    b.fire("onPointerDown", 2, 450);
    b.fire("onPointerUp", 2, 500);
    b.fire("onPointerLeave", 2, 500);
    b.fire("onPointerCancel", 2, 520);
    b.poll(550, 2000);
    expect(b.log).toEqual(["done"]);
  });

  it("letting go early still cancels: pointerup, a real pointercancel, or a lost capture with no pointerup", () => {
    for (const end of ["onPointerUp", "onPointerCancel", "onLostPointerCapture"]) {
      const b = setup();
      b.fire("onPointerDown", 7, 0);
      b.poll(50, 900);
      b.fire(end, 7, 950);
      expect(b.log, end).toEqual(["early"]);
      expect(b.isTicking(), end).toBe(false);
      b.poll(1000, 3000);
      b.fire("onPointerUp", 7, 3050);
      expect(b.log, end).toEqual(["early"]);
      // The next press starts a fresh 2s hold.
      b.fire("onPointerDown", 7, 4000);
      b.poll(4050, 6000);
      expect(b.log, end).toEqual(["early", "done"]);
    }
  });

  it("the lostpointercapture after a pointerup adds nothing; a full hold let go between polls still counts once", () => {
    const b = setup();
    b.fire("onPointerDown", 3, 0);
    b.poll(50, 1950);
    b.fire("onPointerUp", 3, 2010);
    b.fire("onLostPointerCapture", 3, 2011);
    b.fire("onPointerLeave", 3, 2012);
    expect(b.log).toEqual(["done"]);
  });

  it("Enter / Space holds too, and a key release does not end a finger's hold", () => {
    const b = setup();
    b.key("onKeyDown", " ", 0);
    b.key("onKeyDown", " ", 300, true);
    b.key("onKeyUp", " ", 1000);
    expect(b.log).toEqual(["early"]);
    b.fire("onPointerDown", 1, 2000);
    b.key("onKeyUp", "Enter", 2500);
    b.poll(2050, 4000);
    expect(b.log).toEqual(["early", "done"]);
  });

  it("r1: with setPointerCapture absent or throwing, lifting off outside the button still cancels (window pointerup)", () => {
    for (const capture of ["absent", "throws"] as const) {
      for (const ev of ["pointerup", "pointercancel"] as const) {
        const b = setup(capture);
        b.fire("onPointerDown", 4, 0);
        expect(b.isWatching(), capture).toBe(true);
        b.poll(50, 300);
        b.fire("onPointerLeave", 4, 350);
        // Another finger lifting elsewhere is not ours.
        b.onWindow(ev, 400, 9);
        expect(b.log, capture).toEqual([]);
        b.onWindow(ev, 500, 4);
        expect(b.log, `${capture} ${ev}`).toEqual(["early"]);
        expect(b.isTicking()).toBe(false);
        expect(b.isWatching(), "listeners come off at once").toBe(false);
        b.poll(550, 3000);
        expect(b.log, `${capture} ${ev}: no late send at 2s`).toEqual(["early"]);
      }
    }
  });

  it("r1: the window listeners come off when the hold ends any way: button pointerup, a full hold, or unmount", () => {
    const b = setup();
    b.fire("onPointerDown", 1, 0);
    b.fire("onPointerUp", 1, 400);
    expect(b.isWatching()).toBe(false);
    b.fire("onPointerDown", 1, 1000);
    b.poll(1050, 3100);
    expect(b.log).toEqual(["early", "done"]);
    expect(b.isWatching()).toBe(false);
    // The button's own pointerup bubbling to the window after a hold adds nothing.
    b.onWindow("pointerup", 3150, 1);
    expect(b.log).toEqual(["early", "done"]);
    b.key("onKeyDown", "Enter", 4000);
    expect(b.isWatching()).toBe(true);
    b.h.dispose();
    expect(b.isWatching()).toBe(false);
    expect(b.isTicking()).toBe(false);
    b.poll(4050, 7000);
    expect(b.log).toEqual(["early", "done"]);
    expect(b.watches()).toBe(3);
  });

  it("r1: a key hold is cancelled, never sent, when focus leaves the button or the window", () => {
    for (const lose of ["button", "window"] as const) {
      const b = setup();
      b.key("onKeyDown", " ", 0);
      b.poll(50, 900);
      if (lose === "button") b.fire("onBlur", 0, 950);
      else b.onWindow("blur", 950);
      expect(b.log, lose).toEqual(["early"]);
      expect(b.isTicking(), lose).toBe(false);
      expect(b.isWatching(), lose).toBe(false);
      b.poll(1000, 3000);
      b.key("onKeyUp", " ", 3500);
      expect(b.log, `${lose}: the Space released in another window sends nothing`).toEqual(["early"]);
    }
  });

  it("r1: losing focus does not end a finger's hold", () => {
    const b = setup();
    b.fire("onPointerDown", 1, 0);
    b.fire("onBlur", 0, 300);
    b.onWindow("blur", 400);
    b.poll(50, 2000);
    expect(b.log).toEqual(["done"]);
  });

  it("r1: only the key that started the hold ends it (Space held, Enter tapped)", () => {
    const b = setup();
    b.key("onKeyDown", " ", 0);
    b.key("onKeyDown", "Enter", 300);
    b.key("onKeyUp", "Enter", 400);
    b.poll(50, 1900);
    expect(b.log).toEqual([]);
    b.poll(1950, 2000);
    expect(b.log).toEqual(["done"]);
    b.key("onKeyUp", " ", 2100);
    expect(b.log).toEqual(["done"]);
    // And the other way round: Enter held, Space tapped.
    b.key("onKeyDown", "Enter", 3000);
    b.key("onKeyUp", " ", 3500);
    b.key("onKeyUp", "Enter", 4000);
    expect(b.log).toEqual(["done", "early"]);
  });
});

describe("watchWindowForHold (#102 r1: the window listeners the big button adds while held)", () => {
  it("routes pointerup / pointercancel (with their pointerId) and blur, and removes all three on unsubscribe", () => {
    const win = new EventTarget();
    const seen: string[] = [];
    const stop = watchWindowForHold(win, { pointerEnd: (id) => seen.push(`end ${id}`), blur: () => seen.push("blur") });
    const pointer = (type: string, pointerId: number) => win.dispatchEvent(Object.assign(new Event(type), { pointerId }));
    pointer("pointerup", 4);
    pointer("pointercancel", 5);
    win.dispatchEvent(new Event("blur"));
    expect(seen).toEqual(["end 4", "end 5", "blur"]);
    stop();
    pointer("pointerup", 4);
    win.dispatchEvent(new Event("blur"));
    expect(seen).toEqual(["end 4", "end 5", "blur"]);
  });
});

describe("Crank gadget (pointer events through its handlers to onSend)", () => {
  it("CRANK 3 TIMES as three separate one-turn drags sends the running total 1, 2, 3", () => {
    const r = crankRig();
    r.drag(1);
    r.wait(400);
    r.drag(1);
    r.wait(BURST_IDLE_MS - 400);
    r.drag(1);
    expect(r.sent).toEqual([1, 2, 3]);
    expect(r.shown.at(-1)).toBe(3);
  });

  it("one long drag sends once; a grab that adds no whole turn sends nothing", () => {
    const r = crankRig();
    r.drag(3);
    expect(r.sent).toEqual([3]);
    r.crank.down({ clientX: 50, clientY: 10, currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) } });
    r.crank.move({ clientX: 90, clientY: 50 });
    r.crank.up();
    expect(r.sent).toEqual([3]);
  });

  it("after the idle window the count starts over, and the counter drops back to 0", () => {
    const r = crankRig();
    r.drag(2);
    r.wait(BURST_IDLE_MS);
    r.crank.settle();
    expect(r.shown.at(-1)).toBe(0);
    r.drag(1);
    expect(r.sent).toEqual([2, 1]);
  });

  it("Enter / Space turns join the same running count", () => {
    const r = crankRig();
    r.drag(1);
    r.wait(300);
    r.crank.key();
    r.wait(300);
    r.crank.key();
    expect(r.sent).toEqual([1, 2, 3]);
  });

  // PR #61 re-check 4 P2: turns never carry across an order boundary.
  it("warm-up turns made before a 3-turn order appears do not count toward it", () => {
    const r = crankRig();
    r.crank.order("");
    r.drag(1);
    r.wait(200);
    r.drag(1);
    r.wait(200);
    r.crank.order("o7"); // CRANK 3 TIMES pops up mid-window
    expect(r.shown.at(-1)).toBe(0);
    r.drag(1);
    expect(r.sent).toEqual([1, 2, 1]);
  });

  it("a short attempt on an order that expired does not count toward the next one", () => {
    const r = crankRig();
    r.crank.order("o1");
    r.drag(2); // 2 of 3: not enough
    r.wait(200);
    r.crank.order(""); // o1 ran out
    r.wait(200);
    r.crank.order("o2");
    r.drag(1);
    expect(r.sent).toEqual([2, 1]);
    // PR #61 re-check 6 P2: each total names the order it was counted for, so o1's 2 can never score o2.
    expect(r.ids).toEqual(["o1", "o2"]);
  });

  it("every crank total names the order its count belongs to, and none while no order is live", () => {
    const r = crankRig();
    r.drag(1);
    r.wait(BURST_IDLE_MS);
    r.crank.order("o2");
    r.drag(2);
    r.wait(200);
    r.crank.key();
    r.crank.order("o3"); // o2 ended, o3 (same crank) dealt
    r.crank.key();
    expect(r.sent).toEqual([1, 2, 3, 1]);
    expect(r.ids).toEqual([null, "o2", "o2", "o3"]);
  });

  it("after a success, another holder's order on the same crank within the window starts from 0", () => {
    const r = crankRig();
    r.crank.order("o1");
    r.drag(3); // done
    r.wait(100);
    r.crank.order(""); // o1 finished
    r.wait(300);
    r.crank.order("o4"); // someone else shouts for the same crank, well inside 1.5s
    r.drag(1);
    expect(r.sent).toEqual([3, 1]);
  });

  it("an order boundary mid-grab drops the turns already swept in that grab", () => {
    const r = crankRig();
    const box = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
    const at = (deg: number) => ({ clientX: 50 + Math.sin((deg * Math.PI) / 180) * 40, clientY: 50 - Math.cos((deg * Math.PI) / 180) * 40, currentTarget: box });
    r.crank.order("");
    r.crank.down(at(0));
    for (let d = 30; d <= 390; d += 30) r.crank.move(at(d));
    r.crank.order("o9");
    for (let d = 420; d <= 780; d += 30) r.crank.move(at(d));
    r.crank.up();
    expect(r.sent).toEqual([1]);
  });

  it("the phone reads a gadget's live order (and its count only when it holds it too)", () => {
    const st = coop({
      orders: [
        { id: "o3", gadgetId: "g2", ownerSeatId: "me", shownToSeatId: "you", totalMs: 12_000, remainingMs: 9_000 },
        { id: "o4", gadgetId: "g5", ownerSeatId: "me", shownToSeatId: "me", text: "x", want: { kind: "squeeze", count: 4 }, totalMs: 12_000, remainingMs: 5_000 },
      ],
    });
    expect(gadgetOrder(st, "g2")).toEqual({ id: "o3", remainingMs: 9_000, need: undefined });
    expect(gadgetOrder(st, "g5")).toEqual({ id: "o4", remainingMs: 5_000, need: 4 });
    expect(gadgetOrder(st, "g1")).toBeUndefined();
  });
});

describe("Squeeze gadget (its send timer, with fake timers)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const T0 = 1_000_000;
  function squeezeRig() {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const sent: Array<{ n: number; at: number }> = [];
    /** The order each send named, in step with `sent`. */
    const ids: Array<string | null> = [];
    const shown: number[] = [];
    const sq = squeezeHandlers({
      now: () => Date.now(),
      taps: (n) => shown.push(n),
      send: (n, orderId) => {
        sent.push({ n, at: Date.now() - T0 });
        ids.push(orderId);
      },
    });
    return { sq, sent, ids, shown, wait: (ms: number) => vi.advanceTimersByTime(ms) };
  }

  // PR #61 re-check 4 P2: the old timer restarted on every render, so a re-render at 10.7s pushed the send
  // to 12.2s and a correct burst fizzled on a 12s order.
  it("a burst finished at 10.0s on a 12s order sends at 11.5s even when a frame re-renders the phone at 10.7s", () => {
    const r = squeezeRig();
    r.sq.order({ id: "o1", deadline: T0 + 12_000 });
    r.wait(10_000);
    r.sq.tap();
    r.sq.tap();
    r.sq.tap();
    r.wait(700);
    r.sq.order({ id: "o1", deadline: T0 + 12_004 }); // an unrelated room update re-bases the same order
    r.wait(799);
    expect(r.sent).toEqual([]);
    r.wait(1);
    expect(r.sent).toEqual([{ n: 3, at: 11_500 }]);
    expect(r.shown.at(-1)).toBe(3); // the count stands until the order changes
  });

  // PR #61 re-check 5 P2: the cutoff send at 11.70s used to clear the count, so the tap at 11.75s started a
  // new burst of 1 and a 3-squeeze order missed although all three taps landed before 12s.
  for (const [how, need] of [
    ["multiplayer (the count is not on this phone)", undefined],
    ["solo (the phone reads the count)", 3],
  ] as const) {
    it(`${how}: taps at 11.45s, 11.60s and 11.75s on a 12s order all count`, () => {
      const r = squeezeRig();
      r.sq.order({ id: "o1", deadline: T0 + 12_000, need });
      r.wait(11_450);
      r.sq.tap();
      r.wait(150);
      r.sq.tap();
      r.wait(150);
      r.sq.tap();
      r.wait(5_000);
      // The first tap waits for the cutoff (12s − the margin, 11.5s); each tap after it goes at once.
      expect(r.sent).toEqual([
        { n: 1, at: 12_000 - ORDER_DEADLINE_MARGIN_MS },
        { n: 2, at: 11_600 },
        { n: 3, at: 11_750 },
      ]);
      expect(r.sent.every((s) => s.at < 12_000)).toBe(true);
    });
  }

  it("taps spread across a quiet spell keep adding up within one order (3… long pause… 2 sends 3, then 5)", () => {
    const r = squeezeRig();
    r.sq.order({ id: "o1", deadline: T0 + 12_000 });
    for (const gap of [0, 300, 300]) {
      r.wait(gap);
      r.sq.tap();
    }
    r.wait(SQUEEZE_IDLE_MS + 500);
    r.sq.tap();
    r.wait(300);
    r.sq.tap();
    r.wait(SQUEEZE_IDLE_MS);
    expect(r.sent.map((s) => s.n)).toEqual([3, 5]);
    expect(r.shown.at(-1)).toBe(5);
  });

  it("a quiet spell with no new taps sends nothing again, and the count stops at the max", () => {
    const r = squeezeRig();
    r.sq.order({ id: "o1", deadline: T0 + 60_000 });
    for (let i = 0; i < 150; i++) r.sq.tap();
    r.wait(SQUEEZE_IDLE_MS * 3);
    r.sq.order({ id: "o1", deadline: T0 + 60_004 });
    r.wait(SQUEEZE_IDLE_MS);
    expect(r.sent.map((s) => s.n)).toEqual([SQUEEZE_MAX]);
  });

  it("a burst that would end after the deadline is sent just before it", () => {
    const r = squeezeRig();
    r.sq.order({ id: "o1", deadline: T0 + 12_000 });
    r.wait(11_000);
    r.sq.tap();
    r.wait(200);
    r.sq.tap();
    r.wait(5_000);
    expect(r.sent).toEqual([{ n: 2, at: 12_000 - ORDER_DEADLINE_MARGIN_MS }]);
  });

  it("on a solo phone that can read the count, reaching it sends at once", () => {
    const r = squeezeRig();
    r.sq.order({ id: "o1", deadline: T0 + 12_000, need: 3 });
    r.sq.tap();
    r.sq.tap();
    expect(r.sent).toEqual([]);
    r.sq.tap();
    expect(r.sent).toEqual([{ n: 3, at: 0 }]);
  });

  it("with no order the burst still waits out the quiet spell from its last tap", () => {
    const r = squeezeRig();
    r.sq.order(null);
    r.sq.tap();
    r.wait(1_000);
    r.sq.tap();
    r.wait(SQUEEZE_IDLE_MS - 1);
    expect(r.sent).toEqual([]);
    r.wait(1);
    expect(r.sent).toEqual([{ n: 2, at: 1_000 + SQUEEZE_IDLE_MS }]);
  });

  it("a new order drops a half-done burst instead of sending it", () => {
    const r = squeezeRig();
    r.sq.order(null);
    r.sq.tap();
    r.sq.tap();
    r.sq.order({ id: "o2", deadline: T0 + 12_000 });
    expect(r.shown.at(-1)).toBe(0);
    r.wait(2_000);
    expect(r.sent).toEqual([]);
    r.sq.tap();
    r.wait(SQUEEZE_IDLE_MS);
    expect(r.sent.map((s) => s.n)).toEqual([1]);
    expect(r.ids).toEqual(["o2"]);
  });

  // PR #61 re-check 6 P2, the reviewer's seed-89 case on the phone: a total of 3 for o2 is sent naming o2,
  // and when o2 is called off and o3 dealt for the same toy, nothing sent afterwards carries o2's taps or names o2.
  it("each squeeze total names the order it was counted for", () => {
    const r = squeezeRig();
    r.sq.order({ id: "o2", deadline: T0 + 12_000 });
    r.sq.tap();
    r.sq.tap();
    r.sq.tap();
    r.wait(SQUEEZE_IDLE_MS);
    expect(r.sent.map((s) => s.n)).toEqual([3]);
    expect(r.ids).toEqual(["o2"]);
    r.sq.tap(); // a 4th for o2, still queued when o2 ends
    r.sq.order({ id: "o3", deadline: T0 + 14_000 });
    r.wait(SQUEEZE_IDLE_MS * 2);
    expect(r.ids).toEqual(["o2"]);
    r.sq.tap();
    r.sq.tap();
    r.sq.tap();
    r.wait(SQUEEZE_IDLE_MS);
    expect(r.sent.map((s) => s.n)).toEqual([3, 3]);
    expect(r.ids).toEqual(["o2", "o3"]);
  });

  it("taps with no live order send naming no order", () => {
    const r = squeezeRig();
    r.sq.order(null);
    r.sq.tap();
    r.wait(SQUEEZE_IDLE_MS);
    expect(r.ids).toEqual([null]);
  });
});

describe("Dial gadget (seq-acked sends, with fake timers)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const T0 = 1_000_000;
  /**
   * A dial whose server value starts at `start`, over a stand-in for the server's rule (show.rs
   * `apply_input`): a send applies only when its `seq` is above the ack, and the ack becomes that `seq`. Every
   * send then makes a frame. `echo: "auto"` shows each frame to the phone at once; `"manual"` holds them
   * until `deliver()`, so a test can make them late. `drop()` takes the socket down (sends return `false`);
   * `lose(true)` loses sends on the wire (they leave the phone but never reach the server).
   */
  function dialRig(start = 0, { echo = "auto", ack = 0 }: { echo?: "auto" | "manual"; ack?: number } = {}) {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const sent: Array<{ v: number; at: number; orderId: string | null }> = [];
    const seqs: number[] = [];
    const shown: number[] = [];
    const server = { value: start, ack };
    const frames: Array<{ value: number; ack: number }> = [];
    let up = true;
    let lost = false;
    const deliver = (n = frames.length) => {
      for (const f of frames.splice(0, n)) dial.server(f.value, f.ack);
    };
    const dial = dialHandlers(
      {
        now: () => Date.now(),
        shown: (v) => shown.push(v),
        send: (v, orderId, seq) => {
          if (!up) return false;
          sent.push({ v, at: Date.now() - T0, orderId });
          seqs.push(seq);
          if (lost) return true;
          if (seq > server.ack) Object.assign(server, { value: v, ack: seq });
          frames.push({ ...server });
          if (echo === "auto") deliver();
          return true;
        },
      },
      { value: start, ack },
    );
    /** Taps `+` (or `−`) until the dial shows `v`. */
    const tapTo = (v: number) => {
      while (dial.value() !== v) dial.step(v > dial.value() ? 1 : -1);
    };
    return {
      dial,
      sent,
      seqs,
      shown,
      server,
      tapTo,
      deliver,
      drop: () => (up = false),
      lose: (on: boolean) => (lost = on),
      reconnect: () => {
        up = true;
        dial.server(server.value, server.ack); // the snapshot a (re)connected socket gets
      },
      wait: (ms: number) => vi.advanceTimersByTime(ms),
    };
  }

  it("away from any deadline, − / + taps settle into one send 700 ms after the last tap", () => {
    const r = dialRig();
    r.dial.order({ id: "o1", deadline: T0 + 12_000 });
    r.wait(2_000);
    r.tapTo(4);
    r.wait(300);
    r.tapTo(5);
    r.wait(699);
    expect(r.sent).toEqual([]);
    r.wait(1);
    expect(r.sent).toEqual([{ v: 5, at: 3_000, orderId: "o1" }]);
  });

  // #81: the reviewer's repro. A tap at 11.5s on a 12s order showed the right value at once, but the 700 ms
  // settle timer sent it at 12.2s, after the order expired, and the server charged a miss.
  it("a tap at 11.5s on a 12s order sends before the deadline, not at 12.2s", () => {
    const r = dialRig(5);
    r.dial.order({ id: "o1", deadline: T0 + 12_000 });
    r.wait(11_500);
    r.tapTo(6);
    r.wait(5_000);
    expect(r.sent).toEqual([{ v: 6, at: 12_000 - ORDER_DEADLINE_MARGIN_MS, orderId: "o1" }]);
  });

  // PR #82 re-check 1: the frame carrying the order reached the phone 150 ms late (so its deadline ran 150 ms
  // late too) and the send took 150 ms to reach the server. With a 300 ms margin a tap at 11.5s arrived at
  // exactly 12.000s: the phone showed SET: 6, then FIZZLED, and the team lost 3 fuel.
  it("150 ms of frame delay plus 150 ms of upload delay: a tap at 11.5s still reaches the server before 12s", () => {
    const frameLag = 150;
    const uploadLag = 150;
    const r = dialRig();
    r.dial.order({ id: "o1", deadline: T0 + 12_000 + frameLag });
    r.wait(11_500);
    r.tapTo(6);
    r.wait(5_000);
    expect(r.sent.map((s) => s.v)).toEqual([6]);
    expect(r.sent[0].at + uploadLag).toBeLessThan(12_000);
  });

  it(`a value set ${ORDER_DEADLINE_MARGIN_MS} ms (or less) before the deadline sends at once`, () => {
    for (const left of [ORDER_DEADLINE_MARGIN_MS, 100]) {
      const r = dialRig(6);
      r.dial.order({ id: "o1", deadline: T0 + 12_000 });
      r.wait(12_000 - left);
      r.tapTo(7);
      expect(r.sent).toEqual([{ v: 7, at: 12_000 - left, orderId: "o1" }]);
      vi.useRealTimers();
    }
  });

  it("taps that keep coming near the deadline send the latest value before it, then each later tap at once", () => {
    const r = dialRig();
    r.dial.order({ id: "o1", deadline: T0 + 12_000 });
    r.wait(11_000);
    r.tapTo(2);
    r.wait(300);
    r.tapTo(3);
    r.wait(300); // 11.6s: the 11.5s cutoff sent 3
    r.tapTo(4);
    r.wait(300); // 11.9s
    r.tapTo(5);
    r.wait(5_000);
    expect(r.sent).toEqual([
      { v: 3, at: 12_000 - ORDER_DEADLINE_MARGIN_MS, orderId: "o1" },
      { v: 4, at: 11_600, orderId: "o1" },
      { v: 5, at: 11_900, orderId: "o1" },
    ]);
    expect(r.sent.every((s) => s.at < 12_000)).toBe(true);
  });

  it("an order that arrives while a value is queued pulls the send in to its deadline margin", () => {
    const r = dialRig();
    r.dial.order(null);
    r.tapTo(8);
    r.wait(100);
    r.dial.order({ id: "o2", deadline: T0 + 800 });
    r.wait(199);
    expect(r.sent).toEqual([]);
    r.wait(1);
    expect(r.sent).toEqual([{ v: 8, at: 800 - ORDER_DEADLINE_MARGIN_MS, orderId: "o2" }]);
  });

  // PR #82 re-check 1 P3: this test used to claim a re-base never moves the send later. It does: the send
  // follows the deadline, so a frame that re-bases it 150 ms later moves the send 150 ms later, still a full
  // margin before the (re-based) deadline.
  it("a frame re-basing the same order moves a queued send with the deadline, by exactly the re-base", () => {
    const r = dialRig();
    r.dial.order({ id: "o1", deadline: T0 + 12_000 });
    r.wait(11_000);
    r.tapTo(6);
    r.wait(100);
    r.dial.order({ id: "o1", deadline: T0 + 12_150 }); // the next frame says 150 ms more is left
    r.wait(5_000);
    expect(r.sent).toEqual([{ v: 6, at: 12_150 - ORDER_DEADLINE_MARGIN_MS, orderId: "o1" }]);
  });

  it("a knob drag sends at once and drops an older queued tap (it never lands after the drag)", () => {
    const r = dialRig();
    r.dial.order({ id: "o1", deadline: T0 + 12_000 });
    r.tapTo(3);
    r.wait(200);
    r.dial.set(9);
    r.wait(2_000);
    expect(r.sent).toEqual([{ v: 9, at: 200, orderId: "o1" }]);
  });

  it("every send carries a higher seq than the last, and a fresh dial numbers its sends above the server's ack", () => {
    const r = dialRig(3, { ack: T0 + 60_000 }); // e.g. remounted after this phone already sent a lot
    r.dial.order({ id: "o1", deadline: T0 + 12_000 });
    r.wait(11_600);
    r.tapTo(6);
    r.dial.set(2);
    r.tapTo(4);
    expect(r.sent.map((s) => s.v)).toEqual([4, 5, 6, 2, 3, 4]);
    expect(r.seqs[0]).toBeGreaterThan(T0 + 60_000);
    expect(r.seqs.every((s, i) => i === 0 || s > r.seqs[i - 1])).toBe(true);
    expect(r.server).toEqual({ value: 4, ack: r.seqs.at(-1) });
  });

  // PR #82 review A: the echo of an older send arrived between two taps inside the deadline margin. It reset the
  // dial to 4, so the third `+` sent 5 again and the 6 the player tapped to never reached the server.
  it("an echo of a send the phone has moved past never overwrites it: three taps from 3 send 4, 5, 6", () => {
    const r = dialRig(3, { echo: "manual" });
    r.dial.order({ id: "o1", deadline: T0 + 12_000 });
    r.wait(11_710);
    r.dial.step(1);
    r.wait(85); // 11.795s
    r.dial.step(1);
    r.wait(10); // 11.805s: the server reports the first send
    r.deliver(1);
    r.wait(70); // 11.875s
    r.dial.step(1);
    expect(r.sent.map((s) => [s.v, s.at])).toEqual([
      [4, 11_710],
      [5, 11_795],
      [6, 11_875],
    ]);
    expect(r.shown).toEqual([4, 5, 6]);
    r.deliver();
    expect(r.dial.value()).toBe(6);
    expect(r.server.value).toBe(6);
  });

  // PR #82 re-check 1 P2 (ABA): values repeat, so "the server sent back my value" could not tell which send an
  // echo was for. From 6 on an order for 4, −, +, −: the echoes of 5 and 6 landed after the third tap, put 6
  // back on the dial, and the last − sent 5 again (sends 5, 6, 5, 5).
  it("from 6 on an order for 4, −, +, − with late echoes, then −: sends 5, 6, 5, 4 and the dial never jumps back", () => {
    const r = dialRig(6, { echo: "manual" });
    r.dial.order({ id: "o1", deadline: T0 + 12_000 });
    r.wait(11_600);
    r.dial.step(-1);
    r.wait(40);
    r.dial.step(1);
    r.wait(40);
    r.dial.step(-1);
    r.deliver(2); // the echoes of 5 and 6 arrive late
    expect(r.dial.value()).toBe(5);
    r.wait(40);
    r.dial.step(-1);
    expect(r.sent.map((s) => s.v)).toEqual([5, 6, 5, 4]);
    expect(r.shown).toEqual([5, 6, 5, 4]);
    r.deliver();
    expect(r.server.value).toBe(4);
    expect(r.dial.value()).toBe(4);
  });

  it("an older echo during a knob drag leaves the knob where the finger is", () => {
    const r = dialRig(3, { echo: "manual" });
    r.dial.set(4);
    r.dial.set(5);
    r.dial.turn(7);
    r.deliver(1); // the echo of 4
    expect(r.dial.value()).toBe(7);
    r.dial.set(7);
    expect(r.sent.map((s) => s.v)).toEqual([4, 5, 7]);
  });

  it("once the server has applied the phone's latest send, the dial shows the server's value, whatever it is", () => {
    const r = dialRig(3, { echo: "manual" });
    r.dial.set(5);
    r.dial.server(2, r.seqs[0]); // the server applied the send but reports 2 (it has the last word)
    expect(r.dial.value()).toBe(2);
    expect(r.shown.at(-1)).toBe(2);
    r.dial.step(1);
    r.wait(700);
    expect(r.sent.map((s) => s.v)).toEqual([5, 3]);
  });

  // PR #82 re-check 1 P2: the socket dropped the send of 10, yet the phone flashed SET: 10 and kept 10 on the
  // dial. A resync reporting 9 left it at 10, so the server and the phone disagreed and `+` sent nothing.
  it("a dropped send of 10, then a resync at 9: the phone re-sends 10 at once and the dial keeps working", () => {
    const r = dialRig(9);
    r.dial.order({ id: "o1", deadline: T0 + 12_000 });
    r.drop();
    r.dial.set(10);
    expect(r.sent).toEqual([]);
    expect(r.dial.value()).toBe(10); // the player's value stands while it is on its way
    r.wait(300);
    r.reconnect(); // the resync snapshot still says 9
    expect(r.sent).toEqual([{ v: 10, at: 300, orderId: "o1" }]);
    expect(r.server.value).toBe(10);
    r.dial.set(9);
    r.dial.set(10);
    expect(r.sent.map((s) => s.v)).toEqual([10, 9, 10]);
    expect(r.server.value).toBe(10);
  });

  it("a send dropped until its order ends gives way to the server's value, then `+` sends", () => {
    const r = dialRig(9);
    r.dial.order({ id: "o1", deadline: T0 + 12_000 });
    r.drop();
    r.dial.set(10);
    r.wait(12_500);
    r.dial.order(null); // the resync frame says o1 is over (the phone reads a frame's orders before its gadgets)
    expect(r.dial.value()).toBe(9);
    r.reconnect();
    expect(r.dial.value()).toBe(9);
    r.wait(5_000);
    expect(r.sent).toEqual([]); // no more retries for an order that ended
    r.dial.step(1);
    r.wait(DIAL_RESEND_MS);
    expect(r.sent.map((s) => s.v)).toEqual([10]);
    expect(r.server.value).toBe(10);
  });

  it("a send the server never applied is re-sent every second with a new seq until it is, holding the dial meanwhile", () => {
    const r = dialRig(2, { echo: "manual" });
    r.dial.order({ id: "o1", deadline: T0 + 12_000 });
    r.lose(true);
    r.dial.set(7);
    r.wait(DIAL_RESEND_MS - 1);
    expect(r.sent).toHaveLength(1);
    r.dial.server(2, 0); // an unrelated frame: the send is not applied
    expect(r.dial.value()).toBe(7);
    r.lose(false);
    r.wait(1);
    expect(r.sent.map((s) => [s.v, s.at])).toEqual([
      [7, 0],
      [7, DIAL_RESEND_MS],
    ]);
    expect(r.seqs[1]).toBeGreaterThan(r.seqs[0]);
    r.deliver();
    r.wait(DIAL_RESEND_MS * 3);
    expect(r.sent).toHaveLength(2);
    expect(r.dial.value()).toBe(7);
  });

  it("with no order the taps still settle 700 ms after the last one, naming no order", () => {
    const r = dialRig();
    r.dial.order(null);
    r.tapTo(1);
    r.wait(700);
    expect(r.sent).toEqual([{ v: 1, at: 700, orderId: null }]);
  });
});

describe("rules", () => {
  it("#95: the waiting list reads as names, then +N more; held is the server's tank state", () => {
    const w = (seatId: string, name: string) => ({ seatId, name, needsShout: true, needsWork: false });
    const five = [w("a", "Derek"), w("b", "Nana Bot"), w("c", "Cy"), w("d", "Dot"), w("e", "Ed")];
    expect(waitingLine(coop())).toBe("");
    expect(waitingLine(coop({ waitingOn: five.slice(0, 2) }))).toBe("Waiting on: Derek, Nana Bot");
    expect(waitingLine(coop({ waitingOn: five }))).toBe("Waiting on: Derek, Nana Bot, Cy +2 more");
    expect(waitingLine(coop({ waitingOn: five }), 4)).toBe("Waiting on: Derek, Nana Bot, Cy, Dot +1 more");
    expect(myWait(coop({ waitingOn: five }), "c")?.name).toBe("Cy");
    expect(myWait(coop({ waitingOn: five }), "zz")).toBeUndefined();
    // #98: held is the server's tank state, never a guess from the fuel number.
    expect(heldForCrew(coop({ tank: "held", fuel: 99, waitingOn: five }))).toBe(true);
    expect(heldForCrew(coop({ tank: "filling", fuel: 99, waitingOn: five }))).toBe(false);
    expect(heldForCrew(coop({ tank: "full", fuel: 100, advancing: true }))).toBe(false);
    expect(tankOf(coop({ tank: "held" }))).toBe("held");
    // A pre-#98 server sends no `tank`: its beat means full, anything else filling.
    expect(tankOf(coop({ fuel: 99, waitingOn: five }))).toBe("filling");
    expect(tankOf(coop({ fuel: 100, advancing: true }))).toBe("full");
    expect(needYouLine({ needsShout: true, needsWork: true })).toMatch(/shout an order AND work a gadget/);
    expect(needYouLine({ needsShout: true, needsWork: false })).toMatch(/shout your order/);
    expect(needYouLine({ needsShout: false, needsWork: true })).toMatch(/work your gadget/);
  });

  it("#97: a lever shrunk to fit its card needs a pull as long as its own slot; no layout means full size", () => {
    const handle = (slot: number, size: number) => ({ offsetHeight: size, parentElement: { clientHeight: slot } as HTMLElement });
    expect(leverTravel(handle(196, 76))).toBe(LEVER_TRAVEL);
    expect(leverTravel(handle(110, 46))).toBe(64);
    expect(leverTravel(handle(0, 0))).toBe(LEVER_TRAVEL);
    expect(leverTravel({ offsetHeight: 0, parentElement: null })).toBe(LEVER_TRAVEL);
  });

  it("#97: Mission Control's phone layout fits one screen by construction", () => {
    const css = readFileSync(new URL("./save2026.css", import.meta.url), "utf8");
    const rule = (selector: string) => new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()>]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    // The shell is one screen tall and never scrolls; the gadgets take what is left.
    expect(rule(".rr-play-act:has(.s26-play[data-fit])")).toMatch(/height: 100dvh;[\s\S]*overflow: hidden;/);
    expect(rule(".s26-play[data-fit] .s26-gadgets-fit")).toMatch(/flex: 1 1 0;[\s\S]*min-height: 0;[\s\S]*container: s26-gadgets \/ size;/);
    expect(rule(".s26-play[data-fit] .s26-gadget-body")).toMatch(/container: s26-body \/ size;/);
    // Every toy is capped by its card's body in both directions.
    for (const sel of [".s26-play[data-fit] .s26-bigbtn", ".s26-play[data-fit] .s26-squeeze-toy"]) {
      expect(rule(sel)).toMatch(/100cqw, 100cqh/);
    }
    expect(rule(".s26-play[data-fit] .s26-dialbox > .s26-knob")).toMatch(/100cqh, 100cqw - var\(--s26-step\) - var\(--s26-gap\)/);
    expect(rule(".s26-play[data-fit] .s26-lever")).toMatch(/min\(196px, 100cqh\)/);
    // The wanted tag never wraps.
    expect(rule(".s26-wanted")).toMatch(/white-space: nowrap;/);
    // A narrow wire card too short for two socket rows AND the plug drops the plug (a socket tap plugs in).
    expect(css).toMatch(/@container s26-body \(max-width: 299px\) and \(max-height: 160px\) \{\s*\.s26-play\[data-fit\] \.s26-plug-dock \{\s*display: none;/);
  });

  it("#98 review: the NEEDED! tag never covers the gadget's name, in Full or Simple", () => {
    const css = readFileSync(new URL("./save2026.css", import.meta.url), "utf8");
    const rule = (selector: string) => new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()>]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    const px = (block: string, name: string) => Number(new RegExp(`--s26-${name}: (-?\\d+)px;`).exec(block)?.[1] ?? NaN);
    const card = rule(".s26-play[data-fit] .s26-gadget");
    // The tag is a fixed-height box riding the card's top (a font's line height can't grow it), in both modes ...
    expect(rule(".s26-play[data-fit] .s26-wanted")).toMatch(/top: var\(--s26-tag-top\);[\s\S]*box-sizing: border-box;[\s\S]*height: var\(--s26-tag-h\);/);
    const top = px(card, "tag-top");
    const heights = { full: px(card, "tag-h"), simple: px(rule(".s26-play[data-fit][data-simple] .s26-gadget"), "tag-h") };
    expect(top).toBeLessThan(0);
    // ... with room for its text on one line (borders 5px): Full's ~13px, Simple's 18px ...
    expect(heights.full).toBeGreaterThanOrEqual(13 + 5 + 4);
    expect(heights.simple).toBeGreaterThanOrEqual(18 + 5 + 4);
    // ... and the name starts below the tag's bottom edge: the card's top padding is that edge plus a gap.
    expect(card).toMatch(/padding: calc\(var\(--s26-tag-top\) \+ var\(--s26-tag-h\) \+ [1-9]\d*px\) /);
  });

  it("#98 review: a wire card that hides its plug says to tap a color, not to drag the plug", () => {
    expect(wireHow(true)).toBe(GADGET_HOW.wire);
    expect(wireHow(true)).toMatch(/drag/i);
    expect(wireHow(false)).not.toMatch(/drag/i);
    expect(wireHow(false)).toMatch(/tap a color/i);
  });

  it("sends gadget values on the switchboard input and mashes on the vault", () => {
    expect(gadgetInput({ id: "g1" }, 3, 1_764_000_000_000, "o2")).toEqual({
      type: "show-coop-input",
      stage: "switchboard",
      controlId: "g1",
      value: 3,
      missionVisit: 1_764_000_000_000,
      orderId: "o2",
    });
    expect(gadgetInput({ id: "g2" }, true, 5, null)).toEqual({ type: "show-coop-input", stage: "switchboard", controlId: "g2", value: true, missionVisit: 5, orderId: null });
    expect(MASH_INPUT).toEqual({ type: "show-coop-input", stage: "vault", controlId: "mash", value: true });
  });

  it("finds the order a phone holds and the gadgets someone is shouting about", () => {
    const s = coop();
    expect(heldOrder(s, "ann")?.id).toBe("o1");
    expect(heldOrder(s, "bob")).toBeUndefined(); // Bob's phone would hold o2, but Ann's view has no text for it.
    expect([...wantedGadgetIds(s, "ann")]).toEqual(["g2"]);
  });

  it("Simple Mode keeps 2 gadgets, and a wanted one is always among them", () => {
    const s = coop();
    expect(gadgetsForSeat(s, "ann", false).map((g) => g.id)).toEqual(["g1", "g2", "g3", "g4"]);
    expect(gadgetsForSeat(s, "ann", true).map((g) => g.id)).toEqual(["g1", "g2"]);
    const wantsWire = coop({ orders: [{ ...ANN_ORDERS[1]!, gadgetId: "g4" }] });
    expect(gadgetsForSeat(wantsWire, "ann", true).map((g) => g.id)).toEqual(["g1", "g4"]);
    expect(gadgetsForSeat(s, "bob", false)).toEqual([]);
  });

  it("reads fuel, the countdown and the shouty order card", () => {
    expect(fuelOf(coop())).toBe(42);
    expect(fuelOf(coop({ fuel: undefined, power: 70 }))).toBe(70);
    expect(fuelOf(coop({ fuel: 140 }))).toBe(100);
    expect(orderSeconds({ remainingMs: 2001 })).toBe(3);
    expect(orderSeconds({ remainingMs: -5 })).toBe(0);
    expect(orderLeft({ remainingMs: 3000, totalMs: 12000 })).toBeCloseTo(0.25);
    expect(splitOrder(ORDER_TEXT)).toEqual({ who: "Grandpa Bob", what: "CRANK THE TURBO NOODLE 3 TIMES!" });
    expect(splitOrder("JUST DO IT")).toEqual({ who: "", what: "JUST DO IT" });
  });

  it("writes the TV ticker", () => {
    const name = (id: string) => ({ ann: "Aunt Ann", bob: "Grandpa Bob" })[id] ?? "?";
    const [done, miss] = coop().recentOrders!;
    expect(tickerLine(done!, name)).toBe("Grandpa Bob YANKED the Wobble Horn!");
    expect(tickerLine(miss!, name)).toBe("Aunt Ann's Gravy Knob fizzled…");
  });

  it("finds the finished orders a phone held or owned that an earlier frame did not have", () => {
    const recent = [
      { id: "o9", ownerSeatId: "bob", shownToSeatId: "ann", gadgetLabel: "Turbo Noodle", kind: "crank" as const, done: true },
      { id: "o8", ownerSeatId: "ann", shownToSeatId: "bob", gadgetLabel: "Gravy Knob", kind: "dial" as const, done: false },
      { id: "o7", ownerSeatId: "cy", shownToSeatId: "bob", gadgetLabel: "Honk Goose", kind: "squeeze" as const, done: true },
      { id: "o6", ownerSeatId: "bob", shownToSeatId: "ann", gadgetLabel: "Old One", kind: "lever" as const, done: true },
    ];
    const seen = new Set(["o6"]);
    expect(freshOutcomes(recent, seen, "ann")).toEqual([
      { id: "o9", done: true, role: "holder", gadgetLabel: "Turbo Noodle" },
      { id: "o8", done: false, role: "owner", gadgetLabel: "Gravy Knob" },
    ]);
    expect(freshOutcomes(recent, new Set(recent.map((r) => r.id)), "ann")).toEqual([]);
    expect(freshOutcomes(undefined, seen, "ann")).toEqual([]);
    // One phone: holder and owner at once reads as the owner.
    expect(freshOutcomes([{ ...recent[0]!, ownerSeatId: "ann" }], new Set(), "ann")[0]?.role).toBe("owner");
  });

  it("says NAILED IT! or FIZZLED… in big plain words for about 1.5s", () => {
    expect(OUTCOME_FLASH_MS).toBe(1500);
    expect(outcomeCopy({ id: "o1", done: true, role: "owner", gadgetLabel: "Gravy Knob" })).toEqual({ word: "NAILED IT!", line: "You did the Gravy Knob!" });
    expect(outcomeCopy({ id: "o1", done: true, role: "holder", gadgetLabel: "Gravy Knob" }).word).toBe("NAILED IT!");
    expect(outcomeCopy({ id: "o1", done: false, role: "owner", gadgetLabel: "Gravy Knob" })).toEqual({ word: "FIZZLED…", line: "Your Gravy Knob ran out of time." });
    expect(outcomeCopy({ id: "o1", done: false, role: "holder", gadgetLabel: "Gravy Knob" }).word).toBe("FIZZLED…");
    const nailed = renderToStaticMarkup(<OutcomeFlash outcome={{ id: "o1", done: true, role: "holder", gadgetLabel: "Turbo Noodle" }} />);
    expect(nailed).toContain('data-done="true"');
    expect(nailed).toContain("NAILED IT!");
    expect(nailed).toContain('aria-live="assertive"');
    const fizzled = renderToStaticMarkup(<OutcomeFlash outcome={{ id: "o1", done: false, role: "owner", gadgetLabel: "Turbo Noodle" }} />);
    expect(fizzled).not.toContain("data-done");
    expect(fizzled).toContain("FIZZLED…");
  });

  it("the TV honks for a miss at most once every few seconds", () => {
    expect(MISS_HONK_GAP_MS).toBe(3000);
    expect(missHonkDue(null, 0)).toBe(true);
    expect(missHonkDue(1000, 1000 + MISS_HONK_GAP_MS - 1)).toBe(false);
    expect(missHonkDue(1000, 1000 + MISS_HONK_GAP_MS)).toBe(true);
  });

  it("computes vault progress and the team bonus line", () => {
    expect(vaultPercent(coop({ vaultCharge: 30, vaultTarget: 60 }))).toBe(50);
    expect(vaultPercent(coop({ vaultCharge: 90, vaultTarget: 60 }))).toBe(100);
    expect(bonusLine(coop())).toBe("Team vault bonus awarded!");
    expect(bonusLine(coop({ launchForced: true }))).toContain("half bonus");
    expect(bonusLine(coop({ switchboardForced: true }))).toContain("half bonus");
  });
});

describe("Save2026TvStage", () => {
  it("intro: mission briefing", () => {
    const html = tv(show("intro"));
    expect(html).toContain('data-step="intro"');
    expect(html).toContain("SAVE 2026!");
    expect(html).toContain("MISSION CONTROL");
    expect(html).toContain("Shouted Orders");
  });

  it("stage 1 (#95): the TV names who the tank is still waiting on, louder once that is all that holds it", () => {
    const w = (seatId: string, name: string) => ({ seatId, name, needsShout: true, needsWork: true });
    const waitingOn = [w("a", "Derek"), w("b", "Nana Bot"), w("c", "Cy"), w("d", "Dot"), w("e", "Ed"), w("f", "Flo")];
    const filling = tv(show("stage1_switchboard", { gadgets: [], orders: TV_ORDERS, waitingOn }));
    expect(filling).toContain("Waiting on: Derek, Nana Bot, Cy, Dot +2 more");
    expect(filling).not.toContain("data-held");
    const held = tv(show("stage1_switchboard", { gadgets: [], orders: TV_ORDERS, tank: "held", fuel: 99, waitingOn: waitingOn.slice(0, 2) }));
    expect(held).toMatch(/data-testid="save2026-tv-waiting-on" data-held="true"><span>Everyone plays!<\/span> Waiting on: Derek, Nana Bot/);
    expect(tv(show("stage1_switchboard", { gadgets: [], orders: TV_ORDERS }))).not.toContain("save2026-tv-waiting-on");
    expect(tv(show("stage1_switchboard", { gadgets: [], orders: [], fuel: 100, advancing: true, waitingOn }))).not.toContain("save2026-tv-waiting-on");
  });

  // #98 round 2: the TV renders its tank cues from `coopState.tank` alone. Review repro 1: 99% while Filling (it can
  // still drain) has no hold cue. Repro 2: a Full tank never also asks for more orders.
  it("stage 1 (#98): each tank state has exactly its own cue: Filling asks for orders, Held glows, Full celebrates", () => {
    const waitingOn = [
      { seatId: "a", name: "Derek", needsShout: true, needsWork: true },
      { seatId: "b", name: "Nana Bot", needsShout: false, needsWork: true },
    ];
    const at = (tank: "filling" | "held" | "full", over: Partial<CoopState> = {}) =>
      tv(show("stage1_switchboard", { gadgets: [], orders: TV_ORDERS, tank, waitingOn, ordersToFill: 12, ...over }));
    const filling = at("filling", { fuel: 99, ordersDone: 13, ordersMissed: 3 });
    expect(filling).toContain("Fill it with 12 orders!");
    expect(filling).toContain("Waiting on: Derek, Nana Bot");
    expect(filling).not.toContain("data-held");
    expect(filling).not.toContain("TANK FULL!");
    expect(filling).not.toContain('data-full="true"');
    const held = at("held", { fuel: 99 });
    expect(held).toMatch(/data-testid="save2026-tv-waiting-on" data-held="true"><span>Everyone plays!<\/span> Waiting on: Derek, Nana Bot/);
    expect(held).not.toContain("Fill it with");
    expect(held).not.toContain("TANK FULL!");
    const full = at("full", { fuel: 100, advancing: true, orders: [], waitingOn: [], ordersDone: 12, ordersToFill: 13 });
    expect(full).toContain("TANK FULL!");
    expect(full).toContain('data-full="true"');
    expect(full).not.toContain("Fill it with");
    expect(full).not.toContain("save2026-tv-waiting-on");
  });

  it("stage 1: fuel tank, who is shouting at whom with a countdown, and the ticker", () => {
    const html = tv(show("stage1_switchboard", { gadgets: [], orders: TV_ORDERS }));
    expect(html).toContain('data-testid="save2026-fuel" data-value="42"');
    expect(html).toContain("Rocket fuel 42%");
    expect(html).toMatch(/<b>Aunt Ann<\/b><span> is shouting at <b>Grandpa Bob<\/b>/);
    expect(html).toContain("9s");
    expect(html).toMatch(/data-urgent="true" data-order="o2"/);
    expect(html).toContain("Grandpa Bob YANKED the Wobble Horn!");
    expect(html).toContain("fizzled");
    expect(html).toMatch(/<b class="rr-numeral">5<\/b> done/);
    expect(html).not.toContain("Switchboard");
  });

  it("stage 1: a crowded room shows the 6 most urgent holders and +N more", () => {
    const many: CoopOrder[] = Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, gadgetId: `g${i}`, ownerSeatId: "bob", shownToSeatId: "ann", totalMs: 12000, remainingMs: 12000 - i * 1000 }));
    const html = tv(show("stage1_switchboard", { gadgets: [], orders: many }));
    expect(html.match(/class="s26-holder"/g)).toHaveLength(6);
    expect(html).toContain("+3 more shouting!");
    expect(html).toContain('data-order="m8"');
    expect(html).not.toContain('data-order="m0"');
  });

  it("stage 1: the TV never shows order text or anyone's gadgets", () => {
    // Even handed a phone's view by mistake, the TV renders no text and no gadget.
    const html = tv(show("stage1_switchboard"));
    expect(html).not.toContain("TURBO NOODLE");
    expect(html).not.toContain("CRANK");
    expect(html).not.toContain("save2026-gadget-");
    expect(html).not.toContain("Fancy Mitten");
  });

  it("stage 1: a full tank shows the TANK FULL banner", () => {
    const html = tv(show("stage1_switchboard", { fuel: 100, orders: [], advancing: true }));
    expect(html).toContain('data-testid="save2026-advancing"');
    expect(html).toContain("TANK FULL!");
    expect(html).toContain('data-full="true"');
  });

  it("stage 2: vault charge and lit contributor badges", () => {
    const html = tv(show("stage2_vault_launch", { vaultCharge: 24, vaultTarget: 60, contributorSeatIds: ["bob"] }));
    expect(html).toContain('aria-valuenow="24"');
    expect(html).toContain("/ 60");
    expect(html).toMatch(/data-lit="true" data-member="bob"/);
    expect(html).not.toMatch(/data-lit="true" data-member="ann"/);
    expect(html).toContain("Everyone mash LAUNCH 2026!");
  });

  it("launched: celebration, roster and team bonus", () => {
    const html = tv(show("launched", { launched: true, vaultCharged: true, vaultCharge: 60, contributorSeatIds: ["ann", "bob", "cy"] }));
    expect(html).toContain("2026 SAVED!");
    // The static emoji became an illustrated SVG rocket liftoff: flame, smoke, sunburst and confetti.
    expect(html).not.toContain("SAVED! 🚀");
    expect(html).toContain('data-testid="save2026-rocket"');
    for (const part of ["s26-flame", "s26-smoke", "s26-sunburst", "s26-confetti", "s26-rocket-fly"]) expect(html).toContain(part);
    expect(html).toContain("Team vault bonus awarded!");
    expect(html).not.toMatch(/\+\d/);
    expect(html).toContain("Grandpa Bob");
    expect(html).toContain("Cousin Cy");
    expect(html).not.toContain('data-testid="save2026-forced"');
  });

  it("launched by Force Launch: half bonus and a playful note", () => {
    const html = tv(show("launched", { launched: true, launchForced: true, contributorSeatIds: ["ann"] }));
    expect(html).toContain("Forced launch — half bonus awarded!");
    expect(html).toContain('data-testid="save2026-forced"');
    expect(html).toContain("nudge");
  });
});

describe("Save2026PlayView", () => {
  it("intro: a short heads-up", () => {
    expect(play(show("intro"))).toContain("MISSION CONTROL!");
  });

  it("stage 1: a shouty order card for someone else's gadget, with a fuse", () => {
    const html = play(show("stage1_switchboard"), "ann");
    expect(html).toContain('data-testid="save2026-order"');
    expect(html).toContain("SHOUT THIS!");
    expect(html).toContain("Grandpa Bob:");
    expect(html).toContain("CRANK THE TURBO NOODLE 3 TIMES!");
    expect(html).toContain("--s26-fuse-left:0.75");
    expect(html).toContain("9s");
  });

  it("stage 1 on one phone: the card says DO THIS! (nobody to shout at)", () => {
    const solo = { ...ANN_ORDERS[0]!, gadgetId: "g1", ownerSeatId: "ann", text: "Aunt Ann: CRANK THE TURBO NOODLE 3 TIMES!" };
    expect(isSoloOrder(solo)).toBe(true);
    expect(isSoloOrder(ANN_ORDERS[0]!)).toBe(false);
    const html = play(show("stage1_switchboard", { orders: [solo] }), "ann");
    expect(html).toContain("DO THIS!");
    expect(html).not.toContain("SHOUT THIS!");
    expect(html).not.toContain("Aunt Ann:");
    expect(html).toContain("CRANK THE TURBO NOODLE 3 TIMES!");
  });

  it("stage 1: the dial's ring numbers are big enough to read (Simple Mode bigger still)", () => {
    const css = readFileSync(new URL("./save2026.css", import.meta.url), "utf8");
    const size = (selector: string) => Number(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, "\\$&")} \\{[^}]*font-size: (\\d+)px`).exec(css)?.[1] ?? 0);
    expect(size(".s26-knob-num")).toBeGreaterThanOrEqual(14);
    expect(size(".s26-play[data-simple] .s26-knob-num")).toBeGreaterThanOrEqual(16);
    // #97: the current number turns coral but never grows, so it can't run into its neighbours on the ring.
    expect(size(".s26-knob-num[data-on]")).toBe(0);
    expect(size(".s26-play[data-simple] .s26-knob-num[data-on]")).toBeLessThanOrEqual(size(".s26-play[data-simple] .s26-knob-num"));
  });

  it("stage 1: renders all six kinds of gadget, each worked by touch", () => {
    const all = [
      ...ANN_GADGETS,
      gadget("g5", "ann", "big_button", "Panic Pudding"),
      gadget("g6", "ann", "squeeze", "Honk Goose"),
    ];
    const html = play(show("stage1_switchboard", { gadgets: all }), "ann");
    for (const g of all) expect(html).toContain(`data-testid="save2026-gadget-${g.id}"`);
    for (const k of ["crank", "lever", "big_button", "squeeze", "dial", "wire"]) expect(html).toContain(`data-kind="${k}"`);
    expect(html).toContain("Spin the handle");
    expect(html).toContain("Hold 2 seconds");
    // The dial starts where the server says, and the wire shows color names as text (not color alone).
    expect(html).toMatch(/data-testid="save2026-dial-g3">4</);
    for (const c of ["RED", "BLUE", "GREEN"]) expect(html).toContain(c);
    expect(html).not.toContain('type="range"');
  });

  it("stage 1: a gadget someone is shouting about wobbles, but its owner never sees the order", () => {
    const html = play(show("stage1_switchboard"), "ann");
    expect(html).toContain('data-testid="save2026-wanted-g2"');
    expect(html).toContain("SOMEONE NEEDS THIS!");
    expect(html).not.toContain('data-testid="save2026-wanted-g1"');
  });

  it("stage 1 (#97): the wanted tag carries a short form for a narrow card, the full words for a wide one", () => {
    const html = play(show("stage1_switchboard"), "ann");
    expect(html).toMatch(/data-testid="save2026-wanted-g2"><span class="s26-wanted-long">SOMEONE NEEDS THIS!<\/span><span class="s26-wanted-short" aria-hidden="true">NEEDED!<\/span>/);
  });

  it("stage 1 (#97): Mission Control asks the shell for one screen; the other steps do not", () => {
    expect(play(show("stage1_switchboard"), "ann")).toContain('data-fit="true"');
    expect(play(show("stage1_switchboard"), "ann", true)).toContain('data-fit="true"');
    expect(play(show("stage2_vault_launch"), "ann")).not.toContain("data-fit");
    expect(play(show("intro"), "ann")).not.toContain("data-fit");
  });

  /** The page's visible text (tags dropped). */
  const text = (html: string) => html.replace(/<[^>]*>/g, "");

  it("stage 1 (#95): a phone the rocket still needs says what to do, Simple Mode included", () => {
    const waitingOn = [
      { seatId: "ann", name: "Aunt Ann", needsShout: true, needsWork: true },
      { seatId: "bob", name: "Bob", needsShout: false, needsWork: true },
    ];
    for (const simple of [false, true]) {
      const html = play(show("stage1_switchboard", { waitingOn }), "ann", simple);
      expect(html).toContain('data-testid="save2026-need-you"');
      expect(text(html)).toContain("Rocket needs YOU: shout an order AND work a gadget!");
      // #97: a short screen hides only the lead, keeping the ask on one line.
      expect(html).toContain('<span class="s26-needyou-lead">Rocket needs </span>YOU: shout an order AND work a gadget!');
      expect(html).not.toContain('data-testid="save2026-waiting-on"');
    }
    expect(text(play(show("stage1_switchboard", { waitingOn }), "bob"))).toContain("Rocket needs YOU: work your gadget when it wobbles!");
    // Ann has done her part: nothing to nag about while the tank is still filling.
    const done = play(show("stage1_switchboard", { waitingOn: waitingOn.slice(1) }), "ann");
    expect(done).not.toContain('data-testid="save2026-need-you"');
    expect(done).not.toContain('data-testid="save2026-waiting-on"');
  });

  it("stage 1 (#95): a held tank tells everyone else who it is waiting on", () => {
    const waitingOn = [{ seatId: "bob", name: "Bob", needsShout: true, needsWork: false, offline: true }];
    const html = play(show("stage1_switchboard", { tank: "held", fuel: 99, waitingOn }), "ann");
    expect(html).toMatch(/data-testid="save2026-waiting-on">Waiting on: Bob</);
    expect(text(play(show("stage1_switchboard", { fuel: 99, waitingOn }), "bob"))).toContain("Rocket needs YOU: shout your order out loud!");
    // Once the tank is full and the beat runs, nobody is nagged.
    const full = play(show("stage1_switchboard", { fuel: 100, advancing: true, orders: [], waitingOn }), "bob");
    expect(full).not.toContain("s26-needyou");
  });

  it("stage 1: no held order means a watch-your-gadgets hint", () => {
    const html = play(show("stage1_switchboard", { orders: [ANN_ORDERS[1]!] }), "ann");
    expect(html).not.toContain('data-testid="save2026-order"');
    expect(html).toContain("No order for you right now");
  });

  it("stage 1: a phone with no gadgets becomes the Shouter", () => {
    const html = play(show("stage1_switchboard", { gadgets: [] }), "ann");
    expect(html).toContain('data-testid="save2026-mission-control"');
    expect(html).toContain("You&#x27;re the Shouter");
  });

  it("stage 1 Simple Mode: two gadgets and the simple flag", () => {
    const html = play(show("stage1_switchboard"), "ann", true);
    expect(html).toContain('data-simple="true"');
    expect(html.match(/data-testid="save2026-gadget-/g)).toHaveLength(2);
  });

  it("stage 1 (#98): a phone shows the waiting line only while Held, and TANK FULL only when Full", () => {
    const waitingOn = [{ seatId: "bob", name: "Grandpa Bob", needsShout: true, needsWork: true }];
    const filling = play(show("stage1_switchboard", { tank: "filling", fuel: 99, waitingOn }), "ann");
    expect(filling).not.toContain("save2026-waiting-on");
    expect(filling).not.toContain("TANK FULL!");
    const held = play(show("stage1_switchboard", { tank: "held", fuel: 99, waitingOn }), "ann");
    expect(held).toContain('data-testid="save2026-waiting-on"');
    expect(held).toContain("Waiting on: Grandpa Bob");
    expect(held).not.toContain("TANK FULL!");
    expect(play(show("stage1_switchboard", { tank: "held", fuel: 99, waitingOn }), "bob")).toContain('data-testid="save2026-need-you"');
    const full = play(show("stage1_switchboard", { tank: "full", fuel: 100, advancing: true, orders: [] }), "ann");
    expect(full).toContain("TANK FULL!");
    expect(full).not.toContain("save2026-waiting-on");
  });

  it("stage 1: a full tank tells phones to keep their hands off", () => {
    const html = play(show("stage1_switchboard", { fuel: 100, advancing: true, orders: [] }), "ann");
    expect(html).toContain("TANK FULL!");
    expect(html).toContain('data-advancing="true"');
    expect(html).not.toContain("SOMEONE NEEDS THIS!");
  });

  it("stage 2: one giant LAUNCH button", () => {
    const html = play(show("stage2_vault_launch", { vaultCharge: 10 }));
    expect(html).toContain("🚀 LAUNCH 2026!");
    expect(html).toContain('data-testid="save2026-launch"');
    expect(html).toMatch(/data-testid="save2026-play-charge">10 \/ 60/);
  });

  it("stage 2: a charged vault locks the button", () => {
    const html = play(show("stage2_vault_launch", { vaultCharge: 60, vaultCharged: true }));
    expect(html).toContain("CHARGED!");
    expect(html).toContain('data-locked="true"');
    expect(html).toContain("liftoff in a second");
  });

  it("launched: contributors see their bonus", () => {
    expect(play(show("launched", { launched: true, contributorSeatIds: ["ann"] }), "ann")).toContain("Team vault bonus awarded!");
    expect(play(show("launched", { launched: true, contributorSeatIds: ["ann"] }), "bob")).toContain("Mash harder next year!");
  });
});
