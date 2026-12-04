import { describe, expect, it } from "vitest";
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
import {
  angleAround,
  angleDelta,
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
  NO_SQUEEZE,
  socketAt,
  squeezeDue,
  squeezeTap,
  SQUEEZE_IDLE_MS,
  SQUEEZE_MAX,
} from "./gestures";
import {
  bonusLine,
  clampDial,
  fuelOf,
  gadgetInput,
  gadgetsForSeat,
  heldOrder,
  MASH_INPUT,
  orderLeft,
  orderSeconds,
  splitOrder,
  tickerLine,
  vaultPercent,
  wantedGadgetIds,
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

  it("squeeze: taps add up into one burst that sends after a quiet spell", () => {
    let b = NO_SQUEEZE;
    for (const t of [0, 200, 400, 600]) b = squeezeTap(b, 1000 + t);
    expect(b.taps).toBe(4);
    expect(squeezeDue(b, 1600 + SQUEEZE_IDLE_MS - 1)).toBe(false);
    expect(squeezeDue(b, 1600 + SQUEEZE_IDLE_MS)).toBe(true);
    // A tap after the burst went quiet starts over.
    expect(squeezeTap(b, 1600 + SQUEEZE_IDLE_MS).taps).toBe(1);
    let lots = NO_SQUEEZE;
    for (let i = 0; i < 150; i++) lots = squeezeTap(lots, i * 10);
    expect(lots.taps).toBe(SQUEEZE_MAX);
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

describe("rules", () => {
  it("sends gadget values on the switchboard input and mashes on the vault", () => {
    expect(gadgetInput({ id: "g1" }, 3, 1_764_000_000_000)).toEqual({ type: "show-coop-input", stage: "switchboard", controlId: "g1", value: 3, missionVisit: 1_764_000_000_000 });
    expect(gadgetInput({ id: "g2" }, true, 5)).toEqual({ type: "show-coop-input", stage: "switchboard", controlId: "g2", value: true, missionVisit: 5 });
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
