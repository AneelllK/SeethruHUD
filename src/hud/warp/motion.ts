/**
 * Pure motion helpers for the "Star trail" visualization (no DOM, no allocation per call).
 * The old version crawled at a tiny base speed and only moved on bass hits, which read as
 * disconnected rushes. Here the speed is always cruising, follows the music continuously
 * through an asymmetric smoother, and beat pushes (see boost.ts) only add on top.
 */
export const MOTION = {
  /** Depth units per second with no audio at all (never stalls). */
  cruise: 0.42,
  /** Extra speed at full (smoothed) music drive. */
  driveGain: 0.5,
  /** Extra speed at full beat push. */
  pushGain: 0.5,
  /** Drive follower: fast-ish attack, slow release, so loud passages lift the speed and it settles back gently. */
  attackTau: 0.12,
  releaseTau: 0.6,
  /** Streak length in depth units per unit of speed (about 3 frames of travel at 60 Hz: motion-blur tail). */
  streakPerSpeed: 0.055,
  streakMin: 0.006,
  streakMax: 0.16,
} as const;

/** Exponentially eases `cur` toward `target` over `dt` s with separate attack (rising) and release (falling) time constants. */
export function follow(cur: number, target: number, dt: number, attackTau: number, releaseTau: number): number {
  const tau = target > cur ? attackTau : releaseTau;
  return cur + (target - cur) * (1 - Math.exp(-dt / tau));
}

/** Overall music drive 0..1 from the band levels (bass weighted most). */
export function musicDrive(bass: number, mids: number, treble: number): number {
  const d = 0.55 * bass + 0.3 * mids + 0.15 * treble;
  return d < 0 ? 0 : d > 1 ? 1 : d;
}

/** Star speed (depth units / s): continuous cruise + smoothed drive + eased beat push. Always >= cruise. */
export function starSpeed(drive: number, push: number): number {
  return MOTION.cruise + MOTION.driveGain * drive + MOTION.pushGain * push;
}

/** Streak length in depth units for a given speed (proportional, clamped). */
export function streakLength(speed: number): number {
  const s = speed * MOTION.streakPerSpeed;
  return s < MOTION.streakMin ? MOTION.streakMin : s > MOTION.streakMax ? MOTION.streakMax : s;
}

/** Slowly orbiting vanishing point, as a fraction of the viewport (x: of width, y: of height). Writes into `out`. */
export function vanishOffset(time: number, out: { x: number; y: number }): void {
  out.x = 0.035 * Math.sin(time * 0.21) + 0.012 * Math.sin(time * 0.53 + 1.1);
  out.y = 0.03 * Math.cos(time * 0.17 + 0.6) + 0.01 * Math.sin(time * 0.41);
}

/** Gentle camera roll in radians: a slow back-and-forth drift (never a full spin), a touch livelier with the drive. */
export function cameraRoll(time: number, drive: number): number {
  return (0.09 + 0.05 * drive) * Math.sin(time * 0.16) + 0.03 * Math.sin(time * 0.37 + 2.0);
}
