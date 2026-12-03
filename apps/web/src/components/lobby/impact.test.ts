/**
 * D-28 yeet impact fixes (Codex on PR #48): the reduced-motion preference is read live, the camera shake never
 * leaves a residual offset when the stage camera is re-based mid-shake, and the shockwave stays cheap.
 */
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { reducedMotionStore } from "../../acts/finale/reducedMotion";
import { cameraOffset, placeStageCamera } from "../../kit3d/StageCamera";
import { CAMERA_POSITION } from "../../kit3d/stage";
import { impactAllowed } from "./motion";
import { ringMaterial, SHAKE_MS, shakeOffset, shockwaveTris, stepShake } from "./YeetShockwave";

/** A `matchMedia` whose `prefers-reduced-motion` answer the test flips, firing `change` like a browser. */
function fakeMedia(initial: boolean) {
  let matches = initial;
  const listeners = new Set<() => void>();
  const query = {
    get matches() {
      return matches;
    },
    addEventListener: (_: string, fn: () => void) => void listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => void listeners.delete(fn),
  };
  return {
    matchMedia: () => query as unknown as MediaQueryList,
    set(next: boolean) {
      matches = next;
      for (const fn of [...listeners]) fn();
    },
    listeners,
  };
}

describe("live prefers-reduced-motion on /tv", () => {
  it("turning reduced motion on while /tv is open suppresses the very next snap's shockwave + shake (and back)", () => {
    const media = fakeMedia(false);
    const store = reducedMotionStore(media.matchMedia);
    expect(impactAllowed(store)).toBe(true);
    media.set(true);
    // Same store, no remount: the next launch reads the new preference.
    expect(impactAllowed(store)).toBe(false);
    media.set(false);
    expect(impactAllowed(store)).toBe(true);
  });

  it("subscribers (the scene's useSyncExternalStore) hear every toggle, and unsubscribe cleanly", () => {
    const media = fakeMedia(false);
    const store = reducedMotionStore(media.matchMedia);
    const seen: boolean[] = [];
    const off = store.subscribe(() => seen.push(store.getSnapshot()));
    media.set(true);
    media.set(false);
    expect(seen).toEqual([true, false]);
    off();
    expect(media.listeners.size).toBe(0);
  });
});

describe("camera shake rides on the stage camera's base pose", () => {
  const camera = new THREE.OrthographicCamera();
  const baseA = CAMERA_POSITION.clone();
  /** What a resize / deck-tier change re-bases the camera to (a new target). */
  const baseB = CAMERA_POSITION.clone().add(new THREE.Vector3(-1.3, 0.4, 2.1));

  it("re-basing mid-shake (resize or tier change) leaves zero residual offset once the shake ends", () => {
    const shake = cameraOffset();
    let base = baseA;
    for (let ms = 0; ms <= SHAKE_MS + 40; ms += 16) {
      // StageCamera's effect fires on resize / tier change mid-shake.
      if (ms === 96) base = baseB;
      stepShake(shake, ms);
      placeStageCamera(camera, base, shake);
      if (ms > 0 && ms < SHAKE_MS) expect(camera.position.distanceTo(base)).toBeGreaterThan(0);
    }
    expect(shake.current.length()).toBe(0);
    expect(camera.position.toArray()).toEqual(baseB.toArray());
  });

  it("a shake unmounted mid-flight (offset zeroed) also snaps straight back to the base", () => {
    const shake = cameraOffset();
    stepShake(shake, 40);
    placeStageCamera(camera, baseA, shake);
    expect(camera.position.distanceTo(baseA)).toBeGreaterThan(0.05);
    shake.current.set(0, 0, 0);
    placeStageCamera(camera, baseB, shake);
    expect(camera.position.toArray()).toEqual(baseB.toArray());
  });

  it("the shake is a decaying jitter that is exactly zero from SHAKE_MS on", () => {
    expect(shakeOffset(10).length()).toBeGreaterThan(0.1);
    expect(shakeOffset(SHAKE_MS).length()).toBe(0);
    expect(shakeOffset(-1).length()).toBe(0);
  });
});

describe("shockwave cost", () => {
  it("the ring is single-sided (one draw pass, not two) and the whole effect stays a few hundred triangles", () => {
    const m = ringMaterial();
    expect(m.side).toBe(THREE.FrontSide);
    expect(shockwaveTris()).toBeLessThanOrEqual(260);
  });
});
