import { describe, expect, it } from "vitest";
import jsQR from "jsqr";
import * as THREE from "three";
import { createQRRoleMap, QR_ROLE_CODES } from "@every-qrcode/core";
import { isFinderModule, QR_QUIET_ZONE, type QrMatrix } from "../lib/lobbyMath";
import {
  QR_SHEET,
  alignmentCenters,
  alignmentOrigins,
  cardScale,
  cityMatrix,
  CRATER_DEPTH,
  decorScale,
  DOME,
  FACE_SWAP_AT,
  fallbackDna,
  HILL,
  hillField,
  linkDna,
  MAX_BOULDERS,
  MAX_MINI_CRATERS,
  MAX_RELIEF,
  MIN_BOULDERS,
  moduleDisc,
  moduleTerrace,
  MOON_RADIUS,
  moonSample,
  moonSteps,
  normalizeJoinUrl,
  planCity,
  qrRoleMap,
  SNAP_SECONDS,
  squareToDisc,
  discToSquare,
  STEP_GRID,
  STEP_RIM,
  SWELL,
  UNFOLD_STAGGER,
  unfoldAt,
  type Block,
} from "./qrCity";
import {
  moduleGeometry,
  cardGeometry,
  HULL_GRID,
  HULL_SEGMENTS,
  MOON_GRID,
  MOON_SEGMENTS,
  moonDioramaGeometry,
  moonFlagGeometry,
  moonMorphGeometry,
  moonMorphTris,
  moonTreeGeometry,
} from "./QrSlab";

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

describe("planCity: the code's ink", () => {
  it("covers exactly the dark modules: every dark module in one block of one role, never a light one", async () => {
    for (const url of [...URLS, LONG_JOIN]) {
      const m = cityMatrix(url);
      const roles = qrRoleMap(m);
      const city = planCity(m, await linkDna(url));
      const grid = coverage(city.blocks, m.size);
      for (let i = 0; i < m.size * m.size; i++) expect(grid[i]).toBe(m.dark[i] ? 1 : 0);
      for (const b of city.blocks) {
        const kinds = new Set<string>();
        for (let r = b.row; r < b.row + b.rows; r++) for (let c = b.col; c < b.col + b.cols; c++) kinds.add(kindOf(roles[r * m.size + c]!));
        expect([...kinds]).toEqual([b.kind]);
      }
    }
  });

  it("still encodes and decodes the 228-character join URL", () => {
    expect(LONG_JOIN).toHaveLength(228);
    expect(decode(cityMatrix(LONG_JOIN))).toBe(LONG_JOIN);
  });
});

describe("the moon: sheet ↔ disc", () => {
  it("maps the whole QR sheet onto a round disc: edges and corners land on the rim, the centre stays put", () => {
    expect(squareToDisc(0, 0)).toEqual([0, 0]);
    for (let k = 0; k <= 20; k++) {
      const s = (k / 20) * 2 - 1;
      for (const [a, b] of [[s, -1], [s, 1], [-1, s], [1, s]] as const) expect(Math.hypot(...squareToDisc(a, b))).toBeCloseTo(1, 9);
    }
    // The square's corners (√2 out) tuck in to the rim: no square silhouette.
    expect(Math.hypot(...squareToDisc(1, 1))).toBeCloseTo(1, 9);
  });

  it("is invertible and orientation-preserving (the dome's triangles keep facing up)", () => {
    for (let i = 0; i <= 24; i++) {
      for (let j = 0; j <= 24; j++) {
        const a = (i / 24) * 1.98 - 0.99;
        const b = (j / 24) * 1.98 - 0.99;
        const [x, z] = squareToDisc(a, b);
        const [a2, b2] = discToSquare(x, z);
        expect(a2).toBeCloseTo(a, 6);
        expect(b2).toBeCloseTo(b, 6);
        const e = 1e-4;
        const [xa, za] = squareToDisc(a + e, b);
        const [xb, zb] = squareToDisc(a, b + e);
        expect((xa - x) * (zb - z) - (za - z) * (xb - x)).toBeGreaterThan(0);
      }
    }
  });

  it("puts every module centre strictly inside the moon", () => {
    for (const url of [JOIN, LONG_JOIN]) {
      const n = cityMatrix(url).size;
      const sheet = n + QR_QUIET_ZONE * 2;
      for (const [r, c] of [[0, 0], [0, n - 1], [n - 1, 0], [n - 1, n - 1]] as const) expect(Math.hypot(...moduleDisc(r, c, n, sheet))).toBeLessThan(0.98);
    }
  });
});

describe("the moon: relief", () => {
  const plans = async () => Promise.all([...URLS, LONG_JOIN].map(async (url) => ({ url, m: cityMatrix(url), city: planCity(cityMatrix(url), await linkDna(url)) })));

  it("is a puffy dome: 0 on the rim, highest near the middle, always above the rim inside it", async () => {
    for (const { city } of await plans()) {
      const { moon } = city;
      for (let k = 0; k < 64; k++) {
        const a = (k / 64) * Math.PI * 2;
        expect(moonSample(moon, Math.cos(a), Math.sin(a)).height).toBeCloseTo(0, 6);
        expect(moonSample(moon, Math.cos(a) * 0.98, Math.sin(a) * 0.98).height).toBeGreaterThan(0);
      }
      const centre = moonSample(moon, 0, 0).height;
      expect(centre).toBeGreaterThan(DOME * 0.8);
      expect(centre).toBeLessThan(MAX_RELIEF + 1e-9);
      // The shoulder rises fast (puffy), the top is broad.
      expect(moonSample(moon, 0.85, 0).height).toBeGreaterThan(DOME * 0.4);
    }
  });

  it("smooths the ink into hills: neighbouring modules never jump like raw modules do, yet the hills follow the ink", async () => {
    for (const { m } of await plans()) {
      const n = m.size;
      const roles = qrRoleMap(m);
      const hills = hillField(m, roles);
      let maxStep = 0;
      for (let r = 0; r < n; r++) for (let c = 0; c + 1 < n; c++) maxStep = Math.max(maxStep, Math.abs(hills[r * n + c]! - hills[r * n + c + 1]!));
      // A raw module field jumps by the full range (2 in [−1, 1] units) between a dark and a light neighbour: 3× less here.
      expect(maxStep).toBeLessThan(0.65);
      expect(Math.max(...hills)).toBeLessThanOrEqual(1);
      expect(Math.min(...hills)).toBeGreaterThanOrEqual(-1);
      // Dark data modules sit on higher ground than light ones, on average.
      const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
      const on = (dark: boolean) => [...hills.keys()].filter((i) => m.dark[i] === dark && roles[i] === QR_ROLE_CODES.data).map((i) => hills[i]!);
      expect(mean(on(true))).toBeGreaterThan(mean(on(false)));
    }
  });

  it("sinks a lavender crater bowl under each finder (lower than its lip), plus capped alignment mini craters", async () => {
    for (const { m, city } of await plans()) {
      const { moon } = city;
      const finders = moon.craters.slice(0, 3);
      expect(finders.map((c) => [Math.sign(c.x), Math.sign(c.z)])).toEqual([[-1, -1], [1, -1], [-1, 1]]);
      for (const c of finders) {
        const bowl = moonSample(moon, c.x, c.z);
        expect(bowl.crater).toBeGreaterThan(0.5);
        const lip = Math.max(...Array.from({ length: 16 }, (_, k) => moonSample(moon, c.x + Math.cos(k) * c.radius, c.z + Math.sin(k) * c.radius).height));
        expect(bowl.height).toBeLessThan(lip - CRATER_DEPTH * 0.5);
      }
      const minis = moon.craters.length - 3;
      expect(minis).toBe(Math.min(MAX_MINI_CRATERS, alignmentOrigins(qrRoleMap(m), m.size).length));
    }
  });
});

describe("the moon: landmarks and steps", () => {
  it("plants ONE Moon Tree on the summit, the '26 flag on a distant ridge, stones on the quiet rim and stars round the canopy", async () => {
    for (const url of [...URLS, LONG_JOIN]) {
      const city = planCity(cityMatrix(url), await linkDna(url));
      const { moon, tree, flag, rocks, stars } = city;
      const at = (d: { x: number; z: number }) => moonSample(moon, d.x, d.z);
      expect(Math.hypot(tree.x, tree.z)).toBeLessThanOrEqual(0.5);
      expect(at(tree).crater).toBe(0);
      expect(tree.ground).toBe(at(tree).height);
      expect(tree.lift).toBeGreaterThanOrEqual(1.6);
      expect(flag.lift).toBeGreaterThan(0.7);
      expect(Math.hypot(flag.x - tree.x, flag.z - tree.z)).toBeGreaterThanOrEqual(0.4);
      expect(flag.ground).toBe(at(flag).height);
      expect(at(flag).crater).toBe(0);
      expect(rocks.length).toBeGreaterThanOrEqual(MIN_BOULDERS);
      expect(rocks.length).toBeLessThanOrEqual(MAX_BOULDERS);
      for (const r of rocks) {
        expect(Math.hypot(r.x, r.z)).toBeGreaterThanOrEqual(0.8);
        expect(Math.hypot(r.x, r.z)).toBeLessThanOrEqual(0.92);
        expect(r.scale).toBeGreaterThan(0);
        expect(at(r).crater).toBe(0);
        expect(r.ground).toBe(at(r).height);
      }
      expect(stars.length).toBeGreaterThanOrEqual(2);
      expect(stars.length).toBeLessThanOrEqual(3);
      for (const s of stars) {
        expect(Math.hypot(s.x - tree.x, s.z - tree.z)).toBeLessThan(0.2);
        expect(s.lift).toBeGreaterThan(1);
      }
    }
  });

  it("gives physics walkable steps that follow the dome: small hops, footprints inside the rim, never taller than the dome", async () => {
    for (const url of [JOIN, LONG_JOIN]) {
      const { moon } = planCity(cityMatrix(url), await linkDna(url));
      const steps = moonSteps(moon);
      expect(steps.length).toBeGreaterThan(40);
      expect(steps.length).toBeLessThanOrEqual(STEP_GRID ** 2);
      const cell = 2 / STEP_GRID;
      const index = (v: number) => Math.round((v + 1) / cell - 0.5);
      const byCell = new Map(steps.map((s) => [`${index(s[0])},${index(s[1])}`, s[4]]));
      expect(byCell.size).toBe(steps.length);
      let maxHop = 0;
      let clipped = 0;
      for (const [x, z, hx, hz, h] of steps) {
        expect(hx).toBeLessThanOrEqual(1 / STEP_GRID + 1e-9);
        expect(hz).toBeLessThanOrEqual(1 / STEP_GRID + 1e-9);
        if (hx < 1 / STEP_GRID - 1e-9 || hz < 1 / STEP_GRID - 1e-9) clipped++;
        // The whole footprint, not just the centre, sits inside the visible disc.
        expect(Math.hypot(Math.abs(x) + hx, Math.abs(z) + hz)).toBeLessThanOrEqual(STEP_RIM + 1e-9);
        // Each column is the mean surface over its footprint, so a terrace riser under it pulls it a little off the centre.
        expect(Math.abs(h - moonSample(moon, x, z).height)).toBeLessThan(0.065);
        expect(h).toBeLessThan(MAX_RELIEF);
        for (const [dx, dz] of [[1, 0], [0, 1]]) {
          const n = byCell.get(`${index(x) + dx},${index(z) + dz}`);
          if (n !== undefined) maxHop = Math.max(maxHop, Math.abs(n - h));
        }
      }
      // The rim ring is pulled in to fit, the interior keeps full cells.
      expect(clipped).toBeGreaterThan(0);
      expect(clipped).toBeLessThan(steps.length / 2);
      // Moon radius 4.2 slab units: the biggest hop between neighbouring steps stays under ~0.55 units (the puffy shoulder is the steepest part; the summit plateau is far gentler).
      expect(maxHop * 4.2).toBeLessThan(0.55);
    }
  });

  it("is deterministic for the same join URL and grows a different moon for another room", async () => {
    const a = planCity(cityMatrix(JOIN), await linkDna(JOIN));
    expect(planCity(cityMatrix(JOIN), await linkDna(JOIN))).toEqual(a);
    const other = "http://192.168.1.20:5173/play?room=XMAS";
    const b = planCity(cityMatrix(other), await linkDna(other));
    expect(b.moon.swell).not.toEqual(a.moon.swell);
    expect(b.moon.crag).not.toEqual(a.moon.crag);
    expect(b.rocks).not.toEqual(a.rocks);
  });

  it("plans any link length (v1 → v20) without dropping a dark module", () => {
    for (const len of [10, 60, 120, 235, 400, 800]) {
      const url = `https://${"q".repeat(len)}.test/play`;
      const m = cityMatrix(url);
      const city = planCity(m, fallbackDna(url));
      const grid = coverage(city.blocks, m.size);
      for (let i = 0; i < m.size * m.size; i++) expect(grid[i]).toBe(m.dark[i] ? 1 : 0);
      expect(city.moon.craters.length).toBeLessThanOrEqual(3 + MAX_MINI_CRATERS);
      expect(Number.isFinite(city.tree.ground)).toBe(true);
    }
  });
});

describe("the morph mesh (QrSlab)", () => {
  const pose = (g: THREE.BufferGeometry, name: string) => {
    const at = g.getAttribute(name);
    return Array.from({ length: at.count }, (_, i) => [at.getX(i), at.getY(i), at.getZ(i)] as const);
  };

  it("has a fixed, small triangle cost for every link: moon + ink hull under 4.6k, the 228-character link included", async () => {
    for (const url of [JOIN, LONG_JOIN]) {
      const { moon } = planCity(cityMatrix(url), await linkDna(url));
      const main = moonMorphGeometry(moon, MOON_GRID, MOON_SEGMENTS);
      const hull = moonMorphGeometry(moon, HULL_GRID, HULL_SEGMENTS);
      expect(tris(main)).toBe(moonMorphTris(MOON_GRID, MOON_SEGMENTS));
      expect(tris(hull)).toBe(moonMorphTris(HULL_GRID, HULL_SEGMENTS));
      expect(tris(main) + tris(hull)).toBeLessThan(4_600);
    }
  });

  it("flat pose: the dome sheet exactly tiles the canonical QR face (corners, uv), the underbelly folds behind it", async () => {
    const { moon } = planCity(cityMatrix(JOIN), await linkDna(JOIN));
    const g = moonMorphGeometry(moon, MOON_GRID, MOON_SEGMENTS);
    const flat = pose(g, "position");
    const uv = g.getAttribute("uv");
    const sheet = MOON_GRID * MOON_GRID;
    const half = 7.7 / 2;
    const top = flat[0]![1];
    expect(flat[0]).toEqual([-half, top, -half].map((v) => expect.closeTo(v, 6)));
    expect(flat[sheet - 1]).toEqual([half, top, half].map((v) => expect.closeTo(v, 6)));
    expect([uv.getX(0), uv.getY(0)]).toEqual([0, 1]);
    expect([uv.getX(sheet - 1), uv.getY(sheet - 1)]).toEqual([1, 0]);
    for (let i = 0; i < sheet; i++) expect(flat[i]![1]).toBe(top);
    for (let i = sheet; i < flat.length; i++) {
      expect(flat[i]![1]).toBeLessThan(top - 0.05);
      expect(Math.max(Math.abs(flat[i]![0]), Math.abs(flat[i]![2]))).toBeLessThanOrEqual(half);
    }
  });

  it("moon pose: a round dome over a hanging underbelly, no square silhouette anywhere, the sheet's border on the rim", async () => {
    const { moon } = planCity(cityMatrix(JOIN), await linkDna(JOIN));
    const g = moonMorphGeometry(moon, MOON_GRID, MOON_SEGMENTS);
    const pts = pose(g, "aMoon");
    const normals = pose(g, "aMoonNormal");
    const r = 8.4 / 2;
    const sheet = MOON_GRID * MOON_GRID;
    const rimY = pts[0]![1];
    for (const [x, , z] of pts) expect(Math.hypot(x, z)).toBeLessThan(r * 1.11);
    for (let i = 0; i < sheet; i++) {
      const [x, y, z] = pts[i]!;
      const row = Math.floor(i / MOON_GRID);
      const col = i % MOON_GRID;
      const border = row === 0 || col === 0 || row === MOON_GRID - 1 || col === MOON_GRID - 1;
      if (border) {
        expect(Math.hypot(x, z)).toBeCloseTo(r, 6);
        expect(y).toBeCloseTo(rimY, 9);
      } else {
        expect(y).toBeGreaterThan(rimY);
        expect(normals[i]![1]).toBeGreaterThan(0.2);
      }
    }
    // The underbelly hangs ≥ 2 units under the rim and its sides face outward/down.
    const belly = pts.slice(sheet);
    expect(Math.min(...belly.map((p) => p[1]))).toBeLessThan(rimY - 2);
    for (let i = sheet; i < pts.length - 1; i++) expect(normals[i]![1]).toBeLessThan(0.5);
  });

  it("is deterministic per link", async () => {
    const { moon } = planCity(cityMatrix(JOIN), await linkDna(JOIN));
    const a = moonMorphGeometry(moon);
    const b = moonMorphGeometry(planCity(cityMatrix(JOIN), await linkDna(JOIN)).moon);
    expect(Array.from(b.getAttribute("aMoon").array)).toEqual(Array.from(a.getAttribute("aMoon").array));
  });

  it("the D-28 Moon medallion card is cheap and flat, a little bigger than the old 8.4 card", () => {
    const card = cardGeometry();
    expect(tris(card)).toBeLessThan(800);
    const pos = card.getAttribute("position");
    let max = 0;
    for (let i = 0; i < pos.count; i++) {
      expect(Math.abs(pos.getY(i))).toBeLessThan(0.02);
      max = Math.max(max, Math.abs(pos.getX(i)), Math.abs(pos.getZ(i)));
    }
    // The squircle's axis extent plus its ink outline and the twilight shadow's offset.
    expect(max).toBeGreaterThan(4.85);
    expect(max).toBeLessThan(5.3);
  });

  it("the moon diorama (tree + flag + rocks, one mesh + ink hull) plus the stars stays cheap", async () => {
    for (const url of [JOIN, LONG_JOIN]) {
      const city = planCity(cityMatrix(url), await linkDna(url));
      const stars = city.stars.length * 2 * 76;
      expect(tris(moonDioramaGeometry(city)) * 2 + stars).toBeLessThan(2_700);
    }
    expect(tris(moonTreeGeometry())).toBeLessThan(600);
    expect(tris(moonFlagGeometry())).toBeLessThan(150);
  });
});

describe("snap morph curves", () => {
  it("unfolds rim-first: every point starts on the moon and ends flat, the dome centre last", () => {
    for (let d = 0; d <= 1; d += 0.125) {
      expect(unfoldAt(0, d)).toBe(0);
      expect(unfoldAt(1, d)).toBeCloseTo(1, 12);
    }
    for (let t = 0.05; t < 1; t += 0.05) expect(unfoldAt(t, 0)).toBeGreaterThanOrEqual(unfoldAt(t, 1));
    expect(unfoldAt(0.45, 0) - unfoldAt(0.45, 1)).toBeGreaterThan(0.4);
    expect(UNFOLD_STAGGER).toBeGreaterThan(0);
  });

  it("shows ZERO card at t = 0, scales it in behind the moon, and pops the decor away in the first 55%", () => {
    for (let t = 0; t <= 0.35; t += 0.05) expect(cardScale(t)).toBe(0);
    expect(cardScale(0.8)).toBe(1);
    expect(cardScale(1)).toBe(1);
    expect(decorScale(0)).toBe(1);
    expect(decorScale(0.55)).toBe(0);
  });
});

describe("snap timing", () => {
  it("is a snappy 0.45s morph that swaps to the square code only once the moon is ≥ 95% unfolded and the card is in", () => {
    expect(SNAP_SECONDS).toBe(0.45);
    expect(FACE_SWAP_AT).toBeLessThan(1);
    expect(unfoldAt(FACE_SWAP_AT, 1)).toBeGreaterThan(0.95);
    expect(unfoldAt(FACE_SWAP_AT, 1)).toBe(1);
    expect(cardScale(FACE_SWAP_AT)).toBe(1);
    expect(decorScale(FACE_SWAP_AT)).toBe(0);
  });
});
it("lands every observatory roof on its exact quiet-zone-offset rectangle", async () => {
  for (const url of [LONG_JOIN, JOIN]) {
    const city = planCity(cityMatrix(url), await linkDna(url));
    const geometry = moduleGeometry(city);
    const p = geometry.getAttribute("position");
    const unit = QR_SHEET / city.moon.sheet;
    let i = 0;
    for (const b of city.blocks) {
      for (const [x, z] of [[0, 0], [0, 1], [1, 1], [0, 0], [1, 1], [1, 0]] as const) {
        expect(p.getX(i)).toBeCloseTo((b.col + x * b.cols - city.size / 2) * unit, 5);
        expect(p.getZ(i)).toBeCloseTo((b.row + z * b.rows - city.size / 2) * unit, 5);
        expect(p.getY(i++)).toBeCloseTo(0.456, 5);
      }
    }
    for (const name of ["aMoon", "aMoonNormal", "aTone", "aDelay"]) {
      const attr = geometry.getAttribute(name);
      expect(attr.count).toBe(p.count);
      expect(attr.array.every(Number.isFinite)).toBe(true);
    }
    geometry.dispose();
  }
});

it("seats both landmarks on real terraces and clears every module from the rim stones", async () => {
  for (const url of [...URLS, LONG_JOIN]) {
    const city = planCity(cityMatrix(url), await linkDna(url));
    const geometry = moduleGeometry(city);
    const p = geometry.getAttribute("aMoon");
    const seats = [city.tree, city.flag];
    const supported = new Set<typeof city.tree>();
    let clearance = Infinity;
    for (let i = 0; i < p.count; i += 3) {
      const xs = [i, i + 1, i + 2].map(k => p.getX(k));
      const zs = [i, i + 1, i + 2].map(k => p.getZ(k));
      for (const rock of city.rocks) {
        const x = rock.x * MOON_RADIUS, z = rock.z * MOON_RADIUS;
        const dx = Math.max(0, Math.min(...xs) - x, x - Math.max(...xs));
        const dz = Math.max(0, Math.min(...zs) - z, z - Math.max(...zs));
        clearance = Math.min(clearance, Math.hypot(dx, dz) - 0.57 * rock.scale);
      }
      for (const seat of seats) {
        if (Math.abs(p.getY(i) - (0.4 + seat.ground * MOON_RADIUS + seat.lift)) < 1e-5 &&
          Math.min(...xs) <= seat.x * MOON_RADIUS && Math.max(...xs) >= seat.x * MOON_RADIUS &&
          Math.min(...zs) <= seat.z * MOON_RADIUS && Math.max(...zs) >= seat.z * MOON_RADIUS) supported.add(seat);
      }
    }
    expect(supported.size).toBe(2);
    expect(clearance).toBeGreaterThan(0);
    geometry.dispose();
  }
});

it("steps down from the summit to the rim and crowns three jewel cores with gold", async () => {
  for (const url of [JOIN, LONG_JOIN]) {
    const city = planCity(cityMatrix(url), await linkDna(url));
    const profile = city.blocks.filter(b => b.kind !== "finder").map(b => moduleTerrace(city.moon, b));
    for (const [lo, hi, min, max] of [[0, 0.12, 1.6, 2.3], [0.44, 0.48, 0.7, 1.3], [0.79, 1, 0.15, 0.35]] as const) {
      const lifts = profile.filter(t => t.rho >= lo && t.rho <= hi).map(t => t.lift);
      expect(lifts.length).toBeGreaterThan(0);
      expect(Math.min(...lifts)).toBeGreaterThanOrEqual(min);
      expect(Math.max(...lifts)).toBeLessThanOrEqual(max);
    }
    const geometry = moduleGeometry(city);
    const tone = geometry.getAttribute("aTone");
    const gold = new THREE.Color("#FFD56D");
    let goldVertices = 0;
    for (let i = 0; i < tone.count; i++) {
      if (Math.abs(tone.getX(i) - gold.r) + Math.abs(tone.getY(i) - gold.g) + Math.abs(tone.getZ(i) - gold.b) < 1e-5) goldVertices++;
    }
    expect(goldVertices).toBe(3 * 4 * 3);
    geometry.dispose();
  }
});
