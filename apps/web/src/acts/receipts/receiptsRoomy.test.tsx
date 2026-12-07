import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TvActProps } from "../types";
import { ROOMY_PROMPT_CHARS, ReceiptsTvStage, roomyReceipts } from "./index";
import { act1Prompt, act1Reveal, prompt, room } from "./testFixtures";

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

/** Every `@media (min-height: 1000px)` block's body, joined. */
function bigScreenCss(): string {
  const bodies: string[] = [];
  let at = css.indexOf("@media (min-height: 1000px)");
  while (at >= 0) {
    const open = css.indexOf("{", at);
    let depth = 1;
    let i = open + 1;
    for (; depth > 0 && i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
    }
    bodies.push(css.slice(open + 1, i - 1));
    at = css.indexOf("@media (min-height: 1000px)", i);
  }
  return bodies.join("\n");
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

  it("the CSS grows a roomy card only on 1080p+ screens and keeps #100's whole-word name floor", () => {
    const big = bigScreenCss();
    expect(big).toMatch(/\.rr-receipts\[data-roomy\] \{[^}]*--tv-type-scale: 1\.35;[^}]*--act-face: 44px;/);
    expect(big).toMatch(/\.rr-receipts\[data-roomy\] \.rr-act-choices \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
    // Every roomy rule lives in the big-screen block (a 1280×720 or laptop card is unchanged).
    const outside = css.replace(big, "");
    expect(outside).not.toMatch(/\.rr-receipts\[data-roomy\][^{]*\{/);
    // #100: the roomy card never lowers the label's whole-word floor or lets it break mid-word.
    expect(big).not.toMatch(/rr-act-choice-label/);
    expect(css).toMatch(/\.rr-act-choice-label \{[^}]*min-width: min\(100%, 7em\);[^}]*overflow-wrap: break-word;/);
  });
});
