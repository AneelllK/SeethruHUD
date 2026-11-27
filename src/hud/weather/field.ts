/** Small pure helpers shared by the weather effects. */

export type Rand = () => number;

/** Deterministic PRNG (mulberry32) so tests can seed the simulations. No allocation per call. */
export function seeded(seed: number): Rand {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Particle count for a screen area at `perMpx` particles per megapixel, clamped to [min, cap]. */
export function targetCount(w: number, h: number, perMpx: number, cap: number, min = 0): number {
  const n = Math.round(((Math.max(0, w) * Math.max(0, h)) / 1e6) * perMpx);
  return Math.max(Math.min(min, cap), Math.min(cap, n));
}

/**
 * Alpha multiplier that dims particles over the centre of the screen, where the
 * lyrics sit: 1 at the edges, `1 - strength` at the exact centre, with a soft
 * elliptical (gaussian) falloff about 30% of the width / 22% of the height wide.
 */
export function centreFade(x: number, y: number, w: number, h: number, strength: number): number {
  if (w <= 0 || h <= 0) return 1;
  const dx = (x / w - 0.5) / 0.3;
  const dy = (y / h - 0.5) / 0.22;
  return 1 - strength * Math.exp(-(dx * dx + dy * dy));
}

export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

export const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/** Wraps `v` into [lo, hi). */
export function wrap(v: number, lo: number, hi: number): number {
  const span = hi - lo;
  if (span <= 0) return lo;
  if (v >= lo && v < hi) return v;
  return lo + ((((v - lo) % span) + span) % span);
}

/** Effect intensity range (the `intensity` prop of WeatherLayer). 1 = the original look. */
export const INTENSITY_MIN = 0.5;
export const INTENSITY_MAX = 3;
export const INTENSITY_DEFAULT = 1.5;
export const clampIntensity = (k: number): number => (Number.isFinite(k) ? (k < INTENSITY_MIN ? INTENSITY_MIN : k > INTENSITY_MAX ? INTENSITY_MAX : k) : INTENSITY_DEFAULT);
/** Particle size multiplier for intensity `k`: 0.75 at 0.5, 1 at 1, 1.25 at 1.5, 2 at 3. */
export const sizeGain = (k: number): number => 0.5 + 0.5 * k;
/** Brightness multiplier for intensity `k`: 0.8 at 0.5, 1 at 1, 1.2 at 1.5, 1.8 at 3. */
export const alphaGain = (k: number): number => 0.6 + 0.4 * k;
