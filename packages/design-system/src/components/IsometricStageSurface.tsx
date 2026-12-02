import React from "react";
import type { ToyColorId } from "@rewind-rumble/protocol";
import { TOY_RAMPS } from "../tokens";
import { cx, type CSSVars } from "../util";

export interface IsometricStageSurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  /** `twilight` for the TV, `paper` for daytime / phone backdrops. */
  tone?: "twilight" | "paper";
  /** Isometric floor grid receding toward the bottom. */
  grid?: boolean;
  /** Colour of the overhead spotlight. `false` turns it off. */
  spotlight?: ToyColorId | false;
  /** Twinkling star specks (twilight only). */
  stars?: boolean;
  /** Fill the parent's height. */
  fill?: boolean;
}

const STAR_SPOTS = [
  [8, 12], [17, 30], [26, 8], [38, 22], [47, 6], [58, 18], [66, 9], [74, 28], [83, 14], [92, 24], [12, 44], [88, 40],
] as const;

/** Backdrop for TV "stage" moments: twilight gradient, spotlight, isometric floor. */
export function IsometricStageSurface({
  tone = "twilight",
  grid = true,
  spotlight = "sunbeam",
  stars = true,
  fill = false,
  className,
  style,
  children,
  ...rest
}: IsometricStageSurfaceProps) {
  const vars: CSSVars = {
    "--_spot": spotlight ? TOY_RAMPS[spotlight][300] : "transparent",
    ...style,
  };
  return (
    <div
      {...rest}
      className={cx("rr-stage", className)}
      data-tone={tone}
      data-fill={fill || undefined}
      data-rr-theme={tone === "twilight" ? "stage" : "paper"}
      style={vars}
    >
      <div className="rr-stage__backdrop" aria-hidden="true">
        {spotlight ? <span className="rr-stage__spot" /> : null}
        {stars && tone === "twilight"
          ? STAR_SPOTS.map(([x, y], i) => (
              <span
                key={i}
                className="rr-stage__star"
                style={{ left: `${x}%`, top: `${y}%`, animationDelay: `${(i * 0.37) % 2.4}s` }}
              />
            ))
          : null}
        {grid ? (
          <span className="rr-stage__floor-wrap">
            <span className="rr-stage__floor" />
          </span>
        ) : null}
      </div>
      <div className="rr-stage__content">{children}</div>
    </div>
  );
}
