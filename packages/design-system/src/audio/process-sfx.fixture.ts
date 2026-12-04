/**
 * A stand-in audition folder for `process-sfx.test.ts` (issue #75), so the full-run tests need no
 * real recordings: every source `scripts/process-sfx.mjs` lists gets a synthetic tone file of the
 * same format at the same path, with enough bursts for the picked takes. Nothing here is a
 * recording, so there is nothing to license or credit.
 *
 * MP3s are encoded with lamejs (the script's own encoder), WAVs are plain 16-bit PCM, and the one
 * Ogg Vorbis source comes from `oggVorbis` below: a minimal encoder (one flat floor, one residue
 * book) that libvorbis decodes to a tone wherever a burst is on and to exact silence elsewhere.
 */
import { Mp3Encoder } from "@breezystack/lamejs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const RATE = 44_100;

/** A burst pattern: `count` tones of `on` seconds, `gap` seconds of silence between and around them. */
interface Bursts {
  count: number;
  on: number;
  gap: number;
}

/** One burst for a single clip; for a multi-take source, at least as many as its highest take, spaced past its split gap. */
function burstsFor(takes: number[] | undefined, minGap: number | undefined): Bursts {
  if (!takes) return { count: 1, on: 0.5, gap: 0.3 };
  return { count: Math.max(...takes), on: 0.15, gap: Math.max(minGap ?? 0.25, 0.25) + 0.25 };
}

function burstWindows({ count, on, gap }: Bursts): [number, number][] {
  return Array.from({ length: count }, (_, i) => [gap + i * (on + gap), gap + i * (on + gap) + on]);
}

function tone(b: Bursts, hz: number): Float32Array {
  const pcm = new Float32Array(Math.round((b.gap + b.count * (b.on + b.gap)) * RATE));
  for (const [a, z] of burstWindows(b)) {
    const s0 = Math.round(a * RATE);
    const n = Math.round((z - a) * RATE);
    for (let i = 0; i < n; i++) pcm[s0 + i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE) * Math.min(1, i / 200, (n - i) / 200);
  }
  return pcm;
}

const toInt16 = (pcm: Float32Array) => Int16Array.from(pcm, (v) => Math.round(v * 32767));

function mp3(pcm: Float32Array): Buffer {
  const enc = new Mp3Encoder(1, RATE, 96);
  const s = toInt16(pcm);
  const parts: Uint8Array[] = [];
  for (let i = 0; i < s.length; i += 1152) parts.push(enc.encodeBuffer(s.subarray(i, i + 1152)));
  parts.push(enc.flush());
  return Buffer.concat(parts.map((p) => Uint8Array.from(p)));
}

function wav(pcm: Float32Array): Buffer {
  const data = Buffer.from(toInt16(pcm).buffer);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28);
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
const BIN = 6; // the one MDCT bin a burst lights up: about (6.5 / 256) * 44.1 kHz = 1.1 kHz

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

/** One mono Vorbis stream at 44.1 kHz: a ~1.1 kHz tone inside each burst window, digital silence outside. */
function oggVorbis(b: Bursts): Buffer {
  const id = new BitWriter().write(1, 8).text("vorbis").write(0, 32).write(1, 8).write(RATE, 32);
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
  // 1 mapping (1 submap, no coupling, floor 0, residue 0) and 1 short-block mode.
  setup.write(0, 6).write(0, 16).write(0, 1).write(0, 1).write(0, 2).write(0, 8).write(0, 8).write(0, 8);
  setup.write(0, 6).write(0, 1).write(0, 16).write(0, 16).write(0, 8).write(1, 1);

  const windows = burstWindows(b);
  const frames = Math.ceil(((b.gap + b.count * (b.on + b.gap)) * RATE) / HALF) + 1;
  const audio: Uint8Array[] = [];
  for (let f = 0; f < frames; f++) {
    // Packet f's block is centred on sample f * HALF of the output.
    const t = (f * HALF) / RATE;
    const on = windows.some(([a, z]) => t >= a && t < z);
    const p = new BitWriter().write(0, 1); // audio packet; mode 0 takes no bits
    if (!on) {
      audio.push(p.write(0, 1).done()); // floor unused: the channel is silent this block
      continue;
    }
    p.write(1, 1).write(220, 8).write(220, 8); // a flat floor
    for (let part = 0; part < HALF / 8; part++) {
      p.codeword(0, 1); // class 0
      for (let k = 0; k < 8; k++) p.codeword(part * 8 + k === BIN ? 15 : 8, 4); // 7 at BIN, 0 elsewhere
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
 * Writes a stand-in for every source the script at `script` lists into `dir` and returns `dir`.
 * The list is read from the script's SOURCES table, so a pick added there gets a stand-in too.
 */
export function writeAuditionFixture(script: string, dir: string): string {
  const src = readFileSync(script, "utf8");
  const sources = [...src.matchAll(/\{ id: "[^"]+", kind: "[^"]+", file: "([^"]+)"(?:, takes: \[([\d, ]+)\])?(?:, minGap: ([\d.]+))?/g)];
  if (!sources.length) throw new Error(`no SOURCES entries found in ${script}`);
  sources.forEach(([, file, takes, minGap], i) => {
    const b = burstsFor(takes?.split(",").map(Number), minGap === undefined ? undefined : Number(minGap));
    const path = join(dir, file!);
    mkdirSync(dirname(path), { recursive: true });
    const hz = 300 + 70 * i;
    if (file!.endsWith(".mp3")) writeFileSync(path, mp3(tone(b, hz)));
    else if (file!.endsWith(".wav")) writeFileSync(path, wav(tone(b, hz)));
    else if (file!.endsWith(".ogg")) writeFileSync(path, oggVorbis(b));
    else throw new Error(`no fixture writer for ${file}`);
  });
  return dir;
}
