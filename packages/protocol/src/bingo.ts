/**
 * Per-person 5×5 "2026 Goal Bingo" cards (GM port only: `/api/gm/bingo*`).
 * Mirrored by `crates/server/src/bingo.rs`; both sides compute the same `BingoSummary`.
 */

/** Cells per side. */
export const BINGO_SIZE = 5;
/** Cells per card (row-major 5×5). */
export const BINGO_CELL_COUNT = 25;
/** The classic free-space square. */
export const BINGO_CENTER_INDEX = 12;
/** Max characters of `text`, `progressNote` and `revisedFrom` (enforced by the server). */
export const BINGO_MAX_TEXT_CHARS = 400;
/** Max characters of a card title. */
export const BINGO_MAX_TITLE_CHARS = 120;

export interface BingoCell {
  /** The goal as it stands now. */
  text: string;
  completed: boolean;
  /**
   * A free space (e.g. the centre "Optional Freebie"). It always counts toward bingo lines,
   * but only counts toward `completedCount` when it is also `completed`.
   */
  freeSpace?: boolean;
  /** Running tally shown under the goal, e.g. `"Count: 12"` or `"Done: Focaccia, Cookies"`. */
  progressNote?: string;
  /** The original goal, struck through, when someone moved the goalposts mid-year. */
  revisedFrom?: string;
  /** Proof photo / reaction meme, served at `/api/gm/media/:mediaId/file`. */
  mediaId?: string;
  /** GM star: spotlight this square during the live show. */
  highlight?: boolean;
}

export interface BingoCard {
  memberId: string;
  /** e.g. `"Mia's 2026 Bingo"` */
  title: string;
  /** Always exactly `BINGO_CELL_COUNT` cells, row-major. */
  cells: BingoCell[];
  updatedAt: string;
}

export type BingoLineKind = "row" | "column" | "diagonal" | "anti-diagonal";

/** One complete 5-in-a-row. */
export interface BingoLine {
  kind: BingoLineKind;
  /** 0–4 for rows and columns; 0 for both diagonals. */
  index: number;
  /** The five cell indices, in order. */
  cells: number[];
}

export interface BingoSummary {
  /** Cells with `completed: true` (a free space counts only when it is completed too). */
  completedCount: number;
  /** Every complete line, rows first, then columns, then the two diagonals. */
  bingoLines: BingoLine[];
  /** Squares whose goal was revised (`revisedFrom` set). */
  revisedCount: number;
}

export interface BingoFamilyTotals {
  totalCompleted: number;
  totalBingos: number;
  totalCards: number;
  /** Most bingo lines, ties broken by most completed squares; empty while nobody has progress. */
  leaderMemberIds: string[];
}

/** `GET /api/gm/bingo` */
export interface BingoBoardResponse {
  cards: Record<string, BingoCard>;
  summaries: Record<string, BingoSummary>;
  familyTotals: BingoFamilyTotals;
}

/** `PUT /api/gm/bingo/:memberId` — the server stamps `memberId` and `updatedAt`. */
export interface SaveBingoCardRequest {
  /** Blank → `"<Name>'s <year> Bingo"`. */
  title?: string;
  cells: BingoCell[];
}

/** Response of `PUT /api/gm/bingo/:memberId` and `POST /api/gm/bingo/:memberId/cell/:index/media`. */
export interface SaveBingoCardResponse {
  card: BingoCard;
  summary: BingoSummary;
}

function line(kind: BingoLineKind, index: number, cells: number[]): BingoLine {
  return { kind, index, cells };
}

const range = Array.from({ length: BINGO_SIZE }, (_, i) => i);

/** The 12 possible lines in reporting order: 5 rows, 5 columns, main diagonal, anti-diagonal. */
export const BINGO_LINES: readonly BingoLine[] = [
  ...range.map((r) => line("row", r, range.map((c) => r * BINGO_SIZE + c))),
  ...range.map((c) => line("column", c, range.map((r) => r * BINGO_SIZE + c))),
  line("diagonal", 0, range.map((i) => i * BINGO_SIZE + i)),
  line("anti-diagonal", 0, range.map((i) => i * BINGO_SIZE + (BINGO_SIZE - 1 - i))),
];

export function createEmptyBingoCells(): BingoCell[] {
  return Array.from({ length: BINGO_CELL_COUNT }, () => ({ text: "", completed: false }));
}

/** A square counts toward a line when it is completed or a free space. */
export function isBingoCellMarked(cell: BingoCell | undefined): boolean {
  return cell !== undefined && (cell.completed || cell.freeSpace === true);
}

/** Whitespace, control characters and zero-width characters (ZWSP/ZWNJ/ZWJ, word joiner, BOM). */
const INVISIBLE = /[\s\p{Cc}​-‍⁠﻿]/gu;

/**
 * True when `text` has no visible character. Mirrors `is_blank` in `crates/server/src/bingo.rs`
 * so `revisedCount` agrees on both sides (a lone U+FEFF is blank, unlike Rust's `trim`).
 */
export function isBingoTextBlank(text: string | undefined): boolean {
  return (text ?? "").replace(INVISIBLE, "") === "";
}

export function computeBingoSummary(cells: readonly BingoCell[]): BingoSummary {
  return {
    completedCount: cells.filter((c) => c.completed).length,
    bingoLines: BINGO_LINES.filter((l) => l.cells.every((i) => isBingoCellMarked(cells[i]))).map((l) => ({
      ...l,
      cells: [...l.cells],
    })),
    revisedCount: cells.filter((c) => !isBingoTextBlank(c.revisedFrom)).length,
  };
}

export function computeBingoFamilyTotals(summaries: Record<string, BingoSummary>): BingoFamilyTotals {
  const entries = Object.entries(summaries);
  const score = (s: BingoSummary) => s.bingoLines.length * (BINGO_CELL_COUNT + 1) + s.completedCount;
  const best = Math.max(0, ...entries.map(([, s]) => score(s)));
  return {
    totalCompleted: entries.reduce((n, [, s]) => n + s.completedCount, 0),
    totalBingos: entries.reduce((n, [, s]) => n + s.bingoLines.length, 0),
    totalCards: entries.length,
    leaderMemberIds: best === 0 ? [] : entries.filter(([, s]) => score(s) === best).map(([id]) => id).sort(),
  };
}
