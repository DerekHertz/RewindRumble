/**
 * The shared orthographic iso camera: 30° elevation, 45° azimuth, looking at `target`. The zoom keeps a
 * `viewHeight`-tall view (screens narrower than `minAspect` fit that width instead), so world sizes read
 * the same at any size.
 */
import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { CAMERA_POSITION, VIEW_HEIGHT } from "./stage";
import { outlineUniform } from "./toon";

/**
 * A transient camera offset (a screen shake) layered on top of the stage camera's base position. Writers only
 * ever touch the offset, never `camera.position`, so a resize or deck-tier change re-basing the camera mid-shake
 * can't strand any of it: once the offset is back at zero the camera sits exactly on its (new) base.
 */
export interface CameraOffset {
  readonly current: THREE.Vector3;
}

export function cameraOffset(): CameraOffset {
  return { current: new THREE.Vector3() };
}

/** Puts `camera` on `base` plus whatever `offset` currently holds. */
export function placeStageCamera(camera: THREE.Camera, base: THREE.Vector3, offset?: CameraOffset): void {
  camera.position.copy(base);
  if (offset) camera.position.add(offset.current);
}

export function StageCamera({
  target = [0, 0, 0],
  viewHeight = VIEW_HEIGHT,
  minAspect = 16 / 9,
  shake,
}: {
  target?: readonly [number, number, number];
  /** World units visible top-to-bottom (smaller = closer). */
  viewHeight?: number;
  /** Narrowest width/height frame that must stay fully visible (16:9 for stages, ~portrait for a single card). */
  minAspect?: number;
  /** Optional shake offset, re-applied on top of the base position every frame. */
  shake?: CameraOffset;
}) {
  const camera = useThree((s) => s.camera) as THREE.OrthographicCamera;
  const size = useThree((s) => s.size);
  const [tx, ty, tz] = target;
  const base = useMemo(() => new THREE.Vector3(), []);
  useEffect(() => {
    base.set(tx + CAMERA_POSITION.x, ty + CAMERA_POSITION.y, tz + CAMERA_POSITION.z);
    camera.position.copy(base);
    camera.near = 1;
    camera.far = 400;
    camera.zoom = Math.min(size.height / viewHeight, size.width / (viewHeight * minAspect));
    camera.lookAt(tx, ty, tz);
    camera.updateProjectionMatrix();
    outlineUniform.value = 1 / camera.zoom;
    placeStageCamera(camera, base, shake);
  }, [camera, base, shake, size, tx, ty, tz, viewHeight, minAspect]);
  useFrame(() => {
    if (shake) placeStageCamera(camera, base, shake);
  });
  return null;
}
