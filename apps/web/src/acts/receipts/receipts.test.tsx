import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PlayActProps, TvActProps } from "../types";
import { ReceiptsPlayView, ReceiptsTvStage } from "./index";
import { afterSend } from "./quiz";
import { act1Intro, act1Prompt, act1Reveal, prompt, reveal, room } from "./testFixtures";

const tv = (show: TvActProps<"act1_receipts">["show"]) =>
  renderToStaticMarkup(<ReceiptsTvStage show={show} snapshot={room(show)} membersById={{}} reactions={[]} />);

const phone = (show: PlayActProps<"act1_receipts">["show"], simpleMode: boolean) =>
  renderToStaticMarkup(<ReceiptsPlayView show={show} snapshot={room(show)} seatId="m-sam" simpleMode={simpleMode} acceptedRoundId={null} sendShow={() => true} />);

const asAct1 = <S,>(s: S) => s as unknown as TvActProps<"act1_receipts">["show"];

describe("Receipts TV stage", () => {
  it("intro names the act and the number of exhibits", () => {
    const html = tv(asAct1(act1Intro()));
    expect(html).toContain('data-step="intro"');
    expect(html).toContain("Receipts!");
    expect(html).toContain("5 exhibits");
  });

  it("prompt shows the evidence, the question, every choice and N / M answered (connected seats only)", () => {
    const html = tv(asAct1(act1Prompt(["m-mia", "m-jo"], prompt({ media: { mediaId: "x", kind: "photo", url: "/api/gm/media/x/file" } }))));
    expect(html).toContain('src="/api/gm/media/x/file"');
    expect(html).toContain("Who sent in this photo?");
    expect(html).toContain("Round 2 / 5");
    for (const label of ["Mia", "Grandma Jo", "Sam"]) expect(html).toContain(label);
    expect(html).toContain('data-answered="2" data-total="3"');
    expect(html).not.toContain("data-winner");
  });

  it("plays a video exhibit muted on a loop", () => {
    const html = tv(asAct1(act1Prompt([], prompt({ media: { mediaId: "v", kind: "video", url: "/api/gm/media/v/file" } }))));
    expect(html).toMatch(/<video[^>]*src="\/api\/gm\/media\/v\/file"/);
    expect(html).toContain("muted");
  });

  it("reveal stamps the right answer, tallies every choice and lists the points", () => {
    const html = tv(asAct1(act1Reveal()));
    expect(html).toMatch(/data-choice="c1" data-winner="true" data-votes="2"/);
    expect(html).toContain('data-votes="0"');
    expect(html).toContain("The receipts say");
    expect(html).toContain("+1,100");
    expect(html).not.toContain("act-already-scored");
  });

  it("a replayed round says it was already scored instead of re-listing points", () => {
    const html = tv(asAct1(act1Reveal(reveal({ alreadyScored: true, points: {} }))));
    expect(html).toContain('data-testid="act-already-scored"');
    expect(html).not.toContain('data-testid="act-points"');
  });

  it("a crowd pick (no right answer) crowns the majority", () => {
    const html = tv(asAct1(act1Reveal(reveal({ correctChoiceId: undefined, majorityChoiceIds: ["c0"] }))));
    expect(html).toContain("The crowd says");
    expect(html).toMatch(/data-choice="c0" data-winner="true"/);
  });
});

describe("Receipts phone view", () => {
  it("Simple Mode stacks one giant choice per row", () => {
    const html = phone(asAct1(act1Prompt([])), true);
    expect(html).toContain('data-simple="true"');
    expect(html).toContain('data-columns="1"');
    expect(html).toContain('data-size="xl"');
    expect(html.match(/rr-choices__cell/g)).toHaveLength(3);
  });

  it("Full Mode puts short choices two-up", () => {
    const html = phone(asAct1(act1Prompt([])), false);
    expect(html).toContain('data-simple="false"');
    expect(html).toContain('data-columns="2"');
    expect(html).toContain('data-size="lg"');
  });

  it("offers a write-in box only when the round takes text", () => {
    expect(phone(asAct1(act1Prompt([])), true)).not.toContain("rr-quiz-text");
    const html = phone(asAct1(act1Prompt([], prompt({ allowText: true }))), true);
    expect(html).toContain("rr-quiz-text");
    expect(html).toContain('maxLength="140"');
  });

  it("never leaks the answer while the round is open", () => {
    const html = phone(asAct1(act1Prompt([])), false);
    expect(html).not.toContain("data-correct");
  });
});

describe("answer pad sends", () => {
  it("a send dropped while reconnecting frees the pad and asks for a retry (never stuck loading)", () => {
    expect(afterSend(false, "text")).toEqual({ pending: null, dropped: true });
  });

  it("a send that left the phone shows that answer in flight", () => {
    expect(afterSend(true, "text")).toEqual({ pending: "text", dropped: false });
    expect(afterSend(true, "c1")).toEqual({ pending: "c1", dropped: false });
  });
});
