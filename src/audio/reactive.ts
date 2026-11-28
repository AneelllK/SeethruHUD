import type { AudioFrame } from "./AudioEngine";
import { OnsetDetector } from "./onsets";

/** Conditioned audio shared by every HUD consumer (CSS pulse vars, nebula, bars). */
export interface Reactive {
  /** Post auto-gain + sensitivity band levels, 0..1 (unsmoothed). */
  bass: number;
  mids: number;
  treble: number;
  /** 0..1 onset impulse: jumps when the bass flux rises above its recent average, decays ~120 ms. */
  beat: number;
  /** Multiplier to apply to raw spectrum bins (0..1) so bars follow the same normalisation. */
  spectrumGain: number;
  /** The sensitivity multiplier alone (bars normalise per bin, then apply this). */
  sensitivity: number;
  autoGain: boolean;
  /**
   * 0..1 warm-up of the conditioning: 0 when audio (re)starts (app start, a new source, recovery from silence),
   * eased up to 1 over `WARM_S` seconds. The auto-gain has no history at that point (its running peak is just
   * the first loud frames, so every band reads pegged and the first onset is huge); motion layers scale their
   * reaction by it so the first seconds fade in instead of shaking. Optional: `undefined` means fully warm.
   */
  warm?: number;
  /**
   * Fast transients from the multi-band spectral-flux detector (onsets.ts), 0..1, at most ~3 per second.
   * Not used at the default Reactivity; the ReactivityShaper mixes them in when a layer's slider is raised.
   * Optional: absent means none.
   */
  hit?: number;
  hitBass?: number;
  hitMid?: number;
  hitHigh?: number;
  /** Signed level change -1..1 (the music swelling above or falling below its last few seconds). */
  swell?: number;
  /** The Reactivity slider this copy was shaped with (ReactivityShaper); absent means 1 (Default). */
  reactivity?: number;
}

export interface GainSettings {
  autoGain: boolean;
  sensitivity: number;
}

/** Fixed lift used when auto-gain is off (the engine's levels are quiet, treble most). */
const FIXED = { bass: 1.15, mids: 2.0, treble: 3.2 } as const;
/** Raw levels at or below this are treated as noise/silence. */
const NOISE_FLOOR = 0.02;
/** The running peak never drops below this, which caps the maximum auto-gain (~12x). */
const MIN_PEAK = 0.1;
const PEAK_TAU = 8; // s, slow decay of the running peak
const SPEC_FLOOR = 0.06;
/** Seconds of live audio over which `warm` rises 0 -> 1 (smoothstep). */
export const WARM_S = 4;
/** All bands at or below the noise floor for this long: the stream stopped or the source changed; warm up again. */
export const SILENCE_RESET_S = 1;
/** While cold the auto-gain reference is this much higher (fading to 0 as warm -> 1), so the first seconds are not pegged at 1. */
const COLD_HEADROOM = 0.5;

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Soft knee: linear to 0.8, then smoothly approaches 1. */
function knee(x: number): number {
  if (x <= 0.8) return x < 0 ? 0 : x;
  return Math.min(1, 0.8 + 0.2 * Math.tanh((x - 0.8) / 0.2));
}

/**
 * The one place band levels are normalised: per-band slowly-decaying running
 * peak (auto-gain) with a noise floor, then a sensitivity multiplier with a
 * soft knee, plus a bass onset detector. Mutates and returns a single object.
 */
export class AudioConditioner {
  readonly out: Reactive = {
    bass: 0,
    mids: 0,
    treble: 0,
    beat: 0,
    spectrumGain: 1,
    sensitivity: 1,
    autoGain: true,
    warm: 0,
    hit: 0,
    hitBass: 0,
    hitMid: 0,
    hitHigh: 0,
    swell: 0,
  };
  private readonly onsets = new OnsetDetector();
  private readonly peak = { bass: MIN_PEAK, mids: MIN_PEAK, treble: MIN_PEAK };
  private specPeak = SPEC_FLOOR;
  private bassAvg = 0;
  private cooldown = 0;
  /** Seconds of live (above the noise floor) audio since the last (re)start. */
  private age = 0;
  private quiet = 0;
  private primed = false;

  /** Forgets all history (new audio source): auto-gain starts over and `warm` returns to 0. */
  reset(): void {
    this.peak.bass = this.peak.mids = this.peak.treble = MIN_PEAK;
    this.specPeak = SPEC_FLOOR;
    this.bassAvg = 0;
    this.cooldown = 0;
    this.age = 0;
    this.quiet = 0;
    this.primed = false;
    this.out.beat = 0;
    this.out.warm = 0;
    this.onsets.reset();
    this.out.hit = this.out.hitBass = this.out.hitMid = this.out.hitHigh = this.out.swell = 0;
  }

  process(frame: AudioFrame, dt: number, g: GainSettings): Reactive {
    const o = this.out;
    const decay = 1 - Math.exp(-dt / PEAK_TAU);
    const live = Math.max(frame.bass, frame.mids, frame.treble) > NOISE_FLOOR;
    if (live) {
      this.quiet = 0;
      this.age += dt;
    } else if ((this.quiet += dt) >= SILENCE_RESET_S && (this.age > 0 || this.primed)) {
      this.reset();
    }
    const wt = Math.min(1, this.age / WARM_S);
    const warm = wt * wt * (3 - 2 * wt);
    o.warm = warm;
    const headroom = 1 + COLD_HEADROOM * (1 - warm);
    const norm = (key: "bass" | "mids" | "treble"): number => {
      const x = frame[key];
      let v: number;
      if (g.autoGain) {
        const p = this.peak[key];
        this.peak[key] = x > p ? x : Math.max(MIN_PEAK, p - (p - x) * decay);
        v = clamp01((x - NOISE_FLOOR) / (Math.max(this.peak[key], MIN_PEAK) * 0.9 * headroom - NOISE_FLOOR));
      } else {
        v = clamp01(x * FIXED[key]);
      }
      return knee(v * g.sensitivity);
    };
    o.bass = norm("bass");
    o.mids = norm("mids");
    o.treble = norm("treble");

    // Spectrum gain: track the loudest bin the same way (bars use raw 0..1 bins).
    let max = 0;
    const s = frame.spectrum;
    for (let i = 1; i < s.length; i++) if (s[i]! > max) max = s[i]!;
    const m = max / 255;
    this.specPeak = m > this.specPeak ? m : Math.max(SPEC_FLOOR, this.specPeak - (this.specPeak - m) * decay);
    o.spectrumGain = (g.autoGain ? 0.95 / (this.specPeak * headroom) : 1.6) * g.sensitivity;

    o.sensitivity = g.sensitivity;
    o.autoGain = g.autoGain;

    // The first live frame seeds the running average, so the jump from "nothing" is not an onset.
    if (!this.primed && live) {
      this.primed = true;
      this.bassAvg = o.bass;
    }
    // Onset: bass rising well above its ~0.4 s running average.
    this.cooldown -= dt;
    const rise = o.bass - this.bassAvg;
    if (rise > 0.14 && o.bass > 0.25 && this.cooldown <= 0) {
      o.beat = Math.max(o.beat, clamp01(0.5 + rise * 2.5));
      this.cooldown = 0.22;
    }
    this.bassAvg += (o.bass - this.bassAvg) * (1 - Math.exp(-dt / 0.4));
    o.beat *= Math.exp(-dt / 0.12);

    // Flux transients (raw spectrum and raw level, so auto-gain saturation does not hide them).
    const on = this.onsets;
    on.process(s, frame.sampleRate || 48000, 0.5 * frame.bass + 0.3 * frame.mids + 0.2 * frame.treble, dt);
    o.hit = on.hit;
    o.hitBass = on.hitBass;
    o.hitMid = on.hitMid;
    o.hitHigh = on.hitHigh;
    o.swell = live ? on.swell : 0;
    return o;
  }
}
