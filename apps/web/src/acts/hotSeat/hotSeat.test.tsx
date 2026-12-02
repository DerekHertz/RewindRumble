import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ShowRoomClientMessage } from "@rewind-rumble/protocol";
import { ChoiceList, HotSeatPlayView, HotSeatRevealBar, ReactionStrip, revealLine, sendPick } from "./HotSeatPlayView";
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
} from "./model";
import {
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

  it("reveal: reaction strip plus a personal result line", () => {
    const html = play(wyrReveal, { seatId: "m-nana" });
    expect(html).toContain('data-reaction="crushed_it"');
    expect(html).toContain('data-reaction="applause"');
    expect(html).toContain("+500! You read the room.");
  });

  it("revealLine covers hot-seated, scored, replay, outvoted and absent", () => {
    expect(revealLine(asReveal(mostLikelyReveal), "m-pops")).toBe("You're in the Hot Seat!");
    expect(revealLine(asReveal(scenarioReveal), "m-tio")).toBe("+100 for playing.");
    expect(revealLine(asReveal(mostLikelyTie), "m-derek")).toBe("Replay: points already counted.");
    expect(revealLine(asReveal(wyrReveal), "m-derek")).toBe("The family saw it differently.");
    expect(revealLine(asReveal(wyrReveal), "m-ava")).toBe("Results are on the TV!");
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
