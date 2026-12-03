import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SFX_NAMES, sfxEngine, type ArcadeSfxName } from "./engine";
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
  connect<T>(dest: T): T {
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

class FakeContext {
  state = "running";
  currentTime = 0;
  sampleRate = 48000;
  destination = new FakeNode();
  resume = () => Promise.resolve();
  createGain() {
    return Object.assign(new FakeNode(), { gain: new FakeParam(1) });
  }
  createDynamicsCompressor() {
    return Object.assign(new FakeNode(), {
      threshold: new FakeParam(),
      knee: new FakeParam(),
      ratio: new FakeParam(),
      attack: new FakeParam(),
      release: new FakeParam(),
    });
  }
  createBiquadFilter() {
    return Object.assign(new FakeNode(), { type: "lowpass", frequency: new FakeParam(), Q: new FakeParam(), gain: new FakeParam() });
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
    for (let i = 0; i < 10; i++) {
      sfxEngine.play("toot");
      sfxEngine.play("rip");
    }
    const toots = heard.filter(([n]) => n === "toot").map(([, ms]) => ms);
    const rips = heard.filter(([n]) => n === "rip").map(([, ms]) => ms);
    // toot renders 0.30–0.52 s and rip 0.95–1.55 s, then ±150 cents of jitter.
    expect(Math.min(...toots)).toBeGreaterThan(250);
    expect(Math.max(...toots)).toBeLessThan(600);
    expect(Math.min(...rips)).toBeGreaterThan(850);
    expect(Math.max(...rips)).toBeLessThan(1700);
  });

  it("stops every oscillator and looping source it starts", () => {
    const started = sources.filter((s) => s.started);
    expect(started.length).toBeGreaterThan(0);
    const leaks = started.filter((s) => "frequency" in s || s.loop).filter((s) => !s.stopped);
    expect(leaks).toHaveLength(0);
  });

  it("stays silent while muted", () => {
    heard.length = 0;
    sfxEngine.setMuted(true);
    sfxEngine.play("airhorn");
    sfxEngine.setMuted(false);
    expect(heard).toHaveLength(0);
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

  it("mentions no Mixkit asset anywhere in the audio package", () => {
    for (const f of files.filter((f) => /\.(ts|tsx|md)$/.test(f) && f !== "engine.test.ts" && f !== "music.test.ts")) {
      expect(readFileSync(join(audioDir, f), "utf8"), f).not.toMatch(/mixkit/i);
    }
  });
});
