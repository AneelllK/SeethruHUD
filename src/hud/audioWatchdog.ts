/** An analysis frame at or below this level is digital silence (the engine reports -120 for amplitude < 1e-6). */
export const DIGITAL_SILENCE_DB = -119;

export interface StallOptions {
  /** Playing, yet exact digital silence for this long => the capture stream is dead. */
  silentMs: number;
  /** No analysis frames at all for this long while playing => the engine loop is dead. */
  deadMs: number;
  /** Minimum gap between restarts; doubles after each restart that did not bring audio back. */
  cooldownMs: number;
  maxCooldownMs: number;
}

const DEFAULTS: StallOptions = { silentMs: 4000, deadMs: 2500, cooldownMs: 6000, maxCooldownMs: 60_000 };

/**
 * Decides when the HUD's audio engine has silently died while music is playing
 * (the capture track gets muted/ended or the context is suspended by the OS, and
 * nothing in the engine recovers it; only a new engine does). Pure: the caller
 * feeds frames and a clock and acts on `check`.
 */
export class AudioStallDetector {
  private readonly o: StallOptions;
  private lastFrameAt = 0;
  private silentSince: number | null = null;
  private playingSince: number | null = null;
  private lastRestartAt = -Infinity;
  private cooldown: number;

  constructor(opts: Partial<StallOptions> = {}) {
    this.o = { ...DEFAULTS, ...opts };
    this.cooldown = this.o.cooldownMs;
  }

  /** One analysis frame arrived. */
  frame(nowMs: number, silent: boolean): void {
    this.lastFrameAt = nowMs;
    if (!silent) {
      this.silentSince = null;
      this.cooldown = this.o.cooldownMs; // audio is flowing: the last restart (if any) worked
    } else if (this.silentSince === null) {
      this.silentSince = nowMs;
    }
  }

  /** True when the engine should be restarted now. Call about once a second. */
  check(nowMs: number, playing: boolean): boolean {
    if (!playing) {
      this.playingSince = null;
      return false;
    }
    this.playingSince ??= nowMs;
    if (nowMs - this.lastRestartAt < this.cooldown) return false;
    const since = (t: number): number => nowMs - Math.max(t, this.playingSince!);
    const silent = this.silentSince !== null && since(this.silentSince) >= this.o.silentMs;
    const dead = this.lastFrameAt > 0 && since(this.lastFrameAt) >= this.o.deadMs;
    return silent || dead;
  }

  /** The caller restarted the engine. */
  restarted(nowMs: number): void {
    this.lastRestartAt = nowMs;
    this.lastFrameAt = nowMs;
    this.silentSince = null;
    this.cooldown = Math.min(this.o.maxCooldownMs, this.cooldown * 2);
  }
}
