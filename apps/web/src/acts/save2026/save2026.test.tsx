import { describe, expect, it } from "vitest";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  CoopControl,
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
  instructionFor,
  isOpenToAll,
  bonusLine,
  MASH_INPUT,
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

function ctl(id: string, kind: "switch" | "dial", value: boolean | number, target: boolean | number, assignedSeatId?: string): CoopControl {
  return { id, label: id.replace(/_/g, " "), kind, value, target, assignedSeatId, onTarget: value === target };
}

const CONTROLS: CoopControl[] = [
  ctl("power_relay", "switch", false, true, "ann"),
  ctl("glitter_coolant", "switch", true, false, "bob"),
  ctl("snack_reserve", "switch", false, false, "cy"),
  ctl("vibe_dial", "dial", 0, 7, "ann"),
  ctl("chaos_damper", "dial", 4, 4, "bob"),
  ctl("cringe_filter", "dial", 9, 2),
];

function coop(over: Partial<CoopState> = {}): CoopState {
  return {
    controls: CONTROLS,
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
    <Save2026PlayView show={s} snapshot={snapshot(s)} seatId={seatId} simpleMode={simpleMode} acceptedRoundId={null} sendShow={(m) => sent.push(m)} />,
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
    expect(isOpenToAll(ctl("x", "switch", false, true, "ghost"), snap)).toBe(true);
  });

  it("spells out the next move in plain English", () => {
    expect(instructionFor(CONTROLS[0]!, false)).toBe("Tap to turn ON");
    expect(instructionFor(CONTROLS[1]!, true)).toBe("Tap to turn OFF");
    expect(instructionFor(CONTROLS[3]!, 2)).toBe("Tap + until it hits 7");
    expect(instructionFor(CONTROLS[5]!, 9)).toBe("Tap − until it hits 2");
    expect(instructionFor(CONTROLS[4]!, 4)).toBe("On target — leave it!");
  });

  it("drops a confirmed guess so another helper's flip back is not masked", () => {
    const shared = (value: boolean) => [ctl("shared_switch", "switch", value, true)];
    // Helper A taps ON while the server still says OFF.
    let pending: PendingMap = { shared_switch: { base: false, value: true } };
    expect(settlePending(pending, shared(false))).toBe(pending);
    // The server confirms ON: the guess is gone.
    pending = settlePending(pending, shared(true));
    expect(pending).toEqual({});
    // Helper B turns it OFF: A sees the server's OFF, so A's next tap sends ON.
    pending = settlePending(pending, shared(false));
    expect(pending.shared_switch?.value ?? shared(false)[0]!.value).toBe(false);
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

  it("stage 1: live gauges and a status row per control", () => {
    const html = tv(show("stage1_switchboard"));
    expect(html).toMatch(/data-testid="save2026-power"[^>]*data-value="33"/);
    expect(html).toMatch(/data-testid="save2026-stability"[^>]*data-value="65"/);
    expect(html.match(/class="s26-control"/g)).toHaveLength(6);
    expect(html).toMatch(/data-control="chaos_damper" data-status="locked"/);
    expect(html).toMatch(/data-control="power_relay" data-status="action"/);
    expect(html).toContain("LOCKED");
    expect(html).toContain("NEEDS ACTION");
    expect(html).toContain("Aunt Ann");
    // Disconnected owner (greyed sticker) and unassigned control are both open to anyone.
    expect(html).toContain('title="Cousin Cy left — anyone can flip it"');
    expect(html.match(/Anyone!/g)).toHaveLength(2);
    expect(html).toContain("2/6");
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
    expect(html).toContain("Target: ON");
    expect(html).toContain("Target: 7");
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

  it("stage 1: on-target controls turn mint with ✓ ON TARGET!", () => {
    const html = play(show("stage1_switchboard"), "bob");
    expect(html).toMatch(/data-testid="save2026-ctl-chaos_damper" data-kind="dial" data-on-target="true"/);
    expect(html).toContain("ON TARGET!");
  });

  it("stage 1: a seat with nothing to flip becomes Mission Control", () => {
    const s = show("stage1_switchboard", { controls: CONTROLS.slice(0, 2) });
    expect(play(s, "zed")).toContain("save2026-mission-control");
  });

  it("stage 1 Simple Mode: plain-English instructions and the simple flag", () => {
    const html = play(show("stage1_switchboard"), "ann", true);
    expect(html).toContain('data-simple="true"');
    expect(html).toContain("Tap to turn ON");
    expect(html).toContain("Tap + until it hits 7");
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
  });

  it("launched: contributors see their bonus", () => {
    expect(play(show("launched", { launched: true, contributorSeatIds: ["ann"] }), "ann")).toContain("Team vault bonus awarded!");
    expect(play(show("launched", { launched: true, contributorSeatIds: ["ann"] }), "bob")).toContain("Mash harder next year!");
  });
});
