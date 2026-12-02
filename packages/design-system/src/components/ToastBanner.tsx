import React from "react";
import { Icons } from "../icons";
import { cx } from "../util";

export type ToastTone = "success" | "info" | "warning" | "error";

export interface ToastBannerProps {
  tone?: ToastTone;
  title: string;
  description?: string;
  /** Override the tone's default icon. */
  icon?: React.ReactNode;
  /** Extra content on the right (e.g. an ArcadeButton). */
  action?: React.ReactNode;
  /** Shows a close button when provided. */
  onDismiss?: () => void;
  className?: string;
  style?: React.CSSProperties;
}

const TONE_ICON: Record<ToastTone, React.ReactNode> = {
  success: <Icons.Check />,
  info: <Icons.Info />,
  warning: <Icons.Alert />,
  error: <Icons.Close />,
};

export function ToastBanner({ tone = "info", title, description, icon, action, onDismiss, className, style }: ToastBannerProps) {
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cx("rr-toast", className)} data-tone={tone} style={style}>
      <span className="rr-toast__icon" aria-hidden="true">
        {icon ?? TONE_ICON[tone]}
      </span>
      <div className="rr-toast__text">
        <div className="rr-toast__title">{title}</div>
        {description ? <div className="rr-toast__desc">{description}</div> : null}
      </div>
      {action ? <div className="rr-toast__action">{action}</div> : null}
      {onDismiss ? (
        <button type="button" className="rr-toast__close" onClick={onDismiss} aria-label="Dismiss">
          <Icons.Close />
        </button>
      ) : null}
    </div>
  );
}
