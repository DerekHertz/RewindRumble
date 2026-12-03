/**
 * `/tv` lobby motion preference, read live: `prefers-reduced-motion` toggled while the TV is already open takes
 * effect on the very next snap (no shockwave ring, no camera shake) and stills the moon's hover on the next render.
 */
import { useSyncExternalStore } from "react";
import { reducedMotionStore, type ReducedMotionStore } from "../../acts/finale/reducedMotion";

let browserStore: ReducedMotionStore | undefined;

/** The page's store (one `matchMedia` query, shared by every reader). */
export function lobbyMotionStore(): ReducedMotionStore {
  browserStore ??= reducedMotionStore(typeof window !== "undefined" && window.matchMedia ? window.matchMedia.bind(window) : undefined);
  return browserStore;
}

const serverSnapshot = () => false;

/** True while the viewer asks for reduced motion; re-renders on every OS / browser toggle. */
export function useLobbyStill(store: ReducedMotionStore = lobbyMotionStore()): boolean {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, serverSnapshot);
}

/** Whether a yeet launch may play its shockwave + camera shake right now (checked at launch time, not at mount). */
export function impactAllowed(store: ReducedMotionStore = lobbyMotionStore()): boolean {
  return !store.getSnapshot();
}
