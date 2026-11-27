import { ease } from "../glsl";

/** Max angular rate of the brightness-free parts below, for tests. */
export const MAX_TWIST = 2.4;
export const MAX_ZOOM = 0.55;
/**
 * Max change of the spiral twist, rad per second. The twist rotates the field by `twist * radius`, so a change dT moves
 * the gas at radius r by dT * r^2 (r reaches ~1.7 in the corners): a twist that follows a 30 ms beat envelope scrambles
 * the outer half of the screen in a single frame, which measured as the mean brightness jumping up to 18% from one frame
 * to the next. At 2 rad/s the outer gas moves at most ~0.1 field units per frame (about a tenth of a feature).
 */
export const TWIST_RATE = 2;
/** Seconds over which the whole reaction fades in after the scene is created (and, via `setWarm`, after the audio restarts). */
export const WARMUP_S = 4;
/** Hard cap of `shake` (the gain-scaled hit envelope) whatever the sensitivity; the old cap was ~2.3. */
export const SHAKE_MAX = 1.1;
/** Shake offset amplitude per unit of `shake`, field units (it was 0.045 with 7..11 Hz components). */
export const SHAKE_AMP = 0.022;
/** Hard cap of the shake offset itself, field units. */
export const SHAKE_MAX_OFFSET = 0.03;
/** Hard cap of the shake offset's speed, field units per second (a smooth sway, never a jitter). */
export const SHAKE_MAX_SPEED = 0.45;

export interface MotionInput {
  bass: number;
  bassHit: number;
}

export interface MotionOut {
  /** Push-in factor: the field is scaled by 1 / (1 + zoom). */
  zoom: number;
  /** Accumulated field rotation, rad (wrapped to 0..2pi). */
  swirl: number;
  /** Extra rotation per unit radius, rad. */
  twist: number;
  /** Jitter offset in field units. */
  shakeX: number;
  shakeY: number;
  /** 0..SHAKE_MAX: eased hit envelope scaled by the sensitivity gain and the warm-up (for camera shake / FOV). */
  shake: number;
  /** Eased hit envelope 0..1 (before the gain). */
  punch: number;
}

/** Sensitivity slider (0.25..4) -> motion gain: 0.43 at the minimum, 1 at the default, 2.3 at the maximum. */
export const reactivityGain = (sensitivity: number): number => Math.pow(Math.min(4, Math.max(0.25, sensitivity)), 0.6);

/**
 * The nebula's bass/beat motion: push-in zoom, swirl, spiral twist and shake.
 * Everything here is geometry. `punch` attacks in ~30 ms and relaxes over ~160 ms
 * (no instant steps; shake and swirl follow it, zoom and twist a slower copy of it) and nothing in this class touches brightness, so the
 * photosensitivity rule (no full-screen brightness flashing above ~3 Hz) is kept
 * by the separate, capped `flash` envelope in the scene.
 */
export class NebulaMotion {
  gain = 1;
  /** Audio warm-up 0..1 from the conditioner (0 right after the audio (re)starts; see `Reactive.warm`). */
  private warmExt = 1;
  /** Seconds since this scene was created: the reaction ramps in over `WARMUP_S` (an overlay that starts mid-song, too). */
  private age = 0;
  readonly out: MotionOut = { zoom: 0, swirl: 0, twist: 0, shakeX: 0, shakeY: 0, shake: 0, punch: 0 };
  /**
   * Slower copy of the hit envelope (attack ~90 ms, release ~300 ms) that drives zoom and twist. Both move the
   * gas across the whole screen, which changes how much of it is lit (measured: up to 25% of the screen's mean
   * brightness within one frame when they followed the 30 ms envelope). Easing them keeps the push-in and the
   * whirl punchy but stops the full-screen luminance from stepping on every beat.
   */
  private slow = 0;

  setSensitivity(sensitivity: number): void {
    this.gain = reactivityGain(sensitivity);
  }

  /** Audio warm-up level 0..1 (the conditioner's `warm`; undefined/1 = fully warm). */
  setWarm(w: number): void {
    this.warmExt = w < 0 ? 0 : w > 1 ? 1 : w;
  }

  /** 0..1: how far the warm-up has progressed (1 = fully on). */
  get warmth(): number {
    const t = Math.min(1, this.age / WARMUP_S);
    return t * t * (3 - 2 * t) * this.warmExt;
  }

  /** The reaction gain actually applied: the sensitivity gain times the (eased) warm-up from the scene start and the audio start. */
  get drive(): number {
    return this.gain * this.warmth;
  }

  step(b: MotionInput, dt: number, t: number): MotionOut {
    const o = this.out;
    this.age += dt;
    const g = this.drive;
    const target = Math.min(1, b.bassHit * 1.3);
    o.punch += (target - o.punch) * ease(dt, target > o.punch ? 0.03 : 0.16);
    this.slow += (target - this.slow) * ease(dt, target > this.slow ? 0.09 : 0.3);
    o.zoom = Math.min(MAX_ZOOM, (0.11 * b.bass + 0.4 * this.slow) * g);
    o.swirl = (o.swirl + (0.03 + 0.4 * b.bass + 1.5 * o.punch) * g * dt) % (Math.PI * 2);
    const twistTarget = Math.min(MAX_TWIST, (0.2 * b.bass + 1.15 * this.slow) * g);
    const dTwist = TWIST_RATE * dt;
    o.twist += Math.max(-dTwist, Math.min(dTwist, twistTarget - o.twist));
    o.shake = Math.min(SHAKE_MAX, o.punch * g);
    // A slow sway (about 1..3 Hz) instead of the old 7..11 Hz buzz, scaled by the hit envelope, capped in size and speed.
    const tx = (Math.sin(t * 9.5) + 0.5 * Math.sin(t * 15.7 + 1.3)) * SHAKE_AMP * o.shake;
    const ty = (Math.sin(t * 11.3 + 0.7) + 0.5 * Math.sin(t * 13.9 + 2.1)) * SHAKE_AMP * o.shake;
    o.shakeX = this.slew(o.shakeX, tx, dt);
    o.shakeY = this.slew(o.shakeY, ty, dt);
    return o;
  }

  private slew(cur: number, target: number, dt: number): number {
    const lim = SHAKE_MAX_OFFSET;
    const goal = target < -lim ? -lim : target > lim ? lim : target;
    const maxStep = SHAKE_MAX_SPEED * dt;
    const d = goal - cur;
    return cur + (d < -maxStep ? -maxStep : d > maxStep ? maxStep : d);
  }
}
