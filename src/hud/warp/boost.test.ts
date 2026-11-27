import { describe, expect, it } from "vitest";
import { BOOST, BoostEnvelope } from "./boost";

const DT = 1 / 60;
const run = (env: BoostEnvelope, frames: number, beat = 0, bass = 0): void => {
  for (let i = 0; i < frames; i++) env.update(beat, bass, DT);
};

describe("warp boost envelope", () => {
  it("stays at rest without beats", () => {
    const env = new BoostEnvelope();
    run(env, 120, 0.2, 0.9);
    expect(env.level).toBe(0);
    expect(env.hits).toBe(0);
  });

  it("ignores beats when the bass is weak", () => {
    const env = new BoostEnvelope();
    run(env, 10, 0.9, BOOST.minBass - 0.1);
    expect(env.hits).toBe(0);
  });

  it("eases in (no instant step) and relaxes afterwards", () => {
    const env = new BoostEnvelope();
    expect(env.update(0.9, 0.8, DT)).toBe(true);
    expect(env.level).toBeGreaterThan(0);
    expect(env.level).toBeLessThan(0.25); // one frame can't jump to full
    run(env, 6, 0.9, 0.8); // held beat counts once
    const peak = env.level;
    expect(env.hits).toBe(1);
    run(env, 180);
    expect(env.level).toBeLessThan(peak * 0.1);
  });

  it("needs the beat to fall before re-arming, and respects the cooldown", () => {
    const env = new BoostEnvelope();
    env.update(0.9, 0.8, DT);
    env.update(0.1, 0.8, DT); // re-armed but inside cooldown
    env.update(0.9, 0.8, DT);
    expect(env.hits).toBe(1);
    run(env, Math.ceil(BOOST.cooldown / DT), 0.1, 0.8);
    env.update(0.9, 0.8, DT);
    expect(env.hits).toBe(2);
  });

  it("stacks consecutive hits to a higher boost, capped at 1", () => {
    const single = new BoostEnvelope();
    single.update(0.9, 0.8, DT);
    run(single, 20);
    const stacked = new BoostEnvelope();
    for (let k = 0; k < 6; k++) {
      stacked.update(0.9, 0.8, DT);
      run(stacked, 20, 0.1, 0.8);
    }
    expect(stacked.level).toBeGreaterThan(single.level);
    expect(stacked.level).toBeLessThanOrEqual(1);
  });
});
