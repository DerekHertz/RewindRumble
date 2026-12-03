import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SfxPlayListener } from "./engine";
import {
  MUSIC_CROSSFADE_MS,
  MUSIC_DEFAULT_VOLUME,
  MUSIC_DUCK_LEVEL,
  MUSIC_MOODS,
  MUSIC_TRACKS,
  MUSIC_URGENT_RATE,
  MusicEngine,
  STING_DUCK_MAX_MS,
  STING_DUCK_MS,
  type MusicAudio,
  type MusicMood,
  type MusicStorage,
} from "./music";

/** Mirrors HTMLAudioElement: `play()` unpauses at once and its promise settles when playback starts or is refused. */
class FakeAudio implements MusicAudio {
  loop = false;
  preload = "";
  volume = 1;
  playbackRate = 1;
  paused = true;
  plays = 0;
  respond: () => Promise<void> = () => Promise.resolve();
  constructor(public src: string) {}
  play() {
    this.plays++;
    this.paused = false;
    return this.respond().catch((err: unknown) => {
      this.paused = true;
      throw err;
    });
  }
  pause() {
    this.paused = true;
  }
}

const notAllowed = () => Promise.reject(Object.assign(new Error("play() needs a user gesture"), { name: "NotAllowedError" }));
const after = (ms: number) => () => new Promise<void>((resolve) => setTimeout(resolve, ms));

function makeUnlock(unlocked: boolean) {
  const listeners = new Set<() => void>();
  let state = { unlocked };
  return {
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSettings: () => state,
    set(next: boolean) {
      state = { unlocked: next };
      listeners.forEach((fn) => fn());
    },
  };
}

/** Stands in for `sfxEngine`, whose `play()` needs a real AudioContext to reach its listeners. */
function makeSfx() {
  const listeners = new Set<SfxPlayListener>();
  return {
    onPlay: (fn: SfxPlayListener) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    play: (name: Parameters<SfxPlayListener>[0], durationMs: number) => listeners.forEach((fn) => fn(name, durationMs)),
    listenerCount: () => listeners.size,
  };
}

function setup({ unlocked = true, reducedMotion = false } = {}) {
  const audios = new Map<string, FakeAudio>();
  const unlock = makeUnlock(unlocked);
  const responders = new Map<MusicMood, () => Promise<void>>();
  const gestures = new Set<() => void>();
  const engine = new MusicEngine({
    createAudio: (url) => {
      const a = new FakeAudio(url);
      const mood = MUSIC_MOODS.find((m) => MUSIC_TRACKS[m].url === url)!;
      a.respond = () => (responders.get(mood) ?? (() => Promise.resolve()))();
      audios.set(url, a);
      return a;
    },
    unlock,
    onNextGesture: (fn) => {
      gestures.add(fn);
      return () => gestures.delete(fn);
    },
    prefersReducedMotion: () => reducedMotion,
    now: () => Date.now(),
  });
  const audio = (mood: MusicMood) => audios.get(MUSIC_TRACKS[mood].url);
  const gesture = () => [...gestures].forEach((fn) => (gestures.delete(fn), fn()));
  const audible = () => [...audios.values()].filter((a) => a.volume > 0).length;
  return { engine, unlock, audios, audio, responders, gesture, gestures, audible };
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const settle = () => advance(MUSIC_CROSSFADE_MS + 200);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("MusicEngine moods", () => {
  it("is idle until a mood is requested", async () => {
    const { engine, audios } = setup();
    await settle();
    expect(audios.size).toBe(0);
    expect(engine.getSettings()).toMatchObject({ mood: null, volume: MUSIC_DEFAULT_VOLUME, muted: false, blocked: false });
  });

  it("walks null -> lobby -> quiz -> null with crossfades and pauses", async () => {
    const { engine, audio } = setup();
    engine.setMusicMood("lobby");
    const lobby = audio("lobby")!;
    expect(lobby.loop).toBe(true);
    expect(lobby.paused).toBe(false);
    await advance(MUSIC_CROSSFADE_MS / 2);
    expect(lobby.volume).toBeGreaterThan(0);
    expect(lobby.volume).toBeLessThan(MUSIC_DEFAULT_VOLUME);
    await settle();
    expect(lobby.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);

    engine.setMusicMood("quiz");
    const quiz = audio("quiz")!;
    expect(quiz.paused).toBe(false);
    await advance(MUSIC_CROSSFADE_MS / 2);
    // Mid-crossfade both decks are audible.
    expect(lobby.volume).toBeGreaterThan(0);
    expect(quiz.volume).toBeGreaterThan(0);
    await settle();
    expect(lobby.volume).toBe(0);
    expect(lobby.paused).toBe(true);
    expect(quiz.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);

    engine.setMusicMood(null);
    await settle();
    expect(quiz.volume).toBe(0);
    expect(quiz.paused).toBe(true);
    expect(engine.getSettings().mood).toBeNull();
  });

  it("treats a repeated mood as a no-op", async () => {
    const { engine, audio } = setup();
    const notify = vi.fn();
    engine.subscribe(notify);
    engine.setMusicMood("quiz");
    await settle();
    engine.setMusicMood("quiz");
    await settle();
    expect(audio("quiz")!.plays).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("remembers the mood while locked and starts the instant audio unlocks", async () => {
    const { engine, unlock, audio } = setup({ unlocked: false });
    engine.connectSfx(makeSfx());
    engine.setMusicMood("lobby");
    await settle();
    expect(audio("lobby")).toBeUndefined();
    expect(engine.getSettings().mood).toBe("lobby");
    unlock.set(true);
    expect(audio("lobby")!.paused).toBe(false);
    await settle();
    expect(audio("lobby")!.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
  });

  it("swings a still-fading-out track straight back in without restarting it", async () => {
    const { engine, audio } = setup();
    engine.setMusicMood("lobby");
    await settle();
    engine.setMusicMood("quiz");
    await advance(MUSIC_CROSSFADE_MS / 2);
    engine.setMusicMood("lobby");
    await settle();
    expect(audio("lobby")!.plays).toBe(1);
    expect(audio("lobby")!.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
    expect(audio("quiz")!.paused).toBe(true);
  });
});

describe("MusicEngine refused playback (blocker: NotAllowedError retry)", () => {
  it("retries when unlock() is called again after play() was refused", async () => {
    const { engine, audio, responders } = setup();
    responders.set("lobby", notAllowed);
    engine.setMusicMood("lobby");
    await settle();
    const lobby = audio("lobby")!;
    expect(lobby.paused).toBe(true);
    expect(engine.getSettings().blocked).toBe(true);

    // Same mood, SFX already unlocked: only the music engine knows it must retry.
    responders.delete("lobby");
    engine.unlock();
    await settle();
    expect(lobby.plays).toBe(2);
    expect(lobby.paused).toBe(false);
    expect(lobby.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
    expect(engine.getSettings().blocked).toBe(false);
  });

  it("retries on the next user gesture by itself, and stays armed while still refused", async () => {
    const { engine, audio, responders, gesture, gestures } = setup();
    responders.set("quiz", notAllowed);
    engine.setMusicMood("quiz");
    await settle();
    expect(gestures.size).toBe(1);

    gesture(); // refused again
    await settle();
    expect(audio("quiz")!.plays).toBe(2);
    expect(engine.getSettings().blocked).toBe(true);
    expect(gestures.size).toBe(1);

    responders.delete("quiz");
    gesture();
    await settle();
    expect(audio("quiz")!.plays).toBe(3);
    expect(audio("quiz")!.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
    expect(gestures.size).toBe(0);
  });

  it("still retries across an unlock toggle", async () => {
    const { engine, unlock, audio, responders } = setup();
    engine.connectSfx(makeSfx());
    responders.set("finale", notAllowed);
    engine.setMusicMood("finale");
    await settle();
    responders.delete("finale");
    unlock.set(false);
    unlock.set(true);
    await settle();
    expect(audio("finale")!.paused).toBe(false);
  });

  it("unlock() is a no-op when nothing was refused", async () => {
    const { engine, audio } = setup();
    engine.setMusicMood("lobby");
    await settle();
    engine.unlock();
    await settle();
    expect(audio("lobby")!.plays).toBe(1);
  });
});

describe("MusicEngine crossfade timing (blockers: silence gap, three decks)", () => {
  it("keeps the outgoing track playing at full level until a slow incoming play() resolves", async () => {
    const { engine, audio, responders } = setup();
    engine.setMusicMood("lobby");
    await settle();
    const lobby = audio("lobby")!;

    responders.set("quiz", after(650));
    engine.setMusicMood("quiz");
    const quiz = audio("quiz")!;
    for (let t = 0; t < 640; t += 10) {
      await advance(10);
      expect(lobby.paused).toBe(false);
      expect(lobby.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
      expect(quiz.volume).toBe(0);
    }
    await advance(10 + MUSIC_CROSSFADE_MS / 2);
    expect(lobby.volume).toBeGreaterThan(0);
    expect(quiz.volume).toBeGreaterThan(0);
    await settle();
    expect(lobby.paused).toBe(true);
    expect(quiz.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
  });

  it("discards a stale incoming track that resolves after a newer switch", async () => {
    const { engine, audio, responders, audible } = setup();
    engine.setMusicMood("lobby");
    await settle();
    responders.set("quiz", after(650));
    engine.setMusicMood("quiz");
    await advance(200);
    engine.setMusicMood("mission");
    const quiz = audio("quiz")!;
    expect(quiz.paused).toBe(true);
    for (let t = 0; t < 1500; t += 10) {
      await advance(10);
      expect(quiz.volume).toBe(0);
      expect(audible()).toBeLessThanOrEqual(2);
    }
    expect(quiz.paused).toBe(true);
    expect(audio("mission")!.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
    expect(audio("lobby")!.paused).toBe(true);
  });

  it("never has three tracks audible during lobby -> quiz -> mission within 99ms", async () => {
    const { engine, audio, audible } = setup();
    engine.setMusicMood("lobby");
    await settle();
    engine.setMusicMood("quiz");
    await advance(99);
    engine.setMusicMood("mission");
    let most = audible();
    for (let t = 0; t < 1500; t += 1) {
      await advance(1);
      most = Math.max(most, audible());
    }
    expect(most).toBeLessThanOrEqual(2);
    expect(audio("lobby")!.paused).toBe(true);
    expect(audio("quiz")!.paused).toBe(true);
    expect(audio("mission")!.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
  });

  it("keeps the full-level track sounding through lobby -> quiz -> 10ms -> mission (no silence gap)", async () => {
    const { engine, audio, audible } = setup();
    engine.setMusicMood("lobby");
    await settle();
    engine.setMusicMood("quiz");
    await advance(10);
    engine.setMusicMood("mission");
    await advance(0);
    expect(audible()).toBeGreaterThanOrEqual(1);
    expect(audio("quiz")!.paused).toBe(true);
    for (let t = 0; t < MUSIC_CROSSFADE_MS + 200; t += 1) {
      await advance(1);
      expect(audible()).toBeGreaterThanOrEqual(1);
      expect(audible()).toBeLessThanOrEqual(2);
    }
    expect(audio("lobby")!.paused).toBe(true);
    expect(audio("mission")!.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
  });

  it("stays at two decks under a burst of switches", async () => {
    const { engine, audible } = setup();
    const moods: MusicMood[] = ["lobby", "quiz", "mission", "finale", "lobby", "mission", "quiz"];
    for (const mood of moods) {
      engine.setMusicMood(mood);
      for (let t = 0; t < 120; t += 5) {
        await advance(5);
        expect(audible()).toBeLessThanOrEqual(2);
      }
    }
  });
});

describe("MusicEngine mute & volume", () => {
  it("clamps volume and keeps mute separate from mood", async () => {
    const { engine, audio } = setup();
    engine.setMusicVolume(4);
    expect(engine.getSettings().volume).toBe(1);
    engine.setMusicVolume(-1);
    expect(engine.getSettings().volume).toBe(0);
    engine.setMusicVolume(Number.NaN);
    expect(engine.getSettings().volume).toBe(MUSIC_DEFAULT_VOLUME);

    engine.setMusicMood("lobby");
    await settle();
    engine.setMusicMuted(true);
    await settle();
    const lobby = audio("lobby")!;
    expect(lobby.volume).toBe(0);
    expect(lobby.paused).toBe(true);
    expect(engine.getSettings().mood).toBe("lobby");

    engine.setMusicMuted(false);
    await settle();
    expect(lobby.paused).toBe(false);
    expect(lobby.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
  });

  it("never starts music while muted", async () => {
    const { engine, audio } = setup();
    engine.setMusicMuted(true);
    engine.setMusicMood("quiz");
    await settle();
    expect(audio("quiz")).toBeUndefined();
  });

  it("restores and persists mute/volume under its own key", () => {
    const store = new Map<string, string>([["rr-music", JSON.stringify({ muted: true, volume: 0.5 })]]);
    const storage: MusicStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
    };
    const { engine } = setup();
    const stop = engine.persistTo(storage, "rr-music");
    expect(engine.getSettings()).toMatchObject({ muted: true, volume: 0.5 });
    engine.setMusicVolume(0.25);
    engine.setMusicMuted(false);
    expect(JSON.parse(store.get("rr-music")!)).toEqual({ muted: false, volume: 0.25 });
    stop();
    engine.setMusicVolume(0.9);
    expect(JSON.parse(store.get("rr-music")!).volume).toBe(0.25);
  });

  it("ignores corrupt stored settings", () => {
    const storage: MusicStorage = { getItem: () => "{nope", setItem: () => {} };
    const { engine } = setup();
    engine.persistTo(storage, "rr-music");
    expect(engine.getSettings()).toMatchObject({ muted: false, volume: MUSIC_DEFAULT_VOLUME });
  });
});

describe("MusicEngine ducking", () => {
  it("stays ducked until every overlapping ducker clears", async () => {
    const { engine, audio } = setup();
    engine.setMusicMood("quiz");
    await settle();
    const quiz = audio("quiz")!;
    const ducked = MUSIC_DEFAULT_VOLUME * MUSIC_DUCK_LEVEL;

    engine.duckMusic("video", true);
    engine.duckMusic("sfx", true);
    await settle();
    expect(quiz.volume).toBeCloseTo(ducked);

    engine.duckMusic("video", false);
    await settle();
    expect(engine.getSettings().ducked).toBe(true);
    expect(quiz.volume).toBeCloseTo(ducked);

    engine.duckMusic("sfx", false);
    await settle();
    expect(engine.getSettings().ducked).toBe(false);
    expect(quiz.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
  });

  it("counts repeat holds of the same reason and ignores extra releases", () => {
    const { engine } = setup();
    engine.duckMusic("video", true);
    engine.duckMusic("video", true);
    engine.duckMusic("video", false);
    expect(engine.getSettings().ducked).toBe(true);
    engine.duckMusic("video", false);
    engine.duckMusic("video", false);
    expect(engine.getSettings().ducked).toBe(false);
    engine.duckMusic("video", true);
    expect(engine.getSettings().ducked).toBe(true);
  });

  it("ducks briefly under a stinger of unknown length and extends on back-to-back stings", async () => {
    const { engine } = setup();
    engine.duckForSting();
    await advance(STING_DUCK_MS - 100);
    engine.duckForSting();
    await advance(STING_DUCK_MS - 100);
    expect(engine.getSettings().ducked).toBe(true);
    await advance(200);
    expect(engine.getSettings().ducked).toBe(false);
  });

  it("a stinger releasing does not clear a video duck", async () => {
    const { engine } = setup();
    engine.duckMusic("video", true);
    engine.duckForSting();
    await advance(STING_DUCK_MS + 10);
    expect(engine.getSettings().ducked).toBe(true);
  });
});

describe("MusicEngine sting duck length (blocker: duck matches clip)", () => {
  const OVATION_MS = 6450; // applause-ovation.mp3

  it("holds the duck for the whole 6.45s clip, then releases", async () => {
    const { engine, audio } = setup();
    const sfx = makeSfx();
    engine.connectSfx(sfx);
    engine.setMusicMood("quiz");
    await settle();
    const start = Date.now();
    sfx.play("applause", OVATION_MS);
    await advance(STING_DUCK_MS + 100);
    expect(engine.getSettings().ducked).toBe(true);
    await advance(OVATION_MS - 100 - (Date.now() - start));
    expect(engine.getSettings().ducked).toBe(true);
    expect(audio("quiz")!.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME * MUSIC_DUCK_LEVEL);
    await advance(150);
    expect(engine.getSettings().ducked).toBe(false);
    await settle();
    expect(audio("quiz")!.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a short sting during a long one never cuts it short; a longer one extends it", async () => {
    const { engine } = setup();
    const sfx = makeSfx();
    engine.connectSfx(sfx);
    sfx.play("applause", OVATION_MS);
    await advance(3000);
    sfx.play("rimshot", 900);
    await advance(OVATION_MS - 3000 - 100);
    expect(engine.getSettings().ducked).toBe(true);
    sfx.play("airhorn", 2000);
    await advance(1800);
    expect(engine.getSettings().ducked).toBe(true);
    await advance(300);
    expect(engine.getSettings().ducked).toBe(false);
  });

  it("caps a bogus length so the duck can never stick", async () => {
    const { engine } = setup();
    const sfx = makeSfx();
    engine.connectSfx(sfx);
    sfx.play("dramatic", 3_600_000);
    await advance(STING_DUCK_MAX_MS + 10);
    expect(engine.getSettings().ducked).toBe(false);
    sfx.play("dramatic", Number.NaN);
    await advance(STING_DUCK_MS + 10);
    expect(engine.getSettings().ducked).toBe(false);
  });

  it("ignores non-stinger sounds", () => {
    const { engine } = setup();
    const sfx = makeSfx();
    engine.connectSfx(sfx);
    sfx.play("click", 50);
    sfx.play("honk", 800);
    expect(engine.getSettings().ducked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("MusicEngine teardown (blocker: SoundProvider unmount)", () => {
  it("disconnecting stops looping music and detaches the stinger listener", async () => {
    const { engine, audio, audios } = setup();
    const sfx = makeSfx();
    const disconnect = engine.connectSfx(sfx);
    engine.setMusicMood("lobby");
    await settle();
    sfx.play("applause", 6450);
    expect(engine.getSettings().ducked).toBe(true);

    disconnect();
    expect(sfx.listenerCount()).toBe(0);
    expect(audio("lobby")!.paused).toBe(true);
    expect([...audios.values()].every((a) => a.paused && a.volume === 0)).toBe(true);
    expect(engine.getSettings()).toMatchObject({ mood: null, ducked: false, blocked: false });
    expect(vi.getTimerCount()).toBe(0);

    sfx.play("airhorn", 1500);
    expect(vi.getTimerCount()).toBe(0);
    await settle();
    expect(audio("lobby")!.paused).toBe(true);
  });

  it("drops a play() still loading at teardown and a pending gesture retry", async () => {
    const { engine, audio, responders, gestures } = setup();
    const disconnect = engine.connectSfx(makeSfx());
    responders.set("finale", notAllowed);
    engine.setMusicMood("finale");
    await settle();
    expect(gestures.size).toBe(1);
    responders.set("quiz", after(500));
    engine.setMusicMood("quiz");
    disconnect();
    expect(gestures.size).toBe(0);
    await advance(600);
    expect(audio("quiz")!.paused).toBe(true);
    expect(audio("quiz")!.volume).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("an audio unlock that lands after disconnect starts no music and no timers", async () => {
    const { engine, unlock, audios } = setup({ unlocked: false });
    const disconnect = engine.connectSfx(makeSfx());
    engine.setMusicMood("lobby"); // AudioContext.resume() still pending
    disconnect(); // SoundProvider unmounts
    unlock.set(true); // resume() resolves late
    expect(vi.getTimerCount()).toBe(0);
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    expect([...audios.values()].every((a) => a.paused && a.volume === 0)).toBe(true);
  });

  it("ignores an unlock change while no mood is set, even when connected", async () => {
    const { engine, unlock, audios } = setup({ unlocked: false });
    engine.connectSfx(makeSfx());
    unlock.set(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(audios.size).toBe(0);
  });

  it("re-connects cleanly after a StrictMode-style mount -> unmount -> mount", async () => {
    const { engine, audio } = setup();
    const sfx = makeSfx();
    engine.setMusicMood("lobby"); // child effect
    engine.connectSfx(sfx)(); // provider effect + StrictMode cleanup
    engine.setMusicMood("lobby"); // child effect again
    engine.connectSfx(sfx);
    expect(sfx.listenerCount()).toBe(1);
    await settle();
    expect(audio("lobby")!.paused).toBe(false);
    expect(audio("lobby")!.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
    sfx.play("airhorn", 1500);
    expect(engine.getSettings().ducked).toBe(true);
  });
});

describe("MusicEngine urgency", () => {
  it("lifts the tempo for the final seconds and drops back", () => {
    const { engine, audio } = setup();
    engine.setMusicMood("quiz");
    engine.setMusicUrgency(true);
    expect(audio("quiz")!.playbackRate).toBe(MUSIC_URGENT_RATE);
    engine.setMusicMood("mission");
    expect(audio("mission")!.playbackRate).toBe(MUSIC_URGENT_RATE);
    engine.setMusicUrgency(false);
    expect(audio("quiz")!.playbackRate).toBe(1);
    expect(audio("mission")!.playbackRate).toBe(1);
  });

  it("stays at 1.0 for reduced motion or when muted", () => {
    const reduced = setup({ reducedMotion: true });
    reduced.engine.setMusicMood("quiz");
    reduced.engine.setMusicUrgency(true);
    expect(reduced.audio("quiz")!.playbackRate).toBe(1);

    const muted = setup();
    muted.engine.setMusicMood("quiz");
    muted.engine.setMusicMuted(true);
    muted.engine.setMusicUrgency(true);
    expect(muted.audio("quiz")!.playbackRate).toBe(1);
    muted.engine.setMusicMuted(false);
    expect(muted.audio("quiz")!.playbackRate).toBe(MUSIC_URGENT_RATE);
  });
});

describe("bundled music files (blocker: game-permitted license)", () => {
  const license = readFileSync(new URL("./music/LICENSE.md", import.meta.url), "utf8");

  it("ships no Mixkit stock music (its license excludes video games)", () => {
    expect(license).not.toMatch(/mixkit/i);
    expect(license).toContain("https://creativecommons.org/licenses/by/4.0/");
  });

  it.each(MUSIC_MOODS)("%s ships a real CC BY 4.0 MP3 credited in LICENSE.md", (mood) => {
    const track = MUSIC_TRACKS[mood];
    const path = fileURLToPath(new URL(`./music/${track.file}`, import.meta.url));
    expect(statSync(path).size).toBeGreaterThan(100 * 1024);
    const bytes = readFileSync(path);
    expect(bytes.subarray(0, 3).toString("latin1")).toBe("ID3");
    // First MPEG audio frame right after the ID3v2 tag (syncsafe size).
    const tagEnd = 10 + ((bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!);
    expect(bytes[tagEnd]).toBe(0xff);
    expect(bytes[tagEnd + 1]! & 0xe0).toBe(0xe0);
    // The embedded ID3 title matches the credited title (incompetech tags omit "!").
    expect(bytes.subarray(0, tagEnd).toString("latin1")).toContain(track.title.replace("!", ""));

    expect(track.url).toContain(track.file);
    expect(track.license).toBe("CC BY 4.0");
    expect(track.artist).toBe("Kevin MacLeod");
    expect(track.attribution).toContain(`"${track.title}" Kevin MacLeod (incompetech.com)`);
    for (const needle of [track.file, track.title, track.isrc, track.sourceUrl]) expect(license).toContain(needle);
  });
});
