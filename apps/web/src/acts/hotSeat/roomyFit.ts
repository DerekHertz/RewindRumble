/**
 * PR #153 / DER-72: the roomy Hot Seat vote card's height model (hotSeat.css `[data-step="vote"][data-roomy]`).
 * `roomyVoteFit` picks the largest `--hs-fit` (laptops) and `--hs-tv-fit` (16:9 TVs) whose card fits the stage zone
 * at every `ROOMY_VIEWPORTS` size (on a TV, the sky right of the 3D deck: `DECK_CLEAR_LEFT`) without breaking a word. `hotSeatRoomy.test.tsx` pins these numbers to the CSS.
 */
import type { ShowPrompt } from "@rewind-rumble/protocol";
import { BODY_WIDTH, fluidUnit, heightBudget, largestFit, LH_BODY, LH_DISPLAY, lineCount, px, roomyZoneWidth, wholeWords, type Fluid, type RoomyScale, type Viewport } from "../shared/roomyFit";

/**
 * Every roomy size, as hotSeat.css writes it: `clamp(min, calc(var(--hs-fl) * k), max)`. Floors are at least the
 * standard card's 1280×720 sizes; caps sit past a 4K TV at the largest TV fit (2 × 21.6px).
 */
export const HS_ROOMY = {
  padY: [16, 1.8, 80],
  padX: [18, 2.6, 115],
  gap: [8, 1.2, 53],
  sign: [18.5, 2.1, 93],
  kind: [16.5, 1.9, 84],
  round: [18, 2.1, 93],
  question: [24, 4.6, 203],
  body: [16, 2.5, 110],
  quote: [20, 3.6, 159],
  option: [17, 2.8, 124],
  authorName: [15, 2.4, 106],
  progress: [19.5, 2.2, 97],
  hint: [16.5, 2.2, 97],
  sidesGap: [10, 1.3, 58],
  side: [23, 3, 132],
  vs: [46, 6.4, 282],
  nomineeRowGap: [8, 1, 44],
  nomineeColGap: [8, 1.2, 53],
  nominee: [16, 2.7, 119],
  face: [44, 5.6, 247],
} as const satisfies Record<string, Fluid>;

/** Line heights the roomy card sets (hotSeat.css). */
export const HS_LINE = { question: 1.1, body: 1.25, quote: 1.2, option: 1.2, feud: 1.15, side: 1.2, nominee: 1.2, authorName: 1.1 } as const;

const BORDER = 4; // the panel's border
const BADGE_BORDER = 6; // a 3px-bordered letter badge or chip, both sides
/** A choice letter badge: 1.7em of 0.85em type, plus its border. */
const letter = (font: number) => 1.7 * 0.85 * font + BADGE_BORDER;

/** The roomy panel's width at `v`: the stage zone less the panel's right inset (hotSeat.css). */
export function hotSeatCardWidth(v: Viewport): number {
  return Math.max(460, roomyZoneWidth(v) - Math.min(36, Math.max(18, 0.022 * v.w)));
}

/** The roomy vote card's height in px at `v` and `fit` (marquee, question, body, quote, board, footer). */
export function hotSeatRoomyHeight(prompt: ShowPrompt, v: Viewport, fit: number): number {
  const fl = fluidUnit(v, fit);
  const s = (f: Fluid) => px(f, fl);
  const cardW = hotSeatCardWidth(v);
  const inner = cardW - 2 * s(HS_ROOMY.padX) - 2 * BORDER;
  const parts: number[] = [];

  // Marquee: the sign plate (6 + 7px padding, 3.5px border), the kind pill (5px padding), the round count.
  parts.push(Math.max(s(HS_ROOMY.sign) * LH_DISPLAY + 13 + 7, s(HS_ROOMY.kind) * LH_DISPLAY + 10, s(HS_ROOMY.round) * LH_DISPLAY));

  const q = s(HS_ROOMY.question);
  parts.push(2 + lineCount(prompt.title, inner, q) * q * HS_LINE.question);

  if (prompt.body) {
    const b = s(HS_ROOMY.body);
    parts.push(-4 + lineCount(prompt.body, inner, b, BODY_WIDTH) * b * HS_LINE.body);
  }

  if (prompt.kind === "who_wrote_that" && prompt.quote) {
    const qf = s(HS_ROOMY.quote);
    const padL = Math.min(70, Math.max(52, 0.046 * v.w));
    const padR = Math.min(26, Math.max(18, 0.018 * v.w));
    const padT = Math.min(22, Math.max(14, 0.02 * v.h));
    const padB = Math.min(16, Math.max(12, 0.016 * v.h));
    const caption = Math.min(15, Math.max(13, 0.01 * v.w)) * 1.25 * LH_BODY;
    parts.push(2 + 2 * BORDER + padT + padB + lineCount(prompt.quote, inner - padL - padR - 2 * BORDER, qf) * qf * HS_LINE.quote + 6 + caption);
  }

  parts.push(boardHeight(prompt, v, fl, inner));

  // Footer: the "n / N voted" pill (6px padding, its count at 1.2em), 34px pips, the write-in hint; 40px tall at least.
  parts.push(Math.max(40, 1.2 * s(HS_ROOMY.progress) * LH_DISPLAY + 12, 34, s(HS_ROOMY.hint) * LH_BODY));

  return 2 * BORDER + 2 * s(HS_ROOMY.padY) + parts.reduce((a, b) => a + b, 0) + (parts.length - 1) * s(HS_ROOMY.gap);
}

function boardHeight(prompt: ShowPrompt, v: Viewport, fl: number, inner: number): number {
  const s = (f: Fluid) => px(f, fl);
  const labels = prompt.choices.map((c) => c.label);
  if (prompt.kind === "wyr" && labels.length === 2) {
    // Side A · VS · Side B: each side a column of its letter and its label (14 / 16px padding, 3.5px border).
    const vs = s(HS_ROOMY.vs);
    const f = s(HS_ROOMY.side);
    const sideW = (inner - vs - 2 * s(HS_ROOMY.sidesGap)) / 2;
    const side = (label: string) => 14 + 16 + 7 + letter(f) + 8 + lineCount(label, sideW - 32 - 7, f) * f * HS_LINE.side;
    return Math.max(vs, ...labels.map(side));
  }
  if (prompt.kind === "most_likely") {
    // Two columns of nominee chips: face + name (4 / 14 / 4 / 4px padding, 3px border, 8px gap).
    const face = s(HS_ROOMY.face);
    const f = s(HS_ROOMY.nominee);
    const colW = (inner - s(HS_ROOMY.nomineeColGap)) / 2;
    const chip = (label: string) => BADGE_BORDER + 8 + Math.max(face, lineCount(label, colW - BADGE_BORDER - 18 - face - 8, f) * f * HS_LINE.nominee);
    const rows: number[] = [];
    for (let i = 0; i < labels.length; i += 2) rows.push(Math.max(...labels.slice(i, i + 2).map(chip)));
    return rows.reduce((a, b) => a + b, 0) + (rows.length - 1) * s(HS_ROOMY.nomineeRowGap);
  }
  if (prompt.kind === "who_wrote_that") {
    // Four tiles: a 52px face over the name (14 / 6 / 10px padding, 3.5px border, 6px gap).
    const f = s(HS_ROOMY.authorName);
    const tileW = (inner - 3 * 10) / 4;
    return Math.max(...labels.map((l) => 14 + 10 + 7 + 52 + 6 + lineCount(l, tileW - 12 - 7, f) * f * HS_LINE.authorName));
  }
  const f = s(HS_ROOMY.option);
  if (prompt.kind === "survey_says") {
    // The hidden feud board: 10px padding, 4px border, 8px row gap; a row is letter · answer · "?" plate.
    const plateW = Math.max(2.2 * 1.15 * f, 1.15 * f) + 20 + BADGE_BORDER;
    const labelW = inner - 2 * 10 - 2 * BORDER - 18 - BADGE_BORDER - letter(f) - plateW - 2 * 12;
    const row = (l: string) => Math.max(52, BADGE_BORDER + 12 + Math.max(letter(f), lineCount(l, labelW, f) * f * HS_LINE.feud, 1.15 * f * LH_DISPLAY + 12));
    return 2 * 10 + 2 * BORDER + labels.map(row).reduce((a, b) => a + b, 0) + (labels.length - 1) * 8;
  }
  // Lettered options (8 / 14 / 8 / 10px padding, 3px border, 12px gap), 8px apart.
  const labelW = inner - 24 - BADGE_BORDER - letter(f) - 12;
  const row = (l: string) => 16 + BADGE_BORDER + Math.max(letter(f), lineCount(l, labelW, f) * f * HS_LINE.option);
  return labels.map(row).reduce((a, b) => a + b, 0) + (labels.length - 1) * 8;
}

/** True when no word of the question, body, quote or a choice has to break mid-way at `v` and `fit`. */
export function hotSeatWholeWords(prompt: ShowPrompt, v: Viewport, fit: number): boolean {
  const fl = fluidUnit(v, fit);
  const s = (f: Fluid) => px(f, fl);
  const inner = hotSeatCardWidth(v) - 2 * s(HS_ROOMY.padX) - 2 * BORDER;
  const words = (texts: readonly (string | undefined)[], width: number, font: number, scale = 1) => texts.every((t) => wholeWords(t, width, font, scale));
  if (!words([prompt.title], inner, s(HS_ROOMY.question)) || !words([prompt.body], inner, s(HS_ROOMY.body), BODY_WIDTH)) return false;
  if (prompt.kind === "who_wrote_that" && prompt.quote) {
    const padL = Math.min(70, Math.max(52, 0.046 * v.w));
    const padR = Math.min(26, Math.max(18, 0.018 * v.w));
    if (!words([prompt.quote], inner - padL - padR - 2 * BORDER, s(HS_ROOMY.quote))) return false;
  }
  const labels = prompt.choices.map((c) => c.label);
  if (prompt.kind === "wyr" && labels.length === 2) {
    const f = s(HS_ROOMY.side);
    return words(labels, (inner - s(HS_ROOMY.vs) - 2 * s(HS_ROOMY.sidesGap)) / 2 - 32 - 7, f);
  }
  if (prompt.kind === "most_likely") {
    const colW = (inner - s(HS_ROOMY.nomineeColGap)) / 2;
    return words(labels, colW - BADGE_BORDER - 18 - s(HS_ROOMY.face) - 8, s(HS_ROOMY.nominee));
  }
  if (prompt.kind === "who_wrote_that") return words(labels, (inner - 3 * 10) / 4 - 12 - 7, s(HS_ROOMY.authorName));
  const f = s(HS_ROOMY.option);
  if (prompt.kind === "survey_says") {
    const plateW = Math.max(2.2 * 1.15 * f, 1.15 * f) + 20 + BADGE_BORDER;
    return words(labels, inner - 2 * 10 - 2 * BORDER - 18 - BADGE_BORDER - letter(f) - plateW - 2 * 12, f);
  }
  return words(labels, inner - 24 - BADGE_BORDER - letter(f) - 12, f);
}

/**
 * True when the roomy vote card fits `v` at `fit`: inside the stage zone (on a TV, the sky right of the 3D deck),
 * with every word whole.
 */
export function hotSeatRoomyFits(prompt: ShowPrompt, v: Viewport, fit: number): boolean {
  return hotSeatRoomyHeight(prompt, v, fit) <= heightBudget(v) && hotSeatWholeWords(prompt, v, fit);
}

/** The largest roomy scales this vote card fits at every checked viewport, or null (it keeps the standard sizing). */
export function roomyVoteFit(prompt: ShowPrompt): RoomyScale | null {
  return largestFit((v, fit) => hotSeatRoomyFits(prompt, v, fit));
}

/** DER-72: the most question + body + quote text (code points) a roomy (bigger-type) TV vote card may carry. */
export const ROOMY_PROMPT_CHARS = 140;
/** DER-72: a roomy Most Likely To with 5–8 nominees (4 rows of chips) keeps its text and names shorter. */
export const ROOMY_CROWDED_CHARS = 100;
export const ROOMY_CROWDED_LABEL = 24;
const chars = (s: string | undefined) => (s ? Array.from(s).length : 0);

/**
 * DER-72: the roomy TV scale for a vote card (bigger type across the panel), or null to keep the standard sizing.
 * Long prompts (up to 280 chars), long options or a crowd of choices keep the standard sizing, which is what the
 * #111 / PR #116 fit checks were built against. Within those limits the scale is the largest `roomyVoteFit` finds
 * that keeps the card inside the stage zone at every laptop size and, on a 16:9 TV, in the sky right of the 3D deck.
 */
export function roomyVoteScale(prompt: ShowPrompt): RoomyScale | null {
  const text = chars(prompt.title) + chars(prompt.body) + chars(prompt.quote);
  if (text > ROOMY_PROMPT_CHARS) return null;
  const n = prompt.choices.length;
  if (n === 0 || n > (prompt.kind === "most_likely" ? 8 : 4)) return null;
  // 5–8 nominees take 4 rows of two-column chips: a ≤100-char question and ≤24-char names at most.
  const crowded = n > 4;
  if (crowded && text > ROOMY_CROWDED_CHARS) return null;
  const maxLabel = crowded ? ROOMY_CROWDED_LABEL : prompt.kind === "wyr" && n === 2 ? 60 : 40;
  if (!prompt.choices.every((c) => chars(c.label) <= maxLabel)) return null;
  return roomyVoteFit(prompt);
}

/** DER-72: true when a vote card goes roomy (see `roomyVoteScale`). */
export function roomyVote(prompt: ShowPrompt): boolean {
  return roomyVoteScale(prompt) !== null;
}
