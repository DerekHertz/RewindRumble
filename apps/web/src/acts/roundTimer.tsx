/**
 * D-24 round countdown, shared by `/tv`, `/play` and `/gm`. The server sends `roundTimer` only when it
 * changes (open, pause/resume, extend, all-in, reveal), so this interpolates `remainingMs` locally while
 * the countdown runs. D-25: the TV's music mood and urgency lift come from here too.
 */
import { useEffect, useState } from "react";
import type { RoundTimer, ShowStateSnapshot } from "@rewind-rumble/protocol";
import type { MusicMood } from "@rewind-rumble/design-system";
import "./roundTimer.css";

/** The last stretch: coral pulse on screens, tempo lift on the TV music. */
export const URGENT_MS = 10_000;
const TICK_MS = 250;

/** What is left `elapsedMs` after the frame that carried `timer` arrived. */
export function remainingAfter(timer: RoundTimer, elapsedMs: number): number {
  return timer.paused ? timer.remainingMs : Math.max(0, timer.remainingMs - Math.max(0, elapsedMs));
}

/** Whole seconds as the room reads them: `0:45`, `1:00`, `0:03`. */
export function formatClock(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export type TimerTone = "calm" | "urgent" | "paused" | "all-in";

export function timerTone(timer: RoundTimer, remainingMs: number): TimerTone {
  if (timer.allIn) return "all-in";
  if (timer.paused) return "paused";
  return remainingMs <= URGENT_MS ? "urgent" : "calm";
}

/** The live remaining time, re-based on every new `timer` frame and ticking while it runs. */
export function useCountdown(timer: RoundTimer | undefined): number | null {
  const [anchor, setAnchor] = useState(() => ({ timer, at: performance.now() }));
  if (anchor.timer !== timer) setAnchor({ timer, at: performance.now() });
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!timer || timer.paused) return;
    const id = setInterval(() => setNow(performance.now()), TICK_MS);
    return () => clearInterval(id);
  }, [timer]);
  if (!timer) return null;
  return remainingAfter(timer, anchor.timer === timer ? now - anchor.at : 0);
}

/**
 * True in the last `URGENT_MS` of a running countdown (not paused, not all in). Flips with one timeout
 * instead of a ticking clock, so a big screen (the TV) never re-renders per tick just for the music.
 */
export function useTimerUrgent(timer: RoundTimer | undefined): boolean {
  const [lateFor, setLateFor] = useState<RoundTimer | null>(null);
  const running = !!timer && !timer.paused && !timer.allIn;
  useEffect(() => {
    if (!timer || timer.paused || timer.allIn || timer.remainingMs <= URGENT_MS) return;
    const t = setTimeout(() => setLateFor(timer), timer.remainingMs - URGENT_MS);
    return () => clearTimeout(t);
  }, [timer]);
  return running && (timer.remainingMs <= URGENT_MS || lateFor === timer);
}

/**
 * D-25 `/tv` music mood for the show: lobby groove, quiz funk for the answer acts (Act 5 Over/Under
 * included), the mission drive for Act 4 and the victory groove for Goal Bingo and the Finale.
 */
export function musicMoodFor(show: ShowStateSnapshot | null | undefined): MusicMood {
  if (!show) return "lobby";
  switch (show.phase) {
    case "lobby":
      return "lobby";
    case "act4_save_2026":
      return "mission";
    case "finale_awards":
      return "finale";
    case "act5_wrapped_bingo":
      return show.step === "bingo_spotlight" ? "finale" : "quiz";
    default:
      return "quiz";
  }
}

const TONE_LABEL: Record<Exclude<TimerTone, "calm" | "urgent">, string> = { paused: "PAUSED", "all-in": "ALL IN!" };

/**
 * The cel-shaded countdown pill: sunbeam fill on paper, a gentle coral pulse in the last 10s (no motion
 * under reduced-motion), a paused badge, and a mint "ALL IN!" flash during the auto-reveal beat.
 */
export function RoundTimerPill({ timer, variant }: { timer: RoundTimer; variant: "tv" | "play" | "gm" }) {
  const left = useCountdown(timer) ?? timer.remainingMs;
  const tone = timerTone(timer, left);
  const fill = timer.totalMs > 0 ? Math.min(1, left / timer.totalMs) : 0;
  const label = tone === "paused" || tone === "all-in" ? TONE_LABEL[tone] : formatClock(left);
  const spoken = tone === "all-in" ? "Everyone's in! Revealing…" : tone === "paused" ? `Timer paused at ${formatClock(left)}` : `${formatClock(left)} left`;
  return (
    <div
      className={`rr-round-timer is-${variant} is-${tone}`}
      data-testid="round-timer"
      data-tone={tone}
      data-paused={String(timer.paused)}
      data-all-in={String(!!timer.allIn)}
      data-remaining-ms={Math.round(left)}
      role="timer"
      aria-label={spoken}
    >
      <span className="rr-round-timer-bar" aria-hidden>
        <span className="rr-round-timer-fill" style={{ transform: `scaleX(${fill})` }} />
      </span>
      <span className="rr-round-timer-text" aria-hidden>
        {tone === "all-in" ? "🎉 " : tone === "paused" ? "⏸ " : "⏱ "}
        {label}
      </span>
      {tone === "paused" && (
        <span className="rr-round-timer-sub" aria-hidden>
          {formatClock(left)}
        </span>
      )}
    </div>
  );
}
