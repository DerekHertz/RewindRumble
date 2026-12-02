import { HotSeatPlayView } from "./HotSeatPlayView";
import { HotSeatTvStage } from "./HotSeatTvStage";

export { HotSeatPlayView, HotSeatTvStage };
export type { HotSeatPlayProps, HotSeatTvProps } from "./types";

/** Act 3 registration for `apps/web/src/acts/registry.ts` (PR-C1 shell). */
export const hotSeatModule = {
  phase: "act3_hot_seat",
  TvStage: HotSeatTvStage,
  PlayView: HotSeatPlayView,
} as const;
