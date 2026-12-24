/**
 * Pure Act 3 logic shared by the TV stage and the phone view: copy, vote maths, member lookup and
 * the exact `/ws/room` payloads. Everything here is spoiler-safe by construction: open-step helpers
 * take a `ShowPrompt`, and only the reveal helpers take `RevealData`.
 */
import type {
  ChoiceTally,
  FeudBoardView,
  FeudTeam,
  HotSeatPhase,
  JeopardyPublicState,
  LobbySnapshot,
  ReadTheRoomKind,
  RevealData,
  RoundKind,
  SentenceEntryView,
  SentencePublicState,
  ShowChoice,
  ShowPrompt,
  ShowReaction,
  ShowRoomClientMessage,
} from "@rewind-rumble/protocol";
import type { HotSeatMember, HotSeatShow } from "./types";

/** Server cap on a typed answer (`MAX_TEXT_ANSWER_CHARS` in `crates/server/src/show.rs`). */
export const MAX_TEXT_CHARS = 140;

export const ACT_TITLE = "Family Lore Showdown";

export const KIND_LABEL: Partial<Record<RoundKind, string>> = {
  wyr: "Would You Rather",
  scenario: "Wild Scenario",
  most_likely: "Most Likely To",
  who_wrote_that: "Who Wrote That?!",
  survey_says: "Survey Says!",
  read_the_room: "Read the Room!",
  spot_the_minority: "Spot the Minority!",
  family_feud: "Family Feud",
  personal_jeopardy: "Personal Jeopardy",
  open_wall: "Quiplash Wall",
  caption_this: "Caption This!",
  fake_caption: "Fake Caption",
  freeze_frame: "Freeze Frame!",
  finish_sentence: "Finish the Sentence",
};

/** D-27 Family Feud kinds: a family-member pick (`who_wrote_that`) or the family's #1 answer (`survey_says`). */
export function isFeudKind(kind: RoundKind): kind is "who_wrote_that" | "survey_says" {
  return kind === "who_wrote_that" || kind === "survey_says";
}

/** DER-76: a Would You Rather built from the pre-show survey split (its reveal carries `surveySplit`). */
export function isReadRoomKind(kind: RoundKind): kind is ReadTheRoomKind {
  return kind === "read_the_room" || kind === "spot_the_minority";
}

/** Rounds whose choices are family members (avatar tiles instead of letters). */
export function picksMember(kind: RoundKind): boolean {
  return kind === "most_likely" || kind === "who_wrote_that" || kind === "spot_the_minority";
}

/** Member votes drawn as a grid of nominee chips (Most Likely To, DER-76 Spot the Minority). */
export function isNomineeVote(kind: RoundKind): boolean {
  return kind === "most_likely" || kind === "spot_the_minority";
}

/** Side A vs Side B: a two-choice Would You Rather, or DER-76 Read the Room's bet on the family's side. */
export function isTwoSided(prompt: Pick<ShowPrompt, "kind" | "choices">): boolean {
  return (prompt.kind === "wyr" || prompt.kind === "read_the_room") && prompt.choices.length === 2;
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
export function voteProgress(show: HotSeatShow, snapshot: LobbySnapshot): { answered: number; total: number | null } {
  // A secret sit-out round publishes a bare count: a total would say how many sit out, the pips who.
  if ("answeredCount" in show && show.answeredCount !== undefined) return { answered: show.answeredCount, total: null };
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
 * Tonight's typed answers (signed by their authors) and then the pre-game survey's anonymous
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

/** Write-in bubbles on the TV at once, the "+N more write-ins" bubble included. */
export const MAX_WRITE_IN_BUBBLES = 4;
/** Write-ins shown in full when any of them is long (Derek's option C ceiling: "4, or 2 when they are long"). */
export const MAX_LONG_WRITE_INS = 2;
/** Past this many characters a write-in counts as long for that ceiling (about three lines of a bubble at 1280×720). */
export const LONG_WRITE_IN_CHARS = 60;

/** The write-ins the TV shows in full, and the rest folded into one "+N more write-ins" bubble. */
export interface WriteInParade {
  shown: WriteIn[];
  /** `count` answers past the room (anonymous ones included); `seatIds` = their authors, who show as faces. */
  more: { count: number; seatIds: string[] };
}

/** Tonight's signed answers first (the most-authored first, ties in the server's order), then the anonymous ones. */
function paradeOrder(answers: WriteIn[]): WriteIn[] {
  const signed = answers.filter((w) => w.seatIds.length > 0).sort((a, b) => b.seatIds.length - a.seatIds.length);
  return [...signed, ...answers.filter((w) => w.seatIds.length === 0)];
}

const NARROW_GLYPHS = /[ijlI!|.,:;'`1tfr()[\]{} ]/u;
const WIDE_GLYPHS = /[MWmw@%&]/u;
const FULL_WIDTH = /[\p{Extended_Pictographic}ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;

/**
 * About how wide `text` renders, in em of the bubble's display font: narrow glyphs (`i`, `l`, punctuation, spaces)
 * count ~0.3em, wide ones (`W`, `M`, `@`) ~1.1em, CJK, Hangul and emoji a full 1em, capitals ~0.7em and the rest
 * ~0.55em. A ranking estimate: `"W"×40` reads wider than `"i"×41` although it has fewer code points.
 */
export function writeInWidthEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    if (NARROW_GLYPHS.test(ch)) em += 0.3;
    else if (WIDE_GLYPHS.test(ch)) em += 1.1;
    else if (FULL_WIDTH.test(ch)) em += 1;
    else if (ch !== ch.toLowerCase()) em += 0.7;
    else em += 0.55;
  }
  return Math.round(em * 100) / 100;
}

/**
 * Every answer in the order the TV keeps them whole: tonight's signed answers before anonymous ones (a player's own
 * answer never folds for an anonymous one), then the narrowest by `writeInWidthEm`, ties in parade order.
 */
function keepOrder(answers: WriteIn[]): WriteIn[] {
  return paradeOrder(answers)
    .map((w, i) => ({ w, i, anon: w.seatIds.length === 0 ? 1 : 0, em: writeInWidthEm(w.text) }))
    .sort((a, b) => a.anon - b.anon || a.em - b.em || a.i - b.i)
    .map((x) => x.w);
}

const isLong = (w: WriteIn) => Array.from(w.text).length > LONG_WRITE_IN_CHARS;

/**
 * The `k` answers kept whole when the TV shows `k` of them: the first `k` in keep order, except that past 2 whole
 * answers a long one would cap the parade at 2, so those are the first `k` short answers in keep order. A long answer
 * that ranks narrow (`"i"×61`) never folds short answers that fit. Fewer than `k` when there aren't any.
 */
function keepFirst(answers: WriteIn[], k: number): WriteIn[] {
  const kept = keepOrder(answers);
  return k <= MAX_LONG_WRITE_INS ? kept.slice(0, k) : kept.filter((w) => !isLong(w)).slice(0, k);
}

/**
 * The most write-ins the TV may show in full (option C's ceiling, before the rendered fit), weighing every answer: the
 * largest `k` such that `keepFirst(k)` holds `k` answers and `k` is at most 4 when they are all of them, at most 3
 * beside "+N more", and at most 2 when one of them is long. "Long" counts code points, so it only caps the parade;
 * whether those bubbles fit is decided from the rendered panel (`HotSeatTvStage` drops full bubbles into "+N more"
 * until the reveal fits).
 */
export function writeInCeiling(answers: WriteIn[]): number {
  for (let k = Math.min(answers.length, MAX_WRITE_IN_BUBBLES); k > 0; k--) {
    const cap = k === answers.length ? MAX_WRITE_IN_BUBBLES : MAX_WRITE_IN_BUBBLES - 1;
    const kept = keepFirst(answers, k);
    if (k <= cap && kept.length === k && (k <= MAX_LONG_WRITE_INS || !kept.some(isLong))) return k;
  }
  return 0;
}

/**
 * Picks the write-ins the TV shows in full (no paging): `keepFirst` of `room` (at most `writeInCeiling`)
 * answers, shown in parade order. So when the rendered fit drops a bubble it folds the widest one,
 * and a short answer is never folded for a wider one. Every other answer folds into one "+N more
 * write-ins" bubble wearing the faces of their authors (an anonymous answer adds to N with no face). So the parade
 * never holds more than 4 bubbles, and each author shows exactly once.
 */
export function writeInParade(answers: WriteIn[], room: number = writeInCeiling(answers)): WriteInParade {
  const ordered = paradeOrder(answers);
  const n = Math.max(0, Math.min(Math.floor(room), writeInCeiling(answers)));
  const keep = new Set(keepFirst(answers, n));
  const rest = ordered.filter((w) => !keep.has(w));
  return {
    shown: ordered.filter((w) => keep.has(w)),
    more: { count: rest.length, seatIds: [...new Set(rest.flatMap((w) => w.seatIds))].sort() },
  };
}

/**
 * How far (px) the reveal board runs past what the TV panel can show: the panel's own box when it is capped (short
 * screens clip it), or the stage zone below the panel. Positive = it overflows and a full bubble must fold away.
 * Offsets are layout boxes, so the bubbles' pop-in transforms never count.
 */
export function revealOverflowPx(m: {
  /** Bottom of the reveal board inside the panel's padding box (`offsetTop + offsetHeight`). */
  boardBottom: number;
  /** The panel's padding-box height (`clientHeight`): capped by `max-height` to the stage zone. */
  panelClient: number;
  /** The panel's top inside the stage zone (`offsetTop`) and its top + bottom border widths. */
  panelTop: number;
  borders: number;
  /** The stage zone's height (`clientHeight`). */
  zoneHeight: number;
}): number {
  const visible = Math.min(m.panelClient, m.zoneHeight - m.panelTop - m.borders);
  return m.boardBottom - visible;
}

/**
 * How far (px) the write-in bubbles run past the parade's own box. The parade is the reveal board's flexible part (it
 * shrinks so the vote split, the scoreboard and the "Next in Ns" pill keep their height), so on a full panel the board
 * stays inside it and only this shows the bubbles don't fit. Layout offsets, so the bubbles'
 * pop-in transforms and tails never count.
 */
export function paradeOverflowPx(m: {
  /** The bubble list's top inside the parade (`list.offsetTop − parade.offsetTop`) and its height (`offsetHeight`). */
  listTop: number;
  listHeight: number;
  /** The height the parade was given (`clientHeight`). */
  paradeHeight: number;
}): number {
  return m.listTop + m.listHeight - m.paradeHeight;
}

/** How far (px) the reveal must shrink before it fits: the worse of the board and the parade (0 when unmeasured). */
export function revealFoldPx(
  board: Parameters<typeof revealOverflowPx>[0] | null,
  parade: Parameters<typeof paradeOverflowPx>[0] | null,
): number {
  if (!board && !parade) return 0;
  return Math.max(board ? revealOverflowPx(board) : -Infinity, parade ? paradeOverflowPx(parade) : -Infinity);
}

/** Faces drawn beside one option before the rest collapse into `+N`. */
export const MAX_PICKER_FACES = 5;

/** Who picked what at the reveal: seats per choice id plus the write-in authors, each in seat-id order. */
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

/**
 * Seated players first, then the roster (Most Likely To nominees may not be seated tonight), then the reveal's record
 * of seats that left the room since (a guest who voted and closed their phone).
 */
export function memberIndex(
  snapshot: LobbySnapshot,
  membersById: Record<string, HotSeatMember> = {},
  reveal?: RevealData,
): Record<string, HotSeatMember> {
  const out: Record<string, HotSeatMember> = {};
  for (const [memberId, m] of Object.entries(reveal?.departedSeats ?? {})) out[memberId] = { memberId, ...m };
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

// ---------------------------------------------------------------------------
// DER-76 Read the Room / Spot the Minority reveal
// ---------------------------------------------------------------------------

/** Who called it on a survey-split reveal: the seats the server paid, in seat-id order. */
export function splitCallers(reveal: RevealData): string[] {
  return [...new Set(reveal.winnerSeatIds)].sort();
}

/** The side the family picked (`null` on a tie at the top or without a split). A Scenario split has up to six sides. */
export function splitMajority(reveal: RevealData): number | null {
  const sides = reveal.surveySplit ?? [];
  if (sides.length < 2) return null;
  const top = Math.max(...sides.map((s) => s.count));
  const at = sides.flatMap((s, i) => (s.count === top ? [i] : []));
  return at.length === 1 ? at[0] : null;
}

// ---------------------------------------------------------------------------
// DER-76 Family Feud boards
// ---------------------------------------------------------------------------

export const FEUD_TEAM_LABEL: Record<FeudTeam, string> = { gold: "Gold", coral: "Coral" };
export const FEUD_TEAMS: readonly FeudTeam[] = ["gold", "coral"];

/** This seat's team on the board (`null` before the server deals it in). */
export function feudTeamOf(view: FeudBoardView, seatId: string): FeudTeam | null {
  if (view.teams.gold.includes(seatId)) return "gold";
  if (view.teams.coral.includes(seatId)) return "coral";
  return null;
}

export function feudBuzzMessage(roundId: string): ShowRoomClientMessage {
  return { type: "show-feud-buzz", roundId };
}

/**
 * This board's pot by owning team. Without `potByTeam` (an older server) the winner holds it all.
 */
export function feudShares(view: FeudBoardView): Record<FeudTeam, number> {
  if (view.potByTeam) return view.potByTeam;
  const none = { gold: 0, coral: 0 };
  return view.winnerTeam ? { ...none, [view.winnerTeam]: view.roundBank } : none;
}

/** "Team Gold banks 40 points!", plus the other team's share when each team banked some (`null`: nobody did). */
export function feudBanksLine(view: FeudBoardView): string | null {
  const shares = feudShares(view);
  const w = view.winnerTeam;
  if (!w || shares[w] <= 0) return null;
  const o: FeudTeam = w === "gold" ? "coral" : "gold";
  const line = `Team ${FEUD_TEAM_LABEL[w]} banks ${shares[w]} points!`;
  return shares[o] > 0 ? `${line} Team ${FEUD_TEAM_LABEL[o]} banks ${shares[o]}.` : line;
}

/** The board's stage as the TV banner reads it. */
export function feudBanner(view: FeudBoardView, members: Record<string, HotSeatMember>): string {
  const team = (t: FeudTeam | undefined) => (t ? `Team ${FEUD_TEAM_LABEL[t]}` : "Nobody");
  switch (view.stage) {
    case "faceoff":
      return "FACEOFF! First to buzz wins control!";
    case "playing": {
      const who = view.buzzedSeatId ? `${memberName(members, view.buzzedSeatId)} buzzed in! ` : "";
      return `${who}${team(view.controlTeam)} has control`;
    }
    case "steal":
      return view.controlTeam ? `STEAL! Team ${FEUD_TEAM_LABEL[view.controlTeam === "gold" ? "coral" : "gold"]}, one guess!` : "STEAL!";
    case "resolved":
      return feudBanksLine(view) ?? (view.stealMissed ? "Steal missed! Nobody banks this board" : "Nobody banked this board");
  }
}

/** The phone's status line for this seat on the board. */
export function feudPhoneStatus(view: FeudBoardView, seatId: string, members: Record<string, HotSeatMember>): string {
  const mine = feudTeamOf(view, seatId);
  if (view.authorSeatId === seatId && view.stage === "faceoff") return "Your board is up! Watch the faceoff…";
  switch (view.stage) {
    case "faceoff":
      // DER-77: with Face-Off reps on the board, only they buzz; their teammates cheer.
      return hasFeudReps(view) && !isFeudRep(view, seatId) ? "FACE-OFF! Your rep is at the buzzer" : "Buzz in to win control for your team!";
    case "playing":
      if (view.buzzedSeatId === seatId) return "You buzzed first! Shout your answer!";
      return view.controlTeam && view.controlTeam === mine ? "Your team has control: name the answers!" : `Team ${view.controlTeam ? FEUD_TEAM_LABEL[view.controlTeam] : "?"} has control`;
    case "steal":
      return view.controlTeam && view.controlTeam !== mine ? "STEAL! Huddle up: one guess for the bank!" : "3 strikes! The other team can steal…";
    case "resolved": {
      const shares = feudShares(view);
      if (mine && shares[mine] > 0) return `Your team banks ${shares[mine]}! 🎉`;
      if (view.winnerTeam && shares[view.winnerTeam] > 0) return `Team ${FEUD_TEAM_LABEL[view.winnerTeam]} banks ${shares[view.winnerTeam]}`;
      return feudBanner(view, members);
    }
  }
}

/** The board as a TV sound cue sees it: which round, what is flipped, how many strikes, who buzzed. */
export interface FeudCue {
  roundId: string;
  view: FeudBoardView;
}

export function feudCue(show: { step: string; prompt?: ShowPrompt; feud?: FeudBoardView } | null | undefined): FeudCue | null {
  return show?.prompt && show.feud ? { roundId: show.prompt.roundId, view: show.feud } : null;
}

/**
 * DER-76: the TV sounds for one board update (`feudBuzz` on a buzz-in, `feudFlip` per flip, `feudStrike` on a
 * strike or a missed steal). A new board, or the first snapshot of one, plays nothing.
 */
export function feudSfx(prev: FeudCue | null, next: FeudCue | null): Array<"feudBuzz" | "feudFlip" | "feudStrike"> {
  if (!prev || !next || prev.roundId !== next.roundId) return [];
  const out: Array<"feudBuzz" | "feudFlip" | "feudStrike"> = [];
  const a = prev.view;
  const b = next.view;
  if (b.buzzedSeatId && b.buzzedSeatId !== a.buzzedSeatId) out.push("feudBuzz");
  const flipped = (v: FeudBoardView) => v.tiles.filter((t) => t.revealed).length;
  if (flipped(b) > flipped(a)) out.push("feudFlip");
  if (b.strikes > a.strikes || (b.stealMissed && !a.stealMissed)) out.push("feudStrike");
  return out;
}

// ---------------------------------------------------------------------------
// DER-77 Face-Off reps (Family Feud and Personal Jeopardy)
// ---------------------------------------------------------------------------

/** The two Face-Off reps a board names (Feud board or Jeopardy clue): only they may buzz. */
export interface FaceoffReps {
  faceoffGoldSeatId?: string;
  faceoffCoralSeatId?: string;
}

export function repOf(reps: FaceoffReps, team: FeudTeam): string | undefined {
  return team === "gold" ? reps.faceoffGoldSeatId : reps.faceoffCoralSeatId;
}

/** The board names at least one rep (an older server names none, and then everyone may buzz). */
export function hasFeudReps(reps: FaceoffReps): boolean {
  return !!(reps.faceoffGoldSeatId || reps.faceoffCoralSeatId);
}

export function isFeudRep(reps: FaceoffReps, seatId: string): boolean {
  return reps.faceoffGoldSeatId === seatId || reps.faceoffCoralSeatId === seatId;
}

/** A rep's name on the TV banner: at most `REP_NAME_MAX` characters (longer ones end in `…`), so the line stays short. */
export const REP_NAME_MAX = 12;
export function repLabel(name: string): string {
  const chars = Array.from(name);
  return chars.length > REP_NAME_MAX ? `${chars.slice(0, REP_NAME_MAX - 1).join("")}…` : name;
}

/** `"Nana vs Jess"` (a team with nobody eligible reads `"Team Coral"`; long names shortened). `null` without reps. */
export function repsVersus(reps: FaceoffReps, members: Record<string, HotSeatMember>): string | null {
  if (!hasFeudReps(reps)) return null;
  const name = (t: FeudTeam) => {
    const id = repOf(reps, t);
    return id ? repLabel(memberName(members, id)) : `Team ${FEUD_TEAM_LABEL[t]}`;
  };
  return `${name("gold")} vs ${name("coral")}`;
}

/** The friendly phone notice for a refused buzz (DER-77): never a scary error toast. `null` for other codes. */
export function buzzRefusalNotice(code: string): string | null {
  if (code === "not_rep") return "📣 Only your team's rep can buzz this one. Cheer them on!";
  if (code === "author_locked") return "👀 That one's about you. Sit back & watch!";
  return null;
}

// ---------------------------------------------------------------------------
// DER-77 Personal Jeopardy
// ---------------------------------------------------------------------------

/** The buzz names the clue the phone saw (`clueSeq`), so a late tap never lands on the next clue. */
export function jeopardyBuzzMessage(roundId: string, clueSeq: number): ShowRoomClientMessage {
  return { type: "show-jeopardy-buzz", roundId, clueSeq };
}

export function jeopardyTeamOf(view: JeopardyPublicState, seatId: string): FeudTeam | null {
  if (view.teams.gold.includes(seatId)) return "gold";
  if (view.teams.coral.includes(seatId)) return "coral";
  return null;
}

/** `show-jeopardy-subject`, kept by the phone: the open clue of `roundId` at `category`/`row` is about this seat. */
export interface JeopardySubjectNotice {
  roundId: string;
  category: number;
  row: number;
}

/** The stored notice names the clue that is up right now (a notice for an older clue or round never counts). */
export function isJeopardySubject(notice: JeopardySubjectNotice | null | undefined, roundId: string, view: JeopardyPublicState): boolean {
  const a = view.active;
  if (!notice || !a || notice.roundId !== roundId) return false;
  if (!(view.phase === "clue" || view.phase === "answering" || view.phase === "rebound")) return false;
  return notice.category === a.category && notice.row === a.row;
}

/** The team whose turn it is right now: the one that buzzed, or the rebounding team. */
const answeringTeam = (view: JeopardyPublicState) => view.buzzedTeam;

/** The TV's status line for the open clue (board phase: whose pick it is). */
export function jeopardyBanner(view: JeopardyPublicState, members: Record<string, HotSeatMember>): string {
  const who = view.buzzedSeatId ? repLabel(memberName(members, view.buzzedSeatId)) : null;
  const team = answeringTeam(view);
  const teamName = team ? `Team ${FEUD_TEAM_LABEL[team]}` : "";
  switch (view.phase) {
    case "board":
      return `Team ${FEUD_TEAM_LABEL[view.pickingTeam]}'s pick!`;
    case "clue":
      return "Reps: first to buzz answers!";
    case "answering":
      return who ? `🔔 ${who} buzzed in for ${teamName}!` : `🔔 ${teamName} buzzed in!`;
    case "rebound":
      return who ? `↩️ Rebound! ${who} answers for ${teamName}` : `↩️ Rebound! ${teamName}, your shot`;
    case "revealed":
      return jeopardyResultLine(view, members);
    case "done":
      return "That's the board!";
  }
}

/** How the clue ended: who won its value, or nobody. */
export function jeopardyResultLine(view: JeopardyPublicState, members: Record<string, HotSeatMember>): string {
  const r = view.lastResult;
  if (!r?.winnerTeam) return "❌ Nobody got it!";
  const who = r.seatId ? `${repLabel(memberName(members, r.seatId))} got it! ` : "";
  return `✅ ${who}Team ${FEUD_TEAM_LABEL[r.winnerTeam]} +${r.value}`;
}

/** The phone's status line for this seat on the open board (the buzzer and the subject card say the rest). */
export function jeopardyPhoneStatus(view: JeopardyPublicState, seatId: string, members: Record<string, HotSeatMember>): string {
  const mine = jeopardyTeamOf(view, seatId);
  switch (view.phase) {
    case "board":
      return view.pickingTeam === mine ? "Your team's pick! Shout a square to the host" : `Team ${FEUD_TEAM_LABEL[view.pickingTeam]} is picking…`;
    case "clue":
      return "Reps: first to buzz answers!";
    case "answering":
    case "rebound":
      if (view.buzzedSeatId === seatId) return view.phase === "rebound" ? "Rebound! Your answer, out loud!" : "You buzzed first! Say your answer out loud!";
      return jeopardyBanner(view, members);
    case "revealed":
      return jeopardyResultLine(view, members);
    case "done":
      return "That's the board! Results are on the TV";
  }
}

/** The board as a TV sound cue sees it (DER-77): which round and where the open clue is. */
export interface JeopardyCue {
  roundId: string;
  view: JeopardyPublicState;
}

export function jeopardyCue(show: { step: string; prompt?: ShowPrompt; jeopardy?: JeopardyPublicState } | null | undefined): JeopardyCue | null {
  return show?.prompt && show.jeopardy ? { roundId: show.prompt.roundId, view: show.jeopardy } : null;
}

/**
 * DER-77: the TV sounds for one Jeopardy update, reusing the Feud clips: `feudBuzz` when a rep buzzes in,
 * `feudFlip` when the host calls an answer correct, `feudStrike` on each wrong answer. A skip is silent, and so are a
 * new board and the first snapshot of one.
 */
export function jeopardySfx(prev: JeopardyCue | null, next: JeopardyCue | null): Array<"feudBuzz" | "feudFlip" | "feudStrike"> {
  if (!prev || !next || prev.roundId !== next.roundId) return [];
  const a = prev.view;
  const b = next.view;
  const out: Array<"feudBuzz" | "feudFlip" | "feudStrike"> = [];
  if (a.phase === "clue" && b.phase === "answering") out.push("feudBuzz");
  const judged = (a.phase === "answering" || a.phase === "rebound") && b.phase !== a.phase;
  if (judged && b.phase === "revealed" && b.lastResult?.winnerTeam) out.push("feudFlip");
  if ((b.triedTeams?.length ?? 0) > (a.triedTeams?.length ?? 0)) out.push("feudStrike");
  return out;
}

// ---------------------------------------------------------------------------
// DER-79 "How it works" pills and Finish the Sentence
// ---------------------------------------------------------------------------

/** One line on how an Act 3 sub-mode plays: a pill on the TV marquee and the phone card. */
export const HOW_IT_WORKS: Partial<Record<RoundKind, string>> = {
  read_the_room: "Bet on the side most of the family picked in the survey",
  spot_the_minority: "Find who sided against the rest of the family",
  open_wall: "Vote for the funniest answer — no self-voting!",
  caption_this: "Write a funny caption, then vote for your favorite",
  fake_caption: "Fool the room with a fake, then spot the real caption",
  freeze_frame: "Predict what happens next, then vote for your favorite",
  finish_sentence: "Write an ending, then vote for the funniest one",
  family_feud: "Reps buzz in, name the top answers. 3 strikes and the other team steals",
  personal_jeopardy: "Pick a square, your rep buzzes, then answer out loud",
  who_wrote_that: "Read the quote, then guess which family member wrote it",
  survey_says: "Guess the family's #1 answer from the pregame survey",
  wyr: "Pick a side, then see how the family splits",
  most_likely: "Vote for the family member most likely to do it",
};

export function howItWorks(kind: RoundKind): string | null {
  return HOW_IT_WORKS[kind] ?? null;
}

/**
 * DER-109: tips for a survey-results round (`surveyRespondents` set): the family answered the question before the
 * show, so the round asks about the answers, never the question again.
 */
export const SURVEY_HOW_IT_WORKS: Partial<Record<RoundKind, string>> = {
  read_the_room: "From the pregame survey: bet on the side most of the family picked",
  spot_the_minority: "From the pregame survey: find who picked the other side",
  who_wrote_that: "From the pregame survey: guess who wrote this answer",
  most_likely: "From the pregame survey: guess who the family named",
};

/** The round's tip: the survey-results wording when the question was answered before the show. */
export function howItWorksFor(prompt: Pick<ShowPrompt, "kind" | "surveyRespondents">): string | null {
  return (prompt.surveyRespondents !== undefined ? SURVEY_HOW_IT_WORKS[prompt.kind] : undefined) ?? howItWorks(prompt.kind);
}

/** DER-110: the phase `rounds[i]` opens (it differs from the round before), else `null`. */
export function phaseOpensAt(rounds: ReadonlyArray<{ phase?: HotSeatPhase }>, i: number): HotSeatPhase | null {
  const phase = rounds[i]?.phase;
  return phase && (i === 0 || rounds[i - 1]?.phase !== phase) ? phase : null;
}

/**
 * DER-110: the phase whose title card the TV shows over this frame: the first round of a phase while it is open, or
 * its reveal when the round opened straight to it (`openedToReveal`: nobody here could guess it), else `null`.
 */
export function phaseCardOf(show: { step: string; prompt: Pick<ShowPrompt, "phase" | "phaseOpens">; revealData?: { openedToReveal?: true } | null }): HotSeatPhase | null {
  const { phase, phaseOpens } = show.prompt;
  if (!phase || !phaseOpens) return null;
  return show.step === "vote" || (show.step === "reveal" && show.revealData?.openedToReveal === true) ? phase : null;
}

/** DER-110: the line under each Act 3 phase's title card on the TV. */
export const HOT_SEAT_PHASE_BLURB: Record<HotSeatPhase, string> = {
  would_you_rather: "How did the family split? Time to find out.",
  finish_sentence: "Fill in the blank, and guess who wrote what.",
  most_likely: "Who in this family would…?",
  family_feud: "Survey says! Reps buzz in for the top answers.",
  personal_jeopardy: "Every clue is about someone in this room.",
};

/** Server cap on an ending (`MAX_SENTENCE_ENDING_CHARS` in `crates/server/src/show_sentence.rs`). */
export const MAX_ENDING_CHARS = 100;

/** The draft clipped to the server cap counted in code points (an emoji is one character, as on the server). */
export function clipEnding(raw: string, limit = MAX_ENDING_CHARS): string {
  const chars = Array.from(raw);
  return chars.length > limit ? chars.slice(0, limit).join("") : raw;
}

/** The friendly phone notice for a refused ending or vote. `null` for other codes. */
export function sentenceRefusalNotice(code: string): string | null {
  if (code === "spectating") return "👀 You joined mid-beat: watch this one, you're in next round!";
  if (code === "self_vote") return "😅 No voting for your own ending!";
  return null;
}

/** How long the TV shows each ballot page (`SENTENCE_PAGE_MS` in `crates/server/src/show_sentence.rs`). */
export const SENTENCE_PAGE_MS = 7_000;

/**
 * Endings per TV page for the longest ending's length in code points, budgeting every character as the widest glyph
 * (a W or a full-width form) at 720p. Mirrors `tv_page_size` in `crates/server/src/show_sentence.rs`, which holds
 * voting open until every page has been shown.
 */
export function sentencePageSize(longest: number): number {
  return longest <= 12 ? 12 : longest <= 30 ? 8 : longest <= 60 ? 4 : 3;
}

/**
 * The TV's ballot pages, in order. The reveal adds a face and a vote count to every ending, so it shows at most 6 a
 * page (reveal paging isn't on the server's clock).
 */
export function sentencePages<T extends { text: string }>(entries: T[], revealed = false): T[][] {
  const longest = Math.max(0, ...entries.map((e) => Array.from(e.text).length));
  const size = Math.min(sentencePageSize(longest), revealed ? 6 : 12);
  const pages: T[][] = [];
  for (let i = 0; i < entries.length; i += size) pages.push(entries.slice(i, i + size));
  return pages;
}

/** The smallest the TV's overflow guard scales a ballot page's type. */
export const SENTENCE_FIT_FLOOR = 0.5;

/** The overflow guard's next type scale for a page that still overflows at `fit`. */
export function shrinkSentenceFit(fit: number): number {
  return Math.max(SENTENCE_FIT_FLOOR, Math.floor(fit * 90) / 100);
}

/** `null` when the ending is empty after trimming; clipped to the server cap otherwise. */
export function sentenceSubmit(roundId: string, raw: string, maxChars = MAX_ENDING_CHARS): Extract<ShowRoomClientMessage, { type: "show-sentence-submit" }> | null {
  const text = clipEnding(raw.trim(), maxChars);
  return text ? { type: "show-sentence-submit", roundId, text } : null;
}

export function sentenceVote(roundId: string, entryId: string): ShowRoomClientMessage {
  return { type: "show-sentence-vote", roundId, entryId };
}

/** `X / Y submitted` (or voted): Y is everyone connected plus anyone already in who dropped. */
export function sentenceProgress(sentence: SentencePublicState, snapshot: LobbySnapshot): { done: number; total: number } {
  const ids = new Set(sentence.stage === "writing" ? sentence.submittedSeatIds : sentence.votedSeatIds);
  const watching = new Set(sentence.spectatorSeatIds ?? []);
  const online = snapshot.players.filter((p) => !watching.has(p.memberId) && (p.connected || ids.has(p.memberId))).length;
  return { done: ids.size, total: Math.max(online, ids.size) };
}

/** The revealed ballot, most votes first (ballot order breaks ties). */
export function sentenceStandings(sentence: SentencePublicState): SentenceEntryView[] {
  return [...sentence.entries].sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0) || a.number - b.number);
}

/** The phone's reveal line on a Finish the Sentence round. */
export function sentenceRevealLine(sentence: SentencePublicState | undefined, seatId: string, points: number, alreadyScored: boolean, noun = "ending"): string {
  const mine = sentence?.entries.find((e) => e.seatId === seatId);
  const pts = points > 0 ? ` +${points.toLocaleString("en-US")} points!` : "";
  if (mine?.crowned) return `👑 Your ${noun} won!${pts}`;
  if (alreadyScored) return "Replay: points already counted.";
  if (mine) return mine.votes ? `Your ${noun} got ${mine.votes} ${mine.votes === 1 ? "vote" : "votes"}!${pts}` : "No votes this time. Results are on the TV!";
  return "Results are on the TV!";
}
