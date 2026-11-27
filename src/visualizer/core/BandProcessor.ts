import type { AudioBands, VisualizerBands } from "./types";
import { clamp01, ease } from "./glsl";

/** Raw engine levels are absolute dB-scaled; lift quieter bands to a comparable range. */
const GAIN = { bass: 1.15, mids: 2.0, treble: 3.2 } as const;

/**
 * Shared audio conditioning: per-band attack/release smoothing, transient
 * detection (impulses that decay exponentially) and a slow energy envelope.
 * Owns a single output object that is mutated in place (no allocations).
 */
export class BandProcessor {
  /**
   * @param preconditioned input already went through auto-gain/sensitivity
   * (AudioConditioner): skip the fixed GAIN lift.
   */
  constructor(private readonly preconditioned = false) {}

  readonly out: VisualizerBands = { bass: 0, mids: 0, treble: 0, bassHit: 0, midsHit: 0, energy: 0 };

  private bassAvg = 0;
  private midsAvg = 0;
  private bassPulse = 0;
  private midsPulse = 0;
  private bassCooldown = 0;
  private midsCooldown = 0;
  private primed = false;

  /** `beat` (optional): externally detected onset impulse, merged into `bassHit`. */
  process(raw: AudioBands, dt: number, beat = 0): VisualizerBands {
    const o = this.out;
    const k = this.preconditioned ? { bass: 1, mids: 1, treble: 1 } : GAIN;
    const b = clamp01(raw.bass * k.bass);
    const m = clamp01(raw.mids * k.mids);
    const t = clamp01(raw.treble * k.treble);
    // The first frame seeds the running averages: a level that is already there at start is not an onset
    // (it used to fire a full-strength hit, and the first seconds of the nebula shook).
    if (!this.primed) {
      this.primed = true;
      this.bassAvg = b;
      this.midsAvg = m;
    }

    o.bass += (b - o.bass) * ease(dt, b > o.bass ? 0.05 : 0.22);
    o.mids += (m - o.mids) * ease(dt, m > o.mids ? 0.06 : 0.25);
    o.treble += (t - o.treble) * ease(dt, t > o.treble ? 0.04 : 0.18);

    // Transients: fast signal rising above its slow running average.
    this.bassCooldown -= dt;
    this.midsCooldown -= dt;
    const bassRise = b - this.bassAvg;
    if (bassRise > 0.07 && this.bassCooldown <= 0) {
      this.bassPulse = Math.max(this.bassPulse, clamp01(0.45 + bassRise * 3.5));
      this.bassCooldown = 0.14;
    }
    const midsRise = m - this.midsAvg;
    if (midsRise > 0.06 && this.midsCooldown <= 0) {
      this.midsPulse = Math.max(this.midsPulse, clamp01(0.4 + midsRise * 3.5));
      this.midsCooldown = 0.14;
    }
    this.bassAvg += (b - this.bassAvg) * ease(dt, 0.5);
    this.midsAvg += (m - this.midsAvg) * ease(dt, 0.5);

    // Pulses decay ~exponentially (tau 90 ms => ~250 ms visible); outputs ease in
    // over ~25 ms so nothing steps instantly (photosensitivity).
    this.bassPulse *= Math.exp(-dt / 0.09);
    this.midsPulse *= Math.exp(-dt / 0.09);
    o.bassHit += (Math.max(this.bassPulse, beat) - o.bassHit) * ease(dt, 0.025);
    o.midsHit += (this.midsPulse - o.midsHit) * ease(dt, 0.025);

    const e = clamp01(b * 0.5 + m * 0.35 + t * 0.15);
    o.energy += (e - o.energy) * ease(dt, 0.4);
    return o;
  }
}
