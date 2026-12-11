import type { SfxClip } from "./clips";
import { ALL_CLIPS, isSampleKind, TakePicker, type SampleKind } from "./samples";

/**
 * Toybox audio: UI blips (click, pop, success…) are synthesized live with the
 * Web Audio API; the comedy soundboard plays recorded clips picked by ear
 * (bundled MP3s, see `samples.ts`), decoded once when audio unlocks so a GM pad
 * fires instantly. The AudioContext is created lazily and resumed on the first
 * user gesture so browsers' autoplay rules are respected.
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
  | "fuelUp"
  | "feudBuzz"
  | "feudFlip"
  | "feudStrike"
  | SampleKind;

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
  "fuelUp",
  "feudBuzz",
  "feudFlip",
  "feudStrike",
  "rimshot",
  "airhorn",
  "dramatic",
  "applause",
  "honk",
  "boom",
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
  { name: "toot", label: "Toot", use: "Lobby knockback: a quick recorded toot (2 takes)" },
  { name: "rip", label: "Rip", use: "Mega rip: big recorded rips, pony rips included (12 takes)" },
  { name: "snap", label: "Snap", use: "Phone joins via QR, celestial sparkle" },
  { name: "fanfare", label: "Fanfare", use: "Round winner, Wrapped reveal" },
  { name: "whoosh", label: "Whoosh", use: "QR yeet launch, things flying across the TV" },
  { name: "fuelUp", label: "Fuel Up", use: "Act 4: a squad nails a task, the rocket's tank glugs up a notch" },
  { name: "feudBuzz", label: "Feud Buzz", use: "Family Feud: a phone buzzes in first (game-show buzzer)" },
  { name: "feudFlip", label: "Feud Flip", use: "Family Feud: an answer tile flips over (ding!)" },
  { name: "feudStrike", label: "Feud Strike", use: "Family Feud: a wrong answer, the big red X" },
  { name: "rimshot", label: "Rimshot", use: "GM soundboard: ba-dum-bum after a bad joke (4 takes)" },
  { name: "airhorn", label: "Air Horn", use: "GM soundboard: hype moments, a truck horn blast" },
  { name: "dramatic", label: "Dramatic", use: "GM soundboard: orchestral big hit or sting by Kevin MacLeod (2 takes)" },
  { name: "applause", label: "Applause", use: "GM soundboard: a room of teens cheering \"Yeah!\"" },
  { name: "honk", label: "Honk", use: "Lobby honk emote: bike trumpet horn squeeze (3 takes)" },
  { name: "boom", label: "Boom", use: "Goal Bingo: each row's demolition charge, a recorded explosion (a quiet, pitched-down thud for an empty row)" },
];

/** Called with the sound's name and roughly how long it rings, in ms. */
export type SfxPlayListener = (name: ArcadeSfxName, durationMs: number) => void;

/** Approximate length of each UI voice. Comedy clips report their own take's length. */
const SYNTH_DURATION_MS: Record<Exclude<ArcadeSfxName, SampleKind>, number> = {
  pop: 120,
  click: 50,
  success: 700,
  boing: 650,
  snap: 700,
  fanfare: 1500,
  whoosh: 550,
  fuelUp: 420,
  feudBuzz: 600,
  feudFlip: 650,
  feudStrike: 850,
};

/**
 * A comedy press that cannot sound at once (its kind has no decoded take yet, or the context is
 * still resuming) plays late only if it can start within this long of the press; later it is dropped.
 */
export const LATE_PLAY_MS = 400;
/** Most presses of one kind held at once (each with its own `LATE_PLAY_MS` window); a newer press pushes out the oldest. */
export const MAX_HELD_PER_KIND = 3;
/**
 * A held press of one kind starts at least this long after the previous start of its kind (any start), and
 * keeps the gap it was pressed with after a press it waited alongside, so two hits never land as one louder
 * hit. A press that can't get such a slot by its `LATE_PLAY_MS` deadline is dropped, never stacked.
 */
export const HELD_STAGGER_MS = 80;
/** A clip whose fetch or decode failed is retried on a later unlock or press, after this long, doubling per failure. */
export const CLIP_RETRY_BASE_MS = 2000;
const CLIP_RETRY_MAX_MS = 60_000;

/** `decodeAudioData` with the callback form older Safari still needs. */
function decodeClip(ctx: AudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    const p = ctx.decodeAudioData(data, resolve, reject) as Promise<AudioBuffer> | undefined;
    p?.then(resolve, reject);
  });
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
  /**
   * Asked again when a held comedy press could finally start (and before a press sounds at once):
   * `false` drops it unheard. Lets a caller's own mute (the /tv room mute) reach presses still waiting.
   */
  canSound?: () => boolean;
  /** A recorded kind's take id (`SFX_CLIPS`) to play instead of a random one, once it is decoded. */
  take?: string;
}

type AudioCtor = typeof AudioContext;

const GESTURE_EVENTS = ["pointerdown", "keydown", "touchend"] as const;

/** A comedy press in its kind's queue: every press passes through it, most leave it at once. */
interface PendingPress {
  kind: SampleKind;
  out: GainNode;
  rate: number;
  canSound?: () => boolean;
  take?: string;
  /** `Date.now()` when it was pressed. */
  pressedAt: number;
  /** `Date.now()` after which it is too late to sound. */
  deadline: number;
  /** Engine-wide press count, so "pressed before that start" holds within one millisecond too. */
  seq: number;
  /** True only during its own press, when nothing of its kind waits or just started late: it may start at once. */
  free: boolean;
}

/** Not running, but a resume (inside a gesture, for autoplay) can start it: "interrupted" is iOS's take on "suspended". */
const isPaused = (ctx: AudioContext) => (ctx.state as string) === "suspended" || (ctx.state as string) === "interrupted";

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
const B5 = 987.77;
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

export class ToyboxSynth {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private takes = new TakePicker();
  private clips = new Map<string, AudioBuffer>();
  private loading = new Map<string, Promise<void>>();
  private failures = new Map<string, { count: number; retryAt: number }>();
  /** Held presses per kind, oldest first, at most `MAX_HELD_PER_KIND`. */
  private pending = new Map<SampleKind, PendingPress[]>();
  /**
   * The last start of each kind: when that press was pressed, when it started (`Date.now()`), whether it was held,
   * and the press count then (earlier presses waited alongside it).
   */
  private lastStart = new Map<SampleKind, { pressedAt: number; at: number; late: boolean; seq: number }>();
  private presses = 0;
  /** Per kind with held presses, the one timer that runs `pump` again (see there). */
  private wakes = new Map<SampleKind, ReturnType<typeof setTimeout>>();
  /** Kinds whose `pump` is on the stack: a nested pump (from outside code it called) leaves the work to it. */
  private pumping = new Set<SampleKind>();
  /** The resume() a press started and that has not settled yet; presses wait on it instead of asking again. */
  private resuming: Promise<void> | null = null;
  private settings: SfxSettings = { muted: false, volume: 0.8, unlocked: false };
  private listeners = new Set<() => void>();
  private playListeners = new Set<SfxPlayListener>();
  /** Live `installUnlockListeners` installs: gesture listeners are armed only while one wants them. */
  private unlockOwners = 0;
  private gestureArmed = false;

  // ---- settings store (useSyncExternalStore-compatible) --------------------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSettings = (): SfxSettings => this.settings;

  /** Notified each time a sound actually starts (a late comedy press when it starts, a dropped one never), with roughly how long it rings (so music can duck under it). */
  onPlay = (fn: SfxPlayListener) => {
    this.playListeners.add(fn);
    return () => {
      this.playListeners.delete(fn);
    };
  };

  private update(patch: Partial<SfxSettings>) {
    this.settings = { ...this.settings, ...patch };
    // A muted engine forgets held presses: unmuting later must not set off a stale blast.
    if (this.settings.muted) this.dropPending();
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
    // However the context comes to run (a gesture, the browser), held presses get their chance; whenever it
    // stops (an iOS interruption, a suspend), the next tap anywhere must be able to resume it.
    ctx.addEventListener?.("statechange", () => (ctx.state === "running" ? this.onRunning() : this.armGestures()));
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
    this.startLoads();
    if (isPaused(ctx)) {
      // iOS needs a buffer to actually play inside the gesture.
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, 22050);
      src.connect(ctx.destination);
      src.start(0);
      // Always ask from a gesture: a resume() a press made earlier may be parked until one comes.
      this.resume(ctx, true);
    } else {
      this.onRunning();
    }
  };

  /**
   * `ctx.resume()`, settling through `onRunning`. Outside a gesture it is asked at most once at a time,
   * so pad spam while autoplay is blocked doesn't pile up promises the browser never settles.
   */
  private resume(ctx: AudioContext, gesture = false) {
    if (this.resuming && !gesture) return;
    const p: Promise<void> = ctx
      .resume()
      .then(this.onRunning, () => {})
      .then(() => {
        if (this.resuming === p) this.resuming = null;
      });
    this.resuming = p;
  }

  /** Runs whenever the context may have started running: marks audio unlocked, drops the gesture listeners, plays held presses. */
  private onRunning = () => {
    if (this.ctx?.state !== "running") return;
    if (!this.settings.unlocked) this.update({ unlocked: true });
    this.disarmGestures();
    this.flushPending();
  };

  private onGesture = () => this.unlock();

  /** Listens for the next gesture to (re)start the context, while an install wants it and the context isn't running. */
  private armGestures() {
    if (this.gestureArmed || !this.unlockOwners || this.ctx?.state === "running" || typeof window === "undefined") return;
    this.gestureArmed = true;
    GESTURE_EVENTS.forEach((e) => window.addEventListener(e, this.onGesture, true));
  }

  private disarmGestures() {
    if (!this.gestureArmed) return;
    this.gestureArmed = false;
    GESTURE_EVENTS.forEach((e) => window.removeEventListener(e, this.onGesture, true));
  }

  /**
   * Unlocks audio on the next user gesture, and again after any later interruption. The listeners are on
   * only while the context isn't running (`unlock` drops them once it runs, even when `resume()` settles
   * after the gesture). Returns the teardown.
   */
  installUnlockListeners = () => {
    if (typeof window === "undefined") return () => {};
    this.unlockOwners++;
    this.armGestures();
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      if (--this.unlockOwners === 0) this.disarmGestures();
    };
  };

  // ---- primitives ---------------------------------------------------------
  private voice(gain = 1): { ctx: AudioContext; out: GainNode; t: number } | null {
    if (this.settings.muted) return null;
    const ctx = this.ensure();
    if (!ctx || !this.master) return null;
    if (isPaused(ctx)) {
      this.resume(ctx);
      // A press on a stopped context: make sure the next tap can start it, statechange or not.
      this.armGestures();
    }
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

  // ---- recorded comedy clips ------------------------------------------------
  /**
   * Fetches and decodes every comedy clip not yet loaded (about 0.6 MB in all). Runs on unlock, so by
   * the time a GM presses a pad the buffers are ready. Each clip loads on its own: a pad waits only
   * for its own kind, and a clip that fails stays out of the rotation until a later unlock or press
   * retries it after a backoff. Resolves once every load started so far has settled.
   */
  preload = (): Promise<void> => {
    this.startLoads();
    return Promise.all(this.loading.values()).then(() => undefined);
  };

  /** Starts loading every clip not loaded, not loading and not inside a failure's backoff. Nothing waits on it. */
  private startLoads() {
    const ctx = this.ensure();
    if (!ctx) return;
    const now = Date.now();
    for (const clip of ALL_CLIPS) {
      if (this.clips.has(clip.id) || this.loading.has(clip.id)) continue;
      if (now < (this.failures.get(clip.id)?.retryAt ?? 0)) continue;
      this.loading.set(clip.id, this.load(ctx, clip));
    }
  }

  private async load(ctx: AudioContext, clip: SfxClip) {
    try {
      const res = await fetch(clip.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.clips.set(clip.id, await decodeClip(ctx, await res.arrayBuffer()));
      this.failures.delete(clip.id);
    } catch (err) {
      const count = (this.failures.get(clip.id)?.count ?? 0) + 1;
      const wait = Math.min(CLIP_RETRY_MAX_MS, CLIP_RETRY_BASE_MS * 2 ** (count - 1));
      this.failures.set(clip.id, { count, retryAt: Date.now() + wait });
      console.warn(`[sfx] could not load ${clip.id}`, err);
    } finally {
      this.loading.delete(clip.id);
      this.flushPending();
    }
  }

  /**
   * Starts a decoded take of the queued press's kind at `now` if the context is running; false (and nothing changed)
   * when it cannot sound yet. The press leaves its queue, and the start is recorded, before any play listener runs.
   */
  private startClip(p: PendingPress, now: number): boolean {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return false;
    const take = this.takes.pick(p.kind, (id) => this.clips.has(id) && (!p.take || id === p.take));
    if (!take) return false;
    this.unhold(p, false);
    this.lastStart.set(p.kind, { pressedAt: p.pressedAt, at: now, late: !p.free, seq: this.presses });
    const src = ctx.createBufferSource();
    src.buffer = this.clips.get(take.id)!;
    // playbackRate, not detune: detune on buffer sources is missing in older iOS Safari.
    if (p.rate !== 1) src.playbackRate.value = p.rate;
    src.connect(p.out);
    src.start(ctx.currentTime);
    const durationMs = take.ms / p.rate;
    this.playListeners.forEach((fn) => fn(p.kind, durationMs));
    return true;
  }

  /** Whether a press may still sound: the engine is unmuted and its caller still wants it. */
  private wanted(p: { canSound?: () => boolean }) {
    return !this.settings.muted && (p.canSound?.() ?? true);
  }

  /** Takes a press off its kind's queue; `silence` also cuts its output (it will never sound). */
  private unhold(p: PendingPress, silence: boolean) {
    const queue = this.pending.get(p.kind) ?? [];
    const i = queue.indexOf(p);
    if (i >= 0) queue.splice(i, 1);
    if (!queue.length) {
      this.pending.delete(p.kind);
      clearTimeout(this.wakes.get(p.kind));
      this.wakes.delete(p.kind);
    }
    if (silence) p.out.disconnect();
  }

  /** Forgets a held press without sounding it. */
  private drop(p: PendingPress) {
    this.unhold(p, true);
  }

  private dropPending() {
    [...this.pending.values()].flat().forEach((p) => this.drop(p));
  }

  /**
   * Drops the presses of `kind` no longer wanted or past their deadline, so they hold no `MAX_HELD_PER_KIND` slot.
   * Newest first, so the head's `canSound` is the last outside code asked; the clock is read after each.
   */
  private prune(kind: SampleKind) {
    for (const p of [...(this.pending.get(kind) ?? [])].reverse()) if (!this.wanted(p) || Date.now() > p.deadline) this.drop(p);
  }

  /**
   * The earliest a press may start: at once for a free press; otherwise `HELD_STAGGER_MS` after the last start of its
   * kind, or its own press gap after that press if it was pressed before that start (it waited alongside).
   */
  private onsetOf(p: PendingPress) {
    const last = this.lastStart.get(p.kind);
    if (p.free || !last) return -Infinity;
    return last.at + Math.max(HELD_STAGGER_MS, p.seq <= last.seq ? p.pressedAt - last.pressedAt : 0);
  }

  /** Runs `pump(kind)` again in `ms`, replacing the kind's earlier wake. */
  private wake(kind: SampleKind, ms: number) {
    clearTimeout(this.wakes.get(kind));
    this.wakes.set(kind, setTimeout(() => this.pump(kind), ms));
  }

  /**
   * Starts the queued presses of `kind` that can sound now, oldest first, one at a time. Drops every one no longer
   * wanted, past its deadline, or whose onset would be, and the oldest while more than `MAX_HELD_PER_KIND` wait. Then
   * wakes again for whatever the head waits on: its onset, or just past its deadline while it waits for a decode or
   * the context. `canSound` and play listeners are outside code that may mute, press again, or let time pass, so
   * every step re-reads the queue, settings and clock, and a nested pump of the same kind returns at once: the
   * running loop picks up whatever changed.
   */
  private pump(kind: SampleKind) {
    if (this.pumping.has(kind)) return;
    this.pumping.add(kind);
    try {
      for (;;) {
        this.prune(kind);
        const queue = this.pending.get(kind);
        const p = queue?.[0];
        if (!p) return;
        const now = Date.now();
        const onset = Math.max(now, this.onsetOf(p));
        if (onset <= now && this.startClip(p, now)) continue;
        if (onset > p.deadline || queue!.length > MAX_HELD_PER_KIND) this.drop(p);
        else return this.wake(kind, (onset > now ? onset : p.deadline + 1) - now);
      }
    } finally {
      this.pumping.delete(kind);
    }
  }

  /** Gives every kind's held presses their chance (a clip decoded, the context runs). */
  private flushPending() {
    [...this.pending.keys()].forEach((kind) => this.pump(kind));
  }

  /**
   * Queues a press of `kind` and pumps: it plays now if it can, else waits (pushing out the oldest live one past
   * `MAX_HELD_PER_KIND`) until it can start within `LATE_PLAY_MS`. Only a press with nothing of its kind waiting, no
   * held start under `HELD_STAGGER_MS` ago and no pump of its kind running (a play listener's press) is free to skip
   * the stagger, and only during this call.
   */
  private clip(kind: SampleKind, out: GainNode, detune: number, canSound?: () => boolean, take?: string) {
    // Every press also retries, in the background, takes whose backoff has run out.
    this.startLoads();
    this.prune(kind);
    const now = Date.now();
    const last = this.lastStart.get(kind);
    const free = !this.pending.has(kind) && !this.pumping.has(kind) && !(last?.late && now < last.at + HELD_STAGGER_MS);
    const press: PendingPress = { kind, out, rate: 2 ** (detune / 1200), canSound, take, pressedAt: now, deadline: now + LATE_PLAY_MS, seq: ++this.presses, free };
    this.pending.set(kind, [...(this.pending.get(kind) ?? []), press]);
    this.pump(kind);
    press.free = false;
  }

  // ---- the sounds ---------------------------------------------------------
  play = (name: ArcadeSfxName, opts: PlayOptions = {}) => {
    if (opts.canSound?.() === false) return;
    const v = this.voice(opts.volume ?? 1);
    if (!v) return;
    const { ctx, out, t } = v;
    const d = opts.detune ?? 0;
    if (isSampleKind(name)) {
      this.clip(name, out, d, opts.canSound, opts.take);
      return;
    }
    const durationMs = SYNTH_DURATION_MS[name];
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
      case "fuelUp": {
        // DER-74: a quick rising arcade power-up: a square-wave glug sweeping up, then a bright four-note arpeggio
        // (G5 C6 E6 G6) with a sparkle on top. Short and light so it can fire on every Sync Squad success.
        this.tone(ctx, t, out, { type: "square", freq: 330, freqEnd: 880, dur: 0.09, gain: 0.09, attack: 0.003, detune: d });
        [G5, C6, C6 * 1.26, C6 * 1.5].forEach((f, i) => {
          const last = i === 3;
          this.tone(ctx, t, out, { type: "square", freq: f, at: 0.06 + i * 0.05, dur: last ? 0.22 : 0.07, gain: 0.1, attack: 0.002, detune: d });
          this.tone(ctx, t, out, { type: "triangle", freq: f * 2, at: 0.06 + i * 0.05, dur: last ? 0.2 : 0.06, gain: 0.05, detune: d });
        });
        this.burst(ctx, t, out, { at: 0.21, dur: 0.05, gain: 0.06, type: "highpass", freq: 6000 });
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
      case "feudBuzz": {
        // A fat game-show buzzer: two detuned squares a fifth apart, held, with a rasp on top.
        [196, 294].forEach((f) => {
          [-9, 9].forEach((cents) =>
            this.tone(ctx, t, out, { type: "square", freq: f, dur: 0.55, gain: 0.09, attack: 0.006, detune: d + cents }),
          );
        });
        this.burst(ctx, t, out, { dur: 0.5, gain: 0.05, type: "bandpass", freq: 1800, q: 3 });
        break;
      }
      case "feudFlip": {
        // The tile turns (a quick clack) and the answer lands with a bright two-note ding.
        this.burst(ctx, t, out, { dur: 0.04, gain: 0.25, type: "bandpass", freq: 2400, q: 2 });
        [E5 * 2, B5 * 2].forEach((f, i) => {
          this.tone(ctx, t, out, { type: "triangle", freq: f, at: 0.05 + i * 0.09, dur: 0.5, gain: 0.22, detune: d });
          this.tone(ctx, t, out, { freq: f * 2.01, at: 0.05 + i * 0.09, dur: 0.3, gain: 0.06, detune: d });
        });
        break;
      }
      case "feudStrike": {
        // The wrong-answer honk: a low, sour sawtooth chord that sags as it dies.
        [110, 116.5, 155].forEach((f) => {
          this.tone(ctx, t, out, { type: "sawtooth", freq: f, freqEnd: f * 0.94, dur: 0.8, gain: 0.11, attack: 0.01, detune: d });
        });
        this.burst(ctx, t, out, { dur: 0.7, gain: 0.06, type: "lowpass", freq: 900 });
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
