import { wrappedBingoPlayFocus } from "./model";
import { WrappedBingoPlayView } from "./WrappedBingoPlayView";
import { WrappedBingoTvStage } from "./WrappedBingoTvStage";

export { WrappedBingoPlayView, WrappedBingoTvStage };
export type { WrappedBingoPlayProps, WrappedBingoTvProps } from "./types";

export const wrappedBingoModule = {
  phase: "act5_wrapped_bingo",
  title: "Family Wrapped & Goal Bingo",
  TvStage: WrappedBingoTvStage,
  PlayView: WrappedBingoPlayView,
  /** The phone needs the screen for an unplaced bet and for the Goal Bingo cheer bar. */
  playFocus: wrappedBingoPlayFocus,
} as const;
