import { describe, expect, it } from "vitest";
import jsQR from "jsqr";
import type * as THREE from "three";
import { createQRRoleMap, QR_ROLE_CODES } from "@every-qrcode/core";
import { isFinderModule, QR_QUIET_ZONE, type QrMatrix } from "../lib/lobbyMath";
import {
  alignmentCenters,
  alignmentOrigins,
  cityMatrix,
  decorScale,
  FACE_SWAP_AT,
  fallbackDna,
  linkDna,
  blockScale,
  BOX_TRIS,
  colliderBlocks,
  extrusionTris,
  heightGrid,
  MAX_BOX_BLOCKS,
  MAX_COLLIDERS,
  normalizeJoinUrl,
  planBlocks,
  planCity,
  qrRoleMap,
  RELIEF_LAYERS,
  RING_HEIGHT,
  SNAP_SECONDS,
  ALIGN_PEAK_HEIGHT,
  ALIGN_RIM_HEIGHT,
  PEAK_HEIGHT,
  TERRACE_HEIGHTS,
  terrainField,
  type Block,
} from "./qrCity";
import { moonDioramaGeometry, moonFlagGeometry, moonTreeGeometry } from "./QrSlab";

const JOIN = "http://192.168.1.20:5173/play?room=RR26";
/** Codex's repro: `RR_LAN_APP_BASE_URL` with four 52-character labels, plus `/play` (228 characters). */
const LONG_JOIN = `http://${["a", "b", "c", "d"].map((ch) => ch.repeat(52)).join(".")}.test/play`;
const URLS = [JOIN, "http://10.0.0.5:3001/play", "http://party.local/play", "http://192.168.0.7:3001/play"];
const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute("position").count) / 3;
const BUILDABLE = new Set<number>([QR_ROLE_CODES.data, QR_ROLE_CODES.remainder]);
const kindOf = (role: number) =>
  BUILDABLE.has(role) ? "data" : role === QR_ROLE_CODES.finder ? "finder" : role === QR_ROLE_CODES.alignment ? "alignment" : "timing";

/** Paints every block's footprint into an n×n grid (counting overlaps). */
function coverage(blocks: readonly Block[], n: number): Uint8Array {
  const grid = new Uint8Array(n * n);
  for (const b of blocks) for (let r = b.row; r < b.row + b.rows; r++) for (let c = b.col; c < b.col + b.cols; c++) grid[r * n + c]! += 1;
  return grid;
}

/** Rasterizes a module matrix (4 px per module, quiet zone included) and decodes it with jsQR. */
function decode(m: QrMatrix): string | null {
  const px = 4;
  const side = (m.size + QR_QUIET_ZONE * 2) * px;
  const rgba = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (!m.dark[r * m.size + c]) continue;
      for (let y = 0; y < px; y++) {
        for (let x = 0; x < px; x++) {
          const i = (((r + QR_QUIET_ZONE) * px + y) * side + (c + QR_QUIET_ZONE) * px + x) * 4;
          rgba[i] = rgba[i + 1] = rgba[i + 2] = 0;
        }
      }
    }
  }
  return jsQR(rgba, side, side)?.data ?? null;
}

describe("every-qrcode URL normalization", () => {
  it("keeps a LAN join URL exactly as phones open it", () => {
    expect(normalizeJoinUrl(JOIN)).toBe(JOIN);
    expect(normalizeJoinUrl("http://127.0.0.1:51483/play")).toBe("http://127.0.0.1:51483/play");
  });

  it("canonicalizes host case and default ports, and leaves unparseable text alone", () => {
    expect(normalizeJoinUrl("http://Party.LOCAL:80/play")).toBe("http://party.local/play");
    expect(normalizeJoinUrl("not a link")).toBe("not a link");
  });

  it("the slab's QR matrix encodes the normalized URL and decodes cleanly with jsQR", () => {
    expect(decode(cityMatrix(JOIN))).toBe(JOIN);
    expect(decode(cityMatrix("http://Party.LOCAL:80/play"))).toBe("http://party.local/play");
    const long = `https://${"a".repeat(235)}/play?room=RR26`;
    expect(decode(cityMatrix(long))).toBe(long);
  });
});

describe("QR Role Map", () => {
  it("uses every-qrcode's role map, matching the real symbol's finder squares", () => {
    const m = cityMatrix(JOIN);
    const roles = qrRoleMap(m);
    expect(roles).toEqual(createQRRoleMap((m.size - 17) / 4));
    for (let r = 0; r < m.size; r++) {
      for (let c = 0; c < m.size; c++) {
        expect(roles[r * m.size + c] === QR_ROLE_CODES.finder).toBe(isFinderModule(m.size, r, c));
      }
    }
    // Version 3 has one alignment pattern centred on (22, 22).
    expect(roles[22 * m.size + 22]).toBe(QR_ROLE_CODES.alignment);
    expect(roles.filter((x) => x === QR_ROLE_CODES.alignment)).toHaveLength(25);
  });

  it("only data/remainder modules are buildable, and every reserved module of the encoder is structure", () => {
    const m = cityMatrix(JOIN);
    const roles = qrRoleMap(m);
    for (let i = 0; i < roles.length; i++) expect(BUILDABLE.has(roles[i]!)).toBe(!m.reserved[i]);
  });

  it("classifies structure on symbols past every-qrcode's version-6 profile too", () => {
    const m = cityMatrix(`https://${"a".repeat(235)}/play?room=RR26`);
    expect((m.size - 17) / 4).toBeGreaterThan(6);
    const roles = qrRoleMap(m);
    for (let i = 0; i < roles.length; i++) expect(BUILDABLE.has(roles[i]!)).toBe(!m.reserved[i]);
    expect(roles.filter((x) => x === QR_ROLE_CODES.version).length).toBe(36);
    expect(roles.filter((x) => x === QR_ROLE_CODES.alignment).length).toBeGreaterThan(25);
  });
});

describe("QR Role Map past version 6: alignment squares on row/column 6", () => {
  it("knows the ISO alignment centres", () => {
    expect(alignmentCenters(1)).toEqual([]);
    expect(alignmentCenters(3)).toEqual([6, 22]);
    expect(alignmentCenters(7)).toEqual([6, 22, 38]);
    expect(alignmentCenters(14)).toEqual([6, 26, 46, 66]);
    expect(alignmentCenters(32)).toEqual([6, 34, 60, 86, 112, 138]);
    expect(alignmentCenters(40)).toEqual([6, 30, 58, 86, 114, 142, 170]);
  });

  // 235 chars → v10; the others land on v7, v14 and v20, each with alignment squares straddling row/col 6.
  const links = [120, 235, 400, 700].map((len) => `https://${"a".repeat(len)}/play?room=RR26`);

  it.each(links)("paints exactly one ring per alignment pattern and corrupts no data module (%#)", (link) => {
    const m = cityMatrix(link);
    const n = m.size;
    const version = (n - 17) / 4;
    expect(version).toBeGreaterThanOrEqual(7);
    const roles = qrRoleMap(m);
    const centers = alignmentCenters(version);
    const expected = centers.length ** 2 - 3;

    // One painted 5×5 ring per pattern, at the ISO positions: none split by the row/col-6 timing line.
    const origins = alignmentOrigins(roles, n);
    expect(origins).toHaveLength(expected);
    expect(origins.some(([r, c]) => r === 4 || c === 4)).toBe(true);
    for (const [r, c] of origins) {
      expect(centers).toContain(r + 2);
      expect(centers).toContain(c + 2);
      // Each square really is an alignment pattern in the symbol: dark ring, light ring, dark core.
      for (let dr = 0; dr < 5; dr++) {
        for (let dc = 0; dc < 5; dc++) {
          const i = (r + dr) * n + c + dc;
          expect(roles[i]).toBe(QR_ROLE_CODES.alignment);
          expect(m.reserved[i]).toBe(true);
          const ring = Math.max(Math.abs(dr - 2), Math.abs(dc - 2));
          expect(m.dark[i]).toBe(ring !== 1);
        }
      }
    }
    expect(roles.filter((x) => x === QR_ROLE_CODES.alignment)).toHaveLength(expected * 25);

    // Zero corruption: data stays data, structure stays structure, and the timing line is intact between them.
    for (let i = 0; i < roles.length; i++) expect(BUILDABLE.has(roles[i]!)).toBe(!m.reserved[i]);
    for (let k = 8; k < n - 8; k++) {
      const inAlign = centers.some((a) => Math.abs(k - a) <= 2);
      if (!inAlign) {
        expect(roles[6 * n + k]).toBe(QR_ROLE_CODES.timing);
        expect(roles[k * n + 6]).toBe(QR_ROLE_CODES.timing);
      }
    }
    expect(decode(m)).toBe(link);
  });
});

describe("Link DNA", () => {
  it("is deterministic per join URL and differs between rooms", async () => {
    const a = await linkDna(JOIN);
    expect(await linkDna(JOIN)).toEqual(a);
    const b = await linkDna("http://192.168.1.20:5173/play?room=XMAS");
    expect(b.id).not.toBe(a.id);
    expect(b.decor).not.toEqual(a.decor);
    expect(a.id).toMatch(/^[0-9a-f]{12}$/);
  });

  it("keeps downtown in the upper-right quarter", async () => {
    for (const url of [JOIN, "http://10.0.0.5:3001/play", "http://party.local/play"]) {
      const dna = await linkDna(url);
      expect(dna.downtown[0]).toBeGreaterThanOrEqual(0.34);
      expect(dna.downtown[0]).toBeLessThanOrEqual(0.46);
      expect(dna.downtown[1]).toBeGreaterThanOrEqual(0.74);
      expect(dna.downtown[1]).toBeLessThanOrEqual(0.84);
    }
  });

  it("falls back to a deterministic FNV seed where WebCrypto is unavailable", () => {
    expect(fallbackDna(JOIN)).toEqual(fallbackDna(JOIN));
    expect(fallbackDna(JOIN).salt).not.toBe(fallbackDna("http://10.0.0.5:3001/play").salt);
  });
});

describe("planCity", () => {
  it("extrudes exactly the dark modules: every dark module under one ink block of one height, never a light one", async () => {
    for (const url of [JOIN, "http://10.0.0.5:3001/play", "http://party.local/play"]) {
      const m = cityMatrix(url);
      const roles = qrRoleMap(m);
      const city = planCity(m, await linkDna(url));
      const grid = coverage(city.blocks, m.size);
      for (let i = 0; i < m.size * m.size; i++) expect(grid[i]).toBe(m.dark[i] ? 1 : 0);
      for (const b of city.blocks) {
        // One role per block, so the extruded relief keeps the code's structure.
        const kinds = new Set<string>();
        for (let r = b.row; r < b.row + b.rows; r++) for (let c = b.col; c < b.col + b.cols; c++) kinds.add(kindOf(roles[r * m.size + c]!));
        expect([...kinds]).toEqual([b.kind]);
        expect(Number.isFinite(b.height)).toBe(true);
        expect(b.height).toBeGreaterThan(0);
      }
    }
  });

  it("sculpts each finder as a lunar crater (raised rim, cream basin, taller 3×3 central peak) and alignment squares as mini craters", async () => {
    const m = cityMatrix(JOIN);
    const { blocks } = planCity(m, await linkDna(JOIN));
    const finders = blocks.filter((b) => b.kind === "finder");
    // Top, bottom, two sides and the peak, for each of the three finders.
    expect(finders).toHaveLength(15);
    const peaks = finders.filter((b) => b.rows === 3 && b.cols === 3);
    expect(peaks.map((b) => [b.row, b.col])).toEqual(expect.arrayContaining([[2, 2], [2, m.size - 5], [m.size - 5, 2]]));
    for (const b of finders) expect(b.height).toBe(peaks.includes(b) ? PEAK_HEIGHT : RING_HEIGHT);
    expect(PEAK_HEIGHT).toBeGreaterThan(RING_HEIGHT);
    // Version 3's alignment square (centre 22, 22): a rim around a single-module peak.
    const align = blocks.filter((b) => b.kind === "alignment");
    const peak = align.filter((b) => b.height === ALIGN_PEAK_HEIGHT);
    expect(peak).toEqual([{ row: 22, col: 22, rows: 1, cols: 1, kind: "alignment", height: ALIGN_PEAK_HEIGHT }]);
    for (const b of align) if (!peak.includes(b)) expect(b.height).toBe(ALIGN_RIM_HEIGHT);
  });

  it("quantizes the data modules into 3–4 stepped terrace bands, with crisp flat tiles where the code is sparse", async () => {
    for (const url of URLS) {
      const m = cityMatrix(url);
      const city = planCity(m, await linkDna(url));
      const heights = new Set(city.blocks.filter((b) => b.kind === "data").map((b) => b.height));
      expect(heights.size).toBeGreaterThanOrEqual(3);
      expect(heights.size).toBeLessThanOrEqual(4);
      expect(heights).toContain(TERRACE_HEIGHTS[0]);
      // Every terrace step is a chibi-sized hop (≤ 1 module).
      const sorted = [...heights].sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i++) expect(sorted[i]! - sorted[i - 1]!).toBeLessThanOrEqual(1);
    }
  });

  it("is a smoothed field: neighbouring dark modules share a terrace far more often than shuffled heights would", async () => {
    for (const url of URLS) {
      const m = cityMatrix(url);
      const n = m.size;
      const roles = qrRoleMap(m);
      const grid = heightGrid(planCity(m, await linkDna(url)));
      const data = (i: number) => m.dark[i] === true && BUILDABLE.has(roles[i]!);
      const sameShare = (h: ArrayLike<number>) => {
        let same = 0;
        let pairs = 0;
        for (let r = 0; r < n; r++) {
          for (let c = 0; c < n; c++) {
            const i = r * n + c;
            for (const j of [c + 1 < n ? i + 1 : -1, r + 1 < n ? i + n : -1]) {
              if (j < 0 || !data(i) || !data(j)) continue;
              pairs++;
              if (h[i] === h[j]) same++;
            }
          }
        }
        return same / pairs;
      };
      // Deterministic shuffle of the same heights over the same dark data modules.
      const idx = [...grid.keys()].filter(data);
      const vals = idx.map((i) => grid[i]!);
      let seed = 7;
      for (let k = vals.length - 1; k > 0; k--) {
        seed = (seed * 1103515245 + 12345) >>> 0;
        const j = seed % (k + 1);
        [vals[k], vals[j]] = [vals[j]!, vals[k]!];
      }
      const shuffled = new Float32Array(grid);
      idx.forEach((i, k) => (shuffled[i] = vals[k]!));
      expect(sameShare(grid)).toBeGreaterThan(0.55);
      expect(sameShare(grid)).toBeGreaterThan(sameShare(shuffled) + 0.2);
    }
  });

  it("attenuates the terrain toward the quiet zone and the finder corners", async () => {
    for (const url of URLS) {
      const m = cityMatrix(url);
      const n = m.size;
      const roles = qrRoleMap(m);
      const field = terrainField(m, roles, await linkDna(url));
      const grid = heightGrid(planCity(m, await linkDna(url)));
      const outer: number[] = [];
      const inner: number[] = [];
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          const i = r * n + c;
          if (!m.dark[i] || !BUILDABLE.has(roles[i]!)) {
            expect(field[i]).toBe(0);
            continue;
          }
          const edge = Math.min(r, c, n - 1 - r, n - 1 - c);
          if (edge === 0) outer.push(grid[i]!);
          if (edge >= 7) inner.push(grid[i]!);
        }
      }
      expect(Math.max(...field)).toBe(1);
      const flat = outer.filter((h) => h === TERRACE_HEIGHTS[0]).length / outer.length;
      expect(flat).toBeGreaterThan(0.8);
      const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
      expect(mean(inner)).toBeGreaterThan(mean(outer) * 2);
      // Data modules hugging a finder corner (just outside its separator) stay low.
      const hug: number[] = [];
      for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) if ((r >= 8 || c >= 8) && m.dark[r * n + c] && BUILDABLE.has(roles[r * n + c]!)) hug.push(grid[r * n + c]!);
      expect(mean(hug)).toBeLessThan(mean(inner));
    }
  });

  it("plants ONE golden Moon Tree on the tallest terrace summit, the '26 flag on a distant ridge, rocks in the margins and stars round the canopy", async () => {
    for (const url of [...URLS, LONG_JOIN]) {
      const m = cityMatrix(url);
      const n = m.size;
      const city = planCity(m, await linkDna(url));
      const data = city.blocks.filter((b) => b.kind === "data");
      const tallest = Math.max(...data.map((b) => b.height));
      const under = (d: { row: number; col: number }) =>
        data.find((b) => d.row >= b.row - 0.5 && d.row <= b.row + b.rows - 0.5 && d.col >= b.col - 0.5 && d.col <= b.col + b.cols - 0.5);
      const summit = under(city.tree);
      expect(summit?.height).toBe(tallest);
      expect(city.tree.ground).toBe(tallest);
      const ridge = under(city.flag);
      expect(ridge).toBeDefined();
      expect(city.flag.ground).toBe(ridge!.height);
      expect(ridge!.height).toBeGreaterThan(TERRACE_HEIGHTS[0]);
      expect(Math.hypot(city.flag.row - city.tree.row, city.flag.col - city.tree.col)).toBeGreaterThanOrEqual(n / 4);
      expect(city.rocks.length).toBeGreaterThanOrEqual(4);
      expect(city.rocks.length).toBeLessThanOrEqual(6);
      for (const d of city.rocks) expect(d.row < 0 || d.col > n).toBe(true);
      expect(city.stars.length).toBeGreaterThanOrEqual(2);
      expect(city.stars.length).toBeLessThanOrEqual(3);
      for (const s of city.stars) {
        expect(Math.hypot(s.row - city.tree.row, s.col - city.tree.col)).toBeLessThan(4);
        expect(s.lift).toBeGreaterThan(1);
      }
    }
  });

  it("the moon diorama (tree + flag + rocks, one mesh + ink hull) plus the stars costs under half the old pines/dice/stars", async () => {
    // Old decor for JOIN: 5 pines × 588 + 3 dice × 600 + 2 stars × 152 (each with ink hull) ≈ 5k triangles in 6 draw calls.
    for (const url of [JOIN, LONG_JOIN]) {
      const city = planCity(cityMatrix(url), await linkDna(url));
      const diorama = moonDioramaGeometry(city);
      const stars = city.stars.length * 2 * 76;
      expect(tris(diorama) * 2 + stars).toBeLessThan(2_500);
    }
    expect(tris(moonTreeGeometry())).toBeLessThan(600);
    expect(tris(moonFlagGeometry())).toBeLessThan(150);
  });

  it("is deterministic for the same join URL and grows a different moon for another room", async () => {
    const a = planCity(cityMatrix(JOIN), await linkDna(JOIN));
    expect(planCity(cityMatrix(JOIN), await linkDna(JOIN))).toEqual(a);
    const other = "http://192.168.1.20:5173/play?room=XMAS";
    const b = planCity(cityMatrix(other), await linkDna(other));
    expect(b.blocks).not.toEqual(a.blocks);
    expect([b.tree.row, b.tree.col]).not.toEqual([a.tree.row, a.tree.col]);
  });

  it("fits the GPU budget: realistic links stay well under MAX_BOX_BLOCKS 6-triangle boxes", async () => {
    for (const url of [JOIN, "http://10.0.0.5:3001/play", "http://my-party-laptop.local:3001/play?room=RR26"]) {
      const city = planCity(cityMatrix(url), await linkDna(url));
      expect(city.extrusion).toBe("boxes");
      expect(city.blocks.length).toBeLessThanOrEqual(MAX_BOX_BLOCKS);
      expect(extrusionTris(city)).toBe(city.blocks.length * BOX_TRIS);
      expect(extrusionTris(city)).toBeLessThan(2_000);
    }
  });

  it(`the 228-character 4×52-label join URL extrudes 100% of its dark modules (layered relief, ${RELIEF_LAYERS * 2} tris)`, async () => {
    const big = cityMatrix(LONG_JOIN);
    expect(LONG_JOIN).toHaveLength(228);
    expect(decode(big)).toBe(LONG_JOIN);
    const dark = big.dark.filter(Boolean).length;
    expect(dark).toBe(1816);
    const city = planCity(big, await linkDna(LONG_JOIN));
    expect(city.extrusion).toBe("layers");
    expect(extrusionTris(city)).toBe(RELIEF_LAYERS * 2);
    // Every dark module rises exactly once (never a light module, never double-covered) …
    const grid = coverage(city.blocks, big.size);
    for (let i = 0; i < big.size * big.size; i++) expect(grid[i]).toBe(big.dark[i] ? 1 : 0);
    expect(city.blocks.reduce((n, b) => n + b.rows * b.cols, 0)).toBe(dark);
    // … and the relief's height texture stands on exactly those modules.
    const heights = heightGrid(city);
    let raised = 0;
    for (let i = 0; i < heights.length; i++) {
      expect(heights[i]! > 0).toBe(big.dark[i]);
      if (heights[i]! > 0) raised++;
    }
    expect(raised).toBe(dark);
    expect(city.blocks.filter((b) => b.kind === "finder")).toHaveLength(15);
  });

  it("never drops a dark module, whatever the link length (v1 → v20)", async () => {
    for (const len of [10, 60, 120, 235, 400, 800]) {
      const url = `https://${"q".repeat(len)}.test/play`;
      const m = cityMatrix(url);
      const city = planCity(m, fallbackDna(url));
      const grid = coverage(city.blocks, m.size);
      for (let i = 0; i < m.size * m.size; i++) expect(grid[i]).toBe(m.dark[i] ? 1 : 0);
      expect(extrusionTris(city)).toBeLessThanOrEqual(MAX_BOX_BLOCKS * BOX_TRIS);
    }
  });

  it("caps physics colliders on a huge code: every crater and timing block stays, then the biggest terraces", async () => {
    const city = planCity(cityMatrix(LONG_JOIN), await linkDna(LONG_JOIN));
    const colliders = colliderBlocks(city.blocks);
    expect(colliders).toHaveLength(MAX_COLLIDERS);
    for (const b of city.blocks) if (b.kind !== "data") expect(colliders).toContain(b);
    const small = planCity(cityMatrix(JOIN), await linkDna(JOIN));
    expect(colliderBlocks(small.blocks)).toEqual(small.blocks);
  });

  it("planning is deterministic per link", async () => {
    const big = cityMatrix(LONG_JOIN);
    const dna = await linkDna(LONG_JOIN);
    expect(planBlocks(big, qrRoleMap(big), dna)).toEqual(planBlocks(cityMatrix(LONG_JOIN), qrRoleMap(big), await linkDna(LONG_JOIN)));
  });
});

describe("snap morph curves", () => {
  it("retracts the ink blocks flush before the slab lands and pops decor first", () => {
    expect(blockScale(0)).toBe(1);
    expect(blockScale(0.75)).toBe(0);
    expect(blockScale(1)).toBe(0);
    expect(decorScale(0)).toBe(1);
    expect(decorScale(0.55)).toBe(0);
    expect(decorScale(0.3)).toBeLessThan(blockScale(0.3));
  });
});

describe("snap timing", () => {
  it("is a snappy 0.45s morph that swaps to the square code only after every block is flush", () => {
    expect(SNAP_SECONDS).toBe(0.45);
    expect(blockScale(FACE_SWAP_AT)).toBe(0);
    expect(decorScale(FACE_SWAP_AT)).toBe(0);
    expect(FACE_SWAP_AT).toBeLessThan(1);
  });
});
