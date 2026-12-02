/**
 * Pure Act 5 rules shared by the TV stage and the phone view: Over/Under payloads and tallies, and the Goal
 * Bingo board (cell tones, complete lines, reactions). Line rules match `.agents/contracts/bingo-json.md`
 * via the protocol's canonical `BINGO_LINES`; the server's `revealedLines` counts the same lines.
 */
import {
  BINGO_LINES,
  type BingoLine,
  type BingoSpotlight,
  type LobbyPlayer,
  type LobbySnapshot,
  type OverUnderSide,
  type RevealData,
  type ShowReaction,
  type ShowRoomClientMessage,
} from "@rewind-rumble/protocol";

// ---------------------------------------------------------------------------
// Over / Under
// ---------------------------------------------------------------------------

export const OVER_UNDER_SIDES = ["over", "under"] as const satisfies readonly OverUnderSide[];

export function overUnderAnswer(roundId: string, side: OverUnderSide): ShowRoomClientMessage {
  return { type: "show-submit-answer", roundId, overUnder: side };
}

/** `142.5` → `"142.5"`, `1500.5` → `"1,500.5"`; whole numbers drop the decimal. */
export function formatStat(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return "?";
  return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

export function sideLabel(side: OverUnderSide): string {
  return side === "over" ? "OVER" : "UNDER";
}

/** Whole-number shares of the room's bets; both 0 when nobody bet. */
export function sidePercents(tally: RevealData["sideTally"]): { over: number; under: number; total: number } {
  const over = tally?.over ?? 0;
  const under = tally?.under ?? 0;
  const total = over + under;
  if (total === 0) return { over: 0, under: 0, total };
  const overPct = Math.round((over / total) * 100);
  return { over: overPct, under: 100 - overPct, total };
}

/** The side that won, from the answer key or (if the server omitted it) the actual value against the line. */
export function winningSide(revealData: RevealData, line: number | undefined): OverUnderSide | undefined {
  if (revealData.correctSide) return revealData.correctSide;
  if (revealData.actualValue === undefined || line === undefined) return undefined;
  return revealData.actualValue > line ? "over" : "under";
}

type SendShow = (msg: ShowRoomClientMessage) => boolean;

/** A bet only counts as picked once the socket took it; `false` (reconnecting) keeps the old pick and asks for a retry. */
export function placeBet(sendShow: SendShow, roundId: string, side: OverUnderSide, picked: OverUnderSide | null): { picked: OverUnderSide | null; dropped: boolean } {
  return sendShow(overUnderAnswer(roundId, side)) ? { picked: side, dropped: false } : { picked, dropped: true };
}

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

export function findPlayer(snapshot: LobbySnapshot, seatId: string | undefined): LobbyPlayer | undefined {
  return seatId ? snapshot.players.find((p) => p.memberId === seatId) : undefined;
}

export function seatName(seatId: string, membersById: Record<string, Pick<LobbyPlayer, "name">>, snapshot: LobbySnapshot): string {
  return membersById[seatId]?.name ?? findPlayer(snapshot, seatId)?.name ?? "Someone";
}

/** This reveal's point winners, biggest first, ties by seat order on the snapshot. */
export function pointRows(points: RevealData["points"]): Array<{ seatId: string; points: number }> {
  return Object.entries(points)
    .filter(([, pts]) => pts > 0)
    .map(([seatId, pts]) => ({ seatId, points: pts }))
    .sort((a, b) => b.points - a.points || a.seatId.localeCompare(b.seatId));
}

// ---------------------------------------------------------------------------
// Goal Bingo
// ---------------------------------------------------------------------------

export type SpotlightCell = BingoSpotlight["cells"][number];
export type CellTone = "hidden" | "done" | "not_done" | "free";

/** Free space is public layout (always "FREE"); every other cell shows its reveal state. */
export function cellTone(cell: SpotlightCell): CellTone {
  return cell.freeSpace ? "free" : cell.state;
}

function countsTowardLine(cell: SpotlightCell | undefined): boolean {
  return !!cell && (cell.freeSpace === true || cell.state === "done");
}

/** Every revealed 5-in-a-row (rows, columns, diagonals in canonical order). */
export function completeLines(cells: BingoSpotlight["cells"]): BingoLine[] {
  const byIndex = new Map(cells.map((c) => [c.index, c]));
  return BINGO_LINES.filter((line) => line.cells.every((i) => countsTowardLine(byIndex.get(i))));
}

export function lineCellSet(lines: readonly BingoLine[]): ReadonlySet<number> {
  return new Set(lines.flatMap((l) => l.cells));
}

export function doneCount(cells: BingoSpotlight["cells"]): number {
  return cells.filter((c) => !c.freeSpace && c.state === "done").length;
}

export function hiddenCount(cells: BingoSpotlight["cells"]): number {
  return cells.filter((c) => !c.freeSpace && c.state === "hidden").length;
}

/** Spotlit cell, if the GM picked one that exists. */
export function spotlitCell(spotlight: BingoSpotlight): SpotlightCell | undefined {
  return spotlight.spotlightCell === undefined ? undefined : spotlight.cells.find((c) => c.index === spotlight.spotlightCell);
}

/** "Row 2 · Col 4" for a 0-based row-major index. */
export function cellPosition(index: number): string {
  return `Row ${Math.floor(index / 5) + 1} · Col ${(index % 5) + 1}`;
}

export function verdictFor(cell: SpotlightCell): string {
  switch (cellTone(cell)) {
    case "done":
      return "CRUSHED IT!";
    case "not_done":
      return "Next year!";
    case "free":
      return "Free space!";
    case "hidden":
      return "Drumroll…";
  }
}

export interface ReactionMeta {
  id: ShowReaction;
  emoji: string;
  label: string;
  /** Fits the TV counter chip. */
  short: string;
}

const REACTION_META: { [R in ShowReaction]: ReactionMeta & { id: R } } = {
  crushed_it: { id: "crushed_it", emoji: "🔥", label: "Crushed it!", short: "Crushed it" },
  next_year: { id: "next_year", emoji: "😂", label: "Next year!", short: "Next year" },
  goalpost_move: { id: "goalpost_move", emoji: "🥅", label: "Goalpost move!", short: "Goalpost!" },
  applause: { id: "applause", emoji: "👏", label: "Applause!", short: "Applause" },
};

/** All four cheers, in bar order. */
export const REACTIONS: readonly ReactionMeta[] = [REACTION_META.crushed_it, REACTION_META.next_year, REACTION_META.goalpost_move, REACTION_META.applause];

/** Simple Mode keeps the two cheers anyone can mean (D-19). */
export const SIMPLE_REACTIONS: readonly ReactionMeta[] = [REACTION_META.crushed_it, REACTION_META.applause];

export function reactionMeta(id: ShowReaction): ReactionMeta {
  return REACTION_META[id];
}

export function reactInput(reaction: ShowReaction): ShowRoomClientMessage {
  return { type: "show-react", reaction };
}

export type CheerTaps = Partial<Record<ShowReaction, number>>;

/** One cheer; the local `+1` only counts when the socket took it (`false` means reconnecting: tap again). */
export function sendCheer(sendShow: SendShow, reaction: ShowReaction, taps: CheerTaps): { taps: CheerTaps; dropped: boolean } {
  return sendShow(reactInput(reaction)) ? { taps: { ...taps, [reaction]: (taps[reaction] ?? 0) + 1 }, dropped: false } : { taps, dropped: true };
}

export function reactionTotal(reactions: BingoSpotlight["reactions"]): number {
  return REACTIONS.reduce((sum, r) => sum + (reactions[r.id] ?? 0), 0);
}

/** The newest bursts first, capped so the TV never stacks a wall of chips. */
export function recentBursts<T extends { at: number }>(bursts: readonly T[], max = 5): T[] {
  return [...bursts].sort((a, b) => b.at - a.at).slice(0, max);
}
