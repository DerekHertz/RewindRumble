import { expect, it, vi } from "vitest";
import * as T from "three";
import { ACT_LEDGE, CLOUD_LEDGE, MOON_WORLD_RADIUS, SLAB_POSE, tierCamera } from "../components/lobby/layout";
import { buildPlatform, disposePlatform } from "./ActStagePlatform";
import { ledgeCloudGeometry } from "./Clouds";
import { DECK_TIERS, DECK_TOP, deckLayout, onDeck } from "./Island";
import { actDecorColliders, actOutline, actDiscs, insideActPlatform, actSurface } from "./actStageColliders";
import { padLayout, clipRect } from "./sets/pads";
import { rn } from "./sets/choreo";
import { ACT_CAMERA, SET_DEFS, WRITE_IN, ARCH_POSTS, PODIUM } from "./sets/defs";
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
      for (const {
        position: [x, , z],
        args: [w, , d],
      } of actDecorColliders(id, deck)) {
        expect(x + w < deck.bounds.x0 || z + d < deck.bounds.z0).toBe(true);
        expect(insideActPlatform(id, deck, x, z)).toBe(false);
      }
      const outline = actOutline(id, deck);
      const { x0, x1, z0, z1 } = deck.bounds;
      const corner = new T.Vector2(...outline[0]!);
      const incoming = corner
        .clone()
        .sub(new T.Vector2(...outline.at(-1)!))
        .normalize();
      const outgoing = new T.Vector2(...outline[1]!).sub(corner).normalize();
      expect(incoming.dot(outgoing)).toBeGreaterThan(0.8);
      const check = (x: number, z: number) => {
        if (!insideActPlatform(id, deck, x, z)) throw Error("unsupported " + [x, z]);
      };
      for (let i = 0; i <= 64; i++) for (let j = 0; j <= 64; j++) check(x0 + 0.5 + ((x1 - x0 - 1) * i) / 64, z0 + 0.5 + ((z1 - z0 - 1) * j) / 64);
      for (let n = 2; n <= 6; n++) for (const pad of padLayout(n, deck)) for (const [r, depth] of clipRect(pad.lane)) check(...rn(r, depth));
      check(...WRITE_IN);
      for (const p of deck.posts) check(...p);
      const build = SET_DEFS[id].build!(deck);
      for (const [x, z, hx, hz] of build.footprints) for (const dx of [-hx, hx]) for (const dz of [-hz, hz]) check(x + dx, z + dz);
      for (const piece of [...build.outlined, ...build.plain, ...build.crisp]) piece.dispose();
      if (id === "finale_awards") {
        for (const p of ARCH_POSTS) check(...p);
        check(PODIUM.x, PODIUM.z);
      }
      if (id === "act4_save_2026") {
        check(-4.6, 2.4);
        for (let i = 0; i < 64; i++) check(-4.6 + 1.95 * Math.cos(i / 10), -1.9 + 1.95 * Math.sin(i / 10));
      }
      if (id === "act5_wrapped_bingo") for (const r of [-4.5, 0.5]) for (const n of [0.5, 5.5]) check(...rn(r, n));
      for (const { x, z, r } of actDiscs(id, deck)) {
        for (let k = 0; k < 64; k++) {
          const px = x + r * Math.cos((k * Math.PI) / 32),
            pz = z + r * Math.sin((k * Math.PI) / 32);
          let inside = false;
          outline.forEach(([a, b], i) => {
            const [c, d] = outline[(i + 1) % outline.length]!;
            if (b > pz !== d > pz && px < a + ((pz - b) * (c - a)) / (d - b)) inside = !inside;
          });
          if (!inside) throw Error("floor over void " + [px, pz]);
        }
      }
      const floor = actSurface(id, deck, DECK_TOP + 0.002);
      const xy = floor.getAttribute("position"),
        uv = floor.getAttribute("uv");
      expect(xy.count).toBeGreaterThan(8);
      for (let i = 0; i < xy.count; i++) {
        expect(uv.getX(i)).toBeCloseTo((xy.getX(i) - x0) / (x1 - x0));
        expect(uv.getY(i)).toBeCloseTo(1 - (xy.getZ(i) - z0) / (z1 - z0));
      }
      for (let n = 2; n <= 6; n++)
        for (const pad of padLayout(n, deck)) {
          for (const [r, depth] of clipRect(pad.lane)) {
            const [x, z] = rn(r, depth);
            for (let i = 1; i < xy.count; i++) {
              const j = i === xy.count - 1 ? 1 : i + 1;
              const cross = (xy.getX(j) - xy.getX(i)) * (z - xy.getZ(i)) - (xy.getZ(j) - xy.getZ(i)) * (x - xy.getX(i));
              if (cross < -0.001) throw Error("rug clipped " + [x, z]);
            }
          }
        }
      floor.dispose();
      const art = buildPlatform(id, deck);
      const geometries = Object.values(art).filter((r) => r instanceof T.BufferGeometry);
      const tris = geometries.reduce((sum, g) => sum + (g.index ?? g.getAttribute("position")).count / 3, 0);
      expect(geometries.length).toBeLessThanOrEqual(3);

      expect(tris).toBeLessThan(15000);
      const cam = tierCamera(ACT_CAMERA, scale);
      const target = new T.Vector3(...cam.target);
      const half = cam.viewHeight / 2;
      const width = (half * 16) / 9;
      const p = new T.Vector3();
      let left = Infinity,
        bottom = Infinity,
        top = -Infinity,
        edge = -Infinity,
        right = -Infinity,
        post = Infinity;
      const pos = art.body.getAttribute("position");
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i);
        if (p.z > z1 && p.y > 1.5) throw Error("high foreground " + p.toArray());
        if (i >= art.body.userData.decorStart) {
          let inside = false;
          outline.forEach(([a, b], j) => {
            const [c, d] = outline[(j + 1) % outline.length]!;
            if (b > p.z !== d > p.z && p.x < a + ((p.z - b) * (c - a)) / (d - b)) inside = !inside;
          });
          if (!inside) throw Error("overhang " + p.toArray());
        }
        left = Math.min(left, p.dot(RIGHT));
        bottom = Math.min(bottom, p.dot(UP));
        top = Math.max(top, p.dot(UP));
        right = Math.max(right, p.x);
        if (p.y > DECK_TOP) {
          post = Math.min(post, p.dot(RIGHT));
          if (onDeck(p.x, p.z, 0, deck.bounds)) throw Error("Architecture inside deck " + p.toArray());
        }
        edge = Math.max(edge, p.dot(outward));
      }
      if (id === "finale_awards") {
        const sign = SET_DEFS.finale_awards.sign!;
        const center = new T.Vector3(...sign.at);
        // Reject even a triangle crossing the sign with all three vertices outside it.
        for (let i = 0; i < pos.count; i += 3) {
          const corners = [0, 1, 2].map((k) => new T.Vector3().fromBufferAttribute(pos, i + k).sub(center));
          const overlaps = (axis: T.Vector3, half: number) =>
            corners.some((v) => v.dot(axis) < half + 0.07) && corners.some((v) => v.dot(axis) > -half - 0.07);
          if (overlaps(RIGHT, sign.w / 2) && overlaps(UP, (sign.h * UP.y) / 2)) throw Error("rosette overlap " + corners[0]!.add(center).toArray());
        }
      }
      const frameLeft = target.dot(RIGHT) - width;
      expect(left - frameLeft).toBeGreaterThan(0.9);
      expect(post - frameLeft).toBeGreaterThan(1);
      expect(bottom - target.dot(UP) + half).toBeGreaterThan(0.5);
      expect(target.dot(UP) + half - top).toBeGreaterThan(2);
      expect(target.dot(RIGHT) + width - SLAB_POSE.position.dot(RIGHT) - MOON_WORLD_RADIUS).toBeGreaterThan(1.5);
      expect(right).toBeLessThan(ACT_LEDGE.x - ACT_LEDGE.hx);
      for (const ledge of [ACT_LEDGE, CLOUD_LEDGE]) expect(right).toBeLessThan(ledge.x - ledge.hx);
      expect(cloudEdge - edge - 0.06).toBeGreaterThan(0.15);
      if (id === "act5_wrapped_bingo" || id === "act4_save_2026") {
        const attr = art.body.getAttribute(id === "act5_wrapped_bingo" ? "position" : "color");
        const initial = attr.array.slice();
        art.body.userData.animate(0.6);
        expect(attr.array.some((v, i) => v !== initial[i])).toBe(true);
      }
      const spies = Object.values(art).map((r) => vi.spyOn(r, "dispose"));
      disposePlatform(art);
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    });
  }
}
