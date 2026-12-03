import React from "react";
import { sfxEngine, type ArcadeSfxName, type PlayOptions } from "./engine";
import { musicEngine, type MusicMood } from "./music";

const DEFAULT_STORAGE_KEY = "rr-sfx";
const DEFAULT_MUSIC_STORAGE_KEY = "rr-music";

export interface SoundProviderProps {
  children?: React.ReactNode;
  /** Start muted (e.g. a phone that shouldn't make noise in the living room). */
  initialMuted?: boolean;
  initialVolume?: number;
  /** localStorage key for remembering mute/volume. Pass `null` to disable. */
  storageKey?: string | null;
  /** localStorage key for music mute/volume (kept apart from SFX). Pass `null` to disable. */
  musicStorageKey?: string | null;
}

function readStored(key: string): { muted?: boolean; volume?: number } | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as { muted?: boolean; volume?: number }) : null;
  } catch {
    return null;
  }
}

/**
 * Installs the autoplay unlock listeners and persists mute/volume. Optional:
 * `useArcadeSfx` works without it, but nothing will sound until a gesture
 * calls `unlock()` (ArcadeButton does that on press).
 */
export function SoundProvider({
  children,
  initialMuted,
  initialVolume,
  storageKey = DEFAULT_STORAGE_KEY,
  musicStorageKey = DEFAULT_MUSIC_STORAGE_KEY,
}: SoundProviderProps) {
  React.useEffect(() => {
    const stored = storageKey ? readStored(storageKey) : null;
    const muted = stored?.muted ?? initialMuted;
    const volume = stored?.volume ?? initialVolume;
    if (muted !== undefined) sfxEngine.setMuted(muted);
    if (volume !== undefined) sfxEngine.setVolume(volume);
    // Only on mount: later prop changes shouldn't override the user's choice.
  }, []);

  React.useEffect(() => sfxEngine.installUnlockListeners(), []);

  // Music follows audio unlock and ducks under stingers only while a provider is mounted; unmount stops it.
  React.useEffect(() => musicEngine.connectSfx(sfxEngine), []);

  React.useEffect(() => {
    if (!storageKey) return;
    return sfxEngine.subscribe(() => {
      const { muted, volume } = sfxEngine.getSettings();
      try {
        window.localStorage.setItem(storageKey, JSON.stringify({ muted, volume }));
      } catch {
        /* private mode etc. */
      }
    });
  }, [storageKey]);

  React.useEffect(() => {
    if (!musicStorageKey) return;
    try {
      return musicEngine.persistTo(window.localStorage, musicStorageKey);
    } catch {
      return; // localStorage access can throw (blocked site data)
    }
  }, [musicStorageKey]);

  return <>{children}</>;
}

export interface ArcadeSfxApi {
  play: (sfx: ArcadeSfxName, opts?: PlayOptions) => void;
  muted: boolean;
  setMuted: (muted: boolean) => void;
  toggleMuted: () => void;
  volume: number;
  setVolume: (volume: number) => void;
  /** True once the browser has let audio start. */
  unlocked: boolean;
  unlock: () => void;
}

export function useArcadeSfx(): ArcadeSfxApi {
  const settings = React.useSyncExternalStore(sfxEngine.subscribe, sfxEngine.getSettings, sfxEngine.getSettings);
  const toggleMuted = React.useCallback(() => sfxEngine.setMuted(!sfxEngine.getSettings().muted), []);
  return React.useMemo(
    () => ({
      play: sfxEngine.play,
      muted: settings.muted,
      setMuted: sfxEngine.setMuted,
      toggleMuted,
      volume: settings.volume,
      setVolume: sfxEngine.setVolume,
      unlocked: settings.unlocked,
      unlock: sfxEngine.unlock,
    }),
    [settings, toggleMuted],
  );
}

export interface MusicApi {
  /** The mood the show asked for (it starts once audio unlocks). */
  mood: MusicMood | null;
  setMood: (mood: MusicMood | null) => void;
  muted: boolean;
  setMuted: (muted: boolean) => void;
  toggleMuted: () => void;
  volume: number;
  setVolume: (volume: number) => void;
  urgent: boolean;
  setUrgency: (urgent: boolean) => void;
  ducked: boolean;
  duck: (reason: string, active: boolean) => void;
  /** The browser refused to start the track; `unlock` (or any tap/key) retries. */
  blocked: boolean;
  unlock: () => void;
}

/** Show music controls, separate from SFX mute/volume. */
export function useMusic(): MusicApi {
  const s = React.useSyncExternalStore(musicEngine.subscribe, musicEngine.getSettings, musicEngine.getSettings);
  const toggleMuted = React.useCallback(() => musicEngine.setMusicMuted(!musicEngine.getSettings().muted), []);
  return React.useMemo(
    () => ({
      mood: s.mood,
      setMood: musicEngine.setMusicMood,
      muted: s.muted,
      setMuted: musicEngine.setMusicMuted,
      toggleMuted,
      volume: s.volume,
      setVolume: musicEngine.setMusicVolume,
      urgent: s.urgent,
      setUrgency: musicEngine.setMusicUrgency,
      ducked: s.ducked,
      duck: musicEngine.duckMusic,
      blocked: s.blocked,
      unlock: musicEngine.unlock,
    }),
    [s, toggleMuted],
  );
}
