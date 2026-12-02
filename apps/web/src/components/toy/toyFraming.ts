/**
 * Camera framing for the 3D bobblehead. Pure three.js math (no React) so it is unit-testable:
 * measure how far the head + hat can reach above the bobble pivot in the worst squash/tilt pose,
 * then pick an orbit target + distance that keeps that reach and the floor shadow in frame.
 */
import * as THREE from "three";

export const TOY_FOV = 30;
/** Lowest point we keep in frame: the flat drop shadow under the feet. */
export const FLOOR_Y = -0.3;
/** Breathing room above the highest possible hat point. */
export const TOP_PAD = 0.12;
/** Extra distance so the parts nearest the camera (feet, shadow) don't push past the frame edge. */
export const DEPTH_PAD = 0.4;

export interface PoseLimits {
  /** Max head tilt (radians) away from upright, in any direction. */
  maxTilt: number;
  /** Max vertical stretch (scale.y - 1). */
  maxStretch: number;
  /** Max horizontal bulge (scale.x/z - 1). */
  maxBulge: number;
}

/** Highest value of y·cosθ + h·sinθ for θ ∈ [0, maxTilt] (h ≥ 0): a point's peak height under tilt. */
export function peakUnderTilt(y: number, h: number, maxTilt: number): number {
  const phi = Math.atan2(h, y);
  if (phi >= 0 && phi <= maxTilt) return Math.hypot(y, h);
  return Math.max(y, y * Math.cos(maxTilt) + h * Math.sin(maxTilt));
}

/**
 * Worst-case height above the bobble pivot reached by any vertex under `root` (e.g. head + hat),
 * given the head's local offset above the pivot (`lift`) and its animation limits.
 */
export function measureReach(root: THREE.Object3D, lift: number, limits: PoseLimits): number {
  root.updateWorldMatrix(true, true);
  const toRoot = root.matrixWorld.clone().invert();
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  let reach = -Infinity;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const pos = mesh.isMesh ? mesh.geometry?.getAttribute("position") : undefined;
    if (!pos) return;
    m.multiplyMatrices(toRoot, mesh.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m);
      const y = (v.y + lift) * (1 + limits.maxStretch);
      const h = Math.hypot(v.x, v.z) * (1 + limits.maxBulge);
      reach = Math.max(reach, peakUnderTilt(y, h, limits.maxTilt));
    }
  });
  return reach;
}

export interface Framing {
  targetY: number;
  distance: number;
}

/** Orbit target height and camera distance that fit floor → (pivot + reach) with padding. */
export function frameToy({ neckY, reach, fov = TOY_FOV }: { neckY: number; reach: number; fov?: number }): Framing {
  const top = neckY + reach + TOP_PAD;
  const half = (top - FLOOR_Y) / 2;
  return {
    targetY: FLOOR_Y + half,
    distance: half / Math.tan(THREE.MathUtils.degToRad(fov) / 2) + DEPTH_PAD,
  };
}
