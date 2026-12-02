import { FinalePlayView } from "./FinalePlayView";
import { FinaleTvStage } from "./FinaleTvStage";
import { finalePlayFocus } from "./model";

export { FinalePlayView, FinaleTvStage };
export type { FinalePlayProps, FinaleTvProps } from "./types";

export const finaleModule = {
  phase: "finale_awards",
  title: "2026 Wrapped Awards",
  TvStage: FinaleTvStage,
  PlayView: FinalePlayView,
  /** The badge is the keepsake, so the phone shows it for the whole finale. */
  playFocus: finalePlayFocus,
} as const;
