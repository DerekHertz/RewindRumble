import React from "react";
import { sfxEngine, type ArcadeSfxName } from "../audio/engine";
import { Icons } from "../icons";
import { cx, type ArcadeVariant } from "../util";

export interface ArcadeModalProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  children?: React.ReactNode;
  /** Button row at the bottom. */
  footer?: React.ReactNode;
  size?: "sm" | "md" | "lg";
  /** Header stripe colour. */
  accent?: ArcadeVariant;
  /** Allow Esc / backdrop / ✕ to close. */
  dismissible?: boolean;
  /** Played when the modal opens. */
  sfx?: ArcadeSfxName | null;
  className?: string;
}

/** Built on native <dialog>: focus trap, Esc, and top-layer stacking for free. */
export function ArcadeModal({
  open,
  onClose,
  title,
  children,
  footer,
  size = "md",
  accent = "sunbeam",
  dismissible = true,
  sfx = "pop",
  className,
}: ArcadeModalProps) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      if (sfx) sfxEngine.play(sfx);
    } else if (!open && el.open) {
      el.close();
    }
  }, [open, sfx]);

  return (
    <dialog
      ref={ref}
      className={cx("rr-modal", className)}
      data-size={size}
      data-accent={accent}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (dismissible) onClose();
      }}
      onClick={(e) => {
        if (dismissible && e.target === e.currentTarget) onClose();
      }}
    >
      <div className="rr-modal__panel">
        <header className="rr-modal__head">
          <h2 className="rr-modal__title" id={titleId}>
            {title}
          </h2>
          {dismissible ? (
            <button type="button" className="rr-modal__close" onClick={onClose} aria-label="Close">
              <Icons.Close />
            </button>
          ) : null}
        </header>
        <div className="rr-modal__body">{children}</div>
        {footer ? <footer className="rr-modal__foot">{footer}</footer> : null}
      </div>
    </dialog>
  );
}
