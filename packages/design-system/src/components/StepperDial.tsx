import React from "react";
import { haptic, sfxEngine, type ArcadeSfxName } from "../audio/engine";
import { Icons } from "../icons";
import { cx, type ArcadeVariant, type CSSVars } from "../util";
import { ArcadeButton } from "./ArcadeButton";

export interface StepperDialProps {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label?: React.ReactNode;
  /** Shown under the number, e.g. "messages". */
  unit?: string;
  formatValue?: (value: number) => string;
  variant?: ArcadeVariant;
  disabled?: boolean;
  /** Answer committed: everything freezes and the readout gets a lock. */
  locked?: boolean;
  /** Tick sound per step. */
  sfx?: ArcadeSfxName | null;
  /** Slider under the buttons for big jumps. */
  showSlider?: boolean;
  className?: string;
}

const HOLD_DELAY = 380;
const HOLD_INTERVAL = 90;

export function StepperDial({
  value,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  label,
  unit,
  formatValue = (v) => v.toLocaleString(),
  variant = "sky",
  disabled = false,
  locked = false,
  sfx = "click",
  showSlider = true,
  className,
}: StepperDialProps) {
  const id = React.useId();
  const valueRef = React.useRef(value);
  valueRef.current = value;
  const timer = React.useRef<number | null>(null);
  const lastTick = React.useRef(0);
  const inert = disabled || locked;

  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));

  const commit = (next: number, sound = true) => {
    const v = clamp(next);
    if (v === valueRef.current) return false;
    valueRef.current = v;
    onChange(v);
    const now = performance.now();
    if (sound && sfx && now - lastTick.current > 35) {
      lastTick.current = now;
      sfxEngine.play(sfx, { detune: ((v - min) / Math.max(1, max - min)) * 600 - 200 });
    }
    return true;
  };

  const stopHold = React.useCallback(() => {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  React.useEffect(() => stopHold, [stopHold]);

  const startHold = (dir: 1 | -1) => {
    if (inert) return;
    sfxEngine.unlock();
    commit(valueRef.current + dir * step);
    let ticks = 0;
    const tick = () => {
      ticks++;
      // Accelerate on long holds so big ranges are reachable without the slider.
      const mult = ticks > 24 ? 10 : ticks > 10 ? 5 : 1;
      if (!commit(valueRef.current + dir * step * mult)) {
        haptic([8, 30, 8]);
        stopHold();
        return;
      }
      timer.current = window.setTimeout(tick, HOLD_INTERVAL);
    };
    timer.current = window.setTimeout(tick, HOLD_DELAY);
  };

  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  const stepButton = (dir: 1 | -1) => (
    <ArcadeButton
      size="xl"
      variant={variant}
      className="rr-stepper__btn"
      aria-label={dir > 0 ? "Increase" : "Decrease"}
      aria-controls={`${id}-value`}
      disabled={disabled || (dir > 0 ? value >= max : value <= min)}
      locked={locked}
      onPointerDown={(e) => {
        if (e.button === 0) startHold(dir);
      }}
      onPointerUp={stopHold}
      onPointerLeave={stopHold}
      onPointerCancel={stopHold}
      onClick={(e) => {
        // Pointer presses are handled on pointerdown; this catches keyboard / remote activation.
        if (e.detail === 0) commit(valueRef.current + dir * step);
      }}
    >
      {dir > 0 ? <Icons.Plus size={40} /> : <Icons.Minus size={40} />}
    </ArcadeButton>
  );

  return (
    <div className={cx("rr-stepper", className)} data-locked={locked || undefined} data-disabled={disabled || undefined}>
      {label ? (
        <label className="rr-stepper__label" htmlFor={`${id}-range`}>
          {label}
        </label>
      ) : null}
      <div className="rr-stepper__row">
        {stepButton(-1)}
        <output className="rr-stepper__readout" id={`${id}-value`} aria-live="polite">
          <span key={value} className="rr-stepper__value rr-numeral">
            {formatValue(value)}
          </span>
          {unit ? <span className="rr-stepper__unit">{unit}</span> : null}
          {locked ? (
            <span className="rr-stepper__lock" aria-label="Locked in">
              <Icons.Lock size="60%" />
            </span>
          ) : null}
        </output>
        {stepButton(1)}
      </div>
      {showSlider ? (
        <div className="rr-stepper__slider-wrap">
          <input
            id={`${id}-range`}
            className="rr-slider"
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            disabled={inert}
            aria-label={label ? undefined : "Value"}
            aria-valuetext={unit ? `${formatValue(value)} ${unit}` : formatValue(value)}
            data-variant={variant}
            style={{ "--_pct": `${pct}%` } as CSSVars}
            onPointerDown={() => sfxEngine.unlock()}
            onChange={(e) => commit(Number(e.target.value))}
          />
          <div className="rr-stepper__bounds" aria-hidden="true">
            <span>{formatValue(min)}</span>
            <span>{formatValue(max)}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
