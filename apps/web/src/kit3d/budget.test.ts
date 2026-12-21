import { tomatoMeshes } from "../components/lobby/TomatoVolley";
import { skyArt } from "./SkyWorld";
import { buildPlaza, buildPlazaMaterials, disposeLobbyResources } from "./LobbyIsland";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { buildIsland, DECK_TIERS, deckLayout } from "./Island";
import { buildLooseProps, buildToys, LOOSE_PROPS } from "./props";
import { hullGeometry, MAX_RIGID_BODIES } from "./toon";
import { cloudBank, cloudGeometry, ledgePuffs, SKY_BANKS } from "./Clouds";
import { jumpPadGeometry } from "./JumpPad";
import { cityMatrix, linkDna, planCity } from "./qrCity";
import { buildModules, HULL_GRID, HULL_SEGMENTS, MOON_GRID, MOON_SEGMENTS, moonDioramaGeometry, moonMorphGeometry, moonMorphTris, starShape } from "./QrSlab";
import { STAGE_SET_IDS } from "./sets/cue";
import { SET_DEFS } from "./sets/defs";
import { bakeRig, bakeSet } from "./sets/StageSet";
import { SHADOW_CAPACITY } from "../components/lobby/contactShadows";
import { crowdCapacity } from "../components/lobby/crowdSlots";
import { shockwaveTris } from "../components/lobby/YeetShockwave";

/** Codex's repro: `RR_LAN_APP_BASE_URL` with four 52-character labels, plus `/play` (228 characters). */
const LONG_JOIN = `http://${["a", "b", "c", "d"].map((ch) => ch.repeat(52)).join(".")}.test/play`;
/** D-32 v3, 4649503, RTX 3060 Ti, rr-verify lobby 20261219-115059-8mmp.
 * Measured peaks across the QR snap, Act 1 swap and return to the plaza.
 */
const TV_LOBBY_LIVE = 49_078;
const TV_LOBBY_CALLS = 46;
const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute("position").count) / 3;

/**
 * What the floating moon draws in its chaos pose, from the real geometry `QrSlab` builds: the dome + underbelly
 * morph mesh and its coarser ink hull, the Moon Tree / flag / rocks diorama and its hull, and each star + hull.
 */
async function moonTris(url: string) {
  const city = planCity(cityMatrix(url), await linkDna(url));
  const moon = moonMorphGeometry(city.moon, MOON_GRID, MOON_SEGMENTS);
  const hull = moonMorphGeometry(city.moon, HULL_GRID, HULL_SEGMENTS);
  const diorama = moonDioramaGeometry(city);
  const star = starShape();
  const layer = buildModules(city);
  const modules = tris(layer.geometry);
  expect(modules).toBeLessThanOrEqual(2600);
  expect(layer.geometry.groups).toHaveLength(0);
  const disposed: string[] = [];
  layer.geometry.addEventListener("dispose", () => disposed.push("geometry"));
  layer.material.addEventListener("dispose", () => disposed.push("material"));
  layer.dispose();
  expect(disposed).toEqual(["geometry", "material"]);
  const parts = {
    modules,
    moon: tris(moon),
    hull: tris(hull),
    diorama: tris(diorama) + tris(hullGeometry(diorama)),
    stars: city.stars.length * (tris(star) + tris(hullGeometry(star))),
  };
  return { ...parts, total: parts.modules + parts.moon + parts.hull + parts.diorama + parts.stars };
}

describe("/tv triangle budget (≤ 75k for the whole scene)", () => {
  it("the big island (body + ink hull) stays under 10k", () => {
    const island = buildIsland();
    expect(tris(island.body) + tris(island.hull)).toBeLessThan(10_000);
  });

  it("3D sky clouds, the cloud ledge, the jump pad and the sculpted QR Moon (each with ink hull) stay under 13k before the separately capped modules", async () => {
    const sky = SKY_BANKS.reduce((n, [, , w, h], i) => n + tris(cloudGeometry(cloudBank(w, h, i + 1))), 0);
    const ledge = tris(cloudGeometry(ledgePuffs(1.85, 1.4), { seg: [8, 6] }));
    const pad = jumpPadGeometry(0.9, 0.2);
    for (const url of ["http://192.168.1.20:5173/play?room=RR26", LONG_JOIN]) {
      const { total, modules } = await moonTris(url);
      expect(sky * 2 + ledge * 2 + tris(pad.body) + tris(pad.hull) + total - modules).toBeLessThan(13_000);
    }
  });

  it("the moon morph mesh triangle counts are the real geometry's, fixed per resolution (not per link)", async () => {
    for (const url of ["http://192.168.1.20:5173/play?room=RR26", LONG_JOIN]) {
      const { moon, hull, total, modules } = await moonTris(url);
      expect(moon).toBe(moonMorphTris(MOON_GRID, MOON_SEGMENTS));
      expect(hull).toBe(moonMorphTris(HULL_GRID, HULL_SEGMENTS));
      // D-26's sculpted moon (finer relief mesh, terraces, chunky boulders). Measured with WebCrypto Link DNA:
      // the 39-char fixture is 6,992 triangles and the 228-char URL is 7,144 (moon 3,632 + hull 864 + landmarks).
      expect(total - modules).toBeLessThanOrEqual(7_500);
    }
  });

  it("the 228-character join URL: the whole /tv scene with the moon stays ≤ 75k", async () => {
    const short = await moonTris("http://192.168.1.20:5173/play?room=RR26");
    const long = await moonTris(LONG_JOIN);
    console.info("Module triangles (short, 228-char)", short.modules, long.modules);
    // Include the module layer in the link-dependent growth.
    expect(Math.abs(long.total - short.total)).toBeLessThan(1_500);
    // The live scene minus its (short-link) moon, plus the longest link's moon.
    expect(TV_LOBBY_LIVE + short.modules - short.total + long.total).toBeLessThanOrEqual(75_000);
  });

  it("all loose props (body + ink hull) cost under 4k triangles in one rigid mesh", () => {
    const props = buildLooseProps();
    expect(tris(props.body) + tris(props.hull)).toBeLessThan(4_000);
    const bodies = new Set(Array.from(props.body.getAttribute("aBody").array));
    expect([...bodies].sort((a, b) => a - b)).toEqual(LOOSE_PROPS.map((_, i) => i));
    expect(new Set(Array.from(props.hull.getAttribute("aBody").array)).size).toBe(LOOSE_PROPS.length);
  });

  it("fits 13 props in one rigid draw call", () => {
    expect(LOOSE_PROPS.length).toBe(13);
    expect(LOOSE_PROPS.length).toBeLessThanOrEqual(MAX_RIGID_BODIES);
  });
});

const LOBBY_TRI_CAP = 75_000;
const LOBBY_CALL_CAP = 65;

describe("D-32 worst lobby frame: largest deck + 28 players + 228-char URL + live shockwave", () => {
  it("stays ≤ 75,000 triangles and ≤ 65 draw calls", async () => {
    const top = DECK_TIERS[DECK_TIERS.length - 1]!.scale;
    const islandAt = (scale: number) => {
      const island = buildPlaza(deckLayout(scale));
      return tris(island.body) + tris(island.hull);
    };
    const deckGrowth = islandAt(top) - islandAt(1);
    const moonGrowth = (await moonTris(LONG_JOIN)).total - (await moonTris("http://192.168.1.20:5173/play?room=RR26")).total;
    // Crowd billboards and contact shadows are 2-triangle instances: charge all 28 chibis and every shadow slot
    // on top of the measured frame (which already drew two), so this over- rather than under-counts.
    const crowd = 2 * crowdCapacity(28) + 2 * SHADOW_CAPACITY;
    // The shockwave is charged in full even though the measured frame may already include it.
    const worst = TV_LOBBY_LIVE + 2600 + deckGrowth + Math.max(0, moonGrowth) + crowd + shockwaveTris() + 96 * 36; // Full 10-vertex extruded star pool.
    expect(deckGrowth).toBeGreaterThanOrEqual(0);
    expect(worst).toBeLessThanOrEqual(LOBBY_TRI_CAP);
    // Draw calls don't scale with the deck, the roster (instanced) or the link (same meshes); the shockwave is
    // one ring + one spark mesh. Reserve one draw each for a simultaneous toy burst and the modules.
    expect(TV_LOBBY_CALLS + 4).toBeLessThanOrEqual(LOBBY_CALL_CAP);
    console.info(
      `D-32 worst lobby frame: ${worst} tris (deck +${deckGrowth}, moon +${moonGrowth}, crowd +${crowd}, shockwave +${shockwaveTris()}), ≤ ${TV_LOBBY_CALLS + 4} calls`,
    );
  });
});

/**
 * D-22: live /tv during an act with the LOBBY room still mounted, QR hidden, empty room (rr-verify,
 * 2026-12-02): 15,928 tris. An act swaps the lobby room, its toys and the jump pad for its own set.
 */
const ACT_SCENE_WITH_LOBBY_ROOM = 15_928;
/** Chibi crowd headroom for 28 players (instanced body + hull + face): measured live in rr-verify show. */
const CROWD_28 = 4_000;

describe("D-22 act sets (≤ 75k tris with 28 players)", () => {
  for (const id of STAGE_SET_IDS.filter((s) => s !== "lobby")) {
    it(`${id}: set + rig + toys stay under 10k and the whole act scene with 28 players stays ≤ 75k`, () => {
      const def = SET_DEFS[id];
      const set = bakeSet(def.build!());
      const rig = bakeRig(def);
      const toys = buildToys(def.toys.art);
      const own = tris(set.body) + tris(set.hull) + (rig ? tris(rig.body) + (rig.hull ? tris(rig.hull) : 0) : 0) + tris(toys.body) + tris(toys.hull);
      // D-26 set dressing (picnic lawn, workshop, podium) raised the per-set guard from 8k; the scene cap still binds.
      expect(own).toBeLessThan(10_000);
      expect(ACT_SCENE_WITH_LOBBY_ROOM + own + CROWD_28).toBeLessThanOrEqual(75_000);
    });
  }
});

it("builds the circular plaza and airborne decorations within the D-32 scene allocation", () => {
  const art = buildPlaza(deckLayout(1));
  const total = tris(art.body) + tris(art.hull) + tris(art.air) + tris(art.airInk);
  console.info("D-32 plaza triangles", total);
  expect(total).toBeLessThan(40000);
  for (const g of Object.values(art)) g.dispose();
});

it("disposes the lobby geometry, materials and both painted textures exactly once", () => {
  const floor = new THREE.Texture();
  const flags = new THREE.Texture();
  const materials = buildPlazaMaterials(floor, flags);
  expect(materials.plaza.map).toBe(floor);
  expect(materials.bunting.map).toBe(flags);

  for (const bundle of [buildPlaza(deckLayout(1)), skyArt(), materials]) {
    const resources: (THREE.BufferGeometry | THREE.Material | THREE.Texture)[] = Object.values(bundle);
    const disposed: typeof resources = [];
    for (const resource of resources) resource.addEventListener("dispose", () => disposed.push(resource));
    disposeLobbyResources(bundle);
    expect(disposed).toHaveLength(resources.length);
    for (const resource of resources) expect(disposed).toContain(resource);
    if (bundle === materials) {
      expect(disposed).toContain(floor);
      expect(disposed).toContain(flags);
    }
  }
});

it("budgets a full tomato volley and frees every GPU resource", () => {
  const texture = new THREE.Texture();
  const pool = tomatoMeshes(texture);
  expect(pool.meshes.map(m => m.instanceMatrix.count)).toEqual([12, 12, 48, 20]);
  const triangles = pool.meshes.reduce((sum, m) => sum +
    (m.geometry.index?.count ?? m.geometry.getAttribute("position").count) / 3 * m.instanceMatrix.count, 0);
  expect(triangles).toBeLessThanOrEqual(1600);
  const resources: (THREE.BufferGeometry | THREE.Material | THREE.Texture)[] = [texture, ...pool.meshes.flatMap(m => [m.geometry, m.material])];
  let disposed = 0;
  for (const resource of resources) resource.addEventListener("dispose", () => disposed++);
  for (const mesh of pool.meshes) mesh.addEventListener("dispose", () => disposed++);
  pool.dispose();
  expect(disposed).toBe(resources.length + pool.meshes.length);
});
