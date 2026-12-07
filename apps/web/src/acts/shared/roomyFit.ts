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
 * On a 16:9 TV (1080p and up) the act camera (`ACT_CAMERA` + `tierCamera`) draws the playable deck's right corner at
 * 59.8% of the screen height for every deck tier (646px at 1080p, 1292px at 4K; `roomyFit.test.ts` re-projects it).
 * A roomy card's bottom edge stays above 57% of the height, so the card never covers that corner or the deck below it.
 */
export const DECK_CLEAR_BOTTOM = 0.57;

/** The act stage zone (acts.css `.rr-tv-act-zone`): 24px from the top and bottom, 26px from the right. */
export const ZONE_TOP = 24;
export const ZONE_BOTTOM = 24;
export const ZONE_RIGHT = 26;
/** A roomy card's zone width (acts.css `.rr-tv-act-zone:has(...)`): min(52vw, 2400px). */
export const roomyZoneWidth = (v: Viewport) => Math.min(0.52 * v.w, 2400);

/** `fl` at 1280×720, where every roomy card is the same whatever its fit. */
export const FIT_KNEE = 7.2;
/**
 * The unit the roomy sizes grow with, as the CSS writes it: `calc(7.2px + fit × (min(0.5625vw, 1vh) − 7.2px))`. At
 * fit 1 it is one 1080p pixel at 1920×1080 (min(vw·9/16, vh)); a smaller fit grows it more slowly past 1280×720.
 */
export const fluidUnit = (v: Viewport, fit = 1) => FIT_KNEE + fit * (Math.min((0.5625 * v.w) / 100, v.h / 100) - FIT_KNEE);

/** `clamp(min, fl·k, max)` in px. */
export type Fluid = readonly [min: number, k: number, max: number];
export const px = ([min, k, max]: Fluid, fl: number) => Math.min(max, Math.max(min, fl * k));

/** True on a 16:9 (or wider) TV at 1080p or more, where the act camera frames the deck as on the big screen. */
export const isTv = (v: Viewport) => v.h >= 1080 && v.w / v.h >= 16 / 9 - 0.01;

/**
 * The tallest a roomy card may be when its top sits `top` px below the zone's top: the zone's height, and on a TV
 * also the deck-clear line.
 */
export function heightBudget(v: Viewport, top = 0): number {
  const zone = v.h - ZONE_TOP - ZONE_BOTTOM - top;
  return isTv(v) ? Math.min(zone, DECK_CLEAR_BOTTOM * v.h - ZONE_TOP - top) : zone;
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

/** The largest fit in `ROOMY_FITS` for which `fits(viewport, fit)` holds at every viewport, or null for none. */
export function largestFit(fits: (v: Viewport, fit: number) => boolean): number | null {
  for (const fit of ROOMY_FITS) if (ROOMY_VIEWPORTS.every((v) => fits(v, fit))) return fit;
  return null;
}
