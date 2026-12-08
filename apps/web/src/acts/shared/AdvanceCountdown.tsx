/**
 * D-29 post-reveal auto-advance: a quiet "Next in 6s…" pill with a draining bar on every scored TV reveal card
 * (Acts 1–3 and the Act 5 Goal Count Guess), and "Paused" while the GM holds the reveal. The server owns the clock
 * (`show.advanceTimer`) and moves on by itself; this only interpolates between frames.
 */
import type { AdvanceTimer } from "@rewind-rumble/protocol";
import { useCountdown } from "../roundTimer";
import "./advanceCountdown.css";

/** `Next in 6s…` (whole seconds, rounded up, never below 1 while running) or `Paused`. */
export function advanceLabel(timer: AdvanceTimer, remainingMs: number): string {
  if (timer.paused) return "Paused";
  return `Next in ${Math.max(1, Math.ceil(remainingMs / 1000))}s…`;
}

export function AdvanceCountdown({ timer }: { timer: AdvanceTimer | undefined }) {
  const left = useCountdown(timer);
  if (!timer || left === null) return null;
  const fill = timer.totalMs > 0 ? Math.min(1, left / timer.totalMs) : 0;
  const label = advanceLabel(timer, left);
  return (
    <div
      className={`rr-advance${timer.paused ? " is-paused" : ""}`}
      data-testid="advance-countdown"
      data-paused={String(timer.paused)}
      data-remaining-ms={Math.round(left)}
      role="timer"
      aria-label={timer.paused ? "Auto-advance paused" : label.replace("…", "")}
    >
      <span className="rr-advance-text" aria-hidden>
        {timer.paused ? "⏸ " : ""}
        {label}
      </span>
      <span className="rr-advance-bar" aria-hidden>
        <span className="rr-advance-fill" style={{ transform: `scaleX(${fill})` }} />
      </span>
    </div>
  );
}
