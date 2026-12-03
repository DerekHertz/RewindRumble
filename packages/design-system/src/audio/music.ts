import { sfxEngine, type ArcadeSfxName, type SfxPlayListener } from "./engine";

/**
 * Background show music: four bundled Kevin MacLeod tracks (CC BY 4.0, see
 * music/LICENSE.md), one per show mood. Plays through plain `<audio>` elements
 * so the files stream from disk instead of decoding megabytes into memory, with
 * volume ramped by a small ticker so mood swaps crossfade and stings duck the bed.
 *
 * Music settings are separate from SFX settings: muting music keeps the honks.
 */

export type MusicMood = "lobby" | "quiz" | "mission" | "finale";

export interface MusicTrack {
  mood: MusicMood;
  file: string;
  title: string;
  artist: string;
  isrc: string;
  /** Where the bundled file was downloaded from. */
  sourceUrl: string;
  license: string;
  licenseUrl: string;
  /** Credit line CC BY 4.0 requires wherever the track is used. */
  attribution: string;
  url: string;
}

const CC_BY_4 = "CC BY 4.0";
const CC_BY_4_URL = "https://creativecommons.org/licenses/by/4.0/";
const INCOMPETECH = "https://incompetech.com/music/royalty-free/mp3-royaltyfree/";
const credit = (title: string) =>
  `"${title}" Kevin MacLeod (incompetech.com) Licensed under Creative Commons: By Attribution 4.0 License ${CC_BY_4_URL}`;

/** Static `new URL(...)` literals so Vite fingerprints and copies each file. */
export const MUSIC_TRACKS: Readonly<Record<MusicMood, MusicTrack>> = {
  lobby: {
    mood: "lobby",
    file: "lobby-local-forecast.mp3",
    title: "Local Forecast",
    artist: "Kevin MacLeod",
    isrc: "USUAN1300010",
    sourceUrl: `${INCOMPETECH}Local%20Forecast.mp3`,
    license: CC_BY_4,
    licenseUrl: CC_BY_4_URL,
    attribution: credit("Local Forecast"),
    url: new URL("./music/lobby-local-forecast.mp3", import.meta.url).href,
  },
  quiz: {
    mood: "quiz",
    file: "quiz-funkorama.mp3",
    title: "Funkorama",
    artist: "Kevin MacLeod",
    isrc: "USUAN1100474",
    sourceUrl: `${INCOMPETECH}Funkorama.mp3`,
    license: CC_BY_4,
    licenseUrl: CC_BY_4_URL,
    attribution: credit("Funkorama"),
    url: new URL("./music/quiz-funkorama.mp3", import.meta.url).href,
  },
  mission: {
    mood: "mission",
    file: "mission-electro-cabello.mp3",
    title: "Electro Cabello",
    artist: "Kevin MacLeod",
    isrc: "USUAN1400048",
    sourceUrl: `${INCOMPETECH}Electro%20Cabello.mp3`,
    license: CC_BY_4,
    licenseUrl: CC_BY_4_URL,
    attribution: credit("Electro Cabello"),
    url: new URL("./music/mission-electro-cabello.mp3", import.meta.url).href,
  },
  finale: {
    mood: "finale",
    file: "finale-winner-winner.mp3",
    title: "Winner Winner!",
    artist: "Kevin MacLeod",
    isrc: "USUAN1400036",
    sourceUrl: `${INCOMPETECH}Winner%20Winner.mp3`,
    license: CC_BY_4,
    licenseUrl: CC_BY_4_URL,
    attribution: credit("Winner Winner!"),
    url: new URL("./music/finale-winner-winner.mp3", import.meta.url).href,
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
/** Duck hold for a stinger whose length is unknown. */
export const STING_DUCK_MS = 1200;
/** Longest a single stinger may hold the duck, so a bogus length can't leave music stuck low. */
export const STING_DUCK_MAX_MS = 10_000;
const STINGS: ReadonlySet<ArcadeSfxName> = new Set(["rimshot", "airhorn", "dramatic", "applause", "fanfare"]);

export interface MusicSettings {
  /** The mood the show asked for (kept while locked or muted). */
  mood: MusicMood | null;
  muted: boolean;
  volume: number;
  urgent: boolean;
  /** True while any `duckMusic` caller (or a stinger) holds the duck. */
  ducked: boolean;
  /** The browser refused to start the track; the next user gesture (or `unlock()`) retries. */
  blocked: boolean;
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

/** Where stingers come from (the SFX engine). */
export interface SfxPlaySource {
  onPlay(fn: SfxPlayListener): () => void;
}

export interface MusicStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface MusicEngineDeps {
  createAudio: (url: string) => MusicAudio;
  unlock: UnlockSource;
  /** Run `fn` once on the next user gesture; returns a canceller. */
  onNextGesture: (fn: () => void) => () => void;
  prefersReducedMotion: () => boolean;
  now: () => number;
}

interface Deck {
  mood: MusicMood;
  audio: MusicAudio;
  /** 0..1 crossfade level. */
  fade: number;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function step(current: number, target: number, dtMs: number, spanMs: number): number {
  const delta = dtMs / spanMs;
  return current < target ? Math.min(target, current + delta) : Math.max(target, current - delta);
}

/**
 * Deck roles. At most two decks are ever audible: `current` (fading in or
 * holding) and `outgoing` (fading out). `pending` has been asked to `play()`
 * but stays silent until the browser actually starts it, so the outgoing bed
 * keeps going and there is never a dead gap.
 */
export class MusicEngine {
  private settings: MusicSettings = {
    mood: null,
    muted: false,
    volume: MUSIC_DEFAULT_VOLUME,
    urgent: false,
    ducked: false,
    blocked: false,
  };
  private listeners = new Set<() => void>();
  private decks = new Map<MusicMood, Deck>();
  private current: Deck | null = null;
  private outgoing: Deck | null = null;
  private pending: Deck | null = null;
  /** Bumped on every `play()` request so a stale resolution can tell it lost. */
  private generation = 0;
  private duckers = new Map<string, number>();
  private duckLevel = 1;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  private stingTimer: ReturnType<typeof setTimeout> | null = null;
  private stingUntil = 0;
  private cancelGesture: (() => void) | null = null;
  private unlocked: boolean;

  constructor(private readonly deps: MusicEngineDeps) {
    this.unlocked = deps.unlock.getSettings().unlocked;
  }

  /** Audio unlock changed. Never starts anything once stopped, so a late `resume()` can't revive music. */
  private onUnlockChange = () => {
    const unlocked = this.deps.unlock.getSettings().unlocked;
    if (unlocked === this.unlocked) return;
    this.unlocked = unlocked;
    if (this.settings.mood !== null) this.sync();
  };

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

  /** Retry a track the browser refused to start. Call from inside a user gesture. */
  unlock = () => {
    if (this.settings.blocked) this.sync();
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

  /** Hold the duck for `ms` under a stinger; overlapping stings keep it until the last one ends. */
  duckForSting = (ms = STING_DUCK_MS) => {
    const hold = Number.isFinite(ms) ? Math.min(STING_DUCK_MAX_MS, Math.max(0, ms)) : STING_DUCK_MS;
    const now = this.deps.now();
    this.stingUntil = Math.max(this.stingUntil, now + hold);
    if (this.stingTimer) clearTimeout(this.stingTimer);
    else this.duckMusic("sting", true);
    this.stingTimer = setTimeout(this.releaseSting, this.stingUntil - now);
  };

  private releaseSting = () => {
    this.stingTimer = null;
    this.stingUntil = 0;
    this.duckMusic("sting", false);
  };

  /**
   * Duck under the SFX engine's stingers for as long as each one rings and
   * follow its audio unlock. Returns a teardown that detaches both and stops
   * all music (for unmount).
   */
  connectSfx = (sfx: SfxPlaySource): (() => void) => {
    const offPlay = sfx.onPlay((name, durationMs) => {
      if (STINGS.has(name)) this.duckForSting(durationMs);
    });
    const offUnlock = this.deps.unlock.subscribe(this.onUnlockChange);
    this.onUnlockChange();
    return () => {
      offPlay();
      offUnlock();
      this.stop();
    };
  };

  /** Silence everything and clear every timer and listener the engine holds. Mute/volume are kept. */
  stop = () => {
    this.generation++;
    this.pending = null;
    this.current = null;
    this.outgoing = null;
    this.decks.forEach((deck) => this.halt(deck));
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    if (this.stingTimer) clearTimeout(this.stingTimer);
    this.stingTimer = null;
    this.stingUntil = 0;
    this.duckers.clear();
    this.duckLevel = 1;
    this.cancelGesture?.();
    this.cancelGesture = null;
    this.update({ mood: null, urgent: false, ducked: false, blocked: false });
    this.applyRate();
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
      const stored: unknown = raw ? JSON.parse(raw) : null;
      if (stored && typeof stored === "object") {
        if ("muted" in stored && typeof stored.muted === "boolean") this.setMusicMuted(stored.muted);
        if ("volume" in stored && typeof stored.volume === "number") this.setMusicVolume(stored.volume);
      }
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
      deck = { mood, audio, fade: 0 };
      this.decks.set(mood, deck);
    }
    return deck;
  }

  /** Point the decks at the mood the settings ask for. */
  private sync() {
    const { mood, muted } = this.settings;
    const wanted = mood && this.unlocked && !muted ? mood : null;
    if (wanted !== this.pending?.mood) this.setBlocked(false);

    if (wanted === null) {
      this.discardPending();
      if (this.current) this.retire(this.current);
      this.current = null;
    } else if (this.current?.mood === wanted) {
      this.discardPending();
    } else if (this.pending?.mood === wanted) {
      // Already starting.
    } else if (this.outgoing?.mood === wanted) {
      // Still audible while fading out: swing it straight back in.
      this.discardPending();
      const back = this.outgoing;
      this.outgoing = null;
      if (this.current) this.retire(this.current);
      this.current = back;
    } else {
      this.discardPending();
      this.start(this.deck(wanted));
    }
    this.startTicker();
  }

  private start(deck: Deck) {
    const token = ++this.generation;
    this.pending = deck;
    deck.fade = 0;
    deck.audio.volume = 0;
    deck.audio.playbackRate = this.currentRate();
    let playing: Promise<void>;
    try {
      playing = Promise.resolve(deck.audio.play());
    } catch (err) {
      playing = Promise.reject(err);
    }
    playing.then(
      () => this.started(deck, token),
      () => this.refused(deck, token),
    );
  }

  private started(deck: Deck, token: number) {
    if (token !== this.generation || this.pending !== deck) {
      // A newer switch won while this one was loading: drop it silently.
      if (deck !== this.pending && deck !== this.current && deck !== this.outgoing) this.halt(deck);
      return;
    }
    this.pending = null;
    if (this.current) this.retire(this.current);
    this.current = deck;
    this.startTicker();
  }

  private refused(deck: Deck, token: number) {
    if (token !== this.generation || this.pending !== deck) return;
    this.pending = null;
    this.halt(deck);
    this.setBlocked(true);
  }

  private discardPending() {
    const deck = this.pending;
    if (!deck) return;
    this.generation++;
    this.pending = null;
    this.halt(deck);
  }

  /**
   * Start fading `deck` out. Only one deck may fade out at a time, so when one
   * already is, the louder of the two keeps fading and the quieter is cut:
   * a rapid switch never silences the bed while the new track is still at zero.
   */
  private retire(deck: Deck) {
    const prev = this.outgoing;
    if (prev && prev !== deck && prev.fade >= deck.fade) {
      this.halt(deck);
      return;
    }
    if (prev && prev !== deck) this.halt(prev);
    this.outgoing = deck;
  }

  private halt(deck: Deck) {
    deck.fade = 0;
    deck.audio.volume = 0;
    deck.audio.pause();
  }

  private setBlocked(blocked: boolean) {
    if (blocked && !this.cancelGesture) {
      this.cancelGesture = this.deps.onNextGesture(() => {
        this.cancelGesture = null;
        this.unlock();
      });
    } else if (!blocked && this.cancelGesture) {
      this.cancelGesture();
      this.cancelGesture = null;
    }
    if (blocked !== this.settings.blocked) this.update({ blocked });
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

    const duckTarget = this.settings.ducked ? MUSIC_DUCK_LEVEL : 1;
    this.duckLevel = step(this.duckLevel, duckTarget, dt, DUCK_MS);
    let moving = this.duckLevel !== duckTarget;

    const current = this.current;
    if (current) {
      current.fade = step(current.fade, 1, dt, MUSIC_CROSSFADE_MS);
      if (current.fade !== 1) moving = true;
    }
    const outgoing = this.outgoing;
    if (outgoing) {
      outgoing.fade = step(outgoing.fade, 0, dt, MUSIC_CROSSFADE_MS);
      if (outgoing.fade === 0) {
        this.halt(outgoing);
        this.outgoing = null;
      } else {
        moving = true;
      }
    }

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

const GESTURES = ["pointerdown", "keydown", "touchend"] as const;

function browserDeps(): MusicEngineDeps {
  return {
    createAudio: (url) => new Audio(url),
    unlock: sfxEngine,
    onNextGesture: (fn) => {
      if (typeof window === "undefined") return () => {};
      const remove = () => GESTURES.forEach((e) => window.removeEventListener(e, handler, true));
      const handler = () => {
        remove();
        fn();
      };
      GESTURES.forEach((e) => window.addEventListener(e, handler, true));
      return remove;
    },
    prefersReducedMotion: () =>
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false,
    now: () => Date.now(),
  };
}

/**
 * Shared singleton; idle (no elements, no network) until `setMusicMood` is
 * called. `SoundProvider` connects it to the SFX engine for its lifetime.
 */
export const musicEngine = new MusicEngine(browserDeps());
