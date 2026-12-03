/**
 * Acoustic-model fart synthesis (100% procedural, MIT, no recorded clips).
 *
 * A real fart is a source-filter system, much like a voice:
 * - Source: a flapping sphincter lets out a train of asymmetric air puffs
 *   (a glottal-style pulse with period and amplitude jitter) plus a sub pulse.
 * - Flap: the "wet flap" is an irregular 12–40 Hz flutter that both bends the
 *   pitch (FM) and chokes the airflow shut (AM), occasionally slapping out a
 *   wet splat crackle.
 * - Filter: the body acts as two sweeping resonant formants (F1/F2), with a
 *   breathy air-puff hiss on top and a waveshaper for harmonic grit.
 * - Performance: each take is a little script of "puffs" (stages, stutters,
 *   sputters and a squeak) so the comic timing reads instantly.
 *
 * Rendering is pure JS on a Float32Array (no AudioContext), so takes can be
 * auditioned in Node and unit-tested for length and loudness.
 */

export type FartKind = "toot" | "rip";

/** Every take per fart kind. The engine cycles them randomly, never the same twice in a row. */
export const FART_TAKES = {
  toot: ["squeaker-flap", "pffft-splat", "question-squeak"],
  rip: ["couch-shaker", "triple-stutter"],
} as const satisfies Record<FartKind, readonly string[]>;

export type FartTakeId<K extends FartKind = FartKind> = (typeof FART_TAKES)[K][number];

export interface FartSamples {
  sampleRate: number;
  take: FartTakeId;
  data: Float32Array<ArrayBuffer>;
}

type Curve = (u: number) => number;

/** One continuous voiced segment of a take; `u` runs 0..1 across the puff. */
interface Puff {
  /** Start and length, in seconds. */
  at: number;
  dur: number;
  /** Fundamental (Hz) over the puff. */
  pitch: Curve;
  gain: number;
  attack?: number;
  release?: number;
  /** Flap flutter rate range (Hz); each flap picks a new rate inside it. */
  flutter: [number, number];
  /** Flutter pitch bend depth (fraction of the pitch). */
  fm: number;
  /** Flutter choke depth (0 = steady stream, 1 = fully closes every flap). */
  am: number;
  /** Fraction of each period the sphincter is open. */
  oq: number;
  /** Turbulence inside each puff (0..1). */
  breath: number;
  /** Buzzy sawtooth edge mixed into the pulse. */
  saw?: number;
  /** Sub pulse an octave below. */
  sub?: number;
  /** Vocal-tract formants (Hz) and their resonance. */
  f1: Curve;
  f2: Curve;
  q1?: number;
  q2?: number;
  /** Unfiltered low body mixed under the formants. */
  body?: number;
  /** Air-puff hiss amount and centre (Hz). */
  hiss?: number;
  hissHz?: number;
  /** Waveshaper drive (1 = clean). */
  grit?: number;
  /** Wet splat crackles per second. */
  crackle?: number;
  /** Puff-relative time after which the stream sputters on and off (omit = never). */
  sputter?: number;
  /** Per-period pitch jitter (fraction). */
  jitter?: number;
}

/** RBJ biquad, recomputed every few samples while formants sweep. */
class Biquad {
  private b0 = 0;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(private sampleRate: number) {}

  private coeffs(f: number, q: number) {
    const w = (2 * Math.PI * Math.min(Math.max(f, 20), this.sampleRate * 0.45)) / this.sampleRate;
    return { cos: Math.cos(w), alpha: Math.sin(w) / (2 * Math.max(q, 0.1)) };
  }

  /** Constant 0 dB peak bandpass. */
  bandpass(f: number, q: number) {
    const { cos, alpha } = this.coeffs(f, q);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b1 = 0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
    return this;
  }

  lowpass(f: number, q: number) {
    const { cos, alpha } = this.coeffs(f, q);
    const a0 = 1 + alpha;
    this.b0 = (1 - cos) / 2 / a0;
    this.b1 = (1 - cos) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
    return this;
  }

  run(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** Asymmetric glottal-style puff: slow opening, snappy closure, silent while shut. */
function glottal(x: number, oq: number): number {
  if (x >= oq) return 0;
  const open = oq * 0.65;
  if (x < open) return 0.5 * (1 - Math.cos((Math.PI * x) / open));
  return Math.cos(((Math.PI / 2) * (x - open)) / (oq - open));
}

const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
/** Exponential glide from `a` to `b`. */
const glide = (a: number, b: number, u: number) => a * (b / a) ** u;
const between = (rand: () => number, lo: number, hi: number) => lo + rand() * (hi - lo);

function renderPuff(out: Float32Array, sampleRate: number, p: Puff, rand: () => number) {
  const start = Math.floor(p.at * sampleRate);
  const n = Math.min(Math.floor(p.dur * sampleRate), out.length - start);
  if (n <= 0) return;
  const tmp = new Float32Array(n);
  const f1 = new Biquad(sampleRate);
  const f2 = new Biquad(sampleRate);
  const body = new Biquad(sampleRate).lowpass(520, 0.8);
  const hissF = new Biquad(sampleRate).bandpass(p.hissHz ?? 1800, 0.9);
  const q1 = p.q1 ?? 5;
  const q2 = p.q2 ?? 6;
  const pickRate = () => between(rand, p.flutter[0], p.flutter[1]);

  let x = 1; // start a puff immediately
  let jit = 1;
  let amp = 1;
  let oq = p.oq;
  let subPhase = 0;
  let lfoPhase = rand();
  let lfoRate = pickRate();
  let splat = 0;
  let splatDecay = 0;
  const crackle = p.crackle ?? 0;
  const splatAt = () => {
    splat = 0.5 + rand() * 0.7;
    splatDecay = Math.exp(-1 / (sampleRate * (0.003 + rand() * 0.009)));
  };

  for (let i = 0; i < n; i++) {
    const u = i / n;
    if (i % 32 === 0) {
      f1.bandpass(p.f1(u), q1);
      f2.bandpass(p.f2(u), q2);
    }

    // Irregular wet flap: each cycle picks a new rate, and may slap out a splat.
    lfoPhase += lfoRate / sampleRate;
    if (lfoPhase >= 1) {
      lfoPhase -= 1;
      lfoRate = pickRate();
      if (crackle && rand() < crackle / lfoRate) splatAt();
    }
    if (crackle && rand() < (crackle * 0.25) / sampleRate) splatAt();
    const lfo = Math.sin(2 * Math.PI * lfoPhase);

    const f = Math.max(20, p.pitch(u) * (1 + p.fm * lfo));
    x += (f / sampleRate) * jit;
    if (x >= 1) {
      x -= Math.floor(x);
      jit = 1 + (rand() - 0.5) * (p.jitter ?? 0.12);
      amp = 0.72 + rand() * 0.28;
      oq = p.oq * (0.85 + rand() * 0.3);
    }
    subPhase += f / (2 * sampleRate);
    if (subPhase >= 1) subPhase -= 1;

    const noise = rand() * 2 - 1;
    const pulse = glottal(x, oq);
    const sub = Math.max(0, Math.sin(2 * Math.PI * subPhase)) ** 2;
    const choke = 1 - p.am * (0.5 + 0.5 * lfo);
    let src = amp * (pulse * (1 - p.breath) + pulse * p.breath * noise);
    src += (p.saw ?? 0) * (2 * x - 1) * 0.5 * (1 - p.breath);
    src += (p.sub ?? 0) * sub;
    src *= choke;
    src += splat * noise;
    splat *= splatDecay;

    const air = (p.hiss ?? 0) * hissF.run(noise) * choke * (0.3 + pulse);
    tmp[i] = (p.body ?? 0.5) * body.run(src) + f1.run(src) + 0.7 * f2.run(src) + air;
  }

  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(tmp[i]!));
  if (peak === 0) return;
  const drive = p.grit ?? 1;
  const norm = drive > 1 ? 1 / Math.tanh(drive) : 1;

  const attack = Math.max(1, (p.attack ?? 0.012) * sampleRate);
  const release = Math.max(1, (p.release ?? 0.03) * sampleRate);
  let gateOn = true;
  let gateLevel = 1;
  let nextGate = 0;
  let dcX = 0;
  let dcY = 0;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    if (p.sputter !== undefined && u >= p.sputter && i >= nextGate) {
      gateOn = !gateOn;
      nextGate = i + sampleRate * (gateOn ? 0.025 + rand() * 0.06 : 0.012 + rand() * 0.03);
    }
    gateLevel += ((gateOn ? 1 : 0) - gateLevel) * 0.02;
    let v = tmp[i]! / peak;
    if (drive > 1) v = Math.tanh(drive * v) * norm;
    // DC blocker: the puff train is unipolar.
    const y = v - dcX + 0.995 * dcY;
    dcX = v;
    dcY = y;
    const env = Math.min(1, i / attack) * Math.min(1, (n - i) / release) * (1 - 0.2 * u);
    out[start + i]! += y * env * gateLevel * p.gain;
  }
}

/** A tiny high-pitched comic squeak to button a take. */
function squeak(at: number, dur: number, from: number, peak: number, to: number, gain: number): Puff {
  return {
    at,
    dur,
    gain,
    attack: 0.006,
    release: 0.025,
    pitch: (u) => (u < 0.45 ? glide(from, peak, u / 0.45) : glide(peak, to, (u - 0.45) / 0.55)),
    flutter: [9, 14],
    fm: 0.025,
    am: 0.12,
    oq: 0.55,
    breath: 0.06,
    f1: (u) => (u < 0.45 ? glide(from, peak, u / 0.45) : glide(peak, to, (u - 0.45) / 0.55)),
    f2: () => 1500,
    q1: 4,
    q2: 3,
    body: 0.3,
    hiss: 0.05,
    hissHz: 3200,
  };
}

type Script = { puffs: Puff[]; dur: number };

const TAKES: { [K in FartKind]: Record<FartTakeId<K>, (rand: () => number) => Script> } = {
  toot: {
    // Classic squeaker-flap: a flappy buzz that bends up then sags, with a squeak tail.
    "squeaker-flap": (rand) => {
      const dur = between(rand, 0.42, 0.62);
      const base = between(rand, 62, 95);
      return {
        dur,
        puffs: [
          {
            at: 0,
            dur: dur - 0.06,
            gain: 1,
            pitch: (u) => base * (u < 0.22 ? 1 + 0.45 * (u / 0.22) : 1.45 - 0.75 * ((u - 0.22) / 0.78)),
            flutter: [18, 34],
            fm: 0.14,
            am: 0.55,
            oq: 0.42,
            breath: 0.18,
            saw: 0.3,
            sub: 0.35,
            f1: (u) => lerp(220, 140, u),
            f2: (u) => lerp(620, 380, u),
            body: 0.55,
            hiss: 0.12,
            grit: 1.8,
            crackle: 4,
            sputter: 0.84,
            jitter: 0.12,
          },
          squeak(dur - 0.1, 0.09, 380, 560, 470, 0.32),
        ],
      };
    },
    // Quick wet pffft-splat: bubbly burst, choppy flutter, snappy slide down into a splat.
    "pffft-splat": (rand) => {
      const dur = between(rand, 0.36, 0.5);
      return {
        dur,
        puffs: [
          {
            at: 0,
            dur: 0.09,
            gain: 0.7,
            attack: 0.003,
            release: 0.04,
            pitch: (u) => glide(130, 110, u),
            flutter: [25, 27],
            fm: 0.05,
            am: 0.9,
            oq: 0.5,
            breath: 0.75,
            f1: () => 900,
            f2: () => 2200,
            q1: 1.5,
            q2: 1.5,
            body: 0.3,
            hiss: 0.5,
            hissHz: 2400,
            grit: 1.5,
          },
          {
            at: 0.04,
            dur: dur - 0.04,
            gain: 1,
            pitch: (u) => glide(120, 52, u),
            flutter: [24, 28],
            fm: 0.1,
            am: 0.8,
            oq: 0.45,
            breath: 0.35,
            sub: 0.3,
            f1: (u) => lerp(300, 160, u),
            f2: (u) => lerp(900, 450, u),
            q1: 3,
            q2: 4,
            body: 0.6,
            hiss: 0.2,
            grit: 2.2,
            crackle: 40,
            sputter: 0.62,
            jitter: 0.2,
          },
        ],
      };
    },
    // Cheeky question-mark squeak: tight, higher, rises like a question then droops.
    "question-squeak": (rand) => {
      const dur = between(rand, 0.38, 0.54);
      return {
        dur,
        puffs: [
          {
            at: 0,
            dur,
            gain: 1,
            pitch: (u) => (u < 0.35 ? glide(155, 210, u / 0.35) : glide(210, 115, (u - 0.35) / 0.65)),
            flutter: [30, 42],
            fm: 0.06,
            am: 0.35,
            oq: 0.3,
            breath: 0.1,
            saw: 0.3,
            f1: (u) => lerp(420, 270, u),
            f2: (u) => lerp(1150, 750, u),
            q1: 6,
            q2: 7,
            body: 0.4,
            hiss: 0.06,
            grit: 1.4,
            sputter: 0.9,
            jitter: 0.06,
          },
        ],
      };
    },
  },
  rip: {
    // The 3-stage couch-shaker: sub-rumble flap, warbling mid-rip crescendo, sputtering tail + squeak.
    "couch-shaker": (rand) => {
      const dur = between(rand, 1.8, 2.2);
      const low = between(rand, 48, 75);
      const s2 = dur * 0.34;
      const s2Dur = dur * 0.42;
      const tail = s2 + s2Dur - 0.04;
      const squeakAt = dur - 0.12;
      const puffs: Puff[] = [
        {
          at: 0,
          dur: dur * 0.38,
          gain: 0.85,
          release: 0.06,
          pitch: (u) => low * (1 + 0.15 * Math.sin(Math.PI * u)),
          flutter: [12, 22],
          fm: 0.2,
          am: 0.85,
          oq: 0.5,
          breath: 0.3,
          saw: 0.2,
          sub: 0.6,
          f1: () => 180,
          f2: () => 480,
          q1: 3,
          q2: 4,
          body: 0.8,
          hiss: 0.15,
          grit: 3.5,
          crackle: 18,
          jitter: 0.25,
        },
        {
          at: s2,
          dur: s2Dur,
          gain: 1,
          attack: 0.05,
          release: 0.05,
          pitch: (u) => (70 + 30 * Math.sin(Math.PI * u)) * (1 + 0.1 * Math.sin(2 * Math.PI * 6 * u * s2Dur)),
          flutter: [18, 30],
          fm: 0.16,
          am: 0.6,
          oq: 0.45,
          breath: 0.3,
          sub: 0.4,
          f1: (u) => 200 + 160 * Math.sin(Math.PI * u),
          f2: (u) => 560 + 300 * Math.sin(Math.PI * u),
          q1: 4,
          q2: 5,
          body: 0.6,
          hiss: 0.2,
          grit: 2.8,
          crackle: 60,
          jitter: 0.2,
        },
      ];
      // pff-pff-pffft: decelerating sputters, each a little lower and quieter.
      const count = 3 + Math.floor(rand() * 3);
      const span = squeakAt - tail - 0.02;
      const ratio = 1.35;
      const unit = span / ((ratio ** count - 1) / (ratio - 1));
      let at = tail;
      for (let i = 0; i < count; i++) {
        const gap = unit * ratio ** i;
        const top = lerp(90, 62, i / count);
        puffs.push({
          at,
          dur: gap * 0.62,
          gain: 0.75 * 0.85 ** i,
          attack: 0.005,
          release: 0.02,
          pitch: (u) => glide(top, top * 0.8, u),
          flutter: [20, 30],
          fm: 0.12,
          am: 0.5,
          oq: 0.45,
          breath: 0.5,
          sub: 0.25,
          f1: () => 240,
          f2: () => 700,
          q1: 3,
          q2: 4,
          body: 0.5,
          hiss: 0.35,
          grit: 2,
          crackle: 30,
          jitter: 0.25,
        });
        at += gap;
      }
      puffs.push(squeak(squeakAt, 0.11, 430, 610, 420, 0.38));
      return { dur, puffs };
    },
    // Triple-stutter trombone rip: brr-BRRR-BRRRRRRRT! then a tiny squeak.
    "triple-stutter": (rand) => {
      const lens = [between(rand, 0.24, 0.3), between(rand, 0.36, 0.44), between(rand, 0.8, 1.0)];
      const tops = [95, 82, 68].map((f) => f * between(rand, 0.9, 1.1));
      const flutters: Array<[number, number]> = [
        [20, 26],
        [22, 30],
        [24, 34],
      ];
      const puffs: Puff[] = [];
      let at = 0;
      lens.forEach((len, i) => {
        const top = tops[i]!;
        puffs.push({
          at,
          dur: len,
          gain: [0.55, 0.75, 1][i]!,
          attack: 0.008,
          release: 0.04,
          pitch: (u) => glide(top, top * 0.75, u),
          flutter: flutters[i]!,
          fm: 0.14,
          am: [0.6, 0.7, 0.85][i]!,
          oq: 0.46,
          breath: 0.3,
          saw: 0.25,
          sub: 0.45,
          f1: (u) => lerp(260, 170, u),
          f2: (u) => lerp(720, 430, u),
          q1: 4,
          q2: 5,
          body: 0.65,
          hiss: 0.15,
          grit: [2, 2.6, 3.4][i]!,
          crackle: [10, 25, 55][i]!,
          ...(i === 2 ? { sputter: 0.8 } : {}),
          jitter: 0.2,
        });
        at += len + (i < 2 ? between(rand, 0.07, 0.12) : 0.03);
      });
      puffs.push(squeak(at, 0.11, 480, 680, 560, 0.36));
      return { dur: at + 0.11, puffs };
    },
  },
};

/** Picks a random take, never the same one twice in a row. */
export class FartTakePicker {
  private last = new Map<FartKind, string>();

  constructor(private rand: () => number = Math.random) {}

  pick<K extends FartKind>(kind: K): FartTakeId<K> {
    const takes = FART_TAKES[kind] as readonly FartTakeId<K>[];
    const pool = takes.filter((t) => t !== this.last.get(kind));
    const take = pool[Math.floor(this.rand() * pool.length)] ?? takes[0]!;
    this.last.set(kind, take);
    return take;
  }
}

/**
 * Render one take as raw mono samples (no playback EQ). Pure: usable in Node.
 * Omit `take` for a random one.
 */
export function renderFartSamples<K extends FartKind>(
  kind: K,
  sampleRate: number,
  rand: () => number = Math.random,
  take?: FartTakeId<K>,
): FartSamples {
  const takes = FART_TAKES[kind] as readonly FartTakeId<K>[];
  const id = take ?? takes[Math.floor(rand() * takes.length)] ?? takes[0]!;
  const script = (TAKES[kind] as Record<string, (rand: () => number) => Script>)[id]!(rand);
  const n = Math.floor(sampleRate * (script.dur + 0.015));
  const data = new Float32Array(n);
  for (const puff of script.puffs) renderPuff(data, sampleRate, puff, rand);

  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(data[i]!));
  if (peak > 0) {
    const k = 0.9 / peak;
    for (let i = 0; i < n; i++) data[i]! *= k;
  }
  return { sampleRate, take: id, data };
}

/** Playback EQ that seats the rendered takes: rumble cut, body boom, fizz cut. */
export const FART_TONE: Record<FartKind, { highpass: number; boomHz: number; boomDb: number; lowpass: number }> = {
  rip: { highpass: 32, boomHz: 120, boomDb: 7, lowpass: 2600 },
  toot: { highpass: 45, boomHz: 220, boomDb: 4, lowpass: 3600 },
};
