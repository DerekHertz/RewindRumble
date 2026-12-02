/**
 * The act registry: one `ActModule` per show phase. `/tv` and `/play` look the current phase up here and fall
 * back to a plain "act ready" banner for phases nobody has registered yet. Later acts add one line each.
 */
import { createElement, type ReactElement } from "react";
import type { RevealData, ShowPrompt, ShowStateSnapshot } from "@rewind-rumble/protocol";
import type { ActModule, ActPhase, PlayActProps, TvActProps } from "./types";
import { receiptsModule } from "./receipts";
import { freezeFrameModule } from "./freezeFrame";
import "./acts.css";

type ModuleMap = { [P in ActPhase]?: ActModule<P> };

export const ACT_MODULES: ModuleMap = {
  act1_receipts: receiptsModule,
  act2_freeze_frame: freezeFrameModule,
};

/** Header text for every act, registered or not. */
export const ACT_TITLES: Record<ActPhase, string> = {
  act1_receipts: "Act 1 · Receipts!",
  act2_freeze_frame: "Act 2 · Freeze Frame!",
  act3_hot_seat: "Act 3 · Hot Seat!",
  act4_save_2026: "Act 4 · Save 2026!",
  act5_wrapped_bingo: "Act 5 · Family Wrapped!",
  finale_awards: "Finale · The 2026 Wrapped Awards!",
};

export type ActShow = Extract<ShowStateSnapshot, { phase: ActPhase }>;

export const isActShow = (show: ShowStateSnapshot | null | undefined): show is ActShow => !!show && show.phase !== "lobby";

/**
 * The module for this show. The lookup is keyed by `show.phase`, so the module's props always match the
 * show it is handed; this is the one place that correlation is asserted.
 */
function moduleFor(show: ActShow): ActModule<ActPhase> | undefined {
  return ACT_MODULES[show.phase] as ActModule<ActPhase> | undefined;
}

export function actTitle(show: ActShow): string {
  return moduleFor(show)?.title ?? ACT_TITLES[show.phase];
}

export function tvStageFor(show: ActShow, rest: Omit<TvActProps, "show">): ReactElement | null {
  const mod = moduleFor(show);
  return mod ? createElement(mod.TvStage, { ...rest, show } as TvActProps<ActPhase>) : null;
}

export function playViewFor(show: ActShow, rest: Omit<PlayActProps, "show">): ReactElement | null {
  const mod = moduleFor(show);
  return mod ? createElement(mod.PlayView, { ...rest, show } as PlayActProps<ActPhase>) : null;
}

/** A quiz round that is taking answers (Act 1 `prompt`, Act 2 `frozen`, Act 3 `vote`, Act 5 `over_under`). */
export interface OpenRound {
  prompt: ShowPrompt;
  answeredSeatIds: string[];
}

export function openRound(show: ShowStateSnapshot): OpenRound | null {
  if (!("prompt" in show) || "revealData" in show) return null;
  return { prompt: show.prompt, answeredSeatIds: show.answeredSeatIds };
}

export function revealOf(show: ShowStateSnapshot): { prompt: ShowPrompt; revealData: RevealData } | null {
  return "revealData" in show ? { prompt: show.prompt, revealData: show.revealData } : null;
}

export function isLockedIn(round: OpenRound, seatId: string, acceptedRoundId: string | null): boolean {
  return round.answeredSeatIds.includes(seatId) || acceptedRoundId === round.prompt.roundId;
}

/**
 * What `/play` shows during an act (D-18: no dead wait screens):
 * - `answer`: the act's view owns the screen (a round is open and this seat has not locked in, or the
 *   player tapped "Change answer").
 * - `chaos`: the status banner over the live Chaos Controller: locked in, the intro, a reveal, or a step
 *   with nothing to answer.
 */
export type PhoneHandoff =
  | { mode: "answer"; changing: boolean }
  | { mode: "chaos"; reason: "locked" | "intro" | "reveal" | "watch"; canChange: boolean };

export function phoneHandoff(show: ActShow, seatId: string, acceptedRoundId: string | null, changingRoundId: string | null): PhoneHandoff {
  const mod = moduleFor(show);
  if (mod?.playFocus) {
    return mod.playFocus({ show, seatId, acceptedRoundId }) ? { mode: "answer", changing: false } : { mode: "chaos", reason: "watch", canChange: false };
  }
  const round = openRound(show);
  if (round) {
    if (!mod) return { mode: "chaos", reason: "watch", canChange: false };
    if (!isLockedIn(round, seatId, acceptedRoundId)) return { mode: "answer", changing: false };
    if (changingRoundId === round.prompt.roundId) return { mode: "answer", changing: true };
    return { mode: "chaos", reason: "locked", canChange: true };
  }
  if (show.step === "intro") return { mode: "chaos", reason: "intro", canChange: false };
  if (revealOf(show)) return { mode: "chaos", reason: "reveal", canChange: false };
  return { mode: "chaos", reason: "watch", canChange: false };
}
