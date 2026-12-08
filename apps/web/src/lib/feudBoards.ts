/**
 * DER-76 Family Feud boards: the client-side mirror of `crates/server/src/feud_boards.rs` validation, so GM Studio
 * and the /submit pitch card can say what's wrong before a round trip (the server stays the authority).
 */
import {
  FEUD_BOARD_MAX_ANSWERS,
  FEUD_BOARD_MIN_ANSWERS,
  FEUD_PITCH_MAX_ANSWERS,
  FEUD_PITCH_MIN_ANSWERS,
  type FeudBoardAnswer,
} from "@rewind-rumble/protocol";

/** Mirrors `MAX_BOARD_PROMPT_CHARS` / `MAX_BOARD_ANSWER_CHARS`. */
export const MAX_FEUD_PROMPT_CHARS = 200;
export const MAX_FEUD_ANSWER_CHARS = 60;
/** A board's answers add up to exactly this. */
export const FEUD_POINTS_TOTAL = 100;

/** Points a pitched board's ranked answers get (`pitch_points`; the GM can retune them). */
export function pitchPoints(n: number): number[] {
  return n <= 3 ? [50, 30, 20] : n === 4 ? [40, 30, 20, 10] : [35, 25, 20, 12, 8];
}

const chars = (s: string) => Array.from(s).length;
const clean = (s: string) => s.trim().replace(/\s+/gu, " ");

function labelProblem(labels: string[]): string | null {
  if (labels.some((l) => l.length === 0)) return "Every answer needs some words";
  if (labels.some((l) => chars(l) > MAX_FEUD_ANSWER_CHARS)) return `Keep each answer to ${MAX_FEUD_ANSWER_CHARS} characters`;
  const seen = new Set(labels.map((l) => l.toLowerCase()));
  if (seen.size !== labels.length) return "Two answers are the same";
  return null;
}

function promptProblem(prompt: string): string | null {
  const p = clean(prompt);
  if (!p) return "Write the survey question";
  if (chars(p) > MAX_FEUD_PROMPT_CHARS) return `Keep the question to ${MAX_FEUD_PROMPT_CHARS} characters`;
  return null;
}

/** Why a player's pitch would be refused, or `null` when it's good to send. */
export function pitchProblem(prompt: string, answers: string[]): string | null {
  const labels = answers.map(clean).filter((a) => a.length > 0);
  if (labels.length < FEUD_PITCH_MIN_ANSWERS || labels.length > FEUD_PITCH_MAX_ANSWERS) {
    return `Add ${FEUD_PITCH_MIN_ANSWERS}–${FEUD_PITCH_MAX_ANSWERS} answers`;
  }
  return promptProblem(prompt) ?? labelProblem(labels);
}

/** The filled-in answers of a pitch draft, best first. */
export function pitchAnswers(answers: string[]): string[] {
  return answers.map(clean).filter((a) => a.length > 0);
}

export function boardPointsTotal(answers: FeudBoardAnswer[]): number {
  return answers.reduce((n, a) => n + (Number.isFinite(a.points) ? a.points : 0), 0);
}

/** Why a GM board would be refused (3–6 unique answers, each 1–100 points, summing to 100), or `null`. */
export function boardProblem(prompt: string, answers: FeudBoardAnswer[]): string | null {
  const bad = promptProblem(prompt);
  if (bad) return bad;
  if (answers.length < FEUD_BOARD_MIN_ANSWERS || answers.length > FEUD_BOARD_MAX_ANSWERS) {
    return `A board has ${FEUD_BOARD_MIN_ANSWERS}–${FEUD_BOARD_MAX_ANSWERS} answers`;
  }
  const labels = labelProblem(answers.map((a) => clean(a.label)));
  if (labels) return labels;
  if (answers.some((a) => !Number.isInteger(a.points) || a.points < 1 || a.points > FEUD_POINTS_TOTAL)) return "Every answer is worth 1–100 points";
  const total = boardPointsTotal(answers);
  return total === FEUD_POINTS_TOTAL ? null : `Points add up to ${total}, not ${FEUD_POINTS_TOTAL}`;
}

/** A board's answers, trimmed and ranked highest points first (ties keep their order), as the server saves them. */
export function rankBoard(answers: FeudBoardAnswer[]): FeudBoardAnswer[] {
  return answers
    .map((a, i) => ({ a: { label: clean(a.label), points: a.points }, i }))
    .sort((x, y) => y.a.points - x.a.points || x.i - y.i)
    .map((x) => x.a);
}
