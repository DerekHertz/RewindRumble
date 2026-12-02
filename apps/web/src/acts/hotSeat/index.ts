import { HotSeatPlayView, HotSeatRevealBar } from "./HotSeatPlayView";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { ACT_TITLE } from "./model";

export { HotSeatPlayView, HotSeatRevealBar, HotSeatTvStage };
export type { HotSeatPlayProps, HotSeatTvProps } from "./types";

/** Act 3 registration for `apps/web/src/acts/registry.ts` (PR-C1 shell). */
export const hotSeatModule = {
  phase: "act3_hot_seat",
  title: ACT_TITLE,
  TvStage: HotSeatTvStage,
  PlayView: HotSeatPlayView,
  RevealBar: HotSeatRevealBar,
} as const;
