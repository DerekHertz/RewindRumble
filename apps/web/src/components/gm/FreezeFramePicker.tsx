import { useRef, useState } from "react";
import { ArcadeButton, ToyBadge } from "@rewind-rumble/design-system";
import { formatTimestamp } from "../../lib/format";

export interface FreezeFramePickerProps {
  src: string;
  freezeAtSec: number | null | undefined;
  onSave: (sec: number | null) => Promise<void>;
}

/** Scrub a video and pin the exact moment the Freeze Frame act pauses on. */
export function FreezeFramePicker({ src, freezeAtSec, onSave }: FreezeFramePickerProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [now, setNow] = useState(0);
  const [duration, setDuration] = useState(0);
  const [saving, setSaving] = useState(false);

  const seek = (t: number) => {
    const v = video.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.max(0, Math.min(duration || t, t));
    setNow(v.currentTime);
  };

  const save = async (sec: number | null) => {
    setSaving(true);
    try {
      await onSave(sec);
    } finally {
      setSaving(false);
    }
  };

  const saved = typeof freezeAtSec === "number" ? freezeAtSec : null;

  return (
    <div className="rr-freeze">
      <video
        ref={video}
        src={src}
        controls
        playsInline
        preload="metadata"
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
        onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
        onSeeked={(e) => setNow(e.currentTarget.currentTime)}
      />
      {duration > 0 ? (
        <div className="rr-freeze-track" aria-hidden>
          <div className="rr-freeze-head" style={{ left: `${(now / duration) * 100}%` }} />
          {saved !== null ? <div className="rr-freeze-pin" style={{ left: `${(saved / duration) * 100}%` }} title="Freeze point" /> : null}
        </div>
      ) : null}
      <div className="rr-row rr-wrap">
        <ArcadeButton size="sm" variant="neutral" onClick={() => seek(now - 0.1)} aria-label="Back 0.1 seconds">
          ◀ 0.1s
        </ArcadeButton>
        <ToyBadge variant="neutral">⏱ {formatTimestamp(now)}</ToyBadge>
        <ArcadeButton size="sm" variant="neutral" onClick={() => seek(now + 0.1)} aria-label="Forward 0.1 seconds">
          0.1s ▶
        </ArcadeButton>
        <ArcadeButton variant="lavender" disabled={saving} onClick={() => save(Math.round(now * 10) / 10)}>
          📍 Set Freeze Point Here
        </ArcadeButton>
      </div>
      <div className="rr-row rr-wrap">
        {saved !== null ? (
          <>
            <ToyBadge variant="lavender">Freeze at {formatTimestamp(saved)}</ToyBadge>
            <button type="button" className="rr-link-button" onClick={() => seek(saved)}>
              Jump to it
            </button>
            <button type="button" className="rr-link-button" disabled={saving} onClick={() => save(null)}>
              Clear
            </button>
          </>
        ) : (
          <span className="rr-hint">No freeze point yet — scrub to the moment right before the big reveal.</span>
        )}
      </div>
    </div>
  );
}
