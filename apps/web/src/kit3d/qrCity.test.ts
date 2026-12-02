import { describe, expect, it } from "vitest";
import jsQR from "jsqr";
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
  MAX_TOWERS,
  normalizeJoinUrl,
  planCity,
  planTowers,
  qrRoleMap,
  SNAP_SECONDS,
  towerScale,
} from "./qrCity";

const JOIN = "http://192.168.1.20:5173/play?room=RR26";
const BUILDABLE = new Set<number>([QR_ROLE_CODES.data, QR_ROLE_CODES.remainder]);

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

  it("keeps downtown in the upper-right quarter and the rhythm in a tasteful range", async () => {
    for (const url of [JOIN, "http://10.0.0.5:3001/play", "http://party.local/play"]) {
      const dna = await linkDna(url);
      expect(dna.downtown[0]).toBeGreaterThanOrEqual(0.34);
      expect(dna.downtown[0]).toBeLessThanOrEqual(0.46);
      expect(dna.downtown[1]).toBeGreaterThanOrEqual(0.74);
      expect(dna.downtown[1]).toBeLessThanOrEqual(0.84);
      expect(dna.cream).toBeGreaterThanOrEqual(0.35);
      expect(dna.cream).toBeLessThanOrEqual(0.65);
    }
  });

  it("falls back to a deterministic FNV seed where WebCrypto is unavailable", () => {
    expect(fallbackDna(JOIN)).toEqual(fallbackDna(JOIN));
    expect(fallbackDna(JOIN).salt).not.toBe(fallbackDna("http://10.0.0.5:3001/play").salt);
  });
});

describe("planCity", () => {
  it("raises a tidy downtown only on data modules: never finders, alignment, timing or format", async () => {
    const m = cityMatrix(JOIN);
    const roles = qrRoleMap(m);
    const city = planCity(m, await linkDna(JOIN));
    expect(city.towers.length).toBeGreaterThan(4);
    for (const t of city.towers) {
      for (let r = t.row; r < t.row + t.span; r++) {
        for (let c = t.col; c < t.col + t.span; c++) {
          expect(r).toBeLessThan(m.size);
          expect(c).toBeLessThan(m.size);
          expect(BUILDABLE.has(roles[r * m.size + c]!)).toBe(true);
        }
      }
      expect(t.height).toBeGreaterThanOrEqual(2);
    }
  });

  it("clusters right of centre in the upper half (the reference's skyline corner)", async () => {
    for (const url of [JOIN, "http://10.0.0.5:3001/play", "http://192.168.0.7:3001/play"]) {
      const m = cityMatrix(url);
      const { towers } = planCity(m, await linkDna(url));
      const meanCol = towers.reduce((s, t) => s + t.col, 0) / towers.length / m.size;
      const meanRow = towers.reduce((s, t) => s + t.row, 0) / towers.length / m.size;
      expect(meanCol).toBeGreaterThan(0.6);
      expect(meanRow).toBeLessThan(0.55);
    }
  });

  it("is deterministic for the same join URL and grows a different world for another room", async () => {
    const a = planCity(cityMatrix(JOIN), await linkDna(JOIN));
    expect(planCity(cityMatrix(JOIN), await linkDna(JOIN))).toEqual(a);
    const other = "http://192.168.1.20:5173/play?room=XMAS";
    const b = planCity(cityMatrix(other), await linkDna(other));
    expect(b.towers).not.toEqual(a.towers);
  });

  it("scatters 3–5 pines, 2–3 dice and 2–3 stars in the margins, clear of the code", async () => {
    for (const url of [JOIN, "http://10.0.0.5:3001/play", "http://party.local/play", "http://192.168.0.7:3001/play"]) {
      const m = cityMatrix(url);
      const city = planCity(m, await linkDna(url));
      expect(city.pines.length).toBeGreaterThanOrEqual(3);
      expect(city.pines.length).toBeLessThanOrEqual(5);
      expect(city.dice.length).toBeGreaterThanOrEqual(2);
      expect(city.dice.length).toBeLessThanOrEqual(3);
      expect(city.stars.length).toBeGreaterThanOrEqual(2);
      expect(city.stars.length).toBeLessThanOrEqual(3);
      // Every decor piece sits in the margin (above the top row or right of the last column).
      for (const d of [...city.pines, ...city.dice, ...city.stars]) expect(d.row < 0 || d.col > m.size).toBe(true);
    }
  });

  it("caps a 235-character hostname's skyline at MAX_TOWERS, keeping the tallest downtown towers", async () => {
    const longUrl = `https://${"a".repeat(235)}/play?room=RR26`;
    const big = cityMatrix(longUrl);
    expect(big.size).toBeGreaterThan(cityMatrix(JOIN).size);
    const dna = await linkDna(longUrl);
    const roles = qrRoleMap(big);
    const towers = planTowers(big, roles, dna);
    expect(towers).toHaveLength(MAX_TOWERS);
    // 60 triangles per tower (4 stacked boxes + an ink hull box): the skyline stays a small slice of 25k.
    expect(towers.length * 60).toBeLessThan(2_000);
    expect(planTowers(cityMatrix(longUrl), roles, await linkDna(longUrl))).toEqual(towers);
    const uncapped = planTowers(big, roles, dna, Number.POSITIVE_INFINITY);
    const dropped = uncapped.filter((t) => !towers.some((k) => k.row === t.row && k.col === t.col));
    expect(dropped.length).toBeGreaterThan(0);
    const shortestKept = Math.min(...towers.map((t) => t.height));
    for (const t of dropped) expect(t.height).toBeLessThanOrEqual(shortestKept);
    // Row-major order is preserved (stable instance indices for colours).
    const order = towers.map((t) => t.row * big.size + t.col);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("mixes warm cream skyscrapers in with the ink ones", async () => {
    const { towers } = planCity(cityMatrix(JOIN), await linkDna(JOIN));
    const cream = towers.filter((t) => t.cream).length;
    expect(cream).toBeGreaterThan(0);
    expect(cream).toBeLessThan(towers.length);
  });
});

describe("snap morph curves", () => {
  it("retracts towers fully before the slab lands and pops decor first", () => {
    expect(towerScale(0)).toBe(1);
    expect(towerScale(0.75)).toBe(0);
    expect(towerScale(1)).toBe(0);
    expect(decorScale(0)).toBe(1);
    expect(decorScale(0.55)).toBe(0);
    expect(decorScale(0.3)).toBeLessThan(towerScale(0.3));
  });
});

describe("snap timing", () => {
  it("is a snappy 0.45s morph that swaps to the square code only after the skyline is flush", () => {
    expect(SNAP_SECONDS).toBe(0.45);
    expect(towerScale(FACE_SWAP_AT)).toBe(0);
    expect(decorScale(FACE_SWAP_AT)).toBe(0);
    expect(FACE_SWAP_AT).toBeLessThan(1);
  });
});
