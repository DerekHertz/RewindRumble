import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { PlayShowStatus, ShowBanner, answerLabel } from "../pages/PlayController";
import { PadSteer, RingSteer } from "../lib/steering";
import { ACT_TITLES, type ActPhase } from "./types";
import { ACT_MODULES, actTitle, isActShow, isCheerStep, phoneHandoff, playViewFor, revealBarFor, showSteerKey, tvStageFor, type ActShow, type PhoneHandoff } from "./registry";
import { act1Intro, act1Prompt, act1Reveal, room } from "./receipts/testFixtures";
import { revealShow, voteShow, WYR_PROMPT } from "./hotSeat/hotSeat.fixtures";

const act4 = (step: "intro" | "stage1_switchboard" | "stage2_vault_launch" | "launched"): ShowStateSnapshot => ({
  phase: "act4_save_2026",
  step,
  coopState: {
    squads: [],
    missionVisit: 0,
    fuel: 0,
    fuelTarget: 100,
    tasksDone: 0,
    tasksMissed: 0,
    tasksToFill: 6,
    tank: "filling",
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

const goalCells = (): Extract<ShowStateSnapshot, { step: "bingo_spotlight" }>["bingoSpotlight"]["cells"] =>
  Array.from({ length: 25 }, (_, index) =>
    index === 12 ? { index, text: "Optional Freebie", state: "hidden" as const, freeSpace: true as const } : { index, text: `Goal ${index + 1}`, state: index < 5 ? ("done" as const) : ("hidden" as const) },
  );

const act5Spotlight = (): ShowStateSnapshot => ({
  phase: "act5_wrapped_bingo",
  step: "bingo_spotlight",
  bingoSpotlight: { memberIndex: 0, totalMembers: 2, memberId: "m-mia", memberName: "Mia", cells: goalCells(), revealedLines: 1, reactions: {} },
  version: 40,
  scores: {},
});

const act5Bet = (answered: string[] = []): ShowStateSnapshot => ({
  phase: "act5_wrapped_bingo",
  step: "goal_guess",
  roundIndex: 0,
  totalRounds: 2,
  bingoCards: 2,
  prompt: {
    roundId: "a5-0",
    kind: "goal_guess",
    title: "How many 2026 goals did Mia crush?",
    body: "Lock in your guess before we stamp their live card!",
    choices: [
      { id: "c0", label: "0–6 goals" },
      { id: "c1", label: "7–12 goals" },
      { id: "c2", label: "13–18 goals" },
      { id: "c3", label: "19–24 goals" },
    ],
    allowText: false,
  },
  answeredSeatIds: answered,
  version: 41,
  scores: {},
});

const act5BetReveal = (): ShowStateSnapshot => {
  const bet = act5Bet(["m-sam"]);
  if (bet.phase !== "act5_wrapped_bingo" || bet.step !== "goal_guess") throw new Error("fixture");
  return {
    ...bet,
    step: "goal_guess_reveal",
    revealData: { correctChoiceId: "c1", actualValue: 9, tally: [], customAnswers: [], textAnswers: [], majorityChoiceIds: [], winnerSeatIds: ["m-sam"], points: { "m-sam": 500, "m-kai": 200 }, seatPicks: { "m-sam": { kind: "choice", choiceId: "c1" }, "m-kai": { kind: "choice", choiceId: "c2" } } },
    version: 42,
  };
};

const finalePodium = (): ShowStateSnapshot => ({
  phase: "finale_awards",
  step: "podium",
  awards: [{ id: "champion", title: "Overall Champion", blurb: "Most points.", winners: [{ seatId: "m-mia", name: "Mia", value: 1200, place: 1 }] }],
  personalAwards: { "m-sam": { awardId: "toot_monarch", title: "Toot Monarch", blurb: "Most toots on the island." } },
  version: 50,
  scores: { "m-mia": 1200, "m-sam": 300 },
});

const act = (s: ShowStateSnapshot) => {
  if (!isActShow(s)) throw new Error("not an act");
  return s;
};

describe("act registry", () => {
  it("registers every act phase, Acts 1–5 and the Finale, under its own phase", () => {
    const phases = Object.keys(ACT_TITLES) as ActPhase[];
    expect(phases).toHaveLength(6);
    for (const phase of phases) expect(ACT_MODULES[phase]?.phase).toBe(phase);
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

  it("resolves a TV stage, a phone view and a prefixed header for Act 5 and the Finale", () => {
    const play = { seatId: "m-sam", simpleMode: true, acceptedRoundId: null, sendShow: () => true };
    const bingo = act(act5Spotlight());
    expect(actTitle(bingo)).toBe("Act 5 · 2026 Goal Bingo");
    // DER-78: Act 5 is all Goal Bingo now; with no goal cards the intro skips to the Finale under the same header.
    const intro = (bingoCards?: number) => act({ phase: "act5_wrapped_bingo", step: "intro", roundIndex: 0, totalRounds: bingoCards ?? 0, answeredSeatIds: [], bingoCards, version: 3, scores: {} });
    expect(actTitle(intro(0))).toBe("Act 5 · 2026 Goal Bingo");
    expect(actTitle(intro(2))).toBe("Act 5 · 2026 Goal Bingo");
    expect(actTitle(intro())).toBe("Act 5 · 2026 Goal Bingo");
    const bingoTv = tvStageFor(bingo, { snapshot: room(bingo), membersById: {}, reactions: [] });
    expect(bingoTv && renderToStaticMarkup(bingoTv)).toContain('data-testid="wrapped-bingo-board"');
    const bet = act(act5Bet());
    expect(playViewFor(bet, { ...play, snapshot: room(bet) })).not.toBeNull();
    const podium = act(finalePodium());
    expect(actTitle(podium)).toBe("Finale · 2026 Wrapped Awards");
    const podiumTv = tvStageFor(podium, { snapshot: room(podium), membersById: {}, reactions: [] });
    expect(podiumTv && renderToStaticMarkup(podiumTv)).toContain('data-testid="finale-champion"');
    const badge = playViewFor(podium, { ...play, snapshot: room(podium) });
    expect(badge && renderToStaticMarkup(badge)).toContain("Toot Monarch");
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

  it("mounts Act 5's Goal Bingo cheers on the spotlight (no revealData), not on an open bet", () => {
    const props = { seatId: "m-sam", acceptedRoundId: null, sendShow: () => true };
    const spot = act(act5Spotlight());
    expect(isCheerStep(spot)).toBe(true);
    const simple = revealBarFor(spot, { ...props, simpleMode: true, snapshot: room(spot) });
    const simpleHtml = simple ? renderToStaticMarkup(simple) : "";
    expect(simpleHtml).toContain('data-testid="wrapped-bingo-cheerbar"');
    expect(simpleHtml.match(/data-testid="wrapped-bingo-react-/g)).toHaveLength(2);
    const full = revealBarFor(spot, { ...props, simpleMode: false, snapshot: room(spot) });
    expect((full ? renderToStaticMarkup(full) : "").match(/data-testid="wrapped-bingo-react-/g)).toHaveLength(4);
    const bet = act(act5Bet());
    expect(isCheerStep(bet)).toBe(false);
    expect(revealBarFor(bet, { ...props, simpleMode: true, snapshot: room(bet) })).toBeNull();
  });

  it("PR #160: mounts Act 5's reveal card on the live phone at the Goal Count Guess reveal (Close! and the real count)", () => {
    const reveal = act(act5BetReveal());
    expect(isCheerStep(reveal)).toBe(true);
    const html = (seatId: string, simpleMode: boolean) => {
      const bar = revealBarFor(reveal, { seatId, simpleMode, acceptedRoundId: "a5-0", sendShow: () => true, snapshot: room(reveal) });
      return bar ? renderToStaticMarkup(bar) : "";
    };
    expect(html("m-sam", true)).toContain('data-testid="wrapped-bingo-play-reveal"');
    expect(html("m-sam", true)).toContain("Nailed it!");
    expect(html("m-sam", false)).toMatch(/Crushed <b class="rr-numeral">9<\/b> of 24 goals/);
    expect(html("m-kai", false)).toContain("Close!");
    // Simple Mode keeps the full pick banner: the reveal card is not a cheer strip.
    const handoff = phoneHandoff(reveal, "m-sam", "a5-0", null);
    if (handoff.mode !== "chaos") throw new Error("reveal hands off to the Chaos Controller");
    const status = renderToStaticMarkup(
      <PlayShowStatus show={reveal} handoff={handoff} room={room(reveal)} seatId="m-sam" simple accepted={{ seatId: "m-sam", roundId: "a5-0", answer: { kind: "choice", choiceId: "c1" } }} sendShow={() => true} onChange={() => {}} />,
    );
    expect(status).toContain("Your pick: 7–12 goals");
    expect(status).toContain('data-testid="wrapped-bingo-play-reveal"');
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

  it("Act 5: an unplaced bet takes the screen, a placed one locks in, the Goal Bingo spotlight is the controller", () => {
    expect(phoneHandoff(act(act5Bet()), "m-sam", null, null)).toEqual({ mode: "answer", changing: false });
    expect(phoneHandoff(act(act5Bet(["m-sam"])), "m-sam", null, null)).toEqual({ mode: "chaos", reason: "locked", canChange: true });
    expect(phoneHandoff(act(act5Spotlight()), "m-sam", null, null)).toEqual({ mode: "chaos", reason: "watch", canChange: false });
  });

  it("the Finale keeps the personal award badge on the phone for the whole podium", () => {
    expect(phoneHandoff(act(finalePodium()), "m-sam", null, null)).toEqual({ mode: "answer", changing: false });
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

  it("Goal Bingo: the status names whose card is up, full or compact", () => {
    const watch = { mode: "chaos", reason: "watch", canChange: false } as const;
    expect(banner(act(act5Spotlight()), watch)).toContain("<strong>Cheer for Mia!</strong><span>Act 5 · 2026 Goal Bingo</span>");
    const compact = renderToStaticMarkup(<ShowBanner show={act(act5Spotlight())} handoff={watch} seatId="m-sam" accepted={null} compact onChange={() => {}} />);
    expect(compact).toContain("<strong>Cheer for Mia!</strong>");
    expect(compact).not.toContain("<span>");
  });

  it("a step with nothing to answer outside Goal Bingo still says to watch the TV", () => {
    const watch = { mode: "chaos", reason: "watch", canChange: false } as const;
    expect(banner(act(act4("launched")), watch)).toContain("<strong>Eyes on the TV! Mess around meanwhile</strong>");
  });

  it("names a text answer in quotes and ignores an ack from another round", () => {
    const show = act(act1Prompt(["m-sam"]));
    expect(answerLabel(show, { seatId: "m-sam", roundId: "a1-0", answer: { kind: "text", text: "Sam did it" } })).toBe("“Sam did it”");
    expect(answerLabel(show, { seatId: "m-sam", roundId: "a1-3", answer: { kind: "text", text: "old" } })).toBeNull();
  });
});

describe("steering release on host transitions (D-18)", () => {
  /**
   * `/play` drops held steering whenever `showSteerKey` changes (`useReleaseWhenAway`), with the Chaos
   * Controller still mounted. This drives that same rule over the real steering classes.
   */
  const follow = (release: () => void) => {
    let key = "";
    return (show: ShowStateSnapshot | null) => {
      const next = showSteerKey(show);
      if (key && next !== key) release();
      key = next;
    };
  };

  it("a held Simple arrow stops (zero move) when Goal Count Guess lock-in turns into the reveal", () => {
    const move = vi.fn();
    const pad = new PadSteer({ move, now: () => 0 });
    const onShow = follow(() => pad.releaseAll());
    onShow(act5Bet(["m-sam"]));
    pad.press(1, "N");
    onShow({ ...act5Bet(["m-sam"]), version: 99 }); // same step: still walking
    expect(move).toHaveBeenLastCalledWith({ x: 0, y: 1 });
    onShow(act5BetReveal());
    expect(move).toHaveBeenLastCalledWith({ x: 0, y: 0 });
    // The finger is still down and wiggles: north → zero stays zero until a fresh pointerdown.
    const calls = move.mock.calls.length;
    pad.slide(1, "N");
    pad.slide(1, "E");
    onShow({ ...act5BetReveal(), version: 100 });
    expect(move).toHaveBeenCalledTimes(calls);
    pad.press(2, "N");
    expect(move).toHaveBeenLastCalledWith({ x: 0, y: 1 });
  });

  it("a Full ring drag stops on the next round and on leaving the act", () => {
    const move = vi.fn();
    const ring = new RingSteer({ move, now: () => 0 });
    const onShow = follow(() => ring.releaseAll());
    onShow(act1Prompt([]));
    ring.grab(1, { x: 1, y: 0 });
    expect(move).toHaveBeenLastCalledWith({ x: 1, y: 0 });
    onShow(act1Reveal());
    expect(move).toHaveBeenLastCalledWith({ x: 0, y: 0 });
    const calls = move.mock.calls.length;
    ring.drag(1, { x: 0.98, y: 0.05 }); // post-release jitter from the same finger
    expect(move).toHaveBeenCalledTimes(calls);
  });

  it("keys on phase, step and round, not on the version", () => {
    expect(showSteerKey(act5Bet())).not.toBe(showSteerKey(act5BetReveal()));
    expect(showSteerKey(act5Bet())).toBe(showSteerKey({ ...act5Bet(), version: 77 }));
    expect(showSteerKey(act5Spotlight())).not.toBe(showSteerKey(act5Bet()));
    expect(showSteerKey(null)).toBe("lobby");
  });
});
