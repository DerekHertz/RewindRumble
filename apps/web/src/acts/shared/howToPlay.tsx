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

const SURVEY_GUIDE: HowToPlayGuide = {
  title: "Act 2 · Unhinged Survey",
  steps: [
    { emoji: "📋", title: "Read the room", line: "Guess how the family answered before the show." },
    { emoji: "🔎", title: "Spot the minority", line: "Find who picked the less popular side." },
    { emoji: "🗳️", title: "Vote on the wall", line: "Pick your favorite anonymous answer, then see who wrote it." },
  ],
};

export const HOW_TO_PLAY: Record<HowToPlayPhase, HowToPlayGuide> = {
  act1_receipts: {
    title: "Act 1 — Receipts!",
    steps: [
      { emoji: "📸", title: "Watch the TV", line: "A real 2026 photo, stat, or quote drops on screen." },
      { emoji: "📱", title: "Tap your answer", line: "Guess who sent it, pick a meme photo, then vote for your favorites." },
      { emoji: "🏆", title: "Score points", line: "Right answers win points and trigger live reveals." },
    ],
  },
  act2_freeze_frame: {
    title: "Act 2 — Freeze Frame",
    steps: [
      { emoji: "🎞️", title: "Catch the freeze", line: "A 2026 photo or clip pauses right before the punchline." },
      { emoji: "🤔", title: "Guess what happened", line: "Write your prediction, then vote for your favorite." },
      { emoji: "🎬", title: "Watch the reveal", line: "Watch the clip roll and see who won the vote!" },
    ],
  },
  act4_save_2026: {
    title: "Act 3 — Save 2026 (Shared Orders)",
    steps: [
      { emoji: "👀", title: "Find your part on TV", line: "Follow the numbered steps or hold to unlock teammates." },
      { emoji: "📣", title: 'Count down "3-2-1!"', line: "Shout it out loud across the room." },
      { emoji: "🚀", title: "Act TOGETHER!", line: "Wait for your turn. On All-Hands Sync, tap together on GO!" },
    ],
  },
  act3_hot_seat: {
    title: "Act 4 — Family Lore Showdown",
    steps: [
      { emoji: "🗳️", title: "Lightning round", line: "Guess who said it or who got nominated, then meet the nominator." },
      { emoji: "🔔", title: "Family Feud (Teams!)", line: "Rotating 1-v-1 reps hit the BUZZER, shout answers, avoid 3 strikes!" },
      { emoji: "💎", title: "Personal Jeopardy", line: "Buzz in yourself. Win the clue to pick next. A miss costs points!" },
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
export function HowToPlay({ phase, testId, className, children, survey }: { survey?: boolean; phase: HowToPlayPhase; testId?: string; className?: string; children?: ReactNode }) {
  const guide = survey ? SURVEY_GUIDE : HOW_TO_PLAY[phase];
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
export function PhoneHowToPlay({ phase, survey }: { survey?: boolean; phase: HowToPlayPhase }) {
  const guide = survey ? SURVEY_GUIDE : HOW_TO_PLAY[phase];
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
