/**
 * TypeScript mirror of tokens.css. Components style themselves through the CSS
 * custom properties; these values are for canvas/three.js scenes, charts, and
 * anything that can't read a CSS variable.
 */
import type { ToyColorId } from "@rewind-rumble/protocol";

export type RampStop = 50 | 100 | 200 | 300 | 500 | 600 | 800;
export type ColorRamp = Record<RampStop, string>;

export const TOY_RAMPS: Record<ToyColorId, ColorRamp> = {
  coral: { 50: "#FFEFEE", 100: "#FFDBDA", 200: "#FFB6B4", 300: "#FF8D8A", 500: "#FF5C58", 600: "#C93532", 800: "#6B2834" },
  sunbeam: { 50: "#FFFAED", 100: "#FFF5D7", 200: "#FFEAAC", 300: "#FFDF7E", 500: "#FFD147", 600: "#D49B16", 800: "#705628" },
  mint: { 50: "#EAFAF3", 100: "#D1F5E5", 200: "#A0EACA", 300: "#6BDFAD", 500: "#2CD18A", 600: "#17965F", 800: "#1B5348" },
  sky: { 50: "#EBF6FF", 100: "#D4EBFF", 200: "#A6D7FF", 300: "#75C1FF", 500: "#3AA6FF", 600: "#1C75C8", 800: "#1E4578" },
  lavender: { 50: "#F5F2FF", 100: "#E9E2FF", 200: "#D2C4FF", 300: "#B9A3FF", 500: "#9B7BFF", 600: "#6D49D9", 800: "#42317F" },
  peach: { 50: "#FFF5F1", 100: "#FFE9E1", 200: "#FFD2C1", 300: "#FFB89F", 500: "#FF9A76", 600: "#CC6A48", 800: "#6D403E" },
  berry: { 50: "#FDEDF5", 100: "#FAD7E8", 200: "#F5AED1", 300: "#EF80B7", 500: "#E84A98", 600: "#B5276E", 800: "#62224F" },
  tangerine: { 50: "#FFF4EA", 100: "#FFE6D1", 200: "#FFCBA1", 300: "#FFAF6D", 500: "#FF8C2E", 600: "#C75E0B", 800: "#6B3A23" },
};

export const TOY_COLOR_IDS = Object.keys(TOY_RAMPS) as ToyColorId[];

export const NEUTRALS = {
  ink: "#1F1D36",
  inkMuted: "#5A5675",
  inkSoft: "#8A86A3",
  white: "#FFFFFF",
  paper: { 50: "#FFFCF7", 100: "#FFF8EE", 200: "#FBEFDD", 300: "#F2E3CB", 400: "#E3CFB0", 500: "#CDB592" },
  twilight: { 950: "#12152A", 900: "#1D2238", 800: "#262C48", 700: "#323A5C", 600: "#444D75", 300: "#B9BCD6" },
} as const;

export const THEMES = {
  paper: {
    bg: NEUTRALS.paper[100],
    surface: NEUTRALS.white,
    surfaceSunken: NEUTRALS.paper[200],
    surfaceLip: NEUTRALS.paper[300],
    text: NEUTRALS.ink,
    textMuted: NEUTRALS.inkMuted,
    focus: TOY_RAMPS.sky[600],
  },
  stage: {
    bg: NEUTRALS.twilight[900],
    surface: NEUTRALS.twilight[800],
    surfaceSunken: NEUTRALS.twilight[950],
    surfaceLip: NEUTRALS.twilight[950],
    text: NEUTRALS.paper[100],
    textMuted: NEUTRALS.twilight[300],
    focus: TOY_RAMPS.sunbeam[500],
  },
} as const;

export type ThemeName = keyof typeof THEMES;

export const SPACE = {
  0: 0, 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 7: 32, 8: 40, 9: 48, 10: 64, 11: 80, 12: 96,
} as const;

export const TAP = { min: 56, primary: 72, hero: 92 } as const;

export const RADII = { xs: 8, sm: 12, md: 20, lg: 28, xl: 36, pill: 999 } as const;

export const STROKES = { thin: 2, base: 3, thick: 4 } as const;

export const LIPS = { sm: 4, md: 6, lg: 8, xl: 10 } as const;

export const ELEVATION = {
  ground: {
    sm: "0 6px 12px -6px rgba(31, 29, 54, 0.35)",
    md: "0 12px 24px -10px rgba(31, 29, 54, 0.4)",
    lg: "0 24px 48px -18px rgba(31, 29, 54, 0.5)",
  },
  1: "0 3px 0 rgba(31, 29, 54, 0.14)",
  2: "0 6px 0 rgba(31, 29, 54, 0.16), 0 6px 12px -6px rgba(31, 29, 54, 0.35)",
  3: "0 8px 0 #1F1D36, 0 12px 24px -10px rgba(31, 29, 54, 0.4)",
} as const;

export const MOTION = {
  ease: {
    spring: "cubic-bezier(0.34, 1.56, 0.64, 1)",
    bounce: "cubic-bezier(0.3, 1.8, 0.5, 0.9)",
    press: "cubic-bezier(0.2, 0, 0.4, 1)",
    out: "cubic-bezier(0.22, 1, 0.36, 1)",
  },
  duration: { instant: 60, fast: 120, base: 220, slow: 420, celebrate: 900 },
} as const;

export const FONTS = {
  display: '"Fredoka Variable", "Fredoka", "Nunito Variable", "Nunito", system-ui, -apple-system, sans-serif',
  body: '"Nunito Variable", "Nunito", "Plus Jakarta Sans", system-ui, -apple-system, sans-serif',
} as const;

export const TYPE_SCALE = {
  xs: 14, sm: 16, md: 18, lg: 22, xl: 28, "2xl": 36, "3xl": 48, "4xl": 64, "5xl": 88,
} as const;

/** Text roles → utility class in tokens.css. */
export const TYPE_ROLES = {
  hero: { className: "rr-display-hero", size: 88, weight: 700, family: "display" },
  display1: { className: "rr-display-1", size: 64, weight: 700, family: "display" },
  display2: { className: "rr-display-2", size: 48, weight: 700, family: "display" },
  title1: { className: "rr-title-1", size: 36, weight: 650, family: "display" },
  title2: { className: "rr-title-2", size: 28, weight: 600, family: "display" },
  title3: { className: "rr-title-3", size: 22, weight: 600, family: "display" },
  bodyLg: { className: "rr-body-lg", size: 22, weight: 500, family: "body" },
  body: { className: "rr-body", size: 18, weight: 500, family: "body" },
  label: { className: "rr-label", size: 16, weight: 600, family: "display" },
  caption: { className: "rr-caption", size: 14, weight: 700, family: "body" },
} as const;

/** `cssVar("coral", 500)` → `var(--rr-coral-500)` */
export function cssVar(color: ToyColorId, stop: RampStop = 500): string {
  return `var(--rr-${color}-${stop})`;
}
