/**
 * PR #153 / DER-72: browser-free geometry for the roomy (big-type) TV question cards (Receipts, Hot Seat vote).
 *
 * A roomy card sizes everything from one fluid unit `fl` (`fluidUnit`: one 1080p pixel at 1920×1080 at fit 1), so its height at any viewport is a sum of `clamp(floor, fl·k, cap)` boxes plus wrapped text. These
 * helpers estimate that height conservatively (glyph widths are upper bounds measured from the bundled Fredoka /
 * Nunito fonts, so a real line holds at least as many characters as the model assumes), and each card picks the
 * largest `fit` whose height fits every viewport's budget. A card that fits none keeps the standard sizing.
 */

export interface Viewport {
  readonly w: number;
  readonly h: number;
}

/** Every TV / browser size a roomy card is checked at: laptop, 801px (just past the 800px short-screen breakpoint), 1080p, 1440p, 4K. */
export const ROOMY_VIEWPORTS: readonly Viewport[] = [
  { w: 1280, h: 720 },
  { w: 1280, h: 801 },
  { w: 1366, h: 768 },
  { w: 1440, h: 900 },
  { w: 1600, h: 900 },
  { w: 1920, h: 900 },
  { w: 1920, h: 1080 },
  { w: 2560, h: 1440 },
  { w: 3840, h: 2160 },
];

/**
 * The roomy scales tried, largest first. `fit` scales only the growth past 1280×720 (`fluidUnit`), so a laptop card
 * is the same at every fit; 0.4 keeps a 1080p question at the standard card's 40px and still grows a 4K card 1.8× past 1280×720.
 */
export const ROOMY_FITS: readonly number[] = [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4];

/**
 * PR #153: the roomy scales tried on a wide screen (`isTv`), largest first: there `fl` is `tvFit × min(0.5625vw, 1vh)`
 * (`tvFit` 1080p pixels per 1080p pixel). The floor, 1.05, keeps every roomy size past the standard card's at 1080p
 * (the tightest, the Receipts plate and the Hot Seat sign, round and progress pill, are ≥ 1.01× there); a card that
 * fits none keeps the standard sizing everywhere.
 */
export const TV_FITS: readonly number[] = [2, 1.9, 1.8, 1.7, 1.6, 1.5, 1.45, 1.4, 1.35, 1.3, 1.25, 1.2, 1.15, 1.1, 1.05];

/**
 * PR #153: on a 16:9 TV the act camera (`ACT_CAMERA` + `tierCamera`) draws the island (deck, grass rim, cliff and the
 * act cloud ledge) left of 59.3% of the screen width at every deck tier, and a chibi standing on its tip left of
 * 59.3% on the party tiers (≤ 16 players; `roomyDeck.testing.ts` re-projects them all); everything right of that is
 * open sky down to the bottom edge. A roomy card's zone starts at 60%, so it takes the whole height of that sky and
 * never covers the deck, whatever its height.
 */
export const DECK_CLEAR_LEFT = 0.6;

/** The act stage zone (acts.css `.rr-tv-act-zone`): 24px from the top and bottom, 26px from the right. */
export const ZONE_TOP = 24;
export const ZONE_BOTTOM = 24;
export const ZONE_RIGHT = 26;
/**
 * A roomy card's zone width (acts.css `.rr-tv-act-zone:has(...)`): min(52vw, 2400px), and on a TV (`isTv`) the sky
 * right of the deck, `calc(40vw - 26px)` (its left edge at `DECK_CLEAR_LEFT`).
 */
export const roomyZoneWidth = (v: Viewport) => (isTv(v) ? (1 - DECK_CLEAR_LEFT) * v.w - ZONE_RIGHT : Math.min(0.52 * v.w, 2400));

/** `fl` at 1280×720, where every roomy card is the same whatever its fit. */
export const FIT_KNEE = 7.2;
/**
 * The unit the roomy sizes grow with, as the CSS writes it: `calc(7.2px + fit × (min(0.5625vw, 1vh) − 7.2px))`. At
 * fit 1 it is one 1080p pixel at 1920×1080 (min(vw·9/16, vh)); a smaller fit grows it more slowly past 1280×720.
 * On a TV (`isTv`) `fit` is the TV fit and the unit is `fit × min(0.5625vw, 1vh)` (the CSS's TV media block).
 */
export const fluidUnit = (v: Viewport, fit = 1) => {
  const unit = Math.min((0.5625 * v.w) / 100, v.h / 100);
  return isTv(v) ? fit * unit : FIT_KNEE + fit * (unit - FIT_KNEE);
};

/**
 * PR #153 / Codex P1: the TV fit past which a roomy card's chrome (its header plate / marquee pills and its vote or
 * answered footer) stops growing. The question and choices grow to the card's full TV fit (up to 2); the chrome
 * caps at 1.35× (the CSS's `min(var(--*-tv-fit), 1.35)`), still past the standard card at 1080p, so a header or
 * footer row never outgrows the sky column's width.
 */
export const CHROME_TV_FIT = 1.35;
/** The unit a roomy card's chrome grows with at `v` and `fit`: `fluidUnit` with the TV fit capped at `CHROME_TV_FIT`. */
export const chromeUnit = (v: Viewport, fit = 1) => fluidUnit(v, isTv(v) ? Math.min(fit, CHROME_TV_FIT) : fit);

/**
 * How a `flex-wrap: wrap` row lays out boxes `widths` px wide in `width` px with `gap` px between them: greedy, as
 * the browser does (an item that doesn't fit after another starts a new line). Each line lists its item indices.
 */
export function flexLines(widths: readonly number[], width: number, gap: number): number[][] {
  const lines: number[][] = [];
  let used = 0;
  widths.forEach((w, i) => {
    const line = lines[lines.length - 1];
    if (line && used + gap + w <= width) {
      line.push(i);
      used += gap + w;
    } else {
      lines.push([i]);
      used = w;
    }
  });
  return lines;
}

/** A wrapping flex row of boxes (`widths` × `heights`): its lines, its height, and its widest line (px). */
export function flexWrap(widths: readonly number[], heights: readonly number[], width: number, gap: number, rowGap = gap) {
  const lines = flexLines(widths, width, gap);
  const lineWidth = (line: number[]) => line.reduce((a, i) => a + widths[i]!, 0) + (line.length - 1) * gap;
  const height = lines.reduce((a, line) => a + Math.max(...line.map((i) => heights[i]!)), 0) + (lines.length - 1) * rowGap;
  return { lines, height, widest: Math.max(0, ...lines.map(lineWidth)), item: Math.max(0, ...widths) };
}

/** A roomy card's two scales: `fit` (laptops and small browsers, `--*-fit`) and `tv` (`isTv` screens, `--*-tv-fit`). */
export interface RoomyScale {
  readonly fit: number;
  readonly tv: number;
}
/** The scale a roomy card uses at `v`. */
export const fitAt = (scale: RoomyScale, v: Viewport) => (isTv(v) ? scale.tv : scale.fit);

/** `clamp(min, fl·k, max)` in px. */
export type Fluid = readonly [min: number, k: number, max: number];
export const px = ([min, k, max]: Fluid, fl: number) => Math.min(max, Math.max(min, fl * k));

/**
 * True on a 16:9 (or wider) screen at least 1900px wide: a 1080p / 1440p / 4K TV, fullscreen or in a browser window
 * (CSS `@media (min-width: 1900px) and (min-aspect-ratio: 16/9)`). There the act camera draws the island left of
 * `DECK_CLEAR_LEFT` and a roomy card takes the sky right of it.
 */
export const isTv = (v: Viewport) => v.w >= 1900 && v.w * 9 >= v.h * 16;

/** The tallest a roomy card may be when its top sits `top` px below the zone's top: the zone's whole height. */
export function heightBudget(v: Viewport, top = 0): number {
  return v.h - ZONE_TOP - ZONE_BOTTOM - top;
}

/** Line-height `normal` of the display (Fredoka) and body (Nunito) fonts: (ascender + descender) / em. */
export const LH_DISPLAY = 1.21;
export const LH_BODY = 1.364;

/**
 * Upper bounds of a glyph's advance in em for the bold display font (Fredoka W = 0.971em, m = 0.837em, a = 0.58em,
 * space = 0.26em at its default weight, plus headroom for the bold axis). Emoji and other non-Latin text count
 * as 1.3em. The body font (Nunito) runs a little wider: `BODY_WIDTH` scales these.
 */
export function glyphEm(ch: string): number {
  if (ch === " ") return 0.28;
  if (/[iIlj.,:;'!|`()[\]{}"]/.test(ch)) return 0.34;
  if (/[ftrJ1]/.test(ch)) return 0.52;
  if (/[WM@%&]/.test(ch)) return 1.05;
  if (/[mw]/.test(ch)) return 0.92;
  if (/[A-Z0-9?#$+=<>~^_*/\\-]/.test(ch)) return 0.82;
  if (/[a-z]/.test(ch)) return 0.63;
  return (ch.codePointAt(0) ?? 0) >= 0x2000 ? 1.3 : 0.85;
}
export const BODY_WIDTH = 1.12;

const textEm = (s: string, scale: number) => Array.from(s).reduce((sum, ch) => sum + glyphEm(ch), 0) * scale;

/** Width in px of `text` on one line at `fontPx` (conservative). */
export const textWidth = (text: string, fontPx: number, scale = 1) => textEm(text, scale) * fontPx;

/**
 * Lines `text` takes in a box `width` px wide at `fontPx`: greedy word wrap with the conservative glyph widths, and a
 * word longer than the line breaks anywhere (the roomy text boxes set `overflow-wrap: anywhere`). `text-wrap: balance`
 * evens the lines out but never adds one.
 */
export function lineCount(text: string | undefined, width: number, fontPx: number, scale = 1): number {
  if (!text) return 0;
  const max = (width * 0.98) / fontPx; // em per line, with 2% slack for kerning / sub-pixel rounding
  if (max <= 0) return Infinity;
  let lines = 1;
  let used = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const w = textEm(word, scale);
    const space = used > 0 ? glyphEm(" ") * scale : 0;
    if (used + space + w <= max) {
      used += space + w;
      continue;
    }
    if (used > 0) lines += 1;
    used = 0;
    // A word wider than the line breaks anywhere, glyph by glyph.
    for (const ch of Array.from(word)) {
      const g = glyphEm(ch) * scale;
      if (used + g > max && used > 0) {
        lines += 1;
        used = 0;
      }
      used += g;
    }
  }
  return lines;
}

/**
 * True when every word of `text` fits on one line `width` px wide at `fontPx`: a roomy card never breaks a word
 * mid-way (a scale that would is too big for it).
 */
export function wholeWords(text: string | undefined, width: number, fontPx: number, scale = 1): boolean {
  if (!text) return true;
  return text.split(/\s+/).every((word) => textEm(word, scale) * fontPx <= width * 0.98);
}

/**
 * The largest scale for which `fits(viewport, fit)` holds at every viewport: `fit` from `ROOMY_FITS` at the laptop
 * and browser sizes, `tv` from `TV_FITS` at the `isTv` sizes. Null when either finds none (standard sizing).
 */
export function largestFit(fits: (v: Viewport, fit: number) => boolean): RoomyScale | null {
  const pick = (fitsList: readonly number[], vs: readonly Viewport[]) => fitsList.find((fit) => vs.every((v) => fits(v, fit))) ?? null;
  const fit = pick(ROOMY_FITS, ROOMY_VIEWPORTS.filter((v) => !isTv(v)));
  const tv = pick(TV_FITS, ROOMY_VIEWPORTS.filter(isTv));
  return fit === null || tv === null ? null : { fit, tv };
}
