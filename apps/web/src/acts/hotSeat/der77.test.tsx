/**
 * DER-77: Act 3's Face-Off reps (Family Feud and Most Likely boards) and Personal Jeopardy, on the TV, the phone and in
 * the model helpers both read, plus the Jeopardy stage's TV geometry (jeopardyFit.ts) pinned to hotSeat.css.
 */
import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { JeopardyPublicState, ShowRoomClientMessage } from "@rewind-rumble/protocol";
import { FeudBuzzer, HotSeatPlayView, JeopardyPlay, feudSpectatorLine, revealLine } from "./HotSeatPlayView";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { FEUD_VIEWPORTS, FEUD_WORST_REPS_BANNER, feudPanelBudget, feudPanelHeight, feudSourceHeight, tvTypeScale } from "./feudFit";
import {
  FIT_CASES,
  JEOPARDY_ACTIVE_PHOTO,
  JEOPARDY_ACTIVE_QUOTE,
  JEOPARDY_FIT_CASES,
  JEOPARDY_PROMPT,
  JEOPARDY_REPS,
  JEOPARDY_WORST_NOTE,
  feudView,
  feudVoteShow,
  introShow,
  jeopardyRevealShow,
  jeopardyView,
  jeopardyVoteShow,
  makeSnapshot,
  voteShow,
  WYR_PROMPT,
} from "./hotSeat.fixtures";
import {
  JP_ANSWER_NORMAL_LINES,
  JP_CLUE_NORMAL_LINES,
  jeopardyAnswerCompact,
  jeopardyClueCompact,
  jeopardyPanelHeight,
} from "./jeopardyFit";
import { clearJeopardySubject, jeopardySubjectFor, noteJeopardySubject } from "./jeopardySubject";
import {
  KIND_LABEL,
  REP_NAME_MAX,
  buzzRefusalNotice,
  feudPhoneStatus,
  hasFeudReps,
  isFeudRep,
  isJeopardySubject,
  jeopardyBanner,
  jeopardyBuzzMessage,
  jeopardyCue,
  jeopardyPhoneStatus,
  jeopardyResultLine,
  jeopardySfx,
  jeopardyTeamOf,
  memberIndex,
  repLabel,
  repsVersus,
} from "./model";
import type { HotSeatOpenShow, HotSeatRevealShow, HotSeatShow } from "./types";
import type { Viewport } from "../shared/roomyFit";

const members = memberIndex(makeSnapshot(voteShow(WYR_PROMPT)));

const tv = (show: HotSeatShow) => renderToStaticMarkup(<HotSeatTvStage show={show} snapshot={makeSnapshot(show)} membersById={{}} reactions={[]} />);

const play = (show: HotSeatShow, seatId: string) =>
  renderToStaticMarkup(<HotSeatPlayView show={show} snapshot={makeSnapshot(show)} seatId={seatId} simpleMode={false} acceptedRoundId={null} sendShow={() => {}} />);

/** The first `<button>` with this `data-testid` in a rendered (not mounted) tree, so its handler can fire without a DOM. */
function buttonOf(node: ReactNode, testId: string): ReactElement<{ onClick: () => void; disabled?: boolean }> | null {
  let found: ReactElement<{ onClick: () => void; disabled?: boolean }> | null = null;
  const walk = (n: ReactNode) => {
    if (found) return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement<{ children?: ReactNode; "data-testid"?: string }>(n)) return;
    if (n.type === "button" && n.props["data-testid"] === testId) found = n as never;
    walk(n.props.children);
  };
  walk(node);
  return found;
}

const FEUD_REPS = { faceoffGoldSeatId: "m-derek", faceoffCoralSeatId: "m-jess" };

function feudBuzzer(show: HotSeatShow, seatId: string) {
  const sent: ShowRoomClientMessage[] = [];
  const open = show as HotSeatOpenShow;
  const tree = FeudBuzzer({ show: open, feud: open.feud!, snapshot: makeSnapshot(show), seatId, simpleMode: false, acceptedRoundId: null, sendShow: (m) => void sent.push(m as ShowRoomClientMessage) });
  return { tree, html: renderToStaticMarkup(tree), button: buttonOf(tree, "hotseat-buzzer"), sent };
}

function jeopardyPlay(view: JeopardyPublicState, seatId: string, subject: { roundId: string; category: number; row: number } | null = null) {
  const sent: ShowRoomClientMessage[] = [];
  const show = jeopardyVoteShow(view) as HotSeatOpenShow;
  const tree = JeopardyPlay({ show, jeopardy: view, subject, snapshot: makeSnapshot(show), seatId, simpleMode: false, acceptedRoundId: null, sendShow: (m) => void sent.push(m as ShowRoomClientMessage) });
  return { tree, html: renderToStaticMarkup(tree), button: buttonOf(tree, "hotseat-jeopardy-buzzer"), sent };
}

const cueOf = (view: JeopardyPublicState, roundId = JEOPARDY_PROMPT.roundId) => ({ roundId, view });

// ---------------------------------------------------------------------------

describe("DER-77 Act 3 intro", () => {
  it("DER-78: the How to Play steps cover the survey picks, Family Feud and Personal Jeopardy (no Wild Scenarios)", () => {
    const html = tv(introShow);
    const steps = html.match(/<ol class="rr-howto-steps"[\s\S]*?<\/ol>/)?.[0] ?? "";
    expect(steps).toContain("Survey &amp; Finish the Sentence");
    expect(steps).toContain("Family Feud (Teams!)");
    expect(steps).toContain("Personal Jeopardy");
    expect(steps).toContain("avoid 3 strikes!");
    expect(steps.match(/class="rr-howto-step"/g)).toHaveLength(3);
    expect(html).not.toContain("Wild Scenario");
    expect(KIND_LABEL.scenario).toBeTruthy();
    expect(KIND_LABEL.personal_jeopardy).toBe("Personal Jeopardy");
  });
});

describe("DER-77 Face-Off reps on the TV", () => {
  it("the faceoff banner names both reps and rings each one first on their team card", () => {
    const html = tv(feudVoteShow(feudView(FEUD_REPS)));
    expect(html).toContain('data-testid="hotseat-feud-reps"');
    expect(html).toContain("📣 FACE-OFF: Derek vs Jess");
    const gold = html.match(/data-testid="hotseat-feud-team-gold"[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(gold).toContain('data-pickers="m-derek m-nana m-pops"');
    expect(gold).toMatch(/rr-hs-picker is-rep" data-seat="m-derek" data-rep="true"/);
    const coral = html.match(/data-testid="hotseat-feud-team-coral"[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(coral).toMatch(/data-seat="m-jess" data-rep="true"/);
  });

  it("a board without reps (or past the faceoff) keeps the classic banner and no rings", () => {
    const classic = tv(feudVoteShow(feudView()));
    expect(classic).not.toContain("hotseat-feud-reps");
    expect(classic).not.toContain("is-rep");
    const playing = tv(feudVoteShow(feudView({ ...FEUD_REPS, stage: "playing", controlTeam: "gold", buzzedSeatId: "m-derek" }, [0])));
    expect(playing).not.toContain("hotseat-feud-reps");
    expect(playing).not.toContain('data-rep="true"');
  });

  it("a Most Likely board wears the source badge; a written board doesn't", () => {
    expect(tv(feudVoteShow(feudView({ source: "most_likely" })))).toMatch(/data-testid="hotseat-feud-source">Most Likely To · Survey Says!</);
    expect(tv(feudVoteShow(feudView()))).not.toContain("hotseat-feud-source");
  });

  it("repsVersus shortens long names and covers a team with nobody eligible", () => {
    expect(repsVersus(FEUD_REPS, members)).toBe("Derek vs Jess");
    expect(repsVersus({ faceoffGoldSeatId: "m-nana" }, members)).toBe("Nana vs Team Coral");
    expect(repsVersus({}, members)).toBeNull();
    const long = "W".repeat(24);
    expect(Array.from(repLabel(long))).toHaveLength(REP_NAME_MAX);
    expect(repLabel(long).endsWith("…")).toBe(true);
    expect(repLabel("Tío Rob")).toBe("Tío Rob");
    expect(hasFeudReps({})).toBe(false);
    expect(isFeudRep(FEUD_REPS, "m-jess")).toBe(true);
    expect(isFeudRep(FEUD_REPS, "m-nana")).toBe(false);
  });
});

describe("DER-77 Face-Off reps on the phone", () => {
  const show = feudVoteShow(feudView(FEUD_REPS));

  it("only the rep gets the buzzer, headlined YOU'RE UP AT THE BUZZER!", () => {
    const rep = feudBuzzer(show, "m-derek");
    expect(rep.html).toContain("YOU&#x27;RE UP AT THE BUZZER!");
    expect(rep.button?.props.disabled).toBe(false);
    rep.button!.props.onClick();
    expect(rep.sent).toEqual([{ type: "show-feud-buzz", roundId: (show as HotSeatOpenShow).prompt.roundId }]);
  });

  it("teammates see who is at the buzzer and cheer; no buzzer", () => {
    const fan = feudBuzzer(show, "m-nana");
    expect(fan.button).toBeNull();
    expect(fan.html).toContain('data-testid="hotseat-feud-spectator"');
    expect(fan.html).toContain("📣 Derek is at the buzzer for Team Gold — cheer them on!");
    expect(feudPhoneStatus(feudView(FEUD_REPS), "m-nana", members)).toBe("FACE-OFF! Your rep is at the buzzer");
    expect(feudBuzzer(show, "m-tio").html).toContain("📣 Jess is at the buzzer for Team Coral — cheer them on!");
    expect(feudSpectatorLine("coral", undefined, members)).toBe("📣 Team Coral sits out this face-off. Cheer loud!");
  });

  it("the board's author keeps the lock card", () => {
    const authored = feudVoteShow(feudView({ ...FEUD_REPS, authorSeatId: "m-pops", authorName: "Pops" }));
    const author = feudBuzzer(authored, "m-pops");
    expect(author.html).toContain('data-testid="hotseat-feud-author-lock"');
    expect(author.html).not.toContain("hotseat-feud-spectator");
    expect(author.button?.props.disabled).toBe(true);
  });

  it("PR #158: an author the server made their team's rep (a solo playtest) gets the live buzzer, not the lock card", () => {
    const solo = feudVoteShow(feudView({ faceoffGoldSeatId: "m-derek", authorSeatId: "m-derek", authorName: "Derek" }));
    const author = feudBuzzer(solo, "m-derek");
    expect(author.html).not.toContain("hotseat-feud-author-lock");
    expect(author.html).toContain("YOU&#x27;RE UP AT THE BUZZER!");
    expect(author.button?.props.disabled).toBe(false);
    author.button!.props.onClick();
    expect(author.sent).toEqual([{ type: "show-feud-buzz", roundId: (solo as HotSeatOpenShow).prompt.roundId }]);
  });

  it("a board without reps still lets everyone buzz", () => {
    const anyone = feudBuzzer(feudVoteShow(feudView()), "m-nana");
    expect(anyone.button?.props.disabled).toBe(false);
    expect(anyone.html).not.toContain("hotseat-buzzer-up");
  });

  it("a refused buzz is a friendly notice, never a scary error", () => {
    expect(buzzRefusalNotice("not_rep")).toBe("📣 Only your team's rep can buzz this one. Cheer them on!");
    expect(buzzRefusalNotice("author_locked")).toMatch(/^👀/);
    expect(buzzRefusalNotice("stale_version")).toBeNull();
  });
});

// ---------------------------------------------------------------------------

describe("DER-77 Personal Jeopardy on the TV", () => {
  it("board: a grid of squares (value, solved), whose pick it is and the scores", () => {
    const view = jeopardyView({
      categories: jeopardyView().categories.map((c, ci) => (ci === 0 ? { ...c, clues: c.clues.map((q, r) => (r === 0 ? { ...q, solved: true, winnerTeam: "coral" as const } : q)) } : c)),
      cluesLeft: 11,
      teamScores: { gold: 0, coral: 200 },
      pickingTeam: "coral",
    });
    const html = tv(jeopardyVoteShow(view));
    expect(html).toContain('data-jeopardy-phase="board"');
    expect(html).toContain('data-testid="hotseat-jeopardy-board"');
    expect(html.match(/data-testid="hotseat-jeopardy-square"/g)).toHaveLength(12);
    expect(html).toMatch(/data-testid="hotseat-jeopardy-square" data-category="0" data-row="0" data-value="200" data-solved="true" data-winner="coral"/);
    expect(html).toMatch(/data-category="3" data-row="2" data-value="600" data-solved="false"/);
    expect(html).toContain("Team Coral&#x27;s pick!");
    expect(html).toMatch(/data-testid="hotseat-jeopardy-scores" data-gold="0" data-coral="200"/);
    expect(html).toContain("11 clues left");
    expect(html).not.toContain("hotseat-jeopardy-clue");
    expect(html).not.toContain('class="rr-hs-question"');
  });

  it("clue: the card shows category, value and its photo; reps and status; never the answer", () => {
    const view = jeopardyView({ phase: "clue", active: JEOPARDY_ACTIVE_PHOTO, ...JEOPARDY_REPS, revealedAnswer: "secret" });
    const html = tv(jeopardyVoteShow(view));
    expect(html).toMatch(/data-testid="hotseat-jeopardy-clue" data-has-photo="true"/);
    expect(html).toContain(`src="${JEOPARDY_ACTIVE_PHOTO.media!.url}?w=1600"`);
    expect(html).toMatch(/<img[^>]*fetchpriority="high"/i);
    const media = { mediaId: "v", kind: "video" as const, url: "/api/room/media/v/file" };
    const active = { ...JEOPARDY_ACTIVE_PHOTO, media };
    const video = tv(jeopardyVoteShow(jeopardyView({ phase: "clue", active })));
    expect(video).toContain('<video src="/api/room/media/v/file"');
    expect(html).toContain(">Photo Receipts<");
    expect(html).toMatch(/data-testid="hotseat-jeopardy-value">400</);
    expect(html).toContain("📣 Nana vs Jess");
    expect(html).toContain('data-testid="hotseat-jeopardy-status"');
    expect(html).not.toContain("hotseat-jeopardy-answer");
    expect(html).not.toContain("hotseat-jeopardy-board");
    const plain = tv(jeopardyVoteShow(jeopardyView({ phase: "clue", active: JEOPARDY_ACTIVE_QUOTE })));
    expect(plain).toMatch(/data-testid="hotseat-jeopardy-clue" data-has-photo="false"/);
    expect(plain).toContain("📣 Reps to the buzzers!");
  });

  it("answering and rebound: who buzzed in for which team", () => {
    const answering = jeopardyView({ phase: "answering", active: JEOPARDY_ACTIVE_QUOTE, ...JEOPARDY_REPS, buzzedSeatId: "m-nana", buzzedTeam: "gold" });
    expect(tv(jeopardyVoteShow(answering))).toContain("🔔 Nana buzzed in for Team Gold!");
    const rebound = { ...answering, phase: "rebound" as const, buzzedSeatId: "m-jess", buzzedTeam: "coral" as const, triedTeams: ["gold" as const] };
    expect(jeopardyBanner(rebound, members)).toBe("↩️ Rebound! Jess answers for Team Coral");
  });

  it("revealed: the answer and how the clue ended (only now)", () => {
    const view = jeopardyView({
      phase: "revealed",
      active: JEOPARDY_ACTIVE_QUOTE,
      revealedAnswer: "Pops",
      lastResult: { winnerTeam: "gold", seatId: "m-nana", value: 200 },
      teamScores: { gold: 200, coral: 0 },
    });
    const html = tv(jeopardyVoteShow(view));
    expect(html).toMatch(/data-testid="hotseat-jeopardy-answer"/);
    expect(html).toContain(">Pops<");
    expect(html).toContain("✅ Nana got it! Team Gold +200");
    expect(html).not.toContain("hotseat-jeopardy-reps");
    expect(jeopardyResultLine({ ...view, lastResult: { value: 200 } }, members)).toBe("❌ Nobody got it!");
  });

  it("done: the final board, totals and the winner note with the countdown", () => {
    const view = jeopardyView({ phase: "done", cluesLeft: 0, teamScores: { gold: 1200, coral: 800 } });
    const note = "Team Gold wins Personal Jeopardy, 1200 to 800!";
    const html = tv({ ...jeopardyRevealShow(view, { note }), advanceTimer: { totalMs: 7000, remainingMs: 7000, paused: false } } as HotSeatShow);
    expect(html).toContain('data-testid="hotseat-jeopardy-board"');
    expect(html).toMatch(/data-testid="hotseat-jeopardy-final">Team Gold wins Personal Jeopardy, 1200 to 800!</);
    expect(html).toMatch(/rr-hs-jp-team is-gold is-winner" data-team="gold" data-score="1200"/);
    expect(html).not.toMatch(/is-coral is-winner/);
    expect(html).toContain(">Final<");
  });
});

describe("DER-77 Personal Jeopardy on the phone", () => {
  afterEach(() => clearJeopardySubject());

  it("names the picker on TV and gives only their phone playable squares", () => {
    const view = jeopardyView({ pickingSeatId: "m-derek" });
    view.categories[0].clues[0].solved = true;
    expect(tv(jeopardyVoteShow(view))).toContain("Derek (Team Gold)");
    const mine = jeopardyPlay(view, "m-derek");
    expect(mine.html).toContain("Your pick!");
    expect(buttonOf(mine.tree, "jp-pick-0-0")?.props.disabled).toBe(true);
    buttonOf(mine.tree, "jp-pick-0-1")!.props.onClick();
    expect(mine.sent).toEqual([{ type: "show-jeopardy-player-pick", roundId: JEOPARDY_PROMPT.roundId, category: 0, row: 1 }]);
    const other = jeopardyPlay(view, "m-nana");
    expect(other.html).toContain("Derek is picking from the board");
    expect(other.html).not.toContain("jp-pick-");
  });

  it("the open round mounts the Jeopardy card; board phase says who is picking", () => {
    const html = play(jeopardyVoteShow(jeopardyView({ pickingTeam: "coral" })), "m-nana");
    expect(html).toContain('data-testid="hotseat-jeopardy-play"');
    expect(html).toContain("Team Coral is picking…");
    expect(html).toContain('data-testid="hotseat-jeopardy-score"');
    expect(html).not.toContain("hotseat-choices");
    expect(jeopardyPhoneStatus(jeopardyView(), "m-nana", members)).toBe("Your team's pick! Shout a square to the host");
  });

  it("the rep's buzzer sends show-jeopardy-buzz", () => {
    const view = jeopardyView({ phase: "clue", active: JEOPARDY_ACTIVE_QUOTE, ...JEOPARDY_REPS });
    const rep = jeopardyPlay(view, "m-jess");
    expect(rep.html).toContain("YOU&#x27;RE UP AT THE BUZZER!");
    expect(rep.html).toContain('data-testid="hotseat-jeopardy-clue-play"');
    rep.button!.props.onClick();
    expect(rep.sent).toEqual([{ type: "show-jeopardy-buzz", roundId: JEOPARDY_PROMPT.roundId, clueSeq: JEOPARDY_ACTIVE_QUOTE.clueSeq }]);
    expect(jeopardyBuzzMessage("r1", 7)).toEqual({ type: "show-jeopardy-buzz", roundId: "r1", clueSeq: 7 });
  });

  it("everyone else watches the rep; the subject sits it out with no buzzer", () => {
    const view = jeopardyView({ phase: "clue", active: JEOPARDY_ACTIVE_PHOTO, ...JEOPARDY_REPS });
    const fan = jeopardyPlay(view, "m-tio");
    expect(fan.button).toBeNull();
    expect(fan.html).toContain('data-testid="hotseat-jeopardy-spectator"');
    expect(fan.html).toContain("📣 Jess is up at the buzzer!");
    // The subject is not a rep (the server locked them out): no buzzer, the private notice.
    const notice = { roundId: JEOPARDY_PROMPT.roundId, category: 1, row: 1 };
    const subject = jeopardyPlay(view, "m-pops", notice);
    expect(subject.button).toBeNull();
    expect(subject.html).toContain('data-testid="hotseat-jeopardy-subject"');
    expect(subject.html).toContain("That&#x27;s about you — sit back &amp; watch 👀");
    expect(subject.html).not.toContain("hotseat-jeopardy-spectator");
  });

  it("PR #158: a subject the server made their team's rep (alone on their team, or solo) keeps the live buzzer", () => {
    const view = jeopardyView({ phase: "clue", active: JEOPARDY_ACTIVE_PHOTO, ...JEOPARDY_REPS });
    const notice = { roundId: JEOPARDY_PROMPT.roundId, category: 1, row: 1 };
    const rep = jeopardyPlay(view, "m-nana", notice);
    expect(rep.html).not.toContain("hotseat-jeopardy-subject");
    expect(rep.html).not.toContain('data-subject="true"');
    expect(rep.html).toContain("YOU&#x27;RE UP AT THE BUZZER!");
    rep.button!.props.onClick();
    expect(rep.sent).toEqual([{ type: "show-jeopardy-buzz", roundId: JEOPARDY_PROMPT.roundId, clueSeq: JEOPARDY_ACTIVE_PHOTO.clueSeq }]);
  });

  it("a subject notice counts only for the clue that is up", () => {
    const view = jeopardyView({ phase: "answering", active: JEOPARDY_ACTIVE_PHOTO });
    const notice = { roundId: JEOPARDY_PROMPT.roundId, category: 1, row: 1 };
    expect(isJeopardySubject(notice, JEOPARDY_PROMPT.roundId, view)).toBe(true);
    expect(isJeopardySubject({ ...notice, row: 0 }, JEOPARDY_PROMPT.roundId, view)).toBe(false);
    expect(isJeopardySubject(notice, "other-round", view)).toBe(false);
    expect(isJeopardySubject(notice, JEOPARDY_PROMPT.roundId, { ...view, phase: "revealed" })).toBe(false);
  });

  it("/play keeps the private notice per seat, and the open view reads it", () => {
    noteJeopardySubject("m-pops", { roundId: JEOPARDY_PROMPT.roundId, category: 1, row: 1 });
    expect(jeopardySubjectFor("m-pops")).toMatchObject({ category: 1, row: 1 });
    expect(jeopardySubjectFor("m-nana")).toBeNull();
    const html = play(jeopardyVoteShow(jeopardyView({ phase: "clue", active: JEOPARDY_ACTIVE_PHOTO, ...JEOPARDY_REPS })), "m-pops");
    expect(html).toContain('data-subject="true"');
    expect(html).toContain('data-testid="hotseat-jeopardy-subject"');
    noteJeopardySubject(null, { roundId: "x", category: 0, row: 0 });
    expect(jeopardySubjectFor("m-pops")).not.toBeNull();
  });

  it("status lines while answering, the answer once revealed, the result at the end", () => {
    const answering = jeopardyView({ phase: "answering", active: JEOPARDY_ACTIVE_QUOTE, ...JEOPARDY_REPS, buzzedSeatId: "m-nana", buzzedTeam: "gold" });
    expect(jeopardyPlay(answering, "m-nana").html).toContain("You buzzed first! Say your answer out loud!");
    expect(jeopardyPlay(answering, "m-ava").html).toContain("🔔 Nana buzzed in for Team Gold!");
    const revealed = { ...answering, phase: "revealed" as const, revealedAnswer: "Pops", lastResult: { winnerTeam: "gold" as const, seatId: "m-nana", value: 200 } };
    const after = jeopardyPlay(revealed, "m-ava").html;
    expect(after).toContain('data-testid="hotseat-jeopardy-answer-play"');
    expect(after).toContain("<b>Pops</b>");
    expect(jeopardyPlay(answering, "m-ava").html).not.toContain("hotseat-jeopardy-answer-play");
    expect(jeopardyTeamOf(answering, "m-ava")).toBe("coral");
    const reveal = jeopardyRevealShow(jeopardyView({ phase: "done" }), { points: { "m-nana": 1200, "m-jess": 800 }, winnerSeatIds: ["m-nana", "m-pops", "m-derek"], note: "Team Gold wins Personal Jeopardy, 1200 to 800!" }) as HotSeatRevealShow;
    expect(revealLine(reveal, "m-nana")).toBe("Your team won Jeopardy! +1,200 points!");
    expect(revealLine(reveal, "m-jess")).toBe("Your team scored +800 points!");
    expect(revealLine(reveal, "m-ava")).toBe("Team Gold wins Personal Jeopardy, 1200 to 800!");
  });
});

describe("DER-77 Jeopardy TV sounds", () => {
  const clue = jeopardyView({ phase: "clue", active: JEOPARDY_ACTIVE_QUOTE, ...JEOPARDY_REPS });
  const answering = { ...clue, phase: "answering" as const, buzzedSeatId: "m-nana", buzzedTeam: "gold" as const };

  it("buzz on a buzz-in, flip on a right answer, strike on a wrong one", () => {
    expect(jeopardySfx(cueOf(clue), cueOf(answering))).toEqual(["feudBuzz"]);
    const right = { ...answering, phase: "revealed" as const, lastResult: { winnerTeam: "gold" as const, seatId: "m-nana", value: 200 } };
    expect(jeopardySfx(cueOf(answering), cueOf(right))).toEqual(["feudFlip"]);
    const wrong = { ...answering, phase: "rebound" as const, buzzedSeatId: "m-jess", buzzedTeam: "coral" as const, triedTeams: ["gold" as const] };
    expect(jeopardySfx(cueOf(answering), cueOf(wrong))).toEqual(["feudStrike"]);
  });

  it("a skip, a new round and the first snapshot are silent", () => {
    const skipped = { ...clue, phase: "revealed" as const, lastResult: { value: 200 } };
    expect(jeopardySfx(cueOf(clue), cueOf(skipped))).toEqual([]);
    expect(jeopardySfx(null, cueOf(answering))).toEqual([]);
    expect(jeopardySfx(cueOf(clue, "r0"), cueOf(answering))).toEqual([]);
    expect(jeopardyCue(jeopardyVoteShow(clue) as never)?.roundId).toBe(JEOPARDY_PROMPT.roundId);
    expect(jeopardyCue(introShow as never)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// TV fit
// ---------------------------------------------------------------------------

const css = readFileSync(new URL("./hotSeat.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
}

const P720: Viewport = { w: 1280, h: 720 };
const P1080: Viewport = { w: 1920, h: 1080 };
const P4K: Viewport = { w: 3840, h: 2160 };

function caseText(c: (typeof JEOPARDY_FIT_CASES)[number]) {
  const named = Object.fromEntries(Object.entries(c.names).map(([id, name]) => [id, { name } as never]));
  return {
    banner: c.view.phase === "done" ? JEOPARDY_WORST_NOTE : jeopardyBanner(c.view, named),
    reps: `📣 ${repsVersus(c.view, named) ?? "Reps to the buzzers!"}`,
    status: jeopardyBanner(c.view, named),
    result: jeopardyResultLine(c.view, named),
  };
}

describe("DER-77 the Jeopardy stage fits the TV", () => {
  it.each([
    ["1280×720", P720],
    ["1920×1080", P1080],
    ["3840×2160", P4K],
  ])("every worst case fits the panel whole at %s", (_, v) => {
    for (const c of JEOPARDY_FIT_CASES) expect(jeopardyPanelHeight(c.view, caseText(c), v), c.id).toBeLessThanOrEqual(feudPanelBudget(v));
  });

  it("holds at every FEUD_VIEWPORTS size, too (1366×768 and 1440p)", () => {
    for (const v of FEUD_VIEWPORTS) for (const c of JEOPARDY_FIT_CASES) expect(jeopardyPanelHeight(c.view, caseText(c), v), `${c.id} ${v.w}×${v.h}`).toBeLessThanOrEqual(feudPanelBudget(v));
  });

  it("the worst cases are the server caps: a 220-character clue, a 160-character answer", () => {
    const photo = JEOPARDY_FIT_CASES.find((c) => c.id === "jp-photo-revealed")!.view;
    expect(Array.from(photo.active!.clue)).toHaveLength(220);
    expect(Array.from(photo.revealedAnswer!)).toHaveLength(160);
    expect(photo.active!.media).toBeTruthy();
    expect(jeopardyClueCompact(photo.active!.clue, true)).toBe(true);
    expect(jeopardyAnswerCompact(photo.revealedAnswer!)).toBe(true);
    // The real Photo Receipts clue stays at the big size.
    expect(jeopardyClueCompact(JEOPARDY_ACTIVE_PHOTO.clue, true)).toBe(false);
    expect(jeopardyAnswerCompact("Pops: “Caught the biggest bass at the lake”")).toBe(false);
    expect(JP_CLUE_NORMAL_LINES).toBe(4);
    expect(JP_ANSWER_NORMAL_LINES).toBe(2);
  });

  it("renders the compact classes the model chose", () => {
    const c = JEOPARDY_FIT_CASES.find((x) => x.id === "jp-photo-revealed")!;
    const html = tv(jeopardyVoteShow(c.view));
    expect(html).toContain("rr-hs-jp-clue-text is-compact");
    expect(html).toContain("rr-hs-jp-answer-text is-compact");
    expect(tv(jeopardyVoteShow(jeopardyView({ phase: "clue", active: JEOPARDY_ACTIVE_PHOTO })))).toMatch(/rr-hs-jp-clue-text">/);
  });

  it("the CSS matches the model's numbers", () => {
    expect(rule(".rr-hs-jp")).toContain("gap: clamp(6px, 1vh, 10px);");
    expect(rule(".rr-hs-jp-clue")).toContain("padding: clamp(10px, 1.4vh, 16px) clamp(12px, 1.2vw, 18px);");
    expect(rule(".rr-hs-jp-clue")).toContain("border: 4px solid var(--hs-ink);");
    expect(rule(".rr-hs-jp-clue.has-photo .rr-hs-jp-clue-body")).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);");
    expect(rule(".rr-hs-jp-clue-text")).toContain("font-size: calc(clamp(20px, 1.9vw, 30px) * var(--tv-type-scale, 1));");
    expect(rule(".rr-hs-jp-clue-text")).toContain("line-height: 1.2;");
    expect(rule(".rr-hs-jp-clue-text.is-compact")).toContain("font-size: calc(clamp(15px, 1.3vw, 22px) * var(--tv-type-scale, 1));");
    expect(rule(".rr-hs-jp-clue-text.is-compact")).toContain("line-height: 1.18;");
    expect(rule(".rr-hs-jp-answer-text")).toContain("font-size: calc(clamp(16px, 1.4vw, 24px) * var(--tv-type-scale, 1));");
    expect(rule(".rr-hs-jp-answer-text.is-compact")).toContain("font-size: calc(clamp(14px, 1vw, 18px) * var(--tv-type-scale, 1));");
    expect(rule(".rr-hs-jp-answer")).toContain("padding: 8px 12px 10px;");
    expect(rule(".rr-hs-jp-square")).toContain("min-height: clamp(44px, 7.2vh, 88px);");
    expect(rule(".rr-hs-jp-board")).toContain("padding: 8px;");
    expect(rule(".rr-hs-jp-board")).toContain("gap: 6px;");
    expect(rule(".rr-hs-jp-cat")).toContain("font-size: calc(clamp(12px, 1vw, 17px) * var(--tv-type-scale, 1));");
    expect(rule(".rr-hs-jp-team-score")).toContain("font-size: calc(clamp(20px, 1.8vw, 28px) * var(--tv-type-scale, 1));");
    expect(rule(".rr-hs-jp-photo img,\n.rr-hs-jp-photo video")).toContain("max-height: clamp(140px, 30vh, 400px);");
    expect(rule(".rr-hs-jp-photo img,\n.rr-hs-jp-photo video")).toContain("box-sizing: content-box;");
    expect(rule(".rr-hs-fb-source")).toContain("font-size: calc(clamp(13px, 1vw, 16px) * var(--tv-type-scale, 1));");
    expect(rule(".rr-hs-fb-source")).toContain("line-height: 1.2;");
  });

  it("the Feud board still fits with a source badge or the worst reps banner", () => {
    const feud6 = FIT_CASES.find((c) => c.id === "feud6")!.show as HotSeatRevealShow;
    for (const v of [P720, P1080, P4K]) {
      expect(feudPanelHeight(feud6.prompt.title, { ...feud6.feud!, stage: "faceoff" }, FEUD_WORST_REPS_BANNER, v)).toBeLessThanOrEqual(feudPanelBudget(v));
      // A Most Likely board has no author line: its badge takes that slot.
      expect(feudSourceHeight(v)).toBeLessThan(16 * tvTypeScale(v) * 1.2 + 10);
      expect(feudPanelHeight(feud6.prompt.title, { ...feud6.feud!, authorName: undefined, source: "most_likely" }, "x", v)).toBeLessThanOrEqual(feudPanelBudget(v));
    }
  });
});
