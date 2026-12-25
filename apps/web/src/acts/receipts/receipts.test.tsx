import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PlayActProps, TvActProps } from "../types";
import { ReceiptsPlayView, ReceiptsTvStage, receiptsModule } from "./index";
import { afterSend } from "./quiz";
import { act1Intro, act1Prompt, act1Reveal, prompt, reveal, room } from "./testFixtures";

const tv = (show: TvActProps<"act1_receipts">["show"]) =>
  renderToStaticMarkup(<ReceiptsTvStage show={show} snapshot={room(show)} membersById={{}} reactions={[]} />);

const phone = (show: PlayActProps<"act1_receipts">["show"], simpleMode: boolean) =>
  renderToStaticMarkup(<ReceiptsPlayView show={show} snapshot={room(show)} seatId="m-sam" simpleMode={simpleMode} acceptedRoundId={null} sendShow={() => true} />);

const asAct1 = <S,>(s: S) => s as unknown as TvActProps<"act1_receipts">["show"];

describe("Receipts TV stage", () => {
  it("uses the wrapping plate for triple-digit rounds", () => {
    const html = tv(asAct1({ ...act1Prompt([], prompt()), roundIndex: 123, totalRounds: 125 }));
    expect(html).toContain("Round 124 / 125");
    expect(html).not.toContain('data-roomy="true"');
  });

  it("asks for a name and reveals the attribution and every guess", () => {
    const card = prompt({ kind: "funny_prompt", choices: [], allowText: true, title: "Who said this?" });
    const open = asAct1(act1Prompt([], card));
    expect(phone(open, true)).toContain("Type a name");
    expect(tv(open)).not.toContain("Sky");
    const textAnswers = Array.from({ length: 6 }, (_, i) => ({ seatId: String(i), text: "guess-" + i }));
    const shown = asAct1({ ...act1Reveal(reveal({ correctChoiceId: undefined, note: "Said by Sky", textAnswers })), prompt: card });
    const html = tv(shown);
    expect(html).toContain("Said by Sky");
    expect(html).not.toContain("nobody!");
    expect(receiptsModule.revealLine?.(shown, "0")).toContain("Said by Sky");
    for (const { text } of textAnswers) expect(html).toContain(text);
  });

  it("keeps the chosen photo caption and points on the phone at award reveals", () => {
    for (const kind of ["photo_award", "photo_of_the_year"] as const) {
      const media = { kind: "photo" as const, mediaId: "snow", url: "/snow", caption: "Snow day" };
      const card = prompt({ kind, choices: [{ id: "c0", label: "A", media }] });
      const result = reveal({ points: { sam: 600 }, seatPicks: { sam: { kind: "choice", choiceId: "c0" } } });
      const shown = asAct1({ ...act1Reveal(result), prompt: card });
      expect(receiptsModule.revealLine?.(shown, "sam")).toBe("+600 points! “Snow day”");
      expect(receiptsModule.revealLine?.(shown, "other")).toBeNull();
    }
  });

  it("shows the month track before revealing the real date and each pin", () => {
    const photo = prompt({ kind: "photo_date", choices: [], title: "When in 2026 did this happen?" });
    const open = asAct1(act1Prompt([], photo));
    expect(tv(open)).toContain("Drag your phone slider");
    expect(tv(open)).not.toContain("Jul 1");
    for (const simple of [true, false]) {
      const pad = phone(open, simple);
      expect(pad).toContain('type="range"');
      expect(pad).toContain('min="1" max="365"');
      expect(pad).toContain("Lock in Jul 1");
    }
    const shown = tv(asAct1({ ...act1Reveal(reveal({ actualValue: 182, actualDate: "2026-07-01",
      seatPicks: { "m-mia": { kind: "date", dayOfYear: 182 }, "m-jo": { kind: "date", dayOfYear: 177 } }
    })), prompt: photo }));
    expect(shown).toContain("Jul 1, 2026");
    expect(shown).toContain("BULLSEYE!");
    expect(shown).toContain("5d off");
  });

  it("intro names the act and the number of exhibits", () => {
    const html = tv(asAct1(act1Intro()));
    expect(html).toContain('data-step="intro"');
    expect(html).toContain("Receipts!");
    expect(html).toContain("5 exhibits");
  });

  it("prompt shows the evidence, the question, every choice and N / M answered (connected seats only)", () => {
    const html = tv(asAct1(act1Prompt(["m-mia", "m-jo"], prompt({ media: { mediaId: "x", kind: "photo", url: "/api/gm/media/x/file" } }))));
    expect(html).toContain('src="/api/gm/media/x/file?w=1600"');
    expect(html).toMatch(/<img[^>]*fetchpriority="high"/i);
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
