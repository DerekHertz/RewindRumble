/**
 * #78: during an Act 3 reveal the live `/play` phone sits on the Chaos Controller, so this seat's own reveal
 * line ("It was Aunt Maya!", "You wrote it!", "You're in the Hot Seat!", the tied Survey says) has to be in the
 * status above it, in Full and Simple Mode alike, with the 🔥 / 👏 cheers still there.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PlayShowStatus } from "./PlayController";
import { phoneHandoff, type ActShow } from "../acts/registry";
import { makeDemoSnapshot, makeSnapshot, mostLikelyReveal, surveySaysReveal, whoWroteReveal } from "../acts/hotSeat/hotSeat.fixtures";
import type { HotSeatRevealShow, HotSeatShow } from "../acts/hotSeat/types";

/** Renders exactly what the live `/play` screen stacks above the Chaos Controller for this seat. */
function livePhone(show: HotSeatShow, seatId: string, simple: boolean, demo = true): string {
  const handoff = phoneHandoff(show, seatId, null, null);
  if (handoff.mode !== "chaos") throw new Error(`a reveal hands the phone to the Chaos Controller, got ${handoff.mode}`);
  const room = demo ? makeDemoSnapshot(show) : makeSnapshot(show);
  return renderToStaticMarkup(
    <PlayShowStatus show={show as ActShow} handoff={handoff} room={room} seatId={seatId} simple={simple} accepted={null} sendShow={() => true} onChange={() => {}} />,
  );
}

/** The status banner's headline: the one line every phone shows, Simple (compact) or Full. */
function headline(html: string): string {
  const banner = html.match(/<section[^>]*data-testid="play-show-banner"[^>]*data-reason="reveal"[\s\S]*?<\/section>/)?.[0];
  if (!banner) throw new Error(`no reveal banner in ${html}`);
  return (banner.match(/<strong>([\s\S]*?)<\/strong>/)?.[1] ?? "").replace(/&amp;/g, "&").replace(/&#x27;/g, "'");
}

const tiedSurvey = (): HotSeatShow => {
  const r = surveySaysReveal as HotSeatRevealShow;
  return {
    ...r,
    revealData: {
      ...r.revealData,
      majorityChoiceIds: ["c1", "c0"],
      surveyCounts: { c0: 7, c1: 7, c2: 1, c3: 0 },
      winnerSeatIds: ["d-rose", "d-hal", "d-maya", "d-sam"],
      points: { "d-rose": 1000, "d-hal": 1000, "d-maya": 1250, "d-sam": 1000 },
    },
  };
};

describe("#78: the live /play phone shows this seat's own reveal line", () => {
  const cases: { name: string; show: () => HotSeatShow; seatId: string; demo?: boolean; line: RegExp }[] = [
    { name: "Who Wrote That?!, a wrong guess: names the author", show: () => whoWroteReveal, seatId: "d-hal", line: /^It was Aunt Maya!$/ },
    { name: "Who Wrote That?!, the author themself", show: () => whoWroteReveal, seatId: "d-maya", line: /^You wrote it! Did they guess\?$/ },
    { name: "Most Likely To, the hot-seat target", show: () => mostLikelyReveal, seatId: "m-pops", demo: false, line: /^You're in the Hot Seat!$/ },
    {
      name: "Survey Says!, tied #1: names every tied answer",
      show: tiedSurvey,
      seatId: "d-hal",
      line: /^\+1000! You called it\. Survey says: (Passport & My phone|My phone & Passport)!$/,
    },
    { name: "Survey Says!, tied #1, a miss", show: tiedSurvey, seatId: "d-dave", line: /^Survey says: (Passport & My phone|My phone & Passport)!$/ },
  ];

  for (const c of cases) {
    for (const simple of [true, false]) {
      it(`${c.name} (${simple ? "Simple" : "Full"} Mode)`, () => {
        const html = livePhone(c.show(), c.seatId, simple, c.demo ?? true);
        expect(headline(html)).toMatch(c.line);
        // The 🔥 / 👏 cheers stay up next to the controller.
        expect(html).toContain('data-testid="hotseat-reactions"');
      });
    }
  }

  it("Simple Mode lets the line wrap instead of cutting it off", () => {
    const html = livePhone(tiedSurvey(), "d-hal", true);
    expect(html).toMatch(/class="rr-show-banner [^"]*is-compact[^"]*has-line/);
  });

  it("the line replaces the generic `Answer's on the TV!`", () => {
    for (const simple of [true, false]) expect(livePhone(whoWroteReveal, "d-hal", simple)).not.toContain("Answer&#x27;s on the TV!");
  });
});
