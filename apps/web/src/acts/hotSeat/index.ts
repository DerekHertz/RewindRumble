import { HotSeatPlayView, HotSeatRevealBar, revealLine } from "./HotSeatPlayView";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { ACT_TITLE } from "./model";
import type { HotSeatShow } from "./types";

export { HotSeatPlayView, HotSeatRevealBar, HotSeatTvStage };
export type { HotSeatPlayProps, HotSeatTvProps } from "./types";

/** Act 3 registration for `apps/web/src/acts/registry.ts` (PR-C1 shell). */
export const hotSeatModule = {
  phase: "act3_hot_seat",
  title: ACT_TITLE,
  TvStage: HotSeatTvStage,
  PlayView: HotSeatPlayView,
  RevealBar: HotSeatRevealBar,
  revealLine: (show: HotSeatShow, seatId: string) => (show.step === "reveal" ? revealLine(show, seatId) : null),
} as const;
