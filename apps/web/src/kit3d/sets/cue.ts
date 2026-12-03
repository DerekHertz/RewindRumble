/**
 * The TV page → 3D stage contract for D-22 (kept free of three.js so the page bundle stays small): which set
 * is up, the round's floor markers, the reveal's seat → destination map, and each act's live props state.
 *
 * `stageCueFor` is the one place that reads `ShowStateSnapshot`; the scene only ever sees a `StageCue`.
 * Spoiler safety: an open round yields markers only; seat picks exist only in `RevealData` (D-22 contract).
 */
import type { OverUnderSide, RevealSeatPick, ShowPhase, ShowStateSnapshot } from "@rewind-rumble/protocol";

export type StageSetId = ShowPhase;

export const STAGE_SET_IDS: readonly StageSetId[] = [
  "lobby",
  "act1_receipts",
  "act2_freeze_frame",
  "act3_hot_seat",
  "act4_save_2026",
  "act5_wrapped_bingo",
  "finale_awards",
];

/** A floor destination: `choice:<id>`, `side:over` / `side:under`, or `text` (the common MacBook). */
export type DestKey = `choice:${string}` | `side:${OverUnderSide}` | "text";

export interface MarkerSpec {
  key: DestKey;
  /** What the floor shows: the phone's letter (A, B, …) or OVER / UNDER. */
  label: string;
}

export interface RevealCue {
  /** Once per round visit: a replayed round (`…#v2`) is a new key. */
  key: string;
  /** Seat id → destination, for every seat with a final accepted answer (abstainers absent). */
  picks: Record<string, DestKey>;
  /** Destination → share of the votes (0–1), for proportional reveal lighting. */
  share: Partial<Record<DestKey, number>>;
  /** The correct / winning destinations (empty on opinion rounds). */
  correct: DestKey[];
}

export interface QuiltCue {
  /** 25 cells: 0 hidden, 1 done, 2 not done, 3 free space. */
  cells: number[];
  spot: number | null;
  /** Completed lines as cell index lists (rows, columns, diagonals). */
  lines: number[][];
  /** Total cheers so far: a bump flicks the pennants. */
  cheers: number;
  member: string;
}

export interface RocketCue {
  /** 0–1 */
  power: number;
  /** 0–1 */
  stability: number;
  /** 0–1 of the vault target. */
  charge: number;
  launched: boolean;
}

export interface StageCue {
  set: StageSetId;
  /** Show step (`idle` in the lobby). */
  step: string;
  /** This round's floor markers in phone order (empty when no round is up). */
  markers: MarkerSpec[];
  reveal: RevealCue | null;
  /** Act 2: the clip is paused. */
  frozen: boolean;
  /** Act 4 switchboard / vault. */
  rocket: RocketCue | null;
  /** Act 5 Goal Bingo spotlight. */
  quilt: QuiltCue | null;
  /** Finale: the champion seat ids (ties share the crown). */
  champions: string[];
}

export const LOBBY_CUE: StageCue = { set: "lobby", step: "idle", markers: [], reveal: null, frozen: false, rocket: null, quilt: null, champions: [] };

const LETTERS = "ABCDEFGH";
/** Phone and TV letter for the i-th choice. */
export const letterOf = (i: number) => LETTERS[i] ?? String(i + 1);

export function destOf(pick: RevealSeatPick): DestKey {
  switch (pick.kind) {
    case "choice":
      return `choice:${pick.choiceId}`;
    case "over_under":
      return `side:${pick.side}`;
    case "text":
      return "text";
    default: {
      const exhaustive: never = pick;
      return exhaustive;
    }
  }
}

const QUILT_LINES: number[][] = (() => {
  const lines: number[][] = [];
  for (let i = 0; i < 5; i++) {
    lines.push([0, 1, 2, 3, 4].map((k) => i * 5 + k));
    lines.push([0, 1, 2, 3, 4].map((k) => k * 5 + i));
  }
  lines.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
  return lines;
})();

/** Completed bingo lines: every cell done or a free space. */
export function completedLines(cells: readonly number[]): number[][] {
  return QUILT_LINES.filter((line) => line.every((i) => cells[i] === 1 || cells[i] === 3));
}

const OVER_UNDER: MarkerSpec[] = [
  { key: "side:under", label: "UNDER" },
  { key: "side:over", label: "OVER" },
];

/** Everything the 3D stage needs from the show, as plain data. */
export function stageCueFor(show: ShowStateSnapshot | null | undefined): StageCue {
  if (!show || show.phase === "lobby") return LOBBY_CUE;
  const cue: StageCue = { ...LOBBY_CUE, set: show.phase, step: show.step };
  if ("prompt" in show) {
    const { prompt } = show;
    const markers: MarkerSpec[] =
      prompt.kind === "over_under" ? OVER_UNDER : prompt.choices.map((c, i) => ({ key: `choice:${c.id}` as DestKey, label: letterOf(i) }));
    if (prompt.allowText) markers.push({ key: "text", label: "✎" });
    cue.markers = markers;
    if ("revealData" in show) {
      const data = show.revealData;
      const picks: Record<string, DestKey> = {};
      for (const [seat, pick] of Object.entries(data.seatPicks ?? {})) picks[seat] = destOf(pick);
      const share: Partial<Record<DestKey, number>> = {};
      if (data.sideTally) {
        const total = data.sideTally.over + data.sideTally.under;
        if (total > 0) {
          share["side:over"] = data.sideTally.over / total;
          share["side:under"] = data.sideTally.under / total;
        }
      } else {
        const total = data.tally.reduce((n, t) => n + t.count, 0);
        if (total > 0) for (const t of data.tally) share[`choice:${t.choiceId}`] = t.count / total;
      }
      const correct: DestKey[] = [];
      if (data.correctChoiceId) correct.push(`choice:${data.correctChoiceId}`);
      if (data.correctSide) correct.push(`side:${data.correctSide}`);
      cue.reveal = { key: `${show.phase}:${prompt.roundId}`, picks, share, correct };
    }
  }
  if (show.phase === "act2_freeze_frame") cue.frozen = show.step === "frozen";
  if (show.phase === "act4_save_2026") {
    const c = show.coopState;
    cue.rocket = {
      power: clamp01(c.power / 100),
      stability: clamp01(c.stability / 100),
      charge: c.vaultCharged ? 1 : clamp01(c.vaultTarget > 0 ? c.vaultCharge / c.vaultTarget : 0),
      launched: c.launched || show.step === "launched",
    };
  }
  if (show.phase === "act5_wrapped_bingo" && show.step === "bingo_spotlight") {
    const b = show.bingoSpotlight;
    const cells = Array.from({ length: 25 }, () => 0);
    for (const c of b.cells) {
      if (c.index < 0 || c.index > 24) continue;
      cells[c.index] = c.freeSpace ? 3 : c.state === "done" ? 1 : c.state === "not_done" ? 2 : 0;
    }
    const cheers = Object.values(b.reactions).reduce<number>((n, v) => n + (v ?? 0), 0);
    cue.quilt = { cells, spot: b.spotlightCell ?? null, lines: completedLines(cells), cheers, member: b.memberId ?? b.memberName };
  }
  if (show.phase === "finale_awards") {
    const champ = show.awards.find((a) => a.id === "champion");
    cue.champions = (champ?.winners ?? []).filter((w) => w.place === 1 && w.seatId).map((w) => w.seatId!);
  }
  return cue;
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

/** One-shot stage events a cue carries, each with a stable key so it plays once per TV. */
export function cueEvents(cue: StageCue): string[] {
  const keys: string[] = [`set:${cue.set}`];
  if (cue.reveal) keys.push(`reveal:${cue.reveal.key}`);
  if (cue.rocket?.launched) keys.push("launch:act4");
  if (cue.set === "finale_awards" && cue.champions.length > 0) keys.push(`crown:${cue.champions.join("|")}`);
  return keys;
}

export type EventMode = "live" | "settled";

/**
 * Plays every stage event once per TV. Events already present in the very first cue this TV sees (a reload
 * or late join into a revealed round, a launched rocket) are `settled`: show the end state, skip the cue.
 */
export class CueTracker {
  private seen = false;
  private readonly done = new Set<string>();

  /** The new events in `cue`, each with how to play it. */
  observe(cue: StageCue): Array<{ key: string; mode: EventMode }> {
    const mode: EventMode = this.seen ? "live" : "settled";
    this.seen = true;
    const out: Array<{ key: string; mode: EventMode }> = [];
    for (const key of cueEvents(cue)) {
      if (this.done.has(key)) continue;
      this.done.add(key);
      out.push({ key, mode });
    }
    return out;
  }
}
