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

// ---------------------------------------------------------------------------
// DER-111: the row hit on the TV
// ---------------------------------------------------------------------------

/** What the TV plays when cells flip between two snapshots of the same card: `boom` stamps crushed goals, `dud` had none. */
export interface RowHit {
  /** Re-keys the animation, so the next row replays it. */
  key: string;
  /** The row that landed (0 top … 4 bottom), or `null` when several landed at once (Stamp All). */
  row: number | null;
  /** The cells that just flipped, in board order. */
  cells: number[];
  crushed: number;
  kind: "boom" | "dud";
  /** A new bingo line came with it. */
  line: boolean;
}

/**
 * The hit between `prev` and `next`, or `null` when nothing flipped, the card changed, or the one flipped cell is
 * the GM's spotlit square (the callout is that moment). A free space flips with its row but is never crushed, so a
 * row of free spaces only is a dud (the small puff), not a skipped beat. A free space in a row that has goals shows
 * "FREE" all along, so its flip alone (the row's goals were already shown by hand) is no hit.
 */
export function rowHit(prev: BingoSpotlight | null | undefined, next: BingoSpotlight | null | undefined): RowHit | null {
  if (!prev || !next || prev.memberIndex !== next.memberIndex || prev.memberId !== next.memberId) return null;
  const was = new Map(prev.cells.map((c) => [c.index, c.state]));
  const flipped = next.cells.filter((c) => c.state !== "hidden" && was.get(c.index) === "hidden").sort((a, b) => a.index - b.index);
  const allFree = (row: number) => next.cells.filter((c) => Math.floor(c.index / 5) === row).every((c) => c.freeSpace);
  if (!flipped.some((c) => !c.freeSpace || allFree(Math.floor(c.index / 5)))) return null;
  if (flipped.length === 1 && next.spotlightCell === flipped[0]!.index) return null;
  const rows = new Set(flipped.map((c) => Math.floor(c.index / 5)));
  const crushed = flipped.filter((c) => !c.freeSpace && c.state === "done").length;
  const cells = flipped.map((c) => c.index);
  return {
    key: `${next.memberIndex}:${cells.join(",")}`,
    row: rows.size === 1 ? [...rows][0]! : null,
    cells,
    crushed,
    kind: crushed > 0 ? "boom" : "dud",
    line: next.revealedLines > prev.revealedLines,
  };
}

/** A hit as the board plays it: the beat flips every hit so the board's rumble restarts. */
/**
 * DER-124 review: rows land 0.7 s apart, and a boom's dust or a bingo line's ring outlasts that, so the board keeps
 * the previous row's burst (`trail`, same card) on screen under its own key while the next one plays.
 */
export type BoardHit = RowHit & { beat: "a" | "b"; trail: RowHit | null };

/** What the TV last saw of the card and the hit it is playing. */
export interface HitTrack {
  spot: BingoSpotlight;
  hit: BoardHit | null;
}

/**
 * Moves the track to `spot`: a fresh hit replaces the last one; otherwise the last hit stays while the card does (so
 * a reaction snapshot mid-animation doesn't cut it) and clears on the next card.
 */
export function followRowHit(track: HitTrack, spot: BingoSpotlight): HitTrack {
  if (track.spot === spot) return track;
  const fresh = rowHit(track.spot, spot);
  if (fresh) {
    const last = track.hit;
    const trail: RowHit | null = last && { key: last.key, row: last.row, cells: last.cells, crushed: last.crushed, kind: last.kind, line: last.line };
    return { spot, hit: { ...fresh, beat: track.hit?.beat === "a" ? "b" : "a", trail } };
  }
  const sameCard = track.spot.memberIndex === spot.memberIndex && track.spot.memberId === spot.memberId;
  return { spot, hit: sameCard ? track.hit : null };
}

/** DER-124: the recorded charge, a real explosion (the CC0 Red Library's "Huge Explosion", `boom` kind). */
export const ROW_BOOM_VOLUME = 0.35;
export const ROW_AIRHORN_VOLUME = 0.55;
export const ROW_BOOM_TAKE = "boom-redlib-r09-53";
/** An empty row's thud: the same recording, quieter and pitched down (slower, so deeper and duller). */
export const DUD_THUD = { volume: 0.2, detune: -700 } as const;

/** One recorded clip the TV plays for a hit, with its engine options. */
export interface RowHitSound {
  name: "boom" | "airhorn";
  opts?: { take?: string; volume?: number; detune?: number };
}

/**
 * The TV's recorded clips for a hit: the explosion for a boom (plus the airhorn on a new bingo line), the quiet thud
 * for a dud. Each press is its own buffer source, so rows landing ~0.7 s apart ring over each other like a chain of
 * charges instead of cutting the last one off.
 */
export function rowHitSfx(hit: RowHit | null): RowHitSound[] {
  if (!hit) return [];
  if (hit.kind === "dud") return [{ name: "boom", opts: { take: ROW_BOOM_TAKE, ...DUD_THUD } }];
  const boom: RowHitSound = { name: "boom", opts: { take: ROW_BOOM_TAKE, volume: ROW_BOOM_VOLUME } };
  return hit.line ? [boom, { name: "airhorn", opts: { volume: ROW_AIRHORN_VOLUME } }] : [boom];
}
