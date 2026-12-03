/**
 * Pure finale rules shared by the TV podium and the phone badge: which award is the champion, podium order,
 * place pills, final rank, and each seat's keepsake badge (with a fallback so nobody leaves empty-handed).
 */
import {
  Brain,
  Crown,
  Flame,
  Gamepad2,
  Grid3x3,
  Heart,
  MessagesSquare,
  Moon,
  Search,
  ShieldCheck,
  Star,
  Trophy,
  Wind,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { Award, AwardId, PersonalAward, ShowRoomClientMessage } from "@rewind-rumble/protocol";

export type AwardWinner = Award["winners"][number];

export const AWARD_ICON: Record<AwardId, LucideIcon> = {
  champion: Trophy,
  receipts_detective: Search,
  fastest_finger: Zap,
  hive_mind: Brain,
  hot_seat_magnet: Flame,
  button_masher: Gamepad2,
  toot_monarch: Wind,
  crown_keeper: Crown,
  chatterbox: MessagesSquare,
  night_owl: Moon,
  bingo_crusher: Grid3x3,
  crowd_favorite: Heart,
  survivor: ShieldCheck,
};

export const FALLBACK_ICON: LucideIcon = Star;

/** The Overall Champion board, only when someone is on it (an empty board renders nothing, not a blank podium). */
export function championAward(awards: readonly Award[]): Award | undefined {
  return awards.find((a) => a.id === "champion" && a.winners.length > 0);
}

/** Every superlative except the champion, keeping the server's order; empty-winner awards are dropped. */
export function superlatives(awards: readonly Award[]): Award[] {
  return awards.filter((a) => a.id !== "champion" && a.winners.length > 0);
}

export type Medal = "gold" | "silver" | "bronze";

export function medalFor(place: number): Medal | undefined {
  return place === 1 ? "gold" : place === 2 ? "silver" : place === 3 ? "bronze" : undefined;
}

export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/** Winners by place then value (ties keep server order), capped: the champion podium has exactly three steps. */
export function rankedWinners(winners: readonly AwardWinner[], max = 3): AwardWinner[] {
  return winners
    .map((w, i) => ({ w, i }))
    .sort((a, b) => a.w.place - b.w.place || b.w.value - a.w.value || a.i - b.i)
    .slice(0, max)
    .map(({ w }) => w);
}

/** One medal line on a superlative card: everyone sharing that place, so a tie never hides a name. */
export interface PlaceRow {
  place: number;
  value: number;
  winners: AwardWinner[];
}

/** Gold, silver and bronze lines (`place <= 3`), tied winners grouped on one line in server order. */
export function placeRows(winners: readonly AwardWinner[]): PlaceRow[] {
  const rows = new Map<number, PlaceRow>();
  for (const w of rankedWinners(winners, Number.POSITIVE_INFINITY)) {
    if (w.place > 3) continue;
    const row = rows.get(w.place);
    if (row) row.winners.push(w);
    else rows.set(w.place, { place: w.place, value: w.value, winners: [w] });
  }
  return [...rows.values()];
}

/** Avatars a tied row shows before folding the rest into a "+N" pill (a 28-way tie stays on one line). */
export const TIE_AVATARS = 5;
/** Names a tied line spells out before "+N more". */
export const TIE_NAMES = 4;

/** The first `max` of a tie plus how many fold into the "+N" pill. */
export function capTie<T>(items: readonly T[], max: number): { shown: T[]; extra: number } {
  const n = Math.max(1, max);
  return items.length <= n ? { shown: [...items], extra: 0 } : { shown: items.slice(0, n), extra: items.length - n };
}

/** `Nana, Bob, Cy, Dee +24 more`: a tie's names, capped so a huge tie never runs off its card. */
export function tieNames(names: readonly string[], sep = ", ", max = TIE_NAMES): string {
  const { shown, extra } = capTie(names, max);
  return extra > 0 ? `${shown.join(sep)} +${extra} more` : shown.join(sep);
}

/** Superlative cards per TV page: a 3×2 grid that fits under the podium at full contrast on a 1280×720 TV. */
export const AWARDS_PER_PAGE = 6;
/** How long each page holds before the TV flips to the next one (when motion is allowed). */
export const PAGE_HOLD_MS = 6000;

export function pageCount(items: number, perPage = AWARDS_PER_PAGE): number {
  return Math.max(1, Math.ceil(items / perPage));
}

/** Wraps any page index (negative or past the end) into `0..pages-1`. */
export function wrapPage(page: number, pages: number): number {
  return ((page % pages) + pages) % pages;
}

export function pageItems<T>(items: readonly T[], page: number, perPage = AWARDS_PER_PAGE): T[] {
  const p = wrapPage(page, pageCount(items.length, perPage));
  return items.slice(p * perPage, (p + 1) * perPage);
}

/** The TV flips pages on its own only with motion allowed and something to flip to; the buttons always work. */
export function autoAdvances(reducedMotion: boolean, pages: number): boolean {
  return !reducedMotion && pages > 1;
}

export interface PodiumSlot {
  winner: AwardWinner;
  /** Visual step: 1 is the tall middle block. */
  step: 1 | 2 | 3;
}

/** Classic 2-1-3 podium from the top three champion winners (ties share a step height). */
export function podiumSlots(winners: readonly AwardWinner[]): PodiumSlot[] {
  const [first, second, third] = rankedWinners(winners, 3);
  const step = (w: AwardWinner): 1 | 2 | 3 => (w.place <= 1 ? 1 : w.place === 2 ? 2 : 3);
  const slots: PodiumSlot[] = [];
  if (second) slots.push({ winner: second, step: step(second) });
  if (first) slots.push({ winner: first, step: step(first) });
  if (third) slots.push({ winner: third, step: step(third) });
  return slots;
}

/** Competition rank by final score ("1224" ranking): ties share a rank. Undefined if the seat never scored. */
export function finalRank(scores: Readonly<Record<string, number>>, seatId: string): { rank: number; of: number } | undefined {
  const mine = scores[seatId];
  if (mine === undefined) return undefined;
  const all = Object.values(scores);
  return { rank: 1 + all.filter((s) => s > mine).length, of: all.length };
}

export type Keepsake = { kind: "personal"; award: PersonalAward } | { kind: "fallback"; title: string; blurb: string };

export const FALLBACK_KEEPSAKE: Extract<Keepsake, { kind: "fallback" }> = {
  kind: "fallback",
  title: "2026 Family Legend",
  blurb: "You showed up, you rumbled, you made the year. That counts.",
};

/**
 * This seat's badge: the server's personal award, else the best place this seat holds on any award board,
 * else the Family Legend fallback.
 */
export function keepsakeFor(seatId: string, personalAwards: Readonly<Record<string, PersonalAward>>, awards: readonly Award[]): Keepsake {
  const personal = personalAwards[seatId];
  if (personal) return { kind: "personal", award: personal };
  let best: { award: Award; place: number } | undefined;
  for (const award of awards) {
    for (const w of award.winners) {
      if (w.seatId === seatId && (!best || w.place < best.place)) best = { award, place: w.place };
    }
  }
  if (best) return { kind: "personal", award: { awardId: best.award.id, title: best.award.title, blurb: best.award.blurb } };
  return FALLBACK_KEEPSAKE;
}

export function keepsakeIcon(k: Keepsake): LucideIcon {
  return k.kind === "personal" ? AWARD_ICON[k.award.awardId] : FALLBACK_ICON;
}

export const APPLAUSE: ShowRoomClientMessage = { type: "show-react", reaction: "applause" };

/** Sends one applause; the `+1` only counts when the socket took it (`false` means reconnecting: tap again). */
export function clap(sendShow: (msg: ShowRoomClientMessage) => boolean, claps: number): { claps: number; dropped: boolean } {
  return sendShow(APPLAUSE) ? { claps: claps + 1, dropped: false } : { claps, dropped: true };
}

/** The phone owns the screen for the whole finale: the badge is the keepsake. */
export function finalePlayFocus(): boolean {
  return true;
}
