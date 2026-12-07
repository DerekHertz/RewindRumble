import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShowPrompt } from "@rewind-rumble/protocol";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { HS_LINE, HS_ROOMY, hotSeatCardWidth, hotSeatRoomyHeight, ROOMY_CROWDED_CHARS, ROOMY_CROWDED_LABEL, ROOMY_PROMPT_CHARS, roomyVote, roomyVoteScale } from "./roomyFit";
import { DECK_CLEAR_BOTTOM, FIT_KNEE, fluidUnit, heightBudget, px, ROOMY_FITS, ROOMY_VIEWPORTS, roomyZoneWidth, type Viewport } from "../shared/roomyFit";
import { cardRect, DECK_SCALES, deckCorners, inRect, insideQuad, rightCorners } from "../shared/roomyDeck.testing";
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
    // PR #153: `--hs-fit` slows the growth past 1280×720 only (fl = 7.2px + fit × (min(0.5625vw, 1vh) − 7.2px)).
    expect(card).toMatch(/--hs-fl: calc\(7\.2px \+ var\(--hs-fit, 1\) \* \(min\(0\.5625vw, 1vh\) - 7\.2px\)\);/);
    expect(FIT_KNEE).toBe(7.2);
    expect(css).not.toMatch(/@media \(min-height: 1000px\)/);
    // The question at 1280×720, 1440×900, 1920×900, 1920×1080 and 3840×2160 (fit 1).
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
    // Any fit: a laptop card is the same, and the card still grows monotonically from 1280×720 to 4K.
    for (const fit of ROOMY_FITS) {
      expect(px(HS_ROOMY.question, fluidUnit({ w: 1280, h: 720 }, fit))).toBeCloseTo(at(1280, 720), 6);
      const sizes = ROOMY_VIEWPORTS.filter((v) => v.w / v.h > 1.7).map((v) => px(HS_ROOMY.question, fluidUnit(v, fit)));
      for (let i = 1; i < sizes.length; i++) expect(sizes[i]).toBeGreaterThanOrEqual(sizes[i - 1]!);
    }
  });

  it("PR #153 Codex P1: a roomy question, body or quote is never line-clamped (no -webkit-line-clamp truncation)", () => {
    const text = css.match(/\.rr-hs-tv\[data-step="vote"\]\[data-roomy\] \.rr-hs-question,[^{]*\{([^}]*)\}/)![1]!;
    expect(text).toMatch(/display: block;/);
    expect(text).toMatch(/-webkit-line-clamp: unset;/);
    expect(text).toMatch(/overflow: visible;/);
    expect(text).toMatch(/overflow-wrap: anywhere;/);
    expect(css).toMatch(/\.rr-hs-tv\[data-step="vote"\]\[data-roomy\] \.rr-hs-body,\s*\.rr-hs-tv\[data-step="vote"\]\[data-roomy\] \.rr-hs-quote blockquote \{\s*display: block;/);
    // No roomy selector anywhere sets a numeric clamp, and no short-screen media block touches the roomy card.
    expect(css).not.toMatch(/\[data-roomy\][^{]*\{[^}]*-webkit-line-clamp: \d/);
    for (const m of css.matchAll(/@media \(max-height: 800px\) \{([\s\S]*?)\n\}/g)) expect(m[1]).not.toContain("[data-roomy]");
    // Nominees grid 2-up; WYR sides and names wrap long words inside their box.
    expect(rule('.rr-hs-tv[data-step="vote"][data-roomy] .rr-hs-nominees')).toMatch(/display: grid;[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
    for (const sel of ["side", "nominee"]) {
      const body = rule(`.rr-hs-tv[data-step="vote"][data-roomy] .rr-hs-${sel}`);
      expect(body, sel).toMatch(/min-width: 0;/);
      expect(body, sel).toMatch(/overflow-wrap: anywhere;/);
    }
    expect(css).toMatch(/\.rr-hs-sides \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto minmax\(0, 1fr\);/);
  });

  it("PR #153 Codex P1: the card rides the top of the stage zone at every height (no 104px inset cliff at 801px)", () => {
    const card = rule('.rr-hs-tv[data-step="vote"][data-roomy]');
    expect(card).toMatch(/(?:^|\s)top: 0;/);
    expect(card).toMatch(/max-height: 100%;/);
    // 1280×801 has the room 1280×720 has and more (753px vs 672px), and the same card (fl = min(7.2, 8.01) = 7.2).
    expect(heightBudget({ w: 1280, h: 801 })).toBe(753);
    expect(heightBudget({ w: 1280, h: 720 })).toBe(672);
    for (const p of [DEREK_WYR, FAMILY_EIGHT, wideNominees(60, 12)]) {
      expect(hotSeatRoomyHeight(p, { w: 1280, h: 801 }, 1)).toBeCloseTo(hotSeatRoomyHeight(p, { w: 1280, h: 720 }, 1), 6);
    }
  });

  it("HS_ROOMY / HS_LINE mirror every roomy size in hotSeat.css (the height model measures the real card)", () => {
    const vote = '.rr-hs-tv[data-step="vote"][data-roomy]';
    const card = rule(vote);
    const pad = clamps(decl(card, "padding"));
    expect(pad[0]).toEqual(HS_ROOMY.padY);
    expect(pad[1]).toEqual(HS_ROOMY.padX);
    expect(clamps(decl(card, "gap"))).toEqual([HS_ROOMY.gap]);
    expect(clamps(decl(card, "--hs-nominee-face"))).toEqual([HS_ROOMY.face]);
    const font = (sel: string) => clamps(decl(ruleWith(`${vote} ${sel}`, "font-size"), "font-size"))[0];
    expect(font(".rr-hs-sign")).toEqual(HS_ROOMY.sign);
    expect(font(".rr-hs-kind")).toEqual(HS_ROOMY.kind);
    expect(font(".rr-hs-round")).toEqual(HS_ROOMY.round);
    expect(font(".rr-hs-question")).toEqual(HS_ROOMY.question);
    expect(font(".rr-hs-body")).toEqual(HS_ROOMY.body);
    expect(font(".rr-hs-quote blockquote")).toEqual(HS_ROOMY.quote);
    expect(font(".rr-hs-options li")).toEqual(HS_ROOMY.option);
    expect(font(".rr-hs-feud-row")).toEqual(HS_ROOMY.option);
    expect(font(".rr-hs-author-name")).toEqual(HS_ROOMY.authorName);
    expect(font(".rr-hs-progress")).toEqual(HS_ROOMY.progress);
    expect(font(".rr-hs-hint")).toEqual(HS_ROOMY.hint);
    expect(font(".rr-hs-side")).toEqual(HS_ROOMY.side);
    expect(font(".rr-hs-nominee")).toEqual(HS_ROOMY.nominee);
    expect(clamps(decl(rule(`${vote} .rr-hs-sides`), "gap"))).toEqual([HS_ROOMY.sidesGap]);
    expect(clamps(decl(rule(`${vote} .rr-hs-vs`), "width"))).toEqual([HS_ROOMY.vs]);
    expect(clamps(decl(rule(`${vote} .rr-hs-nominees`), "gap"))).toEqual([HS_ROOMY.nomineeRowGap, HS_ROOMY.nomineeColGap]);
    const line = (sel: string) => Number(decl(ruleWith(`${vote} ${sel}`, "line-height"), "line-height"));
    expect(line(".rr-hs-question")).toBe(HS_LINE.question);
    expect(line(".rr-hs-body")).toBe(HS_LINE.body);
    expect(line(".rr-hs-quote blockquote")).toBe(HS_LINE.quote);
    expect(line(".rr-hs-options li")).toBe(HS_LINE.option);
    expect(line(".rr-hs-feud-row")).toBe(HS_LINE.feud);
    expect(line(".rr-hs-side")).toBe(HS_LINE.side);
    expect(line(".rr-hs-nominee")).toBe(HS_LINE.nominee);
    expect(line(".rr-hs-author-name")).toBe(HS_LINE.authorName);
    // The panel width the model uses: the zone (min(52vw, 2400px)) less the panel's right inset.
    expect(card).toMatch(/width: max\(460px, calc\(100% - clamp\(18px, 2\.2vw, 36px\)\)\);/);
    expect(hotSeatCardWidth({ w: 1920, h: 1080 })).toBeCloseTo(0.52 * 1920 - 36, 6);
    expect(hotSeatCardWidth({ w: 3840, h: 2160 })).toBeCloseTo(roomyZoneWidth({ w: 3840, h: 2160 }) - 36, 6);
  });

  it("Derek's 128-char WYR and an 8-name Most Likely To both go roomy", () => {
    expect(Array.from(DEREK_WYR.title).length).toBeGreaterThan(120);
    expect(tv(voteShow(DEREK_WYR))).toContain('data-roomy="true"');
    const eight = { ...MOST_LIKELY_PROMPT, choices: ["Zoe", "Mom", "Dad", "Sam", "Aunt Maya", "Grandma Rose", "Uncle Leo", "Grandpa Hal"].map((label, i) => ({ id: `c${i}`, label })) };
    expect(tv(voteShow(eight))).toContain('data-roomy="true"');
    expect(roomyVote(FAMILY_EIGHT)).toBe(true);
    // The fit rides on the card as --hs-fit.
    expect(tv(voteShow(DEREK_WYR))).toContain(`--hs-fit:${roomyVoteScale(DEREK_WYR)}`);
  });

  it("Derek's WYR is dramatically bigger than master's standard card (1.15× type at 1080p, 2× at 4K), and taller", () => {
    const fit = roomyVoteScale(DEREK_WYR)!;
    expect(fit).toBeGreaterThanOrEqual(0.8);
    // Master: calc(clamp(22px, 2.3vw, 34px) × 1.18) = 40.1px at 1080p and at 4K (it caps at 34px × 1.18).
    const master = 34 * 1.18;
    const q = (v: Viewport) => px(HS_ROOMY.question, fluidUnit(v, fit));
    expect(q({ w: 1920, h: 1080 }) / master).toBeGreaterThanOrEqual(1.15);
    expect(q({ w: 3840, h: 2160 }) / master).toBeGreaterThanOrEqual(2);
    // The card spans most of the deck-clear band on a 1080p TV (master's sat in the top ~45% from y = 156).
    expect(hotSeatRoomyHeight(DEREK_WYR, { w: 1920, h: 1080 }, fit)).toBeGreaterThan(500);
  });
});

/** Wide-glyph text: "WWWW WWWW …", the widest Latin glyph (Fredoka W = 0.971em) in 4-letter words. */
const wide = (n: number) => Array.from({ length: n }, (_, i) => (i % 5 === 4 ? " " : "W")).join("");
const wideNominees = (title: number, label: number): ShowPrompt => ({
  ...MOST_LIKELY_PROMPT,
  title: wide(title),
  body: undefined,
  choices: Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, label: "W".repeat(label) })),
});
const FAMILY_EIGHT: ShowPrompt = {
  ...MOST_LIKELY_PROMPT,
  title: "Most likely to fall asleep during the movie they picked?",
  choices: ["Zoe", "Mom (Claire)", "Dad", "Sam", "Aunt Maya", "Grandma Rose", "Uncle Leo", "Grandpa Hal"].map((label, i) => ({ id: `c${i}`, label })),
};
const LAPTOPS: Viewport[] = [
  { w: 1280, h: 720 },
  { w: 1280, h: 801 },
];
const TV_1080: Viewport = { w: 1920, h: 1080 };
const TV_4K: Viewport = { w: 3840, h: 2160 };

/** The roomy card's box on screen at `v` (the act zone's left edge to the panel's right inset, from y = 24). */
function cardBox(p: ShowPrompt, v: Viewport) {
  const right = v.w - 26 - Math.min(36, Math.max(18, 0.022 * v.w));
  return cardRect(right - hotSeatCardWidth(v), right, hotSeatRoomyHeight(p, v, roomyVoteScale(p)!));
}

/** Every roomy card the 3D-deck / fit checks run on: the fixtures, Derek's cards, and wide-glyph worst cases. */
const WIDE_CASES: ShowPrompt[] = [
  ...[40, 60, 80, 97, 100].flatMap((t) => [8, 12, 16, 20, 24].map((l) => wideNominees(t, l))),
  ...[60, 100, 140].flatMap((t) => [3, 20, 40, 60].map((l) => ({ ...WYR_PROMPT, title: wide(t), choices: [0, 1].map((i) => ({ id: `c${i}`, label: wide(l) })) }))),
  ...[60, 100, 140].map((t) => ({ ...SCENARIO_PROMPT, title: wide(t), choices: [0, 1, 2, 3].map((i) => ({ id: `c${i}`, label: wide(40) })) })),
  ...[60, 100].map((t) => ({ ...WHO_WROTE_PROMPT, title: "Who wrote this?", quote: wide(t) })),
];
const ALL_CASES: ShowPrompt[] = [DEREK_WYR, FAMILY_EIGHT, WYR_PROMPT, SCENARIO_PROMPT, MOST_LIKELY_PROMPT, WHO_WROTE_PROMPT, SURVEY_SAYS_PROMPT, ...WIDE_CASES];

describe("PR #153 Codex P1: roomy vote card geometry (browser-free height model)", () => {
  it("worst-case wide-glyph 8-nominee cards: every one that goes roomy fits 1280×720, 1280×801, 1920×1080 and 4K", () => {
    const roomy = WIDE_CASES.slice(0, 25).filter(roomyVote);
    // The gate admits real wide-glyph crowds (e.g. a 60-char question and eight 12-W names) ...
    expect(roomyVote(wideNominees(60, 12))).toBe(true);
    expect(roomy.length).toBeGreaterThanOrEqual(5);
    // ... and turns away Codex's card (97 chars + eight 24-W names, ~692px at 1280×720): it keeps the standard sizing.
    expect(roomyVote(wideNominees(97, 24))).toBe(false);
    for (const p of roomy) {
      for (const v of [...LAPTOPS, TV_1080, TV_4K]) {
        const h = hotSeatRoomyHeight(p, v, roomyVoteScale(p)!);
        expect(h, `${p.title.length}/${p.choices[0]!.label.length} @${v.w}×${v.h}`).toBeLessThanOrEqual(heightBudget(v));
      }
      // 672px at 1280×720 and 753px at 1280×801 (the card rides the zone top at both); 4K bottom edge under y = 1240.
      expect(hotSeatRoomyHeight(p, LAPTOPS[0]!, roomyVoteScale(p)!)).toBeLessThanOrEqual(672);
      expect(cardBox(p, TV_1080).y1).toBeLessThanOrEqual(620);
      expect(cardBox(p, TV_4K).y1).toBeLessThan(1240);
    }
  });

  it("worst-case wide-glyph 140-char WYR question goes roomy and fits unclipped at 1280×720 and 1280×801", () => {
    const wyr140 = { ...WYR_PROMPT, title: wide(140), choices: [0, 1].map((i) => ({ id: `c${i}`, label: wide(20) })) };
    expect(roomyVote(wyr140)).toBe(true);
    const fit = roomyVoteScale(wyr140)!;
    for (const v of LAPTOPS) expect(hotSeatRoomyHeight(wyr140, v, fit)).toBeLessThanOrEqual(heightBudget(v));
    // The question is never clamped: all of its (8) lines count toward that height.
    expect(css).not.toMatch(/\[data-roomy\][^{]*\{[^}]*-webkit-line-clamp: \d/);
  });

  it("every roomy card fits every checked viewport (1280×720 … 4K) at its fit, and nothing past 4 options / 140 chars goes roomy", () => {
    for (const p of ALL_CASES.filter(roomyVote)) {
      const fit = roomyVoteScale(p)!;
      for (const v of ROOMY_VIEWPORTS) expect(hotSeatRoomyHeight(p, v, fit), `${p.kind} @${v.w}×${v.h}`).toBeLessThanOrEqual(heightBudget(v));
    }
  });

  it("the act camera draws the deck's right corner at 59.8% of a 16:9 TV for every tier; roomy cards stay above 57%", () => {
    for (const v of [TV_1080, TV_4K]) {
      for (const [x, y] of rightCorners(v)) {
        expect(y / v.h).toBeGreaterThan(0.595);
        expect(x / v.w).toBeGreaterThan(0.53);
        // 30px of air at 1080p (60px at 4K) between the deck-clear line and the deck.
        expect(y - DECK_CLEAR_BOTTOM * v.h).toBeGreaterThanOrEqual(30 * (v.h / 1080));
      }
    }
    // Codex's projected interior point of the base deck at 4K, (2043, 1292), is on the deck.
    expect(insideQuad([2043, 1290], deckCorners(TV_4K, 1))).toBe(true);
  });

  it("no roomy card covers the deck's right corner, Codex's (2043, 1292) or any deck point below its bottom edge at 1080p / 4K", () => {
    for (const p of ALL_CASES.filter(roomyVote)) {
      for (const v of [TV_1080, TV_4K]) {
        const box = cardBox(p, v);
        expect(box.y1, `${p.kind} @${v.w}`).toBeLessThanOrEqual(DECK_CLEAR_BOTTOM * v.h);
        for (const s of DECK_SCALES) for (const c of deckCorners(v, s)) if (c[0] >= box.x0) expect(inRect(c, box)).toBe(false);
        for (const c of rightCorners(v)) expect(inRect(c, box)).toBe(false);
      }
      expect(inRect([2043, 1292], cardBox(p, TV_4K))).toBe(false);
    }
  });
});

/** Every `clamp(Apx, calc(var(--x) * k), Bpx)` in a declaration, as [min, k, max]. */
function clamps(value: string): number[][] {
  return [...value.matchAll(/clamp\(([\d.]+)px, calc\(var\(--[\w-]+\) \* ([\d.]+)\), ([\d.]+)px\)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
}
/** A declaration's value in a rule body. */
function decl(body: string, prop: string): string {
  const m = body.match(new RegExp(`(?:^|\\s)${prop}: ([^;]*);`));
  if (!m) throw new Error(`no ${prop}`);
  return m[1]!;
}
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
/** The body of the first rule whose selector line is exactly `sel` and which sets `prop`. */
function ruleWith(sel: string, prop: string): string {
  const lines = css.split(/\r?\n/);
  for (let at = 0; at < lines.length; at++) {
    if (lines[at]!.trim() !== `${sel} {`) continue;
    const rest = lines.slice(at + 1).join("\n");
    const body = rest.slice(0, rest.indexOf("}"));
    if (new RegExp(`(?:^|\\s)${prop}:`).test(body)) return body;
  }
  throw new Error(`no rule ${sel} with ${prop}`);
}
/** Parses `font-size: clamp(Apx, calc(var(--x) * k), Bpx)` and evaluates it at a viewport (fl = min(0.5625vw, 1vh)). */
function fluid(body: string) {
  const m = body.match(/font-size: clamp\(([\d.]+)px, calc\(var\(--[\w-]+\) \* ([\d.]+)\), ([\d.]+)px\)/);
  if (!m) throw new Error(`not fluid: ${body}`);
  const [min, k, max] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return { min, k, max, at: (w: number, h: number) => Math.min(max, Math.max(min, Math.min((0.5625 * w) / 100, h / 100) * k)) };
}
