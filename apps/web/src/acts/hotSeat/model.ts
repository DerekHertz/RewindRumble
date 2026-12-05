/**
 * Pure Act 3 logic shared by the TV stage and the phone view: copy, vote maths, member lookup and
 * the exact `/ws/room` payloads. Everything here is spoiler-safe by construction: open-step helpers
 * take a `ShowPrompt`, and only the reveal helpers take `RevealData`.
 */
import type {
  ChoiceTally,
  LobbySnapshot,
  RevealData,
  RoundKind,
  ShowChoice,
  ShowPrompt,
  ShowReaction,
  ShowRoomClientMessage,
} from "@rewind-rumble/protocol";
import type { HotSeatMember, HotSeatShow } from "./types";

/** Server cap on a typed answer (`MAX_TEXT_ANSWER_CHARS` in `crates/server/src/show.rs`). */
export const MAX_TEXT_CHARS = 140;

export const ACT_TITLE = "Hot Seat: Unhinged Survey";

export const KIND_LABEL: Partial<Record<RoundKind, string>> = {
  wyr: "Would You Rather",
  scenario: "Wild Scenario",
  most_likely: "Most Likely To",
  who_wrote_that: "Who Wrote That?!",
  survey_says: "Survey Says!",
};

/** D-27 Family Feud kinds: a family-member pick (`who_wrote_that`) or the family's #1 answer (`survey_says`). */
export function isFeudKind(kind: RoundKind): kind is "who_wrote_that" | "survey_says" {
  return kind === "who_wrote_that" || kind === "survey_says";
}

/** Rounds whose choices are family members (avatar tiles instead of letters). */
export function picksMember(kind: RoundKind): boolean {
  return kind === "most_likely" || kind === "who_wrote_that";
}

export function kindLabel(kind: RoundKind): string {
  return KIND_LABEL[kind] ?? "Hot Seat";
}

export const REACTIONS: Record<ShowReaction, { emoji: string; label: string }> = {
  crushed_it: { emoji: "🔥", label: "Crushed it" },
  applause: { emoji: "👏", label: "Applause" },
  next_year: { emoji: "📅", label: "Next year" },
  goalpost_move: { emoji: "🥅", label: "Goalpost move" },
};

/** The two reactions the phone offers during an Act 3 reveal. */
export const REVEAL_REACTIONS: readonly ShowReaction[] = ["crushed_it", "applause"];

/** A, B, C, … for choice badges (WYR shows A / B as the two sides). */
export function choiceLetter(index: number): string {
  return String.fromCharCode(65 + (index % 26));
}

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

export function choiceAnswer(roundId: string, choiceId: string): ShowRoomClientMessage {
  return { type: "show-submit-answer", roundId, choiceId };
}

/** `null` when the text is empty after trimming; clipped to the server cap otherwise. */
export function textAnswer(
  roundId: string,
  raw: string,
): { type: "show-submit-answer"; roundId: string; text: string } | null {
  const text = Array.from(raw.trim()).slice(0, MAX_TEXT_CHARS).join("");
  return text ? { type: "show-submit-answer", roundId, text } : null;
}

export function reactMessage(reaction: ShowReaction): ShowRoomClientMessage {
  return { type: "show-react", reaction };
}

// ---------------------------------------------------------------------------
// Room maths
// ---------------------------------------------------------------------------

/** `N / M voted`: M is everyone connected (plus anyone who answered and then dropped). */
export function voteProgress(show: HotSeatShow, snapshot: LobbySnapshot): { answered: number; total: number } {
  const answered = new Set(show.answeredSeatIds);
  const online = snapshot.players.filter((p) => p.connected || answered.has(p.memberId)).length;
  return { answered: answered.size, total: Math.max(online, answered.size) };
}

export interface TallyRow {
  choiceId: string;
  label: string;
  count: number;
  /** 0–100, rounded; 0 when nobody voted. */
  pct: number;
}

export function tallyRows(tally: readonly ChoiceTally[]): TallyRow[] {
  const sum = tally.reduce((n, t) => n + t.count, 0);
  return tally.map((t) => ({ ...t, pct: sum === 0 ? 0 : Math.round((t.count / sum) * 100) }));
}

export function sumCounts(tally: readonly ChoiceTally[] | undefined): number {
  return tally?.reduce((n, t) => n + t.count, 0) ?? 0;
}

/** Live and survey counts side by side, in the prompt's choice order. */
export interface SplitRow {
  choice: ShowChoice;
  index: number;
  live: TallyRow;
  survey: TallyRow | null;
  isMajority: boolean;
}

export function revealSplit(prompt: ShowPrompt, reveal: RevealData): SplitRow[] {
  const live = new Map(tallyRows(reveal.tally).map((r) => [r.choiceId, r]));
  const surveyRows = reveal.surveyTally && sumCounts(reveal.surveyTally) > 0 ? tallyRows(reveal.surveyTally) : null;
  const survey = surveyRows ? new Map(surveyRows.map((r) => [r.choiceId, r])) : null;
  const majority = new Set(reveal.majorityChoiceIds);
  return prompt.choices.map((choice, index) => ({
    choice,
    index,
    live: live.get(choice.id) ?? { choiceId: choice.id, label: choice.label, count: 0, pct: 0 },
    survey: survey ? (survey.get(choice.id) ?? { choiceId: choice.id, label: choice.label, count: 0, pct: 0 }) : null,
    isMajority: majority.has(choice.id),
  }));
}

/**
 * The rows worth a TV bar: everything for a short list, else the majority plus the most-voted
 * (live + survey) up to `limit`, in prompt order. Keeps a 12-nominee Most Likely To card readable.
 */
export function topRows(rows: SplitRow[], limit: number): SplitRow[] {
  if (rows.length <= limit) return rows;
  const votes = (r: SplitRow) => r.live.count + (r.survey?.count ?? 0);
  const keep = new Set(
    [...rows]
      .sort((a, b) => Number(b.isMajority) - Number(a.isMajority) || votes(b) - votes(a) || a.index - b.index)
      .slice(0, limit)
      .map((r) => r.index),
  );
  return rows.filter((r) => keep.has(r.index));
}

/**
 * The Hot Seat winner(s) on a Most Likely To card: the majority choices, in prompt order.
 * Several on a tie, none when nobody voted.
 */
export function hotSeatWinners(prompt: ShowPrompt, reveal: RevealData): ShowChoice[] {
  const majority = new Set(reveal.majorityChoiceIds);
  return prompt.choices.filter((c) => majority.has(c.id));
}

/** One write-in bubble: the text plus tonight's seats that typed it (empty for a pre-game survey answer). */
export interface WriteIn {
  text: string;
  seatIds: string[];
}

/**
 * Tonight's typed answers (signed by their authors, #111) and then the pre-game survey's anonymous
 * write-ins, de-duplicated case-insensitively. Tonight's come first so the parade never cuts a
 * player's own answer for an anonymous one.
 */
export function writeIns(reveal: RevealData): WriteIn[] {
  const byKey = new Map<string, WriteIn>();
  const add = (raw: string, seatId: string | null) => {
    const text = raw.trim();
    if (!text) return;
    const key = text.toLowerCase();
    const hit = byKey.get(key) ?? { text, seatIds: [] };
    if (seatId && !hit.seatIds.includes(seatId)) hit.seatIds.push(seatId);
    byKey.set(key, hit);
  };
  for (const t of reveal.textAnswers) add(t.text, t.seatId);
  for (const raw of reveal.customAnswers) add(raw, null);
  return [...byKey.values()].map((w) => ({ ...w, seatIds: w.seatIds.sort() }));
}

/** Write-in bubbles on screen at once, each at full size with its whole text (#111). */
export const PARADE_PAGE_SIZE = 4;
/** How long each page of write-ins stays up before the next one turns in. */
export const PARADE_PAGE_MS = 5000;

/**
 * Roughly how many characters fit on one line of a parade bubble beside its author's face, at 1280×720 and
 * 1920×1080 alike (the bubble and its type scale with the TV).
 */
const PARADE_CHARS_PER_LINE = 24;
/**
 * Lines of bubble text a page may stack, counting each row of two bubbles at its taller one, past which the
 * rows run off the panel or push the scoreboard out at 1280×720. A page's first row always fits: one row of
 * two 140-character answers (the phone's cap) is 6 lines and still leaves the scoreboard on screen.
 */
const PARADE_PAGE_LINES = 5;
const paradeLines = (text: string) => Math.max(1, Math.ceil(text.length / PARADE_CHARS_PER_LINE));

/**
 * Splits the parade into pages, each answer whole. Every signed write-in gets a slot, the most-authored first
 * (ties keep the server's order); anonymous survey answers fill the first page's spare slots and the rest fold
 * into one faceless "+N more" (`more`) at the end, on the last page. Bubbles sit two to a row; a page takes up
 * to `PARADE_PAGE_SIZE` answers while its rows fit `PARADE_PAGE_LINES`, so four short answers share a page
 * and long ones take a page per pair.
 */
export function paradePages(answers: WriteIn[]): { pages: WriteIn[][]; more: number } {
  const signed = answers.filter((w) => w.seatIds.length > 0).sort((a, b) => b.seatIds.length - a.seatIds.length);
  const anonymous = answers.filter((w) => w.seatIds.length === 0);
  const shown = [...signed, ...anonymous.slice(0, Math.max(0, PARADE_PAGE_SIZE - signed.length))];
  const more = answers.length - shown.length;
  // The "+N more" bubble takes its place in the last row, so it counts toward the room a page needs.
  const items = [...shown.map((w) => ({ w, lines: paradeLines(w.text) })), ...(more > 0 ? [{ w: null, lines: 1 }] : [])];
  const pages: WriteIn[][] = [];
  let page: WriteIn[] = [];
  let lines = 0;
  for (let i = 0; i < items.length; i += 2) {
    const row = items.slice(i, i + 2);
    const answersInRow = row.filter((x) => x.w !== null).length;
    const tall = Math.max(...row.map((x) => x.lines));
    if (lines > 0 && (page.length + answersInRow > PARADE_PAGE_SIZE || lines + tall > PARADE_PAGE_LINES)) {
      pages.push(page);
      page = [];
      lines = 0;
    }
    for (const x of row) if (x.w) page.push(x.w);
    lines += tall;
  }
  pages.push(page);
  return { pages, more };
}

/** Calls `onPage` with the next page index (wrapping) every `everyMs`; returns a stop function. One page never turns. */
export function rotatePages(count: number, onPage: (page: number) => void, everyMs = PARADE_PAGE_MS): () => void {
  if (count <= 1) return () => {};
  let page = 0;
  const id = setInterval(() => {
    page = (page + 1) % count;
    onPage(page);
  }, everyMs);
  return () => clearInterval(id);
}

/** Faces drawn beside one option before the rest collapse into `+N` (#111). */
export const MAX_PICKER_FACES = 5;

/** Who picked what at the reveal (#111): seats per choice id plus the write-in authors, each in seat-id order. */
export interface RevealPickers {
  byChoice: Record<string, string[]>;
  writers: string[];
}

/**
 * Reads only `RevealData.seatPicks`, which the server builds at the reveal. The open vote never
 * reaches here, so the panel stays blind while voting even when the vote carries `livePicks` (D-26).
 */
export function revealPickers(reveal: RevealData): RevealPickers {
  const byChoice: Record<string, string[]> = {};
  const writers: string[] = [];
  for (const [seat, pick] of Object.entries(reveal.seatPicks)) {
    if (pick.kind === "choice") (byChoice[pick.choiceId] ??= []).push(seat);
    else if (pick.kind === "text") writers.push(seat);
  }
  for (const seats of Object.values(byChoice)) seats.sort();
  return { byChoice, writers: writers.sort() };
}

/** Positive point deltas from this reveal, biggest first. */
export function pointDeltas(reveal: RevealData): Array<{ seatId: string; points: number }> {
  return Object.entries(reveal.points)
    .filter(([, points]) => points > 0)
    .map(([seatId, points]) => ({ seatId, points }))
    .sort((a, b) => b.points - a.points || a.seatId.localeCompare(b.seatId));
}

// ---------------------------------------------------------------------------
// D-27 Family Feud reveals
// ---------------------------------------------------------------------------

/** One Survey Says! board row: pre-show respondents behind an answer. */
export interface FeudRow {
  choice: ShowChoice;
  index: number;
  count: number;
  /** Share of `surveyTotal` (everyone who answered the prompt), 0–100. */
  pct: number;
  /** 1-based board rank; ties share a rank. */
  rank: number;
  isTop: boolean;
}

/** The Survey Says! board, most respondents first (ties keep prompt order). */
export function feudRows(prompt: ShowPrompt, reveal: RevealData): FeudRow[] {
  const counts = reveal.surveyCounts ?? {};
  const top = new Set(reveal.majorityChoiceIds);
  if (reveal.correctChoiceId) top.add(reveal.correctChoiceId);
  const rows = prompt.choices.map((choice, index) => ({ choice, index, count: counts[choice.id] ?? 0 }));
  const max = rows.reduce((n, r) => Math.max(n, r.count), 0);
  const total = Math.max(reveal.surveyTotal ?? 0, max, 1);
  const sorted = [...rows].sort((a, b) => b.count - a.count || a.index - b.index);
  return sorted.map((r) => ({
    ...r,
    pct: Math.round((r.count / total) * 100),
    rank: 1 + sorted.filter((o) => o.count > r.count).length,
    isTop: top.has(r.choice.id) && r.count > 0,
  }));
}

function shout(label: string): string {
  return label.trim().replace(/[.!?\s]+$/u, "").toUpperCase();
}

/** `"7 OF 9 SAID: PASSPORT!"` (ties: `"4 OF 9 SAID: PASSPORT & SOCKS!"`); `null` when nobody answered. */
export function surveyCallout(prompt: ShowPrompt, reveal: RevealData): string | null {
  const rows = feudRows(prompt, reveal);
  const tops = rows.filter((r) => r.isTop);
  if (tops.length === 0) return null;
  const total = Math.max(reveal.surveyTotal ?? 0, tops[0].count);
  const labels = tops.map((r) => shout(r.choice.label));
  const said = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} & ${labels[labels.length - 1]}` : labels[0];
  return `${tops[0].count} OF ${total} SAID: ${said}!`;
}

/** Who Wrote That?!: the true author's choice (only knowable from the reveal). */
export function authorChoice(prompt: ShowPrompt, reveal: RevealData): ShowChoice | undefined {
  return reveal.correctChoiceId ? prompt.choices.find((c) => c.id === reveal.correctChoiceId) : undefined;
}

/** Seats whose final pick was the correct answer, in seat-id order (stable on the TV). */
export function rightGuessers(reveal: RevealData): string[] {
  const key = reveal.correctChoiceId;
  const right = new Set(reveal.winnerSeatIds);
  if (key) {
    for (const [seat, pick] of Object.entries(reveal.seatPicks)) {
      if (pick.kind === "choice" && pick.choiceId === key) right.add(seat);
    }
  }
  return [...right].sort();
}

/** Live votes per choice id for this reveal. */
export function liveCounts(reveal: RevealData): Record<string, number> {
  return Object.fromEntries(reveal.tally.map((t) => [t.choiceId, t.count]));
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

/** Seated players first, then the roster (Most Likely To nominees may not be seated tonight). */
export function memberIndex(
  snapshot: LobbySnapshot,
  membersById: Record<string, HotSeatMember> = {},
): Record<string, HotSeatMember> {
  const out: Record<string, HotSeatMember> = {};
  for (const r of snapshot.rosterChoices) out[r.memberId] = r;
  for (const p of snapshot.players) out[p.memberId] = p;
  return { ...out, ...membersById };
}

export function memberName(members: Record<string, HotSeatMember>, seatId: string): string {
  return members[seatId]?.name ?? "Someone";
}

/** Has this phone's answer for the open round landed? */
export function isLockedIn(show: HotSeatShow, seatId: string, acceptedRoundId: string | null): boolean {
  if (show.step !== "vote") return false;
  return acceptedRoundId === show.prompt.roundId || show.answeredSeatIds.includes(seatId);
}
