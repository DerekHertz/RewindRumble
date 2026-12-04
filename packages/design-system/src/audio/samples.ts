import { SFX_CLIPS, SFX_SOURCES, type SfxClip, type SfxSource } from "./clips";

/**
 * Comedy sounds are real recorded clips auditioned and picked by ear (issue #54):
 * CC0 1.0 or CC BY 4.0, trimmed, split into takes and levelled to about −16 LUFS
 * by `scripts/process-sfx.mjs`, then committed as MP3 under `./sfx/`. UI blips
 * (click, pop, success…) stay synthesized in `engine.ts`.
 */
export type SampleKind = "toot" | "rip" | "honk" | "rimshot" | "airhorn" | "dramatic" | "applause";

export const SAMPLE_KINDS = Object.keys(SFX_CLIPS) as readonly SampleKind[];

export function isSampleKind(name: string): name is SampleKind {
  return Object.hasOwn(SFX_CLIPS, name);
}

/** Every recorded clip, for preloading. */
export const ALL_CLIPS: readonly SfxClip[] = SAMPLE_KINDS.flatMap((k) => SFX_CLIPS[k]);

/** Sources that CC BY 4.0 requires us to credit on screen (the Kevin MacLeod hits). */
export const SFX_ATTRIBUTION_SOURCES: readonly SfxSource[] = Object.values(SFX_SOURCES).filter((s) => s.license === "CC BY 4.0");

/** Picks a random take for each comedy sound, never the same one twice in a row while two or more are ready. */
export class TakePicker {
  private last = new Map<SampleKind, string>();

  constructor(private rand: () => number = Math.random) {}

  /** Chooses among the takes `ready` accepts (all by default); `undefined` when none is. */
  pick(kind: SampleKind, ready: (id: string) => boolean = () => true): SfxClip | undefined {
    const takes = SFX_CLIPS[kind].filter((t) => ready(t.id));
    const pool = takes.length > 1 ? takes.filter((t) => t.id !== this.last.get(kind)) : takes;
    const take = pool[Math.floor(this.rand() * pool.length)] ?? pool[0];
    if (take) this.last.set(kind, take.id);
    return take;
  }
}
