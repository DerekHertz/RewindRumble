/** Lazily painted, process-wide shared atlases (painted once, reused by every scene/tab). */
import type * as THREE from "three";
import { paintClouds, paintFx, toTexture, type CloudCell, type FxCells } from "./paintings";

let fx: { texture: THREE.CanvasTexture; cells: FxCells } | null = null;
let clouds: { texture: THREE.CanvasTexture; cells: CloudCell[] } | null = null;

export function fxAtlas() {
  if (!fx) {
    const painted = paintFx();
    fx = { texture: toTexture(painted.canvas), cells: painted.cells };
  }
  return fx;
}

export function cloudAtlas() {
  if (!clouds) {
    const painted = paintClouds();
    clouds = { texture: toTexture(painted.canvas), cells: painted.cells };
  }
  return clouds;
}
