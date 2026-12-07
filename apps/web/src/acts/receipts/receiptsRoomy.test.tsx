import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TvActProps } from "../types";
import { ROOMY_PROMPT_CHARS, ReceiptsTvStage, roomyReceipts, roomyReceiptsScale } from "./index";
import { act1Prompt, act1Reveal, prompt, room } from "./testFixtures";
import { RC_CHROME, RC_COLUMN_EM, RC_FACE_STEP, RC_MAX_FACES, RC_ROOMY, RC_TV_COLUMN_EM, RC_WORST_ROUND, rcChoiceFont, receiptsAnswered, receiptsChromeFits, receiptsColumns, receiptsInner, receiptsPlate, receiptsRoomyHeight, receiptsWholeWords } from "./roomyFit";
import { chromeUnit, CHROME_TV_FIT, DECK_CLEAR_LEFT, fitAt, fluidUnit, heightBudget, isTv, px, ROOMY_VIEWPORTS, roomyZoneWidth, TV_FITS, type Fluid, type RoomyScale, type Viewport } from "../shared/roomyFit";
import { allDeckPieces, cardRect, deckMaxX, inRect, interiorPoints, polygonHitsRect } from "../shared/roomyDeck.testing";
import type { ShowPrompt } from "@rewind-rumble/protocol";

const tv = (show: TvActProps<"act1_receipts">["show"]) => renderToStaticMarkup(<ReceiptsTvStage show={show} snapshot={room(show)} membersById={{}} reactions={[]} />);
const asAct1 = <S,>(s: S) => s as unknown as TvActProps<"act1_receipts">["show"];
const css = readFileSync(new URL("../acts.css", import.meta.url), "utf8");

/** Derek's DER-72 screenshot: a crowd pick with six family names, drawn in the top ~40% of a 1080p TV. */
const crowdPick = prompt({
  kind: "crowd_pick",
  title: "Who had the most chaotic 2026?",
  body: "No receipts submitted, so the crowd decides!",
  choices: ["Zoe", "Mom (Claire)", "Sam", "Aunt Maya", "Grandma Rose", "Uncle Leo"].map((label, i) => ({ id: `c${i}`, label })),
});

/** The body of the (first) top-level rule whose selector line is exactly `sel`. */
function rule(sel: string): string {
  const lines = css.split(/\r?\n/);
  const at = lines.findIndex((line) => line === `${sel} {`);
  if (at < 0) throw new Error(`no rule ${sel}`);
  const rest = lines.slice(at + 1).join("\n");
  return rest.slice(0, rest.indexOf("}"));
}

/** fl = min(0.5625vw, 1vh): one 1080p pixel at 1920×1080. */
const fl = (w: number, h: number) => Math.min((0.5625 * w) / 100, h / 100);
/** Evaluates `clamp(Apx, calc(var(--x) * k), Bpx)` at a viewport. */
function clampAt(decl: string, w: number, h: number): number {
  const m = decl.match(/clamp\(([\d.]+)px, calc\(var\(--rr-(?:chrome-)?fl\) \* ([\d.]+)\), ([\d.]+)px\)/);
  if (!m) throw new Error(`not fluid: ${decl}`);
  return Math.min(Number(m[3]), Math.max(Number(m[1]), fl(w, h) * Number(m[2])));
}
const decl = (body: string, prop: string) => {
  const m = body.match(new RegExp(`(?:^|\\s)${prop}: ([^;]*);`));
  if (!m) throw new Error(`no ${prop}`);
  return m[1];
};

/**
 * Columns the roomy choice grid gets at a viewport: `repeat(auto-fit, minmax(min(100%, font × 12.5), 1fr))` inside
 * the act zone (min(52vw, 2400px) on a roomy card) less the card's padding and 5px borders.
 */
function columnsAt(w: number, h: number): { cols: number; colWidth: number; font: number } {
  const card = rule(".rr-receipts[data-roomy]");
  const grid = rule(".rr-receipts[data-roomy] .rr-act-choices");
  const font = clampAt(decl(card, "--rc-font"), w, h);
  const pad = clampAt(decl(card, "--act-pad"), w, h);
  const gap = clampAt(decl(grid, "gap"), w, h);
  const min = font * Number(decl(grid, "grid-template-columns").match(/var\(--rc-font\) \* ([\d.]+)/)![1]);
  const content = Math.min(0.52 * w, 2400) - 2 * pad - 10;
  const cols = Math.max(1, Math.floor((content + gap) / (Math.min(content, min) + gap)));
  return { cols, colWidth: (content - (cols - 1) * gap) / cols, font };
}

describe("DER-72: roomy Receipts question card", () => {
  it("a short open card with 2–6 short names goes roomy", () => {
    expect(roomyReceipts(crowdPick)).toBe(true);
    expect(roomyReceipts(prompt())).toBe(true);
  });

  it("an exhibit, a long question, 7+ choices or a long name keeps the standard sizing", () => {
    expect(roomyReceipts(prompt({ media: { mediaId: "x", kind: "photo", url: "/x" } }))).toBe(false);
    expect(roomyReceipts(prompt({ title: "x".repeat(ROOMY_PROMPT_CHARS + 1) }))).toBe(false);
    expect(roomyReceipts(prompt({ title: "x".repeat(60), body: "y".repeat(ROOMY_PROMPT_CHARS - 59) }))).toBe(false);
    const names = (n: number, label = "Grandpa Hal") => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label }));
    expect(roomyReceipts(prompt({ choices: names(6) }))).toBe(true);
    expect(roomyReceipts(prompt({ choices: names(7) }))).toBe(false);
    expect(roomyReceipts(prompt({ choices: names(1) }))).toBe(false);
    expect(roomyReceipts(prompt({ choices: names(3, "z".repeat(21)) }))).toBe(false);
  });

  it("marks only the open prompt; the reveal keeps the standard sizing", () => {
    const open = tv(asAct1(act1Prompt([], crowdPick)));
    expect(open).toContain('data-roomy="true"');
    for (const name of ["Mom (Claire)", "Grandma Rose", "Uncle Leo"]) expect(open).toContain(name);
    expect(tv(asAct1(act1Reveal()))).not.toContain("data-roomy");
  });

  it("open-board faces size from --act-face (36px unless a roomy card grows them)", () => {
    const html = tv(asAct1(act1Prompt([], prompt())));
    expect(html).toContain("--_size:var(--act-face, 36px)");
  });

  it("Codex P1: roomy sizing is fluid in min(vw, vh) at every viewport (no height breakpoint), capped past 4K", () => {
    expect(css).not.toMatch(/@media \(min-height: 1000px\)/);
    const card = rule(".rr-receipts[data-roomy]");
    expect(card).toMatch(/--rr-fl: calc\(7\.2px \+ var\(--rr-fit, 1\) \* \(min\(0\.5625vw, 1vh\) - 7\.2px\)\);/);
    const title = decl(rule(".rr-receipts[data-roomy] .rr-act-title"), "font-size");
    const at = (w: number, h: number) => clampAt(title, w, h);
    // Standard title: clamp(26px, 2.5vw, 46px) × 1.1 at ≤800px tall, × 1.18 above.
    expect(at(1280, 720)).toBeGreaterThan(32 * 1.1);
    expect(at(1366, 768)).toBeGreaterThan(at(1280, 720));
    expect(at(1440, 900)).toBeGreaterThan(at(1366, 768));
    expect(at(1920, 900)).toBeGreaterThan(at(1440, 900)); // a 1080p browser with tabs + taskbar: no dead zone
    expect(at(1920, 1080) / 46).toBeGreaterThanOrEqual(1.2);
    expect(at(3840, 2160)).toBeCloseTo(2 * at(1920, 1080), 0); // keeps growing on a 4K TV
    for (const [sel, prop] of [
      [".rr-receipts[data-roomy] .rr-act-plate", "font-size"],
      [".rr-receipts[data-roomy] .rr-act-body", "font-size"],
      [".rr-receipts[data-roomy] .rr-act-answered", "font-size"],
      [".rr-receipts[data-roomy]", "--rc-font"],
      [".rr-receipts[data-roomy]", "--act-face"],
    ] as const) {
      const d = decl(rule(sel), prop);
      expect(clampAt(d, 3840, 2160), `${sel} ${prop}`).toBeGreaterThan(clampAt(d, 1920, 1080));
    }
    // The act zone drops its 1000px cap for a roomy card; on a TV it takes the sky right of the deck (60vw on).
    expect(css).toMatch(/\.rr-tv-act-zone:has\(\.rr-receipts\[data-roomy\][^)]*\) \{\s*width: min\(52vw, 2400px\);/);
    expect(tvBlock()).toMatch(/\.rr-tv-act-zone:has\(\.rr-receipts\[data-roomy\][^)]*\) \{\s*width: calc\(40vw - 26px\);/);
  });

  it("Codex P2: two choice columns only where a whole name fits; 800×1024 stays one column", () => {
    expect(decl(rule(".rr-receipts[data-roomy] .rr-act-choices"), "grid-template-columns")).toBe(
      "repeat(auto-fit, minmax(min(100%, calc(var(--rc-font) * 12.5)), 1fr))",
    );
    expect(columnsAt(800, 1024).cols).toBe(1);
    for (const [w, h] of [[1280, 720], [1366, 768], [1440, 900], [1600, 900]]) {
      expect(columnsAt(w, h).cols, `${w}×${h}`).toBe(2);
    }
    // "Schwarzenegger" (14 letters ≈ 8.5em of display type) fits whole on a row at every laptop size (#100's label
    // row); on a TV the fit check keeps it whole (below).
    for (const [w, h] of [[800, 1024], [1280, 720], [1280, 801], [1280, 1024], [1366, 768], [1440, 900], [1600, 900]]) {
      const { colWidth, font } = columnsAt(w, h);
      expect(colWidth - 0.08 * font * 12.5, `${w}×${h}`).toBeGreaterThan(8.5 * font);
    }
  });

  it("keeps #100's whole-word name floor (the roomy card never touches the label)", () => {
    expect(css).not.toMatch(/\[data-roomy\][^{]*rr-act-choice-label/);
    expect(css).toMatch(/\.rr-act-choice-label \{[^}]*min-width: min\(100%, 7em\);[^}]*overflow-wrap: break-word;/);
    expect(decl(rule(".rr-receipts[data-roomy] .rr-act-choice"), "font-size")).toBe("var(--rc-font)");
  });
});

/** The TV media block: `@media (min-width: 1900px) and (min-aspect-ratio: 16/9) { ... }` (shared/roomyFit.ts `isTv`). */
function tvBlock(): string {
  const at = css.indexOf("@media (min-width: 1900px) and (min-aspect-ratio: 16/9) {");
  if (at < 0) throw new Error("no TV media block");
  return css.slice(at, css.indexOf("\n}", at));
}

/** Wide-glyph text: "WWWW WWWW …", the widest Latin glyph in 4-letter words. */
const wide = (n: number) => Array.from({ length: n }, (_, i) => (i % 5 === 4 ? " " : "W")).join("");
const faces = (labels: string[]) => labels.map((label, i) => ({ id: `c${i}`, label, memberId: `m${i}` }));
/** Derek's crowd pick as the show draws it: each name with its member's face. */
const crowdPickFaces = prompt({ ...crowdPick, choices: faces(crowdPick.choices.map((c) => c.label)) });
const schwarzenegger = prompt({ title: "Whose name did the GPS mispronounce?", choices: faces(["Schwarzenegger", "Zoe", "Mom", "Uncle Leo"]) });
const CASES: ShowPrompt[] = [
  crowdPick,
  crowdPickFaces,
  schwarzenegger,
  prompt(),
  // Real family prompts: short to 100-char questions with 2–6 names, with and without faces.
  ...["Who burned the turkey?", "Who had the most chaotic 2026?", "Who is most likely to forget their own birthday party this year?", "Which family member sent the most voice notes that were longer than five whole minutes this year?"].flatMap((title) =>
    [2, 4, 6].flatMap((n) => {
      const names = ["Zoe", "Mom (Claire)", "Sam", "Aunt Maya", "Grandma Rose", "Uncle Leo"].slice(0, n);
      return [prompt({ title, body: undefined, choices: names.map((label, i) => ({ id: `c${i}`, label })) }), prompt({ title, body: undefined, choices: faces(names) })];
    }),
  ),
  ...[40, 60, 80, 100].flatMap((t) => [2, 4, 6].flatMap((n) => [8, 14, 20].map((l) => prompt({ title: wide(t), body: undefined, choices: faces(Array(n).fill("W".repeat(l))) })))),
];
const LAPTOPS: Viewport[] = [
  { w: 1280, h: 720 },
  { w: 1280, h: 801 },
];
const TV: Viewport[] = [
  { w: 1920, h: 1080 },
  { w: 3840, h: 2160 },
];
const V720: Viewport = { w: 1280, h: 720 };
/** The roomy card's box on screen: the act zone (26px from the right; on a TV from 60vw), from y = 24. */
const box = (p: ShowPrompt, v: Viewport) => {
  const scale = roomyReceiptsScale(p)!;
  return cardRect(v.w - 26 - roomyZoneWidth(v), v.w - 26, receiptsRoomyHeight(p, v, fitAt(scale, v)));
};

/** The standard (non-roomy) card's size at `v`: `calc(clamp(Apx, Bvw, Cpx) * var(--tv-type-scale))` (1.1 at ≤800px tall, else 1.18). */
function standard(sel: string, v: Viewport): number {
  const lines = css.split(/\r?\n/);
  const bodies = lines.flatMap((line, i) => (line === `${sel} {` ? [lines.slice(i + 1).join("\n")] : [])).map((rest) => rest.slice(0, rest.indexOf("}")));
  const body = bodies.find((b) => /(?:^|\s)font-size:/.test(b));
  if (!body) throw new Error(`no standard ${sel}`);
  const m = decl(body, "font-size").match(/^calc\(clamp\(([\d.]+)px, ([\d.]+)vw, ([\d.]+)px\) \* var\(--tv-type-scale, 1\)\)$/);
  if (!m) throw new Error(`not a standard size: ${sel}`);
  return Math.min(Number(m[3]), Math.max(Number(m[1]), (Number(m[2]) * v.w) / 100)) * (v.h <= 800 ? 1.1 : 1.18);
}
/** Every roomy type size beside the standard card's: [name, standard selector, roomy size at v]. */
const TYPE: readonly (readonly [string, string, (v: Viewport) => Fluid])[] = [
  ["title", ".rr-act-title", () => RC_ROOMY.title],
  ["choice", ".rr-act-choice", rcChoiceFont],
  ["body", ".rr-act-body", () => RC_ROOMY.body],
  ["plate", ".rr-act-plate", () => RC_ROOMY.plate],
  ["answered", ".rr-act-answered", () => RC_ROOMY.answered],
];
const roomyPx = (f: Fluid, scale: RoomyScale, v: Viewport, chrome = false) => px(f, (chrome ? chromeUnit : fluidUnit)(v, fitAt(scale, v)));
const isChrome = (name: string) => (RC_CHROME as readonly string[]).includes(name);

describe("PR #153: roomy Receipts card geometry (browser-free height model)", () => {
  it("RC_ROOMY mirrors every roomy size in acts.css (the height model measures the real card)", () => {
    const card = rule(".rr-receipts[data-roomy]");
    const c = (d: string) => {
      const m = d.match(/clamp\(([\d.]+)px, calc\(var\(--rr-(?:chrome-)?fl\) \* ([\d.]+)\), ([\d.]+)px\)/);
      if (!m) throw new Error(`not fluid: ${d}`);
      return [Number(m[1]), Number(m[2]), Number(m[3])];
    };
    expect(c(decl(card, "--act-pad"))).toEqual(RC_ROOMY.pad);
    expect(c(decl(card, "--act-face"))).toEqual(RC_ROOMY.face);
    expect(c(decl(card, "--rc-font"))).toEqual(RC_ROOMY.choiceFont);
    expect(c(decl(card, "gap"))).toEqual(RC_ROOMY.gap);
    expect(c(decl(rule(".rr-receipts[data-roomy] .rr-receipts-case"), "gap"))).toEqual(RC_ROOMY.caseGap);
    expect(c(decl(rule(".rr-receipts[data-roomy] .rr-act-plate"), "font-size"))).toEqual(RC_ROOMY.plate);
    expect(c(decl(rule(".rr-receipts[data-roomy] .rr-act-title"), "font-size"))).toEqual(RC_ROOMY.title);
    expect(c(decl(rule(".rr-receipts[data-roomy] .rr-act-body"), "font-size"))).toEqual(RC_ROOMY.body);
    expect(c(decl(rule(".rr-receipts[data-roomy] .rr-act-choices"), "gap"))).toEqual(RC_ROOMY.choicesGap);
    const choice = rule(".rr-receipts[data-roomy] .rr-act-choice");
    expect(c(decl(choice, "min-height"))).toEqual(RC_ROOMY.choiceMinHeight);
    expect(c(decl(choice, "border-width"))).toEqual(RC_ROOMY.choiceBorder);
    const pad = decl(choice, "padding").match(/clamp\([\d.]+px, calc\(var\(--rr-fl\) \* [\d.]+\), [\d.]+px\)/g)!;
    expect(c(pad[0]!)).toEqual(RC_ROOMY.choicePadY);
    expect(c(pad[1]!)).toEqual(RC_ROOMY.choicePadR);
    const answered = rule(".rr-receipts[data-roomy] .rr-act-answered");
    expect(c(decl(answered, "font-size"))).toEqual(RC_ROOMY.answered);
    const answeredPad = decl(answered, "padding").match(/clamp\([\d.]+px, calc\(var\(--rr-chrome-fl\) \* [\d.]+\), [\d.]+px\)/g)!.map(c);
    expect(answeredPad[0]).toEqual(RC_ROOMY.answeredPadY);
    expect(answeredPad[1]).toEqual(RC_ROOMY.answeredPadR);
    expect(answeredPad[3]).toEqual(RC_ROOMY.answeredPadL);
    // PR #153 / Codex P1: the plate and counter grow with --rr-chrome-fl (the TV fit capped at CHROME_TV_FIT), and
    // the counter wraps its faces rather than clip.
    expect(decl(rule(".rr-receipts[data-roomy] .rr-act-plate"), "font-size")).toContain("var(--rr-chrome-fl)");
    expect(answered).not.toContain("var(--rr-fl)");
    expect(decl(answered, "flex-wrap")).toBe("wrap");
    expect(css).toMatch(/\.rr-act-plate \{[^}]*flex-wrap: wrap;/);
    expect(decl(card, "--rr-chrome-fl")).toBe("var(--rr-fl)");
    expect(decl(rule(".rr-receipts[data-roomy] .rr-act-answered-faces > * + *"), "margin-left")).toBe(`${RC_FACE_STEP - 30}px`);
    expect(decl(rule(".rr-receipts[data-roomy] .rr-act-choices"), "grid-template-columns")).toContain(`* ${RC_COLUMN_EM})`);
    expect(decl(rule(".rr-receipts[data-roomy] .rr-act-title"), "overflow-wrap")).toBe("anywhere");
    // The TV block: the sky column, the TV fit's unit, the TV choice type and its 7em column floor.
    const tv = tvBlock();
    expect(tv).toMatch(/--rr-fl: calc\(var\(--rr-tv-fit, 1\.05\) \* min\(0\.5625vw, 1vh\)\);/);
    expect(tv).toContain(`--rr-chrome-fl: calc(min(var(--rr-tv-fit, 1.05), ${CHROME_TV_FIT}) * min(0.5625vw, 1vh));`);
    expect(c(tv.match(/--rc-font: ([^;]*);/)![1]!)).toEqual(RC_ROOMY.choiceFontTv);
    expect(tv).toContain(`minmax(min(100%, calc(var(--rc-font) * ${RC_TV_COLUMN_EM})), 1fr)`);
    expect(tv).toMatch(/width: calc\(40vw - 26px\);/);
    expect(roomyZoneWidth({ w: 1920, h: 1080 })).toBeCloseTo((1 - DECK_CLEAR_LEFT) * 1920 - 26, 6);
    // Caps sit past a 4K TV at the largest TV fit (2).
    for (const f of Object.values(RC_ROOMY)) expect(f[2]).toBeGreaterThanOrEqual(f[1] * 21.6 * 2 - 1);
  });

  it("Derek's crowd pick goes roomy and its type is strictly bigger than the standard card's at 1080p and 4K", () => {
    for (const p of [crowdPick, crowdPickFaces]) {
      const scale = roomyReceiptsScale(p)!;
      expect(scale).not.toBeNull();
      expect(tv(asAct1(act1Prompt([], p)))).toContain(`--rr-fit:${scale.fit};--rr-tv-fit:${scale.tv}`);
      const at = (f: Fluid, v: Viewport) => roomyPx(f, scale, v);
      // 1080p: standard title 46px × 1.18 = 54.3px, standard choice 30px × 1.18 = 35.4px.
      expect(at(RC_ROOMY.title, TV[0]!) / standard(".rr-act-title", TV[0]!)).toBeGreaterThanOrEqual(1.12);
      expect(at(rcChoiceFont(TV[0]!), TV[0]!) / standard(".rr-act-choice", TV[0]!)).toBeGreaterThanOrEqual(1.15);
      // 4K (the standard card caps at its 1080p size): over 2×.
      expect(at(RC_ROOMY.title, TV[1]!) / standard(".rr-act-title", TV[1]!)).toBeGreaterThanOrEqual(2.2);
      expect(at(rcChoiceFont(TV[1]!), TV[1]!) / standard(".rr-act-choice", TV[1]!)).toBeGreaterThanOrEqual(2.3);
      // It fills the sky: at least 90% of the zone's height on a 1080p TV (master's sat in the top ~40%).
      expect(receiptsRoomyHeight(p, TV[0]!, scale.tv) / heightBudget(TV[0]!)).toBeGreaterThanOrEqual(0.9);
    }
  });

  it("HARD INVARIANT: no roomy type size is ever smaller than the standard card's at 1280×720, 1920×1080 or 4K", () => {
    const roomy = CASES.filter(roomyReceipts);
    expect(roomy.length).toBeGreaterThan(20);
    for (const p of roomy) {
      const scale = roomyReceiptsScale(p)!;
      for (const v of [V720, ...TV]) {
        for (const [name, sel, size] of TYPE) {
          const ratio = roomyPx(size(v), scale, v, isChrome(name)) / standard(sel, v);
          expect(ratio, `${name} ${p.title.length} @${v.w}×${v.h}`).toBeGreaterThanOrEqual(1);
          if (isTv(v)) expect(ratio, `${name} @${v.w}`).toBeGreaterThan(1);
        }
      }
    }
  });

  it("every roomy card (worst-case wide glyphs included) fits 1280×720, 1280×801 and every checked viewport, unclipped and with whole words", () => {
    const roomy = CASES.filter(roomyReceipts);
    expect(roomyReceipts(prompt({ title: wide(100), body: undefined, choices: faces(Array(6).fill("W".repeat(20))) }))).toBe(false);
    for (const p of roomy) {
      const scale = roomyReceiptsScale(p)!;
      for (const v of ROOMY_VIEWPORTS) {
        expect(receiptsRoomyHeight(p, v, fitAt(scale, v)), `${p.title.length} @${v.w}×${v.h}`).toBeLessThanOrEqual(heightBudget(v));
        expect(receiptsWholeWords(p, v, fitAt(scale, v)), `${p.title.length} @${v.w}×${v.h}`).toBe(true);
      }
      expect(receiptsRoomyHeight(p, LAPTOPS[0]!, scale.fit)).toBeLessThanOrEqual(672);
      expect(receiptsRoomyHeight(p, LAPTOPS[1]!, scale.fit)).toBeLessThanOrEqual(753);
    }
  });

  it('"Schwarzenegger" stays whole: one column at 800×1024, and a whole-word fit (or the standard card) on a TV', () => {
    expect(columnsAt(800, 1024).cols).toBe(1);
    const { colWidth, font } = columnsAt(800, 1024);
    expect(colWidth - 0.08 * font * 12.5).toBeGreaterThan(8.5 * font);
    const scale = roomyReceiptsScale(schwarzenegger);
    if (scale) for (const v of ROOMY_VIEWPORTS) expect(receiptsWholeWords(schwarzenegger, v, fitAt(scale, v)), `${v.w}×${v.h}`).toBe(true);
    // A name wider than the TV column's at every fit keeps the standard card (no mid-word break anywhere).
    expect(roomyReceipts(prompt({ choices: faces(["W".repeat(20), "Zoe"]) }))).toBe(false);
  });

  it("on a TV the card takes the sky right of the deck: its zone starts past every deck tier's island, rim, ledge and chibis", () => {
    for (const v of [...TV, { w: 2560, h: 1440 }, { w: 1920, h: 900 }, { w: 3072, h: 1728 }]) {
      expect(isTv(v)).toBe(true);
      const left = v.w - 26 - roomyZoneWidth(v);
      expect(left / v.w).toBeCloseTo(DECK_CLEAR_LEFT, 6);
      // The deck's right-most reach (a chibi's head past the rim at the biggest tier) is ≤ 59.6% of the width.
      expect(deckMaxX(v) / v.w, `${v.w}×${v.h}`).toBeLessThan(0.596);
      expect(left - deckMaxX(v)).toBeGreaterThanOrEqual(0.004 * v.w);
    }
    // The 1080p column is ~742px wide and the full 1032px tall.
    expect(roomyZoneWidth(TV[0]!)).toBeCloseTo(742, 0);
    expect(heightBudget(TV[0]!)).toBe(1032);
  });

  it("no roomy card overlaps any deck piece at 1080p / 4K: polygon vs card rect, every corner and interior point", () => {
    for (const p of CASES.filter(roomyReceipts)) {
      for (const v of TV) {
        const b = box(p, v);
        for (const piece of allDeckPieces(v)) {
          expect(polygonHitsRect(piece, b), `${p.title.length} @${v.w}`).toBe(false);
          for (const pt of interiorPoints(piece)) expect(inRect(pt, b)).toBe(false);
        }
      }
      // Codex's projected interior point of the base deck at 4K.
      expect(inRect([2043, 1292], box(p, TV[1]!))).toBe(false);
    }
    // The TV grid: two whole-name columns of the TV choice type in the sky column.
    const scale = roomyReceiptsScale(crowdPick)!;
    expect(receiptsColumns(TV[0]!, fluidUnit(TV[0]!, scale.tv), 6).cols).toBe(2);
  });
});

describe("PR #153 Codex P1: roomy Receipts chrome never clips horizontally", () => {
  it("the plate (Receipts! · Round 8 / 8 · kind hint) and the answered counter fit every roomy card's width at its fit, and at every TV fit up to 2", () => {
    // Receipts has at most 8 rounds (show.rs MAX_RECEIPTS_ROUNDS): "Round 8 / 8" is the widest plate round.
    expect(RC_WORST_ROUND).toBe("Round 8 / 8");
    expect(RC_MAX_FACES).toBe(10);
    const roomy = CASES.filter(roomyReceipts);
    expect(roomy.length).toBeGreaterThan(20);
    for (const p of roomy) {
      const scale = roomyReceiptsScale(p)!;
      for (const v of ROOMY_VIEWPORTS) {
        expect(receiptsChromeFits(p, v, fitAt(scale, v)), `${p.title.length} @${v.w}×${v.h}`).toBe(true);
        if (isTv(v)) for (const fit of TV_FITS) expect(receiptsChromeFits(p, v, fit), `${p.title.length} @${v.w} fit ${fit}`).toBe(true);
      }
    }
  });

  it("Derek's crowd pick at 1080p and 4K: plate and counter inside the card at its fit and at 2; the counter's text is the TV-capped size", () => {
    const scale = roomyReceiptsScale(crowdPick)!;
    for (const v of TV) {
      for (const fit of [scale.tv, 2]) {
        const inner = receiptsInner(v, fit);
        const plate = receiptsPlate(crowdPick, v, fit);
        const answered = receiptsAnswered(v, fit);
        expect(plate.item).toBeLessThanOrEqual(inner);
        expect(plate.widest).toBeLessThanOrEqual(inner);
        expect(answered.item).toBeLessThanOrEqual(answered.inner);
        expect(answered.widest).toBeLessThanOrEqual(answered.inner);
      }
      // At its own fit the plate and counter each take one line, and the card stays inside its height budget.
      expect(receiptsPlate(crowdPick, v, scale.tv).lines).toHaveLength(1);
      expect(receiptsAnswered(v, scale.tv).lines).toHaveLength(1);
      expect(receiptsRoomyHeight(crowdPick, v, scale.tv)).toBeLessThanOrEqual(heightBudget(v));
      expect(px(RC_ROOMY.answered, chromeUnit(v, 2))).toBeCloseTo(px(RC_ROOMY.answered, fluidUnit(v, CHROME_TV_FIT)), 6);
    }
  });
});
