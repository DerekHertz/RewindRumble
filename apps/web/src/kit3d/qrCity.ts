/**
 * Pure planning for the QR Moon (D-23 v2), built on `@every-qrcode/core` (MIT, AlbertAZ1992/every-qrcode):
 *
 * - **URL normalization** (`parseLink`): the join URL is canonicalized once, so the TV encodes exactly the link
 *   a phone opens.
 * - **QR Role Map** (`createQRRoleMap`): every module is tagged finder / separator / timing / alignment /
 *   format / version / data. The three finders become the moon's crater bowls; alignment squares mini craters.
 * - **The moon** (every-qrcode's Terrain idea, `planMoon`): the flat QR sheet (code plus quiet zone) is mapped
 *   onto a unit disc (`squareToDisc`: edges land on the rim, the square corners tuck in) and raised into a
 *   puffy dome whose rolling hills are the smoothed density of dark data modules (`hillField`). The module layer follows this relief.
 * - **Link DNA** (`createDNAContext`): SHA-256 seed channels of the link. They swell the dome toward the link's
 *   summit, jitter the craggy underbelly and place the Moon Tree, the '26 flag, moon rocks and stars.
 *
 * Plus the snap morph curves (rim-first unfold, card fade-in, decor pop) the GPU morph shader mirrors.
 */
import { createDNAContext, createQRRoleMap, digestToHex, parseLink, QR_ROLE_CODES, type RandomStream } from "@every-qrcode/core";
import { clamp01, easeInOutCubic, isFinderModule, QR_QUIET_ZONE, qrMatrix, type QrMatrix } from "../lib/lobbyMath";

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

export function alignmentCenters(version: number): number[] {
  if (version < 2) return [];
  const size = version * 4 + 17;
  const count = Math.floor(version / 7) + 2;
  const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
  const out = [6];
  for (let pos = size - 7; out.length < count; pos -= step) out.splice(1, 0, pos);
  return out;
}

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

// ---------------------------------------------------------------------------
// Link DNA
// ---------------------------------------------------------------------------

/** How many decor draws the planner may make (tree, flag, rocks, stars). */
const DECOR_DRAWS = 56;

export interface CityDna {
  /** Hex prefix of the link's page digest (stable id for this link's world). */
  id: string;
  /** The link's DNA summit as a fraction of the module grid (row, col): always in the upper-right quarter. */
  downtown: readonly [number, number];
  /** Spare height multiplier of the link (kept stable for callers). */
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
// The code's ink
// ---------------------------------------------------------------------------

/** Which part of the code a block of ink belongs to. */
export type BlockKind = "data" | "finder" | "alignment" | "timing";

/** A rectangle of dark modules of one role: the ink the moon resolves into when it snaps flat. */
export interface Block {
  /** Top-left module of the rectangle. */
  row: number;
  col: number;
  rows: number;
  cols: number;
  kind: BlockKind;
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
 * Greedy rectangle cover of the dark modules: a run grows right, then down while the whole row segment is still
 * dark, unclaimed and the same kind. Every dark module lands in exactly one block; light modules in none.
 */
export function planBlocks(m: QrMatrix, roles: Uint8Array): Block[] {
  const n = m.size;
  const kinds = Array.from(roles, roleKind);
  const claimed = new Uint8Array(n * n);
  const out: Block[] = [];
  const free = (r: number, c: number, kind: BlockKind) => {
    const i = r * n + c;
    return r < n && c < n && m.dark[i] === true && claimed[i] === 0 && kinds[i] === kind;
  };
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const kind = kinds[row * n + col]!;
      if (!free(row, col, kind)) continue;
      let cols = 1;
      while (free(row, col + cols, kind)) cols++;
      let rows = 1;
      for (;;) {
        let ok = true;
        for (let c = col; c < col + cols && ok; c++) ok = free(row + rows, c, kind);
        if (!ok) break;
        rows++;
      }
      for (let r = row; r < row + rows; r++) claimed.fill(1, r * n + col, r * n + col + cols);
      out.push({ row, col, rows, cols, kind });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The moon: sheet ↔ disc
// ---------------------------------------------------------------------------

/** The moon's radius in slab-local units: its dome meets the rim here, half the flat QR card's side. */
export const MOON_RADIUS = 4.2;
/** World units per slab-local unit in the `/tv` chaos pose. */
export const SLAB_SCALE = 1.1;
/**
 * The visible moon's rim radius in world units: the round deck collider and the 👑 QR Moon Monarch check both
 * stop here, so nothing outside the drawn disc can hold a chibi up.
 */
export const MOON_WORLD_RADIUS = MOON_RADIUS * SLAB_SCALE;

/**
 * Sheet point (a, b) in [−1, 1]² → unit disc (elliptical grid mapping, Fong 2015): the square's edges land
 * exactly on the rim and its corners tuck in, so the whole QR sheet becomes a round moon. a runs along the
 * columns (slab +X), b along the rows (slab +Z).
 */
export function squareToDisc(a: number, b: number): [number, number] {
  return [a * Math.sqrt(1 - (b * b) / 2), b * Math.sqrt(1 - (a * a) / 2)];
}

/** Inverse of `squareToDisc` (unit disc → sheet square), clamped to the square. */
export function discToSquare(x: number, z: number): [number, number] {
  const s = (v: number) => Math.sqrt(Math.max(0, v));
  const x2 = x * x;
  const z2 = z * z;
  const k = 2 * Math.SQRT2;
  const a = 0.5 * s(2 + x2 - z2 + k * x) - 0.5 * s(2 + x2 - z2 - k * x);
  const b = 0.5 * s(2 - x2 + z2 + k * z) - 0.5 * s(2 - x2 + z2 - k * z);
  return [Math.max(-1, Math.min(1, a)), Math.max(-1, Math.min(1, b))];
}

// ---------------------------------------------------------------------------
// The moon: relief
// ---------------------------------------------------------------------------

/** Dome peak above the rim, in moon radii. */
export const DOME = 0.3;
/** Amplitude of the dark-module hills (moon radii). */
export const HILL = 0.08;
/** Link-DNA swell toward the link's summit (moon radii): the terraced Moon Tree mesa. */
export const SWELL = 0.07;
/** Peak height of the DNA-seeded lunar ridges on the flanks (moon radii). */
export const RIDGE = 0.06;
/** Height of one terrace step on the upper dome (moon radii): flat ledges with short steep risers. */
export const TERRACE = 0.045;
/** Finder crater bowl depth (moon radii); alignment mini craters are 60% as deep. */
export const CRATER_DEPTH = 0.12;
/** Raised, sculpted crater rim, as a share of the bowl depth. */
const CRATER_LIP = 0.62;
/** Width of the raised rim ring, as a share of the crater radius. */
const LIP_WIDTH = 0.3;
/** The most any point of the moon can stand above its rim (moon radii). */
export const MAX_RELIEF = DOME + HILL + SWELL + RIDGE + CRATER_DEPTH * CRATER_LIP;
/** Box-blur passes that turn the dark data modules into rolling hills. */
export const HILL_PASSES = 4;
/** Most alignment mini craters (a 228-character link has 6 alignment squares). */
export const MAX_MINI_CRATERS = 6;
/** Draws of the craggy-underbelly jitter stream (the first few also orient the flank ridges). */
export const CRAG_DRAWS = 64;

/** A crater bowl in disc coordinates (`radius` in moon radii). */
export interface MoonCrater {
  x: number;
  z: number;
  radius: number;
  depth: number;
}

export interface MoonPlan {
  /** Modules per side of the code. */
  n: number;
  /** Modules per side of the flat sheet: the code plus its quiet zone on both sides. */
  sheet: number;
  /** Smoothed dark-data-module density over the n×n code grid, mean 0, in [−1, 1]. */
  hills: Float32Array;
  /** The three finder craters first, then up to `MAX_MINI_CRATERS` alignment mini craters. */
  craters: MoonCrater[];
  /** Disc point the Link-DNA swell rises toward. */
  swell: readonly [number, number];
  /** Uniform draws in [0, 1) that jitter the craggy underbelly. */
  crag: readonly number[];
}

/** Modules a hill grows from: data (and the remainder bits padding them out). */
const BUILDABLE = new Set<number>([QR_ROLE_CODES.data, QR_ROLE_CODES.remainder]);

/** One 3×3 box-blur pass over the code (edge cells average the neighbours they have, so the border never sags). */
function blur(src: Float32Array, n: number): Float32Array {
  const out = new Float32Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let s = 0;
      let k = 0;
      for (let dr = -1; dr <= 1; dr++) {
        const rr = r + dr;
        if (rr < 0 || rr >= n) continue;
        for (let dc = -1; dc <= 1; dc++) {
          const cc = c + dc;
          if (cc < 0 || cc >= n) continue;
          s += src[rr * n + cc]!;
          k++;
        }
      }
      out[r * n + c] = s / k;
    }
  }
  return out;
}

/**
 * The moon's hills: dark data modules (1) vs light ones (0), structure counted as neutral (0.5), blurred
 * `HILL_PASSES` times, centred on its mean and scaled into [−1, 1]. Dense ink makes a hill, sparse ink a dip.
 */
export function hillField(m: QrMatrix, roles: Uint8Array): Float32Array {
  const n = m.size;
  let f: Float32Array = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) f[i] = BUILDABLE.has(roles[i]!) ? (m.dark[i] ? 1 : 0) : 0.5;
  for (let p = 0; p < HILL_PASSES; p++) f = blur(f, n);
  const mean = f.reduce((a, b) => a + b, 0) / f.length;
  let max = 0;
  for (let i = 0; i < f.length; i++) {
    f[i] = f[i]! - mean;
    max = Math.max(max, Math.abs(f[i]!));
  }
  if (max > 0) for (let i = 0; i < f.length; i++) f[i] = f[i]! / max;
  return f;
}

/** Disc point of the centre of module (row, col) on a sheet of `sheet` modules around an `n`-module code. */
export function moduleDisc(row: number, col: number, n: number, sheet: number): [number, number] {
  const q = (sheet - n) / 2;
  return squareToDisc(((col + q + 0.5) / sheet) * 2 - 1, ((row + q + 0.5) / sheet) * 2 - 1);
}

/** The moon for one link: hills from its ink, craters from its finders, a swell and crags from its DNA. */
export function planMoon(m: QrMatrix, roles: Uint8Array, dna: CityDna): MoonPlan {
  const n = m.size;
  const sheet = n + QR_QUIET_ZONE * 2;
  const unit = 2 / sheet;
  const crater = (row: number, col: number, radius: number, depth: number): MoonCrater => {
    const [x, z] = moduleDisc(row, col, n, sheet);
    return { x, z, radius: radius * unit, depth };
  };
  const finders = [crater(3, 3, 4.2, CRATER_DEPTH), crater(3, n - 4, 4.2, CRATER_DEPTH), crater(n - 4, 3, 4.2, CRATER_DEPTH)];
  const mid = (n - 1) / 2;
  const minis = alignmentOrigins(roles, n)
    .map(([r, c]) => [r + 2, c + 2] as const)
    .sort((p, q) => Math.hypot(p[0] - mid, p[1] - mid) - Math.hypot(q[0] - mid, q[1] - mid) || p[0] - q[0] || p[1] - q[1])
    .slice(0, MAX_MINI_CRATERS)
    .map(([r, c]) => crater(r, c, 2.6, CRATER_DEPTH * 0.6));
  // The DNA summit, pulled halfway to the middle so the Moon Tree stands near the top of the dome.
  const swell = squareToDisc(((dna.downtown[1] - 0.5) * 0.5) * 2, ((dna.downtown[0] - 0.5) * 0.5) * 2);
  const stream = localStream(dna.salt);
  return { n, sheet, hills: hillField(m, roles), craters: [...finders, ...minis], swell, crag: draws(stream, CRAG_DRAWS) };
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Bilinear sample of an n×n grid at fractional (row, col), clamped to the grid. */
function bilinear(grid: Float32Array, n: number, row: number, col: number): number {
  const r = Math.max(0, Math.min(n - 1, row));
  const c = Math.max(0, Math.min(n - 1, col));
  const r0 = Math.floor(r);
  const c0 = Math.floor(c);
  const r1 = Math.min(n - 1, r0 + 1);
  const c1 = Math.min(n - 1, c0 + 1);
  const fr = r - r0;
  const fc = c - c0;
  const top = grid[r0 * n + c0]! * (1 - fc) + grid[r0 * n + c1]! * fc;
  const bottom = grid[r1 * n + c0]! * (1 - fc) + grid[r1 * n + c1]! * fc;
  return top * (1 - fr) + bottom * fr;
}

export interface MoonSample {
  /** Height above the rim plane, in moon radii (0 on the rim). */
  height: number;
  /** How deep inside a crater bowl the point sits (0 outside, 1 at a crater's centre). */
  crater: number;
  /** The signed hill value there, after the rim fade ([−1, 1]). */
  hill: number;
}

/**
 * The moon's surface at disc point (x, z): a puffy dome (steep rounded shoulder, broad top), the ink hills and
 * the DNA swell (both faded out toward the rim), and the crater bowls with their raised lips. Exactly 0 on and
 * beyond the rim, where it meets the underbelly.
 */
export function moonSample(plan: MoonPlan, x: number, z: number): MoonSample {
  const rho = Math.hypot(x, z);
  if (rho >= 1) return { height: 0, crater: 0, hill: 0 };
  const dome = Math.sqrt(1 - rho ** 2.2);
  const [a, b] = discToSquare(x, z);
  const q = (plan.sheet - plan.n) / 2;
  const hill = bilinear(plan.hills, plan.n, ((b + 1) / 2) * plan.sheet - q - 0.5, ((a + 1) / 2) * plan.sheet - q - 0.5) * (1 - smoothstep(0.7, 0.97, rho));
  const [sx, sz] = plan.swell;
  const swell = Math.exp(-((x - sx) ** 2 + (z - sz) ** 2) / 0.1) * (1 - smoothstep(0.6, 0.97, rho));
  let craterH = 0;
  let inBowl = 0;
  for (const c of plan.craters) {
    const d = Math.hypot(x - c.x, z - c.z) / c.radius;
    const bowl = d < 1 ? (1 - d * d) ** 2 : 0;
    craterH += c.depth * (CRATER_LIP * Math.exp(-(((d - 1) / LIP_WIDTH) ** 2)) - bowl);
    inBowl = Math.max(inBowl, bowl);
  }
  const rimFade = 1 - smoothstep(0.9, 1, rho);
  // Lunar ridges on the flanks: crests of three DNA-oriented ridge waves, kept off the summit, rim and bowls.
  const flank = smoothstep(0.18, 0.45, rho) * (1 - smoothstep(0.78, 0.93, rho)) * (1 - Math.min(1, inBowl * 2));
  const ridge = flank > 0 ? ridgeField(plan.crag, x, z) * flank : 0;
  const raw = DOME * dome + HILL * hill + SWELL * swell + RIDGE * ridge;
  // Terraces on the upper dome (ledges with steep risers); the shoulder and rim stay a smooth puffy curve.
  const height = lerp(raw, terrace(raw), 1 - smoothstep(0.7, 0.86, rho)) + craterH * rimFade;
  return { height, crater: inBowl * rimFade, hill };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Soft terrace: each `TERRACE` band is a flat ledge for 65% of its height, then a smooth riser up to the next. */
function terrace(h: number): number {
  const k = h / TERRACE;
  const f = k - Math.floor(k);
  return (Math.floor(k) + smoothstep(0.65, 1, f)) * TERRACE;
}

/** Ridged waves in [0, 1]: three crests across the disc whose direction, spacing and phase come from the crag draws. */
function ridgeField(crag: readonly number[], x: number, z: number): number {
  let sum = 0;
  for (let k = 0; k < 3; k++) {
    const th = (crag[k] ?? 0) * Math.PI * 2;
    const freq = 4.5 + (crag[k + 3] ?? 0) * 2.5;
    const phase = (crag[k + 6] ?? 0) * Math.PI * 2;
    const r = 1 - Math.abs(Math.sin((x * Math.cos(th) + z * Math.sin(th)) * freq + phase));
    sum += r ** 3;
  }
  return sum / 3;
}

// ---------------------------------------------------------------------------
// The moon: landmarks and walkable steps
// ---------------------------------------------------------------------------

/**
 * A diorama piece on the moon, at disc point (x, z). It stands on `ground` (moon radii above the rim, the
 * surface under it) and floats `lift` slab units above that.
 */
export interface Decor {
  x: number;
  z: number;
  ground: number;
  lift: number;
  scale: number;
  spin: number;
}

export interface QrCity {
  /** Modules per side of the code. */
  size: number;
  dna: CityDna;
  /** Every dark module of the code, exactly once, as merged rectangles. */
  blocks: Block[];
  moon: MoonPlan;
  /** The hero golden Moon Tree, on the dome's summit. */
  tree: Decor;
  /** The little '26 moon flag, on a ridge away from the tree. */
  flag: Decor;
  /** Moon rocks scattered over the dome's flanks. */
  rocks: Decor[];
  /** Gold stars floating around the Moon Tree's canopy. */
  stars: Decor[];
}

/** Chunky lunar boulders scattered over the flanks (DNA picks how many). */
export const MIN_BOULDERS = 5;
export const MAX_BOULDERS = 7;

/** Flat summit terraces stand in slab units above the sampled dome. */
export function moduleTerrace(moon: MoonPlan, b: Block) {
  const [x, z] = moduleDisc(b.row + (b.rows - 1) / 2, b.col + (b.cols - 1) / 2, moon.n, moon.sheet);
  const rho = Math.hypot(x, z);
  const seed = (b.row * 17 + b.col * 31 + b.row * b.col) % 11;
  const core = b.kind === "finder" && b.rows === 3 && b.cols === 3;
  const lift = core ? 1.15 : b.kind === "finder" ? 0.26 + seed * 0.018
    : 0.16 + seed * 0.015 + (1.56 + seed * 0.043) * (1 - smoothstep(0, 0.85, rho));
  const sample = moonSample(moon, x, z);
  return { x, z, rho, seed, core, lift, ground: sample.height, crater: sample.crater };
}

/** The mapped rectangle bulges where it crosses either axis. Include that extremum
 * as well as the corners so the bounds contain both the skirt and inset roof. */
function footprint(moon: MoonPlan, b: Block) {
  const bounds = (start: number, span: number) => {
    const lo = (2 * start - moon.n) / moon.sheet;
    const hi = (2 * (start + span) - moon.n) / moon.sheet;
    return [lo, hi, Math.max(lo, Math.min(0, hi))];
  };
  const xs = bounds(b.col, b.cols), zs = bounds(b.row, b.rows);
  const points = xs.flatMap(x => zs.map(z => squareToDisc(x, z)));
  const u = points.map(p => p[0]), v = points.map(p => p[1]);
  return { left: Math.min(...u), right: Math.max(...u), back: Math.min(...v), front: Math.max(...v) };
}

/** Disc distance between a point and a decor piece. */
const apart = (x: number, z: number, d: Pick<Decor, "x" | "z">) => Math.hypot(x - d.x, z - d.z);

/** Most collider columns per side of the dome (`moonSteps`). */
export const STEP_GRID = 15;
/** Every step column's footprint stays within this disc radius (moon radii), clear inside the visible rim. */
export const STEP_RIM = 0.97;

/**
 * One axis of a step cell (centre `c`, half-width `h`) with its far side pulled in by `t`: [centre, half-width].
 * A cell straddling the axis shrinks from both sides.
 */
function pulled(c: number, h: number, t: number): readonly [number, number] {
  if (Math.abs(c) < 1e-9) return [0, Math.max(0, h - t)];
  const near = Math.abs(c) - h;
  const far = Math.abs(c) + h - t;
  return [Math.sign(c) * (near + far) / 2, (far - near) / 2];
}

/**
 * Walkable steps over the dome for the slab's physics: a `grid`×`grid` set of square columns (disc units:
 * centre x, z, half-width, half-depth, then height above the rim in moon radii), one per cell whose centre is
 * on the moon, each as tall as the mean surface over it. A rim cell's far sides are pulled in until its whole
 * footprint sits inside `STEP_RIM`, so no column pokes past the visible disc. Neighbours differ by a small hop.
 */
export function moonSteps(plan: MoonPlan, grid: number = STEP_GRID): Array<[number, number, number, number, number]> {
  const half = 1 / grid;
  const out: Array<[number, number, number, number, number]> = [];
  for (let i = 0; i < grid; i++) {
    for (let j = 0; j < grid; j++) {
      const cx = -1 + (j * 2 + 1) * half;
      const cz = -1 + (i * 2 + 1) * half;
      if (Math.hypot(cx, cz) > 0.93) continue;
      const fits = (t: number) => {
        const [x, hx] = pulled(cx, half, t);
        const [z, hz] = pulled(cz, half, t);
        return Math.hypot(Math.abs(x) + hx, Math.abs(z) + hz) <= STEP_RIM;
      };
      let t = 0;
      if (!fits(0)) {
        let lo = 0;
        let hi = half * 1.4;
        for (let k = 0; k < 20; k++) {
          const mid = (lo + hi) / 2;
          if (fits(mid)) hi = mid;
          else lo = mid;
        }
        t = hi;
      }
      const [x, hx] = pulled(cx, half, t);
      const [z, hz] = pulled(cz, half, t);
      if (hx < half * 0.3 || hz < half * 0.3) continue;
      let sum = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) sum += moonSample(plan, x + a * hx * 0.66, z + b * hz * 0.66).height;
      const h = sum / 9;
      if (h > 0.004) out.push([x, z, hx, hz, h]);
    }
  }
  return out;
}

/**
 * The whole little moon for one link: the dome with its hills and craters, the hero Moon Tree on its summit,
 * the '26 flag on a ridge, DNA-scattered moon rocks on the flanks and stars around the canopy.
 */
export function planCity(m: QrMatrix, dna: CityDna): QrCity {
  const n = m.size;
  const roles = qrRoleMap(m);
  const d = dna.decor;
  const blocks = planBlocks(m, roles);
  const moon = planMoon(m, roles, dna);
  const on = (x: number, z: number, lift: number, scale: number, spin: number): Decor => ({ x, z, ground: moonSample(moon, x, z).height, lift, scale, spin });
  const terraces = blocks.map(b => moduleTerrace(moon, b))
    .filter(t => !t.core && t.crater === 0 && t.rho <= 0.66)
    .sort((a, b) => (b.ground - a.ground) * MOON_RADIUS + b.lift - a.lift);
  const summit = terraces.find(t => t.rho <= 0.5)!;
  const tree = on(summit.x, summit.z, summit.lift, 1 + d[0]! * 0.15, (d[1]! - 0.5) * 0.8);
  const ridge = terraces.find(t => apart(t.x, t.z, tree) >= 0.4)!;
  const flag = on(ridge.x, ridge.z, ridge.lift, 0.95 + d[2]! * 0.1, 0);
  // The offset pebble reaches 0.566 slab units from the rock origin at any spin.
  const footprints = blocks.map(b => footprint(moon, b));
  const count = MIN_BOULDERS + Math.floor(d[3]! * (MAX_BOULDERS - MIN_BOULDERS + 1));
  const rocks: Decor[] = [];
  for (let k = 0; k < count; k++) {
    const rho = 0.895 + d[6 + k]! * 0.024;
    let a = d[4]! * Math.PI * 2 + (k / count) * Math.PI * 2;
    for (let tries = 0; tries < 64; tries++, a += 0.1) {
      const x = Math.cos(a) * rho;
      const z = Math.sin(a) * rho;
      if (apart(x, z, tree) < 0.3 || apart(x, z, flag) < 0.25 || moonSample(moon, x, z).crater > 0 || rocks.some((r) => apart(x, z, r) < 0.22)) continue;
      let clearance = 1 - rho;
      for (const f of footprints) {
        const dx = Math.max(0, f.left - x, x - f.right);
        const dz = Math.max(0, f.back - z, z - f.front);
        clearance = Math.min(clearance, Math.hypot(dx, dz));
      }
      const scale = Math.min(0.42 + d[40 + k]! * 0.2, clearance * MOON_RADIUS / 0.60);
      if (scale < 0.16) continue;
      rocks.push(on(x, z, 0, scale, d[48 + k]! * Math.PI * 2));
      break;
    }
  }
  // Stars hover around the canopy: one each side and maybe one more, bobbing.
  const stars = Array.from({ length: 2 + Math.floor(d[26]! * 2) }, (_, k): Decor => {
    const a = (k / 3) * Math.PI * 2 + d[27]! * Math.PI;
    return { x: tree.x + Math.cos(a) * 0.17, z: tree.z + Math.sin(a) * 0.17, ground: tree.ground, lift: 1.5 + d[30 + k]! * 0.6, scale: 0.36 + d[34 + k]! * 0.14, spin: 0 };
  });
  return { size: n, dna, blocks, moon, tree, flag, rocks, stars };
}

// ---------------------------------------------------------------------------
// Snap morph
// ---------------------------------------------------------------------------

/** Morph seconds for the Snap QR Flat toggle. */
export const SNAP_SECONDS = 0.45;

/** The whole slab's flight from its floating chaos pose to dead flat in front of the camera. */
export function slabEase(t: number): number {
  return easeInOutCubic(t);
}

/** Morph progress at which the unfolded sheet swaps to the canonical sharp-square QR face. */
export const FACE_SWAP_AT = 0.84;

/** Share of the morph by which the dome's centre lags its rim (`unfoldAt`). */
export const UNFOLD_STAGGER = 0.25;

/**
 * A moon point's own unfold progress (0 moon pose → 1 flat sheet pose) at slab morph `t`: `delay` 0 for the
 * rim and the underbelly (they fold first), 1 for the dome's centre. Every point is flat at t = 1. The morph
 * shader in `QrSlab.tsx` computes exactly this per vertex.
 */
export function unfoldAt(t: number, delay: number): number {
  // Finish the last few percent before handing off to the canonical face.
  const landed = t + (1 - t) * smoothstep(0.72, FACE_SWAP_AT, t);
  return easeInOutCubic(clamp01((landed - delay * UNFOLD_STAGGER) / (1 - UNFOLD_STAGGER)));
}

/** The cream QR card behind the unfolding moon: hidden (scale 0) until 35% of the morph, full by 80%. */
export function cardScale(t: number): number {
  return easeInOutCubic(clamp01((t - 0.35) / 0.45));
}

/** The Moon Tree, flag, rocks and stars pop away in the first 55%. */
export function decorScale(t: number): number {
  return 1 - easeInOutCubic(clamp01(t / 0.55));
}

// ---------------------------------------------------------------------------
// D-28: the snapped QR is a Moon medallion, not a plain card
// ---------------------------------------------------------------------------

/** Side of the flat QR sheet (code plus its full quiet zone), slab-local units. */
export const QR_SHEET = 7.7;

/**
 * The Moon frame around the snapped QR (slab-local, flat pose: +X screen right, −Z screen up). A cel-shaded
 * moon-cream squircle (`|x|⁴ + |z|⁴ = r⁴`) just big enough to hold the whole sheet with a rim to spare at its
 * diagonals, lavender crater scallops in the band between the sheet and the rim, and the golden Moon Tree with
 * its '26 flag perched on the top-right of the rim, growing up off the medallion (clear of the TV's top-centre HUD). Everything
 * but the plain cream behind the sheet stays strictly outside the sheet, so the quiet zone is never touched.
 */
export const MOON_FRAME = {
  /** Squircle half-extent of the cream face, and the exponent. */
  r: 4.85,
  power: 4,
  /** Ink outline width, and the twilight underside shadow's offset toward screen bottom-right. */
  ink: 0.13,
  shadow: [0.2, 0.26] as const,
  /** Crater scallops in the rim band: [x, z, radius]. */
  craters: [
    [-4.32, -1.6, 0.3],
    [-4.38, 1.15, 0.2],
    [-2.1, 4.36, 0.28],
    [0.9, 4.4, 0.2],
    [4.36, 2.3, 0.26],
    [4.4, -0.4, 0.18],
    [-1.5, -4.36, 0.22],
  ] as ReadonlyArray<readonly [number, number, number]>,
  /** The Moon Tree (base on the top rim, toward the top-right corner) and the '26 flag planted on the right rim. */
  tree: { x: 2.95, z: -4.5, scale: 0.72 },
  flag: { x: 4.45, z: -2.3, scale: 0.7 },
  /** Floating gold stars just off the rim (they pop in from the tree's foot, never across the sheet): [x, z, scale]. */
  stars: [
    [4.55, -5.0, 0.42],
    [-3.9, -5.05, 0.36],
    [5.3, 0.9, 0.3],
  ] as ReadonlyArray<readonly [number, number, number]>,
} as const;

/** Squircle radius of the Moon frame in direction `theta` (slab-local XZ). */
export function moonFrameRadius(theta: number, r: number = MOON_FRAME.r, power: number = MOON_FRAME.power): number {
  const c = Math.abs(Math.cos(theta));
  const s = Math.abs(Math.sin(theta));
  return r / Math.pow(c ** power + s ** power, 1 / power);
}

/** The Moon frame's tree, flag and stars pop back in at the end of the snap (after the moon diorama is gone). */
export function frameDecorScale(t: number): number {
  const x = clamp01((t - 0.72) / 0.28);
  // easeOutBack: a little cartoon overshoot as they spring onto the rim.
  const c = 1.9;
  return x <= 0 ? 0 : 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2;
}

/** Reserve four finial faces per finder, then wall the landmarks and tallest ridges first. */
export function walledBlocks(city: QrCity): Set<Block> {
  const room = Math.max(0, Math.floor((2600 - 12 - city.blocks.length * 2) / 8));
  const ranked = city.blocks.map(block => {
    const t = moduleTerrace(city.moon, block);
    const landmark = apart(t.x, t.z, city.tree) === 0 || apart(t.x, t.z, city.flag) === 0;
    const priority = landmark ? 5 : block.kind === "finder" ? 4 : block.kind === "alignment" ? 3 : t.lift;
    return { block, priority };
  });
  return new Set(ranked.sort((a, b) => b.priority - a.priority).slice(0, room).map(r => r.block));
}
