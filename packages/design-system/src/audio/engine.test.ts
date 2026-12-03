import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LATE_PLAY_MS, LIMITER_CEILING, SFX_NAMES, ToyboxSynth, limiterCurve, sfxEngine, type ArcadeSfxName } from "./engine";
import { SFX_CLIPS } from "./clips";
import { ALL_CLIPS, SAMPLE_KINDS } from "./samples";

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
    const src = Object.assign(new FakeScheduled(), { buffer: null as unknown, detune: new FakeParam(), playbackRate: new FakeParam(1) });
    sources.push(src);
    return src;
  }
  /** "Decodes" a clip into a fake buffer tagged with the URL it was fetched from. */
  decodeAudioData(data: ArrayBuffer) {
    const url = new TextDecoder().decode(data);
    return Promise.resolve({ url, duration: 1, length: 48000 });
  }
}

/** Serves every clip URL with its own URL as the body, so a decoded buffer says which file it came from. */
const fakeFetch = vi.fn(async (url: string) => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(url).buffer }));

const clipSources = () => sources.filter((s): s is FakeScheduled & { buffer: { url: string } } => (s as { buffer?: { url?: string } }).buffer?.url !== undefined);

describe("sfxEngine (synth UI blips + recorded comedy clips)", () => {
  const heard: Array<[ArcadeSfxName, number]> = [];
  let off: () => void = () => {};

  beforeAll(async () => {
    vi.stubGlobal("window", { AudioContext: FakeContext });
    vi.stubGlobal("fetch", fakeFetch);
    off = sfxEngine.onPlay((name, ms) => heard.push([name, ms]));
    sfxEngine.unlock();
    await sfxEngine.preload();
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

  it("decodes every clip once on unlock", () => {
    expect(fakeFetch).toHaveBeenCalledTimes(ALL_CLIPS.length);
    expect(new Set(fakeFetch.mock.calls.map(([url]) => url))).toEqual(new Set(ALL_CLIPS.map((c) => c.url)));
  });

  it("plays the picked take's decoded clip at once and reports that take's length", () => {
    for (const kind of SAMPLE_KINDS) {
      heard.length = 0;
      const before = clipSources().length;
      for (let i = 0; i < 30; i++) sfxEngine.play(kind);
      const played = clipSources().slice(before).map((s) => s.buffer.url);
      expect(played, kind).toHaveLength(30);
      const takes = SFX_CLIPS[kind];
      const byUrl = new Map(takes.map((t) => [t.url, t]));
      played.forEach((url, i) => {
        const take = byUrl.get(url);
        expect(take, `${kind} played ${url}`).toBeDefined();
        expect(heard[i]![1]).toBe(take!.ms);
        // Never the same take twice in a row.
        if (takes.length > 1 && i > 0) expect(url, kind).not.toBe(played[i - 1]);
      });
      // Random, so over 30 presses a kind with a few takes is heard with more than one of them.
      if (takes.length > 1) expect(new Set(played).size, kind).toBeGreaterThan(1);
    }
  });

  it("pitch-shifts a clip through playbackRate and stretches its reported length to match", () => {
    heard.length = 0;
    sfxEngine.play("airhorn", { detune: -1200 });
    const src = clipSources().at(-1)! as unknown as { playbackRate: FakeParam };
    expect(src.playbackRate.value).toBeCloseTo(0.5, 6);
    expect(heard[0]![1]).toBeCloseTo(SFX_CLIPS.airhorn[0]!.ms * 2, 6);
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

describe("a press that lands before the clips have decoded", () => {
  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** A fresh engine whose fetches hang until `release()`, so a test controls when decoding finishes. */
  function slowEngine() {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal("window", { AudioContext: FakeContext });
    vi.stubGlobal("fetch", async (url: string) => {
      await gate;
      return fakeFetch(url);
    });
    return { engine: new ToyboxSynth(), release };
  }

  it("still sounds if decoding finishes within LATE_PLAY_MS", async () => {
    vi.useFakeTimers();
    const { engine, release } = slowEngine();
    const before = clipSources().length;
    engine.play("rimshot");
    expect(clipSources().length).toBe(before);
    vi.advanceTimersByTime(LATE_PLAY_MS / 2);
    release();
    await engine.preload();
    expect(clipSources().length).toBe(before + 1);
  });

  it("is dropped if decoding takes longer, instead of firing out of sync with the show", async () => {
    vi.useFakeTimers();
    const { engine, release } = slowEngine();
    const before = clipSources().length;
    engine.play("rimshot");
    vi.advanceTimersByTime(LATE_PLAY_MS + 50);
    release();
    await engine.preload();
    expect(clipSources().length).toBe(before);
    // The next press plays at once.
    engine.play("rimshot");
    expect(clipSources().length).toBe(before + 1);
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

describe("open-source audio licensing", () => {
  const audioDir = fileURLToPath(new URL(".", import.meta.url));
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  const files = walk(audioDir).map((p) => relative(audioDir, p).replaceAll("\\", "/"));

  it("ships only the show music and the picked comedy clips", () => {
    const media = files.filter((f) => /\.(mp3|ogg|wav|m4a|aac|flac|webm)$/i.test(f));
    expect(media.filter((f) => !/^(music|sfx)\//.test(f))).toEqual([]);
    // Every clip file is in the manifest and every manifest entry has its file: nothing unlisted ships.
    expect(media.filter((f) => f.startsWith("sfx/")).sort()).toEqual(ALL_CLIPS.map((c) => `sfx/${c.id}.mp3`).sort());
    expect(files.some((f) => f.startsWith("samples/"))).toBe(false);
  });

  it("mentions no Mixkit asset anywhere in the audio package", () => {
    for (const f of files.filter((f) => /\.(ts|tsx|md)$/.test(f) && !f.endsWith(".test.ts"))) {
      expect(readFileSync(join(audioDir, f), "utf8"), f).not.toMatch(/mixkit/i);
    }
  });
});
