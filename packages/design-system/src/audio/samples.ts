import type { FartKind } from "./fart";

/** Comedy soundboard clips that ship as real recordings (never synth-only). */
export type ComedyKind = "rimshot" | "airhorn" | "dramatic" | "applause" | "honk";

/** Every sound backed by a bundled recording. */
export type SampleKind = FartKind | ComedyKind;

/**
 * Recorded clips (Mixkit, free under the Mixkit License — see samples/LICENSE.md).
 * Bundled with the package so the game works offline. Static `new URL(...)`
 * literals let Vite fingerprint and copy each file.
 */
export const SAMPLE_URLS: Record<SampleKind, readonly string[]> = {
  toot: [
    new URL("./samples/quick-splat.mp3", import.meta.url).href,
    new URL("./samples/fast-splat.mp3", import.meta.url).href,
    new URL("./samples/fart-or-splat.mp3", import.meta.url).href,
  ],
  rip: [
    new URL("./samples/strong-fart.mp3", import.meta.url).href,
    new URL("./samples/fart-triple.mp3", import.meta.url).href,
    new URL("./samples/fart-sound.mp3", import.meta.url).href,
  ],
  rimshot: [
    new URL("./samples/rimshot-joke-accent.mp3", import.meta.url).href,
    new URL("./samples/rimshot-joke-drums.mp3", import.meta.url).href,
  ],
  airhorn: [
    new URL("./samples/airhorn-truck.mp3", import.meta.url).href,
    new URL("./samples/airhorn-party-trumpet.mp3", import.meta.url).href,
  ],
  dramatic: [
    new URL("./samples/dramatic-surprise.mp3", import.meta.url).href,
    new URL("./samples/dramatic-suspense.mp3", import.meta.url).href,
  ],
  applause: [
    new URL("./samples/applause-laugh.mp3", import.meta.url).href,
    new URL("./samples/applause-ovation.mp3", import.meta.url).href,
  ],
  honk: [
    new URL("./samples/honk-clown.mp3", import.meta.url).href,
    new URL("./samples/honk-longhorn.mp3", import.meta.url).href,
  ],
};


export interface DecodedSample {
  buffer: AudioBuffer;
  /** Seconds of leading silence to skip so the sound lands on the press. */
  offset: number;
  /** Peak-normalising gain so every clip hits at a similar level. */
  gain: number;
}

function analyse(buffer: AudioBuffer): Pick<DecodedSample, "offset" | "gain"> {
  let peak = 0;
  let first = Infinity;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]!);
      if (a > peak) peak = a;
      if (a > 0.02 && i < first) first = i;
    }
  }
  const lead = first === Infinity ? 0 : Math.max(0, first - buffer.sampleRate * 0.005);
  return { offset: lead / buffer.sampleRate, gain: peak > 0 ? 0.9 / peak : 1 };
}

/** Decodes clips once and hands back ready buffers synchronously. */
export class SampleBank {
  private decoded = new Map<string, DecodedSample>();
  private loading = new Map<string, Promise<void>>();
  private last = new Map<SampleKind, string>();

  preload(ctx: BaseAudioContext) {
    Object.values(SAMPLE_URLS)
      .flat()
      .forEach((url) => this.load(ctx, url));
  }

  private load(ctx: BaseAudioContext, url: string): Promise<void> {
    const existing = this.loading.get(url);
    if (existing) return existing;
    const p = fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${r.status} ${url}`))))
      .then((bytes) => ctx.decodeAudioData(bytes))
      .then((buffer) => {
        this.decoded.set(url, { buffer, ...analyse(buffer) });
      })
      .catch(() => {
        // Missing/undecodable clip: the synth fallback covers it.
        this.loading.delete(url);
      });
    this.loading.set(url, p);
    return p;
  }

  /** A random decoded clip for `kind`, avoiding an immediate repeat. Null if none are ready yet. */
  pick(kind: SampleKind): DecodedSample | null {
    const ready = SAMPLE_URLS[kind].filter((u) => this.decoded.has(u));
    if (ready.length === 0) return null;
    const pool = ready.length > 1 ? ready.filter((u) => u !== this.last.get(kind)) : ready;
    const url = pool[Math.floor(Math.random() * pool.length)]!;
    this.last.set(kind, url);
    return this.decoded.get(url)!;
  }
}
