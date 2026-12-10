import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIP_RETRY_BASE_MS, HELD_STAGGER_MS, LATE_PLAY_MS, LIMITER_CEILING, MAX_HELD_PER_KIND, SFX_NAMES, ToyboxSynth, limiterCurve, sfxEngine, type ArcadeSfxName } from "./engine";
import { SFX_CLIPS } from "./clips";
import { ALL_CLIPS, SAMPLE_KINDS, type SampleKind } from "./samples";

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

  it("DER-111: a press that names a take always plays that take (the row boom is the Big Hit, never the sting)", () => {
    const take = SFX_CLIPS.dramatic[0]!;
    const before = clipSources().length;
    for (let i = 0; i < 6; i++) sfxEngine.play("dramatic", { take: take.id });
    expect(clipSources().slice(before).map((s) => s.buffer.url)).toEqual(Array(6).fill(take.url));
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

/**
 * A fresh engine on a context and network the test drives by hand: every fetch hangs until
 * `serve(url)` / `fail(url)`, and a suspended context stays suspended until `resume()`.
 */
function rig({ suspended = false, state = suspended ? "suspended" : "running" }: { suspended?: boolean; state?: string } = {}) {
  const fetches = new Map<string, Array<{ ok: () => void; fail: (status: number) => void }>>();
  const fetchCount = (url: string) => fetches.get(url)?.length ?? 0;
  const resumers: Array<() => void> = [];
  const handlers = new Map<string, () => void>();
  const added: string[] = [];
  const removed: string[] = [];
  let resumeCalls = 0;
  let ctx: Ctx | null = null;
  class Ctx extends FakeContext {
    state = state;
    private stateListeners: Array<() => void> = [];
    constructor() {
      super();
      ctx = this;
    }
    addEventListener(e: string, fn: () => void) {
      if (e === "statechange") this.stateListeners.push(fn);
    }
    /** What the browser does on its own, e.g. iOS interrupting audio for a call and later letting it run again. */
    setState(next: string) {
      this.state = next;
      this.stateListeners.forEach((fn) => fn());
    }
    resume = () => {
      resumeCalls++;
      return new Promise<void>((r) =>
        resumers.push(() => {
          this.setState("running");
          r();
        }),
      );
    };
  }
  vi.stubGlobal("window", {
    AudioContext: Ctx,
    addEventListener: (e: string, fn: () => void) => {
      added.push(e);
      handlers.set(e, fn);
    },
    removeEventListener: (e: string) => removed.push(e),
  });
  vi.stubGlobal("fetch", (url: string) => {
    return new Promise((resolve) => {
      const list = fetches.get(url) ?? [];
      list.push({
        ok: () => resolve({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(url).buffer }),
        fail: (status) => resolve({ ok: false, status, arrayBuffer: async () => new ArrayBuffer(0) }),
      });
      fetches.set(url, list);
    });
  });
  const engine = new ToyboxSynth();
  const heard: Array<[ArcadeSfxName, number]> = [];
  engine.onPlay((name, ms) => heard.push([name, ms]));
  const first = sources.length;
  const latest = (url: string) => {
    const f = fetches.get(url)?.at(-1);
    if (!f) throw new Error(`no fetch for ${url}`);
    return f;
  };
  return {
    engine,
    heard,
    handlers,
    resumeCalls: () => resumeCalls,
    /** The engine's context (created on its first unlock, preload or press). */
    ctx: () => {
      if (!ctx) throw new Error("no context yet");
      return ctx;
    },
    added,
    removed,
    fetchCount,
    serve: (...urls: string[]) => urls.forEach((u) => latest(u).ok()),
    fail: (url: string, status = 503) => latest(url).fail(status),
    /** Serves every clip URL fetched so far except `skip`. */
    serveAllBut: (...skip: string[]) => ALL_CLIPS.filter((c) => !skip.includes(c.url) && fetchCount(c.url)).forEach((c) => latest(c.url).ok()),
    resume: () => resumers.splice(0).forEach((r) => r()),
    /** Clip URLs started on this rig's engine, in order. */
    played: (kind?: SampleKind) => {
      const urls = kind ? new Set(SFX_CLIPS[kind].map((c) => c.url)) : null;
      return clipSources()
        .filter((s) => sources.indexOf(s) >= first && s.started)
        .map((s) => s.buffer.url)
        .filter((u) => !urls || urls.has(u));
    },
  };
}

/** Lets resolved fetches and decodes run their continuations (setImmediate is left real). */
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

/** A rig plus the start times (ms since the rig was made) of every sound it reports. */
function timed() {
  const r = rig();
  const t0 = Date.now();
  const at: number[] = [];
  r.engine.onPlay(() => at.push(Date.now() - t0));
  const clock = () => Date.now() - t0;
  /** Moves the clock to `ms` since the rig was made, firing due timers on the way. */
  const to = (ms: number) => vi.advanceTimersByTime(ms - clock());
  return { ...r, at, clock, to };
}
const gaps = (at: number[]) => at.slice(1).map((t, i) => t - at[i]!);

describe("comedy pad timing and take loading (Codex #60 review)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const AIRHORN = SFX_CLIPS.airhorn[0]!.url;
  const [TOOT_A, TOOT_B] = SFX_CLIPS.toot.map((c) => c.url) as [string, string];

  it("plays a pad once its own kind decodes, while another kind's fetch is still stalled", async () => {
    const r = rig();
    r.engine.unlock();
    r.engine.play("airhorn");
    vi.advanceTimersByTime(100);
    r.serveAllBut(TOOT_A, TOOT_B);
    await settle();
    expect(r.played("airhorn")).toEqual([AIRHORN]);
    expect(r.heard.map(([n]) => n)).toEqual(["airhorn"]);
    vi.advanceTimersByTime(350);
    r.serve(TOOT_A, TOOT_B);
    await settle();
    expect(r.played("airhorn")).toHaveLength(1);
  });

  it("drops a press made before unlock once the context resumes past LATE_PLAY_MS", async () => {
    const r = rig({ suspended: true });
    r.engine.play("airhorn");
    vi.advanceTimersByTime(100);
    r.serveAllBut();
    await settle();
    // Decoded, but the context is still suspended: nothing may be scheduled yet.
    expect(r.played()).toEqual([]);
    vi.advanceTimersByTime(1900);
    r.resume();
    await settle();
    expect(r.played()).toEqual([]);
    expect(r.heard).toEqual([]);
  });

  it("plays a pre-unlock press when the context resumes within LATE_PLAY_MS", async () => {
    const r = rig({ suspended: true });
    r.engine.play("airhorn");
    vi.advanceTimersByTime(100);
    r.serveAllBut();
    await settle();
    expect(r.played()).toEqual([]);
    vi.advanceTimersByTime(100);
    r.resume();
    await settle();
    expect(r.played()).toEqual([AIRHORN]);
    expect(r.heard.map(([n]) => n)).toEqual(["airhorn"]);
  });

  it("picks only among decoded takes, and never repeats one when two are ready", async () => {
    const r = rig();
    r.engine.unlock();
    r.serveAllBut(TOOT_B);
    await settle();
    for (let i = 1; i <= 3; i++) {
      r.engine.play("toot");
      // Each press sounds at once, with the only decoded take.
      expect(r.played("toot")).toEqual(Array(i).fill(TOOT_A));
    }
    r.serve(TOOT_B);
    await settle();
    for (let i = 0; i < 8; i++) r.engine.play("toot");
    const next = r.played("toot").slice(3);
    expect(next).toHaveLength(8);
    expect(new Set(next)).toEqual(new Set([TOOT_A, TOOT_B]));
    next.forEach((u, i) => i > 0 && expect(u).not.toBe(next[i - 1]));
  });

  it("keeps a kind playing when one take fails, and retries that take on a later unlock after a backoff", async () => {
    const r = rig();
    r.engine.unlock();
    r.serveAllBut(TOOT_B);
    r.fail(TOOT_B, 503);
    await settle();
    for (let i = 0; i < 3; i++) r.engine.play("toot");
    expect(r.played("toot")).toEqual([TOOT_A, TOOT_A, TOOT_A]);
    expect(r.heard.filter(([n]) => n === "toot")).toHaveLength(3);
    // An unlock inside the backoff does not hammer the server.
    r.engine.unlock();
    expect(r.fetchCount(TOOT_B)).toBe(1);
    vi.advanceTimersByTime(CLIP_RETRY_BASE_MS);
    r.engine.unlock();
    expect(r.fetchCount(TOOT_B)).toBe(2);
    r.serve(TOOT_B);
    await settle();
    r.engine.play("toot");
    r.engine.play("toot");
    expect(new Set(r.played("toot").slice(3))).toEqual(new Set([TOOT_A, TOOT_B]));
  });

  it("does not report a press that never sounds (so the music does not duck)", async () => {
    const r = rig();
    r.engine.unlock();
    r.serveAllBut(AIRHORN);
    r.fail(AIRHORN, 503);
    await settle();
    r.engine.play("airhorn");
    vi.advanceTimersByTime(LATE_PLAY_MS + 10);
    await settle();
    expect(r.played("airhorn")).toEqual([]);
    expect(r.heard).toEqual([]);
  });

  it("removes the gesture listeners once an async resume leaves the context running", async () => {
    const r = rig({ suspended: true });
    r.engine.installUnlockListeners();
    expect([...r.handlers.keys()].sort()).toEqual(["keydown", "pointerdown", "touchend"]);
    r.handlers.get("pointerdown")!();
    expect(r.removed).toEqual([]);
    r.resume();
    await settle();
    expect(r.removed.sort()).toEqual(["keydown", "pointerdown", "touchend"]);
    expect(r.engine.getSettings().unlocked).toBe(true);
  });
});

describe("comedy pads under iOS interruptions, mutes, spam and stalls (Codex #60 edge review, round 2)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const AIRHORN = SFX_CLIPS.airhorn[0]!.url;
  const RIMSHOTS = SFX_CLIPS.rimshot.map((c) => c.url);
  const [TOOT_A, TOOT_B] = SFX_CLIPS.toot.map((c) => c.url) as [string, string];

  /** A rig whose every clip has decoded on a running context. */
  async function loaded(opts?: Parameters<typeof rig>[0]) {
    const r = rig(opts);
    r.engine.unlock();
    r.serveAllBut();
    await settle();
    return r;
  }

  it("resumes an iOS-interrupted context from a fresh gesture, then plays the held press", async () => {
    const r = await loaded();
    r.ctx().setState("interrupted");
    const before = r.resumeCalls();
    r.engine.play("airhorn");
    r.engine.unlock();
    expect(r.resumeCalls()).toBeGreaterThan(before);
    expect(r.played()).toEqual([]);
    vi.advanceTimersByTime(100);
    r.resume();
    await settle();
    expect(r.played()).toEqual([AIRHORN]);
    expect(r.heard.map(([n]) => n)).toEqual(["airhorn"]);
  });

  it("unlocks a context that starts out interrupted, like one that starts suspended", async () => {
    const r = rig({ state: "interrupted" });
    r.engine.unlock();
    expect(r.resumeCalls()).toBe(1);
    r.resume();
    await settle();
    expect(r.engine.getSettings().unlocked).toBe(true);
  });

  it("plays a press held through an interruption when the browser lets the context run again", async () => {
    const r = await loaded();
    r.ctx().setState("interrupted");
    r.engine.play("airhorn");
    vi.advanceTimersByTime(100);
    r.ctx().setState("running");
    expect(r.played()).toEqual([AIRHORN]);
  });

  it("drops a held press when the engine is muted before its clip decodes (no sound, no music duck)", async () => {
    const r = rig();
    r.engine.unlock();
    r.engine.play("airhorn");
    vi.advanceTimersByTime(50);
    r.engine.setMuted(true);
    vi.advanceTimersByTime(50);
    r.serveAllBut();
    await settle();
    expect(r.played()).toEqual([]);
    expect(r.heard).toEqual([]);
    // Unmuting does not bring a cancelled press back.
    r.engine.setMuted(false);
    await settle();
    expect(r.played()).toEqual([]);
  });

  it("drops a held press whose caller no longer wants it when it could start (the /tv room mute)", async () => {
    const r = rig();
    r.engine.unlock();
    let tvMuted = false;
    r.engine.play("airhorn", { canSound: () => !tvMuted });
    vi.advanceTimersByTime(50);
    tvMuted = true;
    r.serveAllBut();
    await settle();
    expect(r.played()).toEqual([]);
    expect(r.heard).toEqual([]);
    // The same gate on a press that can sound at once.
    r.engine.play("airhorn", { canSound: () => false });
    expect(r.played()).toEqual([]);
    tvMuted = false;
    r.engine.play("airhorn", { canSound: () => !tvMuted });
    expect(r.played()).toEqual([AIRHORN]);
  });

  it("keeps one resume() in flight while autoplay is blocked: 10 Hz presses for 20 minutes", async () => {
    const r = rig({ suspended: true });
    void r.engine.preload();
    r.serveAllBut();
    await settle();
    for (let i = 0; i < 10 * 60 * 20; i++) {
      r.engine.play("rimshot");
      vi.advanceTimersByTime(100);
    }
    expect(r.resumeCalls()).toBe(1);
    expect(r.played()).toEqual([]);
    // A gesture still asks again (browsers grant the resume only inside one), and the next press sounds.
    r.engine.unlock();
    expect(r.resumeCalls()).toBe(2);
    r.resume();
    await settle();
    r.engine.play("rimshot");
    expect(r.played("rimshot").length).toBeGreaterThanOrEqual(1);
  });

  it("holds at most MAX_HELD_PER_KIND presses per kind behind a stalled download, the latest ones", async () => {
    const r = rig();
    r.engine.unlock();
    r.serveAllBut(AIRHORN, ...RIMSHOTS);
    await settle();
    const all = vi.spyOn(Promise, "all");
    for (let i = 0; i < 100; i++) {
      r.engine.play("airhorn", { detune: i === 99 ? -1200 : 0 });
      r.engine.play("rimshot");
    }
    // No per-press waiter on the stalled loads.
    expect(all).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    r.serve(AIRHORN, ...RIMSHOTS);
    await settle();
    // Pressed in one instant, the kept presses start HELD_STAGGER_MS apart.
    vi.advanceTimersByTime((MAX_HELD_PER_KIND - 1) * HELD_STAGGER_MS);
    expect(r.played("airhorn")).toEqual(Array(MAX_HELD_PER_KIND).fill(AIRHORN));
    expect(r.played("rimshot")).toHaveLength(MAX_HELD_PER_KIND);
    expect(r.heard).toHaveLength(2 * MAX_HELD_PER_KIND);
    // The newest presses are the ones kept: the very last asked for an octave down.
    expect(r.heard.filter(([n]) => n === "airhorn").at(-1)![1]).toBeCloseTo(SFX_CLIPS.airhorn[0]!.ms * 2, 6);
  });

  it("retries a failed take in the background on a press once its backoff expires, while a sibling plays", async () => {
    const r = rig();
    r.engine.unlock();
    r.serveAllBut(TOOT_B);
    r.fail(TOOT_B, 503);
    await settle();
    r.engine.play("toot");
    expect(r.fetchCount(TOOT_B)).toBe(1);
    vi.advanceTimersByTime(CLIP_RETRY_BASE_MS);
    r.engine.play("toot");
    expect(r.played("toot")).toEqual([TOOT_A, TOOT_A]);
    expect(r.fetchCount(TOOT_B)).toBe(2);
    r.serve(TOOT_B);
    await settle();
    r.engine.play("toot");
    r.engine.play("toot");
    expect(new Set(r.played("toot").slice(2))).toEqual(new Set([TOOT_A, TOOT_B]));
  });
});

describe("comedy pads after an interruption and under quick repeats (Codex #60 re-check, round 3)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const AIRHORN = SFX_CLIPS.airhorn[0]!.url;
  const GESTURES = ["keydown", "pointerdown", "touchend"];
  const count = (events: string[]) => events.length / GESTURES.length;

  it("re-arms the gesture listeners when the context is interrupted after the first unlock, and a tap resumes it", async () => {
    const r = rig();
    const teardown = r.engine.installUnlockListeners();
    r.engine.unlock();
    r.serveAllBut();
    await settle();
    expect(count(r.added)).toBe(1);
    expect(count(r.removed)).toBe(1);

    // iOS takes the audio away (a call): only a fresh gesture can start it again.
    r.ctx().setState("interrupted");
    expect(count(r.added)).toBe(2);
    expect(r.added.slice(-3).sort()).toEqual(GESTURES);
    // More state churn while armed adds nothing.
    r.ctx().setState("suspended");
    r.ctx().setState("interrupted");
    expect(count(r.added)).toBe(2);

    r.engine.play("airhorn");
    const before = r.resumeCalls();
    r.handlers.get("pointerdown")!();
    expect(r.resumeCalls()).toBe(before + 1);
    vi.advanceTimersByTime(100);
    r.resume();
    await settle();
    expect(r.played("airhorn")).toEqual([AIRHORN]);
    // Running again: the listeners come off, once each.
    expect(count(r.removed)).toBe(2);
    expect(r.removed.slice(-3).sort()).toEqual(GESTURES);

    // After the provider tears down, an interruption must not attach anything.
    teardown();
    r.ctx().setState("interrupted");
    r.engine.play("airhorn");
    expect(count(r.added)).toBe(2);
    expect(count(r.removed)).toBe(2);
  });

  it("re-arms the gesture listeners when a press lands on a context that stopped running without a statechange", async () => {
    const r = rig();
    r.engine.installUnlockListeners();
    r.engine.unlock();
    r.serveAllBut();
    await settle();
    expect(count(r.added)).toBe(1);
    r.ctx().state = "suspended";
    r.engine.play("airhorn");
    expect(count(r.added)).toBe(2);
    r.engine.play("airhorn");
    expect(count(r.added)).toBe(2);
    r.handlers.get("keydown")!();
    r.resume();
    await settle();
    vi.advanceTimersByTime(HELD_STAGGER_MS);
    expect(r.played("airhorn")).toHaveLength(2);
    expect(count(r.removed)).toBe(2);
  });

  it("plays both of two quick presses of one kind held behind its decode, each within its own window", async () => {
    const r = rig();
    r.engine.unlock();
    r.engine.play("rimshot");
    vi.advanceTimersByTime(250);
    r.engine.play("rimshot");
    vi.advanceTimersByTime(50);
    r.serveAllBut();
    await settle();
    // The second keeps its 250 ms gap after the first, still inside its own window.
    vi.advanceTimersByTime(250);
    expect(r.played("rimshot")).toHaveLength(2);
    expect(r.heard.map(([n]) => n)).toEqual(["rimshot", "rimshot"]);
  });

  it("drops only the held press whose own window ran out", async () => {
    const r = rig();
    r.engine.unlock();
    r.engine.play("rimshot");
    vi.advanceTimersByTime(250);
    r.engine.play("rimshot");
    vi.advanceTimersByTime(200);
    r.serveAllBut();
    await settle();
    expect(r.played("rimshot")).toHaveLength(1);
    expect(r.heard.map(([n]) => n)).toEqual(["rimshot"]);
  });
});

describe("held presses released together keep their own onsets (issue #64)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const AIRHORN = SFX_CLIPS.airhorn[0]!.url;

  it("plays two presses 250 ms apart, held behind one decode, 250 ms apart instead of as one louder hit", async () => {
    const r = rig();
    r.engine.unlock();
    r.engine.play("rimshot");
    vi.advanceTimersByTime(250);
    r.engine.play("rimshot");
    vi.advanceTimersByTime(50);
    r.serveAllBut();
    await settle();
    // Decode done at 300 ms: the first press sounds now, the second keeps its 250 ms gap.
    expect(r.played("rimshot")).toHaveLength(1);
    expect(r.heard).toHaveLength(1);
    vi.advanceTimersByTime(249);
    expect(r.played("rimshot")).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(r.played("rimshot")).toHaveLength(2);
    expect(r.heard.map(([n]) => n)).toEqual(["rimshot", "rimshot"]);
    // Two takes were ready, so the no-repeat picker still gives two different ones.
    const [a, b] = r.played("rimshot");
    expect(a).not.toBe(b);
  });

  it("staggers presses made in the same instant by HELD_STAGGER_MS, all inside their LATE_PLAY_MS windows", async () => {
    const r = rig();
    r.engine.unlock();
    for (let i = 0; i < MAX_HELD_PER_KIND; i++) r.engine.play("airhorn");
    vi.advanceTimersByTime(100);
    r.serveAllBut();
    await settle();
    expect(r.played("airhorn")).toEqual([AIRHORN]);
    for (let i = 2; i <= MAX_HELD_PER_KIND; i++) {
      vi.advanceTimersByTime(HELD_STAGGER_MS - 1);
      expect(r.played("airhorn")).toHaveLength(i - 1);
      vi.advanceTimersByTime(1);
      expect(r.played("airhorn")).toHaveLength(i);
    }
    expect(100 + (MAX_HELD_PER_KIND - 1) * HELD_STAGGER_MS).toBeLessThanOrEqual(LATE_PLAY_MS);
  });

  it("a press made while held ones wait for their onsets queues behind them, in press order", async () => {
    const r = rig();
    r.engine.unlock();
    r.engine.play("airhorn");
    vi.advanceTimersByTime(250);
    r.engine.play("airhorn");
    vi.advanceTimersByTime(50);
    r.serveAllBut();
    await settle();
    expect(r.played("airhorn")).toHaveLength(1);
    vi.advanceTimersByTime(100);
    // 400 ms: decoded and running, but the 250 ms press has not had its turn (550 ms) yet.
    r.engine.play("airhorn", { detune: -1200 });
    expect(r.played("airhorn")).toHaveLength(1);
    vi.advanceTimersByTime(150);
    expect(r.played("airhorn")).toHaveLength(2);
    expect(r.heard.at(-1)![1]).toBeCloseTo(SFX_CLIPS.airhorn[0]!.ms, 6);
    vi.advanceTimersByTime(150);
    expect(r.played("airhorn")).toHaveLength(3);
    expect(r.heard.at(-1)![1]).toBeCloseTo(SFX_CLIPS.airhorn[0]!.ms * 2, 6);
  });

  it("drops a staggered press that the /tv mute or the engine mute catches before its onset", async () => {
    const r = rig();
    r.engine.unlock();
    let tvMuted = false;
    const canSound = () => !tvMuted;
    r.engine.play("airhorn", { canSound });
    r.engine.play("airhorn", { canSound });
    r.engine.play("airhorn", { detune: -1200 });
    vi.advanceTimersByTime(100);
    r.serveAllBut();
    await settle();
    expect(r.played("airhorn")).toHaveLength(1);
    tvMuted = true;
    vi.advanceTimersByTime(HELD_STAGGER_MS);
    // The second press's caller muted the TV, so it never sounds; the third (no gate) takes the next onset.
    expect(r.played("airhorn")).toHaveLength(2);
    expect(r.heard.map(([, ms]) => ms)).toEqual([SFX_CLIPS.airhorn[0]!.ms, SFX_CLIPS.airhorn[0]!.ms * 2]);
    vi.advanceTimersByTime(LATE_PLAY_MS);
    expect(r.played("airhorn")).toHaveLength(2);

    // The engine mute drops a press still waiting for its onset; unmuting does not bring it back.
    const m = rig();
    m.engine.unlock();
    m.engine.play("airhorn");
    m.engine.play("airhorn");
    vi.advanceTimersByTime(100);
    m.serveAllBut();
    await settle();
    expect(m.played("airhorn")).toHaveLength(1);
    m.engine.setMuted(true);
    vi.advanceTimersByTime(HELD_STAGGER_MS);
    m.engine.setMuted(false);
    vi.advanceTimersByTime(LATE_PLAY_MS);
    expect(m.played("airhorn")).toHaveLength(1);
    expect(m.heard).toHaveLength(1);
  });
});

describe("held-press stagger edge cases (PR #65 review)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const MS = SFX_CLIPS.airhorn[0]!.ms;


  it("drops presses the deadline cap would stack: three in one instant, decoded at 399 ms, play once", async () => {
    const r = timed();
    r.engine.unlock();
    for (let i = 0; i < 3; i++) r.engine.play("airhorn");
    r.to(399);
    r.serveAllBut();
    await settle();
    r.to(2000);
    expect(r.at).toEqual([399]);
    expect(r.played("airhorn")).toHaveLength(1);
  });

  it("keeps HELD_STAGGER_MS between starts through an eviction burst", async () => {
    const r = timed();
    r.engine.unlock();
    for (const t of [0, 1, 2]) {
      r.to(t);
      r.engine.play("airhorn");
    }
    r.to(100);
    r.serveAllBut();
    await settle();
    for (const t of [101, 102, 103]) {
      r.to(t);
      r.engine.play("airhorn");
    }
    r.to(2000);
    expect(r.at).toEqual([100, 180, 260, 340]);
    gaps(r.at).forEach((g) => expect(g).toBeGreaterThanOrEqual(HELD_STAGGER_MS));
  });

  it("re-arms the wake for the next live press when the head expires behind a slow onPlay listener", async () => {
    const r = timed();
    r.engine.unlock();
    let slow = true;
    r.engine.onPlay(() => {
      // The first start's listener runs until 405 ms.
      if (slow) vi.advanceTimersByTime(15);
      slow = false;
    });
    for (const t of [0, 10, 200]) {
      r.to(t);
      r.engine.play("airhorn", { detune: t === 200 ? -1200 : 0 });
    }
    r.to(390);
    r.serveAllBut();
    await settle();
    expect(r.at).toEqual([390]);
    r.to(2000);
    // The 10 ms press cannot get a slot by its 410 ms deadline; the 200 ms press keeps its 200 ms gap.
    expect(r.at).toEqual([390, 590]);
    expect(r.heard.map(([, ms]) => ms)).toEqual([MS, MS * 2]);
  });

  it("re-checks the deadline after canSound, right before the start", async () => {
    const r = timed();
    r.engine.unlock();
    // canSound takes until 402 ms when asked at the release (399 ms), past the 400 ms deadline.
    r.engine.play("airhorn", {
      canSound: () => {
        if (r.clock() === 399) vi.setSystemTime(Date.now() + 3);
        return true;
      },
    });
    r.to(399);
    // Only the airhorn decodes, so the release is the one flush that asks canSound at 399 ms.
    r.serve(SFX_CLIPS.airhorn[0]!.url);
    await settle();
    r.to(2000);
    expect(r.at).toEqual([]);
    expect(r.played("airhorn")).toEqual([]);
  });

  it("starts one source per press when an onPlay listener presses the same pad synchronously", async () => {
    const r = timed();
    r.engine.unlock();
    let echoed = false;
    r.engine.onPlay((name) => {
      if (name !== "airhorn" || echoed) return;
      echoed = true;
      r.engine.play("airhorn");
    });
    r.engine.play("airhorn");
    r.to(100);
    r.serveAllBut();
    await settle();
    r.to(2000);
    expect(r.played("airhorn")).toHaveLength(2);
    expect(r.at).toEqual([100, 180]);
  });

  it("prunes TV-cancelled presses before MAX_HELD_PER_KIND evicts a playable one", async () => {
    const r = timed();
    r.engine.unlock();
    // The TvMuteGate shape: a mute starts a new epoch, so presses from before it stay cancelled after unmute.
    let muted = false;
    let epoch = 0;
    const gated = () => {
      const e = epoch;
      return () => !muted && epoch === e;
    };
    r.engine.play("airhorn");
    r.to(100);
    r.engine.play("airhorn", { detune: -1200 });
    r.to(101);
    r.engine.play("airhorn", { canSound: gated() });
    r.to(200);
    r.serveAllBut();
    await settle();
    r.to(201);
    r.engine.play("airhorn", { canSound: gated() });
    r.to(210);
    muted = true;
    epoch++;
    muted = false;
    r.to(220);
    r.engine.play("airhorn", { detune: 1200 });
    r.to(2000);
    // 0 ms at the release, 100 ms keeps its gap (300 ms), 220 ms keeps its gap after that (420 ms).
    expect(r.at).toEqual([200, 300, 420]);
    expect(r.heard.map(([, ms]) => ms)).toEqual([MS, MS * 2, MS / 2]);
  });
});

describe("held presses under re-entrant play listeners and same-tick releases (PR #65 re-check)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const MS = SFX_CLIPS.airhorn[0]!.ms;

  /**
   * The reviewer's case: A and B at 0 ms, decoded at 40 ms (A starts, B is due at 120 ms), then C (an octave down,
   * `canSound` as given) pressed at 121 ms before B's wake fires, so C's own press starts B. B's play listener runs `during`.
   */
  async function pressDuringDueStart(during: (r: ReturnType<typeof timed>) => void, canSound?: () => boolean) {
    const r = timed();
    r.engine.unlock();
    r.engine.play("airhorn");
    r.engine.play("airhorn");
    r.to(40);
    r.serveAllBut();
    await settle();
    expect(r.at).toEqual([40]);
    let first = true;
    r.engine.onPlay(() => {
      if (!first) return;
      first = false;
      during(r);
    });
    vi.setSystemTime(Date.now() + 81);
    r.engine.play("airhorn", { detune: -1200, canSound });
    return r;
  }

  it("drops a press whose own press started a due one whose listener muted the engine", async () => {
    const r = await pressDuringDueStart((r) => {
      vi.setSystemTime(Date.now() + 80);
      r.engine.setMuted(true);
    });
    r.to(2000);
    expect(r.at).toEqual([40, 121]);
    expect(r.heard.map(([, ms]) => ms)).toEqual([MS, MS]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops a press whose own press started a due one whose listener changed the TV epoch", async () => {
    let epoch = 0;
    const gated = () => {
      const e = epoch;
      return () => epoch === e;
    };
    const r = await pressDuringDueStart(() => {
      vi.setSystemTime(Date.now() + 80);
      epoch++;
    }, gated());
    r.to(2000);
    expect(r.at).toEqual([40, 121]);
    expect(r.played("airhorn")).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops a press whose deadline passed while the listener of the start it set off ran", async () => {
    const r = await pressDuringDueStart(() => vi.setSystemTime(Date.now() + 401));
    r.to(2000);
    // C was pressed at 121 ms: its 521 ms deadline is gone when the listener returns at 522 ms.
    expect(r.at).toEqual([40, 121]);
    expect(r.played("airhorn")).toHaveLength(2);
  });

  it("queues a press made inside that listener behind the press already waiting", async () => {
    const r = await pressDuringDueStart((r) => {
      vi.setSystemTime(Date.now() + 80);
      r.engine.play("airhorn", { detune: 1200 });
    });
    r.to(2000);
    // C (121 ms) keeps its 121 ms gap after B; D (201 ms) follows C, never ahead of it.
    expect(r.heard.map(([, ms]) => ms)).toEqual([MS, MS, MS * 2, MS / 2]);
    expect(r.at).toEqual([40, 121, 242, 322]);
  });

  it("keeps the press gap of a press made in the same millisecond its clip decodes", async () => {
    const r = timed();
    r.engine.unlock();
    r.engine.play("airhorn");
    r.to(250);
    r.engine.play("airhorn");
    r.serveAllBut();
    await settle();
    r.to(2000);
    expect(r.at).toEqual([250, 500]);
  });

  it("staggers a held press after a start that played at once", async () => {
    const r = timed();
    r.engine.unlock();
    r.serveAllBut();
    await settle();
    r.engine.play("airhorn");
    r.to(10);
    r.ctx().setState("interrupted");
    r.to(15);
    r.engine.play("airhorn");
    r.to(20);
    r.resume();
    expect(r.at).toEqual([0]);
    r.to(2000);
    expect(r.at).toEqual([0, HELD_STAGGER_MS]);
  });

  it("still plays decoded presses at once with nothing held, however close together", async () => {
    const r = timed();
    r.engine.unlock();
    r.serveAllBut();
    await settle();
    r.engine.play("airhorn");
    r.to(20);
    r.engine.play("airhorn");
    expect(r.at).toEqual([0, 20]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

/** Small seeded PRNG (mulberry32) for reproducible schedules. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("held-press invariants over random schedules (PR #65 re-check, property test)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const SEEDS = 500;
  const MS = SFX_CLIPS.airhorn[0]!.ms;

  interface Press {
    id: number;
    at: number;
    gated: boolean;
    epoch: number;
    mutes: number;
    muted: boolean;
    started?: number;
  }

  /**
   * One schedule: presses (some behind a TV-mute gate), a decode at a random moment, context interruptions and
   * resumes, engine and TV mutes, and play listeners that let time pass (firing timers), press again, or mute.
   * Each press has its own detune, so the length the engine reports names the press that started.
   */
  async function schedule(seed: number) {
    const rand = mulberry32(seed);
    const pick = (n: number) => Math.floor(rand() * n);
    const fail = (msg: string): never => {
      throw new Error(`seed ${seed}: ${msg}`);
    };
    const r = timed();
    const ctx = () => r.ctx();
    const internals = r.engine as unknown as { pending: Map<string, unknown[]>; wakes: Map<string, unknown> };
    let mutes = 0;
    let epoch = 0;
    let tvMuted = false;
    const presses: Press[] = [];
    const byMs = new Map<number, Press>();
    const calls: number[] = [];
    const starts: Array<{ id: number; at: number; own: boolean }> = [];

    const press = () => {
      const id = presses.length + 1;
      const p: Press = { id, at: r.clock(), gated: rand() < 0.5, epoch, mutes, muted: r.engine.getSettings().muted };
      presses.push(p);
      byMs.set(MS / 2 ** (id / 1200), p);
      const e = epoch;
      calls.push(id);
      r.engine.play("airhorn", { detune: id, canSound: p.gated ? () => !tvMuted && epoch === e : undefined });
      calls.pop();
    };
    const muteEngine = () => {
      mutes++;
      r.engine.setMuted(true);
    };
    const muteTv = () => {
      tvMuted = true;
      epoch++;
    };

    let depth = 0;
    let draining = false;
    r.engine.onPlay((_name, ms) => {
      const p = byMs.get(ms) ?? fail(`unknown start (${ms} ms)`);
      const now = r.clock();
      if (p.started !== undefined) fail(`press ${p.id} started twice`);
      p.started = now;
      // Started inside its own play() call: the only starts allowed to skip the stagger.
      const own = calls.at(-1) === p.id;
      const prev = starts.at(-1);
      if (prev && p.id < prev.id) fail(`press ${p.id} started after press ${prev.id}`);
      if (now > p.at + LATE_PLAY_MS) fail(`press ${p.id} (at ${p.at}) started at ${now}, past its deadline`);
      if (prev && (!own || !prev.own) && now < prev.at + HELD_STAGGER_MS) fail(`press ${p.id} started ${now - prev.at} ms after the previous start`);
      if (p.muted || p.mutes !== mutes || r.engine.getSettings().muted) fail(`press ${p.id} started after an engine mute`);
      if (p.gated && (tvMuted || p.epoch !== epoch)) fail(`gated press ${p.id} started after a TV mute`);
      starts.push({ id: p.id, at: now, own });
      if (depth > 1 || draining) return;
      depth++;
      try {
        const roll = rand();
        if (roll < 0.1) vi.advanceTimersByTime(pick(150));
        else if (roll < 0.2) vi.setSystemTime(Date.now() + pick(450));
        if (rand() < 0.15) press();
        if (rand() < 0.04) muteEngine();
        if (rand() < 0.06) muteTv();
      } finally {
        depth--;
      }
    });

    const check = () => {
      for (const [kind, queue] of internals.pending) {
        if (queue.length > MAX_HELD_PER_KIND) fail(`${queue.length} ${kind} presses held`);
        if (!internals.wakes.has(kind)) fail(`${kind} presses held with no wake`);
      }
      for (const kind of internals.wakes.keys()) if (!internals.pending.has(kind)) fail(`wake armed for ${kind} with nothing held`);
    };

    r.engine.unlock();
    const decodeAt = pick(14) - 3;
    let decoded = false;
    for (let step = 0; step < 30; step++) {
      if (!decoded && step >= decodeAt) {
        r.serveAllBut();
        await settle();
        decoded = true;
      }
      const a = rand();
      if (a < 0.5) press();
      else if (a < 0.57) ctx().setState(rand() < 0.5 ? "interrupted" : "suspended");
      else if (a < 0.63) ctx().setState("running");
      else if (a < 0.7) r.resume();
      else if (a < 0.74) muteEngine();
      else if (a < 0.8) r.engine.setMuted(false);
      else if (a < 0.86) muteTv();
      else if (a < 0.92) tvMuted = false;
      check();
      r.to(r.clock() + (rand() < 0.3 ? 0 : pick(160)));
      check();
    }
    // Drain: no more mischief, so every press left is due or expired within LATE_PLAY_MS.
    draining = true;
    if (ctx().state !== "running") ctx().setState("running");
    r.to(r.clock() + LATE_PLAY_MS + 100);
    check();
    if (internals.pending.size || vi.getTimerCount()) fail(`left ${internals.pending.size} queues and ${vi.getTimerCount()} timers`);
    if (r.played("airhorn").length !== starts.length) fail(`${r.played("airhorn").length} sources for ${starts.length} starts`);
    return { presses: presses.length, starts: starts.length };
  }

  it(`holds over ${SEEDS} seeded schedules: gates, deadlines, stagger, order, one start each, the cap, no stray wake`, async () => {
    let presses = 0;
    let starts = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const n = await schedule(seed);
      presses += n.presses;
      starts += n.starts;
    }
    // The schedules exercise both outcomes, not just drops.
    expect(starts).toBeGreaterThan(SEEDS);
    expect(presses).toBeGreaterThan(starts);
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
