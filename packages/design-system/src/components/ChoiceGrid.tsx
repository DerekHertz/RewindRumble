import React from "react";
import type { ArcadeSfxName } from "../audio/engine";
import { Icons } from "../icons";
import { cx, VARIANT_CYCLE, type ArcadeVariant } from "../util";
import { ArcadeButton } from "./ArcadeButton";

export interface ChoiceOption {
  id: string;
  label: React.ReactNode;
  sublabel?: React.ReactNode;
  /** Leading visual: a StickerAvatar, emoji, or icon. */
  icon?: React.ReactNode;
  variant?: ArcadeVariant;
  disabled?: boolean;
}

export interface ChoiceGridProps {
  options: ChoiceOption[];
  /** Selected id (single) or ids (multiple). */
  value: string | string[] | null;
  onChange: (id: string) => void;
  columns?: 1 | 2 | 3;
  size?: "lg" | "xl";
  /**
   * `cycle` gives each option its own toy colour; `uniform` uses `variant` for all
   * (falls back per option to `option.variant`).
   */
  colorMode?: "cycle" | "uniform";
  variant?: ArcadeVariant;
  /** Answer committed: unchosen options fade back, chosen one gets a lock. */
  locked?: boolean;
  /** After the reveal: marks the right answer, and wrong picks get an ✗. */
  correctId?: string | null;
  sfx?: ArcadeSfxName | null;
  /** Accessible name for the group. */
  label?: string;
  className?: string;
}

export function ChoiceGrid({
  options,
  value,
  onChange,
  columns = 2,
  size = "lg",
  colorMode = "cycle",
  variant = "neutral",
  locked = false,
  correctId = null,
  sfx = "pop",
  label,
  className,
}: ChoiceGridProps) {
  const selected = new Set(value == null ? [] : Array.isArray(value) ? value : [value]);
  const revealed = correctId != null;

  return (
    <div
      role="group"
      aria-label={label}
      className={cx("rr-choices", className)}
      data-columns={columns}
      data-locked={locked || undefined}
      data-revealed={revealed || undefined}
    >
      {options.map((opt, i) => {
        const isSel = selected.has(opt.id);
        const isCorrect = revealed && opt.id === correctId;
        const isWrong = revealed && isSel && !isCorrect;
        const v = opt.variant ?? (colorMode === "cycle" ? VARIANT_CYCLE[i % VARIANT_CYCLE.length]! : variant);
        return (
          <div
            key={opt.id}
            className="rr-choices__cell"
            data-selected={isSel || undefined}
            data-correct={isCorrect || undefined}
            data-wrong={isWrong || undefined}
            data-dim={(locked || revealed) && !isSel && !isCorrect ? true : undefined}
          >
            <ArcadeButton
              fullWidth
              size={size}
              align={opt.icon ? "start" : "center"}
              variant={v}
              icon={opt.icon}
              sfx={sfx}
              selected={isSel && !locked}
              locked={locked && isSel}
              disabled={opt.disabled || ((locked || revealed) && !isSel)}
              onClick={() => onChange(opt.id)}
            >
              <span className="rr-choices__text">
                <span className="rr-choices__label">{opt.label}</span>
                {opt.sublabel ? <span className="rr-choices__sublabel">{opt.sublabel}</span> : null}
              </span>
            </ArcadeButton>
            {isCorrect ? (
              <span className="rr-choices__verdict" data-kind="correct" aria-label="Correct answer">
                <Icons.Star size="62%" />
              </span>
            ) : null}
            {isWrong ? (
              <span className="rr-choices__verdict" data-kind="wrong" aria-label="Wrong">
                <Icons.Close size="56%" />
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
