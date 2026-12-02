import React from "react";
import { cx, type ArcadeVariant, type CSSVars } from "../util";

export interface ArcadeProgressBarProps {
  value: number;
  max?: number;
  label?: React.ReactNode;
  /** Text on the right of the label row; `true` shows a percentage. */
  valueLabel?: React.ReactNode | true;
  variant?: ArcadeVariant;
  size?: "sm" | "md" | "lg";
  /** Animated candy stripes on the fill. */
  striped?: boolean;
  /** Notches dividing the track, e.g. 10 rounds. */
  segments?: number;
  /** Below this fraction (0..1) the bar turns coral and pulses — for countdowns. */
  warnBelow?: number;
  className?: string;
}

export function ArcadeProgressBar({
  value,
  max = 100,
  label,
  valueLabel,
  variant = "sunbeam",
  size = "md",
  striped = true,
  segments,
  warnBelow,
  className,
}: ArcadeProgressBarProps) {
  const frac = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const warn = warnBelow != null && frac <= warnBelow;
  const vars: CSSVars = { "--_pct": `${frac * 100}%` };
  if (segments && segments > 1) vars["--_seg"] = `${100 / segments}%`;
  const right = valueLabel === true ? `${Math.round(frac * 100)}%` : valueLabel;
  return (
    <div className={cx("rr-progress", className)} data-size={size}>
      {label || right ? (
        <div className="rr-progress__head">
          <span className="rr-progress__label">{label}</span>
          {right ? <span className="rr-progress__value rr-numeral">{right}</span> : null}
        </div>
      ) : null}
      <div
        className="rr-progress__track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-label={typeof label === "string" ? label : undefined}
        data-variant={warn ? "coral" : variant}
        data-striped={striped || undefined}
        data-segmented={segments && segments > 1 ? true : undefined}
        data-warn={warn || undefined}
        style={vars}
      >
        <span className="rr-progress__fill" data-empty={frac === 0 || undefined} />
      </div>
    </div>
  );
}
