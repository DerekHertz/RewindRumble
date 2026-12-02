import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { RapierRigidBody } from "@react-three/rapier";
import { SHADOW_CAPACITY, writeContactShadows } from "./contactShadows";
import { crowdCapacity, LayerSlots } from "./crowdSlots";

function avatar(x: number, z: number) {
  const body = { translation: () => ({ x, y: 1, z }) } as unknown as RapierRigidBody;
  return { body: () => body, groundY: 0.24, air: 0 };
}

describe("writeContactShadows", () => {
  it("brings shadows back for players who arrive after an empty lobby frame", () => {
    const im = new THREE.InstancedMesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), SHADOW_CAPACITY);
    expect(writeContactShadows(im, [])).toBe(0);
    expect(im.count).toBe(0);
    const three = [avatar(0, 0), avatar(1, 2), avatar(-2, 1)];
    expect(writeContactShadows(im, three)).toBe(3);
    expect(im.count).toBe(3);
    const at = new THREE.Matrix4();
    im.getMatrixAt(1, at);
    const p = new THREE.Vector3().setFromMatrixPosition(at);
    expect(p.x).toBe(1);
    expect(p.y).toBeCloseTo(0.27, 5);
    expect(p.z).toBe(2);
  });

  it("covers a full room (8 roster + 20 guests) and clamps to the buffer, not to the last count", () => {
    const im = new THREE.InstancedMesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), SHADOW_CAPACITY);
    writeContactShadows(im, [avatar(0, 0)]);
    const full = Array.from({ length: 28 }, (_, i) => avatar(i, 0));
    expect(writeContactShadows(im, full)).toBe(28);
    const over = Array.from({ length: 40 }, (_, i) => avatar(i, 0));
    expect(writeContactShadows(im, over)).toBe(SHADOW_CAPACITY);
  });

  it("skips avatars over the void or high in the air", () => {
    const im = new THREE.InstancedMesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), SHADOW_CAPACITY);
    expect(writeContactShadows(im, [{ ...avatar(0, 0), groundY: null }, { ...avatar(0, 0), air: 20 }, avatar(1, 1)])).toBe(1);
  });
});

describe("crowd capacity and atlas layers", () => {
  it("allocates whole blocks of 8, enough for a full room", () => {
    expect(crowdCapacity(0)).toBe(8);
    expect(crowdCapacity(8)).toBe(8);
    expect(crowdCapacity(9)).toBe(16);
    expect(crowdCapacity(28)).toBe(32);
  });

  it("keeps a player's layer stable and reuses freed layers", () => {
    const slots = new LayerSlots(2);
    expect(slots.claim("a")).toBe(0);
    expect(slots.claim("b")).toBe(1);
    expect(slots.claim("a")).toBe(0);
    expect(slots.claim("c")).toBeNull();
    expect(slots.sweep((id) => id !== "a")).toEqual(["a"]);
    expect(slots.claim("c")).toBe(0);
    expect(slots.size).toBe(2);
  });
});
