import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { RoundTimer, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { formatClock, musicMoodFor, remainingAfter, RoundTimerPill, timerTone, URGENT_MS } from "./roundTimer";

const running: RoundTimer = { totalMs: 45_000, remainingMs: 30_000, paused: false };
const show = (phase: string, step = "question") => ({ phase, step }) as unknown as ShowStateSnapshot;

describe("D-24 round countdown", () => {
  it("counts down while running and holds while paused", () => {
    expect(remainingAfter(running, 1_000)).toBe(29_000);
    expect(remainingAfter(running, 99_000)).toBe(0);
    expect(remainingAfter(running, -50)).toBe(30_000);
    expect(remainingAfter({ ...running, paused: true }, 5_000)).toBe(30_000);
  });

  it("formats whole seconds rounded up", () => {
    expect(formatClock(45_000)).toBe("0:45");
    expect(formatClock(60_000)).toBe("1:00");
    expect(formatClock(2_001)).toBe("0:03");
    expect(formatClock(0)).toBe("0:00");
  });

  it("is calm, then urgent in the last 10s; paused and all-in win", () => {
    expect(timerTone(running, URGENT_MS + 1)).toBe("calm");
    expect(timerTone(running, URGENT_MS)).toBe("urgent");
    expect(timerTone({ ...running, paused: true }, 3_000)).toBe("paused");
    expect(timerTone({ ...running, paused: true, allIn: true }, 3_000)).toBe("all-in");
  });

  it("renders the pill with its tone for the journeys", () => {
    const html = renderToStaticMarkup(<RoundTimerPill timer={{ ...running, allIn: true }} variant="tv" />);
    expect(html).toContain('data-testid="round-timer"');
    expect(html).toContain('data-tone="all-in"');
    expect(html).toContain("ALL IN!");
    const paused = renderToStaticMarkup(<RoundTimerPill timer={{ ...running, paused: true }} variant="play" />);
    expect(paused).toContain('data-paused="true"');
    expect(paused).toContain("PAUSED");
  });
});

describe("D-25 TV music moods", () => {
  it("maps each phase to its track", () => {
    expect(musicMoodFor(null)).toBe("lobby");
    expect(musicMoodFor(show("lobby", "idle"))).toBe("lobby");
    expect(musicMoodFor(show("act1_receipts"))).toBe("quiz");
    expect(musicMoodFor(show("act2_freeze_frame", "frozen"))).toBe("quiz");
    expect(musicMoodFor(show("act3_hot_seat", "vote"))).toBe("quiz");
    expect(musicMoodFor(show("act4_save_2026", "stage1_switchboard"))).toBe("mission");
    expect(musicMoodFor(show("act5_wrapped_bingo", "goal_guess"))).toBe("quiz");
    expect(musicMoodFor(show("act5_wrapped_bingo", "bingo_spotlight"))).toBe("finale");
    expect(musicMoodFor(show("finale_awards", "awards"))).toBe("finale");
  });
});
