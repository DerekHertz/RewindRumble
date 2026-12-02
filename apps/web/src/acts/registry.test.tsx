import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { ShowBanner, answerLabel } from "../pages/PlayController";
import { ACT_MODULES, actTitle, isActShow, phoneHandoff, playViewFor, revealBarFor, tvStageFor, type ActShow, type PhoneHandoff } from "./registry";
import { act1Intro, act1Prompt, act1Reveal, room } from "./receipts/testFixtures";
import { revealShow, voteShow, WYR_PROMPT } from "./hotSeat/hotSeat.fixtures";

const act4 = (step: "intro" | "stage1_switchboard" | "stage2_vault_launch" | "launched"): ShowStateSnapshot => ({
  phase: "act4_save_2026",
  step,
  coopState: {
    controls: [{ id: "power_relay", label: "Power Relay", kind: "switch", value: false, target: true, assignedSeatId: "m-sam", onTarget: false }],
    power: 0,
    stability: 100,
    switchboardCleared: false,
    switchboardForced: false,
    vaultCharge: 0,
    vaultTarget: 40,
    vaultCharged: false,
    launched: step === "launched",
    launchForced: false,
    contributorSeatIds: [],
  },
  version: 9,
  scores: {},
});

const act = (s: ShowStateSnapshot) => {
  if (!isActShow(s)) throw new Error("not an act");
  return s;
};

describe("act registry", () => {
  it("registers Acts 1–4 under their own phase", () => {
    expect(ACT_MODULES.act1_receipts?.phase).toBe("act1_receipts");
    expect(ACT_MODULES.act2_freeze_frame?.phase).toBe("act2_freeze_frame");
    expect(ACT_MODULES.act3_hot_seat?.phase).toBe("act3_hot_seat");
    expect(ACT_MODULES.act4_save_2026?.phase).toBe("act4_save_2026");
  });

  it("resolves a TV stage, a phone view and an Act-N header for Acts 3 and 4", () => {
    const hotSeat = act(voteShow(WYR_PROMPT));
    expect(actTitle(hotSeat)).toBe("Act 3 · Hot Seat: Unhinged Survey");
    expect(tvStageFor(hotSeat, { snapshot: room(hotSeat), membersById: {}, reactions: [] })).not.toBeNull();
    const save = act(act4("stage1_switchboard"));
    expect(actTitle(save)).toBe("Act 4 · Save 2026!");
    expect(tvStageFor(save, { snapshot: room(save), membersById: {}, reactions: [] })).not.toBeNull();
    expect(playViewFor(save, { snapshot: room(save), seatId: "m-mia", simpleMode: true, acceptedRoundId: null, sendShow: () => true })).not.toBeNull();
  });

  it("falls back cleanly for phases nobody has registered yet", () => {
    const bingo = { phase: "act5_wrapped_bingo", step: "intro", roundIndex: 0, totalRounds: 4, answeredSeatIds: [], version: 1, scores: {} } as ActShow;
    if (ACT_MODULES.act5_wrapped_bingo) return; // Act 5 registered by PR-C4: nothing left to fall back for.
    expect(actTitle(bingo)).toBe("Act 5 · Family Wrapped!");
    expect(tvStageFor(bingo, { snapshot: room(bingo), membersById: {}, reactions: [] })).toBeNull();
    expect(playViewFor(bingo, { snapshot: room(bingo), seatId: "m-mia", simpleMode: true, acceptedRoundId: null, sendShow: () => true })).toBeNull();
  });

  it("mounts Act 3's reveal bar only during a reveal", () => {
    const props = { seatId: "m-mia", simpleMode: false, acceptedRoundId: null, sendShow: () => true };
    const reveal = act(revealShow(WYR_PROMPT, {}));
    const bar = revealBarFor(reveal, { ...props, snapshot: room(reveal) });
    expect(bar && renderToStaticMarkup(bar)).toContain('data-testid="hotseat-reveal-bar"');
    const vote = act(voteShow(WYR_PROMPT));
    expect(revealBarFor(vote, { ...props, snapshot: room(vote) })).toBeNull();
    expect(revealBarFor(act(act1Reveal()), { ...props, snapshot: room(act1Reveal()) })).toBeNull();
  });

  it("the lobby is not an act", () => {
    expect(isActShow({ phase: "lobby", step: "idle", version: 0, scores: {} })).toBe(false);
  });
});

describe("phone handoff (D-18: no dead wait screens)", () => {
  it("an open round waits on this phone until it answers", () => {
    expect(phoneHandoff(act(act1Prompt(["m-mia"])), "m-sam", null, null)).toEqual({ mode: "answer", changing: false });
  });

  it("locked in by the server's answered list or by our own ack → Chaos Controller, answer still changeable", () => {
    const locked: PhoneHandoff = { mode: "chaos", reason: "locked", canChange: true };
    expect(phoneHandoff(act(act1Prompt(["m-sam"])), "m-sam", null, null)).toEqual(locked);
    expect(phoneHandoff(act(act1Prompt([])), "m-sam", "a1-0", null)).toEqual(locked);
  });

  it("an ack for an older round does not lock the new one", () => {
    expect(phoneHandoff(act(act1Prompt([])), "m-sam", "a1-0#v2", null).mode).toBe("answer");
  });

  it("Change answer reopens the pad for that round only", () => {
    expect(phoneHandoff(act(act1Prompt(["m-sam"])), "m-sam", "a1-0", "a1-0")).toEqual({ mode: "answer", changing: true });
    expect(phoneHandoff(act(act1Prompt(["m-sam"])), "m-sam", "a1-0", "a1-9").mode).toBe("chaos");
  });

  it("intros and reveals hand straight to the Chaos Controller", () => {
    expect(phoneHandoff(act(act1Intro()), "m-sam", null, null)).toEqual({ mode: "chaos", reason: "intro", canChange: false });
    expect(phoneHandoff(act(act1Reveal()), "m-sam", null, null)).toEqual({ mode: "chaos", reason: "reveal", canChange: false });
  });

  it("an unregistered act with an open round still leaves the phone on the controller", () => {
    const overUnder = { ...act1Prompt([]), phase: "act5_wrapped_bingo", step: "over_under" } as ActShow;
    if (ACT_MODULES.act5_wrapped_bingo) return;
    expect(phoneHandoff(overUnder, "m-sam", null, null)).toEqual({ mode: "chaos", reason: "watch", canChange: false });
  });

  it("Act 4 keeps the co-op controls up through both stages and hands intro / launch to the controller", () => {
    expect(phoneHandoff(act(act4("stage1_switchboard")), "m-sam", null, null)).toEqual({ mode: "answer", changing: false });
    expect(phoneHandoff(act(act4("stage2_vault_launch")), "m-sam", null, null)).toEqual({ mode: "answer", changing: false });
    expect(phoneHandoff(act(act4("intro")), "m-sam", null, null)).toEqual({ mode: "chaos", reason: "intro", canChange: false });
    expect(phoneHandoff(act(act4("launched")), "m-sam", null, null)).toEqual({ mode: "chaos", reason: "watch", canChange: false });
  });
});

describe("ShowBanner", () => {
  const banner = (show: ActShow, handoff: Extract<PhoneHandoff, { mode: "chaos" }>, accepted: Parameters<typeof answerLabel>[1] = null) =>
    renderToStaticMarkup(<ShowBanner show={show} handoff={handoff} seatId="m-sam" accepted={accepted} onChange={() => {}} />);

  it("locked in: one compact row that echoes the pick and offers Change", () => {
    const html = banner(act(act1Prompt(["m-sam"])), { mode: "chaos", reason: "locked", canChange: true }, { seatId: "m-sam", roundId: "a1-0", answer: { kind: "choice", choiceId: "c1" } });
    expect(html).toContain("<strong>Locked in</strong><span>Pick: Grandma Jo</span>");
    expect(html).toMatch(/data-testid="play-change-answer" aria-label="Change answer">Change</);
  });

  it("locked in without a known pick (answered on another connection) still says what to do", () => {
    const html = banner(act(act1Prompt(["m-sam"])), { mode: "chaos", reason: "locked", canChange: true });
    expect(html).toContain("<strong>Locked in</strong><span>Mess around on TV</span>");
  });

  it("reveal: shows this seat's points and no Change answer", () => {
    const html = banner(act(act1Reveal()), { mode: "chaos", reason: "reveal", canChange: false });
    expect(html).toContain("+1,100 points!");
    expect(html).not.toContain("play-change-answer");
  });

  it("names a text answer in quotes and ignores an ack from another round", () => {
    const show = act(act1Prompt(["m-sam"]));
    expect(answerLabel(show, { seatId: "m-sam", roundId: "a1-0", answer: { kind: "text", text: "Sam did it" } })).toBe("“Sam did it”");
    expect(answerLabel(show, { seatId: "m-sam", roundId: "a1-3", answer: { kind: "text", text: "old" } })).toBeNull();
  });
});
