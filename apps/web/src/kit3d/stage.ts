/**
 * The orthographic 2.5D stage: a 30°-elevation, 45°-azimuth isometric camera (2:1 diamonds, like the
 * reference) plus a helper that places things by their pixel position in the 1376 × 768 reference frame.
 */
import * as THREE from "three";

export const VIEW_HEIGHT = 20;
const ELEV = THREE.MathUtils.degToRad(30);
const AZIM = THREE.MathUtils.degToRad(45);

/** Unit vector from the scene toward the camera. */
export const BACK = new THREE.Vector3(Math.cos(ELEV) * Math.sin(AZIM), Math.sin(ELEV), Math.cos(ELEV) * Math.cos(AZIM));
export const RIGHT = new THREE.Vector3(Math.cos(AZIM), 0, -Math.sin(AZIM));
export const UP = new THREE.Vector3().crossVectors(BACK, RIGHT).normalize();
export const CAMERA_DISTANCE = 120;
export const CAMERA_POSITION = BACK.clone().multiplyScalar(CAMERA_DISTANCE);

export const REF_W = 1376;
export const REF_H = 768;

/** World point that projects to reference pixel (px, py); `depth` moves it toward (+) / away from the camera. */
export function fromRef(px: number, py: number, depth: number, aspect: number, out = new THREE.Vector3()): THREE.Vector3 {
  const sx = (px / REF_W - 0.5) * VIEW_HEIGHT * aspect;
  const sy = (0.5 - py / REF_H) * VIEW_HEIGHT;
  return out.set(0, 0, 0).addScaledVector(RIGHT, sx).addScaledVector(UP, sy).addScaledVector(BACK, depth);
}

/** Camera orientation (shared by every billboard standee). */
export const CAMERA_QUAT = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(RIGHT, UP, BACK));
