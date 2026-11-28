/**
 * Multi-band spectral-flux onset detector (pure, no allocations after the first frame).
 *
 * The level-based bass detector in AudioConditioner misses most hits on loud, compressed music: after auto-gain the
 * bass sits near the top and barely rises (measured 2026-11-28 on 11 songs: 2-3 beats per 5 s, none in ~47 % of
 * windows). Spectral flux (the summed rise of each FFT bin since the last frame) still jumps on every kick, snare
 * and hat, so this tracks it per band against an adaptive threshold (running mean + 2 sd of the last ~1 s, and 1.6x the mean).
 *
 * Every onset is one event (all bands that rose in the same frame), at most one per `MIN_GAP_S`, so nothing driven
 * by it can flash faster than ~3 Hz (photosensitivity). Impulses decay with `DECAY_S`.
 */

/** Minimum time between onset events (s). 0.34 s keeps transients under 3 per second. */
export const MIN_GAP_S = 0.34;
/** Impulse decay time constant (s). */
export const DECAY_S = 0.14;
/** Adaptive threshold: mean + SD_K standard deviations of the recent flux. */
const SD_K = 2;
/** ...and at least this many times the band's recent mean (sustained strings and pads wobble, hits jump). */
const MEAN_K = 1.6;
/** Statistics time constant (s). */
const STAT_TAU = 1;
/** Flux below this (mean rise per bin, 0..1 scale) is never an onset (noise, fades). */
const MIN_FLUX = 0.004;
/** Frames of history before onsets may fire (the statistics need a moment to settle). */
const MIN_FRAMES = 20;
/** Band edges for the flux (Hz): kick/bass, snare/voice, hats/cymbals. */
const EDGES = [
  [40, 250],
  [250, 2500],
  [2500, 12000],
] as const;
/** How much each band counts toward the combined hit. */
const WEIGHT = [1, 0.85, 0.35] as const;
/** Level-change (swell) averages, for music with few hard onsets (orchestral, ambient). */
const SWELL_FAST_S = 0.3;
const SWELL_SLOW_S = 3;

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

export class OnsetDetector {
  /** Combined onset impulse 0..1 (0.6..1 at the moment of a hit, then decays). */
  hit = 0;
  /** Per-band impulses 0..1: bass (kick), mid (snare, voice), high (hats). */
  hitBass = 0;
  hitMid = 0;
  hitHigh = 0;
  /** Signed level change -1..1: positive while the music swells above its last few seconds. */
  swell = 0;
  /** Onset events so far (tests and the probe count these). */
  count = 0;

  private prev: Float32Array | null = null;
  private range: [number, number][] = [];
  private rangeKey = "";
  private readonly mean = [0, 0, 0];
  private readonly vari = [0, 0, 0];
  private frames = 0;
  private cool = 0;
  private coolHigh = 0;
  private fast = 0;
  private slow = 0;

  reset(): void {
    this.hit = this.hitBass = this.hitMid = this.hitHigh = this.swell = 0;
    this.prev = null;
    this.mean.fill(0);
    this.vari.fill(0);
    this.frames = 0;
    this.cool = 0;
    this.coolHigh = 0;
    this.fast = this.slow = 0;
  }

  /**
   * `spectrum`: byte FFT magnitudes (0..255, bin i = i * sampleRate / (2 * length)); `level`: an unconditioned
   * loudness (for the swell); `dt` seconds since the last frame.
   */
  process(spectrum: ArrayLike<number>, sampleRate: number, level: number, dt: number): void {
    const n = spectrum.length;
    const key = `${n}:${sampleRate}`;
    if (key !== this.rangeKey) {
      this.rangeKey = key;
      const binHz = sampleRate / (2 * n);
      // Clamped to the spectrum, so a low sample rate (band above Nyquist) reads the top bin instead of past the end.
      this.range = EDGES.map(([lo, hi]) => {
        const a = Math.min(n - 1, Math.max(1, Math.ceil(lo / binHz)));
        return [a, Math.max(a, Math.min(n - 1, Math.floor(hi / binHz)))];
      });
      this.prev = null;
    }
    const k = Math.exp(-dt / DECAY_S);
    this.hit *= k;
    this.hitBass *= k;
    this.hitMid *= k;
    this.hitHigh *= k;
    this.cool -= dt;
    this.coolHigh -= dt;

    // Swell: fast vs slow average of the raw level.
    const af = 1 - Math.exp(-dt / SWELL_FAST_S);
    const as = 1 - Math.exp(-dt / SWELL_SLOW_S);
    if (this.frames === 0) this.fast = this.slow = level;
    this.fast += (level - this.fast) * af;
    this.slow += (level - this.slow) * as;
    const s = (this.fast - this.slow) / Math.max(this.slow, 0.02);
    this.swell = s < -1 ? -1 : s > 1 ? 1 : s;

    const prev = this.prev;
    if (!prev || prev.length !== n) {
      this.prev = new Float32Array(n);
      for (let i = 0; i < n; i++) this.prev[i] = spectrum[i]!;
      this.frames = 1;
      return;
    }
    this.frames++;
    const a = 1 - Math.exp(-dt / STAT_TAU);
    let best = 0;
    let fired = false;
    const strength = [0, 0, 0];
    for (let b = 0; b < 3; b++) {
      const [lo, hi] = this.range[b]!;
      let flux = 0;
      for (let i = lo; i <= hi; i++) {
        const d = spectrum[i]! - prev[i]!;
        if (d > 0) flux += d;
      }
      flux /= 255 * (hi - lo + 1);
      const m = this.mean[b]!;
      const sd = Math.sqrt(this.vari[b]!);
      if (this.frames > MIN_FRAMES && flux > MIN_FLUX && flux > m + SD_K * sd && flux > MEAN_K * m) {
        const st = clamp01((flux - m) / (3 * sd + 1e-4));
        strength[b] = 0.5 + 0.5 * st;
        fired = true;
        best = Math.max(best, WEIGHT[b]! * st);
      }
      const d = flux - m;
      this.mean[b] = m + a * d;
      this.vari[b] = (1 - a) * (this.vari[b]! + a * d * d);
    }
    for (let i = 0; i < n; i++) prev[i] = spectrum[i]!;

    // A beat needs the kick or snare bands; hats alone only add treble shimmer (own cooldown, same rate cap).
    const beat = strength[0]! > 0 || strength[1]! > 0;
    if (!beat && fired && this.coolHigh <= 0) {
      this.coolHigh = MIN_GAP_S;
      this.hitHigh = Math.max(this.hitHigh, strength[2]!);
    }
    if (beat && this.cool <= 0) {
      this.cool = MIN_GAP_S;
      this.count++;
      this.hit = Math.max(this.hit, 0.6 + 0.4 * best);
      this.hitBass = Math.max(this.hitBass, strength[0]!);
      this.hitMid = Math.max(this.hitMid, strength[1]!);
      this.hitHigh = Math.max(this.hitHigh, strength[2]!);
      if (strength[2]! > 0) this.coolHigh = MIN_GAP_S;
    }
  }
}
