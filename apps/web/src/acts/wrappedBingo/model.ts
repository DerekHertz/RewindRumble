/**
 * Pure Act 5 rules shared by the TV stage and the phone view: the Goal Count Guess (DER-78) brackets, picks and
 * tallies, and the Goal Bingo board (cell tones, complete lines, reactions). Line rules match `.agents/contracts/bingo-json.md`
 * via the protocol's canonical `BINGO_LINES`; the server's `revealedLines` counts the same lines.
 */
import {
  BINGO_LINES,
  type BingoLine,
  type BingoSpotlight,
  type LobbyPlayer,
  type LobbySnapshot,
  type RevealData,
  type ShowPrompt,
  type ShowReaction,
  type ShowRoomClientMessage,
} from "@rewind-rumble/protocol";

// ---------------------------------------------------------------------------
// Goal Count Guess (DER-78)
// ---------------------------------------------------------------------------

const LETTERS = "ABCDEFGH";
/** The phone, TV and floor-rug letter of the i-th bracket. */
export const bracketLetter = (i: number) => LETTERS[i] ?? String(i + 1);

export function guessAnswer(roundId: string, choiceId: string): ShowRoomClientMessage {
  return { type: "show-submit-answer", roundId, choiceId };
}

type SendShow = (msg: ShowRoomClientMessage) => boolean;

/** A guess only counts as picked once the socket took it; `false` (reconnecting) keeps the old pick and asks for a retry. */
export function placeGuess(sendShow: SendShow, roundId: string, choiceId: string, picked: string | null): { picked: string | null; dropped: boolean } {
  return sendShow(guessAnswer(roundId, choiceId)) ? { picked: choiceId, dropped: false } : { picked, dropped: true };
}

/** The card's goal count: the top of the last bracket ("19–24 goals" → 24), or undefined when no label carries one. */
export function goalTotal(prompt: Pick<ShowPrompt, "choices">): number | undefined {
  const nums = prompt.choices.flatMap((c) => (c.label.match(/\d+/g) ?? []).map(Number));
  return nums.length ? Math.max(...nums) : undefined;
}

export type BracketVerdict = "won" | "close" | "lost";

/** On a reveal: the exact bracket won, its neighbours were close (they pay "Close!" points), the rest missed. */
export function bracketVerdict(prompt: Pick<ShowPrompt, "choices">, correctChoiceId: string | undefined, choiceId: string): BracketVerdict | undefined {
  if (!correctChoiceId) return undefined;
  const at = prompt.choices.findIndex((c) => c.id === correctChoiceId);
  const i = prompt.choices.findIndex((c) => c.id === choiceId);
  if (at < 0 || i < 0) return undefined;
  return i === at ? "won" : Math.abs(i - at) === 1 ? "close" : "lost";
}

/** Bets per bracket from the reveal tally (0 for a bracket nobody picked). */
export function bracketCounts(reveal: RevealData): Record<string, number> {
  return Object.fromEntries(reveal.tally.map((t) => [t.choiceId, t.count]));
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
