/**
 * `prefers-reduced-motion` as a live external store: toggling the OS setting mid-finale stops the TV's page
 * auto-flip on the next render, not on the next mount.
 */
import { useSyncExternalStore } from "react";

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

type MatchMedia = (query: string) => Pick<MediaQueryList, "matches" | "addEventListener" | "removeEventListener">;

export interface ReducedMotionStore {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => boolean;
}

/** Without `matchMedia` (SSR, old browsers) motion counts as allowed and nothing ever changes. */
export function reducedMotionStore(matchMedia: MatchMedia | undefined): ReducedMotionStore {
  const query = matchMedia?.(REDUCED_MOTION_QUERY);
  if (!query) return { subscribe: () => () => {}, getSnapshot: () => false };
  return {
    subscribe(onChange) {
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    getSnapshot: () => query.matches,
  };
}

let browserStore: ReducedMotionStore | undefined;

function storeForThisWindow(): ReducedMotionStore {
  browserStore ??= reducedMotionStore(typeof window !== "undefined" && window.matchMedia ? window.matchMedia.bind(window) : undefined);
  return browserStore;
}

const serverSnapshot = () => false;

export function usePrefersReducedMotion(): boolean {
  const store = storeForThisWindow();
  return useSyncExternalStore(store.subscribe, store.getSnapshot, serverSnapshot);
}
