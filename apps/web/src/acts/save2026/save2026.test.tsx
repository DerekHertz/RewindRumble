import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CoopSquad, CoopState, LobbyPlayer, LobbySnapshot, ShowReaction, ShowRoomClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { save2026Module, Save2026PlayView, Save2026TvStage } from "./index";
import {
  SafetyPad,
  crankControl,
  holdPadHandlers,
  leverTravel,
  LEVER_TRAVEL,
  pumpControl,
  sliderControl,
  sliderUi,
  sliderPointerHandlers,
  sliderTravel,
  SLIDER_TRAVEL,
  switchesControl,
  watchWindowForHold,
} from "./Controls";
import {
  allFlipped,
  angleAround,
  angleDelta,
  crankGrab,
  crankMove,
  crankTurns,
  createHold,
  flipSwitch,
  HOLD_MS,
  holdDone,
  holdProgress,
  leverProgress,
  leverYanked,
  PUMP_TAPS,
  pumpFull,
  pumpTap,
  SLIDER_LOCK,
  sliderLocked,
  sliderProgress,
  SWITCH_COUNT,
  switchesOff,
} from "./gestures";
import {
  bonusLine,
  canPress,
  CONTROL_CALL,
  CONTROL_ICON,
  CONTROL_LABEL,
  CONTROL_KINDS,
  faceFor,
  faceState,
  fuelOf,
  heldForCrew,
  INTRO_PICTURE,
  MASH_INPUT,
  mySquad,
  playModeInput,
  pressKey,
  SPUTTER_SFX_GAP_MS,
  sputterSfxDue,
  squadInput,

  tankOf,
  vaultPercent,
  waitingLine,
  windowFraction,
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
    occupant: 1,
  };
}

const PLAYERS = [player("ann", "Aunt Ann"), player("bob", "Grandpa Bob"), player("cy", "Cousin Cy", false), player("dee", "Dee")];
const VISIT = 1_764_000_000_000;

function squad(id: string, control: CoopSquad["control"], members: Array<[string, string, boolean?]>, over: Partial<CoopSquad> = {}): CoopSquad {
  return {
    id,
    control,
    orderKind: "sequence", holdingLost: false,
    members: members.map(([seatId, name, acted]) => ({ seatId, name, control, holder: false, acted: acted ?? false })),
    attempt: 1,
    phase: "open",
    windowMs: 2500,
    ...over,
  };
}

/** Two successive deals: Ann + Bob on the lever, Cy + Dee on the crank. */
const SQUADS: CoopSquad[] = [
  squad("q1", "lever", [
    ["ann", "Aunt Ann"],
    ["bob", "Grandpa Bob"],
  ]),
  squad("q2", "crank", [
    ["cy", "Cousin Cy"],
    ["dee", "Dee"],
  ]),
];

function coop(over: Partial<CoopState> = {}): CoopState {
  return {
    orders: [{ ...SQUADS[0]!, members: SQUADS.flatMap(q => q.members) }],
    missionVisit: VISIT,
    fuel: 42,
    fuelTarget: 100,
    tasksDone: 5,
    tasksMissed: 1,
    tasksToFill: 12,
    tank: "filling",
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
    roomVersion: 0,
    pauseVersion: 0,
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

/** The words a player reads: the markup without its tags, aria and test attributes. */
function visibleText(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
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
  it("registers the Act 3 phase with both views", () => {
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
    let g = crankGrab(0, 0, 0, -50);
    for (let i = 1; i <= 30; i++) {
      const a = (i * 30 * Math.PI) / 180;
      g = crankMove(g, Math.sin(a) * 50, -Math.cos(a) * 50);
    }
    expect(crankTurns(g)).toBe(2);
    let back = crankGrab(0, 0, 0, -50);
    for (let i = 1; i <= 13; i++) {
      const a = (-i * 30 * Math.PI) / 180;
      back = crankMove(back, Math.sin(a) * 50, -Math.cos(a) * 50);
    }
    expect(crankTurns(back)).toBe(1);
    expect(crankMove(crankGrab(0, 0, 0, -50), 0, 50).total).toBe(0);
  });

  it("lever: a pull past the catch counts; a nudge does not", () => {
    expect(leverProgress(100, 160, 120)).toBeCloseTo(0.5);
    expect(leverProgress(100, 40, 120)).toBe(0);
    expect(leverProgress(100, 400, 120)).toBe(1);
    expect(leverYanked(leverProgress(100, 160, 120))).toBe(false);
    expect(leverYanked(leverProgress(100, 190, 120))).toBe(true);
  });

  it("hold pad: only a full 2-second hold counts, once, even when let go between polls", () => {
    expect(holdProgress(1000, 2000)).toBeCloseTo(0.5);
    expect(holdDone(1000, 2999)).toBe(false);
    expect(holdDone(1000, 3000)).toBe(true);
    const hold = createHold();
    expect(hold.press(1000)).toBe(true);
    expect(hold.press(1010)).toBe(false);
    expect(hold.poll(2990)).toBe("holding");
    expect(hold.release(3001)).toBe("done");
    expect(hold.release(3060)).toBe("idle");
    hold.press(5000);
    expect(hold.release(6999)).toBe("early");
  });

  it("a lever shrunk to fit its screen needs a pull as long as its own slot; no layout means full size", () => {
    const handle = (slot: number, size: number) => ({ offsetHeight: size, parentElement: { clientHeight: slot } as HTMLElement });
    expect(leverTravel(handle(196, 76))).toBe(LEVER_TRAVEL);
    expect(leverTravel(handle(110, 46))).toBe(64);
    expect(leverTravel({ offsetHeight: 0, parentElement: null })).toBe(LEVER_TRAVEL);
  });
});

/**
 * #102 on the #112 hold pad: the hold reset while a finger was still on it (iPhone). The pad's props are fired the
 * way a phone fires them: the finger drifting off the pad (or the card re-laying out under a still finger) fires
 * pointerleave; a second finger fires its own pointerdown / pointerup / pointercancel.
 */
describe("Shared Orders hold pad (#102: a held finger keeps holding)", () => {
  /** `capture`: how the button's `setPointerCapture` behaves (`"absent"`, `"throws"`, or it works). */
  function setup(capture: "ok" | "absent" | "throws" = "ok") {
    let now = 0;
    const log: string[] = [];
    let ticking = false;
    const fill: number[] = [];
    /** The window: listeners live while a hold is live (`null`: none). */
    let win: { pointerEnd(id: number): void; blur(): void } | null = null;
    let watches = 0;
    const h = holdPadHandlers({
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

  it("r1: the button losing focus does not end a finger's hold", () => {
    const b = setup();
    b.fire("onPointerDown", 1, 0);
    b.fire("onBlur", 0, 300);
    b.poll(50, 2000);
    expect(b.log).toEqual(["done"]);
  });

  it("PR #138: a finger's hold is cancelled, never sent, when the page goes away (window blur / tab hidden)", () => {
    const b = setup();
    b.fire("onPointerDown", 1, 0);
    b.poll(50, 350);
    // The tab is switched mid-hold: no pointerup ever reaches the page.
    b.onWindow("blur", 400);
    expect(b.log).toEqual(["early"]);
    expect(b.isTicking()).toBe(false);
    expect(b.isWatching()).toBe(false);
    b.poll(2600, 3000);
    expect(b.log, "no credit at >=2s after the page went away").toEqual(["early"]);
    // Back on the page, a fresh hold still works.
    b.fire("onPointerDown", 1, 4000);
    b.poll(4050, 6000);
    expect(b.log).toEqual(["early", "done"]);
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

describe("Shared Orders hold pad: only a live pad starts a hold", () => {
  it("a press while the squad is not open (or this phone already acted) starts nothing and sends nothing", () => {
    let now = 0;
    let live = false;
    const log: string[] = [];
    const h = holdPadHandlers({ now: () => now, canStart: () => live, ticking: () => {}, progress: () => {}, done: () => log.push("done"), early: () => log.push("early") });
    const p = h.props as Record<string, (e: unknown) => void>;
    p.onPointerDown!({ pointerId: 1, currentTarget: {} });
    now = 2500;
    h.tick();
    p.onPointerUp!({ pointerId: 1, currentTarget: {} });
    expect(log).toEqual([]);
    live = true;
    p.onPointerDown!({ pointerId: 2, currentTarget: {} });
    now = 4500;
    h.tick();
    expect(log).toEqual(["done"]);
  });
});

describe("watchWindowForHold (#102 r1: the window listeners the hold pad adds while held)", () => {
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

  it("PR #138: the document turning hidden (visibilitychange) is the page going away too; visible again is not", () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const seen: string[] = [];
    const stop = watchWindowForHold(win, { pointerEnd: (id) => seen.push(`end ${id}`), blur: () => seen.push("away") }, doc);
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toEqual([]);
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toEqual(["away"]);
    stop();
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toEqual(["away"]);
  });
});

describe("crank control (its pointer handlers)", () => {
  /** A 100px crank at (0, 0); `fire` counts the sends. */
  function rig() {
    let fired = 0;
    const spins: number[] = [];
    const crank = crankControl({ spin: (d) => spins.push(d), fire: () => (fired += 1) });
    const box = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
    const at = (deg: number) => {
      const a = (deg * Math.PI) / 180;
      return { clientX: 50 + Math.sin(a) * 40, clientY: 50 - Math.cos(a) * 40, currentTarget: box };
    };
    const sweep = (to: number, from = 0) => {
      crank.down(at(from));
      for (let d = from + 30; d <= to; d += 30) crank.move(at(d));
    };
    return { crank, sweep, at, fired: () => fired, spins };
  }

  it("fires the moment one full turn is done, not on release, and only once per grab", () => {
    const r = rig();
    r.sweep(330);
    expect(r.fired()).toBe(0);
    r.crank.move(r.at(375));
    expect(r.fired()).toBe(1);
    r.sweep(720 + 30);
    expect(r.fired()).toBe(2);
    r.crank.up();
    expect(r.fired()).toBe(2);
  });

  it("a part turn released early fires nothing; Enter / Space fires at once", () => {
    const r = rig();
    r.sweep(180);
    r.crank.up();
    expect(r.fired()).toBe(0);
    r.crank.key();
    expect(r.fired()).toBe(1);
    expect(r.spins.at(-1)).toBe(360);
  });
});

describe("DER-75 pump, switches and slider gestures", () => {
  it("pump: each tap adds one bar up to 5; the fifth is full", () => {
    expect(PUMP_TAPS).toBe(5);
    let n = 0;
    const seen: boolean[] = [];
    for (let i = 0; i < 6; i++) {
      n = pumpTap(n);
      seen.push(pumpFull(n));
    }
    expect(n).toBe(5);
    expect(seen).toEqual([false, false, false, false, true, true]);
  });

  it("switches: three start off, a flip turns one on (and never off), all three on is done", () => {
    expect(SWITCH_COUNT).toBe(3);
    let on = switchesOff();
    expect(on).toEqual([false, false, false]);
    on = flipSwitch(on, 1);
    expect(on).toEqual([false, true, false]);
    expect(flipSwitch(on, 1)).toEqual(on);
    expect(flipSwitch(on, 7)).toEqual(on);
    expect(allFlipped(on)).toBe(false);
    expect(allFlipped(flipSwitch(flipSwitch(on, 0), 2))).toBe(true);
  });

  it("slider: progress follows the drag from where the knob sits, clamped; 85% locks", () => {
    expect(SLIDER_LOCK).toBe(0.85);
    expect(sliderProgress(100, 160, 120)).toBe(0.5);
    expect(sliderProgress(100, 40, 120)).toBe(0);
    expect(sliderProgress(100, 400, 120)).toBe(1);
    expect(sliderProgress(100, 130, 120, 0.5)).toBe(0.75);
    expect(sliderProgress(100, 130, 0, 0.25)).toBe(0.25);
    expect(sliderLocked(0.84)).toBe(false);
    expect(sliderLocked(0.85)).toBe(true);
  });
});

describe("DER-75 control handlers", () => {
  it("pump: the fifth live tap fires once; taps while not live never count", () => {
    let live = false;
    let fired = 0;
    const bars: number[] = [];
    const pump = pumpControl({ pumps: (n) => bars.push(n), fire: () => void (fired += 1), canPump: () => live });
    pump.tap();
    expect(bars).toEqual([]);
    live = true;
    for (let i = 0; i < 4; i++) pump.tap();
    expect(fired).toBe(0);
    pump.tap();
    expect(fired).toBe(1);
    pump.tap();
    expect(fired).toBe(1);
    expect(bars).toEqual([1, 2, 3, 4, 5]);
  });

  it("switches: flipping all three fires once; repeats and dead flips do nothing", () => {
    let live = true;
    let fired = 0;
    const states: boolean[][] = [];
    const panel = switchesControl({ flipped: (on) => states.push(on), fire: () => void (fired += 1), canFlip: () => live });
    panel.flip(2);
    panel.flip(2);
    live = false;
    panel.flip(0);
    live = true;
    panel.flip(0);
    expect(fired).toBe(0);
    panel.flip(1);
    expect(fired).toBe(1);
    panel.flip(1);
    expect(fired).toBe(1);
    expect(states).toEqual([
      [false, false, true],
      [true, false, true],
      [true, true, true],
    ]);
  });

  const slider = (live = () => true) => {
    let fired = 0;
    const at: number[] = [];
    const s = sliderControl({ slide: (p) => at.push(p), fire: () => void (fired += 1), canSlide: live });
    return { s, at, fired: () => fired };
  };

  it("slider: a drag past 85% locks at the end and fires once, mid-drag", () => {
    const r = slider();
    r.s.down(10, 100);
    r.s.move(60);
    expect(r.at.at(-1)).toBe(0.5);
    r.s.move(96);
    expect(r.fired()).toBe(1);
    expect(r.at.at(-1)).toBe(1);
    r.s.move(20);
    r.s.up();
    r.s.down(10, 100);
    r.s.move(200);
    expect(r.fired()).toBe(1);
    expect(r.at.at(-1)).toBe(1);
  });

  it("slider: let go short and it springs back; a dead slider never moves", () => {
    const r = slider();
    r.s.down(0, 100);
    r.s.move(80);
    r.s.up();
    expect(r.at.at(-1)).toBe(0);
    expect(r.fired()).toBe(0);
    const dead = slider(() => false);
    dead.s.down(0, 100);
    dead.s.move(100);
    expect(dead.s.key("Enter")).toBe(false);
    expect(dead.at).toEqual([]);
    expect(dead.fired()).toBe(0);
  });

  it("slider: ArrowRight nudges a quarter (the fourth locks), ArrowLeft backs off, Enter slides all the way", () => {
    const r = slider();
    expect(r.s.key("ArrowRight")).toBe(true);
    expect(r.s.key("ArrowRight")).toBe(true);
    expect(r.s.key("ArrowLeft")).toBe(true);
    expect(r.at).toEqual([0.25, 0.5, 0.25]);
    expect(r.s.key("a")).toBe(false);
    r.s.key("ArrowRight");
    r.s.key("ArrowRight");
    expect(r.fired()).toBe(0);
    r.s.key("ArrowRight");
    expect(r.fired()).toBe(1);
    expect(r.at.at(-1)).toBe(1);
    expect(r.s.key("Enter")).toBe(false);
    const e = slider();
    e.s.key("Enter");
    expect([e.fired(), e.at]).toEqual([1, [1]]);
  });

  it("slider: travel is the track less the knob, or the default with no layout", () => {
    expect(sliderTravel({ clientWidth: 300 }, { offsetWidth: 100 })).toBe(200);
    expect(sliderTravel(null, null)).toBe(SLIDER_TRAVEL);
    expect(sliderTravel({ clientWidth: 50 }, { offsetWidth: 100 })).toBe(SLIDER_TRAVEL);
  });
});

describe("PR #155 Codex: a dropped send leaves the pump, switches and slider retryable", () => {
  /** A fire whose first `drops` sends do not go through (`sendShow` returned `false`). */
  const flaky = (drops: number) => {
    let calls = 0;
    return { fire: () => ++calls > drops, calls: () => calls };
  };

  it("pump: a fifth tap whose send dropped keeps the pump full; the next tap sends, then it is spent", () => {
    const f = flaky(1);
    const bars: number[] = [];
    const pump = pumpControl({ pumps: (n) => bars.push(n), fire: f.fire });
    for (let i = 0; i < PUMP_TAPS; i++) pump.tap();
    expect(f.calls()).toBe(1);
    pump.tap();
    expect(f.calls()).toBe(2);
    pump.tap();
    expect(f.calls()).toBe(2);
    expect(bars).toEqual([1, 2, 3, 4, 5]);
  });

  it("slider component wiring: Enter whose send dropped springs back unlocked; a second Enter reaches fire again", () => {
    const f = flaky(1);
    const at: number[] = [];
    let snaps = 0;
    const s = sliderControl(sliderUi((p) => at.push(p), () => void (snaps += 1), { current: { fire: f.fire, live: true } }));
    expect(s.key("Enter")).toBe(true);
    expect(f.calls()).toBe(1);
    expect(at.at(-1)).toBe(0);
    expect(s.key("Enter")).toBe(true);
    expect(f.calls()).toBe(2);
    expect(at.at(-1)).toBe(1);
    expect(s.key("Enter")).toBe(false);
    expect(f.calls()).toBe(2);
    expect(snaps).toBe(2);
  });

  it("switches: a third flip whose send dropped leaves all three on; flipping any switch sends again, then it is spent", () => {
    const f = flaky(2);
    const states: boolean[][] = [];
    const panel = switchesControl({ flipped: (on) => states.push(on), fire: f.fire });
    panel.flip(0);
    panel.flip(1);
    panel.flip(2);
    expect(f.calls()).toBe(1);
    panel.flip(0);
    expect(f.calls()).toBe(2);
    panel.flip(7);
    expect(f.calls()).toBe(2);
    panel.flip(1);
    expect(f.calls()).toBe(3);
    panel.flip(2);
    expect(f.calls()).toBe(3);
    expect(states).toHaveLength(3);
  });

  it("switches: before all three are on, re-flipping an on switch sends nothing", () => {
    const f = flaky(0);
    const panel = switchesControl({ flipped: () => {}, fire: f.fire });
    panel.flip(0);
    panel.flip(0);
    expect(f.calls()).toBe(0);
  });

  it("slider: a lock whose send dropped springs back unlocked; a new drag or Enter sends again, then it is spent", () => {
    const f = flaky(2);
    const at: number[] = [];
    const s = sliderControl({ slide: (p) => at.push(p), fire: f.fire });
    s.down(0, 100);
    s.move(95);
    expect(f.calls()).toBe(1);
    expect(at.slice(-2)).toEqual([1, 0]);
    s.up();
    s.down(0, 100);
    s.move(95);
    expect(f.calls()).toBe(2);
    expect(s.key("Enter")).toBe(true);
    expect(f.calls()).toBe(3);
    expect(at.at(-1)).toBe(1);
    expect(s.key("Enter")).toBe(false);
    s.down(0, 100);
    s.move(95);
    expect(f.calls()).toBe(3);
  });
});

describe("PR #155 Codex: the slider follows only the finger that started the drag", () => {
  const track = (live = () => true) => {
    const log: string[] = [];
    let fired = 0;
    const s = sliderControl({ slide: (p) => log.push(`slide ${p}`), fire: () => void (fired += 1), canSlide: live });
    const h = sliderPointerHandlers(s, () => 100);
    const ev = (pointerId: number, clientX = 0) => ({ pointerId, clientX, currentTarget: {} });
    return { h, ev, log, fired: () => fired };
  };

  it("a second finger landing, moving, lifting or being cancelled never hijacks or ends the first one's drag", () => {
    const t = track();
    t.h.onPointerDown(t.ev(1, 0));
    t.h.onPointerMove(t.ev(1, 40));
    t.h.onPointerDown(t.ev(2, 90));
    t.h.onPointerMove(t.ev(2, 99));
    expect(t.fired()).toBe(0);
    t.h.onPointerUp(t.ev(2));
    t.h.onPointerCancel(t.ev(2));
    t.h.onLostPointerCapture(t.ev(2));
    expect(t.log).toEqual(["slide 0.4"]);
    t.h.onPointerMove(t.ev(1, 60));
    expect(t.log.at(-1)).toBe("slide 0.6");
    t.h.onPointerMove(t.ev(1, 95));
    expect(t.fired()).toBe(1);
  });

  it("the drag's own pointer lifting, cancelling or losing capture springs it back and frees the track", () => {
    for (const end of ["onPointerUp", "onPointerCancel", "onLostPointerCapture"] as const) {
      const t = track();
      t.h.onPointerDown(t.ev(1, 0));
      t.h.onPointerMove(t.ev(1, 50));
      t.h[end](t.ev(1));
      expect(t.log.at(-1)).toBe("slide 0");
      t.h.onPointerMove(t.ev(1, 70));
      expect(t.log.at(-1)).toBe("slide 0");
      t.h.onPointerDown(t.ev(3, 0));
      t.h.onPointerMove(t.ev(3, 30));
      expect(t.log.at(-1)).toBe("slide 0.3");
    }
  });
});

describe("PR #155 Codex: a control's text is its one word (no emoji glyphs leak into innerText)", () => {
  it("each of the seven controls renders no text but its action label", () => {
    const ann = squad("q1", "lever", [["ann", "Aunt Ann"]]);
    for (const kind of CONTROL_KINDS) {
      for (const simple of [false, true]) {
        const s = { ...ann, control: kind, members: ann.members.map(m => ({...m, control: kind})) };
        const html = play(show("stage1_switchboard", { orders: [s] }), "ann", simple);
        expect(visibleText(html)).toBe(`Your turn! ${CONTROL_LABEL[kind]}`);
        const control = html.slice(html.indexOf('data-testid="save2026-control"'));
        expect(visibleText(control.slice(control.indexOf(">") + 1))).toBe(CONTROL_LABEL[kind]);
        expect(control).not.toMatch(/\p{Extended_Pictographic}/u);
      }
    }
  });
});

describe("rules", () => {
  it("every control kind has a one-word phone label, a big TV call and an icon", () => {
    expect([...CONTROL_KINDS].sort()).toEqual(["button", "crank", "hold", "lever", "pump", "slider", "switches"]);
    for (const k of CONTROL_KINDS) {
      expect(CONTROL_LABEL[k]).toMatch(/^[A-Z]+( \d(s|×))?!$|^FLIP \d!$/);
      expect(CONTROL_CALL[k]).toMatch(/^[A-Z ]+( \d(s|×)?)?!$/);
      expect(CONTROL_ICON[k].length).toBeGreaterThan(0);
    }
    expect(CONTROL_LABEL.lever).toBe("PULL!");
    expect(CONTROL_LABEL.button).toBe("TAP!");
    expect(CONTROL_LABEL.crank).toBe("SPIN!");
  });

  it("DER-75: the pump, the switches and the slider say how many and which way, on the phone and the TV", () => {
    expect([CONTROL_LABEL.pump, CONTROL_CALL.pump, CONTROL_ICON.pump]).toEqual(["PUMP 5×!", "PUMP IT 5×!", "⛽"]);
    expect([CONTROL_LABEL.switches, CONTROL_CALL.switches, CONTROL_ICON.switches]).toEqual(["FLIP 3!", "FLIP ALL 3!", "🎚️"]);
    expect([CONTROL_LABEL.slider, CONTROL_CALL.slider, CONTROL_ICON.slider]).toEqual(["SLIDE!", "SLIDE RIGHT!", "⚡"]);
    expect(new Set(CONTROL_KINDS.map((k) => CONTROL_ICON[k])).size).toBe(CONTROL_KINDS.length);
  });

  it("Codex B: the hold says how long, on the phone's control and the TV's call (the phone times HOLD_MS)", () => {
    expect(HOLD_MS).toBe(2000);
    expect(CONTROL_LABEL.hold).toBe("HOLD 2s!");
    expect(CONTROL_CALL.hold).toBe("HOLD THE PAD 2s!");
  });

  it("Codex B: an open squad's faces light up while they wait; a press marks it in; a sputter dims them", () => {
    const open = squad("q1", "hold", [["ann", "Aunt Ann", true], ["bob", "Grandpa Bob"]]);
    expect(faceState(open, open.members[0]!)).toBe("in");
    expect(faceState(open, open.members[1]!)).toBe("go");
    const sputter = squad("q1", "hold", [["ann", "Aunt Ann", true], ["bob", "Grandpa Bob"]], { phase: "sputter" });
    expect(sputter.members.map((m) => faceState(sputter, m))).toEqual(["wait", "wait"]);
    const success = squad("q1", "hold", [["ann", "Aunt Ann", true], ["bob", "Grandpa Bob", true]], { phase: "success" });
    expect(success.members.map((m) => faceState(success, m))).toEqual(["in", "in"]);
  });

  it("finds this phone's squad and names it with the same faces the TV shows", () => {
    const s = coop();
    expect(mySquad(s, "ann")?.id).toBe("q1");
    expect(mySquad(s, "dee")?.id).toBe("q1");
    expect(mySquad(s, "nobody")).toBeUndefined();
    // One face per seat, in join order: different seats never share one in a room of up to 16.
    const faces = PLAYERS.map((p) => faceFor(p.memberId, PLAYERS));
    expect(new Set(faces).size).toBe(PLAYERS.length);
    expect(faceFor("ann", PLAYERS)).toBe(faceFor("ann", PLAYERS));
    // A seat that left the lobby still gets a face.
    expect(faceFor("ghost", PLAYERS).length).toBeGreaterThan(0);
  });

  it("a press names the squad, the visit and the attempt it was made for; the play mode is its own message", () => {
    expect(squadInput(squad("q7", "hold", [["ann", "Ann"]], { attempt: 3 }), VISIT)).toEqual({
      type: "show-coop-input",
      stage: "switchboard",
      controlId: "q7",
      value: true,
      missionVisit: VISIT,
      attempt: 3,
    });
    expect(MASH_INPUT).toEqual({ type: "show-coop-input", stage: "vault", controlId: "mash", value: true });
    expect(playModeInput(true)).toEqual({ type: "show-play-mode", simple: true });
    expect(playModeInput(false)).toEqual({ type: "show-play-mode", simple: false });
  });

  it("a phone presses once per attempt: not after it acted, not twice before the server answers, again on a retry", () => {
    const q = SQUADS[0]!;
    expect(canPress(q, "ann", VISIT, null)).toBe(true);
    expect(canPress(q, "cy", VISIT, null)).toBe(false);
    expect(canPress(q, "ann", VISIT, pressKey(VISIT, q))).toBe(false);
    expect(canPress({ ...q, members: [{ ...q.members[0]!, acted: true }] }, "ann", VISIT, null)).toBe(false);
    expect(canPress({ ...q, phase: "sputter" }, "ann", VISIT, null)).toBe(false);
    expect(canPress({ ...q, phase: "success" }, "ann", VISIT, null)).toBe(false);
    const retry = { ...q, attempt: 2 };
    expect(pressKey(VISIT, retry)).not.toBe(pressKey(VISIT, q));
    expect(canPress(retry, "ann", VISIT, pressKey(VISIT, q))).toBe(true);
    expect(canPress(q, "ann", VISIT + 1, pressKey(VISIT, q))).toBe(true);
  });

  it("the sync window shrinks once someone has acted", () => {
    expect(windowFraction(SQUADS[0]!)).toBeNull();
    expect(windowFraction({ ...SQUADS[0]!, windowLeftMs: 1250 })).toBeCloseTo(0.5);
    expect(windowFraction({ ...SQUADS[0]!, windowLeftMs: 0 })).toBe(0);
    expect(windowFraction({ ...SQUADS[0]!, windowMs: 3500, windowLeftMs: 3500 })).toBe(1);
  });

  it("#95/#98: the waiting list reads as names, then +N more; the tank cues read the server's tank state", () => {
    const waiting = [
      { seatId: "ann", name: "Aunt Ann" },
      { seatId: "bob", name: "Grandpa Bob", offline: true },
      { seatId: "cy", name: "Cousin Cy" },
      { seatId: "dee", name: "Dee" },
    ];
    expect(waitingLine(coop({ waitingOn: waiting }))).toBe("Waiting on: Aunt Ann, Grandpa Bob, Cousin Cy +1 more");
    expect(waitingLine(coop())).toBe("");
    expect(tankOf(coop({ tank: "held" }))).toBe("held");
    expect(heldForCrew(coop({ tank: "held" }))).toBe(true);
    expect(heldForCrew(coop())).toBe(false);
    expect(fuelOf(coop({ fuel: 140 }))).toBe(100);
  });

  it("the TV's sputter sound plays at most once every few seconds", () => {
    expect(sputterSfxDue(null, 0)).toBe(true);
    expect(sputterSfxDue(1000, 1000 + SPUTTER_SFX_GAP_MS - 1)).toBe(false);
    expect(sputterSfxDue(1000, 1000 + SPUTTER_SFX_GAP_MS)).toBe(true);
  });

  it("computes vault progress and the team bonus line", () => {
    expect(vaultPercent(coop({ vaultCharge: 30, vaultTarget: 60 }))).toBe(50);
    expect(vaultPercent(coop({ vaultCharge: 90, vaultTarget: 60 }))).toBe(100);
    expect(bonusLine(coop())).toBe("Bonus points for everyone who helped!");
    expect(bonusLine(coop({ launchForced: true }))).toBe("Half bonus for everyone who helped!");
    expect(bonusLine(coop({ switchboardForced: true }))).toBe("Half bonus for everyone who helped!");
  });

  it("DER-72: the bonus line is plain words, no game-internal jargon", () => {
    for (const line of [bonusLine(coop()), bonusLine(coop({ launchForced: true }))]) {
      expect(line).not.toMatch(/vault|awarded|forced/i);
      expect(line).toMatch(/everyone who helped!$/);
    }
  });

  it("the phone's control fills its screen by construction, above the floors (Simple 72px, Full 64px)", () => {
    const css = readFileSync(new URL("./save2026.css", import.meta.url), "utf8");
    const rule = (selector: string) => new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()>]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    // The shell is one screen tall and never scrolls; the control's box takes what the squad line leaves.
    expect(rule(".rr-play-act:has(.s26-play[data-fit])")).toMatch(/height: 100dvh;[\s\S]*overflow: hidden;/);
    expect(rule(".s26-play[data-fit] .s26-control-fit")).toMatch(/flex: 1 1 0;[\s\S]*min-height: 0;[\s\S]*container: s26-control \/ size;/);
    // The control is the box's shorter side, never under its floor.
    expect(rule(".s26-play[data-fit] .s26-control")).toMatch(/--s26-control: max\(64px, min\(100cqw, 100cqh\)\);/);
    expect(rule(".s26-play[data-fit][data-simple] .s26-control")).toMatch(/--s26-control: max\(72px, min\(100cqw, 100cqh\)\);/);
  });
});

/**
 * 12 phones with 24-char wide names (`W`x22 + 01..12) on a 1280x720 TV. jsdom has no layout,
 * so this replays the box arithmetic from save2026.css's own numbers: the TV shell, the stage card, the mission
 * grid, a three-column shared order, and the "waiting on" line. Unset line-heights count as a generous 1.3.
 */
describe("Save2026TvStage at 1280x720 with 12 players and 24-char names (PR #138)", () => {
  const VW = 1280;
  const VH = 720;
  const AVATAR = 44; // <StickerAvatar size={44}> in SquadCard
  const LINE = 1.3;
  const WIDE_GLYPH_EM = 0.9; // a bold display-font "W"
  const css = readFileSync(new URL("./save2026.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const decls = (selector: string): Record<string, string> => {
    const body = new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()>"=]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[1];
    expect(body, selector).toBeDefined();
    return Object.fromEntries(
      body!
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split(";")
        .map((d) => d.trim())
        .filter(Boolean)
        .map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]),
    );
  };
  /** Top-level comma / space split (ignores separators inside parentheses). */
  const split = (v: string, sep: string) => {
    const out: string[] = [];
    let depth = 0;
    let cur = "";
    for (const ch of v) {
      if (ch === "(") depth += 1;
      if (ch === ")") depth -= 1;
      if (ch === sep && depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        cur = "";
      } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };
  /** A CSS length in px: px, em (of `em`), vw, vh, %, clamp(), calc(100% - x). */
  const len = (v: string, em: number, pct = 0): number => {
    const t = v.trim();
    const fn = /^(clamp|calc|min|max)\((.*)\)$/.exec(t);
    if (fn) {
      if (fn[1] === "calc") {
        const [a, b] = fn[2]!.split(" - ");
        return len(a!, em, pct) - len(b!, em, pct);
      }
      const xs = split(fn[2]!, ",").map((x) => len(x, em, pct));
      if (fn[1] === "clamp") return Math.min(Math.max(xs[0]!, xs[1]!), xs[2]!);
      return fn[1] === "min" ? Math.min(...xs) : Math.max(...xs);
    }
    const m = /^(-?[\d.]+)(px|em|vw|vh|%)?$/.exec(t);
    expect(m, `length ${t}`).not.toBeNull();
    const n = Number(m![1]);
    return { px: n, em: n * em, vw: (n * VW) / 100, vh: (n * VH) / 100, "%": (n * pct) / 100, "": n }[m![2] ?? ""]!;
  };
  /** A 1-4 value box shorthand: [top, right, bottom, left]. */
  const box = (v: string, em: number) => {
    const [t, r = t, b = t, l = r] = split(v, " ").map((x) => len(x, em));
    return { t: t!, r: r!, b: b!, l: l! };
  };
  const border = (v: string) => len(split(v, " ")[0]!, 16);
  const lineHeight = (d: Record<string, string>) => (d["line-height"] ? Number(d["line-height"]) : LINE);

  const names = Array.from({ length: 12 }, (_, i) => `${"W".repeat(22)}${String(i + 1).padStart(2, "0")}`);
  const seats = names.map((n, i) => player(`p${i + 1}`, n));
  const squads12 = [squad("q1", "button", seats.map(p => [p.memberId, p.name]), {orderKind: "all_hands"})];
  const waitingOn = seats.map((p) => ({ seatId: p.memberId, name: p.name }));
  const s = show("stage1_switchboard", { orders: squads12, waitingOn });
  const html = renderToStaticMarkup(<Save2026TvStage show={s} snapshot={snapshot(s, seats)} membersById={{}} reactions={[]} />);

  it("renders the case: one order for twelve, every long name, and the waiting-on line", () => {
    expect(html.match(/data-testid="save2026-squad-/g)).toHaveLength(1);
    expect(html.match(/class="s26-face-name"/g)).toHaveLength(12);
    for (const n of names) expect(html).toContain(`<span class="s26-face-name">${n}</span>`);
    expect(html).toContain('data-testid="save2026-tv-waiting-on"');
  });

  it("faces use three columns and long names ellipsize (min-width 0) instead of wrapping", () => {
    const faces = decls(".s26-faces");
    const face = decls(".s26-face");
    const name = decls(".s26-face-name");
    expect(decls(".s26-squad .s26-faces[data-sync]")["grid-template-columns"]).toBe("repeat(3, minmax(0, 1fr))");
    expect(face["min-width"]).toBe("0");
    expect(decls(".s26-face > .rr-avatar")["flex"]).toBe("none");
    expect(name).toMatchObject({ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap", "min-width": "0" });
    // Hats still clear the call: >= 26px above the faces.
    expect(len(faces["padding-top"]!, 16)).toBeGreaterThanOrEqual(26);
  });

  it("the whole stage card fits inside the TV shell, with every name still showing a few letters", () => {
    const tvd = decls(".s26-tv");
    const font = len(tvd["font-size"]!, 16);
    const tvW = len(tvd["width"]!, font);
    const tvMaxH = len(tvd["max-height"]!, font, VH);
    const card = decls(".s26-card");
    const cardB = border(card["border"]!);
    const cardP = box(card["padding"]!, font);
    const body = decls(".s26-mission-body");
    const tankW = len(split(body["grid-template-columns"]!, " ")[0]!, font);
    const sideW = tvW - 2 * cardB - cardP.l - cardP.r - tankW - len(body["gap"]!, font);

    const sq = decls(".s26-squad");
    const sqB = border(sq["border"]!);
    const sqP = box(sq["padding"]!, font);
    const iconCol = len(split(sq["grid-template-columns"]!, " ")[0]!, font);
    const facesW = sideW - 2 * sqB - sqP.l - sqP.r - iconCol - len(sq["column-gap"]!, font);
    expect(facesW).toBeGreaterThan(300);

    const faceFont = Math.min(font, VH * 0.021);
    const nameRoom = (facesW - 2 * 0.6 * faceFont) / 3 - AVATAR - 0.45 * faceFont;
    expect(nameRoom).toBeGreaterThanOrEqual(3 * faceFont);
    const facesH = 26 + 4 * Math.max(AVATAR, 3 * 1.1 * faceFont) + 3 * 0.6 * faceFont;
    const icon = decls(".s26-squad-icon");
    const iconH = len(icon["height"]!, len(icon["font-size"]!, font));
    const call = decls(".s26-squad-call");
    const callH = len(call["font-size"]!, font) * lineHeight(call);
    const squadH = 2 * sqB + sqP.t + sqP.b + Math.max(iconH, callH + len(sq["row-gap"]!, font) + facesH);
    const squadsH = squadH;

    // The tally: the big numbers and the "Fill it with" line.
    const tally = decls(".s26-tally");
    const tallyH = len(decls(".s26-tally b")["font-size"]!, font) * LINE + len(split(tally["gap"]!, " ")[0]!, font) + 0.84 * font * LINE;
    // The waiting-on line: clamped, or as many lines as its unbreakable names need.
    const w = decls(".s26-waitingon");
    const wBox = box(w["margin"]!, font);
    const wPad = box(w["padding"]!, font);
    const wB = border(w["border"]!);
    const wInner = sideW - 2 * wB - wPad.l - wPad.r;
    const nameW = names[0]!.length * WIDE_GLYPH_EM * font;
    const natural = 1 + Math.ceil(4 * nameW / wInner) + 1; // "Everyone plays! Waiting on:", 4 names, "+8 more"
    const clamp = Number(w["-webkit-line-clamp"] ?? Infinity);
    const waitH = wBox.t + wBox.b + wPad.t + wPad.b + 2 * wB + Math.min(natural, clamp) * font * lineHeight(w);
    const sideH = tallyH + waitH + squadsH;

    const tankH = tankW * (230 / 140) + 2.7 * font * 1.05 + 0.2 * font;
    const head = decls(".s26-title");
    const chip = decls(".s26-stage-chip");
    const chipFont = len(chip["font-size"]!, font);
    const headH =
      Math.max(len(head["font-size"]!, font) * lineHeight(head), chipFont * LINE + 2 * len(split(chip["padding"]!, " ")[0]!, chipFont) + 2 * border(chip["border"]!)) +
      len(decls(".s26-head")["margin-bottom"]!, font);
    const cardH = 2 * cardB + cardP.t + cardP.b + headH + Math.max(sideH, tankH);
    expect(cardH, `stage card ${Math.round(cardH)}px in a ${Math.round(tvMaxH)}px shell`).toBeLessThanOrEqual(tvMaxH - 24);
  });
});

describe("shared orders", () => {
  it("shows the current relay step to active, waiting and resting phones", () => {
    const q = squad("q1","lever",[["ann","Ann"],["bob","Bob"]],{orderKind:"sequence"});
    const frame = show("stage1_switchboard", {orders:[q]});
    expect(tv(frame)).toContain("Sequence Relay");
    expect(play(frame,"ann")).toContain("Your turn!");
    expect(play(frame,"bob")).toContain("Waiting for Ann to pull the lever");
    expect(play(frame,"cy")).toContain("Cheer for Ann");
    expect(canPress(q,"bob",VISIT,null)).toBe(false);
    q.members[0]!.acted = true;
    expect(canPress(q,"bob",VISIT,null)).toBe(true);
  });
  it("pauses gadgets until the safety pad is down", () => {
    const q = squad("q1","button",[["ann","Ann"],["bob","Bob"]],{orderKind:"hold_unlock"});
    q.members[0]!.holder = true;
    expect(play(show("stage1_switchboard",{orders:[q]}),"ann")).toContain("HOLD to unlock Bob");
    expect(canPress(q,"bob",VISIT,null)).toBe(false);
    q.members[0]!.acted = true;
    expect(canPress(q,"bob",VISIT,null)).toBe(true);
    q.members[0]!.acted = false;
    q.holdingLost = true;
    expect(tv(show("stage1_switchboard",{orders:[q]}))).toContain("HOLDING LOST");
  });
  it("calls all hands on one card", () => {
    const q = squad("q1","button",Array.from({length:12},(_,i)=>[String(i),"Player "+i]),{orderKind:"all_hands"});
    const html = tv(show("stage1_switchboard",{orders:[q]}));
    expect(html).toContain("All-Hands Sync");
    expect(play(show("stage1_switchboard",{orders:[q]}),"0")).toContain("Ready in 3");
    q.members[1]!.acted = true;
    expect(play(show("stage1_switchboard",{orders:[q]}),"0")).toContain("Ready — GO!");
    expect(html.match(/data-face=/g)).toHaveLength(12);
  });
});

describe("Save2026TvStage", () => {
  it("intro (#112, DER-78): the Shared Orders How to Play steps, with a tiny picture", () => {
    const html = tv(show("intro"));
    expect(html).toContain('data-howto="act4_save_2026"');
    expect(html).toContain("Act 3 — Save 2026 (Shared Orders)");
    expect(html).toContain("Find your part on TV");
    expect(html).toContain("Act TOGETHER!");
    expect(html).toContain(INTRO_PICTURE);
    expect(html).not.toMatch(/Shouted Orders|gadget/i);
    expect(html).toMatchSnapshot();
  });

  it("stage 1: one task per squad with its icon, big words and every member's face", () => {
    const html = tv(show("stage1_switchboard"));
    expect(html).toContain('data-testid="save2026-tv-switchboard"');
    expect(html.match(/data-testid="save2026-squad-/g)).toHaveLength(1);
    expect(html).toContain(CONTROL_CALL.lever);
    expect(html).toContain(CONTROL_CALL.crank);
    expect(html).toContain(CONTROL_ICON.lever);
    for (const p of PLAYERS) expect(html).toContain(`data-face="${p.memberId}"`);
    expect(html).toContain(faceFor("ann", PLAYERS));
    expect(html).toContain("Shared order");
  });

  it("Codex B: a fresh squad's faces are lit and waiting, as the intro promises; the call says the hold's 2s", () => {
    const html = tv(show("stage1_switchboard", { orders: [squad("q1", "hold", [["ann", "Aunt Ann"], ["bob", "Grandpa Bob"]])] }));
    expect(html).toMatch(/data-face="ann"[^>]*data-state="go"/);
    expect(html).toMatch(/data-face="bob"[^>]*data-state="wait"/);
    expect(html).toContain("HOLD THE PAD 2s!");
    const acted = tv(show("stage1_switchboard", { orders: [squad("q1", "hold", [["ann", "Aunt Ann", true], ["bob", "Grandpa Bob"]])] }));
    expect(acted).toMatch(/data-face="ann"[^>]*data-state="in"/);
    expect(acted).toMatch(/data-face="bob"[^>]*data-state="go"/);
    const css = readFileSync(new URL("./save2026.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.s26-face\[data-state="go"\] > \.rr-avatar \{[^}]*opacity: 1/);
    expect(css).toMatch(/\.s26-face\[data-state="wait"\] > \.rr-avatar \{[^}]*opacity: 0\.\d/);
    // Hats (up to 44% of the 44px face above it, scaled 1.12) clear the call: at least 24px above the faces.
    expect(css).toMatch(/\.s26-faces \{[^}]*padding-top: (2[4-9]|3\d)px/);
  });

  it("stage 1: a member who acted lights up and the window bar runs", () => {
    const acted = [
      squad(
        "q1",
        "button",
        [
          ["ann", "Aunt Ann", true],
          ["bob", "Grandpa Bob"],
        ],
        { windowLeftMs: 1000 },
      ),
    ];
    const html = tv(show("stage1_switchboard", { orders: acted }));
    expect(html).toMatch(/data-face="ann"[^>]*data-acted="true"/);
    expect(html).not.toMatch(/data-face="bob"[^>]*data-acted="true"/);
    expect(html).toContain('data-testid="save2026-window"');
  });

  it("stage 1: a sputter is a funny miss and says the squad goes again; a success cheers", () => {
    const html = tv(show("stage1_switchboard", { orders: [squad("q1", "hold", [["ann", "Aunt Ann"]], { phase: "sputter" })] }));
    const success = tv(show("stage1_switchboard", { orders: [squad("q2", "crank", [["bob", "Grandpa Bob", true]], { phase: "success" })] }));
    expect(html).toMatch(/data-testid="save2026-squad-q1"[^>]*data-phase="sputter"/);
    expect(html).toContain("PFFFT!");
    expect(html).toContain("Again!");
    expect(success).toMatch(/data-testid="save2026-squad-q2"[^>]*data-phase="success"/);
    expect(success).toContain("NAILED IT!");
  });

  it("stage 1 (#95/#98): each tank state has its own cue; the TV names who it still waits on until full", () => {
    const waitingOn = [{ seatId: "dee", name: "Dee" }];
    const filling = tv(show("stage1_switchboard", { waitingOn }));
    expect(filling).toContain("Fill it with 12 successes!");
    expect(filling).toContain("Waiting on: Dee");
    const held = tv(show("stage1_switchboard", { tank: "held", fuel: 99, waitingOn }));
    expect(held).toMatch(/data-testid="save2026-tv-waiting-on" data-held="true"/);
    expect(held).not.toContain("Fill it with");
    const full = tv(show("stage1_switchboard", { tank: "full", fuel: 100, advancing: true }));
    expect(full).toContain('data-testid="save2026-advancing"');
    expect(full).not.toContain("Waiting on");
    expect(filling).toMatch(/data-testid="save2026-tally"[\s\S]*5[\s\S]*1/);
  });

  it("stage 2: vault charge and lit contributor badges", () => {
    const html = tv(show("stage2_vault_launch", { vaultCharge: 24, vaultTarget: 60, contributorSeatIds: ["bob"] }));
    expect(html).toContain('aria-valuenow="24"');
    expect(html).toMatch(/data-lit="true" data-member="bob"/);
    expect(html).toContain("Everyone mash LAUNCH 2026!");
  });

  it("launched: the LAUNCH 2026! finale, roster and team bonus", () => {
    const html = tv(show("launched", { launched: true, vaultCharged: true, vaultCharge: 60, contributorSeatIds: ["ann", "bob", "cy"] }));
    expect(html).toContain("2026 SAVED!");
    expect(html).toContain('data-testid="save2026-rocket"');
    expect(html).toContain("Bonus points for everyone who helped!");
    expect(html).toContain("Cousin Cy");
    expect(html).not.toContain('data-testid="save2026-forced"');
  });

  it("launched by Force Launch: half bonus and a playful note", () => {
    const html = tv(show("launched", { launched: true, launchForced: true, contributorSeatIds: ["ann"] }));
    expect(html).toContain("Half bonus for everyone who helped!");
    expect(html).toContain('data-testid="save2026-forced"');
    expect(html).toContain("nudge");
  });
});

describe("Save2026PlayView", () => {
  it("intro (#112, DER-78): the same three How to Play steps as the TV, waiting on the host", () => {
    const html = play(show("intro"));
    expect(html).toContain('data-testid="play-howto"');
    expect(html.match(/<li data-step="/g)).toHaveLength(3);
    expect(html).toContain("Waiting for host to start...");
    expect(html).toMatchSnapshot();
  });

  it("stage 1: ONE big control, and no words but its label and the squad line", () => {
    for (const simple of [false, true]) {
      const html = play(show("stage1_switchboard"), "ann", simple);
      expect(html.match(/data-testid="save2026-control"/g)).toHaveLength(1);
      expect(html).toMatch(/data-testid="save2026-control"[^>]*data-kind="lever"/);
      expect(visibleText(html)).toBe(`Your turn! ${CONTROL_LABEL.lever}`);
      expect(html.includes('data-simple="true"')).toBe(simple);
    }
  });

  it("stage 1: each kind of control renders as its own toy", () => {
    for (const kind of CONTROL_KINDS) {
      const html = play(show("stage1_switchboard", { orders: [squad("q1", kind, [["ann", "Aunt Ann"]])] }));
      expect(html).toMatch(new RegExp(`data-testid="save2026-control"[^>]*data-kind="${kind}"`));
      expect(visibleText(html)).toContain(CONTROL_LABEL[kind]);
    }
  });

  it("DER-75: the pump shows 5 empty bars, the switches 3 off toggles, the slider an empty track, in Full and Simple", () => {
    for (const simple of [false, true]) {
      const pump = play(show("stage1_switchboard", { orders: [squad("q1", "pump", [["ann", "Aunt Ann"]])] }), "ann", simple);
      expect(pump.match(/class="s26-pump-bar"/g)).toHaveLength(5);
      expect(pump).toMatch(/data-testid="save2026-control"[^>]*data-live="true"/);
      const sw = play(show("stage1_switchboard", { orders: [squad("q1", "switches", [["ann", "Aunt Ann"]])] }), "ann", simple);
      expect(sw.match(/class="s26-switch"/g)).toHaveLength(3);
      expect(sw.match(/aria-pressed="false"/g)).toHaveLength(3);
      const sl = play(show("stage1_switchboard", { orders: [squad("q1", "slider", [["ann", "Aunt Ann"]])] }), "ann", simple);
      expect(sl).toMatch(/role="slider"[^>]*aria-valuenow="0"/);
      expect(sl).toContain('class="s26-slider-knob"');
      expect(sl.includes('data-simple="true"')).toBe(simple);
    }
  });

  it("DER-75: the slider and the switches are touch-only (no page scroll) and their targets scale with the control", () => {
    const css = readFileSync(new URL("./save2026.css", import.meta.url), "utf8");
    const rule = (sel: string) => css.match(new RegExp(`\\n${sel.replace(/[.[\]]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";
    expect(rule(".s26-slider-track")).toMatch(/touch-action: none;/);
    expect(rule(".s26-switch")).toMatch(/touch-action: none;/);
    expect(rule(".s26-slider-track")).toMatch(/--s26-knob: calc\(var\(--s26-control\) \* 0\.34\);/);
    expect(rule(".s26-switch")).toMatch(/flex: 0 0 28%;/);
  });

  it("stage 1: once this phone acted the control locks with a tick; a sputter and a success show their beat", () => {
    const acted = play(show("stage1_switchboard", { orders: [squad("q1", "button", [["ann", "Aunt Ann", true], ["bob", "Grandpa Bob"]])] }));
    expect(acted).toMatch(/data-testid="save2026-control"[^>]*data-acted="true"/);
    expect(visibleText(acted)).toMatch(/✓$/);
    const sputter = play(show("stage1_switchboard", { orders: [squad("q1", "button", [["ann", "Aunt Ann"]], { phase: "sputter" })] }));
    expect(sputter).toMatch(/data-testid="save2026-control"[^>]*data-phase="sputter"/);
    expect(visibleText(sputter)).toMatch(/PFFT!$/);
    const success = play(show("stage1_switchboard", { orders: [squad("q1", "button", [["ann", "Aunt Ann", true]], { phase: "success" })] }));
    expect(visibleText(success)).toMatch(/YES!$/);
  });

  it("stage 1: a phone not in a squad right now watches the TV; a full tank says hands off", () => {
    const html = play(show("stage1_switchboard", { orders: [SQUADS[1]!] }), "ann");
    expect(html).not.toContain('data-testid="save2026-control"');
    expect(html).toContain('data-testid="save2026-play-watch"');
    const full = play(show("stage1_switchboard", { tank: "full", fuel: 100 }), "ann");
    expect(full).toContain("TANK FULL!");
    expect(full).not.toContain('data-testid="save2026-control"');
  });

  it("stage 1 asks the shell for one screen; the other steps do not", () => {
    expect(play(show("stage1_switchboard"))).toContain('data-fit="true"');
    for (const step of ["intro", "stage2_vault_launch", "launched"] as const) expect(play(show(step))).not.toContain("data-fit");
  });

  it("stage 2: one giant LAUNCH button that locks once charged", () => {
    const html = play(show("stage2_vault_launch", { vaultCharge: 10 }));
    expect(html).toContain("🚀 LAUNCH 2026!");
    expect(html).toMatch(/data-testid="save2026-play-charge">10 \/ 60/);
    expect(play(show("stage2_vault_launch", { vaultCharge: 60, vaultCharged: true }))).toContain('data-locked="true"');
  });

  it("launched: contributors see their bonus", () => {
    expect(play(show("launched", { launched: true, contributorSeatIds: ["ann"] }), "ann")).toContain("Bonus points for everyone who helped!");
    expect(play(show("launched", { launched: true, contributorSeatIds: ["ann"] }), "bob")).toContain("Mash harder next year!");
  });
});

describe("SafetyPad input ownership", () => {
  function pad() {
    const events: boolean[] = [];
    const captured: number[] = [];
    const pointer = (pointerId: number) => ({
      pointerId, isPrimary: pointerId === 1,
      currentTarget: { setPointerCapture: (id: number) => captured.push(id) },
    });
    type Pointer = ReturnType<typeof pointer>;
    let button!: {
      onPointerDown: (e: Pointer) => void;
      onPointerUp: (e: Pointer) => void;
      onPointerCancel: (e: Pointer) => void;
      onLostPointerCapture: (e: Pointer) => void;
      onKeyDown: (e: {key: string}) => void;
      onKeyUp: (e: {key: string}) => void;
      onBlur: () => void;
    };
    function Probe() {
      const pad = SafetyPad({live: true, holding: false, change: value => events.push(value)});
      button = pad.props.children.props;
      return null;
    }
    renderToStaticMarkup(<Probe />);
    return {button, events, captured, pointer};
  }

  it.each(["onPointerUp", "onPointerCancel", "onLostPointerCapture"] as const)("ignores a second finger's %s", release => {
    const {button, events, captured, pointer} = pad();
    button.onPointerDown(pointer(1));
    expect(events).toEqual([true]);
    button.onPointerDown(pointer(2));
    button[release](pointer(2));
    expect(captured).toEqual([1]);
    expect(events).toEqual([true]);
    button[release](pointer(1));
    expect(events).toEqual([true, false]);
  });

  it("keeps the gate open until both inputs release and clears both on blur", () => {
    const {button, events, pointer} = pad();
    button.onKeyDown({key:" "});
    button.onPointerDown(pointer(1));
    button.onKeyUp({key:" "});
    expect(events).toEqual([true]);
    button.onKeyDown({key:"Enter"});
    button.onPointerUp(pointer(1));
    expect(events).toEqual([true]);
    button.onBlur();
    button.onKeyUp({key:"Enter"});
    expect(events).toEqual([true,false]);
  });
});
