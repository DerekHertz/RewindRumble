import React from "react";
import { sfxEngine, type ArcadeSfxName } from "../audio/engine";
import { cx, type ArcadeVariant, type CSSVars } from "../util";

export interface ArcadeTab {
  id: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  /** Little count bubble, e.g. unread submissions. */
  badge?: React.ReactNode;
  disabled?: boolean;
}

export interface ArcadeTabsProps {
  tabs: ArcadeTab[];
  value: string;
  onChange: (id: string) => void;
  /** Colour of the raised selected tab. */
  variant?: ArcadeVariant;
  size?: "md" | "lg";
  fullWidth?: boolean;
  sfx?: ArcadeSfxName | null;
  /** Accessible name for the tab list. */
  label?: string;
  /** When set, each tab gets aria-controls=`${panelIdPrefix}-${tab.id}`. */
  panelIdPrefix?: string;
  className?: string;
}

/** Segmented tab bar with a springy sliding "puck" under the active tab. */
export function ArcadeTabs({
  tabs,
  value,
  onChange,
  variant = "sunbeam",
  size = "lg",
  fullWidth = false,
  sfx = "click",
  label,
  panelIdPrefix,
  className,
}: ArcadeTabsProps) {
  const listRef = React.useRef<HTMLDivElement>(null);
  const [puck, setPuck] = React.useState<{ x: number; w: number } | null>(null);

  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const el = list.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(value)}"]`);
      if (el) setPuck({ x: el.offsetLeft, w: el.offsetWidth });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(list);
    return () => ro.disconnect();
  }, [value, tabs.length]);

  const enabled = tabs.filter((t) => !t.disabled);
  const select = (id: string, focus = false) => {
    if (id !== value) {
      if (sfx) sfxEngine.play(sfx);
      onChange(id);
    }
    if (focus) listRef.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`)?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const idx = enabled.findIndex((t) => t.id === value);
    let next: ArcadeTab | undefined;
    if (e.key === "ArrowRight") next = enabled[(idx + 1) % enabled.length];
    else if (e.key === "ArrowLeft") next = enabled[(idx - 1 + enabled.length) % enabled.length];
    else if (e.key === "Home") next = enabled[0];
    else if (e.key === "End") next = enabled[enabled.length - 1];
    if (next) {
      e.preventDefault();
      select(next.id, true);
    }
  };

  const puckStyle: CSSVars | undefined = puck ? { "--_x": `${puck.x}px`, "--_w": `${puck.w}px` } : undefined;

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      className={cx("rr-tabs", fullWidth && "rr-tabs--full", className)}
      data-size={size}
      data-variant={variant}
      onKeyDown={onKeyDown}
    >
      {puck ? <span className="rr-tabs__puck" style={puckStyle} aria-hidden="true" /> : null}
      {tabs.map((t) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            data-tab-id={t.id}
            className="rr-tabs__tab"
            aria-selected={active}
            aria-controls={panelIdPrefix ? `${panelIdPrefix}-${t.id}` : undefined}
            tabIndex={active ? 0 : -1}
            disabled={t.disabled}
            onPointerDown={() => sfxEngine.unlock()}
            onClick={() => select(t.id)}
          >
            {t.icon ? <span className="rr-tabs__icon">{t.icon}</span> : null}
            <span>{t.label}</span>
            {t.badge != null ? <span className="rr-tabs__badge">{t.badge}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
