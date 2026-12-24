/**
 * DER-109: survey-results rounds (the pregame question is never re-asked: the family guesses about the answers, and
 * voters sit out a unanimous verdict). DER-110: Act 3's phases (the TV's title card, the GM's round strip).
 */
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { HOT_SEAT_PHASES, HOT_SEAT_PHASE_TITLES, type RoundOutline, type ShowPrompt, type ShowStateSnapshot } from "@rewind-rumble/protocol";
import { HotSeatPlayView, revealLine } from "./HotSeatPlayView";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { MOST_LIKELY_PROMPT, PLAYERS, WYR_PROMPT, makeSnapshot, revealShow, voteShow } from "./hotSeat.fixtures";
import { HOT_SEAT_PHASE_BLURB, howItWorksFor, phaseOpensAt, splitMajority, voteProgress } from "./model";
import { clearSittingOut, noteSittingOut, sitOutLockIn } from "./sittingOut";
import { phoneHandoff } from "../registry";
import { ShowBanner } from "../../pages/PlayController";
import type { HotSeatShow } from "./types";
import { RoundJumper } from "../../pages/GmRemote";

const SPOT_PROMPT: ShowPrompt = {
  roundId: "a3-0",
  kind: "spot_the_minority",
  title: "Beach or snow?",
  body: "Someone in the family picked “Beach”! Who was it?",
  choices: PLAYERS.slice(0, 4).map(({ memberId, name }, i) => ({ id: `c${i}`, label: name, memberId })),
  allowText: false,
  phase: "would_you_rather",
  phaseOpens: true,
  surveyRespondents: 1,
};

const VERDICT_PROMPT: ShowPrompt = {
  ...MOST_LIKELY_PROMPT,
  roundId: "a3-0",
  body: "All 2 family members who answered named the same person! Who?",
  phase: "most_likely",
  surveyRespondents: 2,
};

const tv = (show: HotSeatShow) => renderToStaticMarkup(<HotSeatTvStage show={show} snapshot={makeSnapshot(show)} membersById={{}} reactions={[]} />);
const play = (show: HotSeatShow, seatId: string) =>
  renderToStaticMarkup(<HotSeatPlayView show={show} snapshot={makeSnapshot(show)} seatId={seatId} simpleMode={false} acceptedRoundId={null} sendShow={() => {}} />);

afterEach(() => clearSittingOut());

describe("DER-109 survey-results rounds", () => {
  it("every minority ballot has the same four names, including on the secret picker's phone", () => {
    const show = voteShow(SPOT_PROMPT, []);
    for (const { memberId } of SPOT_PROMPT.choices) {
      const pad = play(show, memberId!);
      expect(pad).not.toContain("hotseat-sitting-out");
      expect(pad.match(/data-choice-id=/g)).toHaveLength(4);
      for (const choice of SPOT_PROMPT.choices) expect(pad).toContain(choice.label);
    }
  });

  it("the phone the round is about (told privately) sits it out; every other phone guesses", () => {
    const show = voteShow(VERDICT_PROMPT, []);
    noteSittingOut("m-nana", { roundId: "a3-0" });
    const nana = play(show, "m-nana");
    expect(nana).toContain('data-testid="hotseat-sitting-out"');
    expect(nana).not.toContain('data-testid="hotseat-choices"');
    const pops = play(show, "m-pops");
    expect(pops).not.toContain("hotseat-sitting-out");
    expect(pops).toContain('data-testid="hotseat-choices"');
  });

  it("the sit-out phone gets its own decoy lock-in, and shows it once the server confirms (PR #173 round 2)", () => {
    const show = voteShow(VERDICT_PROMPT, []);
    noteSittingOut("m-nana", { roundId: "a3-0", lockedIn: false });
    const before = play(show, "m-nana");
    expect(before).toContain('data-testid="hotseat-sitout-lock-in"');
    expect(before).toContain("Keep a straight face. Tap to lock in.");
    expect(sitOutLockIn("a3-0")).toEqual({ type: "show-sit-out-lock-in", roundId: "a3-0" });
    noteSittingOut("m-nana", { roundId: "a3-0", lockedIn: true });
    const after = play(show, "m-nana");
    expect(after).toContain('data-testid="hotseat-sitout-locked"');
    expect(after).not.toContain("hotseat-sitout-lock-in");
    expect(after).not.toContain('data-testid="hotseat-choices"');
  });

  it("a seat that joined after the round opened watches it: no answer screen (PR #173 round 2)", () => {
    const show = voteShow(SPOT_PROMPT, []) as ShowStateSnapshot;
    if (show.phase !== "act3_hot_seat") throw new Error("fixture");
    expect(phoneHandoff(show, "m-pops", null, null)).toEqual({ mode: "answer", changing: false });
    const late = phoneHandoff(show, "m-pops", null, null, "a3-0");
    expect(late).toEqual({ mode: "chaos", reason: "late", canChange: false });
    expect(phoneHandoff(show, "m-pops", null, null, "a3-old")).toEqual({ mode: "answer", changing: false });
    if (late.mode !== "chaos") throw new Error("late");
    expect(renderToStaticMarkup(<ShowBanner show={show} handoff={late} seatId="m-pops" accepted={null} onChange={() => {}} />)).toContain("in from the next round");
  });

  it("a notice for another round or seat never benches this phone", () => {
    noteSittingOut("m-nana", { roundId: "a3-old" });
    expect(play(voteShow(SPOT_PROMPT, []), "m-nana")).not.toContain("hotseat-sitting-out");
    noteSittingOut(null, { roundId: "a3-0" });
    expect(play(voteShow(SPOT_PROMPT, []), "m-nana")).not.toContain("hotseat-sitting-out");
  });

  it("the tip says the round is about the pregame survey, not a live poll", () => {
    expect(howItWorksFor(SPOT_PROMPT)).toMatch(/pregame survey/);
    expect(howItWorksFor({ kind: "who_wrote_that", surveyRespondents: 3 })).toBe("From the pregame survey: guess who wrote this answer");
    expect(howItWorksFor(VERDICT_PROMPT)).toBe("From the pregame survey: guess who the family named");
    // A live poll (nobody answered before the show) keeps its live tip.
    expect(howItWorksFor(WYR_PROMPT)).toBe("Pick a side, then see how the family splits");
    expect(howItWorksFor(MOST_LIKELY_PROMPT)).toBe("Vote for the family member most likely to do it");
    const html = tv(voteShow(SPOT_PROMPT, []));
    expect(html).toMatch(/rr-hs-marquee" data-survey="true"/);
    expect(html).toContain("From the pregame survey: find who picked the other side");
  });

  it("the family's verdict reveal: who they named, who named them, who called it", () => {
    const named = VERDICT_PROMPT.choices.find((c) => c.memberId === "m-derek")!;
    const html = tv(
      revealShow(VERDICT_PROMPT, {
        majorityChoiceIds: [named.id],
        correctChoiceId: named.id,
        note: "The family named Derek!",
        winnerSeatIds: ["m-jess"],
        points: { "m-jess": 500 },
        seatPicks: { "m-jess": { kind: "choice", choiceId: named.id } },
        surveySplit: [
          {
            choiceId: named.id,
            label: "Derek",
            count: 2,
            percent: 100,
            members: [
              { memberId: "m-nana", name: "Nana" },
              { memberId: "m-pops", name: "Pops" },
            ],
          },
        ],
      }),
    );
    expect(html).toContain('data-verdict="true"');
    expect(html).toContain("The family named Derek!");
    expect(html).toMatch(/data-testid="hotseat-named-by".*Nana.*Pops/s);
    expect(html).toMatch(/data-testid="hotseat-guessers".*Jess/s);
  });
});

describe("DER-109 the secret sit-out stays secret until the reveal", () => {
  // The server sends `answeredCount` instead of seat ids while someone secretly sits the round out.
  const secretVote = (answered: number) => ({ ...voteShow(VERDICT_PROMPT, []), answeredCount: answered }) as HotSeatShow;

  it("the TV shows a bare count: no voter faces, no total that counts the seat sitting out", () => {
    const show = secretVote(3);
    expect(voteProgress(show, makeSnapshot(show))).toEqual({ answered: 3, total: null });
    const html = tv(show);
    expect(html).toMatch(/data-testid="hotseat-progress"><b>3<\/b> locked in/);
    expect(html).not.toMatch(/ \/ \d+ voted/);
    expect(html).not.toMatch(/rr-hs-pips[^>]*>\s*<li/);
  });

  it("a Scenario split of three or more sides: the minority is the smallest side anyone picked", () => {
    const side = (choiceId: string, ids: string[], percent: number) => ({
      choiceId,
      label: choiceId,
      count: ids.length,
      percent,
      members: ids.map((memberId) => ({ memberId, name: memberId })),
    });
    const show = revealShow(SPOT_PROMPT, {
      surveySplit: [side("c0", ["m-pops", "m-jess", "m-tio"], 75), side("c1", [], 0), side("c2", ["m-nana"], 25)],
    });
    if (show.step !== "reveal") throw new Error("reveal fixture");
    expect(revealLine(show, "m-nana")).toBe("You were the secret minority! 🤫");
    expect(revealLine(show, "m-pops")).not.toContain("secret minority");
    expect(splitMajority(show.revealData)).toBe(0);
    const tie = { ...show.revealData, surveySplit: [side("c0", ["m-pops"], 34), side("c1", ["m-jess"], 33), side("c2", ["m-nana"], 33)] };
    expect(splitMajority(tie)).toBeNull();
  });
});

describe("DER-110 Act 3 phases", () => {
  it("the TV opens a phase with its title card, only on the phase's first round", () => {
    const html = tv(voteShow(SPOT_PROMPT, []));
    expect(html).toContain('data-testid="hotseat-phase-card"');
    expect(html).toContain('data-phase="would_you_rather"');
    expect(html).toContain(HOT_SEAT_PHASE_BLURB.would_you_rather);
    expect(tv(voteShow({ ...SPOT_PROMPT, phaseOpens: false }, []))).not.toContain("hotseat-phase-card");
    expect(tv(revealShow(SPOT_PROMPT, {}))).not.toContain("hotseat-phase-card");
  });

  it("a phase's first round that opens straight to its reveal still gets the title card (PR #173 round 2)", () => {
    const html = tv(revealShow(SPOT_PROMPT, { openedToReveal: true }));
    expect(html).toContain('data-testid="hotseat-phase-card"');
    expect(html).toContain('data-phase="would_you_rather"');
    expect(tv(revealShow({ ...SPOT_PROMPT, phaseOpens: false }, { openedToReveal: true }))).not.toContain("hotseat-phase-card");
  });

  it("every phase has a title and a blurb, in the order the server plays them", () => {
    expect(HOT_SEAT_PHASES.map((p) => HOT_SEAT_PHASE_TITLES[p])).toEqual([
      "Would You Rather",
      "Finish the Sentence",
      "Most Likely To",
      "Family Feud",
      "Personal Jeopardy",
    ]);
    for (const p of HOT_SEAT_PHASES) expect(HOT_SEAT_PHASE_BLURB[p]).toBeTruthy();
  });

  it("the GM's round strip names each phase once, before its first round", () => {
    const rounds: RoundOutline[] = [
      { index: 0, kind: "spot_the_minority", title: "Beach or snow?", phase: "would_you_rather" },
      { index: 1, kind: "wyr", title: "A or B?", phase: "would_you_rather" },
      { index: 2, kind: "finish_sentence", title: "Never trust a cousin who ____", phase: "finish_sentence" },
      { index: 3, kind: "family_feud", title: "Name a pie", phase: "family_feud" },
      { index: 4, kind: "personal_jeopardy", title: "Personal Jeopardy", phase: "personal_jeopardy" },
    ];
    expect(rounds.map((_, i) => phaseOpensAt(rounds, i))).toEqual(["would_you_rather", null, "finish_sentence", "family_feud", "personal_jeopardy"]);
    const show = voteShow(SPOT_PROMPT, []) as ShowStateSnapshot;
    const html = renderToStaticMarkup(RoundJumper({ show, rounds, sendShow: () => true }) as ReactElement);
    const labels = [...html.matchAll(/data-round-phase="([a-z_]+)"[^>]*>([^<]+)</g)].map((m) => [m[1], m[2]]);
    expect(labels).toEqual([
      ["would_you_rather", "Would You Rather"],
      ["finish_sentence", "Finish the Sentence"],
      ["family_feud", "Family Feud"],
    ]);
    // Each label sits right before its phase's first chip.
    expect(html).toMatch(/data-round-phase="finish_sentence"[^>]*>[^<]*<\/span><button[^>]*data-jump-round="2"/);
    // Rounds without a phase (Acts 1–2) get no labels.
    expect(phaseOpensAt([{}, {}], 0)).toBeNull();
  });
});
