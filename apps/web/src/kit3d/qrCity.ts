/**
 * Pure planning for the QR slab's little world, built on `@every-qrcode/core` (MIT, AlbertAZ1992/every-qrcode):
 *
 * - **URL normalization** (`parseLink`): the join URL is canonicalized once, so the TV slab encodes exactly
 *   the link a phone opens.
 * - **QR Role Map** (`createQRRoleMap`): every module is tagged finder / separator / timing / alignment /
 *   format / version / data. Only data modules may grow buildings, so finder, alignment and timing patterns
 *   (and the quiet zone around the code) stay crisp and scannable.
 * - **Link DNA** (`createDNAContext`): SHA-256 seed channels of the link. They place downtown, set the
 *   cream/ink building rhythm and tower heights, and scatter the pines, dice and stars. Each join URL grows
 *   its own deterministic mini-world.
 *
 * Plus the snap morph curves. `MAX_TOWERS` caps the skyline whatever the URL length.
 */
import { createDNAContext, createQRRoleMap, digestToHex, parseLink, QR_ROLE_CODES, type RandomStream } from "@every-qrcode/core";
import { clamp01, easeInOutCubic, hash01, isFinderModule, qrMatrix, type QrMatrix } from "../lib/lobbyMath";

// ---------------------------------------------------------------------------
// URL normalization
// ---------------------------------------------------------------------------

/**
 * The canonical form of a join URL (default port dropped, host lower-cased, path normalized), as the
 * every-qrcode identity protocol defines it. A string the protocol rejects is encoded as given.
 */
export function normalizeJoinUrl(url: string): string {
  try {
    return parseLink(url).payloadUrl;
  } catch {
    return url;
  }
}

/** The QR module matrix of the normalized join URL (what the slab paints and a phone scans). */
export const cityMatrix = (url: string): QrMatrix => qrMatrix(normalizeJoinUrl(url));

// ---------------------------------------------------------------------------
// QR Role Map
// ---------------------------------------------------------------------------

export type QrRole = keyof typeof QR_ROLE_CODES;

/**
 * Alignment-pattern centre coordinates (rows = cols) for QR `version`, per ISO/IEC 18004 Annex E: `[6, …,
 * size − 7]`, evenly stepped from the far edge. Version 1 has none.
 */
export function alignmentCenters(version: number): number[] {
  if (version < 2) return [];
  const size = version * 4 + 17;
  const count = Math.floor(version / 7) + 2;
  const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
  const out = [6];
  for (let pos = size - 7; out.length < count; pos -= step) out.splice(1, 0, pos);
  return out;
}

/**
 * Per-module role codes (row-major, `QR_ROLE_CODES`). Versions 1–6 (every realistic LAN join URL) come
 * straight from every-qrcode's `createQRRoleMap`. Longer links need bigger symbols than its profile covers,
 * so there the function-pattern modules the encoder reserved are classified by position instead. Alignment
 * squares are marked first: from version 7 some sit on row/column 6, and the timing rule must not split them.
 */
export function qrRoleMap(m: QrMatrix): Uint8Array {
  const version = (m.size - 17) / 4;
  if (Number.isInteger(version) && version >= 1 && version <= 6) return createQRRoleMap(version);
  const n = m.size;
  const roles = new Uint8Array(n * n);
  const centers = Number.isInteger(version) ? alignmentCenters(version) : [];
  const last = centers.length - 1;
  for (const [ai, r0] of centers.entries()) {
    for (const [aj, c0] of centers.entries()) {
      // The three corners that would overlap a finder square carry no alignment pattern.
      if ((ai === 0 && aj === 0) || (ai === 0 && aj === last) || (ai === last && aj === 0)) continue;
      for (let r = r0 - 2; r <= r0 + 2; r++) for (let c = c0 - 2; c <= c0 + 2; c++) roles[r * n + c] = QR_ROLE_CODES.alignment;
    }
  }
  const corner = (r: number, c: number) => (r < 9 && c < 9) || (r < 9 && c >= n - 8) || (r >= n - 8 && c < 9);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      if (!m.reserved[i] || roles[i] === QR_ROLE_CODES.alignment) continue;
      let role: QrRole;
      if (isFinderModule(n, r, c)) role = "finder";
      else if (r === n - 8 && c === 8) role = "fixed-dark";
      else if (corner(r, c)) role = r === 8 || c === 8 ? "format" : r === 6 || c === 6 ? "timing" : "separator";
      else if ((r < 6 && c >= n - 11) || (c < 6 && r >= n - 11)) role = "version";
      // Rows/columns 6 between the finders; alignment squares are already claimed above.
      else role = "timing";
      roles[i] = QR_ROLE_CODES[role];
    }
  }
  return roles;
}

/** Top-left module (row, col) of every 5×5 alignment square in a role map: where the slab paints its rings. */
export function alignmentOrigins(roles: Uint8Array, n: number): Array<readonly [number, number]> {
  const isAlign = (r: number, c: number) => r >= 0 && c >= 0 && r < n && c < n && roles[r * n + c] === QR_ROLE_CODES.alignment;
  const out: Array<readonly [number, number]> = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (isAlign(r, c) && !isAlign(r - 1, c) && !isAlign(r, c - 1)) out.push([r, c]);
  }
  return out;
}

/** Modules a building may stand on: data (and the remainder bits padding them out). */
const BUILDABLE = new Set<number>([QR_ROLE_CODES.data, QR_ROLE_CODES.remainder]);

// ---------------------------------------------------------------------------
// Link DNA
// ---------------------------------------------------------------------------

/** How many decor draws the planner may make (pines, dice, stars). */
const DECOR_DRAWS = 40;

export interface CityDna {
  /** Hex prefix of the link's page digest (stable id for this link's world). */
  id: string;
  /** Downtown centre as a fraction of the module grid (row, col): always in the upper-right quarter. */
  downtown: readonly [number, number];
  /** Skyline height multiplier. */
  height: number;
  /** Share of cream (vs ink) skyscrapers. */
  cream: number;
  /** Salt for the per-block tower lottery. */
  salt: number;
  /** Uniform draws in [0, 1) for decor placement. */
  decor: readonly number[];
}

const draws = (stream: RandomStream, n: number) => Array.from({ length: n }, () => stream.next());

/** The join URL's Link DNA, distilled into the numbers the city planner needs. Deterministic per URL. */
export async function linkDna(url: string): Promise<CityDna> {
  const link = parseLink(normalizeJoinUrl(url), { identityScope: "url" });
  const dna = await createDNAContext(link);
  const [shape, decor] = await Promise.all([dna.channel("page", "qr-city/shape"), dna.channel("page", "qr-city/decor")]);
  const [dr = 0, dc = 0, h = 0, cream = 0] = draws(shape, 4);
  return {
    id: digestToHex(dna.pageDigest).slice(0, 12),
    downtown: [0.34 + dr * 0.12, 0.74 + dc * 0.1],
    height: 0.85 + h * 0.3,
    cream: 0.35 + cream * 0.3,
    salt: shape.nextUint32(),
    decor: draws(decor, DECOR_DRAWS),
  };
}

/** sfc32 stream from a 32-bit seed (same generator family Link DNA uses). */
function localStream(seed: number): RandomStream {
  let a = seed >>> 0;
  let b = 0x9e3779b9;
  let c = 0x243f6a88;
  let d = 1;
  const nextUint32 = () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return t >>> 0;
  };
  return { nextUint32, next: () => nextUint32() / 4294967296 };
}

/**
 * Link DNA needs WebCrypto, which browsers only expose in secure contexts. A TV browser opened on a plain
 * `http://<lan-ip>` page gets this stand-in instead: same shape, seeded from an FNV-1a hash of the
 * normalized URL, so the world is still deterministic per link on that screen.
 */
export function fallbackDna(url: string): CityDna {
  const text = normalizeJoinUrl(url);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  const stream = localStream(h);
  for (let i = 0; i < 8; i++) stream.nextUint32();
  const [dr = 0, dc = 0, height = 0, cream = 0] = draws(stream, 4);
  return {
    id: `fnv-${(h >>> 0).toString(16)}`,
    downtown: [0.34 + dr * 0.12, 0.74 + dc * 0.1],
    height: 0.85 + height * 0.3,
    cream: 0.35 + cream * 0.3,
    salt: stream.nextUint32(),
    decor: draws(stream, DECOR_DRAWS),
  };
}

const dnaCache = new Map<string, Promise<CityDna>>();

/** `linkDna`, memoized per URL (the slab art and its physics colliders share one plan). */
export function cachedLinkDna(url: string): Promise<CityDna> {
  let p = dnaCache.get(url);
  if (!p) {
    p = linkDna(url).catch(() => fallbackDna(url));
    dnaCache.set(url, p);
  }
  return p;
}

// ---------------------------------------------------------------------------
// City plan
// ---------------------------------------------------------------------------

export interface Tower {
  /** Top-left module of the building's footprint. */
  row: number;
  col: number;
  /** Footprint in modules (square). */
  span: number;
  /** Height in module units. */
  height: number;
  /** Cream body with ink windows (true) or ink body with cream windows. */
  cream: boolean;
}

/** A decor piece in module coordinates (row/col may sit in the margin); `lift` is height above the face. */
export interface Decor {
  row: number;
  col: number;
  lift: number;
  scale: number;
  spin: number;
}

export interface QrCity {
  /** Modules per side of the code the city stands on. */
  size: number;
  dna: CityDna;
  towers: Tower[];
  pines: Decor[];
  dice: Decor[];
  stars: Decor[];
}

/**
 * Skyline cap. Long join URLs mean denser QR versions and more candidate blocks; uncapped, the decorative
 * towers (60 triangles each: four stacked boxes plus an ink hull) push `/tv` over its 25k-triangle budget.
 */
export const MAX_TOWERS = 24;

/** `maxTowers` defaults to the budget cap; tests pass Infinity to inspect the uncapped plan. */
export function planTowers(m: QrMatrix, roles: Uint8Array, dna: CityDna, maxTowers: number = MAX_TOWERS): Tower[] {
  const n = m.size;
  const out: Tower[] = [];
  const S = 2;
  const [downRow, downCol] = dna.downtown;
  // One chunky building per 2×2 block of data modules that is mostly ink, densest around downtown.
  for (let row = 0; row + S <= n; row += S) {
    for (let col = 0; col + S <= n; col += S) {
      let dark = 0;
      let blocked = false;
      for (let r = row; r < row + S; r++) {
        for (let c = col; c < col + S; c++) {
          if (!BUILDABLE.has(roles[r * n + c]!)) blocked = true;
          if (m.dark[r * n + c]) dark++;
        }
      }
      if (blocked || dark < 2) continue;
      const dr = (row + 1) / n - downRow;
      const dc = (col + 1) / n - downCol;
      const dist = Math.sqrt(dr * dr * 1.3 + dc * dc * 2.2);
      if (dist > 0.34) continue;
      const density = 1 - dist / 0.34;
      const seed = hash01(row + 3 + (dna.salt & 0xffff), col + 11 + (dna.salt >>> 16));
      if (seed > 0.35 + density * 0.7) continue;
      const height = (2 + density * 14 * (0.4 + seed * 0.75)) * dna.height;
      const cream = hash01(col + 5 + (dna.salt >>> 20), row + 2 + (dna.salt & 0xfff)) < dna.cream;
      out.push({ row, col, span: S, height: Math.max(2, Math.round(height)), cream });
    }
  }
  if (out.length <= maxTowers) return out;
  // Keep the tallest (the downtown core), tie-broken by grid position, then restore row-major order.
  const keep = new Set(
    [...out]
      .sort((a, b) => b.height - a.height || a.row - b.row || a.col - b.col)
      .slice(0, maxTowers),
  );
  return out.filter((t) => keep.has(t));
}

/** Margin spots (row, col as fractions of n, plus fixed module offsets) where decor may land. */
const PINE_SPOTS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, -2.4, 0.5, 0],
  [0, -2.2, 1, -3.2],
  [0, -2.3, 0.68, 0],
  [0.42, 0, 1, 1.6],
  [0.56, 0, 1, 1.8],
  [0.7, 0, 1, 1.7],
  [0.3, 0, 1, 1.7],
];
const DIE_SPOTS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, -1.9, 0.3, 0],
  [0, -1.6, 0.14, 0],
  [0.14, 0, 1, 1.6],
  [0, -1.7, 0.4, 0],
  [0.84, 0, 1, 1.5],
];

/** Picks `count` distinct spots from `spots` with the decor stream starting at draw `at`. */
function pick(spots: ReadonlyArray<readonly [number, number, number, number]>, count: number, d: readonly number[], at: number): number[] {
  const order = spots.map((_, i) => i).sort((a, b) => d[(at + a) % d.length]! - d[(at + b) % d.length]!);
  return order.slice(0, count);
}

/** The whole little world for one link: towers plus DNA-scattered pines, dice and floating stars. */
export function planCity(m: QrMatrix, dna: CityDna, maxTowers: number = MAX_TOWERS): QrCity {
  const n = m.size;
  const roles = qrRoleMap(m);
  const d = dna.decor;
  const spot = ([fr, dr, fc, dc]: readonly [number, number, number, number]) => [fr * n + dr, fc * n + dc] as const;
  const pines = pick(PINE_SPOTS, 3 + Math.floor(d[0]! * 3), d, 1).map((i, k) => {
    const [row, col] = spot(PINE_SPOTS[i]!);
    return { row, col, lift: 0, scale: 1.1 + d[10 + k]! * 0.35, spin: d[15 + k]! * Math.PI };
  });
  const dice = pick(DIE_SPOTS, 2 + Math.floor(d[20]! * 2), d, 21).map((i, k) => {
    const [row, col] = spot(DIE_SPOTS[i]!);
    const scale = 0.52 + d[26 + k]! * 0.16;
    return { row, col, lift: scale / 2, scale, spin: (d[29 + k]! - 0.5) * 1.2 };
  });
  // Stars hover in the margins beside downtown (top edge, then right edge), never over a finder square.
  const stars = Array.from({ length: 2 + Math.floor(d[32]! * 2) }, (_, k) => {
    const a = d[33 + k]!;
    const top = k % 2 === 0;
    const row = top ? -1.5 : n * (0.14 + a * 0.18);
    const col = top ? n * (0.55 + a * 0.15) : n + 2.3;
    return { row, col, lift: 1.5 + d[36 + k]! * 1.0, scale: 0.6 + d[(37 + k) % d.length]! * 0.4, spin: 0 };
  });
  return { size: n, dna, towers: planTowers(m, roles, dna, maxTowers), pines, dice, stars };
}

// ---------------------------------------------------------------------------
// Snap morph
// ---------------------------------------------------------------------------

/** Morph seconds for the Snap QR Flat toggle. */
export const SNAP_SECONDS = 0.45;

export function slabEase(t: number): number {
  return easeInOutCubic(t);
}

/** Morph progress at which the comic face swaps to the canonical square code (slab is ~square to camera). */
export const FACE_SWAP_AT = 0.84;

/** Towers are fully retracted by 75% of the morph. */
export function towerScale(t: number): number {
  return 1 - easeInOutCubic(clamp01(t / 0.75));
}

/** Trees, dice and stars pop away in the first 55%. */
export function decorScale(t: number): number {
  return 1 - easeInOutCubic(clamp01(t / 0.55));
}
