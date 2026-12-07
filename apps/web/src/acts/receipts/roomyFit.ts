/**
 * PR #153 / DER-72: the roomy Receipts card's height model (acts.css `.rr-receipts[data-roomy]`). `roomyReceiptsFit`
 * picks the largest `--rr-fit` whose card fits the stage zone at every `ROOMY_VIEWPORTS` size and, on a 16:9 TV, stays
 * above the 3D deck (`DECK_CLEAR_BOTTOM`). `receiptsRoomy.test.tsx` pins these numbers to the CSS.
 */
import type { ShowPrompt } from "@rewind-rumble/protocol";
import { BODY_WIDTH, fluidUnit, heightBudget, largestFit, LH_BODY, lineCount, px, roomyZoneWidth, textWidth, type Fluid, type Viewport } from "../shared/roomyFit";
import { KIND_HINT } from "./quiz";

/** Every roomy size, as acts.css writes it: `clamp(min, calc(var(--rr-fl) * k), max)`. */
export const RC_ROOMY = {
  pad: [16, 2.6, 60],
  face: [36, 4.2, 96],
  choiceFont: [19, 3.2, 72],
  gap: [12, 1.8, 40],
  caseGap: [12, 1.6, 36],
  plate: [16, 2.9, 64],
  title: [26, 5.4, 120],
  body: [17, 2.7, 60],
  choicesGap: [10, 1.3, 30],
  choiceMinHeight: [54, 7, 160],
  choicePadY: [8, 0.95, 22],
  choicePadR: [14, 1.5, 34],
  choiceBorder: [3.5, 0.37, 8],
  answered: [17, 2.6, 58],
  answeredPadY: [6, 0.75, 16],
} as const satisfies Record<string, Fluid>;

/** A choice column holds letter + face + a whole-word name: `minmax(min(100%, font × 12.5), 1fr)`. */
export const RC_COLUMN_EM = 12.5;
const CARD_BORDER = 5;
const TITLE_LINE = 1.1;
const CHOICE_LINE = 1.15;

/** The roomy choice grid at `fl`: how many columns, and how wide each is. */
export function receiptsColumns(v: Viewport, fl: number, n: number): { cols: number; colWidth: number; inner: number } {
  const inner = roomyZoneWidth(v) - 2 * px(RC_ROOMY.pad, fl) - 2 * CARD_BORDER;
  const gap = px(RC_ROOMY.choicesGap, fl);
  const min = Math.min(inner, px(RC_ROOMY.choiceFont, fl) * RC_COLUMN_EM);
  const cols = Math.max(1, Math.min(n, Math.floor((inner + gap) / (min + gap))));
  return { cols, colWidth: (inner - (cols - 1) * gap) / cols, inner };
}

/** The roomy open card's height in px at `v` and `fit` (plate, question, body, choices, answered counter). */
export function receiptsRoomyHeight(prompt: ShowPrompt, v: Viewport, fit: number): number {
  const fl = fluidUnit(v, fit);
  const s = (f: Fluid) => px(f, fl);
  const pad = s(RC_ROOMY.pad);
  const { cols, colWidth, inner } = receiptsColumns(v, fl, prompt.choices.length);

  // The ink plate (12px padding; its negative margin takes the card's top padding): icon + act, round, kind hint.
  const pf = s(RC_ROOMY.plate);
  const plateWidth = (text: string) => textWidth(text, pf, BODY_WIDTH);
  const plateItems = [22 + 6 + plateWidth("Receipts!"), plateWidth("Round 10 / 10"), plateWidth(KIND_HINT[prompt.kind] ?? "") + 24];
  const plateRows = plateItems.reduce((acc, w) => (acc.used + 14 + w > inner ? { rows: acc.rows + 1, used: w } : { rows: acc.rows, used: acc.used + 14 + w }), { rows: 1, used: -14 }).rows;
  const plate = 24 + plateRows * (pf * LH_BODY + 4) + (plateRows - 1) * 10;

  // The case: title, body (60ch wide at most), the choice grid; `caseGap` apart.
  const t = s(RC_ROOMY.title);
  const caseParts = [lineCount(prompt.title, inner, t) * t * TITLE_LINE];
  if (prompt.body) {
    const b = s(RC_ROOMY.body);
    caseParts.push(lineCount(prompt.body, Math.min(inner, 60 * 0.62 * b), b, BODY_WIDTH) * b * LH_BODY);
  }
  const f = s(RC_ROOMY.choiceFont);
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

  // The answered counter: fluid padding, 3px border, 30px faces.
  const answered = Math.max(30, 22, s(RC_ROOMY.answered) * LH_BODY) + 2 * s(RC_ROOMY.answeredPadY) + 6;

  return 2 * CARD_BORDER + plate + caseH + answered + 2 * s(RC_ROOMY.gap) + pad;
}

/** True when the roomy card fits `v` at `fit`: inside the stage zone, and above the 3D deck on a TV. */
export function receiptsRoomyFits(prompt: ShowPrompt, v: Viewport, fit: number): boolean {
  return receiptsRoomyHeight(prompt, v, fit) <= heightBudget(v);
}

/** The largest roomy scale this open card fits at every checked viewport, or null (it keeps the standard sizing). */
export function roomyReceiptsFit(prompt: ShowPrompt): number | null {
  return largestFit((v, fit) => receiptsRoomyFits(prompt, v, fit));
}
