/** Lazily painted, process-wide shared atlases (painted once, reused by every scene/tab). */
import type * as THREE from "three";
import { FX_LETTERING_FONT, paintClouds, paintFx, toTexture, type CloudCell, type FxCells } from "./paintings";

let fx: { texture: THREE.CanvasTexture; cells: FxCells } | null = null;
let clouds: { texture: THREE.CanvasTexture; cells: CloudCell[] } | null = null;

export function fxAtlas() {
  if (!fx) {
    const painted = paintFx();
    const atlas = { texture: toTexture(painted.canvas), cells: painted.cells };
    fx = atlas;
    // The POOF! lettering needs the bundled display face; repaint once it has loaded if it wasn't yet.
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    if (fonts && !fonts.check(FX_LETTERING_FONT)) {
      void fonts
        .load(FX_LETTERING_FONT)
        .then(() => {
          atlas.texture.image = paintFx().canvas;
          atlas.texture.needsUpdate = true;
        })
        .catch(() => undefined);
    }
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
