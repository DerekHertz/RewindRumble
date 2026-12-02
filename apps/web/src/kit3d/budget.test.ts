import { describe, expect, it } from "vitest";
import type * as THREE from "three";
import { buildIsland } from "./Island";
import { buildLooseProps, LOOSE_PROPS } from "./props";
import { MAX_RIGID_BODIES } from "./toon";

const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute("position").count) / 3;

describe("/tv triangle budget (≤ 25k for the whole scene)", () => {
  it("the roomier island (body + ink hull) stays under the old 9.6-deck island's 15.4k", () => {
    const island = buildIsland();
    expect(tris(island.body) + tris(island.hull)).toBeLessThan(13_500);
  });

  it("all loose props (body + ink hull) cost under 2.2k triangles in one rigid mesh", () => {
    const props = buildLooseProps();
    expect(tris(props.body) + tris(props.hull)).toBeLessThan(2_200);
    const bodies = new Set(Array.from(props.body.getAttribute("aBody").array));
    expect([...bodies].sort()).toEqual(LOOSE_PROPS.map((_, i) => i));
    expect(new Set(Array.from(props.hull.getAttribute("aBody").array)).size).toBe(LOOSE_PROPS.length);
  });

  it("fits 5–7 props in one rigid draw call", () => {
    expect(LOOSE_PROPS.length).toBeGreaterThanOrEqual(5);
    expect(LOOSE_PROPS.length).toBeLessThanOrEqual(Math.min(7, MAX_RIGID_BODIES));
  });
});
