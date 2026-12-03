/** GM Studio header: the show's Cozy / Unhinged spice switch (`GET`/`PUT /api/gm/spice`, D-27). */
import { useEffect, useState } from "react";
import type { SpiceLevel } from "@rewind-rumble/protocol";
import { useArcadeSfx } from "@rewind-rumble/design-system";
import { friendlyError } from "../../api/client";
import { SPICE_META, type GmFeudApi } from "./gmFeudApi";

const LEVELS: SpiceLevel[] = ["cozy", "unhinged"];

export interface SpiceSwitchProps {
  value: SpiceLevel | null;
  busy?: boolean;
  /** Why the switch is unavailable (e.g. Demo Mode has no host server). */
  unavailable?: string | null;
  error?: string | null;
  onChange: (spice: SpiceLevel) => void;
}

/** Stateless segmented switch, so tests can walk its buttons without a DOM. */
export function SpiceSwitch({ value, busy = false, unavailable = null, error = null, onChange }: SpiceSwitchProps) {
  const line = unavailable ?? error ?? (value ? SPICE_META[value].line : "Loading the show's tone…");
  return (
    <div className="rr-gm-spice" data-testid="gm-spice-toggle" data-spice={value ?? undefined}>
      <div className="rr-gm-spice-switch" role="radiogroup" aria-label="Show spice">
        <span className="rr-gm-spice-title">Spice</span>
        {LEVELS.map((level) => (
          <button
            key={level}
            type="button"
            role="radio"
            aria-checked={value === level}
            className="rr-gm-spice-option"
            data-level={level}
            disabled={busy || unavailable !== null}
            onClick={() => {
              if (value !== level) onChange(level);
            }}
          >
            <span aria-hidden="true">{SPICE_META[level].emoji}</span> {SPICE_META[level].label}
          </button>
        ))}
      </div>
      <p className={`rr-gm-spice-line${error ? " is-error" : ""}`} role={error ? "alert" : undefined}>
        {line}
      </p>
    </div>
  );
}

/**
 * Optimistic switch with rollback. `onSpice` reports the confirmed level (the Survey tab uses it to
 * point at the matching starter deck).
 */
export async function changeSpice(
  api: Pick<GmFeudApi, "setSpice">,
  next: SpiceLevel,
  previous: SpiceLevel | null,
  set: (spice: SpiceLevel | null) => void,
): Promise<string | null> {
  set(next);
  try {
    set(await api.setSpice(next));
    return null;
  } catch (e) {
    set(previous);
    return friendlyError(e);
  }
}

export function SpiceToggle({
  feudApi,
  unavailable,
  onSpice,
}: {
  feudApi: GmFeudApi;
  unavailable: string | null;
  onSpice: (spice: SpiceLevel | null) => void;
}) {
  const { play } = useArcadeSfx();
  const [spice, setSpice] = useState<SpiceLevel | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (unavailable) return;
    let cancelled = false;
    feudApi
      .getSpice()
      .then((s) => {
        if (cancelled) return;
        setSpice(s);
        onSpice(s);
      })
      .catch((e) => !cancelled && setError(friendlyError(e)));
    return () => {
      cancelled = true;
    };
  }, [feudApi, unavailable, onSpice]);

  return (
    <SpiceSwitch
      value={spice}
      busy={busy}
      unavailable={unavailable}
      error={error}
      onChange={(next) => {
        play("click");
        setBusy(true);
        setError(null);
        void changeSpice(feudApi, next, spice, (s) => {
          setSpice(s);
          onSpice(s);
        }).then((err) => {
          setError(err);
          setBusy(false);
        });
      }}
    />
  );
}
