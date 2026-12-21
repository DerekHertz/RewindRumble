/**
 * On a live `/play` show screen the controls come first. The move pad, JUMP! and HONK! hold their
 * size, and the reveal line above them gets only the height that is left: it is the one part of the screen that
 * gives way (clamped to fewer lines on a short phone, ending in an ellipsis), never the controls. The browser proof
 * (exact pixels at 360x560, 360x640 and 390x844) is the verify `feud` journey; these checks pin the rules it rests on.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** A stylesheet without its comments (they quote selectors and braces). */
const sheet = (url: URL) =>
  readFileSync(url, "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
const lobby = sheet(new URL("../lobby.css", import.meta.url));
const acts = sheet(new URL("../acts/acts.css", import.meta.url));

/** Every declaration of `prop` in rules whose selector list includes exactly `selector`, inside `media` (or top level). */
function decls(css: string, selector: string, prop: string, media: string | null = null): string[] {
  const scope = media === null ? topLevel(css) : blockOf(css, `@media ${media}`);
  const out: string[] = [];
  for (const m of scope.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1]!.split(",").map((x) => x.trim());
    if (!selectors.includes(selector)) continue;
    for (const d of m[2]!.matchAll(new RegExp(`(?:^|;|\\n)\\s*${prop}:\\s*([^;]+);`, "g"))) out.push(d[1]!.trim());
  }
  return out;
}
/** The last (winning) value of `prop` for `selector`. */
const last = (css: string, selector: string, prop: string, media: string | null = null) => decls(css, selector, prop, media).at(-1) ?? "";

/** The CSS outside every `@media` / `@container` block. */
function topLevel(css: string): string {
  let out = "";
  let depth = 0;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === "@" && depth === 0) {
      // Skip the whole at-rule block, nested rules included.
      let d = 0;
      for (i = css.indexOf("{", i); i < css.length; i++) {
        if (css[i] === "{") d++;
        else if (css[i] === "}" && --d === 0) break;
      }
      continue;
    }
    if (css[i] === "{") depth++;
    else if (css[i] === "}") depth--;
    out += css[i];
  }
  return out;
}
/** The body of every block that starts with `head` (e.g. `@media (max-height: 740px)`), concatenated. */
function blockOf(css: string, head: string): string {
  let out = "";
  for (let i = css.indexOf(`${head} {`); i >= 0; i = css.indexOf(`${head} {`, i + 1)) {
    let depth = 0;
    const start = css.indexOf("{", i);
    for (let j = start; j < css.length; j++) {
      if (css[j] === "{") depth++;
      if (css[j] === "}" && --depth === 0) {
        out += css.slice(start + 1, j);
        break;
      }
    }
  }
  return out;
}

/** Evaluates a px length (calc / min / max, `var(--x)` from `vars`) to px. */
function px(expr: string, vars: Record<string, string>): number {
  let e = expr;
  for (let i = 0; i < 8 && e.includes("var("); i++) e = e.replace(/var\((--[\w-]+)\)/g, (_, n: string) => `(${vars[n] ?? "NaN"})`);
  e = e.replace(/(\d*\.?\d+)px/g, "($1)").replace(/calc\(/g, "(").replace(/(?<![\w.])min\(/g, "Math.min(").replace(/(?<![\w.])max\(/g, "Math.max(");
  expect(e).toMatch(/^[\d\s.()*/+\-,Mathminax]+$/);
  return new Function(`return ${e};`)() as number;
}

const SHOW = ".rr-play-live.is-show";
const SIMPLE_ARROW_MIN = 56;
const FULL_RING_MIN = 114;

describe("PR #92 review 2: the live show screen keeps its controls and lets the reveal line give way", () => {
  it("the reveal-line banner is the one part of the screen that shrinks, and it clips from its bottom edge", () => {
    const banner = `${SHOW} > .rr-show-banner.has-line`;
    expect(last(lobby, banner, "flex-shrink")).toBe("1");
    expect(last(lobby, banner, "min-height")).toBe("0");
    expect(last(lobby, banner, "overflow")).toBe("hidden");
    // Everything else on the screen keeps its size...
    expect(last(lobby, `${SHOW} > *`, "flex-shrink")).toBe("0");
    // ...and the controller block grows into spare room but never gives any back.
    expect(last(lobby, `${SHOW} > .rr-play-ctl`, "flex")).toMatch(/^1 0 auto$/);
  });

  it("lets taps reach the ready Tomato button while the reload notice is still visible", () => {
    expect(last(lobby, ".rr-play-notice", "pointer-events")).toBe("none");
  });

  it("keeps three thumb targets across and four Full actions in two rows", () => {
    expect(last(lobby, ".rr-simple-actions", "grid-template-columns")).toBe("repeat(3, minmax(100px, 1fr))");
    expect(last(lobby, ".rr-chaos-bar", "grid-template-columns")).toBe("repeat(2, minmax(0, 1fr))");
  });

  it(`Simple: the move pad's arrows never go below ${SIMPLE_ARROW_MIN}px, whatever sits above them`, () => {
    const slot = `${SHOW} .rr-play-ctl > .rr-pad-slot`;
    const floor = last(lobby, slot, "min-height");
    // The pad is a square as wide as min(slot width, slot height): three arrows and two gaps.
    for (const [state, gap] of [
      [SHOW, last(lobby, SHOW, "--_pad-gap")],
      [`${SHOW}.has-reveal-bar`, last(acts, `${SHOW}.has-reveal-bar`, "--_pad-gap")],
    ] as const) {
      expect(gap, state).toMatch(/px$/);
      const arrow = (px(floor, { "--_pad-gap": gap }) - 2 * px(gap, {})) / 3;
      expect(arrow, `${state}: ${floor} with ${gap} gaps`).toBeGreaterThanOrEqual(SIMPLE_ARROW_MIN);
    }
    expect(last(lobby, `${SHOW} .rr-pad`, "gap")).toBe("var(--_pad-gap)");
  });

  it(`Full: the move ring never goes below ${FULL_RING_MIN}px, whatever sits above it`, () => {
    // The ring is as tall as its wrap's content box (border-box: min-height less the top arrow's padding) less the
    // 18px the top arrow overhangs, once the wrap is short (the `@container (max-height: 270px)` rule).
    const wrap = last(lobby, `${SHOW} .rr-play-ctl > .rr-ring-wrap`, "min-height");
    const pad = last(lobby, ".rr-ring-wrap", "padding-top");
    const overhang = /100cqh - (\d+)px/.exec(blockOf(lobby, "@container (max-height: 270px)"))?.[1];
    expect(overhang).toBeDefined();
    expect(px(wrap, {}) - px(pad, {}) - Number(overhang), `${wrap} - ${pad} - ${overhang}px`).toBeGreaterThanOrEqual(FULL_RING_MIN);
  });

  it("the banner's second line (e.g. `Your pick: <a 140-character answer>`) holds to one line, so it can't push the controls down", () => {
    const sub = ".rr-show-banner.has-line .rr-show-banner-text span";
    expect(last(acts, sub, "white-space")).toBe("nowrap");
    expect(last(acts, sub, "overflow")).toBe("hidden");
    expect(last(acts, sub, "text-overflow")).toBe("ellipsis");
  });

  it("the reveal line is capped by screen height: 3 lines on a tall phone, 2 at 740px tall or less, ending in an ellipsis", () => {
    const line = ".rr-show-banner.has-line .rr-show-banner-text strong";
    expect(last(acts, line, "-webkit-line-clamp")).toBe("3");
    expect(last(acts, line, "-webkit-line-clamp", "(max-height: 740px)")).toBe("2");
    expect(last(acts, line, "overflow")).toBe("hidden");
  });
});
