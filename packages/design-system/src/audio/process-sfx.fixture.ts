/**
 * A stand-in audition folder for `process-sfx.test.ts` (issue #75), so the full-run tests need no
 * real recordings: every source `scripts/process-sfx.mjs` lists gets a synthetic tone file of the
 * same format at the same path, with enough bursts for the picked takes. Nothing here is a
 * recording, so there is nothing to license or credit.
 *
 * The stand-ins cover what the real picks put through the script, so each processing step shows in
 * the output: the last clip of every kind runs past that kind's cap (the real Kleber sting, a rimshot
 * and a gastric take all hit theirs), the rimshot source is stereo Ogg Vorbis, and every other MP3
 * source is 48 kHz with ID3v2 and ID3v1 tags (the rest 44.1 kHz, untagged). `makeAuditionFixture`
 * returns that plan, so a test can check each clip against it.
 *
 * MP3s are encoded with lamejs (the script's own encoder), WAVs are plain 16-bit PCM, and the Ogg
 * Vorbis source comes from `oggVorbis` below: a minimal encoder (one flat floor, one residue book)
 * that libvorbis decodes to a tone wherever a burst is on and to exact silence elsewhere.
 */
import { Mp3Encoder } from "@breezystack/lamejs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// ---- the script's tables ---------------------------------------------------------------------------
export interface AuditionSource {
  id: string;
  kind: string;
  file: string;
  takes?: number[];
  minGap?: number;
}

export interface ScriptTables {
  /** Every audition pick, in the script's order. */
  sources: AuditionSource[];
  /** Each kind's cap in seconds. */
  maxSec: Record<string, number>;
}

/**
 * Reads `SOURCES` and `MAX_SEC` out of the script's text. The script runs on import (it takes a lock
 * and writes files), so it cannot be imported; instead its top-level `const` declarations are parsed
 * with the TypeScript parser and the two tables (with the constants they spread, such as `CC0`) are
 * evaluated on their own. Layout, key order and comments make no difference.
 */
export function readScriptTables(scriptText: string): ScriptTables {
  const file = ts.createSourceFile("process-sfx.mjs", scriptText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const consts = new Map<string, ts.Expression>();
  for (const st of file.statements) {
    if (!ts.isVariableStatement(st) || !(st.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) consts.set(d.name.text, d.initializer);
  }
  // Each wanted table after the constants it refers to.
  const order: string[] = [];
  const need = (name: string) => {
    if (order.includes(name)) return;
    const init = consts.get(name);
    if (!init) throw new Error(`scripts/process-sfx.mjs has no top-level const ${name}`);
    const walk = (n: ts.Node): void => {
      const isKey = (ts.isPropertyAssignment(n.parent) || ts.isPropertyAccessExpression(n.parent)) && n.parent.name === n;
      if (ts.isIdentifier(n) && !isKey && n.text !== name && consts.has(n.text)) need(n.text);
      ts.forEachChild(n, walk);
    };
    walk(init);
    order.push(name);
  };
  need("SOURCES");
  need("MAX_SEC");
  const code = `${order.map((n) => `const ${n} = ${consts.get(n)!.getText(file)};`).join("\n")}\nJSON.stringify({ SOURCES, MAX_SEC })`;
  const { SOURCES, MAX_SEC } = JSON.parse(runInNewContext(code, {}, { timeout: 1000 }) as string) as { SOURCES: unknown; MAX_SEC: unknown };
  if (!Array.isArray(SOURCES) || !SOURCES.length) throw new Error("scripts/process-sfx.mjs: SOURCES is not a non-empty array");
  for (const s of SOURCES as AuditionSource[]) {
    if (typeof s?.id !== "string" || typeof s.kind !== "string" || typeof s.file !== "string") {
      throw new Error(`scripts/process-sfx.mjs: a SOURCES entry lacks id, kind or file: ${JSON.stringify(s)}`);
    }
  }
  return { sources: SOURCES as AuditionSource[], maxSec: MAX_SEC as Record<string, number> };
}

// ---- the plan ------------------------------------------------------------------------------------------
/** One clip the script should cut from the stand-ins. */
export interface PlannedClip {
  /** The script's clip id: `<kind>-<source id>`, plus `-take<n>` for a multi-take source. */
  id: string;
  kind: string;
  /** How long the stand-in's burst sounds, in seconds; past `capSec` for the last clip of each kind. */
  seconds: number;
  capSec: number;
  sampleRate: number;
  channels: number;
}

export interface AuditionFixture {
  dir: string;
  clips: PlannedClip[];
}

const SHORT_TAKE = 0.15;
const SINGLE = 0.5;
/** How far past its kind's cap the last clip of each kind runs. */
const PAST_CAP = 0.5;

interface StandIn {
  source: AuditionSource;
  /** Each burst's length in seconds; silence of `gap` seconds between and around them. */
  bursts: number[];
  gap: number;
  rate: number;
  channels: number;
  tagged: boolean;
}

function plan({ sources, maxSec }: ScriptTables): { standIns: StandIn[]; clips: PlannedClip[] } {
  const lastOfKind = new Map<string, string>();
  const ids = (s: AuditionSource) => (s.takes ? s.takes.map((n) => `${s.kind}-${s.id}-take${n}`) : [`${s.kind}-${s.id}`]);
  for (const s of sources) lastOfKind.set(s.kind, ids(s).at(-1)!);
  const isLong = (id: string, kind: string) => lastOfKind.get(kind) === id;
  let mp3s = 0;
  const standIns: StandIn[] = [];
  const clips: PlannedClip[] = [];
  for (const source of sources) {
    const cap = maxSec[source.kind];
    if (cap === undefined) throw new Error(`MAX_SEC has no cap for kind ${source.kind}`);
    const long = cap + PAST_CAP;
    const isMp3 = source.file.endsWith(".mp3");
    const tagged = isMp3 && mp3s++ % 2 === 0;
    const rate = tagged ? 48_000 : 44_100;
    const channels = source.file.endsWith(".ogg") ? 2 : 1;
    let bursts: number[];
    let gap: number;
    if (source.takes) {
      bursts = Array<number>(Math.max(...source.takes)).fill(SHORT_TAKE);
      for (const n of source.takes) if (isLong(`${source.kind}-${source.id}-take${n}`, source.kind)) bursts[n - 1] = long;
      gap = Math.max(source.minGap ?? 0.25, 0.25) + 0.25;
    } else {
      bursts = [isLong(`${source.kind}-${source.id}`, source.kind) ? long : SINGLE];
      gap = 0.3;
    }
    standIns.push({ source, bursts, gap, rate, channels, tagged });
    const takes = source.takes ?? [1];
    ids(source).forEach((id, i) => clips.push({ id, kind: source.kind, seconds: bursts[takes[i]! - 1]!, capSec: cap, sampleRate: rate, channels }));
  }
  return { standIns, clips };
}

// ---- audio -------------------------------------------------------------------------------------------
function burstWindows({ bursts, gap }: Pick<StandIn, "bursts" | "gap">): [number, number][] {
  let t = gap;
  return bursts.map((on) => {
    const w: [number, number] = [t, t + on];
    t += on + gap;
    return w;
  });
}

const totalSeconds = ({ bursts, gap }: Pick<StandIn, "bursts" | "gap">) => bursts.reduce((s, on) => s + on + gap, gap);

function tone(s: StandIn, hz: number): Float32Array {
  const pcm = new Float32Array(Math.round(totalSeconds(s) * s.rate));
  for (const [a, z] of burstWindows(s)) {
    const s0 = Math.round(a * s.rate);
    const n = Math.round((z - a) * s.rate);
    for (let i = 0; i < n; i++) pcm[s0 + i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / s.rate) * Math.min(1, i / 200, (n - i) / 200);
  }
  return pcm;
}

const toInt16 = (pcm: Float32Array) => Int16Array.from(pcm, (v) => Math.round(v * 32767));

/** An ID3v2.3 tag (title, artist and padding, like a download site's) to go in front of the MPEG frames. */
function id3v2(title: string): Buffer {
  const frame = (id: string, text: string) => {
    const body = Buffer.concat([Buffer.from([0]), Buffer.from(text, "latin1")]);
    const head = Buffer.alloc(10);
    head.write(id, 0);
    head.writeUInt32BE(body.length, 4);
    return Buffer.concat([head, body]);
  };
  const frames = Buffer.concat([frame("TIT2", title), frame("TPE1", "rr75 fixture"), Buffer.alloc(512)]);
  const head = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0]);
  for (let i = 0; i < 4; i++) head[6 + i] = (frames.length >> (7 * (3 - i))) & 0x7f; // syncsafe size
  return Buffer.concat([head, frames]);
}

/** A 128-byte ID3v1 tag for the end of the file. */
function id3v1(title: string): Buffer {
  const tag = Buffer.alloc(128);
  tag.write("TAG", 0);
  tag.write(title.slice(0, 30), 3, "latin1");
  tag[127] = 255;
  return tag;
}

function mp3(s: StandIn, hz: number): Buffer {
  const enc = new Mp3Encoder(1, s.rate, 96);
  const pcm = toInt16(tone(s, hz));
  const parts: Uint8Array[] = [];
  for (let i = 0; i < pcm.length; i += 1152) parts.push(enc.encodeBuffer(pcm.subarray(i, i + 1152)));
  parts.push(enc.flush());
  const frames = Buffer.concat(parts.map((p) => Uint8Array.from(p)));
  return s.tagged ? Buffer.concat([id3v2(s.source.id), frames, id3v1(s.source.id)]) : frames;
}

function wav(s: StandIn, hz: number): Buffer {
  const data = Buffer.from(toInt16(tone(s, hz)).buffer);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(s.rate, 24);
  h.writeUInt32LE(s.rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// ---- a minimal Ogg Vorbis encoder ----------------------------------------------------------------
/** Vorbis packs bits least significant first. */
class BitWriter {
  private bytes: number[] = [];
  private bit = 0;
  write(value: number, bits: number) {
    for (let i = 0; i < bits; i++) {
      if (this.bit === 0) this.bytes.push(0);
      if (Math.floor(value / 2 ** i) % 2) this.bytes[this.bytes.length - 1] |= 1 << this.bit;
      this.bit = (this.bit + 1) % 8;
    }
    return this;
  }
  /** A Huffman codeword goes root first, i.e. most significant bit first. */
  codeword(code: number, len: number) {
    for (let i = len - 1; i >= 0; i--) this.write((code >> i) & 1, 1);
    return this;
  }
  text(s: string) {
    for (const c of s) this.write(c.charCodeAt(0), 8);
    return this;
  }
  done() {
    return Uint8Array.from(this.bytes);
  }
}

/** Vorbis's float32: 21-bit mantissa, 10-bit exponent biased by 788, sign on top. Integers only here. */
const vorbisFloat = (v: number) => (v < 0 ? 0x80000000 : 0) + (788 << 21) + Math.abs(v);

const BLOCK = 256; // both block sizes, so every packet after the first adds BLOCK / 2 samples
const HALF = BLOCK / 2;
/** The MDCT bin each channel's burst lights up: about ((bin + 0.5) / 256) * 44.1 kHz, so 1.1 and 1.8 kHz. */
const BINS = [6, 10];

function oggPage(packets: Uint8Array[], flags: number, granule: number, seq: number): Buffer {
  const lacing = packets.flatMap((p) => [...Array<number>(Math.floor(p.length / 255)).fill(255), p.length % 255]);
  const head = Buffer.alloc(27 + lacing.length);
  head.write("OggS", 0);
  head[5] = flags;
  head.writeBigUInt64LE(BigInt(granule), 6);
  head.writeUInt32LE(0x7272, 14); // stream serial
  head.writeUInt32LE(seq, 18);
  head[26] = lacing.length;
  lacing.forEach((l, i) => (head[27 + i] = l));
  const page = Buffer.concat([head, ...packets]);
  let crc = 0;
  for (const byte of page) {
    crc ^= byte << 24;
    for (let k = 0; k < 8; k++) crc = crc & 0x80000000 ? ((crc << 1) ^ 0x04c11db7) >>> 0 : (crc << 1) >>> 0;
  }
  page.writeUInt32LE(crc, 22);
  return page;
}

/** A Vorbis stream at the stand-in's rate and channel count: one tone per channel inside each burst, digital silence outside. */
function oggVorbis(s: StandIn): Buffer {
  const id = new BitWriter().write(1, 8).text("vorbis").write(0, 32).write(s.channels, 8).write(s.rate, 32);
  id.write(0, 32).write(0, 32).write(0, 32).write(Math.log2(BLOCK), 4).write(Math.log2(BLOCK), 4).write(1, 1);
  const comment = new BitWriter().write(3, 8).text("vorbis").write(4, 32).text("rr75").write(0, 32).write(1, 1);

  const setup = new BitWriter().write(5, 8).text("vorbis").write(1, 8); // 2 codebooks
  // Book 0, the residue class book: 2 one-bit entries, no values.
  setup.write(0x564342, 24).write(1, 16).write(2, 24).write(0, 1).write(0, 1).write(0, 5).write(0, 5).write(0, 4);
  // Book 1, the residue values: 16 four-bit entries, entry i is the value i - 8.
  setup.write(0x564342, 24).write(1, 16).write(16, 24).write(0, 1).write(0, 1);
  for (let i = 0; i < 16; i++) setup.write(3, 5);
  setup.write(1, 4).write(vorbisFloat(-8), 32).write(vorbisFloat(1), 32).write(3, 4).write(0, 1);
  for (let i = 0; i < 16; i++) setup.write(i, 4);
  setup.write(0, 6).write(0, 16); // 1 (unused) time-domain transform
  // 1 floor, type 1, with no partitions: a straight line between the two end posts, 0 and HALF.
  setup.write(0, 6).write(1, 16).write(0, 5).write(0, 2).write(Math.log2(HALF), 4);
  // 1 residue, type 1, over all HALF bins in partitions of 8, every partition class 0 = book 1 in pass 0.
  setup.write(0, 6).write(1, 16).write(0, 24).write(HALF, 24).write(7, 24).write(0, 6).write(0, 8).write(1, 3).write(0, 1).write(1, 8);
  // 1 mapping (1 submap for every channel, no coupling, floor 0, residue 0) and 1 short-block mode.
  setup.write(0, 6).write(0, 16).write(0, 1).write(0, 1).write(0, 2).write(0, 8).write(0, 8).write(0, 8);
  setup.write(0, 6).write(0, 1).write(0, 16).write(0, 16).write(0, 8).write(1, 1);

  const windows = burstWindows(s);
  const frames = Math.ceil((totalSeconds(s) * s.rate) / HALF) + 1;
  const audio: Uint8Array[] = [];
  for (let f = 0; f < frames; f++) {
    // Packet f's block is centred on sample f * HALF of the output.
    const t = (f * HALF) / s.rate;
    const on = windows.some(([a, z]) => t >= a && t < z);
    const p = new BitWriter().write(0, 1); // audio packet; mode 0 takes no bits
    if (!on) {
      for (let c = 0; c < s.channels; c++) p.write(0, 1); // floor unused: every channel is silent this block
      audio.push(p.done());
      continue;
    }
    for (let c = 0; c < s.channels; c++) p.write(1, 1).write(220, 8).write(220, 8); // a flat floor per channel
    // Residue type 1: per partition, every channel's class word, then every channel's 8 values.
    for (let part = 0; part < HALF / 8; part++) {
      for (let c = 0; c < s.channels; c++) p.codeword(0, 1); // class 0
      for (let c = 0; c < s.channels; c++) {
        for (let k = 0; k < 8; k++) p.codeword(part * 8 + k === BINS[c % BINS.length] ? 15 : 8, 4); // 7 at the bin, 0 elsewhere
      }
    }
    audio.push(p.done());
  }

  const pages = [oggPage([id.done()], 0x02, 0, 0), oggPage([comment.done(), setup.done()], 0, 0, 1)];
  for (let i = 0, seq = 2; i < audio.length; i += 200, seq++) {
    const last = Math.min(i + 200, audio.length) - 1;
    pages.push(oggPage(audio.slice(i, last + 1), last === audio.length - 1 ? 0x04 : 0, last * HALF, seq));
  }
  return Buffer.concat(pages);
}

/**
 * Makes a fresh folder under `parent` holding a stand-in for every source in `tables`, and returns it
 * with the clips the script should cut from it. If any stand-in cannot be written, the folder is
 * removed before the error is rethrown, so a failed setup leaves nothing behind.
 */
export function makeAuditionFixture(tables: ScriptTables, parent = tmpdir()): AuditionFixture {
  const dir = mkdtempSync(join(parent, "rr-sfx-fixture-"));
  try {
    const { standIns, clips } = plan(tables);
    standIns.forEach((s, i) => {
      const path = join(dir, s.source.file);
      const hz = 300 + 70 * i;
      let bytes: Buffer;
      if (s.source.file.endsWith(".mp3")) bytes = mp3(s, hz);
      else if (s.source.file.endsWith(".wav")) bytes = wav(s, hz);
      else if (s.source.file.endsWith(".ogg")) bytes = oggVorbis(s);
      else throw new Error(`no fixture writer for ${s.source.file}`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    });
    return { dir, clips };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}
