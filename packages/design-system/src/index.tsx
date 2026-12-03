import type { ToyColorId } from "@rewind-rumble/protocol";
import { TOY_RAMPS } from "./tokens";
import "./tokens.css";
import "./components.css";

export type { ArcadeVariant, ArcadeSize, CSSVars } from "./util";
export { VARIANT_CYCLE, cx } from "./util";

export {
  TOY_RAMPS,
  TOY_COLOR_IDS,
  NEUTRALS,
  THEMES,
  SPACE,
  TAP,
  RADII,
  STROKES,
  LIPS,
  ELEVATION,
  MOTION,
  FONTS,
  TYPE_SCALE,
  TYPE_ROLES,
  cssVar,
} from "./tokens";
export type { ColorRamp, RampStop, ThemeName } from "./tokens";

const TOY_LABELS: Record<ToyColorId, string> = {
  coral: "Arcade Coral",
  sunbeam: "Sunbeam",
  mint: "Mint Leaf",
  sky: "Sky Pop",
  lavender: "Lavender",
  peach: "Peach",
  berry: "Berry",
  tangerine: "Tangerine",
};

/** Player toy colours: base hex, lip/shadow hex, display name. */
export const TOY_COLORS: Record<ToyColorId, { hex: string; shadow: string; label: string }> = Object.fromEntries(
  (Object.keys(TOY_LABELS) as ToyColorId[]).map((id) => [
    id,
    { hex: TOY_RAMPS[id][500], shadow: TOY_RAMPS[id][600], label: TOY_LABELS[id] },
  ]),
) as Record<ToyColorId, { hex: string; shadow: string; label: string }>;

export { Icons } from "./icons";
export type { ToyIconProps, ToyIconName } from "./icons";

export { ArcadeButton } from "./components/ArcadeButton";
export type { ArcadeButtonProps } from "./components/ArcadeButton";
export { ToyCard, ToyBadge } from "./components/ToyCard";
export type { ToyCardProps, ToyBadgeProps } from "./components/ToyCard";
export { StickerAvatar, ToyHat } from "./components/StickerAvatar";
export type { StickerAvatarProps, AvatarStatus } from "./components/StickerAvatar";
export { ToastBanner } from "./components/ToastBanner";
export type { ToastBannerProps, ToastTone } from "./components/ToastBanner";
export { StepperDial } from "./components/StepperDial";
export type { StepperDialProps } from "./components/StepperDial";
export { ChoiceGrid } from "./components/ChoiceGrid";
export type { ChoiceGridProps, ChoiceOption } from "./components/ChoiceGrid";
export { ArcadeInput, ArcadeTextarea } from "./components/ArcadeInput";
export type { ArcadeInputProps, ArcadeTextareaProps } from "./components/ArcadeInput";
export { ArcadeModal } from "./components/ArcadeModal";
export type { ArcadeModalProps } from "./components/ArcadeModal";
export { ArcadeTabs } from "./components/ArcadeTabs";
export type { ArcadeTabsProps, ArcadeTab } from "./components/ArcadeTabs";
export { ArcadeProgressBar } from "./components/ArcadeProgressBar";
export type { ArcadeProgressBarProps } from "./components/ArcadeProgressBar";
export { IsometricStageSurface } from "./components/IsometricStageSurface";
export type { IsometricStageSurfaceProps } from "./components/IsometricStageSurface";
export { MuteToggle } from "./components/MuteToggle";
export type { MuteToggleProps } from "./components/MuteToggle";

export { SoundProvider, useArcadeSfx, useMusic } from "./audio/SoundProvider";
export type { SoundProviderProps, ArcadeSfxApi, MusicApi } from "./audio/SoundProvider";
export {
  musicEngine,
  MusicEngine,
  MUSIC_TRACKS,
  MUSIC_MOODS,
  MUSIC_DEFAULT_VOLUME,
  MUSIC_DUCK_LEVEL,
  MUSIC_URGENT_RATE,
  STING_DUCK_MAX_MS,
} from "./audio/music";
export type { MusicMood, MusicTrack, MusicSettings, SfxPlaySource } from "./audio/music";
export { sfxEngine, haptic, SFX_NAMES, SFX_LIBRARY } from "./audio/engine";
export type { ArcadeSfxName, PlayOptions, SfxInfo, SfxSettings, SfxPlayListener } from "./audio/engine";
export { SFX_CLIPS, SFX_SOURCES } from "./audio/clips";
export type { SfxClip, SfxSource } from "./audio/clips";
export { SFX_ATTRIBUTION_SOURCES } from "./audio/samples";
export type { SampleKind } from "./audio/samples";
