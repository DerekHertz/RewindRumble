/**
 * DER-78: every act intro is a 3-step "How to Play" card. The TV shows big numbered badges (1 / 2 / 3), each with
 * an icon and a one-line instruction, sized from the viewport so the same card reads at 720p, 1080p and 4K
 * (`howToPlay.css`, `howToPlay.test.tsx`). The phone shows the same three steps as short bullets over the Chaos
 * Controller, with "Waiting for host to start...". The GM Remote still paces the move out of the intro.
 */
import type { ReactNode } from "react";
import type { ShowPhase } from "@rewind-rumble/protocol";
import "./howToPlay.css";

/** The acts with a How to Play intro (the Finale has no intro step). */
export type HowToPlayPhase = Extract<ShowPhase, "act1_receipts" | "act2_freeze_frame" | "act3_hot_seat" | "act4_save_2026" | "act5_wrapped_bingo">;

export interface HowToStep {
  emoji: string;
  title: string;
  line: string;
}

export interface HowToPlayGuide {
  /** "Act 1 — Receipts!" */
  title: string;
  steps: readonly [HowToStep, HowToStep, HowToStep];
}

export const HOW_TO_PLAY: Record<HowToPlayPhase, HowToPlayGuide> = {
  act1_receipts: {
    title: "Act 1 — Receipts!",
    steps: [
      { emoji: "📸", title: "Watch the TV", line: "A real 2026 photo, stat, or quote drops on screen." },
      { emoji: "📱", title: "Tap your answer", line: "Pick who or what it is on your phone before the clock runs out." },
      { emoji: "🏆", title: "Score points", line: "Right answers win points and trigger live reveals." },
    ],
  },
  act2_freeze_frame: {
    title: "Act 2 — Freeze Frame",
    steps: [
      { emoji: "🎞️", title: "Catch the freeze", line: "A 2026 photo or clip pauses right before the punchline." },
      { emoji: "🤔", title: "Guess what happened", line: "Lock in your call on your phone before the clock runs out." },
      { emoji: "🎬", title: "Watch the reveal", line: "See the full moment and who nailed it!" },
    ],
  },
  act3_hot_seat: {
    title: "Act 3 — Game Show Showdown (Hot Seat)",
    steps: [
      { emoji: "🗳️", title: "Read the Room & Finish the Sentence", line: "Bet on secret survey picks & write your funniest sentence endings." },
      { emoji: "🔔", title: "Family Feud (Teams!)", line: "Rotating 1-v-1 reps hit the BUZZER, shout answers, avoid 3 strikes!" },
      { emoji: "💎", title: "Personal Jeopardy", line: "Host opens a 2026 clue; your rep buzzes in & shouts the answer!" },
    ],
  },
  act4_save_2026: {
    title: "Act 4 — Save 2026 (Sync Squads)",
    steps: [
      { emoji: "👀", title: "Find your squad on TV", line: "Check which teammates share your control." },
      { emoji: "📣", title: 'Count down "3-2-1!"', line: "Shout it out loud across the room." },
      { emoji: "🚀", title: "Act TOGETHER!", line: "Pull, tap, spin, pump, flip, slide or hold at once to fuel the rocket!" },
    ],
  },
  act5_wrapped_bingo: {
    title: "Act 5 — 2026 Goal Bingo",
    steps: [
      { emoji: "🎯", title: "Guess the count", line: "Tap how many 2026 goals each person crushed (sit out your own card)." },
      { emoji: "✅", title: "Stamp the card live", line: "Watch every completed goal light up square by square." },
      { emoji: "🔥", title: "Heckle from the couch", line: "Mash reaction buttons (🔥 😂 🥅 👏) as cards unfold!" },
    ],
  },
};

export function hasHowToPlay(phase: ShowPhase): phase is HowToPlayPhase {
  return Object.prototype.hasOwnProperty.call(HOW_TO_PLAY, phase);
}

/** The phone's line under the bullets while the host holds the intro. */
export const WAITING_FOR_HOST = "Waiting for host to start...";

/**
 * The TV's How to Play card. `children` is the act's own meta line (round count, cards, a tiny picture) under the
 * steps; `testId` keeps each act's historical intro test id on the card.
 */
export function HowToPlay({ phase, testId, className, children }: { phase: HowToPlayPhase; testId?: string; className?: string; children?: ReactNode }) {
  const guide = HOW_TO_PLAY[phase];
  return (
    <div className={`rr-howto${className ? ` ${className}` : ""}`} data-testid={testId ?? `howto-${phase}`} data-howto={phase}>
      <p className="rr-howto-kicker">How to Play</p>
      <h2 className="rr-howto-title">{guide.title}</h2>
      <ol className="rr-howto-steps" aria-label="How to play">
        {guide.steps.map((s, i) => (
          <li key={s.title} className="rr-howto-step" data-step={i + 1}>
            <span className="rr-howto-badge rr-numeral" aria-hidden>
              {i + 1}
            </span>
            <span className="rr-howto-icon" aria-hidden>
              {s.emoji}
            </span>
            <p className="rr-howto-text">
              <strong>{s.title}</strong>
              <span>{s.line}</span>
            </p>
          </li>
        ))}
      </ol>
      {children ? <div className="rr-howto-meta">{children}</div> : null}
    </div>
  );
}

/** The phone's How to Play card during an act intro: the act, three short bullets and the host wait line. */
export function PhoneHowToPlay({ phase }: { phase: HowToPlayPhase }) {
  const guide = HOW_TO_PLAY[phase];
  return (
    <section className="rr-phone-howto" data-testid="play-howto" data-howto={phase} role="status">
      <p className="rr-phone-howto-kicker">How to Play</p>
      <h2 className="rr-phone-howto-title">{guide.title}</h2>
      <ol className="rr-phone-howto-steps">
        {guide.steps.map((s, i) => (
          <li key={s.title} data-step={i + 1}>
            <span className="rr-phone-howto-badge rr-numeral" aria-hidden>
              {i + 1}
            </span>
            <span aria-hidden>{s.emoji}</span>
            <strong>{s.title}</strong>
          </li>
        ))}
      </ol>
      <p className="rr-phone-howto-wait" data-testid="play-howto-wait">
        {WAITING_FOR_HOST}
      </p>
    </section>
  );
}
