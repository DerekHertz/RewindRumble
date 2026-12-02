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
};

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

/** Survey write-ins plus tonight's typed answers, anonymous and de-duplicated (case-insensitive). */
export function writeIns(reveal: RevealData): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...reveal.customAnswers, ...reveal.textAnswers.map((t) => t.text)]) {
    const text = raw.trim();
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

/** Positive point deltas from this reveal, biggest first. */
export function pointDeltas(reveal: RevealData): Array<{ seatId: string; points: number }> {
  return Object.entries(reveal.points)
    .filter(([, points]) => points > 0)
    .map(([seatId, points]) => ({ seatId, points }))
    .sort((a, b) => b.points - a.points || a.seatId.localeCompare(b.seatId));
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
