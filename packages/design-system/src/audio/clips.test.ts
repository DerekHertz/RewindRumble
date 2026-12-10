import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MPEGDecoder } from "mpg123-decoder";
import { describe, expect, it } from "vitest";
import { SFX_CLIPS, SFX_SOURCES } from "./clips";
import { ALL_CLIPS, SAMPLE_KINDS, SFX_ATTRIBUTION_SOURCES, TakePicker } from "./samples";

/**
 * Checks the committed comedy clips themselves: only the picked
 * sources, each credited, MP3 that iOS Safari plays, inside the size budget and
 * levelled the way `scripts/process-sfx.mjs` promises.
 */

const fileOf = (id: string) => fileURLToPath(new URL(`./sfx/${id}.mp3`, import.meta.url));

/** Exactly the picks (source id → takes) in content/local/sfx-audition/PICKS.md. */
const PICKS: Record<string, { kind: string; takes?: number[] }> = {
  "bsb-2721": { kind: "airhorn" },
  "bsb-0236": { kind: "applause" },
  "km-big-hit-1": { kind: "dramatic" },
  "km-der-kleber": { kind: "dramatic" },
  "bsb-0972": { kind: "honk", takes: [4, 8, 10] },
  "wc-ba-dum-bum": { kind: "rimshot", takes: [1, 2, 3, 4] },
  "bsb-0111": { kind: "rip" },
  "bsb-1834": { kind: "rip" },
  "bsb-1855": { kind: "rip" },
  "oga-gastric-distress": { kind: "rip", takes: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
  "bsb-0241": { kind: "toot" },
  "bsb-1031": { kind: "toot" },
  // DER-124: the Goal Bingo row charge (a recorded explosion, not on PICKS.md: picked from the CC0 Red Library).
  "redlib-r09-53": { kind: "boom" },
};

describe("comedy clip manifest", () => {
  it("ships exactly the picked takes, one file per take", () => {
    const want = Object.entries(PICKS).flatMap(([id, p]) => (p.takes ? p.takes.map((n) => `${p.kind}-${id}-take${n}`) : [`${p.kind}-${id}`]));
    expect(ALL_CLIPS.map((c) => c.id).sort()).toEqual(want.sort());
    for (const kind of SAMPLE_KINDS) for (const c of SFX_CLIPS[kind]) expect(c.id.startsWith(`${kind}-`), c.id).toBe(true);
  });

  it("credits every source with title, author, page and an allowed license", () => {
    expect(Object.keys(SFX_SOURCES).sort()).toEqual(Object.keys(PICKS).sort());
    for (const s of Object.values(SFX_SOURCES)) {
      expect(s.title && s.author, s.id).toBeTruthy();
      expect(s.page, s.id).toMatch(/^https:\/\/(bigsoundbank\.com|archive\.org|incompetech\.com|commons\.wikimedia\.org|opengameart\.org)\//);
      expect(s.license === "CC0 1.0" || s.license === "CC BY 4.0", s.id).toBe(true);
      expect(`${s.title} ${s.author} ${s.page}`, s.id).not.toMatch(/mixkit|pixabay|bbc|sonniss|by-nc/i);
    }
    for (const c of ALL_CLIPS) expect(SFX_SOURCES[c.source], c.id).toBeDefined();
    expect(SFX_ATTRIBUTION_SOURCES.map((s) => s.id).sort()).toEqual(["km-big-hit-1", "km-der-kleber"]);
  });
});

describe("committed comedy clip files", () => {
  /** A fresh decoder per file: `reset()` is async, and decoding during it corrupts the WASM heap. */
  async function decode(id: string) {
    const decoder = new MPEGDecoder();
    await decoder.ready;
    try {
      return decoder.decode(new Uint8Array(readFileSync(fileOf(id))));
    } finally {
      decoder.free();
    }
  }

  it("fit the 2 MB budget", () => {
    const total = ALL_CLIPS.reduce((n, c) => n + statSync(fileOf(c.id)).size, 0);
    expect(total).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it("are MPEG audio (plays in Chrome and iOS Safari), trimmed, and as long as the manifest says", async () => {
    for (const c of ALL_CLIPS) {
      const bytes = new Uint8Array(readFileSync(fileOf(c.id)));
      // MPEG-1 Layer III frame sync (lamejs writes no ID3 tag).
      expect(bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0, c.id).toBe(true);
      const { channelData, sampleRate } = await decode(c.id);
      const sec = channelData[0]!.length / sampleRate;
      expect(Math.abs(sec * 1000 - c.ms), c.id).toBeLessThan(30);
      expect(sec, c.id).toBeLessThanOrEqual(4.1);
    }
  });

  it("peak at or under −1 dBFS and sit near −16 LUFS", async () => {
    for (const c of ALL_CLIPS) {
      const { channelData, sampleRate } = await decode(c.id);
      let peak = 0;
      for (const ch of channelData) for (const v of ch) peak = Math.max(peak, Math.abs(v));
      expect(20 * Math.log10(peak), c.id).toBeLessThanOrEqual(-1);
      const loud = integratedLufs(channelData, sampleRate);
      // Dense, bass-heavy rips hit the limiter's 6 dB cap and stay a little under; nothing is louder.
      expect(loud, c.id).toBeLessThanOrEqual(-15.5);
      expect(loud, c.id).toBeGreaterThanOrEqual(-20);
    }
  });
});

describe("TakePicker", () => {
  it("never plays the same take twice in a row and reaches every take", () => {
    const picker = new TakePicker();
    for (const kind of SAMPLE_KINDS) {
      const seen = new Set<string>();
      let prev = "";
      for (let i = 0; i < 200; i++) {
        const take = picker.pick(kind)!;
        if (SFX_CLIPS[kind].length > 1) expect(take.id, kind).not.toBe(prev);
        prev = take.id;
        seen.add(take.id);
      }
      expect(seen.size, kind).toBe(SFX_CLIPS[kind].length);
    }
  });

  it("picks only ready takes, repeats the lone ready one, and returns undefined when none is ready", () => {
    const picker = new TakePicker();
    const [a, b] = SFX_CLIPS.toot;
    expect([0, 1, 2].map(() => picker.pick("toot", (id) => id === a!.id)!.id)).toEqual([a!.id, a!.id, a!.id]);
    expect(picker.pick("toot", () => false)).toBeUndefined();
    // Once both are ready, the take just played is not picked again.
    expect(picker.pick("toot")!.id).toBe(b!.id);
  });
});

/**
 * BS.1770 integrated loudness (K-weighted, gated). mpg123 decodes mono as two identical channels, which
 * matches how the processing script measures mono (as dual mono, the way browsers play it).
 */
function integratedLufs(channels: Float32Array[], sr: number): number {
  const biquad = (x: ArrayLike<number>, b: number[], a: number[]) => {
    const y = new Float64Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = b[0]! * x[i]! + b[1]! * x1 + b[2]! * x2 - a[1]! * y1 - a[2]! * y2;
      x2 = x1; x1 = x[i]!; y2 = y1; y1 = v;
      y[i] = v;
    }
    return y;
  };
  const kWeighted = channels.map((ch) => {
    let K = Math.tan((Math.PI * 1681.974450955533) / sr);
    const Q1 = 0.7071752369554196;
    const Vh = 10 ** (3.999843853973347 / 20);
    const Vb = Vh ** 0.4996667741545416;
    let a0 = 1 + K / Q1 + K * K;
    const shelf = biquad(ch, [(Vh + (Vb * K) / Q1 + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q1 + K * K) / a0], [1, (2 * (K * K - 1)) / a0, (1 - K / Q1 + K * K) / a0]);
    K = Math.tan((Math.PI * 38.13547087602444) / sr);
    const Q2 = 0.5003270373238773;
    a0 = 1 + K / Q2 + K * K;
    return biquad(shelf, [1, -2, 1], [1, (2 * (K * K - 1)) / a0, (1 - K / Q2 + K * K) / a0]);
  });
  const n = kWeighted[0]!.length;
  const blk = Math.min(n, Math.floor(0.4 * sr));
  const hop = Math.max(1, Math.floor(blk / 4));
  const blocks: number[] = [];
  for (let st = 0; st + blk <= n; st += hop) {
    let z = 0;
    for (const d of kWeighted) {
      let m = 0;
      for (let i = st; i < st + blk; i++) m += d[i]! * d[i]!;
      z += m / blk;
    }
    blocks.push(z);
  }
  const L = (z: number) => -0.691 + 10 * Math.log10(Math.max(z, 1e-12));
  const mean = (zs: number[]) => zs.reduce((a, b) => a + b, 0) / zs.length;
  let gated = blocks.filter((z) => L(z) > -70);
  const rel = L(mean(gated)) - 10;
  gated = gated.filter((z) => L(z) > rel);
  return L(mean(gated));
}
