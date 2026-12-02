import { useArcadeSfx } from "../audio/SoundProvider";
import { Icons } from "../icons";
import { cx } from "../util";

export interface MuteToggleProps {
  className?: string;
  /** Show "Sound on/off" text next to the icon. */
  showLabel?: boolean;
}

/** Round speaker button bound to the shared synth's mute state. */
export function MuteToggle({ className, showLabel = false }: MuteToggleProps) {
  const { muted, toggleMuted, unlock, play } = useArcadeSfx();
  return (
    <button
      type="button"
      className={cx("rr-mute", className)}
      aria-pressed={!muted}
      aria-label={showLabel ? undefined : muted ? "Turn sound on" : "Turn sound off"}
      data-muted={muted || undefined}
      onClick={() => {
        unlock();
        toggleMuted();
        if (muted) play("pop");
      }}
    >
      {muted ? <Icons.SoundOff /> : <Icons.SoundOn />}
      {showLabel ? <span>{muted ? "Sound off" : "Sound on"}</span> : null}
    </button>
  );
}
