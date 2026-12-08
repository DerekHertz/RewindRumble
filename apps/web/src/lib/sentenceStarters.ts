/**
 * DER-79 Finish the Sentence starters: the client-side mirror of `crates/server/src/sentence_starters.rs`, so GM Studio,
 * the /submit pitch box and Demo Mode say what's wrong before a round trip (the server stays the authority).
 */
import {
  SENTENCE_STARTER_MAX_CHARS,
  SENTENCE_STARTER_MIN_CHARS,
  type SentenceStarter,
  type SpiceLevel,
} from "@rewind-rumble/protocol";

/** The server's `one_line`: control characters become spaces, then whitespace runs collapse. */
export function oneLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").trim().replace(/\s+/gu, " ");
}

/** The blank the TV draws as an underline. */
export const STARTER_BLANK = "____";

/** The server's `validate_starter` text: one line, with " ____" appended when the starter has no blank. */
export function normalizeStarter(text: string): string {
  const t = oneLine(text);
  return t.includes(STARTER_BLANK) ? t : `${t} ${STARTER_BLANK}`;
}

/** Why a starter can't be saved, or `null` when it can (10+ characters as typed, at most 140 with its blank). */
export function starterProblem(text: string): string | null {
  const typed = Array.from(oneLine(text)).length;
  if (typed < SENTENCE_STARTER_MIN_CHARS || Array.from(normalizeStarter(text)).length > SENTENCE_STARTER_MAX_CHARS) {
    return `A sentence starter is ${SENTENCE_STARTER_MIN_CHARS}–${SENTENCE_STARTER_MAX_CHARS} characters`;
  }
  return null;
}

const UNHINGED = [
  "I knew 2026 was cooked when ____",
  "My 2026 toxic trait was ____",
  "Never trust someone who keeps ____ in their nightstand",
  "I knew the family trip was doomed when ____",
  "The real reason I left the group chat: ____",
  "Grandma would disown me if she found out I ____",
];

const COZY = [
  "The best thing I ate all year was ____",
  "This family's secret superpower is ____",
  "If our family had a reality show, it would be called ____",
  "The holiday tradition we should start next year: ____",
  "My most-used emoji in the family chat is ____",
  "The pet in this family secretly thinks ____",
];

/** The built-in deck (`builtin_starters`), Unhinged first. */
export function builtinStarters(): SentenceStarter[] {
  const deck = (spice: SpiceLevel, tag: string, list: string[]) =>
    list.map((text, i): SentenceStarter => ({ id: `builtin-${tag}-${i + 1}`, text, source: "builtin", spice, approved: true }));
  return [...deck("unhinged", "unhinged", UNHINGED), ...deck("cozy", "cozy", COZY)];
}
