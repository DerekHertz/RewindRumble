import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MUSIC_CROSSFADE_MS,
  MUSIC_DEFAULT_VOLUME,
  MUSIC_DUCK_LEVEL,
  MUSIC_MOODS,
  MUSIC_TRACKS,
  MUSIC_URGENT_RATE,
  MusicEngine,
  STING_DUCK_MS,
  type MusicAudio,
  type MusicStorage,
} from "./music";

class FakeAudio implements MusicAudio {
  loop = false;
  preload = "";
  volume = 1;
  playbackRate = 1;
  paused = true;
  plays = 0;
  constructor(public src: string) {}
  play() {
    this.plays++;
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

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

function setup({ unlocked = true, reducedMotion = false } = {}) {
  const audios = new Map<string, FakeAudio>();
  const unlock = makeUnlock(unlocked);
  const engine = new MusicEngine({
    createAudio: (url) => {
      const a = new FakeAudio(url);
      audios.set(url, a);
      return a;
    },
    unlock,
    prefersReducedMotion: () => reducedMotion,
    now: () => Date.now(),
  });
  const audio = (mood: keyof typeof MUSIC_TRACKS) => audios.get(MUSIC_TRACKS[mood].url);
  return { engine, unlock, audios, audio };
}

const settle = () => vi.advanceTimersByTime(MUSIC_CROSSFADE_MS + 200);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("MusicEngine moods", () => {
  it("is idle until a mood is requested", () => {
    const { engine, audios } = setup();
    settle();
    expect(audios.size).toBe(0);
    expect(engine.getSettings()).toMatchObject({ mood: null, volume: MUSIC_DEFAULT_VOLUME, muted: false });
  });

  it("walks null -> lobby -> quiz -> null with crossfades and pauses", () => {
    const { engine, audio } = setup();
    engine.setMusicMood("lobby");
    const lobby = audio("lobby")!;
    expect(lobby.loop).toBe(true);
    expect(lobby.paused).toBe(false);
    vi.advanceTimersByTime(MUSIC_CROSSFADE_MS / 2);
    expect(lobby.volume).toBeGreaterThan(0);
    expect(lobby.volume).toBeLessThan(MUSIC_DEFAULT_VOLUME);
    settle();
    expect(lobby.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);

    engine.setMusicMood("quiz");
    const quiz = audio("quiz")!;
    expect(quiz.paused).toBe(false);
    vi.advanceTimersByTime(MUSIC_CROSSFADE_MS / 2);
    // Mid-crossfade both decks are audible.
    expect(lobby.volume).toBeGreaterThan(0);
    expect(quiz.volume).toBeGreaterThan(0);
    settle();
    expect(lobby.volume).toBe(0);
    expect(lobby.paused).toBe(true);
    expect(quiz.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);

    engine.setMusicMood(null);
    settle();
    expect(quiz.volume).toBe(0);
    expect(quiz.paused).toBe(true);
    expect(engine.getSettings().mood).toBeNull();
  });

  it("treats a repeated mood as a no-op", () => {
    const { engine, audio } = setup();
    const notify = vi.fn();
    engine.subscribe(notify);
    engine.setMusicMood("quiz");
    settle();
    engine.setMusicMood("quiz");
    settle();
    expect(audio("quiz")!.plays).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("remembers the mood while locked and starts the instant audio unlocks", () => {
    const { engine, unlock, audio } = setup({ unlocked: false });
    engine.setMusicMood("lobby");
    settle();
    expect(audio("lobby")).toBeUndefined();
    expect(engine.getSettings().mood).toBe("lobby");
    unlock.set(true);
    expect(audio("lobby")!.paused).toBe(false);
    settle();
    expect(audio("lobby")!.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
  });

  it("retries a play() the browser refused on the next unlock", async () => {
    const { engine, unlock, audios } = setup({ unlocked: true });
    const refuse = vi.spyOn(FakeAudio.prototype, "play").mockRejectedValueOnce(new Error("NotAllowedError"));
    engine.setMusicMood("finale");
    await vi.runOnlyPendingTimersAsync();
    refuse.mockRestore();
    unlock.set(false);
    unlock.set(true);
    expect(audios.get(MUSIC_TRACKS.finale.url)!.paused).toBe(false);
  });
});

describe("MusicEngine mute & volume", () => {
  it("clamps volume and keeps mute separate from mood", () => {
    const { engine, audio } = setup();
    engine.setMusicVolume(4);
    expect(engine.getSettings().volume).toBe(1);
    engine.setMusicVolume(-1);
    expect(engine.getSettings().volume).toBe(0);
    engine.setMusicVolume(Number.NaN);
    expect(engine.getSettings().volume).toBe(MUSIC_DEFAULT_VOLUME);

    engine.setMusicMood("lobby");
    settle();
    engine.setMusicMuted(true);
    settle();
    const lobby = audio("lobby")!;
    expect(lobby.volume).toBe(0);
    expect(lobby.paused).toBe(true);
    expect(engine.getSettings().mood).toBe("lobby");

    engine.setMusicMuted(false);
    settle();
    expect(lobby.paused).toBe(false);
    expect(lobby.volume).toBeCloseTo(MUSIC_DEFAULT_VOLUME);
  });

  it("never starts music while muted", () => {
    const { engine, audio } = setup();
    engine.setMusicMuted(true);
    engine.setMusicMood("quiz");
    settle();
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
  it("stays ducked until every overlapping ducker clears", () => {
    const { engine, audio } = setup();
    engine.setMusicMood("quiz");
    settle();
    const quiz = audio("quiz")!;
    const ducked = MUSIC_DEFAULT_VOLUME * MUSIC_DUCK_LEVEL;

    engine.duckMusic("video", true);
    engine.duckMusic("sfx", true);
    settle();
    expect(quiz.volume).toBeCloseTo(ducked);

    engine.duckMusic("video", false);
    settle();
    expect(engine.getSettings().ducked).toBe(true);
    expect(quiz.volume).toBeCloseTo(ducked);

    engine.duckMusic("sfx", false);
    settle();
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

  it("ducks briefly under a stinger and extends on back-to-back stings", () => {
    const { engine } = setup();
    engine.duckForSting();
    vi.advanceTimersByTime(STING_DUCK_MS - 100);
    engine.duckForSting();
    vi.advanceTimersByTime(STING_DUCK_MS - 100);
    expect(engine.getSettings().ducked).toBe(true);
    vi.advanceTimersByTime(200);
    expect(engine.getSettings().ducked).toBe(false);
  });

  it("a stinger releasing does not clear a video duck", () => {
    const { engine } = setup();
    engine.duckMusic("video", true);
    engine.duckForSting();
    vi.advanceTimersByTime(STING_DUCK_MS + 10);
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

describe("bundled music files", () => {
  const license = readFileSync(new URL("./music/LICENSE.md", import.meta.url), "utf8");

  it.each(MUSIC_MOODS)("%s ships a real MP3 listed in LICENSE.md", (mood) => {
    const track = MUSIC_TRACKS[mood];
    const path = fileURLToPath(new URL(`./music/${track.file}`, import.meta.url));
    expect(statSync(path).size).toBeGreaterThan(100 * 1024);
    const head = readFileSync(path).subarray(0, 3);
    const id3 = head.toString("latin1") === "ID3";
    const frameSync = head[0] === 0xff && (head[1]! & 0xe0) === 0xe0;
    expect(id3 || frameSync).toBe(true);
    expect(track.url).toContain(track.file);
    expect(license).toContain(track.file);
    expect(license).toContain(String(track.mixkitId));
    expect(license).toContain(track.title);
  });
});
