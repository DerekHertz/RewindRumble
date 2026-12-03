import { FART_TONE, renderFartSamples } from "./fart";
import { SampleBank, type ComedyKind, type SampleKind } from "./samples";

/**
 * Toybox synth: UI blips are synthesized live with the Web Audio API; the
 * comedy sounds (farts + soundboard) play bundled Mixkit recordings, with a
 * synth stand-in only until a clip has decoded. The AudioContext is created lazily and resumed
 * on the first user gesture so browsers' autoplay rules are respected.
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
  { name: "toot", label: "Toot", use: "Quick cartoon splats: lobby knockback (3 clips, random pitch)" },
  { name: "rip", label: "Rip", use: "The big ones: strong, triple, classic (3 clips, random pitch)" },
  { name: "snap", label: "Snap", use: "Phone joins via QR, celestial sparkle" },
  { name: "fanfare", label: "Fanfare", use: "Round winner, Wrapped reveal" },
  { name: "whoosh", label: "Whoosh", use: "QR yeet launch, things flying across the TV" },
  { name: "rimshot", label: "Rimshot", use: "GM soundboard: ba-dum-tss after a bad joke (2 recorded clips)" },
  { name: "airhorn", label: "Air Horn", use: "GM soundboard: hype moments (2 recorded clips)" },
  { name: "dramatic", label: "Dramatic", use: "GM soundboard: suspense sting before a reveal (2 recorded clips)" },
  { name: "applause", label: "Applause", use: "GM soundboard: small-crowd applause (2 recorded clips)" },
  { name: "honk", label: "Honk", use: "Lobby honk emote: clown horn (2 recorded clips)" },
];

/** Recorded sounds that get a little random pitch so repeats don't sound copy-pasted. */
const PITCH_JITTER: Record<SampleKind, number> = {
  toot: 150,
  rip: 150,
  honk: 120,
  rimshot: 0,
  airhorn: 40,
  dramatic: 0,
  applause: 0,
};

/** Called with the sound's name and roughly how long it rings, in ms. */
export type SfxPlayListener = (name: ArcadeSfxName, durationMs: number) => void;

/** Approximate length of each synthesized voice (and of a clip's stand-in before it decodes). */
const SYNTH_DURATION_MS: Record<ArcadeSfxName, number> = {
  pop: 120,
  click: 50,
  success: 700,
  boing: 650,
  toot: 600,
  rip: 900,
  snap: 700,
  fanfare: 1500,
  whoosh: 550,
  rimshot: 900,
  airhorn: 950,
  dramatic: 1700,
  applause: 1700,
  honk: 450,
};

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

class ToyboxSynth {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private samples = new SampleBank();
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
    master.connect(comp).connect(ctx.destination);
    const len = Math.floor(ctx.sampleRate * 1);
    const noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.ctx = ctx;
    this.master = master;
    this.noise = noise;
    this.samples.preload(ctx);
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

  // ---- synth stand-ins for recorded clips (used only until a clip decodes) ----
  private fartFallback(ctx: AudioContext, t: number, out: AudioNode, name: "toot" | "rip", d: number) {
    const raw = renderFartSamples(name, ctx.sampleRate);
    const buf = ctx.createBuffer(1, raw.data.length, ctx.sampleRate);
    buf.copyToChannel(raw.data, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.detune.value = d;
    const tone = FART_TONE[name];
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = tone.highpass;
    const boom = ctx.createBiquadFilter();
    boom.type = "peaking";
    boom.frequency.value = tone.boomHz;
    boom.Q.value = 1.2;
    boom.gain.value = tone.boomDb;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = tone.lowpass;
    lp.Q.value = 0.8;
    src.connect(hp).connect(boom).connect(lp).connect(out);
    src.start(t);
  }

  private comedyFallback(ctx: AudioContext, t: number, out: AudioNode, name: ComedyKind, d: number) {
    switch (name) {
      case "rimshot":
        this.tone(ctx, t, out, { freq: 180, freqEnd: 90, dur: 0.12, gain: 0.5, detune: d });
        this.tone(ctx, t, out, { freq: 150, freqEnd: 80, at: 0.16, dur: 0.12, gain: 0.5, detune: d });
        this.burst(ctx, t, out, { at: 0.36, dur: 0.5, gain: 0.35, type: "highpass", freq: 6000 });
        break;
      case "airhorn":
        [440, 554, 659].forEach((f) => this.tone(ctx, t, out, { type: "sawtooth", freq: f, dur: 0.9, gain: 0.1, attack: 0.02, detune: d }));
        break;
      case "dramatic":
        [0, 0.28, 0.56].forEach((at, i) =>
          this.tone(ctx, t, out, { type: "sawtooth", freq: i === 2 ? 98 : 131, at, dur: i === 2 ? 1.1 : 0.24, gain: 0.22, detune: d }),
        );
        break;
      case "applause":
        for (let i = 0; i < 40; i++) {
          this.burst(ctx, t, out, { at: Math.random() * 1.6, dur: 0.03, gain: 0.25, type: "bandpass", freq: 1200 + Math.random() * 2400, q: 2 });
        }
        break;
      case "honk":
        this.tone(ctx, t, out, { type: "square", freq: 330, freqEnd: 300, dur: 0.18, gain: 0.18, detune: d });
        this.tone(ctx, t, out, { type: "square", freq: 330, freqEnd: 300, at: 0.22, dur: 0.22, gain: 0.18, detune: d });
        break;
    }
  }

  // ---- the sounds ---------------------------------------------------------
  play = (name: ArcadeSfxName, opts: PlayOptions = {}) => {
    const v = this.voice(opts.volume ?? 1);
    if (!v) return;
    const { ctx, out, t } = v;
    const d = opts.detune ?? 0;
    let durationMs = SYNTH_DURATION_MS[name];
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
      case "rimshot":
      case "airhorn":
      case "dramatic":
      case "applause":
      case "honk": {
        const clip = this.samples.pick(name);
        if (clip) {
          const src = ctx.createBufferSource();
          src.buffer = clip.buffer;
          const jitter = PITCH_JITTER[name];
          src.detune.value = d + (Math.random() * 2 - 1) * jitter;
          const g = ctx.createGain();
          g.gain.value = clip.gain;
          src.connect(g).connect(out);
          src.start(t, clip.offset);
          // Detune changes the playback rate, so a pitched-down clip rings longer.
          durationMs = ((clip.buffer.duration - clip.offset) * 1000) / 2 ** (src.detune.value / 1200);
          break;
        }
        // Clips still decoding (or unavailable): synthesized stand-in.
        if (name === "toot" || name === "rip") this.fartFallback(ctx, t, out, name, d);
        else this.comedyFallback(ctx, t, out, name, d);
        break;
      }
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
