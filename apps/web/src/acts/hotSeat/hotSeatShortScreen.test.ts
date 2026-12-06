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
