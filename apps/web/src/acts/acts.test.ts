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
});
