import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { buildIsland, buildLobbyRoom, DECK_TIERS, deckLayout } from "./Island";
import { buildLooseProps, buildToys, LOOSE_PROPS } from "./props";
import { hullGeometry, MAX_RIGID_BODIES } from "./toon";
import { cloudBank, cloudGeometry, ledgePuffs, SKY_BANKS } from "./Clouds";
import { jumpPadGeometry } from "./JumpPad";
import { cityMatrix, linkDna, planCity } from "./qrCity";
import { HULL_GRID, HULL_SEGMENTS, MOON_GRID, MOON_SEGMENTS, moonDioramaGeometry, moonMorphGeometry, moonMorphTris, starShape } from "./QrSlab";
import { STAGE_SET_IDS } from "./sets/cue";
import { SET_DEFS } from "./sets/defs";
import { bakeRig, bakeSet } from "./sets/StageSet";
import { SHADOW_CAPACITY } from "../components/lobby/contactShadows";
import { crowdCapacity } from "../components/lobby/crowdSlots";
import { shockwaveTris } from "../components/lobby/YeetShockwave";

/** Codex's repro: `RR_LAN_APP_BASE_URL` with four 52-character labels, plus `/play` (228 characters). */
const LONG_JOIN = `http://${["a", "b", "c", "d"].map((ch) => ch.repeat(52)).join(".")}.test/play`;
/**
 * Live /tv triangles with D-26's sculpted QR Moon and bigger deck, measured with rr-verify lobby (2026-12-02,
 * two phones joined, the short LAN join link): __kit3d.maxTriangles 23,296.
 */
const TV_LOBBY_LIVE = 23_296;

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
  const parts = {
    moon: tris(moon),
    hull: tris(hull),
    diorama: tris(diorama) + tris(hullGeometry(diorama)),
    stars: city.stars.length * (tris(star) + tris(hullGeometry(star))),
  };
  return { ...parts, total: parts.moon + parts.hull + parts.diorama + parts.stars };
}

describe("/tv triangle budget (≤ 25k for the whole scene)", () => {
  it("the big island (body + ink hull) stays under 10k", () => {
    const island = buildIsland();
    expect(tris(island.body) + tris(island.hull)).toBeLessThan(10_000);
  });

  it("3D sky clouds, the cloud ledge, the jump pad and the sculpted QR Moon (each with ink hull) stay under 12k", async () => {
    const sky = SKY_BANKS.reduce((n, [, , w, h], i) => n + tris(cloudGeometry(cloudBank(w, h, i + 1))), 0);
    const ledge = tris(cloudGeometry(ledgePuffs(1.85, 1.4), { seg: [8, 6] }));
    const pad = jumpPadGeometry(0.9, 0.2);
    for (const url of ["http://192.168.1.20:5173/play?room=RR26", LONG_JOIN]) {
      const { total } = await moonTris(url);
      expect(sky * 2 + ledge * 2 + tris(pad.body) + tris(pad.hull) + total).toBeLessThan(12_000);
    }
  });

  it("the moon morph mesh triangle counts are the real geometry's, fixed per resolution (not per link)", async () => {
    for (const url of ["http://192.168.1.20:5173/play?room=RR26", LONG_JOIN]) {
      const { moon, hull, total } = await moonTris(url);
      expect(moon).toBe(moonMorphTris(MOON_GRID, MOON_SEGMENTS));
      expect(hull).toBe(moonMorphTris(HULL_GRID, HULL_SEGMENTS));
      // D-26's sculpted moon (finer relief mesh, terraces, chunky boulders). Measured with WebCrypto Link DNA:
      // the 39-char fixture is 6,992 triangles and the 228-char URL is 7,144 (moon 3,632 + hull 864 + landmarks).
      expect(total).toBeLessThanOrEqual(7_500);
    }
  });

  it("the 228-character join URL: the whole /tv scene with the moon stays ≤ 25k", async () => {
    const short = await moonTris("http://192.168.1.20:5173/play?room=RR26");
    const long = await moonTris(LONG_JOIN);
    // Only the diorama and star count vary per link; the morph mesh is the same size for any URL.
    expect(Math.abs(long.total - short.total)).toBeLessThan(1_500);
    // The live scene minus its (short-link) moon, plus the longest link's moon.
    expect(TV_LOBBY_LIVE - short.total + long.total).toBeLessThanOrEqual(25_000);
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

/**
 * D-28 (Codex on PR #48): live /tv lobby with the D-28 moon frame, skirt-clear ledge cloud and single-sided
 * shockwave, measured with rr-verify lobby (2026-12-03, seven runs: base deck, two phones, short LAN link, a yeet +
 * snap played): peak __kit3d.maxCalls 32 and maxTriangles 23,266.
 */
const TV_LOBBY_D28 = { tris: 23_266, calls: 32 } as const;
/** The D-28 sub-cap: the worst lobby frame keeps ≥ 500 triangles of headroom under the 25k scene cap. */
const LOBBY_TRI_CAP = 24_500;
const LOBBY_CALL_CAP = 40;

describe("D-28 worst lobby frame: largest deck + 28 players + 228-char URL + live shockwave", () => {
  it("stays ≤ 24,500 triangles and ≤ 40 draw calls", async () => {
    const top = DECK_TIERS[DECK_TIERS.length - 1]!.scale;
    const islandAt = (scale: number) => {
      const island = buildIsland(deckLayout(scale));
      return tris(island.body) + tris(island.hull);
    };
    const deckGrowth = islandAt(top) - islandAt(1);
    const moonGrowth = (await moonTris(LONG_JOIN)).total - (await moonTris("http://192.168.1.20:5173/play?room=RR26")).total;
    // Crowd billboards and contact shadows are 2-triangle instances: charge all 28 chibis and every shadow slot
    // on top of the measured frame (which already drew two), so this over- rather than under-counts.
    const crowd = 2 * crowdCapacity(28) + 2 * SHADOW_CAPACITY;
    // The shockwave is charged in full even though the measured frame may already include it.
    const worst = TV_LOBBY_D28.tris + deckGrowth + Math.max(0, moonGrowth) + crowd + shockwaveTris();
    expect(deckGrowth).toBeGreaterThanOrEqual(0);
    expect(worst).toBeLessThanOrEqual(LOBBY_TRI_CAP);
    // Draw calls don't scale with the deck, the roster (instanced) or the link (same meshes); the shockwave is
    // one ring + one spark mesh, both single-pass now.
    expect(TV_LOBBY_D28.calls + 2).toBeLessThanOrEqual(LOBBY_CALL_CAP);
    console.info(`D-28 worst lobby frame: ${worst} tris (deck +${deckGrowth}, moon +${moonGrowth}, crowd +${crowd}, shockwave +${shockwaveTris()}), ≤ ${TV_LOBBY_D28.calls + 2} calls`);
  });
});

/**
 * D-22: live /tv during an act with the LOBBY room still mounted, QR hidden, empty room (rr-verify,
 * 2026-12-02): 15,928 tris. An act swaps the lobby room, its toys and the jump pad for its own set.
 */
const ACT_SCENE_WITH_LOBBY_ROOM = 15_928;
/** Chibi crowd headroom for 28 players (instanced body + hull + face): measured live in rr-verify show. */
const CROWD_28 = 4_000;

describe("D-22 act sets (≤ 25k tris with 28 players)", () => {
  const room = buildLobbyRoom();
  const lobbyToys = buildLooseProps();
  const pad = jumpPadGeometry(0.9, 0.2);
  const lobbyOnly = tris(room.body) + tris(room.hull) + tris(lobbyToys.body) + tris(lobbyToys.hull) + tris(pad.body) + tris(pad.hull);

  for (const id of STAGE_SET_IDS.filter((s) => s !== "lobby")) {
    it(`${id}: set + rig + toys stay under 10k and the whole act scene with 28 players stays ≤ 25k`, () => {
      const def = SET_DEFS[id];
      const set = bakeSet(def.build!());
      const rig = bakeRig(def);
      const toys = buildToys(def.toys.art);
      const own =
        tris(set.body) + tris(set.hull) + (rig ? tris(rig.body) + (rig.hull ? tris(rig.hull) : 0) : 0) + tris(toys.body) + tris(toys.hull);
      // D-26 set dressing (picnic lawn, workshop, podium) raised the per-set guard from 8k; the scene cap still binds.
      expect(own).toBeLessThan(10_000);
      expect(ACT_SCENE_WITH_LOBBY_ROOM - lobbyOnly + own + CROWD_28).toBeLessThanOrEqual(25_000);
    });
  }
});
