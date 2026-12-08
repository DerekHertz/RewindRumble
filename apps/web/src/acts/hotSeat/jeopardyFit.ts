/**
 * DER-77: browser-free geometry for the Personal Jeopardy stage on the /tv Hot Seat panel (hotSeat.css "DER-77 Personal
 * Jeopardy"). Like the Feud board it keeps the standard (non-roomy) panel, so every size here is the CSS's own
 * `clamp(min, vw|vh, max) × --tv-type-scale`, and text uses the conservative glyph model (`shared/roomyFit.ts`).
 *
 * A clue goes compact (`jeopardyClueCompact`: smaller type) when it would need more than `JP_CLUE_NORMAL_LINES` lines at
 * the normal size, and an answer when it would need more than `JP_ANSWER_NORMAL_LINES`; nothing is line-clamped, and
 * `jeopardyPanelHeight` proves the worst case (a 220-character `W` clue beside a tall photo, revealed with a
 * 160-character `W` answer and 24-character names) fits the panel at 720p, 1080p and 4K. der77.test.tsx pins these
 * numbers to the CSS.
 */
import type { JeopardyPublicState } from "@rewind-rumble/protocol";
import { lineCount, textWidth, type Viewport } from "../shared/roomyFit";
import { feudPanelInner, hsMarqueeHeight, hsPanelHeight, tvTypeScale, FEUD_VIEWPORTS } from "./feudFit";

const clamp = (min: number, value: number, max: number) => Math.min(max, Math.max(min, value));
const vw = (v: Viewport, n: number) => (v.w * n) / 100;
const vh = (v: Viewport, n: number) => (v.h * n) / 100;

/** Uppercase labels carry 0.04em of letter-spacing. */
const CAPS = 1.04;

/** The stage's own gap: clamp(6px, 1vh, 10px) (6px on short screens, which the model over-counts). */
const stageGap = (v: Viewport) => clamp(6, vh(v, 1), 10);

/** The scores row: two team chips (4 / 12px padding, 3.5px border, line-height 1) around the "N clues left" pill. */
export function jeopardyScoresHeight(v: Viewport): number {
  const s = tvTypeScale(v);
  const name = clamp(14, vw(v, 1.15), 18) * s;
  const score = clamp(20, vw(v, 1.8), 28) * s;
  const chip = 8 + 7 + score + 0.25 * name;
  const left = 6 + 6 + clamp(13, vw(v, 1), 16) * s * 1.2;
  return Math.max(chip, left);
}

/** A square's value font (clamp(20px, 2vw, 34px) × scale, line-height 1) and its min-height clamp(44px, 7.2vh, 88px). */
const squareHeight = (v: Viewport) => Math.max(clamp(44, vh(v, 7.2), 88), 6 + 8 + clamp(20, vw(v, 2), 34) * tvTypeScale(v));

/** The board grid: 8px padding, 4px border, 6px gaps; a header row of category titles over three rows of squares. */
export function jeopardyBoardHeight(view: Pick<JeopardyPublicState, "categories">, v: Viewport): number {
  const cols = Math.max(1, view.categories.length);
  const rows = Math.max(1, ...view.categories.map((c) => c.clues.length));
  const colW = (feudPanelInner(v) - 24 - (cols - 1) * 6) / cols;
  const f = clamp(12, vw(v, 1), 17) * tvTypeScale(v);
  const lines = Math.max(1, ...view.categories.map((c) => lineCount(c.title.toUpperCase(), colW - 8, f, CAPS)));
  const header = 10 + lines * f * 1.1;
  return 24 + header + rows * squareHeight(v) + rows * 6;
}

/** A banner pill (6 / 7px padding, 3.5px border, 14px side padding, line-height 1.15) across the stage. */
export function jeopardyBannerHeight(text: string, v: Viewport): number {
  const f = clamp(15, vw(v, 1.3), 20) * tvTypeScale(v);
  return 13 + 7 + lineCount(text, feudPanelInner(v) - 28 - 7, f) * f * 1.15;
}

/** The clue card's padding: clamp(10px, 1.4vh, 16px) top and bottom, clamp(12px, 1.2vw, 18px) at the sides; 4px border. */
const cluePadY = (v: Viewport) => clamp(10, vh(v, 1.4), 16);
const cluePadX = (v: Viewport) => clamp(12, vw(v, 1.2), 18);
const clueInner = (v: Viewport) => feudPanelInner(v) - 8 - 2 * cluePadX(v);
/** With a photo the body splits 1fr (photo) : 2fr (text), 12px apart. */
export const jeopardyClueTextWidth = (v: Viewport, hasPhoto: boolean) => (hasPhoto ? ((clueInner(v) - 12) * 2) / 3 : clueInner(v));
/** The photo's max-height clamp(140px, 30vh, 400px) plus its 3px border. */
export const jeopardyPhotoHeight = (v: Viewport) => clamp(140, vh(v, 30), 400) + 6;

/** A normal clue: clamp(20px, 1.9vw, 30px) × scale, line-height 1.2; compact: clamp(15px, 1.3vw, 22px) × scale, 1.18. */
export const jeopardyClueFont = (v: Viewport, compact: boolean) => (compact ? clamp(15, vw(v, 1.3), 22) : clamp(20, vw(v, 1.9), 30)) * tvTypeScale(v);
const clueLh = (compact: boolean) => (compact ? 1.18 : 1.2);
/** An answer: clamp(16px, 1.4vw, 24px) × scale; compact clamp(14px, 1vw, 18px) × scale; line-height 1.15. */
export const jeopardyAnswerFont = (v: Viewport, compact: boolean) => (compact ? clamp(14, vw(v, 1), 18) : clamp(16, vw(v, 1.4), 24)) * tvTypeScale(v);
/** The answer box: 8 / 12 / 10px padding inside a 3.5px border. */
const answerInner = (v: Viewport) => feudPanelInner(v) - 24 - 7;

/** The most lines a normal clue (or answer) may take before it goes compact. */
export const JP_CLUE_NORMAL_LINES = 4;
export const JP_ANSWER_NORMAL_LINES = 2;

/** The narrowest normal clue box in em across `FEUD_VIEWPORTS`, with and without a photo. */
const CLUE_EM = (hasPhoto: boolean) => Math.min(...FEUD_VIEWPORTS.map((v) => jeopardyClueTextWidth(v, hasPhoto) / jeopardyClueFont(v, false)));
const CLUE_EM_PHOTO = CLUE_EM(true);
const CLUE_EM_PLAIN = CLUE_EM(false);
const ANSWER_EM = Math.min(...FEUD_VIEWPORTS.map((v) => answerInner(v) / jeopardyAnswerFont(v, false)));

/** True when the clue's text goes compact (it would need more than `JP_CLUE_NORMAL_LINES` lines at the normal size). */
export function jeopardyClueCompact(clue: string, hasPhoto: boolean): boolean {
  return lineCount(clue, hasPhoto ? CLUE_EM_PHOTO : CLUE_EM_PLAIN, 1) > JP_CLUE_NORMAL_LINES;
}

/** True when the revealed answer goes compact (more than `JP_ANSWER_NORMAL_LINES` lines at the normal size). */
export function jeopardyAnswerCompact(answer: string): boolean {
  return lineCount(answer, ANSWER_EM, 1) > JP_ANSWER_NORMAL_LINES;
}

/** The clue card: head row (category · value pill), 8px gap, then the body (photo beside the text, or the text alone). */
export function jeopardyClueHeight(clue: string, hasPhoto: boolean, v: Viewport): number {
  const s = tvTypeScale(v);
  const head = clamp(13, vw(v, 1.1), 18) * s * 1.1 + 4 + 6;
  const compact = jeopardyClueCompact(clue, hasPhoto);
  const f = jeopardyClueFont(v, compact);
  const text = lineCount(clue, jeopardyClueTextWidth(v, hasPhoto), f) * f * clueLh(compact);
  const body = hasPhoto ? Math.max(jeopardyPhotoHeight(v), text) : text;
  return 8 + 2 * cluePadY(v) + head + 8 + body;
}

/** The revealed answer box: "ANSWER" beside the result line (head, 4px under it), then the answer. */
export function jeopardyAnswerHeight(answer: string, result: string, v: Viewport): number {
  const s = tvTypeScale(v);
  const hf = clamp(12, vw(v, 1), 16) * s;
  const label = textWidth("ANSWER", hf, CAPS);
  const head = lineCount(result, answerInner(v) - label - 10, hf) * hf * 1.2 + 4;
  const compact = jeopardyAnswerCompact(answer);
  const f = jeopardyAnswerFont(v, compact);
  return 18 + 7 + head + lineCount(answer, answerInner(v), f) * f * 1.15;
}

/** What the stage shows besides the board itself (the TV's lines, already worded). */
export interface JeopardyStageText {
  /** Board phase: whose pick it is; done: the final note. */
  banner?: string;
  /** Clue phases: "📣 Nana vs Jess". */
  reps?: string;
  /** Clue phases: the buzz / rebound status. */
  status?: string;
  /** Revealed: the result line beside "ANSWER". */
  result?: string;
}

/** The Jeopardy stage (`.rr-hs-jp`): scores, then the board (+ banner) or the clue card (+ reps, status, answer). */
export function jeopardyStageHeight(view: JeopardyPublicState, text: JeopardyStageText, v: Viewport): number {
  const parts = [jeopardyScoresHeight(v)];
  if (view.phase === "board" || view.phase === "done" || !view.active) {
    parts.push(jeopardyBoardHeight(view, v));
    if (text.banner) parts.push(jeopardyBannerHeight(text.banner, v));
  } else {
    parts.push(jeopardyClueHeight(view.active.clue, !!view.active.media, v));
    if (view.phase === "revealed") {
      parts.push(jeopardyAnswerHeight(view.revealedAnswer ?? "", text.result ?? "", v));
    } else {
      // The reps pill and the status banner stack 6px apart.
      const foot = [text.reps, text.status].filter((t): t is string => !!t).map((t) => jeopardyBannerHeight(t, v));
      if (foot.length) parts.push(foot.reduce((a, b) => a + b, 0) + (foot.length - 1) * 6);
    }
  }
  return parts.reduce((a, b) => a + b, 0) + (parts.length - 1) * stageGap(v);
}

/** The whole panel at `v`: marquee · Jeopardy stage (· the board's "Next in Ns" pill once it is revealed). */
export function jeopardyPanelHeight(view: JeopardyPublicState, text: JeopardyStageText, v: Viewport, advance = view.phase === "done"): number {
  return hsPanelHeight([hsMarqueeHeight(v), jeopardyStageHeight(view, text, v)], v, advance);
}
