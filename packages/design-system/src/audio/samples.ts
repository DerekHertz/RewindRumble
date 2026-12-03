import type { FartKind } from "./fart";

/** GM soundboard and lobby emote sounds that get a full comedy voice, not a UI blip. */
export type ComedyKind = "rimshot" | "airhorn" | "dramatic" | "applause" | "honk";

/** Every comedy sound: farts plus the soundboard. */
export type SampleKind = FartKind | ComedyKind;

/**
 * Comedy voices are synthesized in the browser with Web Audio (see `engine.ts`
 * and `fart.ts`), so the open-source repo ships no recorded clips and the game
 * still works fully offline. Each soundboard sound has a couple of takes so a
 * GM mashing the button doesn't hear the same thing twice in a row.
 *
 * `ms` is how long the take rings, which `onPlay` reports so show music ducks
 * under it for the right length.
 */
export const COMEDY_TAKES = {
  rimshot: [
    { id: "ba-dum-tss", ms: 1300 },
    { id: "snare-crash", ms: 1450 },
  ],
  airhorn: [
    { id: "blast", ms: 1250 },
    { id: "triple", ms: 1500 },
  ],
  dramatic: [
    { id: "dun-dun-dunn", ms: 2300 },
    { id: "suspense-rise", ms: 2600 },
  ],
  applause: [
    { id: "crowd", ms: 2800 },
    { id: "ovation", ms: 3300 },
  ],
  honk: [
    { id: "honk-honk", ms: 620 },
    { id: "longhorn", ms: 820 },
  ],
} as const satisfies Record<ComedyKind, readonly { id: string; ms: number }[]>;

export type ComedyTake<K extends ComedyKind = ComedyKind> = (typeof COMEDY_TAKES)[K][number];

/** Random pitch spread in cents, so repeats don't sound copy-pasted. */
export const PITCH_JITTER: Record<SampleKind, number> = {
  toot: 150,
  rip: 150,
  honk: 120,
  rimshot: 0,
  airhorn: 40,
  dramatic: 0,
  applause: 0,
};

/** Picks a random take for each comedy sound, never the same one twice in a row. */
export class TakePicker {
  private last = new Map<ComedyKind, string>();

  constructor(private rand: () => number = Math.random) {}

  pick<K extends ComedyKind>(kind: K): ComedyTake<K> {
    const takes = COMEDY_TAKES[kind] as readonly ComedyTake<K>[];
    const pool = takes.length > 1 ? takes.filter((t) => t.id !== this.last.get(kind)) : takes;
    const take = pool[Math.floor(this.rand() * pool.length)] ?? takes[0]!;
    this.last.set(kind, take.id);
    return take;
  }
}
