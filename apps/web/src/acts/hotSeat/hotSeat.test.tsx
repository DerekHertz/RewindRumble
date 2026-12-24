import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ShowRoomClientMessage } from "@rewind-rumble/protocol";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { stageCueFor } from "../../kit3d/sets/cue";
import { ChoiceList, HotSeatPlayView, HotSeatRevealBar, ReactionStrip, joinLabels, revealLine, sendPick } from "./HotSeatPlayView";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { hotSeatModule } from "./index";
import {
  MAX_TEXT_CHARS,
  choiceAnswer,
  hotSeatWinners,
  isLockedIn,
  memberIndex,
  reactMessage,
  revealSplit,
  tallyRows,
  textAnswer,
  topRows,
  voteProgress,
  writeIns,
  feudRows,
  surveyCallout,
  authorChoice,
  rightGuessers,
  revealPickers,
  MAX_PICKER_FACES,
  LONG_WRITE_IN_CHARS,
  writeInParade,
  writeInCeiling,
  revealOverflowPx,
  paradeOverflowPx,
  revealFoldPx,
  type WriteIn,
} from "./model";
import {
  FIT_CASES,
  LONG_TIE,
  PARTY_SEATS,
  makePartySnapshot,
  partyMostLikelyReveal,
  partyScenarioReveal,
  partySurveySaysReveal,
  partyWhoWroteReveal,
  PARTY_MOST_LIKELY_PROMPT,
  SURVEY_SAYS_PROMPT,
  WHO_WROTE_PROMPT,
  makeDemoSnapshot,
  surveySaysReveal,
  surveySaysVote,
  whoWroteReveal,
  whoWroteVote,
  MOST_LIKELY_PROMPT,
  REACTION_BURSTS,
  SCENARIO_PROMPT,
  WYR_PROMPT,
  introShow,
  makeSnapshot,
  mostLikelyReveal,
  mostLikelyTie,
  scenarioReveal,
  voteShow,
  wyrReveal,
} from "./hotSeat.fixtures";
import type { HotSeatRevealShow, HotSeatShow } from "./types";

function tv(show: HotSeatShow, reactions = REACTION_BURSTS.slice(0, 0)): string {
  return renderToStaticMarkup(
    <HotSeatTvStage show={show} snapshot={makeSnapshot(show)} membersById={{}} reactions={reactions} />,
  );
}

function play(
  show: HotSeatShow,
  opts: { simpleMode?: boolean; seatId?: string; acceptedRoundId?: string | null } = {},
): string {
  return renderToStaticMarkup(
    <HotSeatPlayView
      show={show}
      snapshot={makeSnapshot(show)}
      seatId={opts.seatId ?? "m-derek"}
      simpleMode={opts.simpleMode ?? false}
      acceptedRoundId={opts.acceptedRoundId ?? null}
      sendShow={() => {}}
    />,
  );
}

/** Every `<button>` element in a rendered (not mounted) tree, so handlers can be fired without a DOM. */
function buttons(node: ReactNode): ReactElement<{ onClick?: () => void; [k: string]: unknown }>[] {
  const out: ReactElement<{ onClick?: () => void; [k: string]: unknown }>[] = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(n)) return;
    if (n.type === "button") out.push(n);
    walk(n.props.children);
  };
  walk(node);
  return out;
}

const asReveal = (s: HotSeatShow) => s as HotSeatRevealShow;

describe("hotSeatModule", () => {
  it("registers Act 3 with both views", () => {
    expect(hotSeatModule.phase).toBe("act3_hot_seat");
    expect(hotSeatModule.title).toBe("Hot Seat: Unhinged Survey");
    expect(hotSeatModule.RevealBar).toBe(HotSeatRevealBar);
    expect(hotSeatModule.TvStage).toBe(HotSeatTvStage);
    expect(hotSeatModule.PlayView).toBe(HotSeatPlayView);
  });
});

describe("HotSeatTvStage", () => {
  it("intro: title card with the round count", () => {
    const html = tv(introShow);
    expect(html).toContain('data-step="intro"');
    expect(html).toMatch(/Hot Seat:.*Unhinged Survey/);
    expect(html).toContain("11 questions");
  });

  it("shows the keyboard in both modes and names the non-player only on reveal", () => {
    const prompt = { ...WHO_WROTE_PROMPT, choices: [], allowText: true };
    const open = voteShow(prompt);
    for (const simpleMode of [true, false]) {
      const pad = play(open, { simpleMode });
      expect(pad).toContain("Your guess");
      expect(pad).toContain("Type a name");
    }
    expect(tv(open)).not.toContain("Said by Sky");
    expect(tv(open)).toContain("Guess the name");
    expect(tv(open)).not.toContain("family member");
    const shown = { ...asReveal(whoWroteReveal), prompt, revealData: {
      ...asReveal(whoWroteReveal).revealData, note: "Said by Sky", correctChoiceId: undefined,
      textAnswers: [{ seatId: "m-derek", text: "Wrong guess" }, { seatId: "m-nana", text: "SKY!" }],
      winnerSeatIds: ["m-nana"], points: { "m-derek": 100, "m-nana": 1100 },
    } };
    for (const text of ["Said by Sky", "Wrong guess", "SKY!"]) expect(tv(shown)).toContain(text);
    expect(revealLine(shown, "m-nana")).toContain("Correct! Said by Sky");
    expect(revealLine(shown, "m-derek")).toContain("Said by Sky +100");
  });

  it("vote (wyr): question, Side A vs Side B and live progress", () => {
    const html = tv(voteShow(WYR_PROMPT));
    expect(html).toContain('data-kind="wyr"');
    expect(html).toContain('data-testid="hotseat-sides"');
    expect(html).toContain("Eat the mystery fridge Tupperware");
    expect(html).toContain("Lick the airport security bin");
    expect(html).toContain("Would You Rather");
    expect(html).toContain("3 / 11");
    // 3 answered of 5 connected.
    expect(html).toMatch(/<b>3<\/b> \/ 5 voted/);
  });

  it("vote (scenario): lettered options and a write-in hint", () => {
    const html = tv(voteShow(SCENARIO_PROMPT));
    expect(html).toContain('data-testid="hotseat-options"');
    expect(html.match(/rr-hs-letter/g)).toHaveLength(4);
    expect(html).toContain("Write-ins welcome");
  });

  it("vote (most_likely): one nominee badge per family member", () => {
    const html = tv(voteShow(MOST_LIKELY_PROMPT));
    expect(html).toContain('data-testid="hotseat-nominees"');
    expect(html.match(/class="rr-hs-nominee"/g)).toHaveLength(MOST_LIKELY_PROMPT.choices.length);
  });

  it("never renders reveal data while voting", () => {
    const html = tv(voteShow(WYR_PROMPT));
    expect(html).not.toContain("hotseat-reveal");
    expect(html).not.toContain("Survey says");
  });

  it("vote: crowd reaction pops", () => {
    const html = tv(voteShow(WYR_PROMPT), REACTION_BURSTS);
    expect(html).toContain('data-testid="hotseat-pops"');
    expect(html).toContain("🔥");
    expect(html).toContain("👏");
    expect(html).toContain("Nana");
  });

  it("reveal (wyr): live vs survey split bars with the survey majority", () => {
    const html = tv(wyrReveal);
    expect(html).toMatch(/Family pre-game survey<\/span> vs\. <span[^>]*>tonight&#x27;s room!/);
    expect(html.match(/rr-hs-bar is-live/g)).toHaveLength(2);
    expect(html.match(/rr-hs-bar is-survey/g)).toHaveLength(2);
    expect(html).toContain('data-pct="78"'); // 7 of 9 survey answers
    expect(html).toContain('data-pct="60"'); // 3 of 5 live votes
    expect(html).toContain("Survey says!");
    expect(html).toContain("2 read the room");
    expect(html).toContain("+500");
  });

  it("reveal (scenario): a speech-bubble parade of write-ins, tonight's signed by their author (#111)", () => {
    const html = tv(scenarioReveal);
    expect(html).toContain('data-testid="hotseat-writeins"');
    expect(html).toContain("Hand them a slice of Nana&#x27;s fruitcake as a bribe");
    expect(html).toContain("Blame the GPS lady");
    expect(html.match(/class="rr-hs-bubble"/g)).toHaveLength(4);
    // Tonight's typed answer leads the parade with its author's face; the pre-game survey's stay anonymous.
    const parade = html.slice(html.indexOf("hotseat-writeins"), html.indexOf("hotseat-scores"));
    const bubbles = parade.split('class="rr-hs-bubble"').slice(1);
    expect(bubbles[0]).toContain("Blame the GPS lady");
    expect(bubbles[0]).toContain('data-pickers="m-tio"');
    expect(bubbles[0]).toContain('aria-label="Tío Rob"');
    for (const b of bubbles.slice(1)) expect(b).not.toContain("data-pickers");
  });

  it("reveal (most_likely): crowns the single Hot Seat winner", () => {
    const html = tv(mostLikelyReveal);
    expect(html).toContain('data-winners="1"');
    expect(html).toContain("Pops is in the Hot Seat!");
    expect(html).toContain("rr-hs-crown");
    expect(html).toContain('data-testid="hotseat-scores"');
  });

  it("reveal (most_likely): a tie shares the seat and a replay says it already scored", () => {
    const html = tv(mostLikelyTie);
    expect(html).toContain('data-winners="2"');
    expect(html).toContain("Tie! Nana &amp; Pops share the Hot Seat!");
    expect(html).toContain('data-already-scored="true"');
    expect(html).not.toContain("+500");
  });

  it("reveal (most_likely): nobody voted", () => {
    const html = tv(asRevealWith(mostLikelyTie, { majorityChoiceIds: [], alreadyScored: undefined }));
    expect(html).toContain('data-winners="0"');
  });
});

describe("HotSeatTvStage empty reveal", () => {
  const silent = { tally: [], surveyTally: [], textAnswers: [], majorityChoiceIds: [], winnerSeatIds: [], points: {} };

  it("says nobody voted when there are no survey or live votes", () => {
    for (const show of [wyrReveal, scenarioReveal]) {
      const html = tv(asRevealWith(show, silent));
      expect(html).toContain("Nobody voted yet!");
      expect(html).not.toContain("has spoken");
    }
  });

  it("counts a written answer as the room speaking", () => {
    const html = tv(asRevealWith(scenarioReveal, { ...silent, textAnswers: [{ seatId: "m-tio", text: "Run" }] }));
    expect(html).toContain("has spoken");
  });
});

function asRevealWith(show: HotSeatShow, patch: Partial<HotSeatRevealShow["revealData"]>): HotSeatShow {
  const r = asReveal(show);
  return { ...r, revealData: { ...r.revealData, ...patch } };
}

describe("HotSeatPlayView", () => {
  it("intro: a compact get-ready card", () => {
    const html = play(introShow);
    expect(html).toContain('data-step="intro"');
    expect(html).toContain("11 questions");
  });

  it("vote: full mode lists every choice; Most Likely To uses a two-column grid", () => {
    const wyr = play(voteShow(WYR_PROMPT, []));
    expect(wyr).toContain('data-mode="full"');
    expect(wyr.match(/data-choice-id=/g)).toHaveLength(2);
    expect(play(voteShow(MOST_LIKELY_PROMPT, []))).toContain("rr-hsp-choices is-grid");
  });

  it("vote: Simple Mode stacks one column (no grid) and hides the keyboard behind a big button", () => {
    const ml = play(voteShow(MOST_LIKELY_PROMPT, []), { simpleMode: true });
    expect(ml).toContain('data-mode="simple"');
    expect(ml).toContain("rr-hsp is-simple");
    expect(ml).not.toContain("is-grid");
    const sc = play(voteShow(SCENARIO_PROMPT, []), { simpleMode: true });
    expect(sc).toContain("Write my own answer");
    expect(sc).not.toContain("<textarea");
    expect(play(voteShow(SCENARIO_PROMPT, []))).toContain("<textarea");
  });

  it("vote: keeps the controls up when locked in, with no second banner", () => {
    const html = play(voteShow(WYR_PROMPT, ["m-derek"]), { acceptedRoundId: WYR_PROMPT.roundId });
    expect(html).toContain("data-choice-id");
    expect(html).not.toContain("Locked in!");
    expect(html).not.toContain("Change answer");
  });

  it("vote: highlights a sent pick only once the server confirms it", () => {
    const show = voteShow(WYR_PROMPT, []);
    const msg = choiceAnswer(WYR_PROMPT.roundId, "c1");
    sendPick(() => undefined, "m-pick", WYR_PROMPT.roundId, msg, { choiceId: "c1", label: "Lick it" });
    expect(play(show, { seatId: "m-pick" })).not.toContain("is-picked");
    const confirmed = play(show, { seatId: "m-pick", acceptedRoundId: WYR_PROMPT.roundId });
    expect(confirmed).toContain("is-picked");
    expect(confirmed).toContain("Your pick: <b>Lick it</b>");
  });

  it("vote: a refused send is not remembered and does not replace the earlier pick", () => {
    const show = voteShow(WYR_PROMPT, ["m-drop"]);
    const msg = choiceAnswer(WYR_PROMPT.roundId, "c0");
    sendPick(() => false, "m-drop", WYR_PROMPT.roundId, msg, { choiceId: "c0", label: "Eat it" });
    expect(play(show, { seatId: "m-drop" })).not.toContain("is-picked");
    sendPick(() => true, "m-drop", WYR_PROMPT.roundId, msg, { choiceId: "c0", label: "Eat it" });
    sendPick(() => false, "m-drop", WYR_PROMPT.roundId, msg, { choiceId: "c1", label: "Lick it" });
    expect(play(show, { seatId: "m-drop" })).toContain("Your pick: <b>Eat it</b>");
  });

  it("reveal: the phone is on the Chaos Controller, so the act hands its personal line to the shell (#78)", () => {
    expect(play(wyrReveal, { seatId: "m-nana" })).not.toContain("You read the room");
    expect(hotSeatModule.revealLine(wyrReveal, "m-nana")).toBe("You read the room! +500 points!");
    expect(hotSeatModule.revealLine(voteShow(WYR_PROMPT), "m-nana")).toBeNull();
  });

  it("revealLine covers hot-seated, scored, replay, outvoted and absent", () => {
    expect(revealLine(asReveal(mostLikelyReveal), "m-pops")).toBe("You're in the Hot Seat!");
    expect(revealLine(asReveal(scenarioReveal), "m-tio")).toBe("+100 points for playing.");
    expect(revealLine(asReveal(mostLikelyTie), "m-derek")).toBe("Replay: points already counted.");
    expect(revealLine(asReveal(wyrReveal), "m-derek")).toBe("The family saw it differently.");
    expect(revealLine(asReveal(wyrReveal), "m-ava")).toBe("Results are on the TV!");
  });

  it("PR #92 review: a nominee who voted for themself and won sees the Hot Seat and the points", () => {
    const self = asReveal(
      asRevealWith(mostLikelyReveal, {
        winnerSeatIds: ["m-nana", "m-derek", "m-jess", "m-pops"],
        points: { "m-nana": 500, "m-derek": 500, "m-jess": 500, "m-pops": 500 },
      }),
    );
    expect(revealLine(self, "m-pops")).toBe("You're in the Hot Seat! +500 points!");
    expect(revealLine(self, "m-nana")).toBe("You read the room! +500 points!");
  });

  it("PR #92 review: points read like `+12,500 points!`, with a thousands separator and the word points", () => {
    expect(revealLine(asReveal(asRevealWith(wyrReveal, { points: { "m-nana": 12500 } })), "m-nana")).toBe("You read the room! +12,500 points!");
  });
});

describe("payloads", () => {
  it("a choice tap sends exactly show-submit-answer with roundId + choiceId", () => {
    const onPick = vi.fn();
    const tree = ChoiceList({
      prompt: WYR_PROMPT,
      simpleMode: true,
      members: {},
      pickedId: null,
      onPick: (c) => onPick(choiceAnswer(WYR_PROMPT.roundId, c.id)),
    });
    const [a, b] = buttons(tree);
    b.props.onClick?.();
    a.props.onClick?.();
    expect(onPick.mock.calls.map(([m]) => m as ShowRoomClientMessage)).toEqual([
      { type: "show-submit-answer", roundId: "a3-0", choiceId: "c1" },
      { type: "show-submit-answer", roundId: "a3-0", choiceId: "c0" },
    ]);
  });

  it("Most Likely To buttons carry the nominee's choice id", () => {
    const picked: string[] = [];
    const tree = ChoiceList({
      prompt: MOST_LIKELY_PROMPT,
      simpleMode: false,
      members: memberIndex(makeSnapshot(introShow)),
      pickedId: "c2",
      onPick: (c) => picked.push(c.id),
    });
    const all = buttons(tree);
    expect(all).toHaveLength(MOST_LIKELY_PROMPT.choices.length);
    expect(all[2].props["aria-pressed"]).toBe(true);
    all[4].props.onClick?.();
    expect(picked).toEqual(["c4"]);
  });

  it("text answers are trimmed, capped at the server limit and never empty", () => {
    expect(textAnswer("a3-2", "  Blame the GPS  ")).toEqual({
      type: "show-submit-answer",
      roundId: "a3-2",
      text: "Blame the GPS",
    });
    expect(textAnswer("a3-2", "   ")).toBeNull();
    expect(Array.from(textAnswer("a3-2", "🔥".repeat(200))!.text)).toHaveLength(MAX_TEXT_CHARS);
  });

  it("reaction buttons send show-react with the reaction id", () => {
    const sent: ShowRoomClientMessage[] = [];
    const tree = ReactionStrip({ onReact: (r) => sent.push(reactMessage(r)), disabled: false });
    for (const b of buttons(tree)) b.props.onClick?.();
    expect(sent).toEqual([
      { type: "show-react", reaction: "crushed_it" },
      { type: "show-react", reaction: "applause" },
    ]);
  });
});

describe("model", () => {
  it("vote progress counts connected seats plus anyone who answered then dropped", () => {
    const show = voteShow(WYR_PROMPT, ["m-nana", "m-ava"]);
    expect(voteProgress(show, makeSnapshot(show))).toEqual({ answered: 2, total: 6 });
  });

  it("tally percentages are 0 with no votes", () => {
    expect(tallyRows([{ choiceId: "c0", label: "A", count: 0 }])[0].pct).toBe(0);
  });

  it("revealSplit omits survey bars when nobody pre-answered", () => {
    const rows = revealSplit(MOST_LIKELY_PROMPT, asReveal(mostLikelyTie).revealData);
    expect(rows.every((r) => r.survey === null)).toBe(true);
    expect(rows.filter((r) => r.isMajority).map((r) => r.choice.id)).toEqual(["c0", "c1"]);
  });

  it("topRows keeps the majority plus the most-voted, in prompt order", () => {
    const rows = revealSplit(MOST_LIKELY_PROMPT, asReveal(mostLikelyReveal).revealData);
    expect(topRows(rows, 3).map((r) => r.choice.id)).toEqual(["c0", "c1", "c2"]);
    expect(topRows(rows.slice(0, 2), 3)).toHaveLength(2);
  });

  it("hotSeatWinners follows majorityChoiceIds", () => {
    expect(hotSeatWinners(MOST_LIKELY_PROMPT, asReveal(mostLikelyTie).revealData).map((c) => c.label)).toEqual([
      "Nana",
      "Pops",
    ]);
  });

  it("writeIns merges survey and live text, de-duplicated", () => {
    const r = { ...asReveal(scenarioReveal).revealData, textAnswers: [{ seatId: "x", text: " ask if they want to come to dinner " }] };
    expect(writeIns(r)).toHaveLength(3);
  });

  it("isLockedIn only applies to the open vote of this round", () => {
    expect(isLockedIn(voteShow(WYR_PROMPT, []), "m-derek", "a3-0")).toBe(true);
    expect(isLockedIn(voteShow(WYR_PROMPT, []), "m-derek", null)).toBe(false);
    expect(isLockedIn(wyrReveal, "m-nana", "a3-0")).toBe(false);
  });
});

describe("Simple Mode styles (D-19)", () => {
  const css = readFileSync(new URL("./hotSeat.css", import.meta.url), "utf8");
  const rule = (selector: string) => {
    const i = css.indexOf(`${selector} {`);
    expect(i, selector).toBeGreaterThanOrEqual(0);
    return css.slice(i, css.indexOf("}", i));
  };
  const px = (block: string, prop: string) => Number(new RegExp(`${prop}:\\s*(\\d+)px`).exec(block)?.[1] ?? 0);

  it("choice buttons are at least 64px tall with at least 22px bold labels", () => {
    const block = rule(".rr-hsp.is-simple .rr-hsp-choice");
    expect(px(block, "min-height")).toBeGreaterThanOrEqual(64);
    expect(px(block, "font-size")).toBeGreaterThanOrEqual(22);
    expect(Number(/font-weight:\s*(\d+)/.exec(block)?.[1])).toBeGreaterThanOrEqual(700);
  });

  it("send, back and reaction buttons are giant too, and reactions share one row", () => {
    const block = rule(".rr-hsp.is-simple .rr-hsp-react");
    expect(px(block, "min-height")).toBeGreaterThanOrEqual(64);
    expect(px(block, "font-size")).toBeGreaterThanOrEqual(22);
    expect(rule(".rr-hsp-reactions")).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
    expect(css).not.toContain(".rr-hsp.is-simple .rr-hsp-reactions");
    expect(px(rule(".rr-hsp.is-simple .rr-hsp-yours"), "font-size")).toBe(22);
  });
});

// ---------------------------------------------------------------------------
// D-27 Family Feud kinds
// ---------------------------------------------------------------------------

function demoTv(show: HotSeatShow): string {
  return renderToStaticMarkup(
    <HotSeatTvStage show={show} snapshot={makeDemoSnapshot(show)} membersById={{}} reactions={[]} />,
  );
}

function demoPlay(show: HotSeatShow, opts: { simpleMode?: boolean; seatId?: string } = {}): string {
  return renderToStaticMarkup(
    <HotSeatPlayView
      show={show}
      snapshot={makeDemoSnapshot(show)}
      seatId={opts.seatId ?? "d-rose"}
      simpleMode={opts.simpleMode ?? false}
      acceptedRoundId={null}
      sendShow={() => {}}
    />,
  );
}

describe("Who Wrote That?!", () => {
  it("TV vote: quote card, prompt header and 4 family tiles with no author hint", () => {
    const html = demoTv(whoWroteVote);
    expect(html).toContain('data-kind="who_wrote_that"');
    expect(html).toContain("Who Wrote That?!");
    expect(html).toContain('data-testid="hotseat-quote"');
    expect(html).toContain("80% Costco deals");
    expect(html).toContain("Describe this family in one sentence");
    expect(html.match(/class="rr-hs-author"/g)).toHaveLength(4);
    for (const name of ["Grandpa Hal", "Aunt Maya", "Cousin Sam", "Grandma Rose"]) expect(html).toContain(name);
    // Spoiler safety: nothing marks the author or shows votes before the reveal.
    expect(html).not.toContain("is-author");
    expect(html).not.toContain("Wrote it!");
    expect(html).not.toContain("hotseat-reveal");
    expect(html).not.toContain("rr-hs-author-votes");
  });

  it("TV reveal: crowns the true author and lists who called it", () => {
    const html = demoTv(whoWroteReveal);
    expect(html).toContain('data-testid="hotseat-reveal"');
    const author = html.match(/<li class="rr-hs-author is-author"[^>]*data-choice-id="(c\d)"/);
    expect(author?.[1]).toBe("c1");
    expect(html).toContain("Wrote it!");
    expect(html.match(/is-out/g)).toHaveLength(3);
    expect(html).toContain('data-testid="hotseat-guessers" data-count="3"');
    expect(html).toMatch(/Dad Dave<\/span><b>\+1250<\/b>/);
    expect(html).toContain("3 votes");
  });

  it("model: author comes only from the reveal; right guessers from seat picks", () => {
    const show = asReveal(whoWroteReveal);
    expect(authorChoice(show.prompt, show.revealData)?.label).toBe("Aunt Maya");
    expect(rightGuessers(show.revealData)).toEqual(["d-dave", "d-rose", "d-sam"]);
  });

  it("phone: quote + 4 big member buttons (full and Simple Mode)", () => {
    for (const simpleMode of [false, true]) {
      const html = demoPlay(whoWroteVote, { simpleMode });
      expect(html).toContain('data-testid="hotseat-quote-play"');
      expect(html.match(/class="rr-hsp-choice[ "]/g)).toHaveLength(4);
      expect(html).toContain("Grandma Rose");
      expect(html).not.toContain("hotseat-write");
    }
  });

  it("phone tap sends the member's choice id", () => {
    const sent: ShowRoomClientMessage[] = [];
    const tree = ChoiceList({
      prompt: WHO_WROTE_PROMPT,
      simpleMode: true,
      members: memberIndex(makeDemoSnapshot(whoWroteVote)),
      pickedId: null,
      onPick: (c) => sent.push(choiceAnswer(WHO_WROTE_PROMPT.roundId, c.id)),
    });
    buttons(tree)[1].props.onClick?.();
    expect(sent).toEqual([{ type: "show-submit-answer", roundId: "a3-4", choiceId: "c1" }]);
  });

  it("phone reveal line names the author for a wrong guess and the points for a right one", () => {
    const show = asReveal(whoWroteReveal);
    expect(revealLine(show, "d-hal")).toBe("It was Aunt Maya!");
    expect(revealLine(show, "d-dave")).toBe("You called it! +1,250 points!");
    expect(revealLine(show, "d-maya")).toBe("You wrote it! Did they guess?");
  });

  it("PR #92 review: an author who guesses their own quote sees both facts, the role and the points", () => {
    const self = asReveal(
      asRevealWith(whoWroteReveal, {
        winnerSeatIds: ["d-rose", "d-dave", "d-sam", "d-maya"],
        points: { "d-rose": 1000, "d-dave": 1250, "d-sam": 1000, "d-maya": 1100 },
      }),
    );
    expect(revealLine(self, "d-maya")).toBe("You wrote it! +1,100 points!");
  });
});

describe("Survey Says!", () => {
  it("TV vote: prompt and 4 answer tiles with the counts hidden", () => {
    const html = demoTv(surveySaysVote);
    expect(html).toContain('data-kind="survey_says"');
    expect(html).toContain("Survey Says!");
    expect(html).toContain('data-revealed="false"');
    expect(html.match(/class="rr-hs-feud-row"/g)).toHaveLength(4);
    expect(html.match(/rr-hs-feud-plate is-hidden/g)).toHaveLength(4);
    expect(html).not.toContain("SAID:");
    expect(html).not.toContain("data-count=");
    expect(html).not.toContain("hotseat-callout");
  });

  it("TV reveal: Family Feud vote bars sorted by count + the N OF M SAID callout", () => {
    const html = demoTv(surveySaysReveal);
    expect(html).toContain('data-revealed="true"');
    expect(html).toContain('data-testid="hotseat-callout">7 OF 9 SAID: PASSPORT!</p>');
    const order = [...html.matchAll(/data-choice-id="(c\d)" data-count="(\d+)"/g)].map((m) => [m[1], Number(m[2])]);
    expect(order).toEqual([
      ["c1", 7],
      ["c0", 1],
      ["c2", 1],
      ["c3", 0],
    ]);
    expect(html).toMatch(/is-top[^>]*--hs-fill:78%/);
    expect(html).toContain('data-testid="hotseat-guessers" data-count="2"');
  });

  it("model: shares, ranks and tie callouts", () => {
    const show = asReveal(surveySaysReveal);
    const rows = feudRows(show.prompt, show.revealData);
    expect(rows.map((r) => [r.choice.label, r.pct, r.rank, r.isTop])).toEqual([
      ["Passport", 78, 1, true],
      ["My phone", 11, 2, false],
      ["The dog", 11, 2, false],
      ["Grandma's lasagna", 0, 4, false],
    ]);
    const tie = { ...show.revealData, surveyCounts: { c0: 4, c1: 4, c2: 1, c3: 0 }, majorityChoiceIds: ["c0", "c1"] };
    expect(surveyCallout(show.prompt, tie)).toBe("4 OF 9 SAID: MY PHONE & PASSPORT!");
    expect(surveyCallout(show.prompt, { ...show.revealData, surveyCounts: {}, majorityChoiceIds: [], correctChoiceId: undefined })).toBeNull();
  });

  it("phone: 4 big lettered buttons in Simple Mode and a Survey says line on reveal", () => {
    const html = demoPlay(surveySaysVote, { simpleMode: true });
    expect(html).toContain('data-mode="simple"');
    expect(html.match(/class="rr-hsp-choice[ "]/g)).toHaveLength(4);
    expect(html).not.toContain("hotseat-quote-play");
    expect(revealLine(asReveal(surveySaysReveal), "d-rose")).toBe("Survey says: Passport!");
    expect(revealLine(asReveal(surveySaysReveal), "d-maya")).toBe("You called it! +1,250 points!");
  });

  it("the prompts' own fixtures carry no answer fields", () => {
    for (const p of [WHO_WROTE_PROMPT, SURVEY_SAYS_PROMPT]) {
      expect(Object.keys(p).sort()).toEqual(
        expect.not.arrayContaining(["correctChoiceId", "surveyCounts", "surveyTotal", "authorMemberId"]),
      );
    }
  });
});

describe("PR43 #6: tied #1 Survey Says! answers", () => {
  const tied = () =>
    asRevealWith(surveySaysReveal, {
      majorityChoiceIds: ["c1", "c0"],
      surveyCounts: { c0: 7, c1: 7, c2: 1, c3: 0 },
      winnerSeatIds: ["d-rose", "d-hal", "d-maya", "d-sam"],
      points: { "d-rose": 1000, "d-hal": 1000, "d-maya": 1250, "d-sam": 1000 },
    });

  it("/play names every tied #1 answer", () => {
    expect(joinLabels([])).toBe("");
    expect(joinLabels(["Passport"])).toBe("Passport");
    expect(joinLabels(["Passport", "My phone"])).toBe("Passport & My phone");
    expect(joinLabels(["A", "B", "C"])).toBe("A, B & C");
    const show = asReveal(tied());
    expect(revealLine(show, "d-dave")).toMatch(/^Tie! Survey says: (Passport & My phone|My phone & Passport)!$/);
    // A winner picked only one of the tied answers: the line still names both.
    expect(revealLine(show, "d-hal")).toMatch(/^Tie! \+1,000 points! Survey says: (Passport & My phone|My phone & Passport)!$/);
    // Three or more tied answers: the TV board names them all; the phone says how many, so the line stays short.
    const three = asReveal(asRevealWith(tied(), { majorityChoiceIds: ["c1", "c0", "c2"], surveyCounts: { c0: 7, c1: 7, c2: 7, c3: 0 } }));
    expect(revealLine(three, "d-dave")).toBe("A 3-way tie! Results are on the TV!");
    expect(revealLine(three, "d-hal")).toBe("A 3-way tie! +1,000 points!");
    // A single winner still reads as before.
    expect(revealLine(asReveal(surveySaysReveal), "d-dave")).toBe("Survey says: Passport!");
  });

  it("PR43 edge #4: winners and replays on /play still name every tied #1 answer", () => {
    const winner = asReveal(tied());
    const both = /Survey says: (Passport & My phone|My phone & Passport)!/;
    expect(revealLine(winner, "d-maya")).toMatch(/^Tie! \+1,250 points! /);
    expect(revealLine(winner, "d-maya")).toMatch(both);
    // The live phone's status banner says it: src/pages/playRevealLine.test.tsx.

    // Replay (points already counted): never just the replay message.
    const replay = asReveal(asRevealWith(tied(), { alreadyScored: true, points: {} }));
    for (const seat of ["d-rose", "d-dave"]) {
      expect(revealLine(replay, seat)).toMatch(/^Tie! Replay: points already counted\. /);
      expect(revealLine(replay, seat)).toMatch(both);
    }
    expect(revealLine(asReveal(asRevealWith(surveySaysReveal, { alreadyScored: true, points: {} })), "d-maya")).toBe(
      "Replay: points already counted. Survey says: Passport!",
    );
  });

  it("PR #92 review 2: a tie leads the line, so a clamp on two long answers only ever trims the answers", () => {
    // The reviewer's case: two valid answers of 88 and 93 characters tie for #1.
    const labels = { c0: LONG_TIE[0], c1: LONG_TIE[1] };
    expect([labels.c0.length, labels.c1.length]).toEqual([88, 93]);
    const long = asReveal(tied());
    const show = asReveal({
      ...long,
      prompt: { ...long.prompt, choices: long.prompt.choices.map((c) => (c.id in labels ? { ...c, label: labels[c.id as keyof typeof labels] } : c)) },
    } as HotSeatShow);
    // The tie cue and this seat's own result come first and the answer text last, so a clamp only trims answers.
    const win = revealLine(show, "d-hal");
    expect(win.startsWith("Tie! +1,000 points! Survey says: ")).toBe(true);
    expect(win).toContain(labels.c0);
    expect(win).toContain(labels.c1);
    expect(revealLine(show, "d-dave").startsWith("Tie! Survey says: ")).toBe(true);
    const replay = asReveal(asRevealWith(show, { alreadyScored: true, points: {} }));
    expect(revealLine(replay, "d-dave").startsWith("Tie! Replay: points already counted. Survey says: ")).toBe(true);
  });

  it("PR #92 review 2: a tie of any size is the first thing the line says", () => {
    for (const [ids, cue] of [
      [["c1", "c0"], "Tie! "],
      [["c1", "c0", "c2"], "A 3-way tie! "],
      [["c1", "c0", "c2", "c3"], "A 4-way tie! "],
    ] as const) {
      const n = asReveal(asRevealWith(tied(), { majorityChoiceIds: [...ids], surveyCounts: { c0: 7, c1: 7, c2: ids.length > 2 ? 7 : 1, c3: ids.length > 3 ? 7 : 0 } }));
      for (const seat of ["d-hal", "d-dave", "d-maya"]) expect(revealLine(n, seat).startsWith(cue), `${seat}: ${revealLine(n, seat)}`).toBe(true);
    }
  });

  it("/tv's stage cue lights every tied #1 answer (none of them is dimmed)", () => {
    const cue = stageCueFor(tied() as unknown as ShowStateSnapshot);
    expect(cue.reveal?.correct).toEqual(expect.arrayContaining(["choice:c1", "choice:c0"]));
    expect(cue.reveal?.correct).not.toContain("choice:c2");
    // Who Wrote That?!: only the author is right, even if the room's majority guessed someone else.
    const wwt = stageCueFor(asRevealWith(whoWroteReveal, { majorityChoiceIds: ["c0", "c1"] }) as unknown as ShowStateSnapshot);
    expect(wwt.reveal?.correct).toEqual(["choice:c1"]);
  });
});

// ---------------------------------------------------------------------------
// who picked what, on the TV reveal only
// ---------------------------------------------------------------------------

function partyTv(show: HotSeatShow): string {
  return renderToStaticMarkup(
    <HotSeatTvStage show={show} snapshot={makePartySnapshot(show)} membersById={{}} reactions={[]} />,
  );
}

interface PickerGroup {
  /** The option the faces sit beside: a choice id, `write-in`, or `others` (rows the TV had no room for). */
  for: string;
  seats: string[];
  faces: number;
  more: number;
}

/** Every picker group in a rendered TV panel, with the faces drawn and the `+N` overflow. */
function pickerGroups(html: string): PickerGroup[] {
  const chunks = html.split('data-testid="hotseat-pickers"').slice(1);
  return chunks.map((chunk) => {
    const head = chunk.slice(0, chunk.indexOf(">"));
    const seats = /data-pickers="([^"]*)"/.exec(head)?.[1].split(" ").filter(Boolean) ?? [];
    return {
      for: /data-for="([^"]*)"/.exec(head)?.[1] ?? "",
      seats,
      faces: chunk.match(/class="rr-hs-picker[ "]/g)?.length ?? 0,
      more: Number(/class="rr-hs-pickers-more"[^>]*>\+(\d+)</.exec(chunk)?.[1] ?? 0),
    };
  });
}

const ALL_REVEALS: Array<[string, HotSeatShow, (s: HotSeatShow) => string]> = [
  ["wyr", wyrReveal, tv],
  ["scenario", scenarioReveal, tv],
  ["most_likely", mostLikelyReveal, tv],
  ["most_likely tie", mostLikelyTie, tv],
  ["who_wrote_that", whoWroteReveal, demoTv],
  ["survey_says", surveySaysReveal, demoTv],
  ["12-player scenario", partyScenarioReveal, partyTv],
  ["12-player most_likely", partyMostLikelyReveal, partyTv],
  ["12-player who_wrote_that", partyWhoWroteReveal, partyTv],
  ["12-player survey_says", partySurveySaysReveal, partyTv],
];

describe("#111 Hot Seat reveal: who picked what", () => {
  it("every pick shows beside exactly one option after the reveal, and beside the option they picked", () => {
    for (const [name, show, render] of ALL_REVEALS) {
      const { seatPicks } = asReveal(show).revealData;
      const groups = pickerGroups(render(show));
      const shown = groups.flatMap((g) => g.seats);
      expect([...shown].sort(), `${name}: every picker, once`).toEqual(Object.keys(seatPicks).sort());
      for (const g of groups) {
        for (const seat of g.seats) {
          const pick = seatPicks[seat];
          const want = pick.kind === "text" ? "write-in" : pick.kind === "choice" ? pick.choiceId : "?";
          // A write-in past the parade's room shows as a face in the "+N more write-ins" bubble.
          if (g.for === "write-in-more") expect(pick.kind, `${name}: ${seat} in the +N more strip`).toBe("text");
          else if (g.for === "others") expect(pick.kind, `${name}: ${seat} in the others row`).toBe("choice");
          else expect(g.for, `${name}: ${seat} sits beside their own pick`).toBe(want);
        }
      }
    }
  });

  it("a missing picker fails the check: dropping one seat's pick from the payload drops their face", () => {
    const show = asRevealWith(whoWroteReveal, {});
    const { "d-hal": _dropped, ...rest } = asReveal(show).revealData.seatPicks;
    const html = demoTv(asRevealWith(show, { seatPicks: rest }));
    expect(pickerGroups(html).flatMap((g) => g.seats)).not.toContain("d-hal");
    expect(pickerGroups(demoTv(show)).flatMap((g) => g.seats)).toContain("d-hal");
  });

  it("picks stay blind while voting, even though an opinion poll's vote carries livePicks (D-26)", () => {
    const prompts = [WYR_PROMPT, SCENARIO_PROMPT, MOST_LIKELY_PROMPT, WHO_WROTE_PROMPT, SURVEY_SAYS_PROMPT, PARTY_MOST_LIKELY_PROMPT];
    for (const prompt of prompts) {
      const answered = PARTY_SEATS.slice(0, 6);
      const livePicks = Object.fromEntries(answered.map((s, i) => [s, { kind: "choice" as const, choiceId: prompt.choices[i % prompt.choices.length].id }]));
      const show = { ...voteShow(prompt, answered), livePicks } as HotSeatShow;
      const html = partyTv(show);
      expect(html, prompt.kind).not.toContain("hotseat-pickers");
      expect(html, prompt.kind).not.toContain("data-pickers");
      expect(html, prompt.kind).not.toContain("rr-hs-picker");
    }
  });

  it("the model reads picks only from the reveal: choice pickers per option plus write-in authors", () => {
    const p = revealPickers(asReveal(scenarioReveal).revealData);
    expect(p.byChoice).toEqual({ c0: ["m-nana"], c1: ["m-jess", "m-pops"], c3: ["m-derek"] });
    expect(p.writers).toEqual(["m-tio"]);
  });

  it("names the pickers on a small group and stacks faces with a +N overflow on a big one", () => {
    const small = pickerGroups(tv(wyrReveal)).find((g) => g.for === "c0")!;
    expect(small.seats).toEqual(["m-jess", "m-nana"]);
    expect(small).toMatchObject({ faces: 2, more: 0 });
    const html = tv(wyrReveal);
    expect(html).toMatch(/rr-hs-picker-name">Nana</);
    const big = pickerGroups(partyTv(partyScenarioReveal)).find((g) => g.for === "c1")!;
    expect(big.seats).toHaveLength(8);
    expect(big.faces).toBeLessThanOrEqual(MAX_PICKER_FACES);
    expect(big.faces + big.more).toBe(8);
  });

  it("12-player layout: every group fits its face budget, rows stay capped, write-ins merge their authors", () => {
    for (const [name, show, render] of ALL_REVEALS.filter(([n]) => n.startsWith("12-player"))) {
      const html = render(show);
      for (const g of pickerGroups(html)) {
        expect(g.faces, `${name} ${g.for}`).toBeLessThanOrEqual(MAX_PICKER_FACES);
        expect(g.faces + g.more, `${name} ${g.for}`).toBe(g.seats.length);
      }
      // Bar boards: at most 4 option rows plus one "others" row.
      expect((html.match(/class="rr-hs-bar-row/g) ?? []).length, name).toBeLessThanOrEqual(5);
    }
    // Most Likely To: 7 nominees got votes but only 4 bars fit, so the rest share one "Other picks" row.
    const others = pickerGroups(partyTv(partyMostLikelyReveal)).find((g) => g.for === "others")!;
    expect(others.seats).toHaveLength(3);
    // Two players typed the same write-in (different case): one bubble, both faces.
    const writeIn = pickerGroups(partyTv(partyScenarioReveal)).filter((g) => g.for === "write-in");
    expect(writeIn).toHaveLength(1);
    expect(writeIn[0].seats).toEqual([PARTY_SEATS[10], PARTY_SEATS[11]].sort());
  });

  it("writeInParade: up to 4 short answers whole; past that 3 plus '+N more'; long answers 2 plus '+N more' (option C)", () => {
    const signedBy = (text: string, i: number): WriteIn => ({ text, seatIds: [`s${i}`] });
    const short = ["Blame the GPS lady", "Bring a pie", "Hide in the car", "Fake a phone call", "Order pizza"].map(signedBy);
    expect(writeInParade(short.slice(0, 4))).toEqual({ shown: short.slice(0, 4), more: { count: 0, seatIds: [] } });
    // Past 4, the 3 narrowest stay whole (in their own order) and the 2 widest fold.
    expect(writeInParade(short)).toEqual({ shown: [short[1], short[2], short[4]], more: { count: 2, seatIds: ["s0", "s3"] } });
    const long = "x".repeat(LONG_WRITE_IN_CHARS + 1);
    const mixed = [short[0], signedBy(long, 7), short[1]];
    // The long one folds, never a short one after it.
    expect(writeInParade(mixed)).toEqual({ shown: [short[0], short[1]], more: { count: 1, seatIds: ["s7"] } });
    expect(writeInParade([signedBy(long, 1), signedBy(long + "y", 2)]).more.count).toBe(0);
    // Exactly at the limit is still short.
    const edge = [0, 1, 2, 3].map((i) => signedBy(`${i}`.padEnd(LONG_WRITE_IN_CHARS, "z"), i));
    expect(writeInParade(edge).shown).toHaveLength(4);
  });

  it("writeInParade: signed answers (most authors first) before anonymous ones; anonymous leftovers add to N without a face", () => {
    const anon = ["Run", "Hide", "Cry"].map((text): WriteIn => ({ text, seatIds: [] }));
    const solo: WriteIn = { text: "Bring a pie", seatIds: ["s1"] };
    const duo: WriteIn = { text: "Blame the GPS lady", seatIds: ["s2", "s3"] };
    expect(writeInParade([...anon, solo, duo])).toEqual({ shown: [duo, solo, anon[2]], more: { count: 2, seatIds: [] } });
    // A duplicate answer's two authors both show in the strip, and N counts the answer once.
    const duos = [1, 2, 3, 4].map((i): WriteIn => ({ text: `Answer ${i}`, seatIds: [`a${i}`, `b${i}`] }));
    expect(writeInParade([solo, ...duos]).more).toEqual({ count: 2, seatIds: ["a4", "b4", "s1"] });
  });

  it('the "+N more write-ins" bubble names the count (singular for one) and wears only signed authors\' faces', () => {
    const one = writeInBubbles(tv(withWriteIns(scenarioReveal, ["m-nana", "m-pops", "m-derek"], ["x".repeat(70), "y".repeat(70), "z".repeat(70)], [])));
    expect(one.filter((b) => b.isMore)).toEqual([{ text: "+1 more write-in", seats: ["m-derek"], faces: ["m-derek"], isMore: true, hidden: false }]);
    const anonOnly = writeInBubbles(tv(withWriteIns(scenarioReveal, [], [], ["Run", "Hide", "Cry", "Pray", "Sing"])));
    expect(anonOnly.filter((b) => b.isMore)).toEqual([{ text: "+2 more write-ins", seats: [], faces: [], isMore: true, hidden: false }]);
    const html = tv(withWriteIns(scenarioReveal, [], [], ["Run", "Hide", "Cry", "Pray", "Sing"]));
    const moreLi = html.slice(html.indexOf("rr-hs-bubble is-more"), html.indexOf("</li>", html.indexOf("rr-hs-bubble is-more")));
    expect(moreLi).not.toContain("rr-avatar");
  });

  it("720p: two named pickers on a Who Wrote That?! tile sit side by side; 1080p stacks their name chips", () => {
    const css = readFileSync(new URL("./hotSeat.css", import.meta.url), "utf8");
    const sel = ".rr-hs-author .rr-hs-pickers.is-named";
    expect(cascadedValue(css, sel, "flex-direction", 720)).toBe("row");
    expect(cascadedValue(css, sel, "flex-direction", 1080)).toBe("column");
  });

  it("couch-readable CSS: faces stay on one overlapping line and are at least 28px", () => {
    const css = readFileSync(new URL("./hotSeat.css", import.meta.url), "utf8");
    const block = (sel: string) => {
      const i = css.indexOf(`
${sel} {`);
      expect(i, sel).toBeGreaterThanOrEqual(0);
      return css.slice(i, css.indexOf("}", i));
    };
    expect(block(".rr-hs-pickers")).toContain("flex-wrap: nowrap");
    expect(block(".rr-hs-pickers.is-stack .rr-hs-picker + .rr-hs-picker")).toMatch(/margin-left:\s*-\d+px/);
    const tsx = readFileSync(new URL("./HotSeatTvStage.tsx", import.meta.url), "utf8");
    const sizes = [...tsx.matchAll(/PICKER_SIZE_[A-Z]+ = (\d+)/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(0);
    for (const s of sizes) expect(s).toBeGreaterThanOrEqual(28);
  });
});

// ---------------------------------------------------------------------------
// #111 option C (Derek, Dec 5): master parity plus faces. At most 4 write-in bubbles (2 when long), the
// "+N more write-ins" bubble included; the rest of the authors are faces in that one bubble. No paging.
// ---------------------------------------------------------------------------

interface ParadeBubble {
  text: string;
  /** `data-pickers`: every seat the bubble stands for, drawn or folded. */
  seats: string[];
  /** The seats whose faces are drawn, in order. */
  faces: string[];
  isMore: boolean;
  /** Sits in a `hidden` list (an off-screen page). */
  hidden: boolean;
  /** The text's `dir` attribute, when it has one. */
  dir?: string;
}

/** `{ dir }` when the bubble's text carries a `dir` attribute (written answers do; "+N more" doesn't). */
function dirOf(bubble: string): { dir?: string } {
  const m = /class="rr-hs-bubble-text"[^>]*\sdir="([^"]*)"/.exec(bubble);
  return m ? { dir: m[1] } : {};
}

/** Every write-in bubble in the TV's markup, off-screen ones included. */
function writeInBubbles(html: string): ParadeBubble[] {
  const start = html.indexOf('data-testid="hotseat-writeins"');
  if (start < 0) return [];
  const parade = html.slice(start, html.indexOf('data-testid="hotseat-scores"'));
  return parade
    .split("<ul")
    .slice(1)
    .flatMap((ul) => {
      const hidden = /^[^>]*\shidden/.test(ul);
      return ul
        .split('<li class="rr-hs-bubble')
        .slice(1)
        .map((b) => ({
          text: /class="rr-hs-bubble-text"[^>]*>([^<]*)</.exec(b)?.[1] ?? "",
          ...dirOf(b),
          seats: /data-pickers="([^"]*)"/.exec(b)?.[1].split(" ").filter(Boolean) ?? [],
          faces: [...b.matchAll(/class="rr-hs-picker" data-seat="([^"]*)"/g)].map((m) => m[1]),
          isMore: b.startsWith(" is-more"),
          hidden,
        }));
    });
}

const OPTION_C_LEAD =
  "When the in-laws show up unannounced on Christmas Eve, the move is to hide in the garage pretending to fix the furnace then blame it on";
/** A 140-character write-in (the phone's cap) that differs from its siblings only in its last word. */
const longAnswer = (word: string) => `${OPTION_C_LEAD.slice(0, 139 - word.length)} ${word}`;

/** `base`'s reveal where `writers[i]` typed `texts[i]` (each a write-in pick), with `customAnswers` from the survey. */
function withWriteIns(base: HotSeatShow, writers: string[], texts: string[], customAnswers?: string[]): HotSeatShow {
  const rd = asReveal(base).revealData;
  return asRevealWith(base, {
    textAnswers: writers.map((seatId, i) => ({ seatId, text: texts[i] })),
    seatPicks: { ...rd.seatPicks, ...Object.fromEntries(writers.map((s) => [s, { kind: "text" as const }])) },
    ...(customAnswers ? { customAnswers } : {}),
  });
}

describe("#111 option C acceptance: write-ins fit the TV with every author's face", () => {
  const css = () => readFileSync(new URL("./hotSeat.css", import.meta.url), "utf8");

  it("1. 12 players, 8 distinct 140-character write-ins: at most 2 full bubbles beside the right face, one '+N more write-ins' with exactly the other authors' faces, nothing clipped (1280×720 and 1920×1080)", () => {
    const writers = PARTY_SEATS.slice(0, 8);
    const texts = ["Nana", "Tita", "Lolo", "Pops", "Jess", "Tito", "Mimi", "Abby"].map(longAnswer);
    expect(texts.every((t) => t.length === 140)).toBe(true);
    const survey = asReveal(partyScenarioReveal).revealData.customAnswers;
    expect(survey).toHaveLength(2);
    const bubbles = writeInBubbles(partyTv(withWriteIns(partyScenarioReveal, writers, texts)));
    // No paging: one list of bubbles, all on screen, never more than 4 of them.
    expect(bubbles.filter((b) => b.hidden)).toEqual([]);
    expect(bubbles.length).toBeLessThanOrEqual(4);
    // Long answers: at most 2 in full, each whole beside exactly its own author's face.
    const full = bubbles.filter((b) => !b.isMore);
    expect(full.length).toBeGreaterThan(0);
    expect(full.length).toBeLessThanOrEqual(2);
    for (const b of full) {
      expect(b.seats).toHaveLength(1);
      expect(b.faces).toEqual(b.seats);
      expect(b.text).toBe(texts[writers.indexOf(b.seats[0])]);
    }
    // The rest: one "+N more write-ins" bubble wearing exactly the remaining authors' faces; the 2 anonymous
    // survey answers add to N but bring no face.
    const more = bubbles.filter((b) => b.isMore);
    expect(more).toHaveLength(1);
    const rest = writers.filter((s) => !full.some((b) => b.seats.includes(s))).sort();
    expect(more[0].text).toBe(`+${rest.length + survey.length} more write-ins`);
    expect(more[0].seats).toEqual(rest);
    expect([...more[0].faces].sort()).toEqual(rest);
    // Nothing in the parade clamps, cuts or hides text at either TV size, and a face never shrinks under the text.
    for (const height of [720, 1080]) {
      for (const r of rulesAt(css(), height).filter((x) => /rr-hs-(parade(?!-title)|bubble)/.test(x.selector))) {
        for (const [prop, value] of r.decls) {
          expect(`${height}p ${r.selector} { ${prop}: ${value} }`).not.toMatch(/line-clamp|text-overflow|max-height|overflow: hidden|display: none/);
        }
      }
      expect(cascadedValue(css(), ".rr-hs-bubble .rr-hs-pickers", "flex", height)).toBe("none");
      expect(cascadedValue(css(), ".rr-hs-bubble-text", "overflow-wrap", height)).toBe("anywhere");
    }
  });

  it("2. a single 140-character word with no spaces shows whole and wraps inside its bubble (1280×720 and 1920×1080)", () => {
    const word = "Aaaaargh".padEnd(140, "h");
    expect(word).toHaveLength(140);
    expect(word).not.toMatch(/\s/);
    const bubbles = writeInBubbles(partyTv(withWriteIns(partyScenarioReveal, [PARTY_SEATS[0]], [word], [])));
    expect(bubbles).toEqual([{ text: word, seats: [PARTY_SEATS[0]], faces: [PARTY_SEATS[0]], isMore: false, hidden: false, dir: "auto" }]);
    for (const height of [720, 1080]) {
      expect(cascadedValue(css(), ".rr-hs-bubble-text", "overflow-wrap", height), `${height}p`).toBe("anywhere");
      expect(cascadedValue(css(), ".rr-hs-bubble-text", "min-width", height), `${height}p`).toBe("0");
    }
  });

  it("3. four short signed answers plus one anonymous: at most 4 bubbles in all, every author's face still shows once", () => {
    const writers = ["m-nana", "m-pops", "m-derek", "m-jess"];
    const texts = ["Bring a pie", "Hide in the car", "Fake a phone call", "Blame the GPS lady"];
    const bubbles = writeInBubbles(tv(withWriteIns(scenarioReveal, writers, texts, ["Run for the hills"])));
    expect(bubbles.filter((b) => b.hidden)).toEqual([]);
    expect(bubbles.length).toBeLessThanOrEqual(4);
    const full = bubbles.filter((b) => !b.isMore);
    const more = bubbles.filter((b) => b.isMore);
    expect(more).toHaveLength(1);
    expect(more[0].text).toBe(`+${5 - full.length} more write-ins`);
    // Signed answers go first, so the anonymous one is the one folded away.
    expect(full.map((b) => b.text)).not.toContain("Run for the hills");
    for (const seat of writers) {
      const wearing = bubbles.filter((b) => b.faces.includes(seat));
      expect(wearing, seat).toHaveLength(1);
      if (!wearing[0].isMore) expect(wearing[0].text, seat).toBe(texts[writers.indexOf(seat)]);
    }
  });

  it("4. nothing about picks shows before the reveal: no faces, no write-ins, no '+N more' on any vote", () => {
    const prompts = [WYR_PROMPT, SCENARIO_PROMPT, MOST_LIKELY_PROMPT, WHO_WROTE_PROMPT, SURVEY_SAYS_PROMPT, PARTY_MOST_LIKELY_PROMPT];
    for (const prompt of prompts) {
      const answered = PARTY_SEATS.slice(0, 8);
      // The vote carries every kind of live pick the server can send (D-26), write-ins included.
      const livePicks = Object.fromEntries(
        answered.map((s, i) => [s, i % 3 === 2 && prompt.allowText ? { kind: "text" as const } : { kind: "choice" as const, choiceId: prompt.choices[i % prompt.choices.length].id }]),
      );
      const html = partyTv({ ...voteShow(prompt, answered), livePicks } as HotSeatShow);
      for (const leak of ["hotseat-pickers", "data-pickers", "rr-hs-picker", "hotseat-writeins", "rr-hs-bubble", "more write-in"]) {
        expect(html, `${prompt.kind}: ${leak}`).not.toContain(leak);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Rendered size, not character count, decides how many write-ins show whole.
// The real-layout proof is the verify skill's `rr-verify fit` (every FIT_CASES fixture at 1280×720 and
// 1920×1080 in GPU Chrome); these pin what can be caught without a DOM.
// ---------------------------------------------------------------------------

describe("#111 fit round: worst-case write-ins", () => {
  const css = () => readFileSync(new URL("./hotSeat.css", import.meta.url), "utf8");
  const fitTv = (c: (typeof FIT_CASES)[number]) =>
    renderToStaticMarkup(<HotSeatTvStage show={c.show} snapshot={c.snapshot} membersById={{}} reactions={[]} />);

  it("every worst case (140-char, W glyphs, CJK, RTL, emoji, 12 players, 24-char names): each author once, at most 4 bubbles and 4 faces a bubble, text reads in its own direction", () => {
    expect(FIT_CASES.map((c) => c.id)).toEqual(["long8", "wide59", "wide139", "all12", "same12", "unbroken", "cjk", "rtl", "emoji", "names24", "split12", "feud6"]);
    for (const c of FIT_CASES.filter((x) => Object.keys(x.writers).length > 0)) {
      const bubbles = writeInBubbles(fitTv(c));
      expect(bubbles.length, c.id).toBeLessThanOrEqual(4);
      for (const seat of Object.keys(c.writers)) expect(bubbles.filter((b) => b.seats.includes(seat)), `${c.id} ${seat}`).toHaveLength(1);
      for (const b of bubbles) {
        if (!b.isMore) {
          expect(b.faces.length, `${c.id} ${b.text.slice(0, 12)}`).toBeLessThanOrEqual(4);
          expect(b.dir, `${c.id}: dir="auto" on the write-in text`).toBe("auto");
          expect(b.text, c.id).toBe(c.writers[b.seats[0]] ?? b.text);
        }
      }
    }
  });

  it("all 12 send the same 140-char answer: one bubble, at most 4 faces then '+k', the faces on their own line above the text", () => {
    const same12 = FIT_CASES.find((c) => c.id === "same12")!;
    const html = fitTv(same12);
    const [b] = writeInBubbles(html);
    expect(writeInBubbles(html)).toHaveLength(1);
    expect(b.seats).toHaveLength(12);
    expect(b.faces.length).toBeGreaterThan(0);
    expect(b.faces.length).toBeLessThanOrEqual(4);
    const li = html.slice(html.indexOf('<li class="rr-hs-bubble'), html.indexOf("</li>", html.indexOf('<li class="rr-hs-bubble')));
    expect(li).toContain("rr-hs-bubble is-crowd");
    expect(li).toContain(`>+${12 - b.faces.length}</span>`);
    for (const height of [720, 1080]) expect(cascadedValue(css(), ".rr-hs-bubble.is-crowd", "flex-direction", height), `${height}p`).toBe("column");
  });

  it("emoji and CJK count by code point: four 40-emoji answers (80 UTF-16 units) are short and all show whole", () => {
    const emoji = [0, 1, 2, 3].map((i): WriteIn => ({ text: `${i}${"😀".repeat(39)}`, seatIds: [`s${i}`] }));
    expect(emoji[0].text.length).toBeGreaterThan(LONG_WRITE_IN_CHARS);
    expect(Array.from(emoji[0].text)).toHaveLength(40);
    expect(writeInParade(emoji).shown).toHaveLength(4);
    const cjk = [0, 1, 2, 3].map((i): WriteIn => ({ text: `${i}${"雪".repeat(LONG_WRITE_IN_CHARS - 1)}`, seatIds: [`c${i}`] }));
    expect(writeInParade(cjk).shown).toHaveLength(4);
  });

  it("writeInParade(answers, room): the rendered fit folds whole answers into '+N more' and never exceeds the option C ceiling", () => {
    const signed = (text: string, i: number): WriteIn => ({ text, seatIds: [`s${i}`] });
    const long = (i: number) => signed(`${i}`.padEnd(140, "w"), i);
    const eight = [0, 1, 2, 3, 4, 5, 6, 7].map(long);
    expect(writeInCeiling(eight)).toBe(2);
    expect(writeInCeiling(["a", "b", "c", "d"].map(signed))).toBe(4);
    expect(writeInCeiling(["a", "b", "c", "d", "e"].map(signed))).toBe(3);
    // Five signed answers with a long fourth is 3 whole plus "+2 more" (the first 3 are short).
    expect(writeInCeiling(["a", "b", "c", "x".repeat(140), "e"].map(signed))).toBe(3);
    expect(writeInParade(eight, 0)).toEqual({ shown: [], more: { count: 8, seatIds: eight.map((w) => w.seatIds[0]).sort() } });
    expect(writeInParade(eight, 1).shown).toHaveLength(1);
    expect(writeInParade(eight, 9).shown).toHaveLength(2);
    expect(writeInParade(eight, -3).shown).toHaveLength(0);
    for (let room = 0; room <= 4; room++) {
      const { shown, more } = writeInParade(eight, room);
      const whole = shown.flatMap((w) => w.seatIds);
      expect(new Set([...whole, ...more.seatIds]).size, `room ${room}`).toBe(whole.length + more.seatIds.length);
      expect(shown.length + more.count, `room ${room}`).toBe(8);
    }
  });

  it("#136 P3: when the fit drops a bubble it folds the widest one, so a wide first answer never hides a short one that fits", () => {
    const unbroken = FIT_CASES.find((c) => c.id === "unbroken")!;
    const answers = writeIns((unbroken.show as HotSeatRevealShow).revealData);
    // The 3 short answers may all stay whole beside "+1 more" (the long one): every answer counts.
    expect(writeInCeiling(answers)).toBe(3);
    expect(writeInParade(answers, 1).shown.map((w) => w.text)).toEqual(["Bring a pie"]);
    expect(writeInParade(answers, 1).more.count).toBe(3);
    // Whole answers keep parade order; only which ones fold changes.
    const signed = (text: string, i: number): WriteIn => ({ text, seatIds: [`s${i}`] });
    const mix = ["a".repeat(50), "b".repeat(20), "c".repeat(55), "d".repeat(5)].map(signed);
    expect(writeInCeiling(mix)).toBe(4);
    expect(writeInParade(mix, 2)).toEqual({ shown: [mix[1], mix[3]], more: { count: 2, seatIds: ["s0", "s2"] } });
  });

  it("#136 P2: a long player name ellipsizes inside its score chip, so six long names can't each take a row", () => {
    const unbroken = FIT_CASES.find((c) => c.id === "unbroken")!;
    const name = `${"W".repeat(23)}1`;
    const show = asRevealWith(unbroken.show, { points: { s0: 100 } });
    const html = renderToStaticMarkup(
      <HotSeatTvStage show={show} snapshot={unbroken.snapshot} membersById={{ s0: { name } as never }} reactions={[]} />,
    );
    const chip = html.slice(html.indexOf('data-seat="s0"'), html.indexOf("</li>", html.indexOf('data-seat="s0"')));
    expect(chip).toContain(`<span class="rr-hs-score-name" title="${name}">`);
    for (const height of [720, 1080]) {
      expect(cascadedValue(css(), ".rr-hs-score-name", "max-width", height), `${height}p`).toBe("9em");
      expect(cascadedValue(css(), ".rr-hs-score-name", "text-overflow", height), `${height}p`).toBe("ellipsis");
      expect(cascadedValue(css(), ".rr-hs-score-name", "white-space", height), `${height}p`).toBe("nowrap");
      expect(cascadedValue(css(), ".rr-hs-scores li", "max-width", height), `${height}p`).toBe("100%");
    }
  });

  it("revealOverflowPx: the board's bottom against the panel box or the stage zone, whichever ends first", () => {
    expect(revealOverflowPx({ boardBottom: 900, panelClient: 1000, panelTop: 132, borders: 8, zoneHeight: 1032 })).toBe(8);
    expect(revealOverflowPx({ boardBottom: 600, panelClient: 664, panelTop: 0, borders: 8, zoneHeight: 672 })).toBe(-64);
    expect(revealOverflowPx({ boardBottom: 700, panelClient: 664, panelTop: 0, borders: 8, zoneHeight: 900 })).toBe(36);
  });

  it("CSS: the panel never runs past the stage zone; long picker names ellipsize; a Survey Says! answer keeps 9em", () => {
    for (const height of [720, 1080]) {
      expect(cascadedValue(css(), ".rr-hs-tv", "overflow", height), `${height}p`).toBe("hidden");
      expect(cascadedValue(css(), ".rr-hs-tv", "max-height", height), `${height}p`).toBeDefined();
      expect(cascadedValue(css(), ".rr-hs-picker-name", "max-width", height), `${height}p`).toBe("9em");
      expect(cascadedValue(css(), ".rr-hs-picker-name", "text-overflow", height), `${height}p`).toBe("ellipsis");
      expect(cascadedValue(css(), ".rr-hs-feud-row.is-revealed", "grid-template-columns", height), `${height}p`).toMatch(/minmax\(min\(9em, 40%\), 1fr\)/);
    }
  });
});

/**
 * The value a 16:9 TV of `height` px ends up with for `prop` on rules written with exactly `selector`:
 * the last matching declaration in source order wins (an `!important` one beats plain ones), and
 * `@media` blocks count only when their width/height conditions match. Enough of the cascade to
 * catch a later rule silently undoing a screen-size override.
 */
function cascadedValue(css: string, selector: string, prop: string, height: number): string | undefined {
  let plain: string | undefined;
  let important: string | undefined;
  for (const r of rulesAt(css, height)) {
    if (!r.selector.split(",").some((s) => s.trim() === selector)) continue;
    for (const [p, value] of r.decls) {
      if (p !== prop) continue;
      if (/!important$/.test(value)) important = value.replace(/\s*!important$/, "");
      else plain = value;
    }
  }
  return important ?? plain;
}

/** Every style rule a 16:9 TV of `height` px applies (`@media` width/height conditions checked), in source order. */
function rulesAt(css: string, height: number): Array<{ selector: string; decls: Array<[string, string]> }> {
  const width = Math.round((height * 16) / 9);
  const mediaOk = (query: string) =>
    [...query.matchAll(/\((min|max)-(width|height):\s*(\d+)px\)/g)].every(([, mm, dim, px]) => {
      const v = dim === "width" ? width : height;
      return mm === "min" ? v >= Number(px) : v <= Number(px);
    });
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Array<{ selector: string; decls: Array<[string, string]> }> = [];
  const walk = (body: string, active: boolean) => {
    let i = 0;
    while (i < body.length) {
      const open = body.indexOf("{", i);
      if (open < 0) return;
      const head = body.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      for (; j < body.length && depth > 0; j++) depth += body[j] === "{" ? 1 : body[j] === "}" ? -1 : 0;
      const inner = body.slice(open + 1, j - 1);
      if (head.startsWith("@media")) walk(inner, active && mediaOk(head));
      else if (!head.startsWith("@") && active) {
        const decls: Array<[string, string]> = [];
        for (const decl of inner.split(";")) {
          const m = /^\s*([\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(decl);
          if (m) decls.push([m[1], m[2]]);
        }
        rules.push({ selector: head, decls });
      }
      i = j;
    }
  };
  walk(src, true);
  return rules;
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------

describe("PR #116 Codex review", () => {
  const css = () => readFileSync(new URL("./hotSeat.css", import.meta.url), "utf8");
  const PAT = "guest-pat";
  const patAvatar = { bodyColor: "sky", hat: "crown", selfieUrl: null } as const;
  const patPlayer = { memberId: PAT, name: "Cousin Pat", isGuest: true, avatar: patAvatar, connected: true, connectedAt: "2026-12-24T19:00:00Z", tootCooldownUntilMs: 0, occupant: 1 };
  const withPat = (departed: boolean) =>
    asRevealWith(wyrReveal, {
      winnerSeatIds: [...asReveal(wyrReveal).revealData.winnerSeatIds, PAT],
      points: { ...asReveal(wyrReveal).revealData.points, [PAT]: 500 },
      seatPicks: { ...asReveal(wyrReveal).revealData.seatPicks, [PAT]: { kind: "choice", choiceId: "c0" } },
      ...(departed ? { departedSeats: { [PAT]: { name: "Cousin Pat", avatar: patAvatar } } } : {}),
    });
  const render = (show: HotSeatShow, seated: boolean) => {
    const snapshot = makeSnapshot(show);
    if (seated) snapshot.players = [...snapshot.players, patPlayer];
    return renderToStaticMarkup(<HotSeatTvStage show={show} snapshot={snapshot} membersById={{}} reactions={[]} />);
  };
  it("P2: a guest who leaves during the reveal keeps their name and face (TV on the reveal and a freshly joined TV)", () => {
    const seated = render(withPat(true), true);
    expect(seated).toContain('<span class="rr-hs-score-name" title="Cousin Pat">Cousin Pat</span>');
    expect(seated).toMatch(new RegExp(`data-seat="${PAT}"[^]*?aria-label="Cousin Pat"`));
    // Without the reveal's record, a gone guest is "Someone" in a fallback colour (what Codex saw).
    expect(render(withPat(false), false)).toContain("Someone");
    // Pat's phone closed: the reveal carries them, so the TV draws exactly what it drew while they were seated.
    expect(render(withPat(true), false)).toBe(seated);
    // A TV that joins mid-reveal only has the snapshot it was sent (no players, no membersById history).
    const fresh = withPat(true);
    const late = renderToStaticMarkup(<HotSeatTvStage show={fresh} snapshot={{ ...makeSnapshot(fresh), players: [] }} membersById={{}} reactions={[]} />);
    expect(late).not.toContain("Someone");
    expect(late).toContain('<span class="rr-hs-score-name" title="Cousin Pat">Cousin Pat</span>');
    const members = memberIndex(makeSnapshot(fresh), {}, asReveal(fresh).revealData);
    expect(members[PAT]).toEqual({ memberId: PAT, name: "Cousin Pat", avatar: patAvatar });
    // A live seat always wins over a departed record of the same id.
    const back = { ...makeSnapshot(fresh), players: [...makeSnapshot(fresh).players, { ...patPlayer, name: "Pat (back)" }] };
    expect(memberIndex(back, {}, asReveal(fresh).revealData)[PAT].name).toBe("Pat (back)");
  });

  it("P2: six wide-name Survey Says! winners each cap their 'Called it' chip name with a single-line ellipsis (720p and 1080p)", () => {
    const seats = ["d-rose", "d-hal", "d-maya", "d-dave", "d-sam", "d-zed"];
    const names = Object.fromEntries(seats.map((s, i) => [s, { memberId: s, name: `${"W".repeat(23)}${i}`, avatar: patAvatar }]));
    const show = asRevealWith(surveySaysReveal, { winnerSeatIds: seats, points: Object.fromEntries(seats.map((s) => [s, 1000])) });
    const html = renderToStaticMarkup(<HotSeatTvStage show={show} snapshot={makeDemoSnapshot(show)} membersById={names} reactions={[]} />);
    const guessers = html.slice(html.indexOf('data-testid="hotseat-guessers"'));
    for (const s of seats) expect(guessers).toContain(`<span class="rr-hs-guesser-name" title="${names[s].name}">${names[s].name}</span>`);
    for (const height of [720, 1080]) {
      expect(cascadedValue(css(), ".rr-hs-guesser-name", "max-width", height), `${height}p`).toBe("9em");
      expect(cascadedValue(css(), ".rr-hs-guesser-name", "overflow", height), `${height}p`).toBe("hidden");
      expect(cascadedValue(css(), ".rr-hs-guesser-name", "text-overflow", height), `${height}p`).toBe("ellipsis");
      expect(cascadedValue(css(), ".rr-hs-guesser-name", "white-space", height), `${height}p`).toBe("nowrap");
      expect(cascadedValue(css(), ".rr-hs-guessers li", "max-width", height), `${height}p`).toBe("100%");
      expect(cascadedValue(css(), ".rr-hs-guessers li", "min-width", height), `${height}p`).toBe("0");
    }
  });

  it("P3: an ellipsized score or 'Called it' name takes the pointer back from the TV panel, so its full-name tooltip shows", () => {
    for (const height of [720, 1080]) {
      expect(cascadedValue(css(), ".rr-hs-tv", "pointer-events", height), `${height}p`).toBe("none");
      for (const sel of [".rr-hs-score-name", ".rr-hs-guesser-name"]) {
        expect(cascadedValue(css(), sel, "pointer-events", height), `${height}p ${sel}`).toBe("auto");
      }
    }
  });

  it("P3: writeInParade ranks by estimated rendered width, not code points: 'i'×41 stays whole over 'W'×40", () => {
    const wide: WriteIn = { text: "W".repeat(40), seatIds: ["s0"] };
    const thin: WriteIn = { text: "i".repeat(41), seatIds: ["s1"] };
    expect(writeInParade([wide, thin], 1)).toEqual({ shown: [thin], more: { count: 1, seatIds: ["s0"] } });
    expect(writeInParade([thin, wide], 1).shown).toEqual([thin]);
  });

  it("P3: writeInParade weighs every write-in before folding: two 140-char answers never crowd out 'Bring a pie'", () => {
    const signed = (text: string, i: number): WriteIn => ({ text, seatIds: [`s${i}`] });
    const answers = ["a".padEnd(140, "w"), "b".padEnd(140, "w"), "Bring a pie"].map(signed);
    for (const room of [1, 2, writeInCeiling(answers)]) {
      expect(writeInParade(answers, room).shown.map((w) => w.text), `room ${room}`).toContain("Bring a pie");
    }
    expect(writeInParade(answers, 1).shown).toEqual([answers[2]]);
    // Kept bubbles keep the answers' own order.
    expect(writeInParade(answers, 2).shown).toEqual([answers[0], answers[2]]);
    expect(writeInParade(answers).more).toEqual({ count: 1, seatIds: ["s1"] });
  });

  it("Codex Re-Check P3: a narrow-glyph long answer never drops the ceiling below the short answers that fit (3 whole, not 2)", () => {
    const signed = (text: string, i: number): WriteIn => ({ text, seatIds: [`s${i}`] });
    const answers = ["W".repeat(22), "M".repeat(22), "WM".repeat(11), "i".repeat(61), "Order a pizza for four"].map(signed);
    expect(writeInCeiling(answers)).toBe(3);
    const { shown, more } = writeInParade(answers);
    expect(shown).toHaveLength(3);
    expect(shown.map((w) => w.text)).toContain("Order a pizza for four");
    expect(shown.map((w) => w.text)).not.toContain("i".repeat(61));
    expect(more).toEqual({ count: 2, seatIds: expect.arrayContaining(["s3"]) });
  });
});

// ---------------------------------------------------------------------------
// Merge gate + `rr-verify fit`
// ---------------------------------------------------------------------------

describe("PR #116 merge gate: the scenario reveal fits the TV panel at 1280×720 and 1920×1080", () => {
  const css = () => readFileSync(new URL("./hotSeat.css", import.meta.url), "utf8");
  const at = (selector: string, prop: string, height: number) => cascadedValue(css(), selector, prop, height);

  // 720p: the clamped headline (overflow: hidden, so a flex min-height of 0) shrank and lost its second line's
  // descenders. 1080p: the board couldn't shrink, so the "Next in Ns" pill under it ran 24px off the panel.
  it("the marquee, headline and 'Next in Ns' pill keep their height; only the reveal board gives up height", () => {
    for (const height of [720, 1080]) {
      const reveal = '.rr-hs-tv[data-step="reveal"]';
      for (const sel of [`${reveal} > .rr-hs-marquee`, `${reveal} > .rr-hs-question`, `${reveal} > .rr-hs-body`, `${reveal} > .rr-hs-quote`, ".rr-hs-tv > .rr-advance"]) {
        expect(at(sel, "flex", height), `${height}p ${sel}`).toBe("none");
      }
      expect(at(".rr-hs-tv > .rr-hs-reveal", "flex", height), `${height}p`).toBe("0 1 auto");
      expect(at(".rr-hs-tv > .rr-hs-reveal", "min-height", height), `${height}p`).toBe("0");
    }
    // Stays as it was: on short screens the board clips inside its own box with room for the "Wrote it!" badge.
    expect(at(".rr-hs-tv > .rr-hs-reveal", "overflow", 720)).toBe("clip");
    expect(at(".rr-hs-tv > .rr-hs-reveal", "overflow-clip-margin", 720)).toBe("6px");
    expect(at('.rr-hs-tv[data-kind="who_wrote_that"] > .rr-hs-reveal', "padding-top", 720)).toBe("24px");
  });

  // 720p: the board shrank as a whole and clipped the scoreboard (y=622..706 past the board's 640) instead of folding
  // a write-in; the fold loop never saw it, because the board itself never ran past the panel.
  it("inside the board only the write-in parade gives up height: the vote split and the scoreboard keep theirs", () => {
    for (const height of [720, 1080]) {
      expect(at(".rr-hs-reveal > .rr-hs-split", "flex", height), `${height}p`).toBe("none");
      expect(at(".rr-hs-reveal > .rr-hs-scores", "flex", height), `${height}p`).toBe("none");
      expect(at(".rr-hs-reveal > .rr-hs-spotlight", "flex", height), `${height}p`).toBe("none");
      expect(at(".rr-hs-reveal > .rr-hs-parade", "flex", height), `${height}p`).toBe("0 1 auto");
      expect(at(".rr-hs-reveal > .rr-hs-parade", "min-height", height), `${height}p`).toBe("0");
    }
  });

  it("revealFoldPx: folds a write-in when the bubbles run past the parade's box, even with the board inside the panel", () => {
    // The gate's 1280×720 feud reveal: the board ends inside the panel, but two 6-line bubbles (142px) plus the
    // "+N more" row (49px) don't fit the ~120px the parade is left with.
    const board = { boardBottom: 640, panelClient: 664, panelTop: 0, borders: 8, zoneHeight: 672 };
    expect(revealOverflowPx(board)).toBeLessThan(0);
    expect(paradeOverflowPx({ listTop: 0, listHeight: 142 + 6 + 49 + 4, paradeHeight: 120 })).toBe(81);
    expect(revealFoldPx(board, { listTop: 0, listHeight: 201, paradeHeight: 120 })).toBe(81);
    // 1920×1080, three short answers and "+1 more" on one 57px row with room to spare: nothing folds.
    expect(revealFoldPx({ boardBottom: 866, panelClient: 892, panelTop: 132, borders: 8, zoneHeight: 1032 }, { listTop: 0, listHeight: 61, paradeHeight: 88 })).toBeLessThanOrEqual(0);
    // Either signal alone folds; neither measured (no panel yet) never does.
    expect(revealFoldPx({ ...board, boardBottom: 700 }, null)).toBe(36);
    expect(revealFoldPx(null, null)).toBe(0);
  });

  // 1080p: "unbroken" (Bring a pie, Hide in the car, Blame the GPS lady) showed only "+4 more write-ins": the
  // scoreboard's title took its own row and the parade's title another, so nothing was left for a bubble.
  it("the scoreboard's title rides beside its chips and the parade's title is for screen readers only", () => {
    for (const height of [720, 1080]) {
      expect(at(".rr-hs-scores ul", "flex", height), `${height}p`).toMatch(/^1 1 \d+(\.\d+)?em$/);
      expect(at(".rr-hs-scores ul", "min-width", height), `${height}p`).toBe("0");
      expect(at(".rr-hs-parade-title", "display", height), `${height}p`).not.toBe("none");
      expect(at(".rr-hs-parade-title", "position", height), `${height}p`).toBe("absolute");
      expect(at(".rr-hs-parade-title", "clip-path", height), `${height}p`).toBe("inset(50%)");
      expect(at(".rr-hs-parade-title", "width", height), `${height}p`).toBe("1px");
    }
    expect(tv(scenarioReveal)).toContain('<p class="rr-hs-parade-title">Written in by the family</p>');
  });

  // 720p feud: one whole answer beside "+5 more write-ins" (5 faces) overflowed half a row by a few px, so the "+N
  // more" bubble wrapped to its own row and the whole answer folded too.
  it("the '+N more' bubble shrinks into the rest of a row beside a whole answer, but never past its own content", () => {
    for (const height of [720, 1080]) {
      expect(at(".rr-hs-bubble.is-more", "flex", height), `${height}p`).toMatch(/^1 1 \d+(\.\d+)?em$/);
      expect(at(".rr-hs-bubble.is-more", "max-width", height), `${height}p`).toBe("max-content");
    }
  });

  /** `clamp(a, b, c)` / `calc(clamp(...) * var(--tv-type-scale, 1))` / `Npx` at a 16:9 TV of `height` px, in px. */
  const size = (value: string | undefined, height: number): number => {
    expect(value, "a size").toBeDefined();
    const vw = (height * 16) / 9 / 100;
    const vh = height / 100;
    const unit = (s: string) => (s.endsWith("vw") ? parseFloat(s) * vw : s.endsWith("vh") ? parseFloat(s) * vh : parseFloat(s));
    const scale = /var\(--tv-type-scale/.test(value!) ? (height <= 800 ? 1.1 : 1.18) : 1;
    const c = /clamp\(([^,]+),([^,]+),([^)]+)\)/.exec(value!);
    const base = c ? Math.min(unit(c[3].trim()), Math.max(unit(c[1].trim()), unit(c[2].trim()))) : unit(value!.trim());
    return base * scale;
  };
  /** Nunito / Fredoka's normal line box, as a multiple of the font size. */
  const NORMAL_LINE = 1.364;

  /**
   * The height (px) the scenario reveal leaves for its write-in parade at a 16:9 TV of `height` px with the fit cases'
   * 7 score chips (2 rows) under a 4-row vote split: the panel's inner height minus the marquee, the 2-line headline,
   * the "Next in Ns" pill, the vote split, the scoreboard, the parade's title and the gaps between them.
   */
  const paradeRoom = (height: number) => {
    // Measured by the merge gate's screenshots (rr-verify fit): the sign plate, and the 4-row vote
    // split with its survey bars and picker faces.
    const measured = height <= 800 ? { zone: 672, marquee: 46, split: 270 } : { zone: 1032, marquee: 50, split: 450 };
    const panel = height <= 800 ? measured.zone : measured.zone - size("clamp(84px, 13vh, 132px)", height);
    const pad = size("clamp(16px, 2.2vh, 24px)", height) + size("clamp(18px, 2.4vh, 26px)", height);
    const inner = panel - 8 - pad;
    const gap = parseFloat(at('.rr-hs-tv[data-step="reveal"]', "gap", height)!);
    const boardGap = parseFloat(at(".rr-hs-reveal", "gap", height)!);
    const question = 2 * 1.15 * size(at('.rr-hs-tv[data-step="reveal"] .rr-hs-question', "font-size", height), height);
    const pill = 1.1 * size("calc(clamp(14px, 1.1vw, 19px) * var(--tv-type-scale, 1))", height) + 8 + 5;
    const chipPad = at(".rr-hs-scores li", "padding", height)!.split(" ").map(parseFloat)[0];
    const chip = NORMAL_LINE * size(at(".rr-hs-scores li", "font-size", height), height) + 2 * chipPad + 5;
    const chipGap = parseFloat(at(".rr-hs-scores ul", "gap", height)!);
    const titleInline = /^1 1 /.test(at(".rr-hs-scores ul", "flex", height) ?? "");
    const readers = titleInline ? 0 : NORMAL_LINE * size(at(".rr-hs-readers", "font-size", height), height) + parseFloat(at(".rr-hs-scores", "gap", height)!);
    const scores = 3 + parseFloat(at(".rr-hs-scores", "padding-top", height)!) + readers + 2 * chip + chipGap;
    const titleShown = at(".rr-hs-parade-title", "display", height) !== "none" && at(".rr-hs-parade-title", "position", height) !== "absolute";
    const paradeTitle = titleShown ? NORMAL_LINE * size(at(".rr-hs-parade-title", "font-size", height), height) + 6 : 0;
    return inner - measured.marquee - question - pill - 3 * gap - measured.split - scores - 2 * boardGap - paradeTitle;
  };

  it("box model: 1280×720 leaves room for a 4-line whole answer beside '+N more', with 16px to spare", () => {
    const line = 1.25 * size(at(".rr-hs-bubble", "font-size", 720), 720);
    const bubble = 4 * line + 3 + 4 + 6; // 4 lines + the short-screen bubble padding + its border
    expect(paradeRoom(720)).toBeGreaterThanOrEqual(bubble + 16);
  });

  it("box model: 1920×1080 leaves room for a row of short whole answers with their faces, with 16px to spare", () => {
    const row = Math.max(1.25 * size(at(".rr-hs-bubble", "font-size", 1080), 1080), PICKER_BUBBLE_PX) + 5 + 6 + 6;
    expect(paradeRoom(1080)).toBeGreaterThanOrEqual(row + 16);
  });
});

/** HotSeatTvStage `PICKER_SIZE_BUBBLE`: a write-in author's face (px). */
const PICKER_BUBBLE_PX = 30;
