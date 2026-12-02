import { Save2026PlayView } from "./Save2026PlayView";
import { Save2026TvStage } from "./Save2026TvStage";

export { Save2026PlayView, Save2026TvStage };
export type { Save2026PlayProps, Save2026TvProps } from "./types";

export const save2026Module = {
  phase: "act4_save_2026",
  TvStage: Save2026TvStage,
  PlayView: Save2026PlayView,
} as const;
