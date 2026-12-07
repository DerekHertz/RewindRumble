import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShowPrompt } from "@rewind-rumble/protocol";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { ROOMY_CROWDED_CHARS, ROOMY_CROWDED_LABEL, ROOMY_PROMPT_CHARS, roomyVote } from "./model";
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
    // Codex P1: 5–8 nominees take 4 rows of two-column chips, so a crowded card keeps a shorter question and names.
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, title: "q".repeat(ROOMY_CROWDED_CHARS), body: undefined, choices: opt(8, "n".repeat(ROOMY_CROWDED_LABEL)) })).toBe(true);
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, title: "q".repeat(ROOMY_CROWDED_CHARS + 1), body: undefined, choices: opt(8, "Grandpa Hal") })).toBe(false);
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, choices: opt(5, "n".repeat(ROOMY_CROWDED_LABEL + 1)) })).toBe(false);
    // ≤4 nominees (2 rows) keep the full 140-char / 40-char budget.
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, title: "q".repeat(ROOMY_PROMPT_CHARS), body: undefined, choices: opt(4, "n".repeat(40)) })).toBe(true);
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

  it("nominee faces size from --hs-nominee-face (54px unless a roomy card grows them)", () => {
    expect(tv(voteShow(MOST_LIKELY_PROMPT))).toContain("--_size:var(--hs-nominee-face, 54px)");
  });

  it("every roomy rule targets the vote step only (reveals keep the #111 / PR #116 fit sizing)", () => {
    const roomy = selectors().filter((sel) => sel.includes("[data-roomy]"));
    expect(roomy.length).toBeGreaterThan(0);
    for (const sel of roomy) expect(sel, sel).toContain('[data-step="vote"][data-roomy]');
  });

  it("Codex P1: roomy sizing is fluid in min(vw, vh) at every viewport, with no height breakpoint and caps past 4K", () => {
    const card = rule('.rr-hs-tv[data-step="vote"][data-roomy]');
    expect(card).toMatch(/--hs-fl: min\(0\.5625vw, 1vh\);/);
    expect(css).not.toMatch(/@media \(min-height: 1000px\)/);
    // The question at 1280×720, 1440×900, 1920×900, 1920×1080 and 3840×2160.
    const q = fluid(rule('.rr-hs-tv[data-step="vote"][data-roomy] .rr-hs-question'));
    const at = (w: number, h: number) => q.at(w, h);
    expect(at(1280, 720)).toBeGreaterThan(30); // standard 720p question: 29.4px × 1.1
    expect(at(1366, 768)).toBeGreaterThan(at(1280, 720));
    expect(at(1440, 900)).toBeGreaterThan(at(1366, 768));
    expect(at(1920, 900)).toBeGreaterThan(at(1440, 900));
    expect(at(1920, 1080) / 34).toBeGreaterThanOrEqual(1.35); // vs the standard 34px question
    expect(at(1920, 1080) / 34).toBeLessThanOrEqual(1.5);
    expect(at(3840, 2160)).toBeCloseTo(2 * at(1920, 1080), 0); // keeps growing on a 4K TV
    // Every roomy size is a clamp() over --hs-fl (no fixed step), and its cap sits at or past the 4K size.
    for (const sel of ["sign", "kind", "round", "body", "side", "progress", "hint", "nominee"]) {
      const f = fluid(rule(`.rr-hs-tv[data-step="vote"][data-roomy] .rr-hs-${sel}`));
      expect(f.max, sel).toBeGreaterThanOrEqual(f.at(3840, 2160));
    }
  });

  it("Codex P1: a roomy 720p question is never clipped at 3 lines; nominees grid 2-up; WYR sides wrap long words", () => {
    expect(css).toMatch(/@media \(max-height: 800px\) \{\s*\.rr-hs-tv\[data-step="vote"\]\[data-roomy\] \.rr-hs-question \{\s*-webkit-line-clamp: 6;/);
    expect(css).not.toMatch(/\[data-roomy\] \.rr-hs-question \{\s*-webkit-line-clamp: [1-5];/);
    expect(rule('.rr-hs-tv[data-step="vote"][data-roomy] .rr-hs-nominees')).toMatch(/display: grid;[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
    const side = rule('.rr-hs-tv[data-step="vote"][data-roomy] .rr-hs-side');
    expect(side).toMatch(/min-width: 0;/);
    expect(side).toMatch(/overflow-wrap: break-word;/);
    expect(css).toMatch(/\.rr-hs-sides \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto minmax\(0, 1fr\);/);
  });

  it("Derek's 128-char WYR and an 8-name Most Likely To both go roomy", () => {
    expect(Array.from(DEREK_WYR.title).length).toBeGreaterThan(120);
    expect(tv(voteShow(DEREK_WYR))).toContain('data-roomy="true"');
    const eight = { ...MOST_LIKELY_PROMPT, choices: ["Zoe", "Mom", "Dad", "Sam", "Aunt Maya", "Grandma Rose", "Uncle Leo", "Grandpa Hal"].map((label, i) => ({ id: `c${i}`, label })) };
    expect(tv(voteShow(eight))).toContain('data-roomy="true"');
  });
});

/** Every top-level rule's selector, in source order. */
function selectors(): string[] {
  return [...css.matchAll(/([^{}]*)\{/g)].map((m) => m[1].trim());
}
/** The body of the (first) rule whose selector is exactly `sel`. */
function rule(sel: string): string {
  const lines = css.split(/\r?\n/);
  const at = lines.findIndex((line) => line.trim() === `${sel} {`);
  if (at < 0) throw new Error(`no rule ${sel}`);
  const rest = lines.slice(at + 1).join("\n");
  return rest.slice(0, rest.indexOf("}"));
}
/** Parses `font-size: clamp(Apx, calc(var(--x) * k), Bpx)` and evaluates it at a viewport (fl = min(0.5625vw, 1vh)). */
function fluid(body: string) {
  const m = body.match(/font-size: clamp\(([\d.]+)px, calc\(var\(--[\w-]+\) \* ([\d.]+)\), ([\d.]+)px\)/);
  if (!m) throw new Error(`not fluid: ${body}`);
  const [min, k, max] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return { min, k, max, at: (w: number, h: number) => Math.min(max, Math.max(min, Math.min((0.5625 * w) / 100, h / 100) * k)) };
}
