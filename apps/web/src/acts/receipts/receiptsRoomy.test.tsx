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
  const m = decl.match(/clamp\(([\d.]+)px, calc\(var\(--rr-fl\) \* ([\d.]+)\), ([\d.]+)px\)/);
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
    expect(card).toMatch(/--rr-fl: min\(0\.5625vw, 1vh\);/);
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
    // The act zone drops its 1000px cap for a roomy card so a 4K card is not a 1080p-sized box.
    expect(css).toMatch(/\.rr-tv-act-zone:has\(\.rr-receipts\[data-roomy\][^)]*\) \{\s*width: min\(52vw, 2400px\);/);
  });

  it("Codex P2: two choice columns only where a whole name fits; 800×1024 stays one column", () => {
    expect(decl(rule(".rr-receipts[data-roomy] .rr-act-choices"), "grid-template-columns")).toBe(
      "repeat(auto-fit, minmax(min(100%, calc(var(--rc-font) * 12.5)), 1fr))",
    );
    expect(columnsAt(800, 1024).cols).toBe(1);
    for (const [w, h] of [[1280, 720], [1366, 768], [1440, 900], [1920, 900], [1920, 1080], [3840, 2160]]) {
      expect(columnsAt(w, h).cols, `${w}×${h}`).toBe(2);
    }
    // "Schwarzenegger" (14 letters ≈ 8.5em of display type) fits whole on a row at every size (#100's label row).
    for (const [w, h] of [[800, 1024], [1280, 720], [1280, 1024], [1366, 768], [1440, 900], [1920, 900], [1920, 1080], [3840, 2160]]) {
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
