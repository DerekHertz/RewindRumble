import { describe, expect, it } from "vitest";
import type * as THREE from "three";
import { buildIsland } from "./Island";
import { buildLooseProps, LOOSE_PROPS } from "./props";
import { MAX_RIGID_BODIES } from "./toon";
import { cloudBank, cloudGeometry, ledgePuffs, SKY_BANKS } from "./Clouds";
import { jumpPadGeometry } from "./JumpPad";
import { cityMatrix, linkDna, planCity } from "./qrCity";

const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute("position").count) / 3;

describe("/tv triangle budget (≤ 25k for the whole scene)", () => {
  it("the big island (body + ink hull) stays under 10k", () => {
    const island = buildIsland();
    expect(tris(island.body) + tris(island.hull)).toBeLessThan(10_000);
  });

  it("3D sky clouds, the cloud ledge, the jump pad and the QR ink blocks (each with ink hull) stay under 7.5k", async () => {
    const sky = SKY_BANKS.reduce((n, [, , w, h], i) => n + tris(cloudGeometry(cloudBank(w, h, i + 1))), 0);
    const ledge = tris(cloudGeometry(ledgePuffs(1.85, 1.4), { seg: [8, 6] }));
    const pad = jumpPadGeometry(0.9, 0.2);
    const url = "http://192.168.1.20:5173/play?room=RR26";
    const blocks = planCity(cityMatrix(url), await linkDna(url)).blocks.length * 12;
    expect(sky * 2 + ledge * 2 + tris(pad.body) + tris(pad.hull) + blocks).toBeLessThan(7_500);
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
