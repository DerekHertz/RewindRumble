import { sfxEngine, type ArcadeSfxName } from "./engine";

/**
 * Background show music: four bundled Mixkit tracks (see music/LICENSE.md),
 * one per show mood. Plays through plain `<audio>` elements so the files
 * stream from disk instead of decoding 3–4 MB into memory, with volume ramped
 * by a small ticker so mood swaps crossfade and stings duck the bed.
 *
 * Music settings are separate from SFX settings: muting music keeps the honks.
 */

export type MusicMood = "lobby" | "quiz" | "mission" | "finale";

export interface MusicTrack {
  mood: MusicMood;
  file: string;
  title: string;
  artist: string;
  mixkitId: number;
  url: string;
}

/** Static `new URL(...)` literals so Vite fingerprints and copies each file. */
export const MUSIC_TRACKS: Readonly<Record<MusicMood, MusicTrack>> = {
  lobby: {
    mood: "lobby",
    file: "lobby-funkee-monkeee.mp3",
    title: "Funkee Monkeee",
    artist: "Michael Ramir C.",
    mixkitId: 1140,
    url: new URL("./music/lobby-funkee-monkeee.mp3", import.meta.url).href,
  },
  quiz: {
    mood: "quiz",
    file: "quiz-light-it-up-boy.mp3",
    title: "Light it Up Boy",
    artist: "Michael Ramir C.",
    mixkitId: 849,
    url: new URL("./music/quiz-light-it-up-boy.mp3", import.meta.url).href,
  },
  mission: {
    mood: "mission",
    file: "mission-karma.mp3",
    title: "Karma",
    artist: "Michael Ramir C.",
    mixkitId: 1183,
    url: new URL("./music/mission-karma.mp3", import.meta.url).href,
  },
  finale: {
    mood: "finale",
    file: "finale-love.mp3",
    title: "Love",
    artist: "Michael Ramir C.",
    mixkitId: 787,
    url: new URL("./music/finale-love.mp3", import.meta.url).href,
  },
};

export const MUSIC_MOODS: readonly MusicMood[] = ["lobby", "quiz", "mission", "finale"];

export const MUSIC_DEFAULT_VOLUME = 0.32;
/** Fraction of the music level kept while anything is ducking it. */
export const MUSIC_DUCK_LEVEL = 0.18;
export const MUSIC_URGENT_RATE = 1.07;
export const MUSIC_CROSSFADE_MS = 600;
const DUCK_MS = 250;
const TICK_MS = 33;
/** How long a big stinger holds the duck. */
export const STING_DUCK_MS = 1200;
const STINGS: ReadonlySet<ArcadeSfxName> = new Set(["rimshot", "airhorn", "dramatic", "applause", "fanfare"]);

export interface MusicSettings {
  /** The mood the show asked for (kept while locked or muted). */
  mood: MusicMood | null;
  muted: boolean;
  volume: number;
  urgent: boolean;
  /** True while any `duckMusic` caller (or a stinger) holds the duck. */
  ducked: boolean;
}

/** The subset of `HTMLAudioElement` the engine drives. */
export interface MusicAudio {
  src: string;
  loop: boolean;
  preload: string;
  volume: number;
  playbackRate: number;
  readonly paused: boolean;
  play(): Promise<void>;
  pause(): void;
}

export interface UnlockSource {
  subscribe(fn: () => void): () => void;
  getSettings(): { unlocked: boolean };
}

export interface MusicStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface MusicEngineDeps {
  createAudio: (url: string) => MusicAudio;
  unlock: UnlockSource;
  prefersReducedMotion: () => boolean;
  now: () => number;
}

interface Deck {
  audio: MusicAudio;
  /** 0..1 crossfade level. */
  fade: number;
  playing: boolean;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function step(current: number, target: number, dtMs: number, spanMs: number): number {
  const delta = dtMs / spanMs;
  return current < target ? Math.min(target, current + delta) : Math.max(target, current - delta);
}

export class MusicEngine {
  private settings: MusicSettings = {
    mood: null,
    muted: false,
    volume: MUSIC_DEFAULT_VOLUME,
    urgent: false,
    ducked: false,
  };
  private listeners = new Set<() => void>();
  private decks = new Map<MusicMood, Deck>();
  private duckers = new Map<string, number>();
  private duckLevel = 1;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  private stingTimer: ReturnType<typeof setTimeout> | null = null;
  private unlocked: boolean;

  constructor(private readonly deps: MusicEngineDeps) {
    this.unlocked = deps.unlock.getSettings().unlocked;
    deps.unlock.subscribe(() => {
      const unlocked = deps.unlock.getSettings().unlocked;
      if (unlocked === this.unlocked) return;
      this.unlocked = unlocked;
      this.sync();
    });
  }

  // ---- settings store (useSyncExternalStore-compatible) --------------------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSettings = (): MusicSettings => this.settings;

  private update(patch: Partial<MusicSettings>) {
    this.settings = { ...this.settings, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  /** Crossfade to `mood`, or fade out and pause on `null`. Deferred until audio unlocks. */
  setMusicMood = (mood: MusicMood | null) => {
    if (mood === this.settings.mood) return;
    this.update({ mood });
    this.sync();
  };

  setMusicMuted = (muted: boolean) => {
    if (muted === this.settings.muted) return;
    this.update({ muted });
    this.applyRate();
    this.sync();
  };

  setMusicVolume = (volume: number) => {
    const v = Number.isFinite(volume) ? clamp01(volume) : MUSIC_DEFAULT_VOLUME;
    if (v === this.settings.volume) return;
    this.update({ volume: v });
    this.mix();
  };

  /**
   * Reference-counted duck: each `true` must be matched by a `false` for the
   * same reason, and music stays ducked while any reason is held.
   */
  duckMusic = (reason: string, active: boolean) => {
    const count = this.duckers.get(reason) ?? 0;
    if (active) this.duckers.set(reason, count + 1);
    else if (count <= 1) this.duckers.delete(reason);
    else this.duckers.set(reason, count - 1);
    const ducked = this.duckers.size > 0;
    if (ducked !== this.settings.ducked) this.update({ ducked });
    this.startTicker();
  };

  /** Hold a short duck under a stinger; back-to-back stings extend it. */
  duckForSting = (ms = STING_DUCK_MS) => {
    if (this.stingTimer) clearTimeout(this.stingTimer);
    else this.duckMusic("sting", true);
    this.stingTimer = setTimeout(() => {
      this.stingTimer = null;
      this.duckMusic("sting", false);
    }, ms);
  };

  /** Subtle tempo lift for a round's final seconds (skipped for reduced motion). */
  setMusicUrgency = (urgent: boolean) => {
    if (urgent !== this.settings.urgent) this.update({ urgent });
    this.applyRate();
  };

  /** The playback rate the bed runs at right now. */
  currentRate(): number {
    const { urgent, muted } = this.settings;
    return urgent && !muted && !this.deps.prefersReducedMotion() ? MUSIC_URGENT_RATE : 1;
  }

  /** Restore + remember mute/volume under `key`. Returns an unsubscribe. */
  persistTo(storage: MusicStorage, key: string): () => void {
    try {
      const raw = storage.getItem(key);
      const stored = raw ? (JSON.parse(raw) as { muted?: unknown; volume?: unknown }) : null;
      if (typeof stored?.muted === "boolean") this.setMusicMuted(stored.muted);
      if (typeof stored?.volume === "number") this.setMusicVolume(stored.volume);
    } catch {
      /* corrupt or unavailable storage: keep defaults */
    }
    let last = "";
    return this.subscribe(() => {
      const { muted, volume } = this.settings;
      const next = JSON.stringify({ muted, volume });
      if (next === last) return;
      last = next;
      try {
        storage.setItem(key, next);
      } catch {
        /* private mode etc. */
      }
    });
  }

  // ---- playback -------------------------------------------------------------
  private deck(mood: MusicMood): Deck {
    let deck = this.decks.get(mood);
    if (!deck) {
      const audio = this.deps.createAudio(MUSIC_TRACKS[mood].url);
      audio.loop = true;
      audio.preload = "auto";
      audio.volume = 0;
      audio.playbackRate = this.currentRate();
      deck = { audio, fade: 0, playing: false };
      this.decks.set(mood, deck);
    }
    return deck;
  }

  /** Start the wanted deck when allowed; everything else fades toward silence. */
  private sync() {
    const { mood, muted } = this.settings;
    if (mood && this.unlocked && !muted) {
      const deck = this.deck(mood);
      if (!deck.playing) {
        deck.playing = true;
        deck.audio.playbackRate = this.currentRate();
        deck.audio.play().catch(() => {
          // Autoplay refused after all: retry on the next unlock/mood change.
          deck.playing = false;
        });
      }
    }
    this.startTicker();
  }

  private applyRate() {
    const rate = this.currentRate();
    this.decks.forEach((d) => {
      d.audio.playbackRate = rate;
    });
  }

  private startTicker() {
    this.mix();
    if (this.ticker) return;
    this.lastTick = this.deps.now();
    this.ticker = setInterval(this.tick, TICK_MS);
  }

  private tick = () => {
    const t = this.deps.now();
    const dt = Math.max(0, t - this.lastTick);
    this.lastTick = t;
    const { mood, muted, ducked } = this.settings;

    const duckTarget = ducked ? MUSIC_DUCK_LEVEL : 1;
    this.duckLevel = step(this.duckLevel, duckTarget, dt, DUCK_MS);
    let moving = this.duckLevel !== duckTarget;

    this.decks.forEach((deck, key) => {
      // Muting is just a fade-out of every deck; the wanted mood is remembered.
      const target = key === mood && deck.playing && !muted ? 1 : 0;
      deck.fade = step(deck.fade, target, dt, MUSIC_CROSSFADE_MS);
      if (deck.fade !== target) moving = true;
      else if (target === 0 && deck.playing) {
        deck.playing = false;
        deck.audio.pause();
      }
    });

    this.mix();
    if (!moving && this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  };

  /** Push the current levels onto the elements. */
  private mix() {
    const level = this.settings.volume * this.duckLevel;
    this.decks.forEach((deck) => {
      deck.audio.volume = clamp01(deck.fade * level);
    });
  }
}

function browserDeps(): MusicEngineDeps {
  return {
    createAudio: (url) => new Audio(url),
    unlock: sfxEngine,
    prefersReducedMotion: () =>
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false,
    now: () => Date.now(),
  };
}

/** Shared singleton; idle (no elements, no network) until `setMusicMood` is called. */
export const musicEngine = new MusicEngine(browserDeps());

sfxEngine.onPlay((name) => {
  if (STINGS.has(name)) musicEngine.duckForSting();
});
