/**
 * The shared orthographic iso camera: 30° elevation, 45° azimuth, looking at `target`. The zoom keeps a
 * `viewHeight`-tall view (screens narrower than `minAspect` fit that width instead), so world sizes read
 * the same at any size.
 */
import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import type * as THREE from "three";
import { CAMERA_POSITION, VIEW_HEIGHT } from "./stage";
import { outlineUniform } from "./toon";

export function StageCamera({
  target = [0, 0, 0],
  viewHeight = VIEW_HEIGHT,
  minAspect = 16 / 9,
}: {
  target?: readonly [number, number, number];
  /** World units visible top-to-bottom (smaller = closer). */
  viewHeight?: number;
  /** Narrowest width/height frame that must stay fully visible (16:9 for stages, ~portrait for a single card). */
  minAspect?: number;
}) {
  const camera = useThree((s) => s.camera) as THREE.OrthographicCamera;
  const size = useThree((s) => s.size);
  const [tx, ty, tz] = target;
  useEffect(() => {
    camera.position.set(tx + CAMERA_POSITION.x, ty + CAMERA_POSITION.y, tz + CAMERA_POSITION.z);
    camera.near = 1;
    camera.far = 400;
    camera.zoom = Math.min(size.height / viewHeight, size.width / (viewHeight * minAspect));
    camera.lookAt(tx, ty, tz);
    camera.updateProjectionMatrix();
    outlineUniform.value = 1 / camera.zoom;
  }, [camera, size, tx, ty, tz, viewHeight, minAspect]);
  return null;
}
