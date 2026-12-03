import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("acts.css", () => {
  it("re-enables pointer events on the cinema scroller so overflowed guesses can wheel/touch scroll", () => {
    const css = readFileSync(new URL("./acts.css", import.meta.url), "utf8");
    const i = css.indexOf(".rr-cinema-scroll {");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(css.slice(i, css.indexOf("}", i))).toContain("pointer-events: auto;");
  });
});
