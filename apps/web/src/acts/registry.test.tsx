import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { ShowBanner, answerLabel } from "../pages/PlayController";
import { ACT_MODULES, actTitle, isActShow, phoneHandoff, playViewFor, tvStageFor, type ActShow, type PhoneHandoff } from "./registry";
import { act1Intro, act1Prompt, act1Reveal, room } from "./receipts/testFixtures";

const act = (s: ShowStateSnapshot) => {
  if (!isActShow(s)) throw new Error("not an act");
  return s;
};

describe("act registry", () => {
  it("registers Acts 1 and 2 under their own phase", () => {
    expect(ACT_MODULES.act1_receipts?.phase).toBe("act1_receipts");
    expect(ACT_MODULES.act2_freeze_frame?.phase).toBe("act2_freeze_frame");
  });

  it("falls back cleanly for phases nobody has registered yet", () => {
    const hotSeat = { phase: "act3_hot_seat", step: "intro", roundIndex: 0, totalRounds: 4, answeredSeatIds: [], version: 1, scores: {} } as ActShow;
    expect(actTitle(hotSeat)).toBe("Act 3 · Hot Seat!");
    expect(tvStageFor(hotSeat, { snapshot: room(hotSeat), membersById: {}, reactions: [] })).toBeNull();
    expect(playViewFor(hotSeat, { snapshot: room(hotSeat), seatId: "m-mia", simpleMode: true, acceptedRoundId: null, sendShow: () => true })).toBeNull();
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
    const vote = { ...act1Prompt([]), phase: "act3_hot_seat", step: "vote" } as ActShow;
    expect(phoneHandoff(vote, "m-sam", null, null)).toEqual({ mode: "chaos", reason: "watch", canChange: false });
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
