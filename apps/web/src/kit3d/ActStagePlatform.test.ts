import { expect, it, vi } from "vitest";
import * as T from "three";
import { ACT_LEDGE, CLOUD_LEDGE, MOON_WORLD_RADIUS, SLAB_POSE, tierCamera } from "../components/lobby/layout";
import { buildPlatform, disposePlatform } from "./ActStagePlatform";
import { ledgeCloudGeometry } from "./Clouds";
import { DECK_TIERS, DECK_TOP, deckLayout, onDeck } from "./Island";
import { ACT_CAMERA } from "./sets/defs";
import { RIGHT, UP } from "./stage";

const stages = ["act1_receipts", "act2_freeze_frame", "act4_save_2026", "act3_hot_seat", "act5_wrapped_bingo", "finale_awards"] as const;

// Screen normal to the projected right edge (the world Z axis).
const outward = RIGHT.clone().multiplyScalar(-UP.z).addScaledVector(UP, RIGHT.z).normalize();
const c = ACT_LEDGE;
const origin = new T.Vector3(c.x, c.top, c.z);
const cloud = ledgeCloudGeometry(c.hx, c.hz, [c.x, c.top, c.z]);
const points = cloud.getAttribute("position");
let cloudEdge = Infinity;
for (let i = 0; i < points.count; i++) {
  cloudEdge = Math.min(cloudEdge, new T.Vector3().fromBufferAttribute(points, i).add(origin).dot(outward));
}
cloud.dispose();

for (const id of stages) {
  for (const { scale } of DECK_TIERS) {
    it(`${id} @${scale} fits the frame, cloud gap and swap budget`, () => {
      const deck = deckLayout(scale);
      const art = buildPlatform(id, deck);
      const geometries = Object.values(art).filter(r => r instanceof T.BufferGeometry);
      const tris = geometries.reduce((sum, g) => sum + (g.index ?? g.getAttribute("position")).count / 3, 0);
      expect(geometries.length).toBeLessThanOrEqual(3);
      expect(tris).toBeLessThan(6500);
      const cam = tierCamera(ACT_CAMERA, scale);
      const target = new T.Vector3(...cam.target);
      const half = cam.viewHeight / 2;
      const width = half * 16 / 9;
      const p = new T.Vector3();
      let left = Infinity, bottom = Infinity, top = -Infinity, edge = -Infinity, right = -Infinity, post = Infinity;
      const pos = art.body.getAttribute("position");
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i);
        left = Math.min(left, p.dot(RIGHT));
        bottom = Math.min(bottom, p.dot(UP));
        top = Math.max(top, p.dot(UP));
        right = Math.max(right, p.x);
        if (p.y > DECK_TOP) {
          post = Math.min(post, p.dot(RIGHT));
          if (onDeck(p.x, p.z, 0, deck.bounds)) throw Error("Architecture inside deck " + p.toArray());
        }
        if (p.y >= -1.1) edge = Math.max(edge, p.dot(outward));
      }
      const frameLeft = target.dot(RIGHT) - width;
      expect(left - frameLeft).toBeGreaterThan(0.9);
      expect(post - frameLeft).toBeGreaterThan(1);
      expect(bottom - target.dot(UP) + half).toBeGreaterThan(0.5);
      expect(target.dot(UP) + half - top).toBeGreaterThan(2);
      expect(target.dot(RIGHT) + width - SLAB_POSE.position.dot(RIGHT) - MOON_WORLD_RADIUS).toBeGreaterThan(1.5);
      expect(right).toBeLessThan(6.1);
      for (const ledge of [ACT_LEDGE, CLOUD_LEDGE]) expect(right).toBeLessThan(ledge.x - ledge.hx);
      expect(cloudEdge - edge - 0.06).toBeGreaterThan(0.15);
      const spies = Object.values(art).map(r => vi.spyOn(r, "dispose"));
      disposePlatform(art);
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    });
  }
}
