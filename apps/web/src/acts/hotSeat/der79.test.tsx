/**
 * DER-79: Finish the Sentence on the TV, the phone, /play's lock-in and the GM Remote; Act 3's "how it works" pills;
 * the "Jump to round" strip; and the Demo Mode starter book (GM Studio + /submit pitches).
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { HostCues, SentencePublicState, ShowGmClientMessage, ShowPrompt, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { HotSeatPlayView, revealLine } from "./HotSeatPlayView";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { JEOPARDY_PROMPT, jeopardyView, jeopardyVoteShow, makeSnapshot, revealShow, voteShow, WYR_PROMPT } from "./hotSeat.fixtures";
import { HOW_IT_WORKS, MAX_ENDING_CHARS, SENTENCE_FIT_FLOOR, SENTENCE_PAGE_MS, clipEnding, sentencePageSize, sentencePages, shrinkSentenceFit, sentenceProgress, sentenceRefusalNotice, sentenceRevealLine, sentenceStandings, sentenceSubmit } from "./model";
import { clearSentenceMine, noteSentenceMine } from "./sentenceMine";
import type { HotSeatShow } from "./types";
import { phoneHandoff, type ActShow } from "../registry";
import { answerLabel } from "../../pages/PlayController";
import { RoundJumper, SentenceHostPanel, paceButtons, roundChipLabel, sentenceOf, sentencePaceLabel } from "../../pages/GmRemote";
import { DemoStore } from "../../demo/demoStore";
import { playingStarterIds } from "../../components/gm/SentenceStartersPanel";
import { builtinStarters, normalizeStarter, starterProblem } from "../../lib/sentenceStarters";
import { importSummary } from "../../components/gm/formsWorkbench";

const SENTENCE_PROMPT: ShowPrompt = { roundId: "a3-1", kind: "finish_sentence", title: "My 2026 toxic trait was ____", choices: [], allowText: true };

const writing: SentencePublicState = { stage: "writing", starterBy: "Nana", submittedSeatIds: ["m-nana", "m-pops"], votedSeatIds: [], entries: [] };
const voting: SentencePublicState = {
  stage: "voting",
  starterBy: "Nana",
  submittedSeatIds: ["m-nana", "m-pops", "m-derek"],
  votedSeatIds: ["m-pops"],
  entries: [
    { id: "e0", number: 1, text: "buying a treadmill as a coat rack" },
    { id: "e1", number: 2, text: "replying-all to the family chat" },
    { id: "e2", number: 3, text: "eating the kids' Halloween candy" },
  ],
};
const revealed: SentencePublicState = {
  ...voting,
  stage: "revealed",
  votedSeatIds: ["m-nana", "m-pops", "m-derek"],
  entries: [
    { id: "e0", number: 1, text: "buying a treadmill as a coat rack", seatId: "m-nana", name: "Nana", votes: 0 },
    { id: "e1", number: 2, text: "replying-all to the family chat", seatId: "m-pops", name: "Pops", votes: 2, crowned: true },
    { id: "e2", number: 3, text: "eating the kids' Halloween candy", seatId: "m-derek", name: "Derek", votes: 1 },
  ],
};

const openShow = (sentence: SentencePublicState, answered: string[] = []) =>
  ({ ...voteShow(SENTENCE_PROMPT, answered), roundIndex: 1, totalRounds: 8, sentence }) as HotSeatShow;
const doneShow = (sentence: SentencePublicState) =>
  ({ ...revealShow(SENTENCE_PROMPT, { points: { "m-pops": 700, "m-derek": 200 }, winnerSeatIds: ["m-pops"] }), roundIndex: 1, sentence }) as HotSeatShow;

const tv = (show: HotSeatShow) => renderToStaticMarkup(<HotSeatTvStage show={show} snapshot={makeSnapshot(show)} membersById={{}} reactions={[]} />);
const play = (show: HotSeatShow, seatId: string) =>
  renderToStaticMarkup(<HotSeatPlayView show={show} snapshot={makeSnapshot(show)} seatId={seatId} simpleMode={false} acceptedRoundId={null} sendShow={() => {}} />);

/** Every element in a rendered (not mounted) tree matching `pick`; hook-free function components expand. */
function findAll(node: ReactNode, pick: (props: Record<string, unknown>, type: unknown) => boolean): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement<Record<string, unknown> & { children?: ReactNode }>(n)) return;
    if (pick(n.props, n.type)) out.push(n.props);
    if (typeof n.type === "function") return walk((n.type as (p: unknown) => ReactNode)(n.props));
    walk(n.props.children);
  };
  walk(node);
  return out;
}

afterEach(() => clearSentenceMine());

it("opens the Quiplash Wall on a paged anonymous ballot and marks the phone's own entry", () => {
  const entries = Array.from({ length: 7 }, (_, i) => ({ id: `e${i}`, number: i + 1, text: "W".repeat(140) }));
  const show = { ...openShow({ ...voting, starterBy: undefined, entries, maxChars: 140 }),
    prompt: { ...SENTENCE_PROMPT, kind: "open_wall", surveyRespondents: 7, allowText: false } } as HotSeatShow;
  const html = tv(show);
  expect(html).toContain("Quiplash Wall");
  expect(html).toContain("Answers 1–3 of 7");
  expect(html).not.toContain("hotseat-sentence-author");
  noteSentenceMine("m-pops", { roundId: "a3-1", entryId: "e1" });
  const phone = play(show, "m-pops");
  expect(phone).toContain("Your entry");
  expect(phone).not.toContain("hotseat-sentence-write");
  expect(sentenceSubmit("clip", "x".repeat(141), 140)?.text).toHaveLength(140);
});

describe("DER-79 Finish the Sentence on the TV", () => {
  it("writing: the starter big, who pitched it, the submitted count and the phone tip; no endings", () => {
    const html = tv(openShow(writing, ["m-nana", "m-pops"]));
    expect(html).toContain('data-testid="hotseat-sentence"');
    expect(html).toContain("My 2026 toxic trait was ____");
    expect(html).toMatch(/rr-hs-fs-starter is-big/);
    expect(html).toContain("Submitted by <b>Nana</b>");
    expect(html).toMatch(/<b>2<\/b> \/ 5 submitted/);
    expect(html).toContain("✍️ Type your funniest ending on your phone!");
    expect(html).not.toContain("hotseat-sentence-entries");
  });

  it("voting: a numbered grid with nobody's name, and the vote tip", () => {
    const html = tv(openShow(voting, ["m-pops"]));
    expect(html).toContain("replying-all to the family chat");
    expect(html.match(/rr-hs-fs-entry/g)).toHaveLength(3);
    expect(html).not.toContain("hotseat-sentence-author");
    expect(html).not.toMatch(/👑/);
    expect(html).toMatch(/<b>1<\/b> \/ 5 voted/);
    expect(html).toContain("🗳️ Vote for the funniest ending on your phone!");
  });

  it("revealed: most votes first, a crown on the winner, every author's face, name and votes", () => {
    const html = tv(doneShow(revealed));
    const order = [...html.matchAll(/data-entry-id="(e\d)"/g)].map((m) => m[1]);
    expect(order).toEqual(["e1", "e2", "e0"]);
    expect(html).toContain('data-crowned="true"');
    expect(html).toContain("👑");
    expect(html.match(/hotseat-sentence-author/g)).toHaveLength(3);
    expect(html).toContain("2 votes");
    expect(html).toContain("1 vote<");
    expect(html).not.toContain("hotseat-sentence-tip");
  });

  it("helpers: progress counts the stage's list; standings sort by votes then ballot order", () => {
    const snap = makeSnapshot(openShow(voting));
    expect(sentenceProgress(writing, snap)).toEqual({ done: 2, total: 5 });
    expect(sentenceProgress(voting, snap)).toEqual({ done: 1, total: 5 });
    expect(sentenceStandings(revealed).map((e) => e.id)).toEqual(["e1", "e2", "e0"]);
  });
});

describe("DER-79 Finish the Sentence on the phone", () => {
  it("writing: a 100-character box and the starter", () => {
    const html = play(openShow(writing), "m-jess");
    expect(html).toContain('data-testid="hotseat-sentence-write"');
    expect(html).toContain(`0 / ${MAX_ENDING_CHARS}`); // Counted in code points, not a UTF-16 maxLength
    expect(html).toContain("My 2026 toxic trait was ____");
  });

  it("voting: the ballot, with this seat's own ending marked and disabled", () => {
    noteSentenceMine("m-pops", { roundId: "a3-1", entryId: "e1" });
    const html = play(openShow(voting), "m-pops");
    expect(html).toContain('data-testid="hotseat-sentence-ballot"');
    expect(html.match(/Your entry/g)).toHaveLength(1);
    expect(html).toMatch(/data-entry-id="e1"[^>]*disabled=""/);
    // Another seat's phone never hears whose entry is whose.
    expect(play(openShow(voting), "m-nana")).not.toContain("Your entry");
  });

  it("sends a trimmed ending capped at 100 characters, nothing for a blank one", () => {
    expect(sentenceSubmit("a3-1", "   ")).toBeNull();
    const msg = sentenceSubmit("a3-1", `  ${"x".repeat(150)} `);
    expect(msg?.text).toHaveLength(MAX_ENDING_CHARS);
    expect(msg?.type).toBe("show-sentence-submit");
  });

  it("the reveal line: crown, votes, nothing, or a replay", () => {
    expect(revealLine(doneShow(revealed) as never, "m-pops")).toBe("👑 Your ending won! +700 points!");
    expect(revealLine(doneShow(revealed) as never, "m-derek")).toBe("Your ending got 1 vote! +200 points!");
    expect(sentenceRevealLine(revealed, "m-nana", 0, false)).toBe("No votes this time. Results are on the TV!");
    expect(sentenceRevealLine(revealed, "m-jess", 0, false)).toBe("Results are on the TV!");
    expect(sentenceRevealLine(revealed, "m-derek", 0, true)).toBe("Replay: points already counted.");
  });

  it("/play: a writing-stage ack never locks the vote; only the stage's own list does", () => {
    const vote = openShow(voting, ["m-pops"]) as ActShow;
    expect(phoneHandoff(vote, "m-nana", "a3-1", null)).toEqual({ mode: "answer", changing: false });
    expect(phoneHandoff(vote, "m-pops", "a3-1", null)).toMatchObject({ mode: "chaos", reason: "locked", canChange: true });
    // A classic poll still locks on the ack alone.
    expect(phoneHandoff(voteShow(WYR_PROMPT, []) as ActShow, "m-nana", "a3-0", null)).toMatchObject({ mode: "chaos", reason: "locked" });
  });

  it("/play: a vote's label is the ending it picked", () => {
    expect(answerLabel(openShow(voting) as ShowStateSnapshot, { seatId: "m-nana", roundId: "a3-1", answer: { kind: "choice", choiceId: "e2" } } as never)).toBe(
      "“eating the kids' Halloween candy”",
    );
  });
});

describe("DER-79 how-it-works pills", () => {
  it("each Act 3 sub-mode carries one line; the classic polls carry none", () => {
    for (const kind of ["read_the_room", "spot_the_minority", "finish_sentence", "family_feud", "personal_jeopardy"] as const) {
      expect(HOW_IT_WORKS[kind], kind).toBeTruthy();
    }
    // The classic and imported rounds explain themselves too.
    for (const kind of ["who_wrote_that", "survey_says", "wyr", "most_likely"] as const) {
      expect(HOW_IT_WORKS[kind], kind).toBeTruthy();
    }
    expect(tv(voteShow(WYR_PROMPT))).toContain(HOW_IT_WORKS.wyr);
    expect(play(voteShow(WYR_PROMPT), "m-nana")).toContain(HOW_IT_WORKS.wyr);
    expect(tv(voteShow({ ...WYR_PROMPT, kind: "read_the_room" }))).toContain(HOW_IT_WORKS.read_the_room);
    expect(tv(jeopardyVoteShow(jeopardyView(), JEOPARDY_PROMPT))).toContain(HOW_IT_WORKS.personal_jeopardy);
    expect(play(jeopardyVoteShow(jeopardyView(), JEOPARDY_PROMPT), "m-nana")).toContain(HOW_IT_WORKS.personal_jeopardy);
    expect(play(openShow(writing), "m-nana")).toContain(HOW_IT_WORKS.finish_sentence);
  });

  it("the TV pill sits inside the marquee row, so it adds no height", () => {
    const html = tv(openShow(writing));
    expect(html).toMatch(/<header class="rr-hs-marquee">.*data-testid="hotseat-how".*<\/header>/s);
  });
});

describe("DER-79 GM Remote", () => {
  it("REVEAL steps the round: start voting, skip the vote, crown the winner", () => {
    const at = (s: SentencePublicState) => paceButtons(openShow(s) as ShowStateSnapshot)[0];
    expect(at(writing).label).toBe("🗳️ START VOTING");
    expect(at(writing).msg).toEqual({ type: "show-reveal", expectVersion: 7 });
    expect(sentencePaceLabel({ ...writing, submittedSeatIds: ["m-nana"] })).toBe("⏭ SKIP THE VOTE");
    expect(at(voting).label).toBe("👑 REVEAL WINNER");
    expect(sentenceOf(voteShow(WYR_PROMPT) as ShowStateSnapshot)).toBeNull();
  });

  it("the host panel shows who wrote each ending", () => {
    const cues = { sentenceBoard: { stage: "voting", entries: [{ id: "e1", seatId: "m-pops", name: "Pops", text: "replying-all", votes: 2 }] } } as unknown as HostCues;
    const html = renderToStaticMarkup(<SentenceHostPanel sentence={voting} cues={cues} />);
    expect(html).toContain("<b>Pops</b>: replying-all");
    expect(html).toContain("2 votes");
  });

  it("the Jump to round strip: numbered chips, the current round pressed in, a tap jumps there", () => {
    const rounds = [
      { index: 0, kind: "wyr", title: "Q?" },
      { index: 1, kind: "finish_sentence", title: "My 2026…" },
      { index: 2, kind: "family_feud", title: "Name…" },
      { index: 7, kind: "personal_jeopardy", title: "Personal Jeopardy" },
    ] as const;
    expect(rounds.map(roundChipLabel)).toEqual(["1. WYR", "2. ✍️ Finish", "3. 🔔 Feud", "8. 💎 Jeopardy"]);
    const sent: ShowGmClientMessage[] = [];
    const show = openShow(writing) as ShowStateSnapshot;
    const tree = RoundJumper({ show, rounds: [...rounds], sendShow: (m) => (sent.push(m), true) }) as ReactElement;
    const html = renderToStaticMarkup(tree);
    expect(html).toMatch(/<button[^>]*class="rr-gm-jump is-current"[^>]*data-jump-round="1"/);
    const chip = findAll(tree, (p) => p["data-jump-round"] === 7)[0] as { onClick: () => void };
    chip.onClick();
    expect(sent).toEqual([{ type: "show-jump-round", roundIndex: 7, expectVersion: 7 }]);
  });
});

describe("DER-79 starters: Demo Mode and GM Studio", () => {
  const makeStore = () => {
    let t = 0;
    let n = 0;
    return new DemoStore({ now: () => new Date(Date.UTC(2026, 11, 1, 12, 0, t++)), objectUrl: () => `blob:${++n}`, randomToken: () => `r-${++n}`, sampleContent: false });
  };

  it("ships 6 Unhinged + 6 Cozy built-ins, all approved", () => {
    const b = builtinStarters();
    expect(b.filter((s) => s.spice === "unhinged")).toHaveLength(6);
    expect(b.filter((s) => s.spice === "cozy")).toHaveLength(6);
    expect(b.every((s) => s.approved && s.source === "builtin")).toBe(true);
    expect(starterProblem("too short")).not.toBeNull();
    expect(starterProblem("x".repeat(141))).not.toBeNull();
    expect(starterProblem("My 2026 toxic trait was ____")).toBeNull();
  });

  it("a starter without a ____ blank gets one appended (the server's rule), past the 140 if need be", () => {
    expect(normalizeStarter("This sentence is already complete.")).toBe("This sentence is already complete. ____");
    expect(normalizeStarter("  Mid ____ blank\nstays ")).toBe("Mid ____ blank stays");
    expect(starterProblem("x".repeat(136))).toBeNull();
    expect(starterProblem("x".repeat(140))).toBeNull();
    expect(starterProblem("x".repeat(141))).not.toBeNull();
    const store = makeStore();
    const [rose] = store.getOverview().members.map((m) => m.id);
    expect(store.starters.pitch(rose, { text: "Grandma secretly loves the dog" }).text).toBe("Grandma secretly loves the dog ____");
  });

  it("pitches stay with their author (max 5, edits go back for review); the GM approves, edits, restores", () => {
    const store = makeStore();
    const [rose, other] = store.getOverview().members.map((m) => m.id);
    const p = store.starters.pitch(rose, { text: "  Grandma hides ____  in the freezer " });
    expect(p).toMatchObject({ text: "Grandma hides ____ in the freezer", source: "player", approved: false, authorMemberId: rose });
    expect(store.starters.mine(other)).toEqual([]);
    expect(() => store.starters.updatePitch(other, p.id, { text: "Hijacked starter ____" })).toThrow();
    for (let i = 0; i < 4; i++) store.starters.pitch(rose, { text: `Pitch number ${i} is ____` });
    expect(() => store.starters.pitch(rose, { text: "One pitch too many ____" })).toThrow(/up to 5/);

    store.starters.update(p.id, { approved: true });
    expect(store.starters.updatePitch(rose, p.id, { text: "Grandma secretly ____" }).approved).toBe(false);

    const list = store.starters.update("builtin-cozy-1", { text: "The best snack of 2026 was ____" }).starters;
    expect(list.find((s) => s.id === "builtin-cozy-1")).toMatchObject({ edited: true, text: "The best snack of 2026 was ____", spice: "cozy" });
    const restored = store.starters.remove("builtin-cozy-1").starters.find((s) => s.id === "builtin-cozy-1");
    expect(restored).toMatchObject({ edited: false, text: "The best thing I ate all year was ____" });
    expect(store.getSession(store.getOverview().invites.find((i) => i.memberId === rose)!.token).mySentenceStarters).toHaveLength(5);
  });

  it("plays all player pitches, then the GM's, then built-ins of the show's spice", () => {
    const store = makeStore();
    const rose = store.getOverview().members[0].id;
    const { id } = store.starters.pitch(rose, { text: "Rose's starter is ____" });
    let list = store.starters.list().starters;
    expect(playingStarterIds(list, "cozy")).toEqual(Array.from({ length: 6 }, (_, i) => `builtin-cozy-${i + 1}`));
    list = store.starters.update(id, { approved: true }).starters;
    expect(playingStarterIds(list, "unhinged")).toEqual([id, ...Array.from({ length: 6 }, (_, i) => `builtin-unhinged-${i + 1}`)]);
  });
});

describe("PR #161 review", () => {
  const ending = (i: number) => `${i}`.padEnd(100, "Ｗ");
  const crowd = (n: number): SentencePublicState => ({
    ...voting,
    submittedSeatIds: Array.from({ length: n }, (_, i) => `m-${i}`),
    entries: Array.from({ length: n }, (_, i) => ({ id: `e${i}`, number: i + 1, text: ending(i) })),
  });

  it("a seat that joined during the all-in beat watches the round: no box, no ballot, and it isn't counted", () => {
    const html = play(openShow({ ...voting, spectatorSeatIds: ["m-gus"] }), "m-gus");
    expect(html).toContain('data-testid="hotseat-sentence-spectating"');
    expect(html).not.toContain('data-testid="hotseat-sentence-ballot"');
    expect(play(openShow({ ...writing, spectatorSeatIds: ["m-gus"] }), "m-gus")).not.toContain('data-testid="hotseat-sentence-write"');
    expect(play(openShow(voting), "m-nana")).toContain('data-testid="hotseat-sentence-ballot"');
    const snap = makeSnapshot(openShow(voting));
    const withGus = { ...snap, players: [...snap.players, { ...snap.players[0], memberId: "m-gus", name: "Gus", connected: true }] };
    expect(sentenceProgress({ ...writing, spectatorSeatIds: ["m-gus"] }, withGus)).toEqual(sentenceProgress(writing, snap));
  });

  it("refusals read as friendly notices", () => {
    expect(sentenceRefusalNotice("other_phone")).toBeNull();
    expect(sentenceRefusalNotice("spectating")).toMatch(/next round/);
    expect(sentenceRefusalNotice("self_vote")).toBeTruthy();
    expect(sentenceRefusalNotice("stale_round")).toBeNull();
  });

  it("keeps 140 emoji in a Freeze Frame prediction without a UTF-16 browser limit", () => {
    const show = openShow({ ...writing, maxChars: 140 });
    const html = play({ ...show, prompt: { ...SENTENCE_PROMPT, kind: "freeze_frame" } } as HotSeatShow, "m-derek");
    expect(html).toContain("What happens next?");
    expect(html).not.toMatch(/maxlength/i);
    const full = "\u{1f602}".repeat(140);
    expect(clipEnding(full + "x", 140)).toBe(full);
    expect(sentenceSubmit("r", full, 140)?.text).toBe(full);
  });

  it("an ending counts emoji as one character each, like the server's 100", () => {
    expect(Array.from(clipEnding("😂".repeat(120)))).toHaveLength(MAX_ENDING_CHARS);
    expect(clipEnding("😂".repeat(60))).toBe("😂".repeat(60));
    const html = play(openShow(writing), "m-nana");
    expect(html).not.toMatch(/<textarea[^>]*maxlength/i);
    expect(html).toContain(`0 / ${MAX_ENDING_CHARS}`);
  });

  it("TV pages budget every character as the widest glyph, the same at 720p and 1080p (the server's tv_pages)", () => {
    const twelve = (text: string) => Array.from({ length: 12 }, (_, i) => ({ id: `e${i}`, text }));
    // 12 x 60 uppercase W: 4 a page, 3 pages. 12 x 100 full-width: 3 a page (one column), 4 pages.
    const cases: [string, number[]][] = [["W".repeat(60), [4, 4, 4]], ["Ｗ".repeat(100), [3, 3, 3, 3]], ["lol", [12]], ["x".repeat(30), [8, 4]]];
    for (const [text, sizes] of cases) {
      expect(sentencePages(twelve(text)).map((p) => p.length)).toEqual(sizes);
      expect(sentencePageSize(Array.from(text).length)).toBe(sizes[0]);
    }
    // the page size never depends on the screen, so voting's minimum (pages x SENTENCE_PAGE_MS) is the server's.
    expect(SENTENCE_PAGE_MS).toBe(7_000);
    // the reveal adds faces: at most 6 a page.
    expect(sentencePages(twelve("lol"), true).map((p) => p.length)).toEqual([6, 6]);
    // an emoji is one character, as on the server.
    expect(sentencePageSize(Array.from("😂".repeat(30)).length)).toBe(8);
    // the overflow guard steps the type down to a floor and stops there.
    expect(shrinkSentenceFit(1)).toBe(0.9);
    expect(shrinkSentenceFit(0.52)).toBe(SENTENCE_FIT_FLOOR);
    expect(shrinkSentenceFit(SENTENCE_FIT_FLOOR)).toBe(SENTENCE_FIT_FLOOR);
    const pages = sentencePages(crowd(12).entries);
    expect(pages.flat().map((e) => e.id)).toEqual(crowd(12).entries.map((e) => e.id));
    const html = tv(openShow(crowd(12)));
    expect(html).toContain('data-testid="hotseat-sentence-pager"');
    expect(html).toContain(ending(0));
    expect(html).not.toContain(ending(11));
  });

  it("phone: a 12-ending ballot shows a scroll cue; a short one doesn't", () => {
    expect(play(openShow(crowd(12)), "m-nana")).toContain('data-testid="hotseat-sentence-scroll-cue"');
    expect(play(openShow(voting), "m-nana")).not.toContain('data-testid="hotseat-sentence-scroll-cue"');
  });

  it("Jump to round: a scrolling strip with Personal Jeopardy pinned one tap away", () => {
    const rounds = Array.from({ length: 17 }, (_, i) => ({ index: i, kind: i === 16 ? "personal_jeopardy" : "wyr", title: `R${i}` })) as never[];
    const tree = RoundJumper({ show: openShow(writing) as ShowStateSnapshot, rounds, sendShow: () => true }) as ReactElement;
    const html = renderToStaticMarkup(tree);
    expect(html).toContain('data-testid="gm-round-strip"');
    expect(html).toMatch(/data-testid="gm-round-pinned"[^>]*>.*data-jump-round="16"/s);
    expect(html.match(/data-jump-round="16"/g)).toHaveLength(1);
  });

  it("GM Studio says how many imported rounds will play", () => {
    const base = { surveySays: 6, whoWroteThat: 6, mostLikely: 8, mostLikelyVotes: 9 };
    const capped = [
      { pool: "surveySays", playing: 4, total: 6 },
      { pool: "whoWroteThat", playing: 4, total: 6 },
      { pool: "mostLikely", playing: 7, total: 8 },
    ] as const;
    const line = importSummary({ ...base, capped: [...capped] });
    expect(line).toMatch(/4 of 6 Survey Says! rounds will play/);
    expect(line).toMatch(/4 of 6 Who Wrote That\?! rounds will play/);
    // a newly imported Most Likely To squeezed out by the ones already there still gets its notice.
    expect(importSummary({ ...base, mostLikely: 1, capped: [{ pool: "mostLikely", playing: 7, total: 8 }] })).toMatch(/7 of 8 Most Likely To rounds will play/);
    expect(importSummary({ ...base, capped: [] })).not.toMatch(/will play/);
  });
});
