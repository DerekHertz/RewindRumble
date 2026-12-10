import { useRef, useState } from "react";

/**
 * The first render's value, kept for this mount.
 *
 * `useMemo(factory, [])` is the same idea, but the linter then reports every value the factory
 * closes over. Call this when those values are meant to be the mount's values: a later render
 * must not rebuild the object (a Rapier body option, an initial collider pose).
 * React may call `factory` twice in Strict Mode; both calls see the first render.
 */
export function useOnce<T>(factory: () => T): T {
  const [value] = useState(() => factory());
  return value;
}

/**
 * `value` from the render where `key` last changed (compared with Object.is).
 *
 * A parent often hands a new object every snapshot. When a string or number `key` already
 * covers the fields a memo should rebuild on (`lookKey`, `JSON.stringify`), depend on the
 * value this returns: same key, same reference, so the memo's dependency list can name it
 * and the linter can see it.
 */
export function useStable<T>(key: unknown, value: T): T {
  const held = useRef<{ key: unknown; value: T }>({ key, value });
  if (!Object.is(held.current.key, key)) held.current = { key, value };
  return held.current.value;
}
