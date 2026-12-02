import React from "react";
import { cx, type ArcadeVariant } from "../util";

export interface ToyCardProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  /** Physical block lip under the card. */
  elevated?: boolean;
  /** Tints the lip, and the header stripe when `title` is set. */
  accent?: ArcadeVariant;
  padding?: "sm" | "md" | "lg";
  /** Renders a coloured header stripe with this title. */
  title?: React.ReactNode;
  /** Icon / emoji shown in the header stripe. */
  titleIcon?: React.ReactNode;
  /** Small die-cut sticker stuck on the top-right corner (e.g. "NEW", "+3"). */
  sticker?: React.ReactNode;
  /** `stage` = twilight surface for TV screens. */
  tone?: "surface" | "paper" | "stage";
}

export function ToyCard({
  elevated = true,
  accent = "neutral",
  padding = "md",
  title,
  titleIcon,
  sticker,
  tone = "surface",
  className,
  children,
  ...rest
}: ToyCardProps) {
  return (
    <div
      {...rest}
      className={cx("rr-card", className)}
      data-accent={accent}
      data-padding={padding}
      data-tone={tone}
      data-elevated={elevated || undefined}
    >
      {title != null ? (
        <div className="rr-card__stripe">
          {titleIcon ? <span className="rr-card__stripe-icon">{titleIcon}</span> : null}
          <span className="rr-card__stripe-title">{title}</span>
        </div>
      ) : null}
      {children}
      {sticker != null ? <span className="rr-card__sticker">{sticker}</span> : null}
    </div>
  );
}

export interface ToyBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: ArcadeVariant;
  size?: "sm" | "md" | "lg";
  icon?: React.ReactNode;
  /** `soft` = pale tint with deep text; quieter for status chips. */
  appearance?: "solid" | "soft";
  /** Die-cut white border with a little tilt. */
  sticker?: boolean;
}

export function ToyBadge({
  variant = "sunbeam",
  size = "md",
  icon,
  appearance = "solid",
  sticker = false,
  className,
  children,
  ...rest
}: ToyBadgeProps) {
  return (
    <span
      {...rest}
      className={cx("rr-badge", className)}
      data-variant={variant}
      data-size={size}
      data-appearance={appearance}
      data-sticker={sticker || undefined}
    >
      {icon ? <span className="rr-badge__icon">{icon}</span> : null}
      {children}
    </span>
  );
}
