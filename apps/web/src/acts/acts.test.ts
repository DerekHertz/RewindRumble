import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./acts.css", import.meta.url), "utf8");

/** The body of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const i = css.indexOf(`${selector} {`);
  expect(i, `${selector} rule`).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf("}", i));
}

describe("acts.css", () => {
  it("re-enables pointer events on the cinema scroller so overflowed guesses can wheel/touch scroll", () => {
    expect(rule(".rr-cinema-scroll")).toContain("pointer-events: auto;");
  });

  it("wraps a long unbroken written answer inside its chip, so the reveal never scrolls sideways", () => {
    const li = rule(".rr-act-texts li");
    expect(li).toContain("overflow-wrap: anywhere;");
    expect(li).toContain("min-width: 0;");
    expect(li).toContain("max-width: 100%;");
    // The scroller still scrolls vertically.
    expect(rule(".rr-cinema-scroll")).toContain("overflow-y: auto;");
  });

  // #100: six crowd-pick choices squeezed the name column until "Grandpa Hal" wrapped as "Gr / an / dp / a / Hal".
  it("wraps a choice name only between words: the label keeps a word-wide floor and the vote count wraps instead", () => {
    const label = rule(".rr-act-choice-label");
    expect(label).not.toContain("min-width: 0;");
    expect(label).toContain("min-width: min(100%, 7em);");
    expect(label).toContain("overflow-wrap: break-word;");
    expect(label).not.toMatch(/overflow-wrap: anywhere|word-break: break-all/);
    expect(rule(".rr-act-choice")).toContain("flex-wrap: wrap;");
  });

  // Codex review on #145: at 1280×720 a 4-person photo Receipts reveal left each name ~62px next to its vote count,
  // under the 7em floor, so every count dropped to a second line and the card grew from ~643px to ~750px (cap 672).
  it("keeps a 4-person photo Receipts tally on one row per name at 1280×720", () => {
    const short = shortScreenCss();
    const shortRule = (selector: string) => {
      const i = short.indexOf(`${selector} {`);
      expect(i, `${selector} short-screen rule`).toBeGreaterThanOrEqual(0);
      return short.slice(i, short.indexOf("}", i));
    };
    const px = (body: string, prop: string) => {
      const m = body.match(new RegExp(String.raw`(?:^|[;{\s])${prop}:\s*([\d.]+)(?:px|em)?;`));
      expect(m, `${prop} in ${body}`).not.toBeNull();
      return Number(m![1]);
    };

    const cols = shortRule(".rr-receipts-body.has-media").match(/minmax\(0, ([\d.]+)fr\) minmax\(0, ([\d.]+)fr\)/);
    expect(cols, "photo + case columns").not.toBeNull();
    const caseShare = Number(cols![2]) / (Number(cols![1]) + Number(cols![2]));
    const row = shortRule(".rr-receipts-body.has-media .rr-act-choice");
    const gap = px(row, "gap");
    const labelFloorEm = Number(
      shortRule(".rr-receipts-body.has-media .rr-act-choice-label").match(/min-width: min\(100%, ([\d.]+)em\);/)![1],
    );
    const votesPad = px(shortRule(".rr-receipts-body.has-media .rr-act-votes"), "padding-left");

    // 1280×720: zone min(52vw, 1000px); card 5px border + clamp(16px, 1.6vw, 28px) padding; body gap clamp(14px, 1.4vw, 24px).
    const card = 0.52 * 1280 - 2 * 5 - 2 * 20.48;
    const caseCol = (card - 17.92) * caseShare;
    const content = caseCol - 2 * 3.5 - 8 - 14; // row border + padding
    const font = 20.48 * 1.1; // clamp(19px, 1.6vw, 30px) × the short-screen type scale
    const letter = 1.75 * 0.85 * font + 6;
    const face = 36;
    const votes = 0.72 * font * 0.6 * "12 votes".length + votesPad; // ~0.6em per body-font glyph
    const free = content - letter - face - 3 * gap - votes;
    // The name keeps its whole-word floor and the vote count still fits beside it.
    expect(free).toBeGreaterThanOrEqual(labelFloorEm * font);
    // "Grandpa" / "(Claire)" (~4.2em in the display face) never split mid-word.
    expect(labelFloorEm).toBeGreaterThanOrEqual(5);
  });
});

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
