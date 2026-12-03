import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LIMITER_CEILING, SFX_NAMES, limiterCurve, sfxEngine, type ArcadeSfxName } from "./engine";
import { FART_TAKES, FartTakePicker, renderFartSamples, type FartKind } from "./fart";
import { COMEDY_TAKES, TakePicker, type ComedyKind } from "./samples";

/** Mirrors the AudioParam rules browsers enforce, so a bad ramp fails here and not on the TV. */
class FakeParam {
  constructor(public value = 0) {}
  private check(v: number, at: number) {
    if (!Number.isFinite(v) || !Number.isFinite(at)) throw new RangeError(`non-finite automation ${v} @ ${at}`);
  }
  setValueAtTime(v: number, at: number) {
    this.check(v, at);
    return this;
  }
  linearRampToValueAtTime(v: number, at: number) {
    this.check(v, at);
    return this;
  }
  exponentialRampToValueAtTime(v: number, at: number) {
    this.check(v, at);
    if (v <= 0) throw new RangeError(`exponential ramp to ${v}`);
    return this;
  }
  setTargetAtTime(v: number, at: number) {
    this.check(v, at);
    return this;
  }
}

class FakeNode {
  /** Every node this one feeds, so tests can walk the output chain. */
  outputs: unknown[] = [];
  connect<T>(dest: T): T {
    this.outputs.push(dest);
    return dest;
  }
  disconnect() {}
}

class FakeScheduled extends FakeNode {
  started = false;
  stopped = false;
  loop = false;
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
}

const sources: FakeScheduled[] = [];
const shapers: Array<FakeNode & { curve: Float32Array | null; oversample: string }> = [];
const compressors: FakeNode[] = [];

class FakeContext {
  static last: FakeContext | null = null;
  constructor() {
    FakeContext.last = this;
  }
  state = "running";
  currentTime = 0;
  sampleRate = 48000;
  destination = new FakeNode();
  resume = () => Promise.resolve();
  createGain() {
    return Object.assign(new FakeNode(), { gain: new FakeParam(1) });
  }
  createDynamicsCompressor() {
    const comp = Object.assign(new FakeNode(), {
      threshold: new FakeParam(),
      knee: new FakeParam(),
      ratio: new FakeParam(),
      attack: new FakeParam(),
      release: new FakeParam(),
    });
    compressors.push(comp);
    return comp;
  }
  createBiquadFilter() {
    return Object.assign(new FakeNode(), { type: "lowpass", frequency: new FakeParam(), Q: new FakeParam(), gain: new FakeParam() });
  }
  createWaveShaper() {
    const ws = Object.assign(new FakeNode(), { curve: null as Float32Array | null, oversample: "none" });
    shapers.push(ws);
    return ws;
  }
  createDelay() {
    return Object.assign(new FakeNode(), { delayTime: new FakeParam() });
  }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    const data = new Float32Array(length);
    return { length, duration: length / sampleRate, getChannelData: () => data, copyToChannel: (src: Float32Array) => data.set(src) };
  }
  createOscillator() {
    const osc = Object.assign(new FakeScheduled(), { type: "sine", frequency: new FakeParam(440), detune: new FakeParam() });
    sources.push(osc);
    return osc;
  }
  createBufferSource() {
    const src = Object.assign(new FakeScheduled(), { buffer: null as unknown, detune: new FakeParam() });
    sources.push(src);
    return src;
  }
}

const COMEDY = Object.keys(COMEDY_TAKES) as ComedyKind[];

describe("sfxEngine (procedural, offline)", () => {
  const heard: Array<[ArcadeSfxName, number]> = [];
  let off: () => void = () => {};

  beforeAll(() => {
    vi.stubGlobal("window", { AudioContext: FakeContext });
    off = sfxEngine.onPlay((name, ms) => heard.push([name, ms]));
  });
  afterAll(() => {
    off();
    vi.unstubAllGlobals();
  });

  it("plays every sound and reports a positive length for music ducking", () => {
    for (const name of SFX_NAMES) {
      for (let i = 0; i < 6; i++) sfxEngine.play(name, { detune: i * 40 - 100 });
    }
    expect(heard).toHaveLength(SFX_NAMES.length * 6);
    for (const [name, ms] of heard) {
      expect(Number.isFinite(ms), name).toBe(true);
      expect(ms, name).toBeGreaterThan(0);
    }
  });

  it("reports each soundboard take's own length", () => {
    heard.length = 0;
    for (const name of COMEDY) {
      const lengths = new Set<number>(COMEDY_TAKES[name].map((t) => t.ms));
      for (let i = 0; i < 8; i++) sfxEngine.play(name);
      const got = heard.filter(([n]) => n === name).map(([, ms]) => ms);
      expect(got, name).toHaveLength(8);
      got.forEach((ms) => expect(lengths.has(ms), `${name} ${ms}`).toBe(true));
      // Alternating takes means both are heard.
      expect(new Set(got).size, name).toBe(lengths.size);
    }
  });

  it("reports farts at their rendered length, stretched by the pitch shift", () => {
    heard.length = 0;
    for (let i = 0; i < 24; i++) {
      sfxEngine.play("toot");
      sfxEngine.play("rip");
    }
    const toots = heard.filter(([n]) => n === "toot").map(([, ms]) => ms);
    const rips = heard.filter(([n]) => n === "rip").map(([, ms]) => ms);
    // toot takes render 0.36–0.63 s, mega-rip takes 1.68–2.2 s, then ±150 cents of jitter.
    expect(Math.min(...toots)).toBeGreaterThanOrEqual(300);
    expect(Math.max(...toots)).toBeLessThanOrEqual(900);
    expect(Math.min(...rips)).toBeGreaterThanOrEqual(1500);
    expect(Math.max(...rips)).toBeLessThan(2600);
  });

  it("builds every soundboard take as a real node graph with finite automation", () => {
    for (const name of [...COMEDY, "toot", "rip"] as ArcadeSfxName[]) {
      for (let i = 0; i < 4; i++) {
        const before = sources.length;
        sfxEngine.play(name);
        // FakeParam throws on any non-finite or non-positive exponential ramp.
        expect(sources.length - before, name).toBeGreaterThan(0);
      }
    }
    // Brassy / reedy grit goes through bounded, finite waveshaper curves.
    expect(shapers.length).toBeGreaterThan(0);
    for (const { curve } of shapers) {
      expect(curve).not.toBeNull();
      expect(curve!.every((v) => Number.isFinite(v) && Math.abs(v) <= 1 + 1e-6)).toBe(true);
    }
  });

  it("stops every oscillator and looping source it starts", () => {
    const started = sources.filter((s) => s.started);
    expect(started.length).toBeGreaterThan(0);
    const leaks = started.filter((s) => "frequency" in s || s.loop).filter((s) => !s.stopped);
    expect(leaks).toHaveLength(0);
  });

  it("ends the master chain compressor -> safety limiter -> speakers", () => {
    sfxEngine.play("rimshot");
    const ctx = FakeContext.last!;
    const feeds = shapers.filter((s) => s.outputs.includes(ctx.destination));
    expect(feeds).toHaveLength(1);
    const limiter = feeds[0]!;
    // Oversampling's post-shaper filter would ring past the ceiling, so the shaper runs raw.
    expect(limiter.oversample).toBe("none");
    expect(Math.fround(LIMITER_CEILING)).toBe(LIMITER_CEILING);
    expect(Array.from(limiter.curve!).every((v) => Number.isFinite(v) && v >= -0.98 && v <= 0.98)).toBe(true);
    expect(compressors).toHaveLength(1);
    expect(compressors[0]!.outputs).toEqual([limiter]);
    // Nothing else reaches the speakers around the limiter.
    expect(compressors[0]!.outputs.includes(ctx.destination)).toBe(false);
    expect(Math.max(...Array.from(limiter.curve!, Math.abs))).toBeCloseTo(LIMITER_CEILING, 3);
  });

  it("stays silent while muted", () => {
    heard.length = 0;
    sfxEngine.setMuted(true);
    sfxEngine.play("airhorn");
    sfxEngine.setMuted(false);
    expect(heard).toHaveLength(0);
  });
});

/** What a WaveShaperNode outputs for input `x`: inputs past ±1 hold the curve's end values. */
function shape(curve: Float32Array, x: number) {
  const pos = ((Math.min(1, Math.max(-1, x)) + 1) / 2) * (curve.length - 1);
  const i = Math.floor(pos);
  const j = Math.min(curve.length - 1, i + 1);
  return curve[i]! + (curve[j]! - curve[i]!) * (pos - i);
}

describe("master safety limiter", () => {
  const curve = limiterCurve();

  it("clamps extreme peaks (up to ±5.0, e.g. 32 stacked rimshots) strictly below full scale", () => {
    let peak = 0;
    for (let x = -5; x <= 5; x += 0.001) peak = Math.max(peak, Math.abs(shape(curve, x)));
    // LIMITER_CEILING (31/32) is exact in float32, so no rounding tolerance is needed.
    expect(peak).toBeLessThanOrEqual(LIMITER_CEILING);
    expect(curve.every((v) => Math.abs(v) <= 0.98)).toBe(true);
    expect(peak).toBeLessThan(1);
    expect(Math.abs(shape(curve, 5))).toBeLessThanOrEqual(1);
    expect(Math.abs(shape(curve, -5))).toBeLessThanOrEqual(1);
    // Summing 32 full-scale rimshot peaks still lands under the ceiling.
    expect(shape(curve, 32)).toBeLessThanOrEqual(LIMITER_CEILING);
  });

  it("leaves normal levels untouched and stays smooth and monotonic", () => {
    for (const x of [-0.6, -0.25, 0, 0.1, 0.5, 0.69]) expect(shape(curve, x)).toBeCloseTo(x, 3);
    for (let i = 1; i < curve.length; i++) expect(curve[i]!).toBeGreaterThanOrEqual(curve[i - 1]!);
    expect(curve.every((v) => Number.isFinite(v))).toBe(true);
  });
});

/** Deterministic PRNG so waveform checks are reproducible. */
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("acoustic fart takes", () => {
  const SR = 44100;
  const LIMITS: Record<FartKind, [number, number]> = { toot: [0.33, 0.82], rip: [1.64, 2.3] };

  for (const kind of Object.keys(FART_TAKES) as FartKind[]) {
    for (const take of FART_TAKES[kind]) {
      it(`${kind} / ${take} renders a loud, finite, correctly sized waveform`, () => {
        for (let seed = 1; seed <= 6; seed++) {
          const { data, take: got } = renderFartSamples(kind, SR, mulberry32(seed * 977), take);
          expect(got).toBe(take);
          const sec = data.length / SR;
          expect(sec).toBeGreaterThanOrEqual(LIMITS[kind][0]);
          expect(sec).toBeLessThanOrEqual(LIMITS[kind][1]);
          let peak = 0;
          let sum = 0;
          let crossings = 0;
          let finite = true;
          for (let i = 0; i < data.length; i++) {
            const v = data[i]!;
            if (!Number.isFinite(v)) finite = false;
            peak = Math.max(peak, Math.abs(v));
            sum += v * v;
            if (i > 0 && Math.sign(v) !== Math.sign(data[i - 1]!)) crossings++;
          }
          expect(finite).toBe(true);
          expect(peak).toBeCloseTo(0.9, 5);
          // Not silent, and not a sparse click: real sustained energy.
          expect(Math.sqrt(sum / data.length)).toBeGreaterThan(0.05);
          // A buzzing flap, not DC or a pure sine: plenty of zero crossings.
          expect(crossings / sec).toBeGreaterThan(80);
        }
      });
    }
  }

  it("is a different take every press (never the same twice in a row) and covers them all", () => {
    const picker = new FartTakePicker();
    for (const kind of Object.keys(FART_TAKES) as FartKind[]) {
      const seen = new Set<string>();
      let prev = "";
      for (let i = 0; i < 60; i++) {
        const take = picker.pick(kind);
        expect(take).not.toBe(prev);
        prev = take;
        seen.add(take);
      }
      expect(seen.size).toBe(FART_TAKES[kind].length);
    }
  });

  it("is reproducible from the same random source", () => {
    const a = renderFartSamples("rip", SR, mulberry32(42), "couch-shaker").data;
    const b = renderFartSamples("rip", SR, mulberry32(42), "couch-shaker").data;
    expect(a).toEqual(b);
  });
});

describe("TakePicker", () => {
  it("never plays the same take twice in a row", () => {
    const picker = new TakePicker();
    for (const name of COMEDY) {
      let prev = "";
      for (let i = 0; i < 40; i++) {
        const take = picker.pick(name);
        expect(take.id).not.toBe(prev);
        prev = take.id;
      }
    }
  });
});

describe("open-source audio licensing", () => {
  const audioDir = fileURLToPath(new URL(".", import.meta.url));
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  const files = walk(audioDir).map((p) => relative(audioDir, p).replaceAll("\\", "/"));

  it("ships no recorded sound effects, only the CC BY 4.0 show music", () => {
    const media = files.filter((f) => /\.(mp3|ogg|wav|m4a|aac|flac|webm)$/i.test(f));
    expect(media.length).toBeGreaterThan(0);
    media.forEach((f) => expect(f).toMatch(/^music\//));
    expect(files.some((f) => f.startsWith("samples/"))).toBe(false);
  });

  it("synthesizes every sound effect: no fetching or decoding of recorded clips", () => {
    for (const f of ["engine.ts", "fart.ts", "samples.ts", "SoundProvider.tsx"]) {
      const src = readFileSync(join(audioDir, f), "utf8");
      expect(src, f).not.toMatch(/decodeAudioData|fetch\(|new Audio\(|\.(mp3|ogg|wav|m4a)\b/i);
    }
  });

  it("mentions no Mixkit asset anywhere in the audio package", () => {
    for (const f of files.filter((f) => /\.(ts|tsx|md)$/.test(f) && f !== "engine.test.ts" && f !== "music.test.ts")) {
      expect(readFileSync(join(audioDir, f), "utf8"), f).not.toMatch(/mixkit/i);
    }
  });
});
