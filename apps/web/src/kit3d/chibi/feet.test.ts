import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { CHIBI_HEIGHT } from "../../components/lobby/layout";
import { DECK_TOP } from "../Island";
import { SOLE_CLEARANCE, standeeOffsetY } from "../Chibi";
import { CAMERA_QUAT, UP } from "../stage";
import { CELL_UNITS_H, FRAME_IDS, FRAME_RIGS, GROUND_Y, SOLE_Y, soleY } from "./drawChibi";

/** World Y of the cell line `cellY` on a `height`-tall standee whose feet origin rests on the deck. */
function worldY(cellY: number, height: number, origin = DECK_TOP): number {
  const local = standeeOffsetY(height) - height / 2 + height * ((CELL_UNITS_H - cellY) / CELL_UNITS_H);
  return new THREE.Vector3(0, local, 0).applyQuaternion(CAMERA_QUAT).y + origin;
}

describe("D-29 grounded feet", () => {
  it("measures the standing soles below the ankle line, at the very bottom of the cell", () => {
    expect(soleY(FRAME_RIGS.idle)).toBeGreaterThan(GROUND_Y + 10);
    expect(SOLE_Y).toBeGreaterThan(GROUND_Y);
    expect(SOLE_Y).toBeLessThanOrEqual(CELL_UNITS_H);
    // No grounded frame reaches lower than the standing pose (so running never sinks into the planks).
    for (const id of FRAME_IDS.filter((f) => f === "idle" || f === "blink" || f.startsWith("run"))) {
      expect(soleY(FRAME_RIGS[id])).toBeLessThanOrEqual(soleY(FRAME_RIGS.idle) + 1e-9);
    }
  });

  for (const height of [CHIBI_HEIGHT, 3.6, 4.9, 6.6]) {
    it(`a ${height}-tall standee's soles and quad bottom sit flush on top of the deck (≤ 0.02)`, () => {
      const sole = worldY(SOLE_Y, height);
      const bottom = worldY(CELL_UNITS_H, height);
      expect(sole - DECK_TOP).toBeCloseTo(SOLE_CLEARANCE, 6);
      // Over the lobby rug (0.012 above the planks), never floating more than 0.02 over the planks.
      expect(sole - DECK_TOP).toBeGreaterThan(0.012);
      expect(Math.abs(sole - DECK_TOP)).toBeLessThanOrEqual(0.02);
      expect(Math.abs(bottom - DECK_TOP)).toBeLessThanOrEqual(0.02);
      // The old ankle-line anchoring buried the shoes ~0.2 under the planks.
      const oldSole = DECK_TOP + UP.y * height * ((GROUND_Y - SOLE_Y) / CELL_UNITS_H);
      expect(DECK_TOP - oldSole).toBeGreaterThan(0.1);
    });
  }
});
