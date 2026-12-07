import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShowPrompt } from "@rewind-rumble/protocol";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { HS_CHROME, HS_LINE, HS_MAX_VOTERS, HS_ROOMY, HS_WORST_ROUND, HS_WORST_VOTERS, hotSeatCardWidth, hotSeatChromeFits, hotSeatFooter, hotSeatInner, hotSeatMarquee, hotSeatMorePill, hotSeatPipsWidth, hotSeatRoomyHeight, hotSeatWholeWords, ROOMY_CROWDED_CHARS, ROOMY_CROWDED_LABEL, ROOMY_PROMPT_CHARS, roomyVote, roomyVoteScale } from "./roomyFit";
import { chromeUnit, CHROME_TV_FIT, DECK_CLEAR_LEFT, FIT_KNEE, fitAt, fluidUnit, heightBudget, isTv, px, ROOMY_FITS, ROOMY_VIEWPORTS, roomyZoneWidth, textWidth, TV_FITS, type Fluid, type RoomyScale, type Viewport } from "../shared/roomyFit";
import { allDeckPieces, cardRect, deckCorners, deckMaxX, inRect, insideQuad, interiorPoints, polygonHitsRect, rightCorners } from "../shared/roomyDeck.testing";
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
    // `words(n)`: n characters of short real-looking words ("abcde abcde …"); a gate test, not a fit test.
    const words = (n: number) => Array.from({ length: n }, (_, i) => (i % 6 === 5 ? " " : "abcde"[i % 6])).join("");
    const long = words(ROOMY_PROMPT_CHARS - 10);
    expect(roomyVote({ ...SCENARIO_PROMPT, title: words(ROOMY_PROMPT_CHARS + 1) })).toBe(false);
    expect(roomyVote({ ...SCENARIO_PROMPT, title: "Q?", body: long, quote: undefined })).toBe(true);
    expect(roomyVote({ ...WHO_WROTE_PROMPT, title: "Who wrote this?", quote: long })).toBe(false);
    const opt = (n: number, label = "Short option") => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label }));
    expect(roomyVote({ ...SCENARIO_PROMPT, choices: opt(5) })).toBe(false);
    expect(roomyVote({ ...SCENARIO_PROMPT, choices: opt(4, words(41)) })).toBe(false);
    expect(roomyVote({ ...SCENARIO_PROMPT, choices: [] })).toBe(false);
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, choices: opt(8, "Grandpa Hal") })).toBe(true);
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, choices: opt(9, "Grandpa Hal") })).toBe(false);
    // Codex P1: 5–8 nominees take 4 rows of two-column chips, so a crowded card keeps a shorter question and names.
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, title: words(ROOMY_CROWDED_CHARS), body: undefined, choices: opt(8, words(ROOMY_CROWDED_LABEL)) })).toBe(true);
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, title: words(ROOMY_CROWDED_CHARS + 1), body: undefined, choices: opt(8, "Grandpa Hal") })).toBe(false);
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, choices: opt(5, words(ROOMY_CROWDED_LABEL + 1)) })).toBe(false);
    // ≤4 nominees (2 rows) keep the full 140-char / 40-char budget.
    expect(roomyVote({ ...MOST_LIKELY_PROMPT, title: words(ROOMY_PROMPT_CHARS), body: undefined, choices: opt(4, words(40)) })).toBe(true);
    // WYR's two sides may run longer (they get half the card each), but not without limit.
    expect(roomyVote({ ...WYR_PROMPT, choices: opt(2, words(60)) })).toBe(true);
    expect(roomyVote({ ...WYR_PROMPT, choices: opt(2, words(61)) })).toBe(false);
    // Code points, not UTF-16 units: an emoji-heavy option counts each emoji once. (No write-ins: with the hint the
    // footer wraps to a second line at 1080p and this tall four-option card keeps the standard sizing.)
    expect(roomyVote({ ...SCENARIO_PROMPT, allowText: false, choices: opt(4, "🔥🔥🔥 ".repeat(10)) })).toBe(true);
    // PR #153: a word too wide to sit whole on the card at any scale keeps the standard sizing (no mid-word break).
    expect(roomyVote({ ...SCENARIO_PROMPT, choices: opt(4, "y".repeat(40)) })).toBe(false);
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
    // Any fit: a laptop card is the same, and the card still grows monotonically from 1280×720 to 1366×768; on a TV
    // (`isTv`) it grows with the screen at its TV fit, past every laptop size.
    for (const fit of ROOMY_FITS) {
      expect(px(HS_ROOMY.question, fluidUnit({ w: 1280, h: 720 }, fit))).toBeCloseTo(at(1280, 720), 6);
      const sizes = ROOMY_VIEWPORTS.filter((v) => v.w / v.h > 1.7 && !isTv(v)).map((v) => px(HS_ROOMY.question, fluidUnit(v, fit)));
      for (let i = 1; i < sizes.length; i++) expect(sizes[i]).toBeGreaterThanOrEqual(sizes[i - 1]!);
    }
    for (const tvFit of TV_FITS) {
      const tvSizes = ROOMY_VIEWPORTS.filter(isTv).map((v) => px(HS_ROOMY.question, fluidUnit(v, tvFit)));
      expect(Math.min(...tvSizes)).toBeGreaterThan(at(1600, 900));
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
    // The panel width the model uses: the zone (min(52vw, 2400px); on a TV the sky column, 40vw − 26px) less the
    // panel's right inset.
    expect(card).toMatch(/width: max\(460px, calc\(100% - clamp\(18px, 2\.2vw, 36px\)\)\);/);
    expect(hotSeatCardWidth({ w: 1440, h: 900 })).toBeCloseTo(0.52 * 1440 - 31.68, 6);
    expect(hotSeatCardWidth({ w: 1920, h: 1080 })).toBeCloseTo((1 - DECK_CLEAR_LEFT) * 1920 - 26 - 36, 6);
    expect(hotSeatCardWidth({ w: 3840, h: 2160 })).toBeCloseTo(roomyZoneWidth({ w: 3840, h: 2160 }) - 36, 6);
    // The TV block sizes the card from its TV fit.
    const tvAt = css.indexOf("@media (min-width: 1900px) and (min-aspect-ratio: 16/9) {");
    expect(css.slice(tvAt, css.indexOf("\n}", tvAt))).toMatch(/\.rr-hs-tv\[data-step="vote"\]\[data-roomy\] \{\s*--hs-fl: calc\(var\(--hs-tv-fit, 1\.05\) \* min\(0\.5625vw, 1vh\)\);/);
    // Caps sit past a 4K TV at the largest TV fit (2).
    for (const f of Object.values(HS_ROOMY)) expect(f[2]).toBeGreaterThanOrEqual(f[1] * 21.6 * 2 - 1);
  });

  it("Derek's 128-char WYR and an 8-name Most Likely To both go roomy", () => {
    expect(Array.from(DEREK_WYR.title).length).toBeGreaterThan(120);
    expect(tv(voteShow(DEREK_WYR))).toContain('data-roomy="true"');
    const eight = { ...MOST_LIKELY_PROMPT, choices: ["Zoe", "Mom", "Dad", "Sam", "Aunt Maya", "Grandma Rose", "Uncle Leo", "Grandpa Hal"].map((label, i) => ({ id: `c${i}`, label })) };
    expect(tv(voteShow(eight))).toContain('data-roomy="true"');
    expect(roomyVote(FAMILY_EIGHT)).toBe(true);
    // The fits ride on the card as --hs-fit (laptops) and --hs-tv-fit (TVs).
    const scale = roomyVoteScale(DEREK_WYR)!;
    expect(tv(voteShow(DEREK_WYR))).toContain(`--hs-fit:${scale.fit};--hs-tv-fit:${scale.tv}`);
  });

  it("Derek's WYR and the 8-name family card are strictly bigger than the standard card at 1080p and 4K, and fill the sky", () => {
    // Standard (master) card at 1080p: question 34px × 1.18 = 40.1px, WYR side 23px × 1.18 = 27.1px, nominee 20px × 1.18 = 23.6px (the same at 4K: it caps).
    for (const [p, min1080] of [
      [DEREK_WYR, 1.3],
      [FAMILY_EIGHT, 1.5],
    ] as const) {
      const scale = roomyVoteScale(p)!;
      const at = (f: Fluid, v: Viewport) => roomyPx(f, scale, v);
      expect(at(HS_ROOMY.question, TV_1080) / standard(".rr-hs-question", TV_1080), p.kind).toBeGreaterThanOrEqual(min1080);
      expect(at(HS_ROOMY.question, TV_4K) / standard(".rr-hs-question", TV_4K), p.kind).toBeGreaterThanOrEqual(2.5);
      const board = p.kind === "wyr" ? ([HS_ROOMY.side, ".rr-hs-side"] as const) : ([HS_ROOMY.nominee, ".rr-hs-nominee"] as const);
      expect(at(board[0], TV_1080) / standard(board[1], TV_1080), p.kind).toBeGreaterThanOrEqual(1.25);
      expect(at(board[0], TV_4K) / standard(board[1], TV_4K), p.kind).toBeGreaterThanOrEqual(2.5);
      // The card fills most of the sky column's height on a 1080p TV (master's sat in the top ~45%).
      expect(hotSeatRoomyHeight(p, TV_1080, scale.tv) / heightBudget(TV_1080), p.kind).toBeGreaterThan(0.8);
    }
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
  return cardRect(right - hotSeatCardWidth(v), right, hotSeatRoomyHeight(p, v, fitAt(roomyVoteScale(p)!, v)));
}

/** Every roomy card the 3D-deck / fit checks run on: the fixtures, Derek's cards, and wide-glyph worst cases. */
const WIDE_CASES: ShowPrompt[] = [
  ...[40, 60, 80, 97, 100].flatMap((t) => [8, 12, 16, 20, 24].map((l) => wideNominees(t, l))),
  ...[60, 100, 140].flatMap((t) => [3, 20, 40, 60].map((l) => ({ ...WYR_PROMPT, title: wide(t), choices: [0, 1].map((i) => ({ id: `c${i}`, label: wide(l) })) }))),
  ...[60, 100, 140].map((t) => ({ ...SCENARIO_PROMPT, title: wide(t), choices: [0, 1, 2, 3].map((i) => ({ id: `c${i}`, label: wide(40) })) })),
  ...[60, 100].map((t) => ({ ...WHO_WROTE_PROMPT, title: "Who wrote this?", quote: wide(t) })),
];
const ALL_CASES: ShowPrompt[] = [DEREK_WYR, FAMILY_EIGHT, WYR_PROMPT, SCENARIO_PROMPT, MOST_LIKELY_PROMPT, WHO_WROTE_PROMPT, SURVEY_SAYS_PROMPT, ...WIDE_CASES];

/** The standard (non-roomy) vote card's size at `v`: `calc(clamp(Apx, Bvw, Cpx) * var(--tv-type-scale))` or `calc(Apx * ...)`. */
function standard(sel: string, v: Viewport): number {
  const value = decl(ruleWith(sel, "font-size"), "font-size");
  const scale = v.h <= 800 ? 1.1 : 1.18;
  const m = value.match(/^calc\(clamp\(([\d.]+)px, ([\d.]+)vw, ([\d.]+)px\) \* var\(--tv-type-scale, 1\)\)$/);
  if (m) return Math.min(Number(m[3]), Math.max(Number(m[1]), (Number(m[2]) * v.w) / 100)) * scale;
  const f = value.match(/^calc\(([\d.]+)px \* var\(--tv-type-scale, 1\)\)$/);
  if (f) return Number(f[1]) * scale;
  throw new Error(`not a standard size: ${sel} ${value}`);
}
const roomyPx = (f: Fluid, scale: RoomyScale, v: Viewport) => px(f, fluidUnit(v, fitAt(scale, v)));
/** The marquee and footer sizes grow with the chrome unit (the TV fit capped at `CHROME_TV_FIT`). */
const CHROME_SIZES: readonly Fluid[] = HS_CHROME.map((k) => HS_ROOMY[k]);
const typePx = (f: Fluid, scale: RoomyScale, v: Viewport) => (CHROME_SIZES.includes(f) ? px(f, chromeUnit(v, fitAt(scale, v))) : roomyPx(f, scale, v));
/** Every roomy type size beside the standard card's. */
const TYPE: readonly (readonly [Fluid, string])[] = [
  [HS_ROOMY.sign, ".rr-hs-sign"],
  [HS_ROOMY.kind, ".rr-hs-kind"],
  [HS_ROOMY.round, ".rr-hs-round"],
  [HS_ROOMY.question, ".rr-hs-question"],
  [HS_ROOMY.body, ".rr-hs-body"],
  [HS_ROOMY.option, ".rr-hs-options li"],
  [HS_ROOMY.side, ".rr-hs-side"],
  [HS_ROOMY.nominee, ".rr-hs-nominee"],
  [HS_ROOMY.progress, ".rr-hs-progress"],
  [HS_ROOMY.hint, ".rr-hs-hint"],
];
const V720: Viewport = { w: 1280, h: 720 };

describe("PR #153: roomy vote card geometry (browser-free height model)", () => {
  it("HARD INVARIANT: no roomy type size is ever smaller than the standard card's at 1280×720, 1920×1080 or 4K", () => {
    const roomy = ALL_CASES.filter(roomyVote);
    expect(roomy.length).toBeGreaterThanOrEqual(10);
    for (const p of roomy) {
      const scale = roomyVoteScale(p)!;
      for (const v of [V720, TV_1080, TV_4K]) {
        for (const [f, sel] of TYPE) {
          const ratio = typePx(f, scale, v) / standard(sel, v);
          expect(ratio, `${sel} ${p.kind} @${v.w}×${v.h}`).toBeGreaterThanOrEqual(1);
          if (isTv(v)) expect(ratio, `${sel} @${v.w}`).toBeGreaterThan(1);
        }
      }
    }
  });

  it("the 8-name family card and every qualifying wide-glyph 8-nominee card fit 1280×720, 1280×801, 1080p and 4K unclipped, whole-word", () => {
    expect(roomyVote(FAMILY_EIGHT)).toBe(true);
    const roomy = [FAMILY_EIGHT, ...WIDE_CASES.slice(0, 25).filter(roomyVote)];
    // Codex's card (97 chars + eight 24-W names, ~692px at 1280×720) keeps the standard sizing.
    expect(roomyVote(wideNominees(97, 24))).toBe(false);
    for (const p of roomy) {
      const scale = roomyVoteScale(p)!;
      for (const v of [...LAPTOPS, TV_1080, TV_4K]) {
        expect(hotSeatRoomyHeight(p, v, fitAt(scale, v)), `${p.title.length}/${p.choices[0]!.label.length} @${v.w}×${v.h}`).toBeLessThanOrEqual(heightBudget(v));
        expect(hotSeatWholeWords(p, v, fitAt(scale, v))).toBe(true);
      }
      expect(hotSeatRoomyHeight(p, LAPTOPS[0]!, scale.fit)).toBeLessThanOrEqual(672);
      expect(hotSeatRoomyHeight(p, LAPTOPS[1]!, scale.fit)).toBeLessThanOrEqual(753);
    }
  });

  it("a 140-char WYR goes roomy and fits unclipped (never line-clamped) everywhere; a wide-glyph one fits or keeps the standard card", () => {
    const real140 = {
      ...WYR_PROMPT,
      title: "Would you rather sing every word you say for a whole week OR only talk in whispers at every single family dinner and holiday for a year?",
      choices: [
        { id: "c0", label: "Sing every word for a week" },
        { id: "c1", label: "Whisper at every dinner" },
      ],
    };
    expect(Array.from(real140.title).length).toBeLessThanOrEqual(ROOMY_PROMPT_CHARS);
    expect(Array.from(real140.title).length).toBeGreaterThan(130);
    const wyr140 = { ...WYR_PROMPT, title: wide(140), choices: [0, 1].map((i) => ({ id: `c${i}`, label: wide(20) })) };
    expect(roomyVote(real140)).toBe(true);
    for (const p of [real140, wyr140].filter(roomyVote)) {
      const scale = roomyVoteScale(p)!;
      for (const v of LAPTOPS) expect(hotSeatRoomyHeight(p, v, scale.fit)).toBeLessThanOrEqual(heightBudget(v));
      for (const v of ROOMY_VIEWPORTS) {
        expect(hotSeatRoomyHeight(p, v, fitAt(scale, v))).toBeLessThanOrEqual(heightBudget(v));
        expect(hotSeatWholeWords(p, v, fitAt(scale, v))).toBe(true);
      }
    }
    // The question is never clamped: all of its lines count toward that height.
    expect(css).not.toMatch(/\[data-roomy\][^{]*\{[^}]*-webkit-line-clamp: \d/);
  });

  it("every roomy card fits every checked viewport (1280×720 … 4K) at its fit with whole words, and nothing past 4 options / 140 chars goes roomy", () => {
    for (const p of ALL_CASES.filter(roomyVote)) {
      const scale = roomyVoteScale(p)!;
      for (const v of ROOMY_VIEWPORTS) {
        expect(hotSeatRoomyHeight(p, v, fitAt(scale, v)), `${p.kind} @${v.w}×${v.h}`).toBeLessThanOrEqual(heightBudget(v));
        expect(hotSeatWholeWords(p, v, fitAt(scale, v)), `${p.kind} @${v.w}×${v.h}`).toBe(true);
      }
    }
  });

  it("the act camera draws the island left of 59.3% of a 16:9 TV at every tier; the roomy column starts at 60%", () => {
    for (const v of [TV_1080, TV_4K, { w: 2560, h: 1440 }, { w: 3072, h: 1728 }, { w: 1920, h: 900 }]) {
      expect(isTv(v)).toBe(true);
      for (const [x, y] of rightCorners(v)) {
        expect(x / v.w).toBeLessThan(0.58);
        expect(y / v.h).toBeGreaterThan(0.58);
      }
      expect(deckMaxX(v) / v.w, `${v.w}×${v.h}`).toBeLessThan(0.594);
      const right = v.w - 26 - Math.min(36, Math.max(18, 0.022 * v.w));
      expect((right - hotSeatCardWidth(v)) / v.w).toBeCloseTo(DECK_CLEAR_LEFT, 6);
    }
    // Codex's projected interior point of the base deck at 4K, (2043, 1292), is on the deck.
    expect(insideQuad([2043, 1290], deckCorners(TV_4K, 1))).toBe(true);
  });

  it("no roomy card overlaps the deck at 1080p / 4K: deck polygon vs card rect, every corner and interior point", () => {
    for (const p of ALL_CASES.filter(roomyVote)) {
      for (const v of [TV_1080, TV_4K]) {
        const box = cardBox(p, v);
        for (const piece of allDeckPieces(v)) {
          expect(polygonHitsRect(piece, box), `${p.kind} @${v.w}`).toBe(false);
          for (const pt of interiorPoints(piece)) expect(inRect(pt, box)).toBe(false);
        }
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

/** A marquee / footer row never clips: every box (each nonwrapping) and every wrapped line sits inside `inner`. */
function expectInside(row: { item: number; widest: number }, inner: number, what: string) {
  expect(row.item, what).toBeLessThanOrEqual(inner);
  expect(row.widest, what).toBeLessThanOrEqual(inner);
}

describe("PR #153 Codex P1: roomy Hot Seat chrome never clips horizontally", () => {
  /** Codex's marquee case: a very short WYR whose card qualifies at a 1.9–2 TV fit. */
  const SHORT_WYR: ShowPrompt = { ...WYR_PROMPT, title: "Cats or dogs?", choices: [{ id: "c0", label: "Cats" }, { id: "c1", label: "Dogs" }] };
  /** Codex's footer case: a very short Wild Scenario with write-ins on. */
  const SHORT_SCENARIO: ShowPrompt = { ...SCENARIO_PROMPT, title: "Zombies attack. You:", choices: ["Run", "Hide", "Fight", "Join them"].map((label, i) => ({ id: `c${i}`, label })), allowText: true };

  it("the marquee and footer type grow with --hs-chrome-fl (the TV fit capped at CHROME_TV_FIT) and wrap rather than clip", () => {
    const card = rule('.rr-hs-tv[data-step="vote"][data-roomy]');
    expect(decl(card, "--hs-chrome-fl")).toBe("var(--hs-fl)");
    const tvAt = css.indexOf("@media (min-width: 1900px) and (min-aspect-ratio: 16/9) {");
    expect(css.slice(tvAt, css.indexOf("\n}", tvAt))).toContain(`--hs-chrome-fl: calc(min(var(--hs-tv-fit, 1.05), ${CHROME_TV_FIT}) * min(0.5625vw, 1vh));`);
    for (const sel of HS_CHROME) expect(decl(ruleWith(`.rr-hs-tv[data-step="vote"][data-roomy] .rr-hs-${sel}`, "font-size"), "font-size"), sel).toContain("var(--hs-chrome-fl)");
    expect(css).toMatch(/\.rr-hs-tv\[data-step="vote"\]\[data-roomy\] \.rr-hs-marquee,\s*\.rr-hs-tv\[data-step="vote"\]\[data-roomy\] \.rr-hs-foot \{\s*flex-wrap: wrap;/);
    // At a 2 TV fit the chrome is the size it is at 1.35; the question keeps growing.
    for (const v of [TV_1080, TV_4K]) {
      expect(px(HS_ROOMY.round, chromeUnit(v, 2))).toBeCloseTo(px(HS_ROOMY.round, fluidUnit(v, CHROME_TV_FIT)), 6);
      expect(px(HS_ROOMY.question, fluidUnit(v, 2))).toBeGreaterThan(px(HS_ROOMY.question, fluidUnit(v, CHROME_TV_FIT)));
    }
    // The model's round counter and mode pill are the widest the show draws ("10 / 11", "Would You Rather").
    expect(textWidth(HS_WORST_ROUND, 10)).toBeGreaterThanOrEqual(textWidth("10 / 11", 10));
    expect(textWidth(HS_WORST_ROUND, 10)).toBeGreaterThanOrEqual(textWidth("15 / 15", 10)); // MAX_HOT_SEAT_ROUNDS
    expect(HS_MAX_VOTERS).toBeGreaterThanOrEqual(12);
  });

  it("Codex case 1: a short Would You Rather (two short choices) at 1080p and 4K: the marquee sits inside the card at its fit and at 1.9 / 2", () => {
    const scale = roomyVoteScale(SHORT_WYR)!;
    expect(scale.tv).toBeGreaterThanOrEqual(1.5); // still a big-type card
    for (const v of [TV_1080, TV_4K]) {
      for (const fit of [scale.tv, 1.9, 2]) {
        const inner = hotSeatInner(v, fit);
        expectInside(hotSeatMarquee(SHORT_WYR, v, fit), inner, `marquee @${v.w} fit ${fit}`);
        expectInside(hotSeatFooter(SHORT_WYR, v, fit), inner, `footer @${v.w} fit ${fit}`);
        expect(hotSeatChromeFits(SHORT_WYR, v, fit)).toBe(true);
      }
      expect(hotSeatRoomyHeight(SHORT_WYR, v, scale.tv)).toBeLessThanOrEqual(heightBudget(v));
    }
    // Codex's clip: uncapped at 1.9, "HOT SEAT" + "Would You Rather" + "10 / 11" on one nonwrapping row overran the
    // 1080p card; capped, each box is under half its width.
    const inner = hotSeatInner(TV_1080, 1.9);
    const row = (unit: number) => {
      const sign = px(HS_ROOMY.sign, unit);
      return [textWidth("HOT SEAT", sign) + 0.08 * sign * 8 + 39, textWidth("Would You Rather", px(HS_ROOMY.kind, unit)) + 28, textWidth("10 / 11", px(HS_ROOMY.round, unit))];
    };
    const sum = (ws: number[]) => ws.reduce((a, w) => a + w, 0) + 2 * 10;
    expect(sum(row(fluidUnit(TV_1080, 1.9)))).toBeGreaterThan(inner);
    for (const w of row(chromeUnit(TV_1080, 1.9))) expect(w).toBeLessThan(inner / 1.5);
  });

  it("Codex case 2: a short Wild Scenario with write-ins and 8 / 12 or 12 / 12 votes at 1080p and 4K: the footer fits the card's width and the card its height", () => {
    const scale = roomyVoteScale(SHORT_SCENARIO);
    expect(scale).not.toBeNull();
    for (const v of [TV_1080, TV_4K]) {
      for (const voters of [8, 12]) {
        for (const fit of [scale!.tv, 1.9, 2]) expectInside(hotSeatFooter(SHORT_SCENARIO, v, fit, voters), hotSeatInner(v, fit), `${voters} votes @${v.w} fit ${fit}`);
        // The card's height counts the footer's wrapped lines (the model takes the widest: 12 pips).
        expect(hotSeatFooter(SHORT_SCENARIO, v, scale!.tv, voters).height).toBeLessThanOrEqual(hotSeatFooter(SHORT_SCENARIO, v, scale!.tv).height);
      }
      expect(hotSeatRoomyHeight(SHORT_SCENARIO, v, scale!.tv)).toBeLessThanOrEqual(heightBudget(v));
    }
    // The hint wraps to its own line at 1080p (the old single-row footer needed ~734px in 586px), and that line counts.
    const foot = hotSeatFooter(SHORT_SCENARIO, TV_1080, 2);
    expect(foot.lines.length).toBeGreaterThan(1);
    expect(foot.height).toBeGreaterThan(hotSeatFooter({ ...SHORT_SCENARIO, allowText: false }, TV_1080, 2).height);
  });

  it("Codex P2: a 28-voter room shows 12 pips and a +16 pill; 12 pips + '+88' fit the card at 1080p and 4K", () => {
    const seats = Array.from({ length: 28 }, (_, i) => `v-${i}`);
    const html = tv(voteShow(SHORT_SCENARIO, seats));
    expect(html).toContain('data-roomy="true"');
    const pips = html.match(/<ul class="rr-hs-pips"[^>]*>([\s\S]*?)<\/ul>/)![1];
    expect(pips.match(/<li>/g)).toHaveLength(HS_MAX_VOTERS);
    expect(pips).toMatch(/data-testid="hotseat-pips-more"[^>]*>\+16</);
    expect(css).toMatch(/\.rr-hs-pips li\.rr-hs-pips-more \{[^}]*min-width: 34px;[^}]*margin-left: 4px;[^}]*padding: 0 8px;[^}]*border: 3px solid[^}]*font-size: 16px;/);
    // 12 pips + "+88" is the widest row the footer can draw, and the model's default.
    expect(hotSeatPipsWidth(28)).toBeLessThan(hotSeatPipsWidth(HS_WORST_VOTERS));
    expect(hotSeatPipsWidth(HS_WORST_VOTERS)).toBe(8 + 12 * 26 + 4 + hotSeatMorePill(88));
    const scale = roomyVoteScale(SHORT_SCENARIO)!;
    for (const v of [TV_1080, TV_4K]) {
      for (const fit of [scale.tv, 1.9, 2]) {
        const inner = hotSeatInner(v, fit);
        expect(hotSeatPipsWidth(HS_WORST_VOTERS), `@${v.w} fit ${fit}`).toBeLessThanOrEqual(inner);
        for (const voters of [28, HS_WORST_VOTERS]) expectInside(hotSeatFooter(SHORT_SCENARIO, v, fit, voters), inner, `${voters} votes @${v.w} fit ${fit}`);
      }
      expect(hotSeatRoomyHeight(SHORT_SCENARIO, v, scale.tv)).toBeLessThanOrEqual(heightBudget(v));
    }
  });

  it("every roomy card's marquee and footer fit every checked viewport at its fit (and at a 2 TV fit, width-wise)", () => {
    for (const p of [SHORT_WYR, SHORT_SCENARIO, ...ALL_CASES].filter(roomyVote)) {
      const scale = roomyVoteScale(p)!;
      for (const v of ROOMY_VIEWPORTS) {
        expect(hotSeatChromeFits(p, v, fitAt(scale, v)), `${p.kind} @${v.w}×${v.h}`).toBe(true);
        if (isTv(v)) for (const fit of TV_FITS) expect(hotSeatChromeFits(p, v, fit), `${p.kind} @${v.w} fit ${fit}`).toBe(true);
      }
    }
  });
});
