import type React from "react";

export type ArcadeVariant =
  | "coral"
  | "sunbeam"
  | "mint"
  | "sky"
  | "lavender"
  | "peach"
  | "berry"
  | "tangerine"
  | "neutral";

export type ArcadeSize = "sm" | "md" | "lg" | "xl";

export const VARIANT_CYCLE: readonly Exclude<ArcadeVariant, "neutral">[] = [
  "coral",
  "sky",
  "sunbeam",
  "mint",
  "lavender",
  "tangerine",
  "berry",
  "peach",
];

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** CSS custom properties are valid style keys; this keeps TS happy. */
export type CSSVars = React.CSSProperties & Record<`--${string}`, string | number | undefined>;

/** Stable small integer hash for deterministic per-name tilt/colour. */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
