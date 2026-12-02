/** Per-frame instance writer for the lobby's single instanced contact-shadow mesh (pure three, testable). */
import * as THREE from "three";
import type { AvatarRuntime } from "./LobbyChibi";

/** Shadow instances allocated up front: 8 roster seats + 20 guests, with headroom. */
export const SHADOW_CAPACITY = 32;

const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const pos = new THREE.Vector3();
const scl = new THREE.Vector3();

type ShadowSource = Pick<AvatarRuntime, "body" | "groundY" | "air">;

/**
 * Drops one shadow under every grounded-ish avatar and sets `im.count` to how many were written.
 * Capacity comes from the instance buffer itself, never from `im.count` (which shrinks to 0 in an empty
 * room and would otherwise never let a shadow back in).
 */
export function writeContactShadows(im: THREE.InstancedMesh, avatars: Iterable<ShadowSource>): number {
  const capacity = im.instanceMatrix.count;
  let i = 0;
  for (const a of avatars) {
    if (i >= capacity) break;
    const b = a.body();
    if (!b || a.groundY === null || a.air > 12) continue;
    const p = b.translation();
    const k = Math.max(0.35, 1 - a.air * 0.12);
    m4.compose(pos.set(p.x, a.groundY + 0.03, p.z), q, scl.set(k, 1, k));
    im.setMatrixAt(i++, m4);
  }
  im.count = i;
  im.instanceMatrix.needsUpdate = true;
  return i;
}
