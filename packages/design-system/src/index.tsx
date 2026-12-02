import React from "react";
import type { ToyColorId } from "@rewind-rumble/protocol";
import "./tokens.css";

export type ArcadeVariant = "coral" | "sunbeam" | "mint" | "sky" | "lavender" | "neutral";
export type ArcadeSize = "sm" | "md" | "lg" | "xl";

export const TOY_COLORS: Record<ToyColorId, { hex: string; shadow: string; label: string }> = {
  coral: { hex: "#FF5C58", shadow: "#C93532", label: "Arcade Coral" },
  sunbeam: { hex: "#FFD147", shadow: "#D49B16", label: "Sunbeam" },
  mint: { hex: "#2CD18A", shadow: "#17965F", label: "Mint Leaf" },
  sky: { hex: "#3AA6FF", shadow: "#1C75C8", label: "Sky Pop" },
  lavender: { hex: "#9B7BFF", shadow: "#6D49D9", label: "Lavender" },
  peach: { hex: "#FF9A76", shadow: "#CC6A48", label: "Peach" },
  berry: { hex: "#E84A98", shadow: "#B5276E", label: "Berry" },
  tangerine: { hex: "#FF8C2E", shadow: "#C75E0B", label: "Tangerine" },
};

export interface ArcadeButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ArcadeVariant;
  size?: ArcadeSize;
  fullWidth?: boolean;
  icon?: React.ReactNode;
}

export function ArcadeButton({
  variant = "coral",
  size = "md",
  fullWidth = false,
  icon,
  children,
  style,
  ...rest
}: ArcadeButtonProps) {
  const bgMap: Record<ArcadeVariant, [string, string, string]> = {
    coral: ["#FF5C58", "#C93532", "#FFFFFF"],
    sunbeam: ["#FFD147", "#D49B16", "#1F1D36"],
    mint: ["#2CD18A", "#17965F", "#1F1D36"],
    sky: ["#3AA6FF", "#1C75C8", "#FFFFFF"],
    lavender: ["#9B7BFF", "#6D49D9", "#FFFFFF"],
    neutral: ["#FFFFFF", "#D8D2C5", "#1F1D36"],
  };
  const [bg, shadow, fg] = bgMap[variant];
  const pad = size === "xl" ? "18px 28px" : size === "lg" ? "15px 24px" : size === "sm" ? "8px 14px" : "12px 20px";
  return (
    <button
      {...rest}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
        width: fullWidth ? "100%" : undefined,
        minHeight: size === "sm" ? 40 : 56,
        padding: pad,
        border: "2px solid #1F1D36",
        borderRadius: 18,
        background: bg,
        color: fg,
        fontFamily: "var(--rr-font-display)",
        fontWeight: 700,
        fontSize: size === "xl" ? 20 : size === "lg" ? 18 : 16,
        boxShadow: `0 5px 0 ${shadow}`,
        cursor: rest.disabled ? "not-allowed" : "pointer",
        opacity: rest.disabled ? 0.55 : 1,
        ...style,
      }}
    >
      {icon}
      {children}
    </button>
  );
}

export interface ToyCardProps extends React.HTMLAttributes<HTMLDivElement> {
  elevated?: boolean;
  accent?: ArcadeVariant;
  padding?: "sm" | "md" | "lg";
}

export function ToyCard({
  elevated = true,
  accent = "neutral",
  padding = "md",
  children,
  style,
  ...rest
}: ToyCardProps) {
  const pad = padding === "lg" ? 28 : padding === "sm" ? 14 : 20;
  return (
    <div
      {...rest}
      data-accent={accent}
      style={{
        background: "#FFFFFF",
        border: "2px solid #1F1D36",
        borderRadius: 24,
        padding: pad,
        boxShadow: elevated ? "0 6px 0 rgba(31, 29, 54, 0.14)" : undefined,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export interface ToyBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: ArcadeVariant;
}

export function ToyBadge({ variant = "sunbeam", children, style, ...rest }: ToyBadgeProps) {
  return (
    <span
      {...rest}
      data-variant={variant}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "5px 12px",
        borderRadius: 999,
        border: "2px solid #1F1D36",
        background: variant === "neutral" ? "#FFF8EE" : `var(--rr-${variant})`,
        color: variant === "coral" || variant === "sky" || variant === "lavender" ? "#FFFFFF" : "#1F1D36",
        fontFamily: "var(--rr-font-display)",
        fontWeight: 700,
        fontSize: 13,
        ...style,
      }}
    >
      {children}
    </span>
  );
}

export interface StickerAvatarProps {
  name: string;
  imageUrl?: string | null;
  color?: ToyColorId;
  size?: number;
}

export function StickerAvatar({ name, imageUrl, color = "coral", size = 56 }: StickerAvatarProps) {
  const bg = TOY_COLORS[color]?.hex ?? "#FF5C58";
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        border: "4px solid #FFFFFF",
        outline: "2px solid #1F1D36",
        background: bg,
        overflow: "hidden",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: "var(--rr-font-display)",
        fontWeight: 800,
        color: "#FFFFFF",
        fontSize: Math.round(size * 0.4),
        boxShadow: "0 4px 0 rgba(31, 29, 54, 0.2)",
        flexShrink: 0,
      }}
    >
      {imageUrl ? (
        <img src={imageUrl} alt={name} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      ) : (
        name.slice(0, 1).toUpperCase()
      )}
    </div>
  );
}

export interface ToastBannerProps {
  tone?: "success" | "info" | "warning" | "error";
  title: string;
  description?: string;
}

export function ToastBanner({ tone = "info", title, description }: ToastBannerProps) {
  const bg =
    tone === "success"
      ? "#E4FFF2"
      : tone === "warning"
        ? "#FFF4D6"
        : tone === "error"
          ? "#FFE5E5"
          : "#E6F4FF";
  return (
    <div
      role="status"
      style={{
        background: bg,
        border: "2px solid #1F1D36",
        borderRadius: 18,
        padding: "12px 16px",
        fontWeight: 600,
      }}
    >
      <div style={{ fontFamily: "var(--rr-font-display)", fontWeight: 700 }}>{title}</div>
      {description ? <div style={{ fontSize: 14, marginTop: 4, color: "#5A5675" }}>{description}</div> : null}
    </div>
  );
}

export type ArcadeSfxName = "pop" | "click" | "success" | "boing" | "toot" | "snap" | "fanfare";

export function useArcadeSfx() {
  const play = React.useCallback((_sfx: ArcadeSfxName) => {
    // Full Web Audio synthesizer implemented in packages/design-system
  }, []);
  return { play, muted: false, setMuted: (_m: boolean) => {} };
}
