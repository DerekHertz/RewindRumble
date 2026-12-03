import { FART_TONE, FartTakePicker, renderFartSamples } from "./fart";
import { PITCH_JITTER, TakePicker, type ComedyKind, type SampleKind } from "./samples";

/**
 * Toybox synth: every sound, from UI blips to the comedy soundboard, is
 * synthesized live with the Web Audio API, so the game ships no recorded clips
 * and works fully offline. The AudioContext is created lazily and resumed on
 * the first user gesture so browsers' autoplay rules are respected.
 */

export type ArcadeSfxName =
  | "pop"
  | "click"
  | "success"
  | "boing"
  | "toot"
  | "rip"
  | "snap"
  | "fanfare"
  | "whoosh"
  | ComedyKind;

export const SFX_NAMES: readonly ArcadeSfxName[] = [
  "pop",
  "click",
  "success",
  "boing",
  "toot",
  "rip",
  "snap",
  "fanfare",
  "whoosh",
  "rimshot",
  "airhorn",
  "dramatic",
  "applause",
  "honk",
];

export interface SfxInfo {
  name: ArcadeSfxName;
  label: string;
  use: string;
}

export const SFX_LIBRARY: readonly SfxInfo[] = [
  { name: "click", label: "Click", use: "Every button press, stepper ticks" },
  { name: "pop", label: "Pop", use: "Toasts, stickers appearing, picking an answer" },
  { name: "success", label: "Success", use: "Answer locked in, correct guess" },
  { name: "boing", label: "Boing", use: "Avatars bumping, wrong answer wobble" },
  { name: "toot", label: "Toot", use: "Lobby knockback: squeaker-flap, wet pffft-splat or question-mark squeak (3 takes, random pitch)" },
  { name: "rip", label: "Rip", use: "Mega rip: 3-stage couch-shaker or triple-stutter trombone rip (2 takes, random pitch)" },
  { name: "snap", label: "Snap", use: "Phone joins via QR, celestial sparkle" },
  { name: "fanfare", label: "Fanfare", use: "Round winner, Wrapped reveal" },
  { name: "whoosh", label: "Whoosh", use: "QR yeet launch, things flying across the TV" },
  { name: "rimshot", label: "Rimshot", use: "GM soundboard: ba-dum-tss after a bad joke (2 takes)" },
  { name: "airhorn", label: "Air Horn", use: "GM soundboard: hype moments, B major horn chord (blast or 3-hit stutter)" },
  { name: "dramatic", label: "Dramatic", use: "GM soundboard: DUN-DUN-DUUUN brass + timpani, or a suspense rise (2 takes)" },
  { name: "applause", label: "Applause", use: "GM soundboard: crowd claps and cheers (2 takes)" },
  { name: "honk", label: "Honk", use: "Lobby honk emote: rubber clown bulb horn (2 takes)" },
];

/** Called with the sound's name and roughly how long it rings, in ms. */
export type SfxPlayListener = (name: ArcadeSfxName, durationMs: number) => void;

/** Approximate length of each UI voice. Comedy voices report their own take's length. */
const SYNTH_DURATION_MS: Record<Exclude<ArcadeSfxName, SampleKind>, number> = {
  pop: 120,
  click: 50,
  success: 700,
  boing: 650,
  snap: 700,
  fanfare: 1500,
  whoosh: 550,
};

function isComedy(name: ArcadeSfxName): name is SampleKind {
  return name in PITCH_JITTER;
}

export interface SfxSettings {
  muted: boolean;
  volume: number;
  unlocked: boolean;
}

export interface PlayOptions {
  /** 0..1 multiplier on top of the master volume. */
  volume?: number;
  /** Pitch shift in cents. */
  detune?: number;
}

type AudioCtor = typeof AudioContext;

interface ToneSpec {
  type?: OscillatorType;
  freq: number;
  freqEnd?: number;
  /** Seconds from voice start. */
  at?: number;
  dur: number;
  gain?: number;
  attack?: number;
  detune?: number;
  dest?: AudioNode;
}

const C5 = 523.25;
const E5 = 659.25;
const G4 = 392.0;
const G5 = 783.99;
const C6 = 1046.5;

/** Hard output ceiling: 31/32, exact in float32, so the Float32Array curve never rounds past 0.98. */
export const LIMITER_CEILING = 0.96875;
/** Below this level the limiter is a straight wire; above it, a tanh knee eases into the ceiling. */
const LIMITER_KNEE = 0.7;
/** Shoulder width `s` with `s·tanh((1 − knee)/s) = ceiling − knee`: unity slope at the knee, exactly the ceiling at ±1. */
const LIMITER_SHOULDER = (() => {
  let lo = 0.01;
  let hi = 10;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (mid * Math.tanh((1 - LIMITER_KNEE) / mid) < LIMITER_CEILING - LIMITER_KNEE) lo = mid;
    else hi = mid;
  }
  return lo;
})();

/**
 * Transfer curve for the master safety limiter (a `WaveShaperNode` after the
 * compressor). Unity gain up to the knee, then a smooth tanh shoulder that meets
 * `LIMITER_CEILING` at ±1 and never exceeds it. A waveshaper holds its end value
 * for any input past ±1, so even a pile-up of 32 rimshots stays under full scale.
 */
export function limiterCurve(samples = 2049): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const x = (i / (samples - 1)) * 2 - 1;
    const mag = Math.abs(x);
    const y = mag <= LIMITER_KNEE ? mag : LIMITER_KNEE + LIMITER_SHOULDER * Math.tanh((mag - LIMITER_KNEE) / LIMITER_SHOULDER);
    curve[i] = Math.sign(x) * Math.min(y, LIMITER_CEILING);
  }
  return curve;
}

class ToyboxSynth {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private takes = new TakePicker();
  private fartTakes = new FartTakePicker();
  private curves = new Map<number, Float32Array<ArrayBuffer>>();
  private settings: SfxSettings = { muted: false, volume: 0.8, unlocked: false };
  private listeners = new Set<() => void>();
  private playListeners = new Set<SfxPlayListener>();
  private unlockInstalled = false;

  // ---- settings store (useSyncExternalStore-compatible) --------------------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSettings = (): SfxSettings => this.settings;

  /** Notified each time `play()` actually sounds, with roughly how long it rings (so music can duck under it). */
  onPlay = (fn: SfxPlayListener) => {
    this.playListeners.add(fn);
    return () => {
      this.playListeners.delete(fn);
    };
  };

  private update(patch: Partial<SfxSettings>) {
    this.settings = { ...this.settings, ...patch };
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.settings.muted ? 0 : this.settings.volume, this.ctx.currentTime, 0.02);
    }
    this.listeners.forEach((fn) => fn());
  }

  setMuted = (muted: boolean) => this.update({ muted });
  setVolume = (volume: number) => this.update({ volume: Math.min(1, Math.max(0, volume)) });

  // ---- context lifecycle --------------------------------------------------
  private ensure(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (typeof window === "undefined") return null;
    const Ctor: AudioCtor | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
    if (!Ctor) return null;
    const ctx = new Ctor({ latencyHint: "interactive" });
    const master = ctx.createGain();
    master.gain.value = this.settings.muted ? 0 : this.settings.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 12;
    comp.ratio.value = 4;
    comp.attack.value = 0.003;
    comp.release.value = 0.15;
    // Brickwall safety net after the compressor (whose ~3 ms attack lets transients through).
    // No oversampling: the 2x/4x downsampling filter after the shaper rings past the curve's
    // ceiling (~1.2 under 32 stacked rimshots), so the curve's ±LIMITER_CEILING must be the last word.
    const limiter = ctx.createWaveShaper();
    limiter.curve = limiterCurve();
    limiter.oversample = "none";
    master.connect(comp).connect(limiter).connect(ctx.destination);
    const len = Math.floor(ctx.sampleRate * 1);
    const noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.ctx = ctx;
    this.master = master;
    this.noise = noise;
    return ctx;
  }

  /** Resume the context. Call from inside a user gesture. Safe to call often. */
  unlock = () => {
    const ctx = this.ensure();
    if (!ctx) return;
    const done = () => {
      if (ctx.state === "running" && !this.settings.unlocked) this.update({ unlocked: true });
    };
    if (ctx.state === "suspended") {
      // iOS needs a buffer to actually play inside the gesture.
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, 22050);
      src.connect(ctx.destination);
      src.start(0);
      ctx.resume().then(done, () => {});
    } else {
      done();
    }
  };

  /** Attach one-time gesture listeners that unlock audio on first interaction. */
  installUnlockListeners = () => {
    if (this.unlockInstalled || typeof window === "undefined") return () => {};
    this.unlockInstalled = true;
    const events = ["pointerdown", "keydown", "touchend"] as const;
    const handler = () => {
      this.unlock();
      if (this.ctx?.state === "running") remove();
    };
    const remove = () => {
      events.forEach((e) => window.removeEventListener(e, handler, true));
      this.unlockInstalled = false;
    };
    events.forEach((e) => window.addEventListener(e, handler, true));
    return remove;
  };

  // ---- primitives ---------------------------------------------------------
  private voice(gain = 1): { ctx: AudioContext; out: GainNode; t: number } | null {
    if (this.settings.muted) return null;
    const ctx = this.ensure();
    if (!ctx || !this.master) return null;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const out = ctx.createGain();
    out.gain.value = gain;
    out.connect(this.master);
    return { ctx, out, t: ctx.currentTime + 0.005 };
  }

  private tone(ctx: AudioContext, t0: number, out: AudioNode, s: ToneSpec): OscillatorNode {
    const t = t0 + (s.at ?? 0);
    const osc = ctx.createOscillator();
    osc.type = s.type ?? "sine";
    osc.frequency.setValueAtTime(s.freq, t);
    if (s.freqEnd) osc.frequency.exponentialRampToValueAtTime(s.freqEnd, t + s.dur);
    if (s.detune) osc.detune.value = s.detune;
    const g = ctx.createGain();
    const peak = s.gain ?? 0.3;
    const attack = s.attack ?? 0.004;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + s.dur);
    osc.connect(g).connect(s.dest ?? out);
    osc.start(t);
    osc.stop(t + s.dur + 0.05);
    return osc;
  }

  private burst(
    ctx: AudioContext,
    t0: number,
    out: AudioNode,
    o: { at?: number; dur: number; gain: number; type: BiquadFilterType; freq: number; q?: number },
  ) {
    if (!this.noise) return;
    const t = t0 + (o.at ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = o.type;
    f.frequency.value = o.freq;
    f.Q.value = o.q ?? 1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(o.gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    src.connect(f).connect(g).connect(out);
    src.start(t, Math.random() * 0.5);
    src.stop(t + o.dur + 0.02);
  }

  // ---- comedy voices --------------------------------------------------------
  /** Sustained envelope: quick attack, flat hold, short release. */
  private hold(ctx: AudioContext, s: number, dur: number, peak: number, attack: number, release: number, dest: AudioNode): GainNode {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, s);
    g.gain.exponentialRampToValueAtTime(peak, s + attack);
    g.gain.setValueAtTime(peak, Math.max(s + attack, s + dur - release));
    g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
    g.connect(dest);
    return g;
  }

  private filter(ctx: AudioContext, type: BiquadFilterType, freq: number, q: number, dest: AudioNode): BiquadFilterNode {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    f.connect(dest);
    return f;
  }

  private osc(ctx: AudioContext, type: OscillatorType, freq: number, d: number, s: number, end: number, dest: AudioNode): OscillatorNode {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, s);
    o.detune.value = d;
    o.connect(dest);
    o.start(s);
    o.stop(end + 0.05);
    return o;
  }

  /** Renders a fresh fart take and returns how long it rings, in ms. */
  private fart(ctx: AudioContext, t: number, out: AudioNode, name: "toot" | "rip", d: number): number {
    const raw = renderFartSamples(name, ctx.sampleRate, Math.random, this.fartTakes.pick(name));
    const buf = ctx.createBuffer(1, raw.data.length, ctx.sampleRate);
    buf.copyToChannel(raw.data, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.detune.value = d;
    const tone = FART_TONE[name];
    const lp = this.filter(ctx, "lowpass", tone.lowpass, 0.8, out);
    const boom = this.filter(ctx, "peaking", tone.boomHz, 1.2, lp);
    boom.gain.value = tone.boomDb;
    const hp = this.filter(ctx, "highpass", tone.highpass, 0.7, boom);
    src.connect(hp);
    src.start(t);
    // Detune changes the playback rate, so a pitched-down take rings longer.
    return ((raw.data.length / ctx.sampleRate) * 1000) / 2 ** (d / 1200);
  }

  /** Cached tanh waveshaper curve for brassy / reedy harmonic grit. */
  private shaper(ctx: AudioContext, drive: number, dest: AudioNode): WaveShaperNode {
    let curve = this.curves.get(drive);
    if (!curve) {
      curve = new Float32Array(1024);
      const norm = Math.tanh(drive);
      for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(drive * ((i / (curve.length - 1)) * 2 - 1)) / norm;
      this.curves.set(drive, curve);
    }
    const ws = ctx.createWaveShaper();
    ws.curve = curve;
    ws.oversample = "2x";
    ws.connect(dest);
    return ws;
  }

  /** Floor tom: pitched thump with a second skin mode plus a stick click. */
  private tom(ctx: AudioContext, t: number, out: AudioNode, at: number, f: number, d: number) {
    this.tone(ctx, t, out, { freq: f, freqEnd: f * 0.55, at, dur: 0.24, gain: 0.6, attack: 0.002, detune: d });
    this.tone(ctx, t, out, { type: "triangle", freq: f * 1.5, freqEnd: f * 0.9, at, dur: 0.09, gain: 0.18, attack: 0.001, detune: d });
    this.burst(ctx, t, out, { at, dur: 0.025, gain: 0.24, type: "bandpass", freq: 1800, q: 1.5 });
  }

  /** Kick under the punchline so the "dum" lands in the chest. */
  private kick(ctx: AudioContext, t: number, out: AudioNode, at: number, gain: number) {
    this.tone(ctx, t, out, { freq: 120, freqEnd: 42, at, dur: 0.3, gain, attack: 0.001 });
    this.burst(ctx, t, out, { at, dur: 0.012, gain: gain * 0.3, type: "bandpass", freq: 3500, q: 1 });
  }

  /** Snare: body tone + bright crack + rattling wires. */
  private snare(ctx: AudioContext, t: number, out: AudioNode, at: number, gain: number) {
    this.tone(ctx, t, out, { type: "triangle", freq: 200, freqEnd: 160, at, dur: 0.11, gain: gain * 0.7, attack: 0.002 });
    this.burst(ctx, t, out, { at, dur: 0.035, gain: gain * 0.9, type: "bandpass", freq: 2600, q: 0.9 });
    this.burst(ctx, t, out, { at, dur: 0.2, gain, type: "highpass", freq: 1500 });
  }

  /** Crisp metallic "tss": inharmonic square partials (hi-hat style) over a noise wash. */
  private cymbal(ctx: AudioContext, t: number, out: AudioNode, at: number, dur: number) {
    const s = t + at;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, s);
    amp.gain.exponentialRampToValueAtTime(0.07, s + 0.003);
    amp.gain.exponentialRampToValueAtTime(0.0001, s + dur);
    amp.connect(out);
    const bright = this.filter(ctx, "highpass", 7200, 0.7, amp);
    const ring = this.filter(ctx, "bandpass", 10000, 0.9, bright);
    [205.3, 304.4, 369.6, 522.7, 540, 800].forEach((f) => this.osc(ctx, "square", f * 2.4, 0, s, s + dur, ring));
    this.burst(ctx, t, out, { at, dur, gain: 0.26, type: "highpass", freq: 6500 });
    this.burst(ctx, t, out, { at, dur: dur * 0.6, gain: 0.12, type: "bandpass", freq: 9500, q: 0.8 });
  }

  /** Timpani: pitched membrane that sags after the mallet, with a felt thud and a fifth overtone. */
  private timpani(ctx: AudioContext, t: number, out: AudioNode, at: number, f: number, gain: number, dur = 0.9) {
    this.tone(ctx, t, out, { freq: f * 1.08, freqEnd: f, at, dur, gain, attack: 0.003 });
    this.tone(ctx, t, out, { freq: f * 1.5, freqEnd: f * 1.47, at, dur: dur * 0.5, gain: gain * 0.3, attack: 0.003 });
    this.burst(ctx, t, out, { at, dur: 0.06, gain: gain * 0.5, type: "lowpass", freq: 600, q: 0.8 });
  }

  /** Detuned brass horn with a sustained body (air horn and dramatic stabs). */
  private horn(
    ctx: AudioContext,
    t: number,
    out: AudioNode,
    o: {
      at: number;
      dur: number;
      f: number;
      gain: number;
      d: number;
      cutoff: number;
      tremolo?: number;
      scoop?: number;
      grit?: number;
    },
  ) {
    const s = t + o.at;
    const end = s + o.dur;
    const amp = this.hold(ctx, s, o.dur, o.gain, 0.02, Math.min(0.25, o.dur * 0.3), out);
    if (o.tremolo) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = o.tremolo;
      const depth = ctx.createGain();
      depth.gain.value = o.gain * 0.35;
      lfo.connect(depth).connect(amp.gain);
      lfo.start(s);
      lfo.stop(end + 0.05);
    }
    const brass = o.grit ? this.shaper(ctx, o.grit, amp) : amp;
    const lp = this.filter(ctx, "lowpass", o.cutoff, 1.4, brass);
    // The bell blooms brighter right after the attack.
    lp.frequency.setValueAtTime(o.cutoff * 0.45, s);
    lp.frequency.exponentialRampToValueAtTime(o.cutoff, s + 0.06);
    [
      [1, -11],
      [1, 11],
      [1, 0],
      [0.5, 4],
    ].forEach(([ratio, cents]) => {
      // Real horns scoop up into the note.
      const osc = this.osc(ctx, "sawtooth", o.f * ratio! * (o.scoop ?? 1), o.d + cents!, s, end, lp);
      if (o.scoop) osc.frequency.exponentialRampToValueAtTime(o.f * ratio!, s + 0.06);
    });
  }

  /** B major party-horn chord (B4 / D#5 / F#5), three thick detuned horns through a brassy shaper. */
  private airChord(ctx: AudioContext, t: number, out: AudioNode, at: number, dur: number, d: number) {
    [493.88, 622.25, 739.99].forEach((f, i) =>
      this.horn(ctx, t, out, { at, dur, f, gain: 0.085, d: d + (i - 1) * 6, cutoff: 3800, scoop: 0.88, grit: 2.5 }),
    );
    // Compressed-air hiss on the attack.
    this.burst(ctx, t, out, { at, dur: Math.min(dur, 0.25), gain: 0.06, type: "bandpass", freq: 4200, q: 0.7 });
  }

  /** Squeezed rubber bulb: wheezy air rush, then a nasal reed buzz that sags as the bulb empties. */
  private bulbHonk(ctx: AudioContext, t: number, out: AudioNode, at: number, dur: number, f: number, d: number) {
    const s = t + at;
    const end = s + dur;
    const amp = this.hold(ctx, s, dur, 0.3, 0.012, 0.05, out);
    const reed = this.shaper(ctx, 3, amp);
    // Two nasal reed formants plus a low honk body.
    const nasal = this.filter(ctx, "bandpass", 1100, 3, reed);
    const nasal2 = this.filter(ctx, "bandpass", 2600, 4, reed);
    const body = this.filter(ctx, "lowpass", 2400, 0.7, reed);
    const wobble = ctx.createOscillator();
    wobble.frequency.value = 8 + Math.random() * 3;
    const wobbleDepth = ctx.createGain();
    wobbleDepth.gain.value = f * 0.025;
    wobble.connect(wobbleDepth);
    wobble.start(s);
    wobble.stop(end + 0.05);
    [
      ["square", 1],
      ["sawtooth", 1.012],
    ].forEach(([type, ratio]) => {
      const o = ctx.createOscillator();
      o.type = type as OscillatorType;
      o.detune.value = d;
      const base = f * (ratio as number);
      o.frequency.setValueAtTime(base * 0.86, s);
      o.frequency.exponentialRampToValueAtTime(base, s + 0.035);
      o.frequency.setValueAtTime(base, s + dur * 0.65);
      o.frequency.exponentialRampToValueAtTime(base * 0.82, end);
      wobbleDepth.connect(o.frequency);
      o.connect(nasal);
      o.connect(nasal2);
      o.connect(body);
      o.start(s);
      o.stop(end + 0.05);
    });
    // The wheeze of air rushing through the bulb before the reed catches.
    this.burst(ctx, t, out, { at, dur: 0.05, gain: 0.12, type: "bandpass", freq: 3200, q: 1.2 });
  }

  /** One hand clap: palm thump plus a bright crack, randomly voiced. */
  private clap(ctx: AudioContext, t: number, out: AudioNode, at: number, gain: number) {
    const body = 900 + Math.random() * 700;
    this.burst(ctx, t, out, { at, dur: 0.018 + Math.random() * 0.018, gain, type: "bandpass", freq: body, q: 1.4 });
    this.burst(ctx, t, out, {
      at: at + Math.random() * 0.004,
      dur: 0.01 + Math.random() * 0.012,
      gain: gain * 0.8,
      type: "bandpass",
      freq: 2200 + Math.random() * 1800,
      q: 1 + Math.random() * 1.5,
    });
  }

  /** A crowd clapping and cheering: claps under a swell-and-fade curve over a vowel-ish cheer wash. */
  private crowd(ctx: AudioContext, t: number, out: AudioNode, dur: number, perSecond: number, cheer: number) {
    const n = Math.round(dur * perSecond);
    for (let i = 0; i < n; i++) {
      const at = Math.random() * dur;
      const x = at / dur;
      const swell = Math.min(1, x / 0.15) * Math.min(1, (1 - x) / 0.45);
      if (swell <= 0.02 || Math.random() > swell + 0.1) continue;
      this.clap(ctx, t, out, at, (0.1 + Math.random() * 0.18) * swell);
    }
    if (!this.noise) return;
    // Cheer wash: a room of "yeahhh" vowels (open-vowel formants) breathing in and out.
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const wash = this.hold(ctx, t, dur, cheer, dur * 0.12, dur * 0.45, out);
    const breathe = ctx.createOscillator();
    breathe.frequency.value = 1.3 + Math.random();
    const breatheDepth = ctx.createGain();
    breatheDepth.gain.value = cheer * 0.35;
    breathe.connect(breatheDepth).connect(wash.gain);
    breathe.start(t);
    breathe.stop(t + dur + 0.05);
    [
      [750, 4, 1],
      [1250, 5, 0.7],
      [2600, 3, 0.4],
    ].forEach(([f, q, level]) => {
      const g = ctx.createGain();
      g.gain.value = level!;
      g.connect(wash);
      src.connect(this.filter(ctx, "bandpass", f!, q!, g));
    });
    src.start(t);
    src.stop(t + dur + 0.05);
  }

  /** Plays one take of a soundboard sound. Returns how long it rings, in ms. */
  private comedy(ctx: AudioContext, t: number, out: AudioNode, name: ComedyKind, d: number): number {
    switch (name) {
      case "rimshot": {
        const take = this.takes.pick("rimshot");
        if (take.id === "ba-dum-tss") {
          this.tom(ctx, t, out, 0, 210, d);
          this.tom(ctx, t, out, 0.17, 150, d);
          this.kick(ctx, t, out, 0.17, 0.4);
          this.snare(ctx, t, out, 0.4, 0.42);
          this.kick(ctx, t, out, 0.4, 0.55);
          this.cymbal(ctx, t, out, 0.4, 0.88);
        } else {
          [0, 0.08, 0.16].forEach((at, i) => this.snare(ctx, t, out, at, 0.22 + i * 0.08));
          this.kick(ctx, t, out, 0.34, 0.6);
          this.cymbal(ctx, t, out, 0.34, 1.08);
        }
        return take.ms;
      }
      case "airhorn": {
        const take = this.takes.pick("airhorn");
        if (take.id === "blast") {
          this.airChord(ctx, t, out, 0, 1.2, d);
        } else {
          this.airChord(ctx, t, out, 0, 0.18, d);
          this.airChord(ctx, t, out, 0.27, 0.18, d);
          this.airChord(ctx, t, out, 0.54, 0.92, d);
        }
        return take.ms;
      }
      case "dramatic": {
        const take = this.takes.pick("dramatic");
        if (take.id === "dun-dun-dunn") {
          const stab = { gain: 0.2, d, cutoff: 1500, grit: 1.8 };
          this.horn(ctx, t, out, { ...stab, at: 0, dur: 0.26, f: 196 });
          this.horn(ctx, t, out, { ...stab, at: 0.34, dur: 0.26, f: 185 });
          this.horn(ctx, t, out, { ...stab, at: 0.68, dur: 1.55, f: 155.56, tremolo: 6 });
          // Low brass octave doubling for weight.
          this.horn(ctx, t, out, { gain: 0.12, d, cutoff: 700, at: 0.68, dur: 1.5, f: 77.78 });
          this.timpani(ctx, t, out, 0, 98, 0.5, 0.45);
          this.timpani(ctx, t, out, 0.34, 92.5, 0.5, 0.45);
          this.timpani(ctx, t, out, 0.68, 77.78, 0.65, 1.4);
          this.cymbal(ctx, t, out, 0.68, 1.2);
        } else {
          // Tremolo string cluster creeping up in brightness, a timpani roll, then the hit.
          const s = t;
          const amp = this.hold(ctx, s, 2.3, 0.16, 1.9, 0.25, out);
          const lfo = ctx.createOscillator();
          lfo.frequency.value = 9;
          const depth = ctx.createGain();
          depth.gain.value = 0.07;
          lfo.connect(depth).connect(amp.gain);
          lfo.start(s);
          lfo.stop(s + 2.35);
          const lp = this.filter(ctx, "lowpass", 400, 1, amp);
          lp.frequency.setValueAtTime(400, s);
          lp.frequency.exponentialRampToValueAtTime(2600, s + 2.2);
          [110, 116.54, 164.81, 174.61].forEach((f) => {
            const o = this.osc(ctx, "sawtooth", f, d, s, s + 2.3, lp);
            o.frequency.exponentialRampToValueAtTime(f * 1.06, s + 2.2);
          });
          for (let at = 1.3, gap = 0.12; at < 2.05; at += gap, gap = Math.max(0.045, gap * 0.85)) {
            this.timpani(ctx, t, out, at, 73.42, 0.12 + (at - 1.3) * 0.25, 0.2);
          }
          this.timpani(ctx, t, out, 2.15, 73.42, 0.7, 0.5);
          this.cymbal(ctx, t, out, 2.15, 0.4);
        }
        return take.ms;
      }
      case "applause": {
        const take = this.takes.pick("applause");
        if (take.id === "crowd") {
          this.crowd(ctx, t, out, 2.8, 45, 0.05);
        } else {
          this.crowd(ctx, t, out, 3.3, 70, 0.08);
          // A couple of "woo!" whistles from the back row.
          [0.5 + Math.random() * 0.6, 1.5 + Math.random() * 0.8].forEach((at) =>
            this.tone(ctx, t, out, { freq: 1700, freqEnd: 2500, at, dur: 0.35, gain: 0.06, attack: 0.03, detune: d }),
          );
        }
        return take.ms;
      }
      case "honk": {
        const take = this.takes.pick("honk");
        if (take.id === "honk-honk") {
          this.bulbHonk(ctx, t, out, 0, 0.22, 340, d);
          this.bulbHonk(ctx, t, out, 0.3, 0.3, 340, d);
        } else {
          this.bulbHonk(ctx, t, out, 0, 0.8, 250, d);
        }
        return take.ms;
      }
    }
  }

  // ---- the sounds ---------------------------------------------------------
  play = (name: ArcadeSfxName, opts: PlayOptions = {}) => {
    const v = this.voice(opts.volume ?? 1);
    if (!v) return;
    const { ctx, out, t } = v;
    const d = opts.detune ?? 0;
    let durationMs = isComedy(name) ? 0 : SYNTH_DURATION_MS[name];
    switch (name) {
      case "click": {
        const jitter = d + (Math.random() * 60 - 30);
        this.tone(ctx, t, out, { type: "triangle", freq: 1500, freqEnd: 950, dur: 0.045, gain: 0.32, attack: 0.002, detune: jitter });
        this.burst(ctx, t, out, { dur: 0.018, gain: 0.18, type: "highpass", freq: 4500 });
        break;
      }
      case "pop": {
        this.tone(ctx, t, out, { freq: 360, freqEnd: 1150, dur: 0.11, gain: 0.5, attack: 0.003, detune: d });
        this.tone(ctx, t, out, { type: "triangle", freq: 720, freqEnd: 2200, dur: 0.07, gain: 0.12, detune: d });
        this.burst(ctx, t, out, { dur: 0.02, gain: 0.15, type: "bandpass", freq: 3200, q: 2 });
        break;
      }
      case "success": {
        const notes = [C5, E5, G5, C6];
        notes.forEach((f, i) => {
          const last = i === notes.length - 1;
          this.tone(ctx, t, out, { type: "triangle", freq: f, at: i * 0.075, dur: last ? 0.5 : 0.2, gain: 0.28, detune: d });
          this.tone(ctx, t, out, { freq: f * 2, at: i * 0.075, dur: last ? 0.35 : 0.12, gain: 0.07, detune: d });
        });
        this.tone(ctx, t, out, { freq: C6 * 2, at: 0.3, dur: 0.4, gain: 0.05, detune: d + 8 });
        break;
      }
      case "boing": {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.detune.value = d;
        osc.frequency.setValueAtTime(130, t);
        osc.frequency.exponentialRampToValueAtTime(480, t + 0.4);
        const lfo = ctx.createOscillator();
        lfo.frequency.setValueAtTime(19, t);
        lfo.frequency.linearRampToValueAtTime(7, t + 0.55);
        const depth = ctx.createGain();
        depth.gain.setValueAtTime(90, t);
        depth.gain.exponentialRampToValueAtTime(4, t + 0.55);
        lfo.connect(depth).connect(osc.frequency);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.55, t + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
        osc.connect(g).connect(out);
        osc.start(t);
        lfo.start(t);
        osc.stop(t + 0.65);
        lfo.stop(t + 0.65);
        this.tone(ctx, t, out, { type: "triangle", freq: 65, freqEnd: 120, dur: 0.25, gain: 0.25 });
        break;
      }
      case "toot":
      case "rip":
        durationMs = this.fart(ctx, t, out, name, d + (Math.random() * 2 - 1) * PITCH_JITTER[name]);
        break;
      case "rimshot":
      case "airhorn":
      case "dramatic":
      case "applause":
      case "honk":
        durationMs = this.comedy(ctx, t, out, name, d + (Math.random() * 2 - 1) * PITCH_JITTER[name]);
        break;
      case "whoosh": {
        const s = t;
        if (!this.noise) break;
        const src = ctx.createBufferSource();
        src.buffer = this.noise;
        const f = ctx.createBiquadFilter();
        f.type = "bandpass";
        f.Q.value = 1.4;
        f.frequency.setValueAtTime(300, s);
        f.frequency.exponentialRampToValueAtTime(3200, s + 0.22);
        f.frequency.exponentialRampToValueAtTime(600, s + 0.45);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, s);
        g.gain.exponentialRampToValueAtTime(0.6, s + 0.15);
        g.gain.exponentialRampToValueAtTime(0.0001, s + 0.5);
        src.connect(f).connect(g).connect(out);
        src.start(s, Math.random() * 0.4);
        src.stop(s + 0.55);
        break;
      }
      case "snap": {
        // Crisp snap transient + glassy bell chime with a short shimmer echo.
        this.burst(ctx, t, out, { dur: 0.03, gain: 0.4, type: "highpass", freq: 2600 });
        const shimmer = ctx.createDelay(0.5);
        shimmer.delayTime.value = 0.11;
        const fb = ctx.createGain();
        fb.gain.value = 0.38;
        const tone = ctx.createBiquadFilter();
        tone.type = "lowpass";
        tone.frequency.value = 5200;
        const wet = ctx.createGain();
        wet.gain.value = 0.5;
        shimmer.connect(tone).connect(fb).connect(shimmer);
        tone.connect(wet).connect(out);
        const bell = (f: number, at: number, gain: number) => {
          [1, 2.76, 5.4].forEach((ratio, i) => {
            this.tone(ctx, t, out, { freq: f * ratio, at, dur: 0.6 / (i + 1), gain: gain / (i * 1.8 + 1), detune: d });
            this.tone(ctx, t, shimmer, { freq: f * ratio, at, dur: 0.4 / (i + 1), gain: gain / (i * 1.8 + 1), detune: d });
          });
        };
        bell(1567.98, 0.012, 0.22);
        bell(2093.0, 0.07, 0.16);
        // Break the feedback loop once the echo has died away.
        setTimeout(() => {
          shimmer.disconnect();
          fb.disconnect();
          tone.disconnect();
        }, 2500);
        break;
      }
      case "fanfare": {
        const brass = (f: number, at: number, dur: number, gain: number, vibrato = false) => {
          const s = t + at;
          const filter = ctx.createBiquadFilter();
          filter.type = "lowpass";
          filter.Q.value = 2;
          filter.frequency.setValueAtTime(500, s);
          filter.frequency.exponentialRampToValueAtTime(2800, s + 0.05);
          filter.frequency.exponentialRampToValueAtTime(1500, s + Math.min(dur, 0.3));
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, s);
          g.gain.exponentialRampToValueAtTime(gain, s + 0.03);
          g.gain.setValueAtTime(gain * 0.85, s + dur * 0.7);
          g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
          filter.connect(g).connect(out);
          let vib: OscillatorNode | null = null;
          let vibDepth: GainNode | null = null;
          if (vibrato) {
            vib = ctx.createOscillator();
            vib.frequency.value = 5.5;
            vibDepth = ctx.createGain();
            vibDepth.gain.setValueAtTime(0, s);
            vibDepth.gain.linearRampToValueAtTime(f * 0.012, s + 0.35);
            vib.connect(vibDepth);
            vib.start(s);
            vib.stop(s + dur + 0.05);
          }
          [-7, 7].forEach((cents) => {
            const osc = ctx.createOscillator();
            osc.type = "sawtooth";
            osc.frequency.value = f;
            osc.detune.value = d + cents;
            if (vibDepth) vibDepth.connect(osc.frequency);
            osc.connect(filter);
            osc.start(s);
            osc.stop(s + dur + 0.05);
          });
        };
        brass(G4, 0, 0.11, 0.16);
        brass(G4, 0.14, 0.11, 0.16);
        brass(G4, 0.28, 0.11, 0.16);
        [C5, E5, G5].forEach((f) => brass(f, 0.44, 1.0, 0.12, true));
        brass(C6, 0.44, 1.0, 0.06, true);
        this.tone(ctx, t, out, { freq: 95, freqEnd: 48, at: 0.44, dur: 0.35, gain: 0.5 });
        this.burst(ctx, t, out, { at: 0.44, dur: 0.5, gain: 0.08, type: "highpass", freq: 7000 });
        this.tone(ctx, t, out, { freq: C6 * 2, at: 0.46, dur: 0.6, gain: 0.05, detune: d });
        break;
      }
    }
    this.playListeners.forEach((fn) => fn(name, durationMs));
  };
}

/** Shared singleton synth. */
export const sfxEngine = new ToyboxSynth();
export type SfxEngine = ToyboxSynth;

/** Short vibration on phones that support it (Android). No-op elsewhere. */
export function haptic(pattern: number | number[] = 12) {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(pattern);
    } catch {
      /* some browsers throw outside a gesture */
    }
  }
}
