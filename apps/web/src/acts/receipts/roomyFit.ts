/**
 * PR #153 / DER-72: the roomy Receipts card's height model (acts.css `.rr-receipts[data-roomy]`). `roomyReceiptsFit`
 * picks the largest `--rr-fit` (laptops) and `--rr-tv-fit` (16:9 TVs) whose card fits the stage zone at every
 * `ROOMY_VIEWPORTS` size (on a TV, the sky right of the 3D deck: `DECK_CLEAR_LEFT`) without breaking a word. `receiptsRoomy.test.tsx` pins these numbers to the CSS.
 */
import type { ShowPrompt } from "@rewind-rumble/protocol";
import { BODY_WIDTH, chromeUnit, flexWrap, fluidUnit, heightBudget, isTv, largestFit, LH_BODY, LH_DISPLAY, lineCount, px, roomyZoneWidth, textWidth, wholeWords, type Fluid, type RoomyScale, type Viewport } from "../shared/roomyFit";
import { KIND_HINT } from "./quiz";

/**
 * Every roomy size, as acts.css writes it: `clamp(min, calc(var(--rr-fl) * k), max)`. Floors are at least the
 * standard card's 1280×720 sizes; caps sit past a 4K TV at the largest TV fit (2 × 21.6px).
 */
export const RC_ROOMY = {
  pad: [16, 2.6, 115],
  face: [36, 4.2, 185],
  choiceFont: [19, 3.2, 141],
  /** The choice type on a TV (`isTv`): acts.css sets a bigger `--rc-font` there. */
  choiceFontTv: [19, 3.6, 159],
  gap: [12, 1.8, 80],
  caseGap: [12, 1.6, 71],
  plate: [18.5, 2.4, 106],
  title: [26, 5.4, 238],
  body: [17, 2.7, 119],
  choicesGap: [10, 1.3, 58],
  choiceMinHeight: [54, 7, 308],
  choicePadY: [8, 0.95, 42],
  choicePadR: [14, 1.5, 66],
  choiceBorder: [3.5, 0.37, 17],
  answered: [20, 2.8, 124],
  answeredPadY: [6, 0.75, 33],
  answeredPadR: [16, 2, 88],
  answeredPadL: [12, 1.5, 66],
} as const satisfies Record<string, Fluid>;

/** A choice column holds letter + face + a whole-word name: `minmax(min(100%, font × 12.5), 1fr)`. */
export const RC_COLUMN_EM = 12.5;
/**
 * PR #153: in a TV's sky column a choice column only needs its name's 7em floor (#100): the name takes its own row
 * under the letter and face, and the fit check keeps every name whole.
 */
export const RC_TV_COLUMN_EM = 7;
const CARD_BORDER = 5;
const TITLE_LINE = 1.1;
const CHOICE_LINE = 1.15;

/** The choice type's size at `v`: bigger on a TV. */
export const rcChoiceFont = (v: Viewport): Fluid => (isTv(v) ? RC_ROOMY.choiceFontTv : RC_ROOMY.choiceFont);

/** The roomy choice grid at `fl`: how many columns, and how wide each is. */
export function receiptsColumns(v: Viewport, fl: number, n: number): { cols: number; colWidth: number; inner: number } {
  const inner = roomyZoneWidth(v) - 2 * px(RC_ROOMY.pad, fl) - 2 * CARD_BORDER;
  const gap = px(RC_ROOMY.choicesGap, fl);
  const min = Math.min(inner, px(rcChoiceFont(v), fl) * (isTv(v) ? RC_TV_COLUMN_EM : RC_COLUMN_EM));
  const cols = Math.max(1, Math.min(n, Math.floor((inner + gap) / (min + gap))));
  return { cols, colWidth: (inner - (cols - 1) * gap) / cols, inner };
}

/**
 * PR #153 / Codex P1: the chrome sizes (the plate and the answered counter). They grow with `--rr-chrome-fl`
 * (`chromeUnit`: the TV fit capped at `CHROME_TV_FIT`), not `--rr-fl`.
 */
export const RC_CHROME = ["plate", "answered", "answeredPadY", "answeredPadR", "answeredPadL"] as const satisfies readonly (keyof typeof RC_ROOMY)[];
/** The answered counter shows at most this many faces (quiz.tsx `AnsweredCounter`), each 30px, 18px apart (acts.css). */
export const RC_MAX_FACES = 10;
export const RC_FACE_STEP = 18;
/** The worst-case round plate: Receipts has at most 8 rounds (crates/server/src/show.rs `MAX_RECEIPTS_ROUNDS`). */
export const RC_WORST_ROUND = "Round 8 / 8";

/** The card's content width (inside its padding and border) at `v` and `fit`. */
export const receiptsInner = (v: Viewport, fit: number) => roomyZoneWidth(v) - 2 * px(RC_ROOMY.pad, fluidUnit(v, fit)) - 2 * CARD_BORDER;

/**
 * The ink plate (`flex-wrap: wrap`, 10px / 14px gaps; its negative margin and padding cancel, so it spans `inner`) at
 * `v` and `fit`: the 22px icon + "Receipts!" (display type at 1.15em, 0.02em tracking), `RC_WORST_ROUND`, and the
 * kind hint pill (12px side padding).
 */
export function receiptsPlate(prompt: ShowPrompt, v: Viewport, fit: number) {
  const pf = px(RC_ROOMY.plate, chromeUnit(v, fit));
  const act = "Receipts!";
  const widths = [22 + 8 + textWidth(act, 1.15 * pf) + 0.02 * 1.15 * pf * act.length, textWidth(RC_WORST_ROUND, pf, BODY_WIDTH)];
  const heights = [Math.max(22, 1.15 * pf * LH_DISPLAY), pf * LH_BODY];
  const hint = KIND_HINT[prompt.kind];
  if (hint) {
    widths.push(textWidth(hint, pf, BODY_WIDTH) + 24);
    heights.push(pf * LH_BODY + 4);
  }
  return flexWrap(widths, heights, receiptsInner(v, fit), 14, 10);
}

/**
 * The answered counter (`flex-wrap: wrap`, 10px gaps, 3px border) at `v` and `fit`: the 22px icon, the worst-case
 * "88 / 88 answered" (its count at 1.2em) and up to `RC_MAX_FACES` 30px faces `RC_FACE_STEP` apart. `inner` is the box's
 * content width: the card's less its fluid side padding and border.
 */
export function receiptsAnswered(v: Viewport, fit: number) {
  const c = chromeUnit(v, fit);
  const a = px(RC_ROOMY.answered, c);
  const inner = receiptsInner(v, fit) - px(RC_ROOMY.answeredPadL, c) - px(RC_ROOMY.answeredPadR, c) - 6;
  const widths = [22, textWidth("88", 1.2 * a, BODY_WIDTH) + textWidth(" / 88 answered", a, BODY_WIDTH), 30 + (RC_MAX_FACES - 1) * RC_FACE_STEP];
  const heights = [22, 1.2 * a * LH_BODY, 30];
  const row = flexWrap(widths, heights, inner, 10);
  return { ...row, inner, height: row.height + 2 * px(RC_ROOMY.answeredPadY, c) + 6 };
}

/** PR #153 / Codex P1: true when no plate or answered-counter box (or wrapped line of them) is wider than its row. */
export function receiptsChromeFits(prompt: ShowPrompt, v: Viewport, fit: number): boolean {
  const inner = receiptsInner(v, fit);
  const plate = receiptsPlate(prompt, v, fit);
  const answered = receiptsAnswered(v, fit);
  return plate.item <= inner && plate.widest <= inner && answered.item <= answered.inner && answered.widest <= answered.inner;
}

/** The roomy open card's height in px at `v` and `fit` (plate, question, body, choices, answered counter). */
export function receiptsRoomyHeight(prompt: ShowPrompt, v: Viewport, fit: number): number {
  const fl = fluidUnit(v, fit);
  const s = (f: Fluid) => px(f, fl);
  const pad = s(RC_ROOMY.pad);
  const { cols, colWidth, inner } = receiptsColumns(v, fl, prompt.choices.length);

  // The ink plate (12px padding; its negative margin takes the card's top padding): icon + act, round, kind hint.
  const plate = 24 + receiptsPlate(prompt, v, fit).height;

  // The case: title, body (60ch wide at most), the choice grid; `caseGap` apart.
  const t = s(RC_ROOMY.title);
  const caseParts = [lineCount(prompt.title, inner, t) * t * TITLE_LINE];
  if (prompt.body) {
    const b = s(RC_ROOMY.body);
    caseParts.push(lineCount(prompt.body, Math.min(inner, 60 * 0.62 * b), b, BODY_WIDTH) * b * LH_BODY);
  }
  const f = s(rcChoiceFont(v));
  const padY = s(RC_ROOMY.choicePadY);
  const border = s(RC_ROOMY.choiceBorder);
  const letter = 1.75 * 0.85 * f + 6;
  const choice = (label: string, face: boolean) => {
    const content = colWidth - 2 * border - padY - s(RC_ROOMY.choicePadR);
    const lead = letter + 12 + (face ? s(RC_ROOMY.face) + 12 : 0);
    const leadH = Math.max(letter, face ? s(RC_ROOMY.face) : 0);
    // The label keeps a 7em floor (#100): with less room beside the badges it wraps onto its own row.
    const beside = content - lead >= Math.min(content, 7 * f);
    const text = (w: number) => lineCount(label, w, f) * f * CHOICE_LINE;
    const h = beside ? Math.max(leadH, text(content - lead)) : leadH + 12 + text(content);
    return Math.max(s(RC_ROOMY.choiceMinHeight), h + 2 * padY + 2 * border);
  };
  const heights = prompt.choices.map((c) => choice(c.label, !!c.memberId));
  const rows: number[] = [];
  for (let i = 0; i < heights.length; i += cols) rows.push(Math.max(...heights.slice(i, i + cols)));
  caseParts.push(rows.reduce((a, b) => a + b, 0) + (rows.length - 1) * s(RC_ROOMY.choicesGap));
  const caseH = caseParts.reduce((a, b) => a + b, 0) + (caseParts.length - 1) * s(RC_ROOMY.caseGap);

  // The answered counter: fluid padding, 3px border, 30px faces; wrapped.
  const answered = receiptsAnswered(v, fit).height;

  return 2 * CARD_BORDER + plate + caseH + answered + 2 * s(RC_ROOMY.gap) + pad;
}

/** True when no word of the question, body or a choice name has to break mid-way at `v` and `fit`. */
export function receiptsWholeWords(prompt: ShowPrompt, v: Viewport, fit: number): boolean {
  const fl = fluidUnit(v, fit);
  const s = (f: Fluid) => px(f, fl);
  const { colWidth, inner } = receiptsColumns(v, fl, prompt.choices.length);
  const b = s(RC_ROOMY.body);
  const f = s(rcChoiceFont(v));
  // A name sits beside its letter (and face) when that leaves it its 7em floor (#100), else on its own row.
  const content = colWidth - 2 * s(RC_ROOMY.choiceBorder) - s(RC_ROOMY.choicePadY) - s(RC_ROOMY.choicePadR);
  const letter = 1.75 * 0.85 * f + 6;
  const labelWidth = (face: boolean) => {
    const beside = content - (letter + 12 + (face ? s(RC_ROOMY.face) + 12 : 0));
    return beside >= Math.min(content, 7 * f) ? beside : content;
  };
  return (
    wholeWords(prompt.title, inner, s(RC_ROOMY.title)) &&
    wholeWords(prompt.body, Math.min(inner, 60 * 0.62 * b), b, BODY_WIDTH) &&
    prompt.choices.every((c) => wholeWords(c.label, labelWidth(!!c.memberId), f))
  );
}

/**
 * True when the roomy card fits `v` at `fit`: inside the stage zone (on a TV, the sky right of the 3D deck), with
 * every word whole and no plate or counter box clipped.
 */
export function receiptsRoomyFits(prompt: ShowPrompt, v: Viewport, fit: number): boolean {
  return receiptsRoomyHeight(prompt, v, fit) <= heightBudget(v) && receiptsWholeWords(prompt, v, fit) && receiptsChromeFits(prompt, v, fit);
}

/** The largest roomy scales this open card fits at every checked viewport, or null (it keeps the standard sizing). */
export function roomyReceiptsFit(prompt: ShowPrompt): RoomyScale | null {
  return largestFit((v, fit) => receiptsRoomyFits(prompt, v, fit));
}
