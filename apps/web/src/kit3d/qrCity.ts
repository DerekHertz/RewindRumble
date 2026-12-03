/**
 * Pure planning for the QR slab's miniature moon, built on `@every-qrcode/core` (MIT, AlbertAZ1992/every-qrcode):
 *
 * - **URL normalization** (`parseLink`): the join URL is canonicalized once, so the TV slab encodes exactly
 *   the link a phone opens.
 * - **QR Role Map** (`createQRRoleMap`): every module is tagged finder / separator / timing / alignment /
 *   format / version / data. The moon IS the code: every dark module rises as ink, light modules stay bare
 *   moon-cream, so the slab reads as the real QR from any angle.
 * - **Terrain field** (every-qrcode's Terrain idea, `terrainField`): the density of dark data modules, smoothed
 *   over a few box blurs and attenuated toward the quiet zone and finder corners, is quantized into four bands:
 *   flat crisp ink tiles where the code is sparse or near the edge, stepped lunar terraces where it is dense.
 *   Finders become crater rims around a raised 3×3 central peak (still 1:1:3:1:1 from above); alignment
 *   squares become mini craters.
 * - **Link DNA** (`createDNAContext`): SHA-256 seed channels of the link. They swell the terrain toward the
 *   link's summit, set the terrace height and place the Moon Tree, the '26 flag, rocks and stars.
 *
 * Plus the snap morph curves. Every dark module is extruded whatever the URL length: a code that fits
 * `MAX_BOX_BLOCKS` merged rectangles draws them as boxes; a longer one switches to a layered relief whose
 * triangle cost does not grow with the code (`extrusionOf`).
 */
import { createDNAContext, createQRRoleMap, digestToHex, parseLink, QR_ROLE_CODES, type RandomStream } from "@every-qrcode/core";
import { clamp01, easeInOutCubic, isFinderModule, qrMatrix, type QrMatrix } from "../lib/lobbyMath";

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

/** How many decor draws the planner may make (tree, rocks, stars). */
const DECOR_DRAWS = 40;

export interface CityDna {
  /** Hex prefix of the link's page digest (stable id for this link's world). */
  id: string;
  /** The terrain's DNA summit as a fraction of the module grid (row, col): always in the upper-right quarter. */
  downtown: readonly [number, number];
  /** Terrace height multiplier. */
  height: number;
  /** Spare 32-bit seed of the link (kept stable for callers). */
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
  const [dr = 0, dc = 0, h = 0] = draws(shape, 4);
  return {
    id: digestToHex(dna.pageDigest).slice(0, 12),
    downtown: [0.34 + dr * 0.12, 0.74 + dc * 0.1],
    height: 0.85 + h * 0.3,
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
  const [dr = 0, dc = 0, height = 0] = draws(stream, 4);
  return {
    id: `fnv-${(h >>> 0).toString(16)}`,
    downtown: [0.34 + dr * 0.12, 0.74 + dc * 0.1],
    height: 0.85 + height * 0.3,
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
// Moon terrain plan
// ---------------------------------------------------------------------------

/** Which part of the code a block extrudes: it sets the block's relief. */
export type BlockKind = "data" | "finder" | "alignment" | "timing";

/** One extruded ink block: a rectangle of dark modules of one role and one height, `height` modules tall. */
export interface Block {
  /** Top-left module of the rectangle. */
  row: number;
  col: number;
  rows: number;
  cols: number;
  /** Height in module units. */
  height: number;
  kind: BlockKind;
}

/**
 * A diorama piece in module coordinates (row/col may sit in the margin). It stands on `ground` (module units:
 * the terrace under it, 0 on the bare slab) and floats `lift` world units above that.
 */
export interface Decor {
  row: number;
  col: number;
  ground: number;
  lift: number;
  scale: number;
  spin: number;
}

export interface QrCity {
  /** Modules per side of the code the moon stands on. */
  size: number;
  dna: CityDna;
  /** Every dark module of the code, extruded (greedy-merged rectangles that cover each dark module once). */
  blocks: Block[];
  /** How the blocks are drawn (`extrusionOf`). */
  extrusion: Extrusion;
  /** The hero golden Moon Tree, on the tallest terrace summit. */
  tree: Decor;
  /** The little '26 moon flag, on a secondary ridge away from the tree. */
  flag: Decor;
  /** Moon rocks and tiny craters along the far margins. */
  rocks: Decor[];
  /** Gold stars floating around the Moon Tree's canopy. */
  stars: Decor[];
}

/**
 * Triangles per box block: only the faces the TV camera can ever see (top, the lit −X side and the shade +Z
 * side). The other three face away from the camera in the chaos pose and all through the snap, so the GPU
 * would cull them anyway (`qrSlab` tests prove it).
 */
export const BOX_TRIS = 6;

/**
 * Most merged rectangles drawn as boxes (`MAX_BOX_BLOCKS × BOX_TRIS` = 2,400 triangles). Realistic LAN join
 * URLs need ~100–200. A longer link would blow the /tv 25k triangle budget as boxes (a 228-character URL is a
 * 61×61 code with ~1,800 dark modules and needs ~650 rectangles even fully merged), so it switches to layers.
 */
export const MAX_BOX_BLOCKS = 400;

/**
 * Shells in the layered relief: the whole code's extrusion as `RELIEF_LAYERS` stacked quads (2 triangles
 * each, one draw call) that each keep only the modules at least that tall, so a 40-version code costs the
 * same as a 1-version one.
 */
export const RELIEF_LAYERS = 32;

/** Most block colliders on the slab's kinematic body. Physics only needs the big shapes, not every module. */
export const MAX_COLLIDERS = 320;

/** `boxes`: one instanced 6-triangle box per merged block. `layers`: the constant-cost layered relief. */
export type Extrusion = "boxes" | "layers";

export function extrusionOf(blocks: readonly Block[], maxBoxes: number = MAX_BOX_BLOCKS): Extrusion {
  return blocks.length <= maxBoxes ? "boxes" : "layers";
}

/** Triangles the extruded blocks submit per frame. */
export function extrusionTris(city: Pick<QrCity, "blocks" | "extrusion">): number {
  return city.extrusion === "boxes" ? city.blocks.length * BOX_TRIS : RELIEF_LAYERS * 2;
}

/** Finder crater (module units): raised dark rim and the taller 3×3 central peak in the cream basin. */
export const RING_HEIGHT = 0.9;
export const PEAK_HEIGHT = 1.4;
/** Alignment mini craters: a lower rim and a single-module peak. */
export const ALIGN_RIM_HEIGHT = 0.6;
export const ALIGN_PEAK_HEIGHT = 1.0;
/** Timing, format and version bits: crisp flat ink. */
export const TIMING_HEIGHT = 0.25;

/**
 * Lunar terrace bands for data modules (module units, before the link's DNA height): band 0 is a crisp flat
 * ink tile, bands 1–3 the stepped hills and mesas. Each step is a hop a chibi can make.
 */
export const TERRACE_HEIGHTS = [0.25, 0.9, 1.6, 2.4] as const;
/** Share of the dark data modules in each band, lowest first (the field's quantiles). */
const BAND_SHARES = [0.36, 0.3, 0.2, 0.14] as const;
/** Box-blur passes that turn the dark-module density into rolling terrain. */
export const SMOOTH_PASSES = 3;

const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** One 3×3 box-blur pass; outside the code counts as light (the quiet zone). */
function blur(src: Float32Array, n: number): Float32Array {
  const out = new Float32Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let s = 0;
      for (let dr = -1; dr <= 1; dr++) {
        const rr = r + dr;
        if (rr < 0 || rr >= n) continue;
        for (let dc = -1; dc <= 1; dc++) {
          const cc = c + dc;
          if (cc >= 0 && cc < n) s += src[rr * n + cc]!;
        }
      }
      out[r * n + c] = s / 9;
    }
  }
  return out;
}

/**
 * The lunar height field (every-qrcode's Terrain idea): the density of dark data modules, smoothed over
 * `SMOOTH_PASSES` box blurs, attenuated toward the quiet zone and the three finder corners, with a gentle
 * Link-DNA swell toward the link's summit. Normalized to [0, 1] on the dark data modules; 0 everywhere else.
 * It never changes which modules are dark: it only decides how tall each dark module stands.
 */
export function terrainField(m: QrMatrix, roles: Uint8Array, dna: CityDna): Float32Array {
  const n = m.size;
  const ink = (i: number) => m.dark[i] === true && BUILDABLE.has(roles[i]!);
  let f: Float32Array = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) f[i] = ink(i) ? 1 : 0;
  for (let p = 0; p < SMOOTH_PASSES; p++) f = blur(f, n);
  const [sr, sc] = dna.downtown;
  let max = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      if (!ink(i)) {
        f[i] = 0;
        continue;
      }
      const edge = Math.min(r, c, n - 1 - r, n - 1 - c);
      // Chebyshev distance to the nearest finder corner (its 8×8 square with the separator).
      const finder = Math.min(Math.max(r - 7, c - 7), Math.max(r - 7, n - 8 - c), Math.max(n - 8 - r, c - 7));
      const dr = r / n - sr;
      const dc = c / n - sc;
      const swell = 0.8 + 0.35 * Math.exp(-(dr * dr + dc * dc) / 0.08);
      f[i] = f[i]! * (0.15 + 0.85 * smoothstep(0, 6, edge)) * (0.2 + 0.8 * smoothstep(0, 5, finder)) * swell;
      max = Math.max(max, f[i]!);
    }
  }
  if (max > 0) for (let i = 0; i < f.length; i++) f[i] = f[i]! / max;
  return f;
}

/**
 * Terrace band (0–3) of every dark data module, by the field's quantiles (`BAND_SHARES`); −1 elsewhere.
 * Ties break by module index, so it is deterministic.
 */
export function terraceBands(m: QrMatrix, roles: Uint8Array, field: Float32Array): Int8Array {
  const n = m.size;
  const bands = new Int8Array(n * n).fill(-1);
  const ink: number[] = [];
  for (let i = 0; i < n * n; i++) if (m.dark[i] && BUILDABLE.has(roles[i]!)) ink.push(i);
  ink.sort((a, b) => field[a]! - field[b]! || a - b);
  let band = 0;
  let upto = BAND_SHARES[0];
  ink.forEach((i, k) => {
    while (band < BAND_SHARES.length - 1 && k >= upto * ink.length) upto += BAND_SHARES[++band]!;
    bands[i] = band;
  });
  return bands;
}

/** Modules of the finder and alignment crater peaks (the dark cores). */
function craterPeaks(roles: Uint8Array, n: number): Uint8Array {
  const peaks = new Uint8Array(n * n);
  for (const [r0, c0] of [
    [0, 0],
    [0, n - 7],
    [n - 7, 0],
  ] as const) {
    for (let r = r0 + 2; r < r0 + 5; r++) peaks.fill(1, r * n + c0 + 2, r * n + c0 + 5);
  }
  for (const [r, c] of alignmentOrigins(roles, n)) peaks[(r + 2) * n + c + 2] = 1;
  return peaks;
}

const roleKind = (role: number): BlockKind =>
  role === QR_ROLE_CODES.finder
    ? "finder"
    : role === QR_ROLE_CODES.alignment
      ? "alignment"
      : role === QR_ROLE_CODES.data || role === QR_ROLE_CODES.remainder
        ? "data"
        : "timing";

/**
 * Per-module target height (module units; 0 for light modules) and kind: terrace bands for data, crater rims
 * and peaks for finders and alignment squares, a flat crisp tile for timing / format / version bits.
 */
function moduleHeights(m: QrMatrix, roles: Uint8Array, dna: CityDna): { heights: Float64Array; kinds: BlockKind[] } {
  const n = m.size;
  const bands = terraceBands(m, roles, terrainField(m, roles, dna));
  const peaks = craterPeaks(roles, n);
  const kinds = Array.from(roles, roleKind);
  const heights = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) {
    if (!m.dark[i]) continue;
    const kind = kinds[i]!;
    const peak = peaks[i] === 1;
    heights[i] =
      kind === "data"
        ? bands[i]! === 0
          ? TERRACE_HEIGHTS[0]
          : Math.round(TERRACE_HEIGHTS[bands[i]!]! * dna.height * 20) / 20
        : kind === "finder"
          ? peak
            ? PEAK_HEIGHT
            : RING_HEIGHT
          : kind === "alignment"
            ? peak
              ? ALIGN_PEAK_HEIGHT
              : ALIGN_RIM_HEIGHT
            : TIMING_HEIGHT;
  }
  return { heights, kinds };
}

/**
 * Greedy rectangle cover of the dark modules: a run grows right (up to `maxRun` for data), then down while the
 * whole row segment is still dark, unclaimed, the same kind and the same height. Crater rims may run their full
 * width (a 7×7 finder is 5 blocks: top, bottom, two sides and the 3×3 peak).
 */
function coverDark(m: QrMatrix, kinds: readonly BlockKind[], heights: Float64Array, maxRun: number): Block[] {
  const n = m.size;
  const claimed = new Uint8Array(n * n);
  const out: Block[] = [];
  const free = (r: number, c: number, kind: BlockKind, h: number) => {
    const i = r * n + c;
    return r < n && c < n && m.dark[i] === true && claimed[i] === 0 && kinds[i] === kind && heights[i] === h;
  };
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const i = row * n + col;
      const kind = kinds[i]!;
      const height = heights[i]!;
      if (!free(row, col, kind, height)) continue;
      const run = kind === "data" ? maxRun : n;
      let cols = 1;
      while (cols < run && free(row, col + cols, kind, height)) cols++;
      let rows = 1;
      while (rows < run) {
        let ok = true;
        for (let c = col; c < col + cols && ok; c++) ok = free(row + rows, c, kind, height);
        if (!ok) break;
        rows++;
      }
      for (let r = row; r < row + rows; r++) claimed.fill(1, r * n + col, r * n + col + cols);
      out.push({ row, col, rows, cols, kind, height });
    }
  }
  return out;
}

/**
 * The lunar terrain: every dark module, exactly once, in greedy-merged rectangles of one kind and one height.
 * Short runs when they fit `maxBlocks`; otherwise longer runs, and if even full-width runs don't fit, the short
 * runs again (the layered relief's cost doesn't depend on the count). Nothing is ever dropped.
 */
export function planBlocks(m: QrMatrix, roles: Uint8Array, dna: CityDna, maxBlocks: number = MAX_BOX_BLOCKS): Block[] {
  const n = m.size;
  const { heights, kinds } = moduleHeights(m, roles, dna);
  const short = coverDark(m, kinds, heights, 4);
  let rects = short;
  for (let run = 6; rects.length > maxBlocks && run <= n + 1; run += 2) rects = coverDark(m, kinds, heights, Math.min(run, n));
  return rects.length > maxBlocks ? short : rects;
}

/** Per-module extrusion height (module units, row-major n×n): the block standing on it, 0 for light modules. */
export function heightGrid(city: Pick<QrCity, "size" | "blocks">): Float32Array {
  const n = city.size;
  const grid = new Float32Array(n * n);
  for (const b of city.blocks) for (let r = b.row; r < b.row + b.rows; r++) grid.fill(b.height, r * n + b.col, r * n + b.col + b.cols);
  return grid;
}

/**
 * The blocks that get physics colliders: all of them for a realistic code; for a huge one every crater and
 * timing block, then the biggest terraces, up to `max` (chibis climb the big shapes; the art shows every module).
 */
export function colliderBlocks(blocks: readonly Block[], max: number = MAX_COLLIDERS): Block[] {
  if (blocks.length <= max) return [...blocks];
  const rank = (b: Block) => (b.kind !== "data" ? 1e6 : 0) + b.rows * b.cols * 10 + b.height;
  const keep = new Set([...blocks].sort((a, b) => rank(b) - rank(a)).slice(0, max));
  return blocks.filter((b) => keep.has(b));
}

const centreOf = (b: Block) => [b.row + b.rows / 2 - 0.5, b.col + b.cols / 2 - 0.5] as const;

/**
 * The summit the Moon Tree stands on: the tallest data terrace, the widest one among those, then the one
 * nearest the link's DNA summit (`dna.downtown`).
 */
export function summitBlock(blocks: readonly Block[], n: number, dna: CityDna): Block {
  const data = blocks.filter((b) => b.kind === "data");
  const pool = data.length > 0 ? data : [...blocks];
  const top = Math.max(...pool.map((b) => b.height));
  const near = (b: Block) => {
    const [r, c] = centreOf(b);
    return Math.hypot(r / n - dna.downtown[0], c / n - dna.downtown[1]);
  };
  return pool.filter((b) => b.height === top).sort((a, b) => b.rows * b.cols - a.rows * a.cols || near(a) - near(b))[0]!;
}

/**
 * The flag's ridge: the tallest data terrace at least `n / 4` modules from the summit (widest, then farthest);
 * if the code is too small for that, the farthest data block.
 */
export function ridgeBlock(blocks: readonly Block[], n: number, summit: Block): Block {
  const [sr, sc] = centreOf(summit);
  const dist = (b: Block) => {
    const [r, c] = centreOf(b);
    return Math.hypot(r - sr, c - sc);
  };
  const data = blocks.filter((b) => b.kind === "data" && b !== summit);
  const far = data.filter((b) => dist(b) >= n / 4);
  const pool = far.length > 0 ? far : data;
  return [...pool].sort((a, b) => b.height - a.height || b.rows * b.cols - a.rows * a.cols || dist(b) - dist(a))[0] ?? summit;
}

/** Margin spots (row, col as fractions of n, plus fixed module offsets): the top and right edges, clear of the code. */
const ROCK_SPOTS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, -1.7, 0.24, 0],
  [0, -1.9, 0.46, 0],
  [0, -1.6, 0.66, 0],
  [0, -1.8, 0.86, 0],
  [0.12, 0, 1, 1.7],
  [0.34, 0, 1, 1.9],
  [0.56, 0, 1, 1.6],
  [0.78, 0, 1, 1.8],
];

/** Picks `count` distinct spots from `spots` with the decor stream starting at draw `at`. */
function pick(spots: ReadonlyArray<unknown>, count: number, d: readonly number[], at: number): number[] {
  const order = spots.map((_, i) => i).sort((a, b) => d[(at + a) % d.length]! - d[(at + b) % d.length]!);
  return order.slice(0, count);
}

/**
 * The whole little moon for one link: the terraced code, the hero Moon Tree on its summit, the '26 flag on a
 * secondary ridge, DNA-scattered moon rocks and craters along the far margins, and stars around the canopy.
 */
export function planCity(m: QrMatrix, dna: CityDna, maxBlocks: number = MAX_BOX_BLOCKS): QrCity {
  const n = m.size;
  const roles = qrRoleMap(m);
  const d = dna.decor;
  const blocks = planBlocks(m, roles, dna, maxBlocks);
  const summit = summitBlock(blocks, n, dna);
  const ridge = ridgeBlock(blocks, n, summit);
  const [tr, tc] = centreOf(summit);
  const [fr, fc] = centreOf(ridge);
  const tree: Decor = { row: tr, col: tc, ground: summit.height, lift: 0, scale: 1 + d[0]! * 0.15, spin: (d[1]! - 0.5) * 0.8 };
  const flag: Decor = { row: fr, col: fc, ground: ridge.height, lift: 0, scale: 0.95 + d[2]! * 0.1, spin: 0 };
  const rocks = pick(ROCK_SPOTS, 4 + Math.floor(d[3]! * 3), d, 4).map((i, k): Decor => {
    const [rf, ro, cf, co] = ROCK_SPOTS[i]!;
    return { row: rf * n + ro, col: cf * n + co, ground: 0, lift: 0, scale: 0.7 + d[14 + k]! * 0.6, spin: d[20 + k]! * Math.PI * 2 };
  });
  // Stars hover around the canopy: one each side and maybe one above, bobbing.
  const stars = Array.from({ length: 2 + Math.floor(d[26]! * 2) }, (_, k): Decor => {
    const a = (k / 3) * Math.PI * 2 + d[27]! * Math.PI;
    return { row: tr + Math.sin(a) * 3.2, col: tc + Math.cos(a) * 3.2, ground: summit.height, lift: 1.5 + d[30 + k]! * 0.6, scale: 0.36 + d[34 + k]! * 0.14, spin: 0 };
  });
  return { size: n, dna, blocks, extrusion: extrusionOf(blocks, maxBlocks), tree, flag, rocks, stars };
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

/** The terraces, craters and the Moon Tree diorama retract flush (y = 0) by 75% of the morph. */
export function blockScale(t: number): number {
  return 1 - easeInOutCubic(clamp01(t / 0.75));
}

/** The floating stars pop away in the first 55%. */
export function decorScale(t: number): number {
  return 1 - easeInOutCubic(clamp01(t / 0.55));
}
