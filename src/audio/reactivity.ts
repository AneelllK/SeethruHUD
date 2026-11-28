import type { Reactive } from "./reactive";

/**
 * The Reactivity slider (Settings > Visualization and Settings > Effects): how strongly a layer follows the music.
 *
 * - 1 (the default) passes the conditioned audio through untouched: the layer looks exactly as in 1.0.3.
 * - Below 1 calms it: band levels are pulled toward their own last ~1.5 s and beats shrink; 0 is a slow drift.
 * - Above 1 makes it livelier: the resting level drops (headroom), band swings are stretched around their recent
 *   average (undoing the flatness of loud, compressed songs), and the flux onsets (kick, snare, hats) are added as
 *   beats and band jumps; for music with few onsets the swell (rising loudness) lifts the levels.
 *
 * Every added transient comes from OnsetDetector, which fires at most ~3 times a second, and layers still ease
 * them (MIN_ATTACK), so no slider position can strobe the screen.
 */
export const REACTIVITY_RANGE = [0, 2] as const;
export const REACTIVITY_DEFAULT = 1;

/** Running band average time constant (s): what "recent" means for the swing stretch and the calm pull. */
const AVG_TAU = 1.5;
/** At full lift: share of the resting level removed (headroom for the hits). */
const HEADROOM = 0.35;
/** At full lift: extra stretch of the band swings around their average (1 + STRETCH). */
const STRETCH = 2;
/** At full lift: how far an onset in a band lifts that band's level. */
const HIT_LIFT = 0.45;
/** How much each band takes part (stretch and hit lift): motion follows the bass and mids, treble only shimmers. */
const BAND_WEIGHT: Record<"bass" | "mids" | "treble", number> = { bass: 1, mids: 0.8, treble: 0.35 };
/** Flux-hit weight in the beat = min(1, HIT_BEAT_RAMP * lift): 0 at Default, 45 % at 130 %, full from ~167 %. */
const HIT_BEAT_RAMP = 1.5;
/** At full lift: how far a rising swell lifts every band. */
const SWELL_LIFT = 0.3;

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Short label for the slider value. */
export function reactivityLabel(k: number): string {
  if (Math.abs(k - REACTIVITY_DEFAULT) < 0.025) return "Default";
  return `${Math.round(k * 100)}%`;
}

type Band = "bass" | "mids" | "treble";
const BANDS: readonly Band[] = ["bass", "mids", "treble"];
const HIT_OF: Record<Band, "hitBass" | "hitMid" | "hitHigh"> = { bass: "hitBass", mids: "hitMid", treble: "hitHigh" };

/** Applies one layer's Reactivity to the shared conditioned audio. Mutates and returns its own `out`. */
export class ReactivityShaper {
  readonly out: Reactive = { bass: 0, mids: 0, treble: 0, beat: 0, spectrumGain: 1, sensitivity: 1, autoGain: true, warm: 0 };
  private readonly avg: Record<Band, number> = { bass: 0, mids: 0, treble: 0 };
  private primed = false;

  reset(): void {
    this.primed = false;
    this.avg.bass = this.avg.mids = this.avg.treble = 0;
  }

  apply(r: Reactive, k: number, dt: number): Reactive {
    // The averages always run, so moving the slider never jumps.
    const a = 1 - Math.exp(-Math.max(0, dt) / AVG_TAU);
    for (const b of BANDS) {
      if (!this.primed) this.avg[b] = r[b];
      else this.avg[b] += (r[b] - this.avg[b]) * a;
    }
    this.primed = true;
    if (!Number.isFinite(k) || Math.abs(k - REACTIVITY_DEFAULT) < 1e-3) return r;

    const o = this.out;
    o.spectrumGain = r.spectrumGain;
    o.sensitivity = r.sensitivity;
    o.autoGain = r.autoGain;
    o.warm = r.warm;
    o.hit = r.hit;
    o.hitBass = r.hitBass;
    o.hitMid = r.hitMid;
    o.hitHigh = r.hitHigh;
    o.swell = r.swell;
    o.reactivity = Math.max(REACTIVITY_RANGE[0], Math.min(REACTIVITY_RANGE[1], k));

    const kk = o.reactivity;
    const calm = Math.min(1, kk);
    const lift = Math.max(0, kk - 1);
    const warm = r.warm ?? 1;
    const swell = Math.max(0, r.swell ?? 0);
    for (const b of BANDS) {
      const avg = this.avg[b];
      const l = lift * BAND_WEIGHT[b];
      const base = avg * (1 - HEADROOM * l);
      const dev = (r[b] - avg) * calm * (1 + STRETCH * l);
      const add = l * warm * (HIT_LIFT * (r[HIT_OF[b]] ?? 0) + SWELL_LIFT * swell);
      o[b] = clamp01(base + dev + add);
    }
    // Flux hits fade in from zero above Default (full from ~167 %), so one step up is not a jump.
    o.beat = lift > 0 ? Math.max(r.beat, warm * (r.hit ?? 0) * Math.min(1, HIT_BEAT_RAMP * lift)) : r.beat * calm;
    return o;
  }
}
