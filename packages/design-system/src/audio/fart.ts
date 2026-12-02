/**
 * Physically-inspired fart synthesis — the fallback used until the recorded
 * clips in ./samples have decoded (or if they fail to load).
 *
 * A real fart is not a tone: it's a train of irregular air puffs from a flapping
 * sphincter (period + amplitude jitter), each puff carrying turbulent noise,
 * boomed up by a low body resonance and often ending in a gappy sputter.
 * Every call renders a fresh random take, so no two toots sound the same.
 */

export type FartKind = "toot" | "rip";

export interface FartSamples {
  sampleRate: number;
  data: Float32Array<ArrayBuffer>;
}

interface FartRecipe {
  dur: number;
  basePitch: number;
  /** pitch multiplier over normalized time 0..1 */
  contour: (t: number) => number;
  /** how far the pitch randomly wanders (fraction) */
  wander: number;
  /** per-puff period randomness (fraction) */
  jitter: number;
  /** per-puff loudness floor (1 = steady) */
  shimmerFloor: number;
  /** fraction of each period the sphincter is open */
  openQuotient: number;
  /** breathiness 0..1 */
  noise: number;
  /** wet crackles per second (0 = dry) */
  crackle: number;
  /** normalized time when the sputter starts (1 = never) */
  sputterAt: number;
}

function recipe(kind: FartKind, rand: () => number): FartRecipe {
  if (kind === "rip") {
    return {
      dur: 0.95 + rand() * 0.6,
      basePitch: 72 + rand() * 30,
      contour: (t) => 1.12 - 0.3 * t,
      wander: 0.45,
      jitter: 0.24,
      shimmerFloor: 0.55,
      openQuotient: 0.42,
      noise: 0.45,
      crackle: rand() < 0.6 ? 55 : 0,
      sputterAt: 0.6 + rand() * 0.15,
    };
  }
  // the classic little "toot": short, buzzy, a touch squeaky, little sputter at the end
  return {
    dur: 0.3 + rand() * 0.22,
    basePitch: 150 + rand() * 70,
    contour: (t) => (t < 0.25 ? 1 + t * 0.4 : 1.1 - (t - 0.25) * 0.5),
    wander: 0.14,
    jitter: 0.09,
    shimmerFloor: 0.8,
    openQuotient: 0.32,
    noise: 0.2,
    crackle: 0,
    sputterAt: 0.8,
  };
}

/** Render raw mono samples (no filtering). Pure: usable in Node for auditioning. */
export function renderFartSamples(kind: FartKind, sampleRate: number, rand: () => number = Math.random): FartSamples {
  const r = recipe(kind, rand);
  const n = Math.floor(sampleRate * r.dur);
  const data = new Float32Array(n);

  let wander = 1;
  let wanderTarget = 1;
  let nextWander = 0;
  let gateOn = true;
  let gateLevel = 1;
  let nextGate = 0;
  let period = sampleRate / r.basePitch;
  let pos = period; // start a puff immediately
  let amp = 1;
  let oq = r.openQuotient;
  const crackleChance = r.crackle / sampleRate;
  const attack = sampleRate * 0.012;
  const release = sampleRate * 0.03;
  let peak = 0;

  for (let i = 0; i < n; i++) {
    const t = i / n;
    const sputter = t >= r.sputterAt;

    if (i >= nextWander) {
      wanderTarget = 1 + (rand() - 0.5) * r.wander;
      nextWander = i + sampleRate * (0.02 + rand() * 0.05);
    }
    wander += (wanderTarget - wander) * 0.002;

    if (sputter && i >= nextGate) {
      gateOn = !gateOn;
      nextGate = i + sampleRate * (gateOn ? 0.025 + rand() * 0.06 : 0.012 + rand() * 0.03);
    }
    gateLevel += ((gateOn ? 1 : 0) - gateLevel) * 0.02;

    if (pos >= period) {
      pos -= period;
      const f = r.basePitch * r.contour(t) * wander * (sputter ? 1.25 : 1);
      period = (sampleRate / f) * (1 + (rand() - 0.5) * r.jitter * (sputter ? 1.7 : 1));
      amp = r.shimmerFloor + rand() * (1 - r.shimmerFloor);
      oq = r.openQuotient * (0.85 + rand() * 0.3);
    }

    const x = pos / period;
    let s = 0;
    if (x < oq) {
      const puff = Math.sin((Math.PI * x) / oq);
      s = amp * (puff * puff * (1 - r.noise) + puff * r.noise * (rand() * 2 - 1));
      if (crackleChance && rand() < crackleChance / oq) s += (rand() * 2 - 1) * 0.9;
    }
    pos += 1;

    const env = Math.min(1, i / attack) * Math.min(1, (n - i) / release) * (1 - 0.25 * t);
    const v = s * env * gateLevel;
    data[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }

  if (peak > 0) {
    const k = 0.9 / peak;
    for (let i = 0; i < n; i++) data[i]! *= k;
  }
  return { sampleRate, data };
}

/** Filter settings that turn the raw puffs into a bassy body-resonant fart. */
export const FART_TONE: Record<FartKind, { highpass: number; boomHz: number; boomDb: number; lowpass: number }> = {
  rip: { highpass: 35, boomHz: 150, boomDb: 9, lowpass: 1300 },
  toot: { highpass: 70, boomHz: 300, boomDb: 6, lowpass: 2300 },
};
