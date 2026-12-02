import React from "react";
import { Icons } from "../icons";
import { cx } from "../util";

interface FieldChrome {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  /** Error message; also flips the field into its error look. */
  error?: React.ReactNode;
  /** Field height / text size. `lg` is the grandparent-friendly default. */
  fieldSize?: "md" | "lg";
}

function Field({
  id,
  label,
  hint,
  error,
  counter,
  children,
}: FieldChrome & { id: string; counter?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rr-field" data-invalid={error ? true : undefined}>
      {label ? (
        <label className="rr-field__label" htmlFor={id}>
          {label}
        </label>
      ) : null}
      {children}
      {error || hint || counter ? (
        <div className="rr-field__foot">
          {error ? (
            <span className="rr-field__error" id={`${id}-msg`}>
              <span className="rr-field__error-icon" aria-hidden="true">
                <Icons.Alert />
              </span>
              {error}
            </span>
          ) : hint ? (
            <span className="rr-field__hint" id={`${id}-msg`}>
              {hint}
            </span>
          ) : (
            <span />
          )}
          {counter}
        </div>
      ) : null}
    </div>
  );
}

export interface ArcadeInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "size">, FieldChrome {
  /** Icon inside the field on the left. */
  leading?: React.ReactNode;
}

export const ArcadeInput = React.forwardRef<HTMLInputElement, ArcadeInputProps>(function ArcadeInput(
  { label, hint, error, fieldSize = "lg", leading, id, className, ...rest },
  ref,
) {
  const autoId = React.useId();
  const fieldId = id ?? autoId;
  return (
    <Field id={fieldId} label={label} hint={hint} error={error}>
      <span className="rr-field__box" data-size={fieldSize} data-has-leading={leading ? true : undefined}>
        {leading ? (
          <span className="rr-field__leading" aria-hidden="true">
            {leading}
          </span>
        ) : null}
        <input
          {...rest}
          ref={ref}
          id={fieldId}
          className={cx("rr-field__control", className)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? `${fieldId}-msg` : undefined}
        />
      </span>
    </Field>
  );
});

export interface ArcadeTextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement>, FieldChrome {
  /** Show "12 / 140" under the field when `maxLength` is set. Default true. */
  showCount?: boolean;
}

export const ArcadeTextarea = React.forwardRef<HTMLTextAreaElement, ArcadeTextareaProps>(function ArcadeTextarea(
  { label, hint, error, fieldSize = "lg", showCount = true, id, className, rows = 3, maxLength, value, defaultValue, onChange, ...rest },
  ref,
) {
  const autoId = React.useId();
  const fieldId = id ?? autoId;
  const [uncontrolledLen, setUncontrolledLen] = React.useState(String(defaultValue ?? "").length);
  const len = value != null ? String(value).length : uncontrolledLen;
  const counter =
    showCount && maxLength ? (
      <span className="rr-field__count" data-near={len >= maxLength * 0.9 || undefined}>
        {len} / {maxLength}
      </span>
    ) : null;
  return (
    <Field id={fieldId} label={label} hint={hint} error={error} counter={counter}>
      <span className="rr-field__box rr-field__box--multi" data-size={fieldSize}>
        <textarea
          {...rest}
          ref={ref}
          id={fieldId}
          rows={rows}
          maxLength={maxLength}
          value={value}
          defaultValue={defaultValue}
          onChange={(e) => {
            if (value == null) setUncontrolledLen(e.target.value.length);
            onChange?.(e);
          }}
          className={cx("rr-field__control", className)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? `${fieldId}-msg` : undefined}
        />
      </span>
    </Field>
  );
});
