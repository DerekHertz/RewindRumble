#!/usr/bin/env node
/**
 * One-off: turns Derek's auditioned comedy SFX picks (issue #54) into the MP3s
 * the game ships, plus the generated `clips.ts` manifest that imports them.
 *
 *   node scripts/process-sfx.mjs [path/to/content/local/sfx-audition]
 *
 * Pure Node (no ffmpeg): WASM decoders for MP3/OGG, a tiny WAV parser and lamejs
 * for encoding. Each step mirrors the audition page (`index.html` in that folder)
 * so the files sound like what Derek starred:
 *   1. Split / trim with the page's `activeRegions` (10 ms RMS envelope, gate at
 *      peak − 38 dB, floor −55 dB). Multi-take sources keep the picked take
 *      numbers; single clips keep first-to-last active region.
 *   2. Cap at the kind's max length (150 ms fade when capped, else 8 ms out /
 *      64-sample in), like the page's `slice`.
 *   3. High-pass at 45 Hz, then gain (plus a ≤ 6 dB lookahead limiter) to −16 LUFS (BS.1770 K-weighting, gated), capped so the sample peak
 *      of the decoded MP3 stays at or under −1 dBFS.
 * The audition folder is gitignored (local only); the outputs are committed.
 *
 * All or nothing: every source is checked before any work, the MP3s and manifest
 * are built in staging paths, and only a fully successful run swaps them in. A
 * failed run exits 1 and leaves the shipped clips and `clips.ts` as they were.
 * One run at a time: a lock file in the output folder makes a second run exit 1 at once.
 * `SFX_AUDIO_DIR` overrides the output folder (tests point it at a temp dir; created if missing). `SFX_FAULTS`
 * (tests only) makes named steps fail like a locked file on Windows: `rollback`, `cleanup`, `unlock`.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Mp3Encoder } from "@breezystack/lamejs";
import { OggVorbisDecoder } from "@wasm-audio-decoders/ogg-vorbis";
import { MPEGDecoder } from "mpg123-decoder";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = resolve(process.argv[2] ?? join(ROOT, "content/local/sfx-audition"));
const AUDIO = resolve(process.env.SFX_AUDIO_DIR ?? join(ROOT, "packages/design-system/src/audio"));
const OUT = join(AUDIO, "sfx");
const MANIFEST = join(AUDIO, "clips.ts");
const STAGE = join(AUDIO, `.sfx-staging-${process.pid}`);
const OLD = join(AUDIO, `.sfx-old-${process.pid}`);
const STAGED_MANIFEST = join(AUDIO, `.clips-staging-${process.pid}.ts`);
const LOCK = join(AUDIO, ".process-sfx.lock");
const FAULTS = new Set((process.env.SFX_FAULTS ?? "").split(",").filter(Boolean));

/** Runs `fn`, unless a test asked this step to fail (`SFX_FAULTS`): then throws EPERM like a held file. */
function faultable(step, fn) {
  if (FAULTS.has(step)) throw Object.assign(new Error(`EPERM: operation not permitted (injected ${step} fault)`), { code: "EPERM" });
  return fn();
}

const TARGET_LUFS = -16;
const PEAK_CEILING_DB = -1;
/** Most extra gain the limiter may squash. Past this a dense clip just stays a little under target instead of pumping. */
const MAX_LIMIT_DB = 6;
const MAX_SEC = { toot: 1.5, rip: 3, honk: 1.5, rimshot: 2, airhorn: 2, dramatic: 4, applause: 4 };

const CC0 = { license: "CC0 1.0", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/" };
const CC_BY = { license: "CC BY 4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0/" };
const BSB = "BigSoundBank";

/** Exactly PICKS.md (Dec 3, 2026). `takes` are 1-based take numbers from the page's splitter. */
const SOURCES = [
  { id: "bsb-2721", kind: "airhorn", file: "airhorn/bsb-2721.mp3", title: "Truck Horn", author: "Pierre SIBANARCO", site: BSB, page: "https://bigsoundbank.com/truck-horn-s2721.html", ...CC0 },
  { id: "bsb-0236", kind: "applause", file: "applause/bsb-0236.mp3", title: 'Shouts and Applauses of Teens #1 ("Yeah!")', author: "DenisChardonnet", site: BSB, page: "https://bigsoundbank.com/shouts-and-applauses-of-teens-1-s0236.html", ...CC0 },
  { id: "km-big-hit-1", kind: "dramatic", file: "dramatic/km-big-hit-1.mp3", title: "Danse Macabre - Big Hit 1", author: "Kevin MacLeod", site: "incompetech.com", page: "https://incompetech.com/music/royalty-free/mp3-royaltyfree/Danse%20Macabre%20-%20Big%20Hit%201.mp3", isrc: "USUAN1100558", ...CC_BY },
  { id: "km-der-kleber", kind: "dramatic", file: "dramatic/km-der-kleber.mp3", title: "Der Kleber Sting", author: "Kevin MacLeod", site: "incompetech.com", page: "https://incompetech.com/music/royalty-free/mp3-royaltyfree/Der%20Kleber%20Sting.mp3", isrc: "USUAN1100612", ...CC_BY },
  { id: "bsb-0972", kind: "honk", file: "honk/bsb-0972.mp3", takes: [4, 8, 10], title: "Trumpet horn for bike #1", author: "Joseph SARDIN", site: BSB, page: "https://bigsoundbank.com/trumpet-horn-for-bike-1-s0972.html", ...CC0 },
  { id: "wc-ba-dum-bum", kind: "rimshot", file: "rimshot/wc-ba-dum-bum.ogg", takes: [1, 2, 3, 4], minGap: 0.6, title: "Ba dum bum stings", author: "eggsandwichent (via Freesound)", site: "Wikimedia Commons", page: "https://commons.wikimedia.org/wiki/File:Ba_dum_bum_stings.ogg", ...CC0 },
  { id: "bsb-0111", kind: "rip", file: "rip/bsb-0111.mp3", title: "Flatulence #1", author: "charlesdu76", site: BSB, page: "https://bigsoundbank.com/flatulence-1-s0111.html", ...CC0 },
  { id: "bsb-1834", kind: "rip", file: "rip/bsb-1834.mp3", title: "Pony flatulence #1", author: "Joseph SARDIN", site: BSB, page: "https://bigsoundbank.com/pony-flatulence-s1834.html", ...CC0 },
  { id: "bsb-1855", kind: "rip", file: "rip/bsb-1855.mp3", title: "Pony flatulence #2", author: "Joseph SARDIN", site: BSB, page: "https://bigsoundbank.com/pony-flatulence-2-s1855.html", ...CC0 },
  { id: "oga-gastric-distress", kind: "rip", file: "rip/oga-gastric-distress.wav", takes: [1, 2, 3, 4, 5, 6, 7, 8, 9], title: "Gastric Distress", author: "LFA", site: "OpenGameArt.org", page: "https://opengameart.org/content/gastric-distress", ...CC0 },
  { id: "bsb-0241", kind: "toot", file: "toot/bsb-0241.mp3", title: "Flatulence #3", author: "DenisChardonnet", site: BSB, page: "https://bigsoundbank.com/flatulence-3-s0241.html", ...CC0 },
  { id: "bsb-1031", kind: "toot", file: "toot/bsb-1031.mp3", title: "Flatulence #4", author: "Joseph SARDIN", site: BSB, page: "https://bigsoundbank.com/flatulence-4-s1031.html", ...CC0 },
];

// ---- decoding -------------------------------------------------------------------
function parseWav(u8) {
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let fmt = null;
  for (let p = 12; p + 8 <= u8.length; ) {
    const id = String.fromCharCode(...u8.subarray(p, p + 4));
    const size = v.getUint32(p + 4, true);
    if (id === "fmt ") fmt = { format: v.getUint16(p + 8, true), channels: v.getUint16(p + 10, true), sampleRate: v.getUint32(p + 12, true), bits: v.getUint16(p + 22, true) };
    if (id === "data") {
      if (!fmt) throw new Error("WAV data before fmt");
      const bytes = fmt.bits / 8;
      const frames = Math.floor(size / (bytes * fmt.channels));
      const ch = Array.from({ length: fmt.channels }, () => new Float32Array(frames));
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < fmt.channels; c++) {
          const o = p + 8 + (i * fmt.channels + c) * bytes;
          let s;
          if (fmt.format === 3) s = v.getFloat32(o, true);
          else if (fmt.bits === 16) s = v.getInt16(o, true) / 32768;
          else if (fmt.bits === 24) s = ((v.getUint8(o) | (v.getUint8(o + 1) << 8) | (v.getInt8(o + 2) << 16)) / 8388608);
          else if (fmt.bits === 8) s = (v.getUint8(o) - 128) / 128;
          else throw new Error(`unsupported WAV ${fmt.bits}-bit`);
          ch[c][i] = s;
        }
      }
      return { channelData: ch, sampleRate: fmt.sampleRate };
    }
    p += 8 + size + (size & 1);
  }
  throw new Error("WAV has no data chunk");
}

async function decodeMp3(u8) {
  const d = new MPEGDecoder();
  await d.ready;
  const r = d.decode(u8);
  d.free();
  return { channelData: r.channelData, sampleRate: r.sampleRate };
}

async function decode(path) {
  const u8 = new Uint8Array(readFileSync(path));
  if (path.endsWith(".wav")) return parseWav(u8);
  if (path.endsWith(".mp3")) return decodeMp3(u8);
  if (path.endsWith(".ogg")) {
    const d = new OggVorbisDecoder();
    await d.ready;
    const r = await d.decodeFile(u8);
    d.free();
    return { channelData: r.channelData, sampleRate: r.sampleRate };
  }
  throw new Error(`unknown format: ${path}`);
}

// ---- the audition page's analysis, ported -------------------------------------
const db = (x) => 20 * Math.log10(Math.max(x, 1e-9));
const durationOf = (buf) => buf.channelData[0].length / buf.sampleRate;

function envelope(buf, win = 0.01) {
  const n = Math.max(1, Math.floor(buf.sampleRate * win));
  const frames = Math.floor(buf.channelData[0].length / n);
  const env = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (const ch of buf.channelData) for (let i = f * n; i < (f + 1) * n; i++) s += ch[i] * ch[i];
    env[f] = Math.sqrt(s / (n * buf.channelData.length));
  }
  return { env, win };
}

function activeRegions(buf, minGap = 0.25, minLen = 0.08) {
  const { env, win } = envelope(buf);
  let peak = 0;
  for (const v of env) peak = Math.max(peak, v);
  const thr = Math.max(db(peak) - 38, -55);
  const regs = [];
  let start = -1;
  let lastOn = -1;
  for (let f = 0; f < env.length; f++) {
    if (db(env[f]) > thr) {
      if (start < 0) start = f;
      lastOn = f;
    } else if (start >= 0 && (f - lastOn) * win >= minGap) {
      regs.push([start * win, (lastOn + 1) * win]);
      start = -1;
    }
  }
  if (start >= 0) regs.push([start * win, (lastOn + 1) * win]);
  const dur = durationOf(buf);
  return regs.filter(([a, b]) => b - a >= minLen).map(([a, b]) => [Math.max(0, a - 0.01), Math.min(dur, b + 0.04)]);
}

/**
 * 2nd-order Butterworth high-pass at 45 Hz. TV and phone speakers can't reproduce sub-bass, but it
 * still eats peak headroom, so the bass-heavy pony rips would otherwise land several dB under target.
 */
function highpass(buf, f0 = 45) {
  const w = (2 * Math.PI * f0) / buf.sampleRate;
  const alpha = Math.sin(w) / Math.SQRT2;
  const a0 = 1 + alpha;
  const b = [(1 + Math.cos(w)) / 2 / a0, -(1 + Math.cos(w)) / a0, (1 + Math.cos(w)) / 2 / a0];
  const a1 = (-2 * Math.cos(w)) / a0;
  const a2 = (1 - alpha) / a0;
  const channelData = buf.channelData.map((ch) => {
    const out = new Float32Array(ch.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < ch.length; i++) {
      const y = b[0] * ch[i] + b[1] * x1 + b[2] * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = ch[i]; y2 = y1; y1 = y;
      out[i] = y;
    }
    return out;
  });
  return { ...buf, channelData };
}

function slice(buf, a, b, maxSec) {
  const sr = buf.sampleRate;
  const s0 = Math.floor(a * sr);
  let len = Math.floor((b - a) * sr);
  let capped = false;
  if (len > maxSec * sr) {
    len = Math.floor(maxSec * sr);
    capped = true;
  }
  const fade = Math.floor((capped ? 0.15 : 0.008) * sr);
  const channelData = buf.channelData.map((ch) => {
    const dst = ch.slice(s0, s0 + len);
    for (let i = 0; i < Math.min(fade, len); i++) dst[len - 1 - i] *= i / fade;
    for (let i = 0; i < Math.min(64, len); i++) dst[i] *= i / 64;
    return dst;
  });
  return { channelData, sampleRate: sr, capped };
}

/** ITU-R BS.1770-4 K-weighting biquads for any sample rate (libebur128's formulation). */
function kWeight(x, sr) {
  const biquad = (inp, b, a) => {
    const out = new Float64Array(inp.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < inp.length; i++) {
      const y = b[0] * inp[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
      x2 = x1; x1 = inp[i]; y2 = y1; y1 = y;
      out[i] = y;
    }
    return out;
  };
  let K = Math.tan((Math.PI * 1681.974450955533) / sr);
  const Q1 = 0.7071752369554196;
  const Vh = 10 ** (3.999843853973347 / 20);
  const Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q1 + K * K;
  const shelf = biquad(
    x,
    [(Vh + (Vb * K) / Q1 + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q1 + K * K) / a0],
    [1, (2 * (K * K - 1)) / a0, (1 - K / Q1 + K * K) / a0],
  );
  K = Math.tan((Math.PI * 38.13547087602444) / sr);
  const Q2 = 0.5003270373238773;
  a0 = 1 + K / Q2 + K * K;
  return biquad(shelf, [1, -2, 1], [1, (2 * (K * K - 1)) / a0, (1 - K / Q2 + K * K) / a0]);
}

/**
 * Integrated loudness: 400 ms blocks, 75 % overlap, −70 LUFS absolute and −10 LU relative gates.
 * A mono file is measured as dual mono (+3 dB), since browsers play it out of both speakers; that way
 * a mono and a stereo clip at −16 LUFS sound equally loud.
 */
function lufs(buf) {
  const k = buf.channelData.map((ch) => kWeight(ch, buf.sampleRate));
  const weight = k.length === 1 ? 2 : 1;
  const n = k[0].length;
  const blk = Math.min(n, Math.floor(0.4 * buf.sampleRate));
  const hop = Math.max(1, Math.floor(blk / 4));
  const blocks = [];
  for (let st = 0; st + blk <= n; st += hop) {
    let z = 0;
    for (const d of k) {
      let m = 0;
      for (let i = st; i < st + blk; i++) m += d[i] * d[i];
      z += (weight * m) / blk;
    }
    blocks.push(z);
  }
  const L = (z) => -0.691 + 10 * Math.log10(Math.max(z, 1e-12));
  let g = blocks.filter((z) => L(z) > -70);
  if (!g.length) return -70;
  const rel = L(g.reduce((a, b) => a + b, 0) / g.length) - 10;
  g = g.filter((z) => L(z) > rel);
  return L(g.reduce((a, b) => a + b, 0) / g.length);
}

/**
 * Gain plus a linked lookahead peak limiter: the gain curve ramps down over 5 ms ahead of any sample
 * that would pass `ceiling` and recovers with a 40 ms release, so transient-heavy clips (rimshots)
 * reach the loudness target instead of being held back by a single drum hit.
 */
function applyGain(buf, gain, ceiling) {
  const sr = buf.sampleRate;
  const n = buf.channelData[0].length;
  const need = new Float32Array(n).fill(1);
  for (const ch of buf.channelData) for (let i = 0; i < n; i++) need[i] = Math.min(need[i], ceiling / Math.max(Math.abs(ch[i] * gain), 1e-9));
  const look = Math.max(1, Math.round(0.005 * sr));
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let c = 1;
    for (let j = i; j < Math.min(n, i + look + 1); j++) if (need[j] < 1) c = Math.min(c, need[j] + ((1 - need[j]) * (j - i)) / look);
    curve[i] = c;
  }
  const rel = 1 - Math.exp(-1 / (0.04 * sr));
  for (let i = 1; i < n; i++) curve[i] = Math.min(curve[i], curve[i - 1] + (1 - curve[i - 1]) * rel);
  return { sampleRate: sr, channelData: buf.channelData.map((ch) => ch.map((v, i) => v * gain * curve[i])) };
}

const peakOf = (buf) => buf.channelData.reduce((p, ch) => ch.reduce((q, v) => Math.max(q, Math.abs(v)), p), 0);

// ---- encoding -------------------------------------------------------------------
function encodeMp3(buf) {
  const channels = buf.channelData.length;
  const kbps = channels > 1 ? 128 : 96;
  const enc = new Mp3Encoder(channels, buf.sampleRate, kbps);
  const toInt16 = (ch) => Int16Array.from(ch, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767))));
  const pcm = buf.channelData.map(toInt16);
  const parts = [];
  const STEP = 1152;
  for (let i = 0; i < pcm[0].length; i += STEP) {
    const l = pcm[0].subarray(i, i + STEP);
    const out = channels > 1 ? enc.encodeBuffer(l, pcm[1].subarray(i, i + STEP)) : enc.encodeBuffer(l);
    if (out.length) parts.push(Uint8Array.from(out));
  }
  const tail = enc.flush();
  if (tail.length) parts.push(Uint8Array.from(tail));
  return Buffer.concat(parts);
}

/** Limit and gain to the target, encode, then decode the MP3 back and tighten the limiter until its peak clears −1 dBFS. */
async function master(buf) {
  const inLufs = lufs(buf);
  const target = 10 ** (PEAK_CEILING_DB / 20);
  let ceiling = target * 0.94;
  for (let i = 0; i < 12; i++) {
    let gain = 10 ** ((TARGET_LUFS - inLufs) / 20);
    let out = applyGain(buf, gain, ceiling);
    for (let k = 0; k < 16; k++) {
      const off = TARGET_LUFS - lufs(out);
      if (Math.abs(off) < 0.1) break;
      const nominal = 10 ** ((TARGET_LUFS - inLufs) / 20);
      const next = Math.min(gain * 10 ** (off / 20), nominal * 10 ** (MAX_LIMIT_DB / 20));
      if (next === gain) break;
      gain = next;
      out = applyGain(buf, gain, ceiling);
    }
    const mp3 = encodeMp3(out);
    const back = await decodeMp3(new Uint8Array(mp3));
    // mpg123 hands a mono stream back as two identical channels; measure what was encoded.
    back.channelData = back.channelData.slice(0, buf.channelData.length);
    const peak = peakOf(back);
    if (peak <= target) return { mp3, inLufs, outLufs: lufs(back), peakDb: db(peak), ms: Math.round(durationOf(back) * 1000), reductionDb: db(gain) - (TARGET_LUFS - inLufs) };
    ceiling *= (target / peak) * 0.99;
  }
  throw new Error("could not get the peak under the ceiling");
}

// ---- main -----------------------------------------------------------------------
// A fresh SFX_AUDIO_DIR has no folder to hold the lock yet.
mkdirSync(AUDIO, { recursive: true });
try {
  const fd = openSync(LOCK, "wx");
  writeSync(fd, String(process.pid));
  closeSync(fd);
} catch (err) {
  if (err.code !== "EEXIST") throw err;
  console.error(`process-sfx: another process-sfx run holds ${LOCK}; nothing was changed.`);
  console.error("  If no other run is going (a crashed run can leave it behind), delete that file and run again.");
  process.exit(1);
}
process.on("exit", (code) => {
  try {
    faultable("unlock", () => rmSync(LOCK, { force: true }));
  } catch (err) {
    // The run's outcome stands (a swap that went through is still a success); only the next run is blocked.
    console.warn(
      [
        `process-sfx: warning: could not delete the lock ${LOCK} (${err.message}).`,
        code === 0 ? "  The new clips and clips.ts are in place; only the lock was left behind." : "",
        "  It will block the next run. Once nothing holds it (no other process-sfx run is going), delete this file by hand",
        "  (the exact path on its own line, not quoted for any shell):",
        `    ${LOCK}`,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
});
// Ctrl+C still runs the exit hooks: staging cleanup and the lock.
process.on("SIGINT", () => process.exit(130));

const missing = SOURCES.map((s) => join(SRC, s.file)).filter((f) => !existsSync(f) || !statSync(f).isFile());
if (missing.length) {
  console.error(`process-sfx: ${missing.length} audition source(s) missing under ${SRC}; nothing was changed:`);
  for (const f of missing) console.error(`  ${f}`);
  process.exit(1);
}
// Any failure from here on (decode, missing take, encode, swap) exits non-zero: drop the staging paths so nothing half-built lingers.
let rollbackFailed = false;
process.on("exit", (code) => {
  // A failed rollback leaves every folder where its report says, for the by-hand restore.
  if (code === 0 || rollbackFailed) return;
  rmSync(STAGE, { recursive: true, force: true });
  rmSync(STAGED_MANIFEST, { force: true });
  console.error("process-sfx failed; the shipped clips and clips.ts are unchanged.");
});
rmSync(STAGE, { recursive: true, force: true });
mkdirSync(STAGE, { recursive: true });
const clips = [];
let total = 0;
for (const src of SOURCES) {
  const buf = await decode(join(SRC, src.file));
  const maxSec = MAX_SEC[src.kind];
  let pieces;
  if (src.takes) {
    const regs = activeRegions(buf, src.minGap ?? 0.25).slice(0, 10);
    console.log(`${src.id}: ${regs.length} takes found: ${regs.map(([a, b], i) => `${i + 1}@${a.toFixed(2)}-${b.toFixed(2)}s`).join(" ")}`);
    pieces = src.takes.map((n) => {
      const r = regs[n - 1];
      if (!r) throw new Error(`${src.id}: take ${n} not found`);
      return { name: `${src.kind}-${src.id}-take${n}`, buf: slice(buf, r[0], r[1], maxSec) };
    });
  } else {
    const r = activeRegions(buf, 0.6);
    const a = r.length ? r[0][0] : 0;
    const b = r.length ? r[r.length - 1][1] : durationOf(buf);
    pieces = [{ name: `${src.kind}-${src.id}`, buf: slice(buf, a, b, maxSec) }];
  }
  for (const p of pieces) {
    const m = await master(highpass(p.buf));
    writeFileSync(join(STAGE, `${p.name}.mp3`), m.mp3);
    total += m.mp3.length;
    clips.push({ kind: src.kind, id: p.name, source: src.id, ms: m.ms });
    console.log(
      `  ${p.name}.mp3  ${(m.ms / 1000).toFixed(2)}s${p.buf.capped ? " (capped)" : ""}  ${m.inLufs.toFixed(1)} -> ${m.outLufs.toFixed(1)} LUFS  peak ${m.peakDb.toFixed(2)} dBFS  limiter ${m.reductionDb.toFixed(1)} dB  ${m.mp3.length} B`,
    );
  }
}
console.log(`total ${clips.length} clips, ${total} bytes`);

// ---- generated manifest ---------------------------------------------------------
const kinds = Object.keys(MAX_SEC);
const q = JSON.stringify;
const lines = [
  "// Generated by scripts/process-sfx.mjs. Do not edit by hand; rerun the script.",
  "",
  'import type { SampleKind } from "./samples";',
  "",
  "/** Where a recorded clip came from, for CREDITS.md and the on-screen credits. */",
  "export interface SfxSource {",
  "  id: string;",
  "  title: string;",
  "  author: string;",
  "  site: string;",
  "  page: string;",
  "  license: \"CC0 1.0\" | \"CC BY 4.0\";",
  "  licenseUrl: string;",
  "  isrc?: string;",
  "}",
  "",
  "export interface SfxClip {",
  "  id: string;",
  "  source: string;",
  "  /** Length of the shipped file in ms (music ducks for this long). */",
  "  ms: number;",
  "  url: string;",
  "}",
  "",
  "export const SFX_SOURCES: Readonly<Record<string, SfxSource>> = {",
  ...SOURCES.map((s) => {
    const fields = { id: s.id, title: s.title, author: s.author, site: s.site, page: s.page, license: s.license, licenseUrl: s.licenseUrl, ...(s.isrc ? { isrc: s.isrc } : {}) };
    const body = Object.entries(fields).map(([k, v]) => `    ${k}: ${q(v)},`);
    return [`  ${q(s.id)}: {`, ...body, "  },"];
  }).flat(),
  "};",
  "",
  "/** Static `new URL(...)` literals so Vite fingerprints and copies each file. */",
  "export const SFX_CLIPS: Readonly<Record<SampleKind, readonly SfxClip[]>> = {",
  ...kinds.flatMap((k) => [
    `  ${k}: [`,
    ...clips
      .filter((c) => c.kind === k)
      .map((c) => `    { id: ${q(c.id)}, source: ${q(c.source)}, ms: ${c.ms}, url: new URL("./sfx/${c.id}.mp3", import.meta.url).href },`),
    "  ],",
  ]),
  "};",
  "",
];
writeFileSync(STAGED_MANIFEST, lines.join("\n"));

// ---- swap in --------------------------------------------------------------------
// Three atomic renames (old clips aside, new clips in, new manifest over the old one). The manifest
// goes last, since its rename replaces clips.ts in one step; if any rename fails (say clips.ts is held
// open on Windows: EPERM), the ones already done are undone in reverse, so the shipped clips and
// clips.ts are both the old ones again. `at` follows each clip set through the renames, so a rollback
// that fails too can say exactly which folder holds which.
const at = { old: existsSync(OUT) ? OUT : null, new: STAGE };
const undo = [];
try {
  if (at.old) {
    renameSync(OUT, OLD);
    at.old = OLD;
    undo.push(() => {
      renameSync(OLD, OUT);
      at.old = OUT;
    });
  }
  renameSync(STAGE, OUT);
  at.new = OUT;
  undo.push(() => {
    faultable("rollback", () => renameSync(OUT, STAGE));
    at.new = STAGE;
  });
  renameSync(STAGED_MANIFEST, MANIFEST);
} catch (err) {
  for (const step of undo.reverse()) {
    try {
      step();
    } catch (undoErr) {
      rollbackFailed = true;
      reportStuck(err, undoErr);
      throw err;
    }
  }
  throw err;
}

/** The swap failed and so did its rollback: say loudly what is where now and how to put the old set back. */
function reportStuck(err, undoErr) {
  const steps = [];
  if (at.new === OUT) steps.push(`delete the folder ${OUT} (the NEW clips)`);
  if (at.old && at.old !== OUT) steps.push(`rename ${at.old} to ${OUT}`);
  steps.push(`delete ${at.new === OUT ? STAGED_MANIFEST : `${at.new} and ${STAGED_MANIFEST}`} (this run's leftovers)`);
  console.error(
    [
      "",
      "!!! process-sfx: SWAP FAILED, THEN ROLLBACK FAILED. The shipped SFX are MIXED; fix by hand before building. !!!",
      `  swap error:     ${err.message}`,
      `  rollback error: ${undoErr.message}`,
      "Where things are now:",
      `  ${MANIFEST}: OLD manifest (never replaced)`,
      `  ${at.new}: NEW clips (this run)`,
      ...(at.old ? [`  ${at.old}: OLD clips (the shipped set)`] : [`  (there were no OLD clips: ${OUT} did not exist before this run)`]),
      `  ${STAGED_MANIFEST}: NEW manifest (this run, unused)`,
      "To restore the old set (close whatever holds these files first):",
      ...steps.map((s, i) => `  ${i + 1}. ${s}`),
      "",
    ].join("\n"),
  );
}

// Swapped in: from here the run has succeeded, whatever happens to the backup.
let leftover = null;
try {
  faultable("cleanup", () => rmSync(OLD, { recursive: true, force: true }));
} catch (err) {
  leftover = err;
}
console.log(`wrote ${readdirSync(OUT).length} files to ${OUT} and clips.ts`);
if (leftover) console.warn(`process-sfx: warning: the new clips and clips.ts are in place, but the backup ${OLD} could not be deleted (${leftover.message}); delete what is left of it by hand.`);
