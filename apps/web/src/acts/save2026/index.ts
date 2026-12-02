import { Save2026PlayView } from "./Save2026PlayView";
import { Save2026TvStage } from "./Save2026TvStage";
import type { Save2026Show } from "./types";

export { Save2026PlayView, Save2026TvStage };
export type { Save2026PlayProps, Save2026TvProps } from "./types";

/**
 * Both co-op stages need every phone's controls on screen; the intro and the launch celebration hand the
 * phone back to the Chaos Controller (D-18).
 */
export const save2026PlayFocus = ({ show }: { show: Save2026Show }) => show.step === "stage1_switchboard" || show.step === "stage2_vault_launch";

/** Act 4 registration for `apps/web/src/acts/registry.ts`. */
export const save2026Module = {
  phase: "act4_save_2026",
  title: "Act 4 · Save 2026!",
  TvStage: Save2026TvStage,
  PlayView: Save2026PlayView,
  playFocus: save2026PlayFocus,
} as const;
