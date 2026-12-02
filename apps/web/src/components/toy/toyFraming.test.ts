import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { frameToy, measureReach, peakUnderTilt, TOY_FOV } from "./toyFraming";

const NECK_Y = 1.42;
const POSE = { maxTilt: 0.6, maxStretch: 0.15, maxBulge: 0.125 };

describe("peakUnderTilt", () => {
  it("is the plain height for an on-axis point", () => {
    expect(peakUnderTilt(2, 0, 0.6)).toBeCloseTo(2);
  });
  it("tilting a side point up to the vertical reaches its full radius", () => {
    expect(peakUnderTilt(1, 0.3, 0.6)).toBeCloseTo(Math.hypot(1, 0.3));
  });
  it("is capped by the tilt limit for far-out points", () => {
    expect(peakUnderTilt(0.2, 1, 0.6)).toBeCloseTo(0.2 * Math.cos(0.6) + Math.sin(0.6));
  });
});

describe("measureReach", () => {
  it("bounds a sphere head above the pivot, including stretch", () => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.SphereGeometry(0.82, 32, 16)));
    const reach = measureReach(root, 0.77, POSE);
    // Upright top of the head is 0.77 + 0.82 = 1.59; stretch makes it 1.83, tilt can add a little more.
    expect(reach).toBeGreaterThanOrEqual(1.59 * 1.15 - 1e-6);
    expect(reach).toBeLessThan(2.2);
  });
  it("respects child transforms (a tall hat raises the reach)", () => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.SphereGeometry(0.82, 32, 16)));
    const base = measureReach(root, 0.77, POSE);
    const hat = new THREE.Mesh(new THREE.ConeGeometry(0.36, 0.92, 16));
    hat.position.set(0, 1.26, 0);
    root.add(hat);
    expect(measureReach(root, 0.77, POSE)).toBeGreaterThan(base + 0.5);
  });
});

/** Project world points through a camera orbiting the framing target at `polar`. */
function ndcY(points: THREE.Vector3[], polar: number, azimuth: number, reach: number, aspect: number): number[] {
  const { targetY, distance } = frameToy({ neckY: NECK_Y, reach });
  const cam = new THREE.PerspectiveCamera(TOY_FOV, aspect, 0.1, 100);
  const target = new THREE.Vector3(0, targetY, 0);
  cam.position.setFromSphericalCoords(distance, polar, azimuth).add(target);
  cam.lookAt(target);
  cam.updateMatrixWorld();
  return points.map((p) => p.clone().project(cam).y);
}

describe("frameToy keeps the whole bobble in frame", () => {
  // Reaches from no hat (~1.9) up to the traffic cone's stretched tip (~3.0) and beyond.
  const reaches = [1.9, 2.4, 2.9, 3.2];
  const polars = [Math.PI * 0.22, Math.PI * 0.35, Math.PI * 0.42, Math.PI * 0.52];
  const azimuths = [0, 0.64, Math.PI / 2, Math.PI];

  for (const reach of reaches) {
    it(`reach ${reach}: hat tip and floor shadow stay inside the frame at every orbit angle`, () => {
      const top = NECK_Y + reach;
      // Worst-case hat tip anywhere within the tilt circle, plus the drop shadow rim on the floor.
      const tips = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(Math.cos(i) * 0.4, top, Math.sin(i) * 0.4));
      const floor = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(Math.cos(i) * 0.9, 0, Math.sin(i) * 0.9));
      for (const polar of polars) {
        for (const az of azimuths) {
          const ys = ndcY([...tips, ...floor], polar, az, reach, 1.2);
          const tipMax = Math.max(...ys.slice(0, tips.length));
          const floorMin = Math.min(...ys.slice(tips.length));
          expect(tipMax, `tip @ polar ${polar.toFixed(2)} az ${az}`).toBeLessThan(0.97);
          expect(floorMin, `floor @ polar ${polar.toFixed(2)} az ${az}`).toBeGreaterThan(-0.96);
        }
      }
    });
  }

  it("zooms out for tall hats and back in when the hat comes off", () => {
    const noHat = frameToy({ neckY: NECK_Y, reach: 1.9 });
    const cone = frameToy({ neckY: NECK_Y, reach: 3.0 });
    expect(cone.distance).toBeGreaterThan(noHat.distance);
    expect(cone.targetY).toBeGreaterThan(noHat.targetY);
  });
});
