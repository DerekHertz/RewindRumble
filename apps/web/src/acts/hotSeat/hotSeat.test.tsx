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
} from "./model";
import {
  LONG_TIE,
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

  it("reveal (scenario): a speech-bubble parade of anonymous write-ins", () => {
    const html = tv(scenarioReveal);
    expect(html).toContain('data-testid="hotseat-writeins"');
    expect(html).toContain("Hand them a slice of Nana&#x27;s fruitcake as a bribe");
    expect(html).toContain("Blame the GPS lady");
    expect(html.match(/class="rr-hs-bubble"/g)).toHaveLength(4);
    // Anonymous: the typed answer is never attributed to its seat in the parade.
    const parade = html.slice(html.indexOf("hotseat-writeins"), html.indexOf("hotseat-scores"));
    expect(parade).not.toContain("Tío Rob");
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
