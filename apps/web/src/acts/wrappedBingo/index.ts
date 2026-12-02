import { BingoCheerBar, WrappedBingoPlayView } from "./WrappedBingoPlayView";
import { WrappedBingoTvStage } from "./WrappedBingoTvStage";

export { BingoCheerBar, WrappedBingoPlayView, WrappedBingoTvStage };
export type { BingoCheerBarProps, WrappedBingoPlayProps, WrappedBingoTvProps } from "./types";

/**
 * Act 5 registration for `apps/web/src/acts/registry.ts`. No `playFocus`: the Over/Under bet is a plain quiz
 * round, so the shell's default handoff gives an unplaced bet the whole screen and a placed one the "Locked in"
 * banner, the "Change" button and the live Chaos Controller (D-18). The Goal Bingo cheers ride above the
 * Chaos Controller as the `RevealBar`.
 */
export const wrappedBingoModule = {
  phase: "act5_wrapped_bingo",
  title: "Family Wrapped & Goal Bingo",
  TvStage: WrappedBingoTvStage,
  PlayView: WrappedBingoPlayView,
  RevealBar: BingoCheerBar,
} as const;
