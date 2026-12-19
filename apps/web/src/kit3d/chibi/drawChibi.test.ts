import { Matrix3, Vector2 } from "three";
import { expect, it, vi } from "vitest";
import { DEFAULT_LOOK, HAIR_COLORS, HAIR_STYLE_IDS, HAT_IDS } from "../look";
import { CELL_UNITS_H, CELL_UNITS_W, drawChibi, FRAME_IDS, FRAME_RIGS } from "./drawChibi";

// Curves stay inside the convex hull of their control points. Bound ellipses by a
// circumscribed circle so this also covers rotated locks without a browser canvas.
class BoundsPath {
  points: Vector2[] = [];
  moveTo(x: number, y: number) { this.points.push(new Vector2(x, y)); }
  lineTo = this.moveTo;
  quadraticCurveTo(...coords: number[]) {
    for (let i = 0; i < coords.length; i += 2) this.moveTo(coords[i]!, coords[i + 1]!);
  }
  bezierCurveTo = this.quadraticCurveTo;
  ellipse(x: number, y: number, rx: number, ry: number) {
    const r = Math.max(rx, ry);
    for (const dx of [-r, r]) for (const dy of [-r, r]) this.moveTo(x + dx, y + dy);
  }
  arc(x: number, y: number, r: number) { this.ellipse(x, y, r, r); }
  closePath() {}
  rect() {}
  roundRect() {}
  addPath() {}
}

function hairBounds() {
  let transform = new Matrix3();
  const stack: Matrix3[] = [];
  let clearance = Infinity;
  const ctx = {
    fillStyle: "",
    save() { stack.push(transform.clone()); },
    restore() { transform = stack.pop()!; },
    translate(x: number, y: number) { transform.multiply(new Matrix3().makeTranslation(x, y)); },
    rotate(a: number) { transform.multiply(new Matrix3().makeRotation(a)); },
    scale(x: number, y: number) { transform.multiply(new Matrix3().makeScale(x, y)); },
    fill(path?: BoundsPath) {
      // The unshifted shade is the silhouette. Base and gloss are clipped inside it.
      if (!path || this.fillStyle !== HAIR_COLORS.cherry.shade) return;
      for (const point of path.points) {
        const { x, y } = point.clone().applyMatrix3(transform);
        clearance = Math.min(clearance, x, y, CELL_UNITS_W - x, CELL_UNITS_H - y);
      }
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {},
    arc() {}, ellipse() {}, stroke() {}, clip() {}, fillRect() {}, drawImage() {},
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, clearance: () => clearance };
}

it.each(HAIR_STYLE_IDS)("keeps %s hair inside every pose with hats and selfies", (hair) => {
  vi.stubGlobal("Path2D", BoundsPath);
  try {
    for (const hat of HAT_IDS) {
      const bounds = hairBounds();
      for (const frame of FRAME_IDS) {
        for (const photo of [null, {} as CanvasImageSource]) {
          drawChibi(bounds.ctx, { ...DEFAULT_LOOK, hair, hairColor: "cherry", hat }, FRAME_RIGS[frame], "happy", photo);
        }
      }
      if (hair !== "bald") expect(bounds.clearance(), hat).toBeLessThan(Infinity);
      expect(bounds.clearance(), hat).toBeGreaterThan(4);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
