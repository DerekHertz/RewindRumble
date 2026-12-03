import { describe, expect, it } from "vitest";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  CoopControl,
  CoopRule,
  CoopState,
  LobbyPlayer,
  LobbySnapshot,
  ShowReaction,
  ShowRoomClientMessage,
  ShowStateSnapshot,
} from "@rewind-rumble/protocol";
import { save2026Module, Save2026PlayView, Save2026TvStage } from "./index";
import {
  clampDial,
  controlsForSeat,
  dialInput,
  isOpenToAll,
  bonusLine,
  displayValue,
  expirePending,
  latchPending,
  MASH_INPUT,
  PENDING_TTL_MS,
  ruleBoostNow,
  ruleClue,
  ruleControlIds,
  ruleNow,
  rulesForControl,
  rulesSolved,
  ruleTwist,
  settlePending,
  switchInput,
  vaultPercent,
  type PendingMap,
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

/** D-26 wire shape: the live value only, never a target. */
function ctl(id: string, kind: "switch" | "dial", value: boolean | number, assignedSeatId?: string): CoopControl {
  return { id, label: id.replace(/_/g, " "), kind, value, assignedSeatId };
}

const CONTROLS: CoopControl[] = [
  ctl("power_relay", "switch", false, "ann"),
  ctl("glitter_coolant", "switch", true, "bob"),
  ctl("snack_reserve", "switch", false, "cy"),
  ctl("vibe_dial", "dial", 0, "ann"),
  ctl("chaos_damper", "dial", 4, "bob"),
  ctl("cringe_filter", "dial", 9),
];

const RULES: CoopRule[] = [
  { id: "switches_on", meter: "power", kind: "switches_on", count: 2, satisfied: false, current: 1 },
  { id: "pair", meter: "power", kind: "pair", a: "glitter_coolant", b: "snack_reserve", same: false, satisfied: true },
  { id: "dial_sum", meter: "stability", kind: "dial_sum", a: "vibe_dial", b: "chaos_damper", total: 11, boostBy: "power_relay", boost: 2, satisfied: false, current: 4 },
  { id: "dial_relation", meter: "stability", kind: "dial_relation", a: "cringe_filter", b: "chaos_damper", relation: "half", by: 0, satisfied: false, current: 9 },
];

function coop(over: Partial<CoopState> = {}): CoopState {
  return {
    controls: CONTROLS,
    rules: RULES,
    power: 33,
    stability: 65,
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

describe("rules", () => {
  it("clamps and rounds dial values to 0..10", () => {
    expect(clampDial(-3)).toBe(0);
    expect(clampDial(14)).toBe(10);
    expect(clampDial(6.6)).toBe(7);
    expect(clampDial(Number.NaN)).toBe(0);
    expect(dialInput(CONTROLS[3]!, 11)).toEqual({ type: "show-coop-input", stage: "switchboard", controlId: "vibe_dial", value: 10 });
    expect(dialInput(CONTROLS[3]!, -1)).toMatchObject({ value: 0 });
  });

  it("builds switch and mash payloads the server accepts", () => {
    expect(switchInput(CONTROLS[0]!, true)).toEqual({ type: "show-coop-input", stage: "switchboard", controlId: "power_relay", value: true });
    expect(MASH_INPUT).toEqual({ type: "show-coop-input", stage: "vault", controlId: "mash", value: true });
  });

  it("splits a seat's own controls from open ones (unassigned or owner disconnected)", () => {
    const snap = snapshot(show("stage1_switchboard"));
    const ann = controlsForSeat(CONTROLS, "ann", snap);
    expect(ann.mine.map((c) => c.id)).toEqual(["power_relay", "vibe_dial"]);
    expect(ann.help.map((c) => c.id)).toEqual(["snack_reserve", "cringe_filter"]);
    expect(isOpenToAll(CONTROLS[1]!, snap)).toBe(false);
    // A seat that is not in the lobby at all counts as gone too.
    expect(isOpenToAll(ctl("x", "switch", false, "ghost"), snap)).toBe(true);
  });

  it("D-26: writes each team rule as a clue card with its coupling twist and live read-out", () => {
    const [on, pair, sum, rel] = RULES as [CoopRule, CoopRule, CoopRule, CoopRule];
    expect(ruleClue(on, CONTROLS)).toBe("Exactly 2 switches ON");
    expect(ruleClue(pair, CONTROLS)).toBe("glitter coolant and snack reserve are OPPOSITE");
    expect(ruleClue({ ...pair, same: true } as CoopRule, CONTROLS)).toBe("glitter coolant and snack reserve MATCH");
    expect(ruleClue(sum, CONTROLS)).toBe("vibe dial + chaos damper = 11");
    expect(ruleTwist(sum, CONTROLS)).toBe("power relay ON adds +2 to vibe dial");
    expect(ruleClue(rel, CONTROLS)).toBe("cringe filter is HALF of chaos damper");
    expect(ruleClue({ ...rel, relation: "less", by: 3 } as CoopRule, CONTROLS)).toBe("cringe filter is 3 LESS than chaos damper");
    expect(ruleNow(on)).toBe("1 ON now");
    expect(ruleNow(sum)).toBe("sum is 4");
    expect(ruleNow(pair)).toBeUndefined();
    expect(rulesSolved(coop())).toBe(1);
  });

  it("D-26: maps every control to the clues that read it (the relay is coupled into a dial rule)", () => {
    expect(ruleControlIds(RULES[0]!, CONTROLS)).toEqual(["power_relay", "glitter_coolant", "snack_reserve"]);
    expect(rulesForControl(CONTROLS[0]!, coop()).map((r) => r.id)).toEqual(["switches_on", "dial_sum"]);
    expect(rulesForControl(CONTROLS[4]!, coop()).map((r) => r.id)).toEqual(["dial_sum", "dial_relation"]);
    expect(rulesForControl(CONTROLS[0]!, coop({ rules: undefined }))).toEqual([]);
  });

  it("drops a confirmed guess so another helper's flip back is not masked", () => {
    const shared = (value: boolean) => [ctl("shared_switch", "switch", value)];
    // Helper A taps ON while the server still says OFF.
    let pending: PendingMap = { shared_switch: { base: false, value: true, at: 0 } };
    expect(settlePending(pending, shared(false))).toBe(pending);
    // The server confirms ON: the guess is gone.
    pending = settlePending(pending, shared(true));
    expect(pending).toEqual({});
    // Helper B turns it OFF: A sees the server's OFF, so A's next tap sends ON.
    pending = settlePending(pending, shared(false));
    expect(pending.shared_switch?.value ?? shared(false)[0]!.value).toBe(false);
  });

  it("a tap while reconnecting never latches: after rejoin the switch shows the server's OFF", () => {
    const relay = ctl("power_relay", "switch", false, "ann");
    // Tap OFF -> ON while the socket is down: sendShow returned false, so nothing latches.
    let pending = latchPending({}, relay, true, false, 1_000);
    expect(pending).toEqual({});
    // Rejoin snapshot: the server still says OFF, and the button reads OFF.
    pending = settlePending(pending, [relay]);
    expect(displayValue(pending, relay)).toBe(false);
  });

  it("a guess the server never answers (lost as the socket dropped) expires back to the server value", () => {
    const relay = ctl("power_relay", "switch", false, "ann");
    let pending = latchPending({}, relay, true, true, 1_000);
    expect(displayValue(pending, relay)).toBe(true);
    // Rejoin snapshot still OFF: the server never saw the tap, so the guess survives settle...
    pending = settlePending(pending, [relay]);
    expect(expirePending(pending, 1_000 + PENDING_TTL_MS - 1)).toBe(pending);
    // ...but not the TTL: the button converges on the authoritative OFF.
    pending = expirePending(pending, 1_000 + PENDING_TTL_MS);
    expect(pending).toEqual({});
    expect(displayValue(pending, relay)).toBe(false);
  });

  it("D-26: a dial_sum clue reports its relay boost only while the relay is ON", () => {
    const sum = RULES[2]!;
    expect(ruleBoostNow(sum, CONTROLS)).toBeUndefined();
    const on = CONTROLS.map((c) => (c.id === "power_relay" ? { ...c, value: true } : c));
    expect(ruleBoostNow(sum, on)).toBe("+2");
    expect(ruleBoostNow(RULES[0]!, on)).toBeUndefined();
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
    expect(html).toContain("THE TIME CAPSULE VAULT");
  });

  it("stage 1: live gauges, 4 clue cards with checkmarks, and a value row per control (no targets)", () => {
    const html = tv(show("stage1_switchboard"));
    expect(html).toMatch(/data-testid="save2026-power"[^>]*data-value="33"/);
    expect(html).toMatch(/data-testid="save2026-stability"[^>]*data-value="65"/);
    expect(html.match(/class="s26-rule"/g)).toHaveLength(4);
    expect(html).toMatch(/data-rule="pair" data-meter="power" data-met="true"/);
    expect(html).toMatch(/data-rule="switches_on" data-meter="power" data-tone/);
    expect(html).toContain("Exactly 2 switches ON");
    expect(html).toContain("power relay ON adds +2 to vibe dial");
    expect(html).toContain("1 ON now");
    expect(html).toContain("1/4");
    expect(html.match(/class="s26-control"/g)).toHaveLength(6);
    expect(html).not.toMatch(/[Tt]arget|LOCKED|NEEDS ACTION/);
    expect(html).toContain("Aunt Ann");
    // Disconnected owner (greyed sticker) and unassigned control are both open to anyone.
    expect(html).toContain('title="Cousin Cy left — anyone can flip it"');
    expect(html.match(/Anyone!/g)).toHaveLength(2);
    expect(html).not.toContain("save2026-advancing");
  });

  it("stage 1: the auto-advance beat shows a celebration banner", () => {
    const html = tv(show("stage1_switchboard", { power: 100, stability: 100, advancing: true }));
    expect(html).toContain('data-testid="save2026-advancing"');
    expect(html).toContain("ALL CLUES SOLVED!");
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
    expect(play(show("intro"))).toContain("Eyes on the TV!");
  });

  it("stage 1: renders only this seat's controls plus open ones", () => {
    const html = play(show("stage1_switchboard"), "ann");
    for (const id of ["power_relay", "vibe_dial", "snack_reserve", "cringe_filter"]) expect(html).toContain(`save2026-ctl-${id}`);
    expect(html).not.toContain("save2026-ctl-glitter_coolant");
    expect(html).not.toContain("save2026-ctl-chaos_damper");
    expect(html).toContain("Help out");
    expect(html).not.toMatch(/target/i);
    // Each card lists the TV clues that read it, with live checkmarks.
    expect(html).toMatch(/data-testid="save2026-hint-power_relay"[^>]*>.*Exactly 2 switches ON.*vibe dial \+ chaos damper = 11/);
    expect(html).toContain("1/4 solved");
  });

  it("stage 1: switches are one-tap toggles, dials are steppers with no slider", () => {
    const html = play(show("stage1_switchboard"), "ann");
    expect(html).toMatch(/role="switch" aria-checked="false"/);
    expect(html).toContain('aria-label="Turn vibe dial up"');
    expect(html).toContain('aria-label="Turn vibe dial down"');
    expect(html).not.toContain('type="range"');
    // The dial sits at 0, so "down" is disabled.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Turn vibe dial down"|<button[^>]*aria-label="Turn vibe dial down"[^>]*disabled=""/);
  });

  it("stage 1: a control whose every clue is met turns mint", () => {
    const rules = RULES.map((r) => (r.kind === "switches_on" ? { ...r, satisfied: true } : r));
    const html = play(show("stage1_switchboard", { rules }), "bob");
    expect(html).toMatch(/data-testid="save2026-ctl-glitter_coolant" data-kind="switch" data-settled="true"/);
    expect(html).toMatch(/data-testid="save2026-ctl-chaos_damper" data-kind="dial">/);
  });

  it("stage 1: the auto-advance beat tells phones to keep their hands off", () => {
    const html = play(show("stage1_switchboard", { advancing: true }), "ann");
    expect(html).toContain('data-advancing="true"');
    expect(html).toContain("ALL CLUES SOLVED!");
  });

  it("stage 1: a seat with nothing to flip becomes Mission Control", () => {
    const s = show("stage1_switchboard", { controls: CONTROLS.slice(0, 2) });
    expect(play(s, "zed")).toContain("save2026-mission-control");
  });

  it("stage 1: a boosted dial_sum clue on the phone shows the +2 relay boost that makes it true", () => {
    // Relay ON, dials 5 + 3: the server marks "= 10" solved because of the +2 boost.
    const controls = CONTROLS.map((c) =>
      c.id === "power_relay" ? { ...c, value: true } : c.id === "vibe_dial" ? { ...c, value: 5 } : c.id === "chaos_damper" ? { ...c, value: 3 } : c,
    );
    const rules = RULES.map((r) => (r.kind === "dial_sum" ? { ...r, total: 10, satisfied: true, current: 10 } : r));
    const html = play(show("stage1_switchboard", { controls, rules }), "ann");
    const hint = html.slice(html.indexOf('data-testid="save2026-hint-vibe_dial"'));
    expect(hint).toMatch(/vibe dial \+ chaos damper = 10<b[^>]*data-testid="save2026-boost-dial_sum"[^>]*> \(\+2\)<\/b>/);
    expect(hint).toContain("power relay ON adds +2 to vibe dial");
    // Relay OFF: the twist rule still reads on the phone, but no live boost chip.
    const off = play(show("stage1_switchboard"), "ann");
    expect(off).toContain("power relay ON adds +2 to vibe dial");
    expect(off).not.toContain("save2026-boost-dial_sum");
  });

  it("stage 1 (Codex repro): target 11, Relay ON at +3, both dials at 4 — every card reading the clue explains the solve", () => {
    const controls = CONTROLS.map((c) =>
      c.id === "power_relay" ? { ...c, value: true } : c.id === "vibe_dial" || c.id === "chaos_damper" ? { ...c, value: 4 } : c,
    );
    const rules = RULES.map((r) => (r.kind === "dial_sum" ? { ...r, total: 11, boost: 3, satisfied: true, current: 11 } : r));
    const s = show("stage1_switchboard", { controls, rules });
    // Ann holds the relay + vibe dial, Bob the chaos damper: each card that lists the clue shows the boost.
    for (const [seat, id] of [["ann", "power_relay"], ["ann", "vibe_dial"], ["bob", "chaos_damper"]] as const) {
      const html = play(s, seat);
      const hint = html.slice(html.indexOf(`data-testid="save2026-hint-${id}"`));
      const clue = hint.slice(0, hint.indexOf("</ul>"));
      expect(clue).toMatch(/<li data-met="true">.*vibe dial \+ chaos damper = 11<b[^>]*data-testid="save2026-boost-dial_sum"[^>]*> \(\+3\)<\/b>/);
      expect(clue).toContain("power relay ON adds +3 to vibe dial");
    }
    // The TV card says the same thing, so phone and TV never disagree on why 4 + 4 is 11.
    expect(tv(s)).toContain("power relay ON adds +3 to vibe dial");
  });

  it("stage 1 Simple Mode: plain-English clues and the simple flag", () => {
    const html = play(show("stage1_switchboard"), "ann", true);
    expect(html).toContain('data-simple="true"');
    expect(html).toContain("Exactly 2 switches ON");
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
