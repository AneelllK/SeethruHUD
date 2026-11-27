import { ease } from "../glsl";

/** Brightness range of the gas (multiplier on the cloud colours): quiet .. loud, before the small bloom pulse. */
export const PUMP_BASE = 0.9;
export const PUMP_SWELL = 0.3;
export const PUMP_BLOOM = 0.08;
/** Minimum time between two ripples (s): at most ~2.2 per second, well under the 3 Hz photosensitivity limit. */
export const RIPPLE_COOLDOWN = 0.45;
/** Ripple lifetime (s) and the radius it travels (aspect-corrected screen units). */
export const RIPPLE_LIFE = 1.6;
export const RIPPLE_SPEED = 0.75;

export interface LightInput {
  bass: number;
  energy: number;
  bassHit: number;
}

export interface LightOut {
  /** Slow loudness swell 0..1 (attack ~0.4 s, release ~1.6 s). */
  lum: number;
  /** Small, eased beat pulse 0..0.7 (attack ~0.18 s, release ~0.9 s). */
  bloom: number;
  /** Ripple strength 0..1 (eased in over ~0.15 s, fades over ~1.2 s). */
  ripple: number;
  /** Ripple ring radius. */
  rippleR: number;
}

/**
 * The nebula's light, replacing the old beat "flash" (a 0.6 brightness pop that attacked in ~60 ms
 * and read as a strobe). Brightness now follows a slow swell of the music's loudness plus a tiny
 * bloom pulse on beats (about 5%), and each beat sends a soft colour ripple outward from the
 * centre instead: a travelling band that shifts the gas colour toward the hot end of the theme
 * and bends the field gently outwards, only ever over part of the screen. Beats are counted on
 * the rising edge of the hit envelope with a cooldown, so ripples never stack faster than ~2/s.
 */
export class NebulaLight {
  readonly out: LightOut = { lum: 0, bloom: 0, ripple: 0, rippleR: 0 };
  /** Ripples fired so far (for tests). */
  ripples = 0;
  private armed = true;
  private cooldown = 0;
  private amp = 0;
  private age = 1e3;

  step(b: LightInput, dt: number): LightOut {
    const o = this.out;
    const swell = Math.min(1, 0.55 * b.bass + 0.45 * b.energy);
    o.lum += (swell - o.lum) * ease(dt, swell > o.lum ? 0.4 : 1.6);
    const pulse = Math.min(0.7, b.bassHit);
    o.bloom += (pulse - o.bloom) * ease(dt, pulse > o.bloom ? 0.18 : 0.9);

    this.cooldown -= dt;
    if (this.armed && b.bassHit > 0.5 && this.cooldown <= 0) {
      this.armed = false;
      this.cooldown = RIPPLE_COOLDOWN;
      this.amp = Math.min(1, 0.55 + 0.5 * b.bassHit);
      this.age = 0;
      this.ripples++;
    } else if (b.bassHit < 0.25) {
      this.armed = true;
    }
    this.age += dt;
    const a = this.age;
    o.ripple = a < RIPPLE_LIFE ? this.amp * Math.min(1, a / 0.15) * Math.exp(-a / 1.2) : 0;
    o.rippleR = 0.12 + a * RIPPLE_SPEED;
    return o;
  }

  /** Gas brightness multiplier for the current state (what the shader computes as `pump`). */
  pump(): number {
    return PUMP_BASE + PUMP_SWELL * this.out.lum + PUMP_BLOOM * this.out.bloom;
  }
}
