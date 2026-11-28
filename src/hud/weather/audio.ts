/** Eased audio state for the weather effects. Pure (no DOM), no allocations after construction. */

export interface AudioInput {
  bass: number;
  mids: number;
  treble: number;
  beat: number;
  /** The layer's Reactivity slider (1 = Default; absent = 1). */
  reactivity?: number;
}

/** No bus frame for this long means "no audio": the inputs relax to zero so the weather idles gently. */
export const STALE_MS = 400;
/** Minimum attack time constant for any visual transient (photosensitivity: nothing steps instantly). */
export const MIN_ATTACK = 0.025;

const ease = (cur: number, target: number, dt: number, attack: number, release: number): number =>
  cur + (target - cur) * (1 - Math.exp(-dt / (target > cur ? attack : release)));

/**
 * Smooths the conditioned bands with per-band attack/release, turns the beat
 * impulse into a capped, eased envelope, and derives a signed wind gust that
 * kicks on beats (direction wanders slowly) and relaxes over a couple of seconds.
 */
export class WeatherAudio {
  bass = 0;
  mids = 0;
  treble = 0;
  /** Overall loudness 0..1 (weighted bands). */
  energy = 0;
  /** Eased beat envelope 0..BEAT_CAP. */
  beat = 0;
  /** Signed gust -1..1. */
  gust = 0;
  /** Counts beat onsets (rising edges); effects compare it to spawn one-shot things such as splashes. */
  beats = 0;
  /**
   * 0..1: how far the Reactivity slider is above Default (0 at or below Default, 1 at 200 %). Effects add extra,
   * beat-driven motion scaled by it, so Default keeps the 1.0.3 look. Eased so moving the slider never jumps.
   */
  boost = 0;
  private inBoost = 0;

  private inBass = 0;
  private inMids = 0;
  private inTreble = 0;
  private inBeat = 0; // max beat impulse since the last step
  private lastBeat = 0; // latest beat impulse fed
  private lastFeed = -Infinity;
  private gustTarget = 0;
  private gustDir = 1;
  private armed = true;
  private now = 0;

  static readonly BEAT_CAP = 0.9;

  /** Called from the bus with the latest conditioned values (cheap: just stores them). */
  feed(r: AudioInput, timeMs: number): void {
    this.inBass = r.bass;
    this.inMids = r.mids;
    this.inTreble = r.treble;
    if (r.beat > this.inBeat) this.inBeat = r.beat;
    this.lastBeat = r.beat;
    this.lastFeed = timeMs;
    const k = r.reactivity ?? 1;
    this.inBoost = k > 1 ? Math.min(1, k - 1) : 0;
  }

  /** Advances the envelopes by `dt` seconds; `timeMs` is the same clock `feed` uses. */
  step(dt: number, timeMs: number): void {
    if (dt <= 0) return;
    this.now += dt;
    if (timeMs - this.lastFeed > STALE_MS) {
      const k = Math.exp(-dt / 0.5);
      this.inBass *= k;
      this.inMids *= k;
      this.inTreble *= k;
      this.inBeat = this.lastBeat = 0;
    }
    this.boost = ease(this.boost, this.inBoost, dt, 0.3, 0.3);
    this.bass = ease(this.bass, this.inBass, dt, 0.06, 0.35);
    this.mids = ease(this.mids, this.inMids, dt, 0.15, 0.6);
    this.treble = ease(this.treble, this.inTreble, dt, 0.08, 0.4);
    const e = Math.min(1, 0.5 * this.inBass + 0.35 * this.inMids + 0.25 * this.inTreble);
    this.energy = ease(this.energy, e, dt, 0.25, 1.2);

    const b = Math.min(WeatherAudio.BEAT_CAP, this.inBeat);
    this.beat = ease(this.beat, b, dt, 0.03, 0.32);
    // Onset counting with hysteresis on the raw impulse.
    if (this.armed && this.inBeat > 0.45) {
      this.armed = false;
      this.beats++;
      // Occasionally swing the gust the other way so the wind does not only ever blow one direction.
      if (Math.sin(this.now * 0.21) * Math.sin(this.now * 0.067 + 1.3) < -0.15) this.gustDir = -this.gustDir;
      this.gustTarget = Math.max(-1, Math.min(1, this.gustTarget + this.gustDir * 0.35 * (1 + 1.5 * this.boost) * this.inBeat));
    } else if (this.inBeat < 0.2) {
      this.armed = true;
    }
    this.gustTarget *= Math.exp(-dt / 1.8);
    this.gust = ease(this.gust, this.gustTarget, dt, 0.3, 0.6);
    this.inBeat = this.lastBeat; // peak consumed; hold the latest (the conditioner decays it itself)
  }

  reset(): void {
    this.bass = this.mids = this.treble = this.energy = this.beat = this.gust = 0;
    this.boost = this.inBoost = 0;
    this.inBass = this.inMids = this.inTreble = this.inBeat = this.lastBeat = 0;
    this.gustTarget = 0;
    this.armed = true;
  }
}
