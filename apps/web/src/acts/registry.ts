/**
 * The act registry: one `ActModule` per show phase. `/tv` and `/play` look the current phase up here. Every act
 * phase is registered; the "act ready" fallback in the shells only covers a phase added to the protocol later.
 */
import { createElement, type ReactElement } from "react";
import type { RevealData, ShowPrompt, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { SURVEY_TITLE, surveyMode, ACT_TITLES, type ActModule, type ActPhase, type PlayActProps, type TvActProps } from "./types";
import { receiptsModule } from "./receipts";
import { freezeFrameModule } from "./freezeFrame";
import { hotSeatModule } from "./hotSeat";
import { save2026Module } from "./save2026";
import { wrappedBingoModule } from "./wrappedBingo";
import { finaleModule } from "./finale";
import "./acts.css";

export { ACT_TITLES };

type ModuleMap = { [P in ActPhase]?: ActModule<P> };

export const ACT_MODULES: ModuleMap = {
  act1_receipts: receiptsModule,
  act2_freeze_frame: freezeFrameModule,
  // These acts' own titles are their show names; the header keeps the "Act N ·" prefix every act shares.
  act4_save_2026: save2026Module,
  act3_hot_seat: { ...hotSeatModule, title: `Act 4 · ${hotSeatModule.title}` },
  act5_wrapped_bingo: { ...wrappedBingoModule, title: `Act 5 · ${wrappedBingoModule.title}` },
  finale_awards: { ...finaleModule, title: `Finale · ${finaleModule.title}` },
};

export type ActShow = Extract<ShowStateSnapshot, { phase: ActPhase }>;

export const isActShow = (show: ShowStateSnapshot | null | undefined): show is ActShow => !!show && show.phase !== "lobby";

function moduleFor(show: ActShow): ActModule<ActPhase> | undefined {
  return ACT_MODULES[show.phase] as ActModule<ActPhase> | undefined;
}

export function actTitle(show: ActShow): string {
  if (surveyMode(show)) return SURVEY_TITLE;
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

/**
 * Steps where the room cheers while the phone stays on the Chaos Controller: every reveal, and Act 5's Goal
 * Bingo spotlight (a card being stamped is a reveal in all but name; it has no `revealData`).
 */
export function isCheerStep(show: ActShow): boolean {
  return revealOf(show) !== null || show.step === "bingo_spotlight";
}

/**
 * The act's cheer strip, only on the step it cheers for: Act 4's reactions on its reveal, Act 5's Goal Bingo
 * cheers on the spotlight alone (its Goal Count Guess reveal has no bar, so Simple Mode keeps the pick line).
 */
export function revealBarFor(show: ActShow, rest: Omit<PlayActProps, "show">): ReactElement | null {
  const Bar = moduleFor(show)?.RevealBar;
  return Bar && hasRevealBar(show) ? createElement(Bar, { ...rest, show } as PlayActProps<ActPhase>) : null;
}

/** This seat's own reveal line from the act, or `null` off a reveal or for an act without one. */
export function revealLineFor(show: ActShow, seatId: string): string | null {
  return revealOf(show) ? (moduleFor(show)?.revealLine?.(show, seatId) ?? null) : null;
}

/** Whether `revealBarFor` mounts a cheer strip for this show. */
export function hasRevealBar(show: ActShow): boolean {
  // Act 5's bar is its cheer strip on the spotlight and its reveal card on the Goal Count Guess reveal.
  const barStep = show.phase === "act5_wrapped_bingo" ? show.step === "bingo_spotlight" || show.step === "goal_guess_reveal" : isCheerStep(show);
  return !!moduleFor(show)?.RevealBar && barStep;
}

export function showSteerKey(show: ShowStateSnapshot | null | undefined): string {
  if (!show) return "lobby";
  const round = "prompt" in show ? show.prompt.roundId : "roundIndex" in show ? String(show.roundIndex) : "";
  return `${show.phase}:${show.step}:${round}`;
}

/** A quiz round that is taking answers (Act 1 `prompt`, Act 2 `frozen`, Act 4 `vote`, Act 5 `goal_guess`). */
export interface OpenRound {
  prompt: ShowPrompt;
  answeredSeatIds: string[];
  /**
   * DER-79: the round asks twice (Finish the Sentence: write, then vote), so only the server's list for the current
   * stage locks a phone in; an ack from the writing stage must not lock the vote.
   */
  staged?: true;
}

export function openRound(show: ShowStateSnapshot): OpenRound | null {
  if (!("prompt" in show) || "revealData" in show) return null;
  const staged = ("sentence" in show && !!show.sentence) || ("photoMeme" in show && !!show.photoMeme);
  return { prompt: show.prompt, answeredSeatIds: show.answeredSeatIds, ...(staged ? { staged: true as const } : {}) };
}

export function revealOf(show: ShowStateSnapshot): { prompt: ShowPrompt; revealData: RevealData } | null {
  return "revealData" in show ? { prompt: show.prompt, revealData: show.revealData } : null;
}

export function isLockedIn(round: OpenRound, seatId: string, acceptedRoundId: string | null): boolean {
  return round.answeredSeatIds.includes(seatId) || (!round.staged && acceptedRoundId === round.prompt.roundId);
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
  | { mode: "chaos"; reason: "locked" | "intro" | "reveal" | "watch" | "late"; canChange: boolean };

/** `lateRoundId`: the round the server said this seat joined after it opened (`show-joined-late`): it watches that one. */
export function phoneHandoff(show: ActShow, seatId: string, acceptedRoundId: string | null, changingRoundId: string | null, lateRoundId: string | null = null): PhoneHandoff {
  const mod = moduleFor(show);
  if (lateRoundId !== null && openRound(show)?.prompt.roundId === lateRoundId) return { mode: "chaos", reason: "late", canChange: false };
  if (mod?.playFocus?.({ show, seatId, acceptedRoundId })) return { mode: "answer", changing: false };
  const round = mod?.playFocus ? null : openRound(show);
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
