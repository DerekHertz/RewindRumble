import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./hotSeat.css", import.meta.url), "utf8");

/** Every `@media (max-height: 800px)` block's body, joined. */
function shortScreenCss(): string {
  const bodies: string[] = [];
  let at = css.indexOf("@media (max-height: 800px)");
  while (at >= 0) {
    const open = css.indexOf("{", at);
    let depth = 1;
    let i = open + 1;
    for (; depth > 0 && i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
    }
    bodies.push(css.slice(open + 1, i - 1));
    at = css.indexOf("@media (max-height: 800px)", i);
  }
  return bodies.join("\n");
}

function ruleIn(block: string, selector: string): string {
  const i = block.indexOf(`${selector} {`);
  expect(i, `${selector} rule`).toBeGreaterThanOrEqual(0);
  return block.slice(i, block.indexOf("}", i));
}

// #127: at 1280×720 the panel is capped to the stage and clips its overflow, so the "Next in Ns" pill (its last
// child, under the scoreboard) was the part that got cut off.
describe("Hot Seat TV panel on short screens (1280×720)", () => {
  it("keeps the panel capped and clipped", () => {
    const panel = ruleIn(shortScreenCss(), ".rr-hs-tv");
    expect(panel).toContain("max-height: 100%;");
    expect(panel).toContain("overflow: hidden;");
  });

  it("never shrinks the Next-in pill; the reveal board gives up height and clips inside its own box", () => {
    const block = shortScreenCss();
    expect(ruleIn(block, ".rr-hs-tv > .rr-advance")).toContain("flex: none;");
    const board = ruleIn(block, ".rr-hs-tv > .rr-hs-reveal");
    expect(board).toContain("min-height: 0;");
    expect(board).toContain("overflow: clip;");
  });
});

/** `prop: <n>px` (or a bare number) from a rule body; throws when absent. */
function num(body: string, prop: string): number {
  const m = body.match(new RegExp(String.raw`(?:^|[;{\s])${prop}:\s*(-?[\d.]+)(?:px)?\s*;`));
  expect(m, `${prop} in ${body}`).not.toBeNull();
  return Number(m![1]);
}

/** The value a `calc(clamp(min, Nvw, max) * scale)` font-size resolves to at 1280px wide with scale 1.1. */
function fontAt1280(body: string): number {
  const m = body.match(/font-size:\s*calc\(clamp\(([\d.]+)px,\s*([\d.]+)vw,\s*([\d.]+)px\)/);
  expect(m, `clamp font-size in ${body}`).not.toBeNull();
  const [min, vw, max] = [Number(m![1]), Number(m![2]), Number(m![3])];
  return Math.min(max, Math.max(min, (vw * 1280) / 100)) * 1.1;
}

/** The base (all-screen) rule for `selector`, outside any @media block. */
function baseRule(selector: string): string {
  const i = css.indexOf(`\n${selector} {`);
  expect(i, `${selector} base rule`).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf("}", i));
}

describe("Who Wrote That?! reveal on short screens (1280×720)", () => {
  // Codex review on #145: the first-row "Wrote it!" badge sits ~19px (rotated corner ~26px) above the board, but the
  // board clips with only a 6px margin, so the badge's top was cut off.
  it("leaves room above the author tiles for the lifted, rotated \"Wrote it!\" badge", () => {
    const block = shortScreenCss();
    const clipMargin = num(ruleIn(block, ".rr-hs-tv > .rr-hs-reveal"), "overflow-clip-margin");
    const board = ruleIn(block, '.rr-hs-tv[data-kind="who_wrote_that"] > .rr-hs-reveal');
    const padTop = num(board, "padding-top");
    const badgeTop = -num(baseRule(".rr-hs-wrote-it"), "top");
    const lift = Number(baseRule(".rr-hs-author.is-author").match(/translateY\((-?[\d.]+)px\)/)![1]) * -1;
    // ~118×30px badge rotated 4°: its high corner rises ~4px more; keep 2px spare on top of that.
    const overshoot = badgeTop + lift + 4 + 2;
    expect(padTop + clipMargin).toBeGreaterThanOrEqual(overshoot);
    expect(padTop + clipMargin).toBeGreaterThanOrEqual(24);
  });

  // Codex review on #145: a 280-char prompt and a 280-char quote pushed the "Next in Ns" pill ~925px down a 672px panel,
  // even with the reveal board shrunk to nothing.
  it("caps the prompt, its body and the quote so the Next-in pill always fits the 672px panel", () => {
    const block = shortScreenCss();
    const shared = ruleIn(block, ".rr-hs-tv .rr-hs-question,\n  .rr-hs-tv .rr-hs-body,\n  .rr-hs-tv .rr-hs-quote blockquote".replace(/\n/g, css.includes("\r\n") ? "\r\n" : "\n"));
    expect(shared).toContain("overflow: hidden;");
    expect(shared).toContain("display: -webkit-box;");
    expect(shared).toContain("-webkit-box-orient: vertical;");
    const clamp = (selector: string) => {
      const body = ruleIn(block, selector);
      return { lines: num(body, "-webkit-line-clamp"), lineHeight: num(body, "line-height") };
    };
    const question = clamp(".rr-hs-tv .rr-hs-question");
    const body = clamp(".rr-hs-tv .rr-hs-body");
    const quote = clamp(".rr-hs-tv .rr-hs-quote blockquote");
    const revealQuote = clamp(".rr-hs-tv .rr-hs-quote.is-compact blockquote");

    // Worst case at 1280×720 in the reveal step: every capped block at its line limit, the board shrunk to zero.
    const qFont = fontAt1280(baseRule('.rr-hs-tv[data-step="reveal"] .rr-hs-question'));
    const bFont = fontAt1280(baseRule(".rr-hs-body"));
    const quoteFont = fontAt1280(baseRule(".rr-hs-quote.is-compact blockquote"));
    const text =
      qFont * question.lineHeight * question.lines +
      bFont * body.lineHeight * body.lines +
      quoteFont * revealQuote.lineHeight * revealQuote.lines;
    const chrome =
      16 + 18 + 8 + // panel padding (2.2vh / 2.4vh at 720) + 4px border top and bottom
      44 + // marquee (sign plate)
      5 * 8 + // gaps between marquee, question, body, quote, board, pill
      10 + 8 + 8 + 5 + // compact quote padding, border, lip shadow
      52; // the "Next in Ns" pill
    expect(text + chrome).toBeLessThanOrEqual(672);
    // …and the vote-step quote (bigger type, no pill) is capped too.
    expect(quote.lines).toBeLessThanOrEqual(4);
    // Room is left for the board itself: at least ~150px of author tiles stay visible.
    expect(672 - (text + chrome)).toBeGreaterThanOrEqual(150);
  });
});
