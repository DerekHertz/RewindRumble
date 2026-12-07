import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShowPrompt } from "@rewind-rumble/protocol";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { ROOMY_PROMPT_CHARS, roomyVote } from "./model";
import { FIT_CASES, MOST_LIKELY_PROMPT, SCENARIO_PROMPT, SURVEY_SAYS_PROMPT, WHO_WROTE_PROMPT, WYR_PROMPT, makeSnapshot, voteShow, wyrReveal } from "./hotSeat.fixtures";
import type { HotSeatShow } from "./types";

const tv = (show: HotSeatShow) => renderToStaticMarkup(<HotSeatTvStage show={show} snapshot={makeSnapshot(show)} membersById={{}} reactions={[]} />);
const css = readFileSync(new URL("./hotSeat.css", import.meta.url), "utf8");

/** Derek's DER-72 screenshot: the Would You Rather card that sat in the top ~45% of a 1080p TV. */
const DEREK_WYR: ShowPrompt = {
  ...WYR_PROMPT,
  title: "Eat a full bowl of mysterious unlabeled Tupperware from the back of the fridge OR lick the floor of an airport TSA security bin?",
  choices: [
    { id: "c0", label: "Eat the mystery fridge Tupperware" },
    { id: "c1", label: "Lick the airport TSA security bin" },
  ],
};

describe("DER-72: roomy Hot Seat vote card", () => {
  it("short prompts with a few short options go roomy (every vote kind)", () => {
    for (const p of [DEREK_WYR, WYR_PROMPT, SCENARIO_PROMPT, MOST_LIKELY_PROMPT, WHO_WROTE_PROMPT, SURVEY_SAYS_PROMPT]) {
      expect(roomyVote(p), p.kind).toBe(true);
    }
  });

  it("long or crowded prompts keep the standard (fit-checked) sizing", () => {
    const long = "x".repeat(ROOMY_PROMPT_CHARS - 10);
    expect(roomyVote({ ...SCENARIO_PROMPT, title: "x".repeat(ROOMY_PROMPT_CHARS + 1) })).toBe(false);
    expect(roomyVote({ ...SCENARIO_PROMPT, title: "Q?", body: long, quote: undefined })).toBe(true);
    expect(roomyVote({ ...WHO_WROTE_PROMPT, title: "Who wrote this?", quote: long })).toBe(false);
    const opt = (n: number, label = "Short option") => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label }));
    expect(roomyVote({ ...SCENARIO_PROMPT, choices: opt(5) })).toBe(false);
    expect(roomyVote({ ...SCENARIO_PROMPT, choices: opt(4, "y".repeat(41)) })).toBe(false);
    expect(roomyVote({ ...SCENARIO_PROMPT, choices: [] })).toBe(false);
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, choices: opt(8, "Grandpa Hal") })).toBe(true);
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, choices: opt(9, "Grandpa Hal") })).toBe(false);
    // WYR's two sides may run longer (they get half the card each), but not without limit.
    expect(roomyVote({ ...WYR_PROMPT, choices: opt(2, "z".repeat(60)) })).toBe(true);
    expect(roomyVote({ ...WYR_PROMPT, choices: opt(2, "z".repeat(61)) })).toBe(false);
    // Code points, not UTF-16 units: an emoji-heavy option counts each emoji once.
    expect(roomyVote({ ...SCENARIO_PROMPT, choices: opt(4, "🔥".repeat(40)) })).toBe(true);
  });

  it("marks only the vote step; a reveal (fit-checked by #111 / PR #116) is never roomy", () => {
    expect(tv(voteShow(DEREK_WYR))).toContain('data-roomy="true"');
    expect(tv(voteShow({ ...SCENARIO_PROMPT, title: "x".repeat(ROOMY_PROMPT_CHARS + 1) }))).not.toContain("data-roomy");
    expect(tv(wyrReveal)).not.toContain("data-roomy");
    for (const c of FIT_CASES) expect(tv(c.show), c.id).not.toContain("data-roomy");
  });

  it("the CSS scales only roomy vote cards: 1.45× on 1080p+, 1.2× (3-line question) at 1280×720", () => {
    const roomy = [...css.matchAll(/([^{}]*)\{/g)].map((m) => m[1].trim()).filter((sel) => sel.includes("[data-roomy]"));
    expect(roomy.length).toBeGreaterThan(0);
    for (const sel of roomy) expect(sel, sel).toContain('[data-step="vote"][data-roomy]');
    expect(css).toMatch(/@media \(min-height: 1000px\) \{\s*\.rr-hs-tv\[data-step="vote"\]\[data-roomy\] \{\s*--tv-type-scale: 1\.45;/);
    expect(css).toMatch(/@media \(max-height: 800px\) \{\s*\.rr-hs-tv\[data-step="vote"\]\[data-roomy\] \{\s*--tv-type-scale: 1\.2;/);
    expect(css).toMatch(/\.rr-hs-tv\[data-step="vote"\]\[data-roomy\] \.rr-hs-question \{\s*-webkit-line-clamp: 3;/);
  });
});
