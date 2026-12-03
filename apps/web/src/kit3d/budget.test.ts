import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { buildIsland, buildLobbyRoom } from "./Island";
import { buildLooseProps, buildToys, LOOSE_PROPS } from "./props";
import { MAX_RIGID_BODIES } from "./toon";
import { cloudBank, cloudGeometry, ledgePuffs, SKY_BANKS } from "./Clouds";
import { jumpPadGeometry } from "./JumpPad";
import { BOX_TRIS, cityMatrix, extrusionTris, linkDna, planCity, RELIEF_LAYERS } from "./qrCity";
import { blockGeometry, chaosQuaternion, reliefGeometry } from "./QrSlab";
import { BACK, CAMERA_QUAT } from "./stage";
import { STAGE_SET_IDS } from "./sets/cue";
import { SET_DEFS } from "./sets/defs";
import { bakeRig, bakeSet } from "./sets/StageSet";

/** Codex's repro: `RR_LAN_APP_BASE_URL` with four 52-character labels, plus `/play` (228 characters). */
const LONG_JOIN = `http://${["a", "b", "c", "d"].map((ch) => ch.repeat(52)).join(".")}.test/play`;
/**
 * Live /tv triangles of everything except the QR ink blocks, measured with rr-verify (2026-12-02, empty
 * room): 25,438 with the old 320 capped 12-triangle boxes (3,840) for LONG_JOIN = 21,598.
 */
const TV_SCENE_WITHOUT_BLOCKS = 21_598;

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
    for (const url of ["http://192.168.1.20:5173/play?room=RR26", LONG_JOIN]) {
      const blocks = extrusionTris(planCity(cityMatrix(url), await linkDna(url)));
      expect(sky * 2 + ledge * 2 + tris(pad.body) + tris(pad.hull) + blocks).toBeLessThan(7_500);
    }
  });

  it("the extrusion triangle counts are the real geometry's", () => {
    expect(tris(blockGeometry())).toBe(BOX_TRIS);
    expect(tris(reliefGeometry(61))).toBe(RELIEF_LAYERS * 2);
  });

  it("the 228-character join URL: every dark module extruded and the whole /tv scene stays ≤ 25k (under 22k)", async () => {
    const m = cityMatrix(LONG_JOIN);
    const city = planCity(m, await linkDna(LONG_JOIN));
    expect(city.blocks.reduce((n, b) => n + b.rows * b.cols, 0)).toBe(m.dark.filter(Boolean).length);
    const total = TV_SCENE_WITHOUT_BLOCKS + extrusionTris(city);
    expect(total).toBeLessThanOrEqual(25_000);
    expect(total).toBeLessThan(22_000);
  });

  it("box blocks only drop faces that never face the camera: chaos pose and every step of the snap", () => {
    const flat = CAMERA_QUAT.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
    const chaos = chaosQuaternion();
    const kept = [new THREE.Vector3(0, 1, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1)];
    const dropped = [new THREE.Vector3(0, -1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1)];
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const q = chaos.clone().slerp(flat, t);
      // An orthographic camera looks along −BACK: a face is visible only when its normal has a +BACK part.
      for (const nrm of dropped) expect(nrm.clone().applyQuaternion(q).dot(BACK)).toBeLessThan(1e-6);
      expect(kept[0]!.clone().applyQuaternion(q).dot(BACK)).toBeGreaterThan(0.5);
    }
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
    it(`${id}: set + rig + toys stay under 8k and the whole act scene with 28 players stays ≤ 25k`, () => {
      const def = SET_DEFS[id];
      const set = bakeSet(def.build!());
      const rig = bakeRig(def);
      const toys = buildToys(def.toys.art);
      const own =
        tris(set.body) + tris(set.hull) + (rig ? tris(rig.body) + (rig.hull ? tris(rig.hull) : 0) : 0) + tris(toys.body) + tris(toys.hull);
      expect(own).toBeLessThan(8_000);
      expect(ACT_SCENE_WITH_LOBBY_ROOM - lobbyOnly + own + CROWD_28).toBeLessThanOrEqual(25_000);
    });
  }
});
