import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { JEOPARDY_VALUES, type ShowStateSnapshot } from "@rewind-rumble/protocol";
import { actTitle, playViewFor, tvStageFor, type ActShow } from "./registry";
import { prompt, reveal, room } from "./receipts/testFixtures";
import { jeopardyView, jeopardyVoteShow } from "./hotSeat/hotSeat.fixtures";
import { JeopardyHostPanel, liveTitle, paceButtons } from "../pages/GmRemote";
import { LoreVault } from "../components/lobby/LoreVault";
import { Lineup, resizeBoard } from "../components/gm/ShowPanel";

const base = { version: 7, scores: {}, roundIndex: 0, totalRounds: 4, answeredSeatIds: [] };
const tv = (show: ActShow) => html(tvStageFor(show, { snapshot: room(show), membersById: {}, reactions: [] }));
const phone = (show: ActShow) => html(playViewFor(show, {
  snapshot: room(show), seatId: "m-mia", simpleMode: false, acceptedRoundId: null, sendShow: () => true,
}));
const ballot = { submittedSeatIds: [], votedSeatIds: [], entries: [{ id: "e0", number: 1, text: "Still asleep" }] };

describe("D-38 show", () => {
  it.each(["caption_this", "fake_caption"] as const)("shows the exhibit and the staged %s ballot", (kind) => {
    const writing: ActShow = {
      ...base, phase: "act1_receipts", step: "prompt",
      prompt: prompt({ kind, title: "Caption this!", choices: [], media: { kind: "photo", mediaId: "p", url: "/photo" } }),
      sentence: { ...ballot, stage: "writing", entries: [] },
    };
    expect(tv(writing)).toContain("Exhibit photo");
    expect(phone(writing)).toContain("Your caption");
    const voting: ActShow = { ...writing, sentence: { ...ballot, stage: "voting" } };
    for (const surface of [tv(voting), phone(voting)]) {
      expect(surface).toContain("Still asleep");
      expect(surface).not.toContain("Fooled");
      expect(surface).toContain(kind === "fake_caption" ? "real caption" : "funniest caption");
    }
  });

  it("uses the survey title, ballot and reveal command on the Freeze Frame wire phase", () => {
    const show: ActShow = { ...base, phase: "act2_freeze_frame", surveyMode: true, step: "frozen",
      prompt: prompt({ kind: "open_wall", title: "Best line?", choices: [] }), sentence: { ...ballot, stage: "voting" } };
    expect(actTitle(show)).toBe("Act 2 · Unhinged Survey");
    expect(liveTitle(show)).toBe(actTitle(show));
    expect(phaseHeader(show)).toContain(actTitle(show));
    expect(phone(show)).toContain(actTitle(show));
    expect(tv(show)).toContain("Still asleep");
    expect(paceButtons(show)[0].msg.type).toBe("show-reveal");
    expect(liveTitle({ ...show, surveyMode: false })).toBe("Act 2 · Freeze Frame!");
  });

  it("reveals the nomination and credits the nominator", () => {
    const show: ActShow = { ...base, phase: "act3_hot_seat", step: "reveal",
      prompt: prompt({ kind: "who_wrote_that", quote: "Best cook" }),
      revealData: reveal({ note: "Nominated: Grandma Jo — by Mia" }) };
    expect(tv(show)).toContain("Nominated: Grandma Jo — by Mia");
  });

  it("lays out all 16 squares in four rows on TV and GM", () => {
    const board = resizeBoard({ categories: [] }, 4, 4);
    const jeopardy = jeopardyView({ categories: board.categories.map(({ title }) => ({
      title, clues: JEOPARDY_VALUES.map((value) => ({ value, solved: false })),
    })), cluesLeft: 16 });
    const show = jeopardyVoteShow(jeopardy);
    const grid = tv(show);
    expect(grid).toContain("--hs-jp-rows:4");
    expect(grid.match(/data-testid="hotseat-jeopardy-square"/g)).toHaveLength(16);
    const host = html(<JeopardyHostPanel show={show} jeopardy={jeopardy} cues={null} room={room(show)} sendShow={() => true} />);
    expect(host).toContain("--gm-jp-rows:4");
    expect(host.match(/data-value="800"/g)).toHaveLength(4);
    expect(resizeBoard(board, 5, 3).categories.map((c) => c.clues.length)).toEqual([3, 3, 3, 3, 3]);
  });

  it("keeps the whole reduced-motion vault still and includes the original words in the Finale", () => {
    const lore = ["A  long day", "Oakland!"];
    expect(html(<LoreVault lore={lore} reduced />)).toContain("Oakland!");
    expect(html(<LoreVault lore={lore} reduced={false} />)).not.toContain("Oakland!");
    const credits = tv({ version: 8, scores: {}, phase: "finale_awards", step: "podium", awards: [], personalAwards: {}, lore,
      superlatives: [{ award: "Best cook", nomineeName: "Jo", nominatorName: "Mia" }],
      highlights: [{ authorName: "Sam", text: "I baked pie" }] });
    for (const text of [...lore, "Best cook", "Jo", "nominated by Mia", "Sam", "I baked pie"]) expect(credits).toContain(text);
  });

  it("only displays the lineup projection, even with extra secret fields", () => {
    const round = { kind: "fake_caption", title: "Caption", answer: "secret answer", caption: "secret caption", customAnswer: "secret survey" };
    const panel = html(<Lineup acts={[{ title: "Receipts!", roundCount: 1, rounds: [round] }]} />);
    expect(panel).toContain("Receipts! · 1 round");
    expect(panel).toContain("fake caption");
    expect(panel).not.toContain("secret");
  });
});

function phaseHeader(show: ShowStateSnapshot) {
  return show.phase === "act2_freeze_frame" ? tv({ ...show, step: "intro" }) : "";
}
