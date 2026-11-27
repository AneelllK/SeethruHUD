/**
 * Turns the conditioned beat impulse into the star trail's "push": a strong
 * bass hit (rising edge of `beat` while bass is high, with a cooldown) kicks a
 * charge that the level eases toward (attack ~120 ms, never a step) and then
 * relaxes over ~0.7 s. The visual adds it on top of an always-moving cruise,
 * so a hit swells the speed instead of starting a separate rush. Back-to-back hits stack up to a cap, so a driving section
 * keeps pushing harder. Pure logic, no DOM.
 */
export const BOOST = {
  /** Beat impulse that counts as a hit (rising edge). */
  beatOn: 0.5,
  /** Hysteresis: the beat must fall below this before another hit can count. */
  beatOff: 0.3,
  /** Minimum bass level for a hit to count as "good". */
  minBass: 0.45,
  /** Seconds between counted hits. */
  cooldown: 0.28,
  /** Charge added per hit (stacks, capped at 1). */
  kick: 0.5,
  attackTau: 0.12,
  chargeTau: 0.45,
  releaseTau: 0.7,
} as const;

export class BoostEnvelope {
  /** Eased boost level 0..1 (what the visuals use). */
  level = 0;
  /** Target the level eases toward; decays on its own. */
  private charge = 0;
  private armed = true;
  private since = Infinity;
  /** Hits counted so far (tests / logging). */
  hits = 0;

  /** Advances by `dt` seconds; returns true on the frame a hit is counted. */
  update(beat: number, bass: number, dt: number): boolean {
    this.since += dt;
    let hit = false;
    if (beat < BOOST.beatOff) this.armed = true;
    if (this.armed && beat >= BOOST.beatOn && bass >= BOOST.minBass && this.since >= BOOST.cooldown) {
      this.armed = false;
      this.since = 0;
      this.charge = Math.min(1, this.charge + BOOST.kick);
      this.hits++;
      hit = true;
    }
    this.charge *= Math.exp(-dt / BOOST.chargeTau);
    const tau = this.charge > this.level ? BOOST.attackTau : BOOST.releaseTau;
    this.level += (this.charge - this.level) * (1 - Math.exp(-dt / tau));
    if (this.level < 1e-4) this.level = 0;
    return hit;
  }

  reset(): void {
    this.level = this.charge = 0;
    this.armed = true;
    this.since = Infinity;
  }
}
