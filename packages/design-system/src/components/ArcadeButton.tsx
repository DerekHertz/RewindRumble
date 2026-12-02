import React from "react";
import { haptic, sfxEngine, type ArcadeSfxName } from "../audio/engine";
import { Icons } from "../icons";
import { cx, type ArcadeSize, type ArcadeVariant } from "../util";

export interface ArcadeButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ArcadeVariant;
  size?: ArcadeSize;
  fullWidth?: boolean;
  icon?: React.ReactNode;
  iconEnd?: React.ReactNode;
  /** Shows bouncing dots and ignores presses. */
  loading?: boolean;
  /** Chosen but still changeable: face stays pressed in, check sticker on the corner. */
  selected?: boolean;
  /** Committed: face pressed in, lock sticker, no further presses. */
  locked?: boolean;
  /** Synth sound played on press-down. Off by default. */
  sfx?: ArcadeSfxName | null;
  /** Tiny vibration on press (Android phones). */
  haptic?: boolean;
  /** Content alignment inside the face; `start` suits list-style choices. */
  align?: "center" | "start";
}

export const ArcadeButton = React.forwardRef<HTMLButtonElement, ArcadeButtonProps>(function ArcadeButton(
  {
    variant = "coral",
    size = "md",
    fullWidth = false,
    icon,
    iconEnd,
    loading = false,
    selected = false,
    locked = false,
    sfx = null,
    haptic: hapticOn = true,
    align = "center",
    disabled,
    className,
    children,
    type = "button",
    onClick,
    onPointerDown,
    onPointerUp,
    onPointerLeave,
    onPointerCancel,
    onKeyDown,
    onKeyUp,
    onBlur,
    ...rest
  },
  ref,
) {
  const [pressing, setPressing] = React.useState(false);
  const inert = disabled || loading || locked;

  const pressDown = () => {
    if (inert) return;
    setPressing(true);
    sfxEngine.unlock();
    if (sfx) sfxEngine.play(sfx);
    if (hapticOn) haptic(10);
  };
  const release = () => setPressing(false);

  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || locked || undefined}
      aria-pressed={selected || locked ? true : rest["aria-pressed"]}
      className={cx("rr-btn", fullWidth && "rr-btn--full", className)}
      data-variant={variant}
      data-size={size}
      data-align={align}
      data-pressing={pressing || undefined}
      data-selected={selected || undefined}
      data-locked={locked || undefined}
      data-loading={loading || undefined}
      onClick={(e) => {
        if (loading || locked) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      onPointerDown={(e) => {
        if (e.button === 0) pressDown();
        onPointerDown?.(e);
      }}
      onPointerUp={(e) => {
        release();
        onPointerUp?.(e);
      }}
      onPointerLeave={(e) => {
        release();
        onPointerLeave?.(e);
      }}
      onPointerCancel={(e) => {
        release();
        onPointerCancel?.(e);
      }}
      onKeyDown={(e) => {
        if ((e.key === " " || e.key === "Enter") && !e.repeat) pressDown();
        onKeyDown?.(e);
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") release();
        onKeyUp?.(e);
      }}
      onBlur={(e) => {
        release();
        onBlur?.(e);
      }}
    >
      <span className="rr-btn__lip" aria-hidden="true" />
      <span className="rr-btn__face">
        <span className="rr-btn__content">
          {icon ? <span className="rr-btn__icon">{icon}</span> : null}
          {children != null ? <span className="rr-btn__label">{children}</span> : null}
          {iconEnd ? <span className="rr-btn__icon">{iconEnd}</span> : null}
        </span>
        {loading ? (
          <span className="rr-btn__dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        ) : null}
      </span>
      {selected || locked ? (
        <span className="rr-btn__sticker" aria-hidden="true">
          {locked ? <Icons.Lock size="60%" /> : <Icons.Check size="62%" />}
        </span>
      ) : null}
    </button>
  );
});
