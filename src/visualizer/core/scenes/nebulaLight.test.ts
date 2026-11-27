import { describe, expect, it } from "vitest";
import { NebulaLight, PUMP_BASE, PUMP_BLOOM, PUMP_SWELL, RIPPLE_COOLDOWN } from "./nebulaLight";

const DT = 1 / 30;

/** Hit envelope as BandProcessor shapes it: a pulse that decays (tau 90 ms) and is eased in over ~25 ms. */
function hits(every: number, seconds: number, level = 1) {
  const l = new NebulaLight();
  const pump: number[] = [];
  let hit = 0;
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    const onBeat = i % every === 0;
    const pulse = onBeat ? level : hit * Math.exp(-DT / 0.09);
    hit += (pulse - hit) * (1 - Math.exp(-DT / 0.025));
    l.step({ bass: 0.9, energy: 0.8, bassHit: hit }, DT);
    pump.push(l.pump());
  }
  return { l, pump };
}

/** Largest brightness change inside any window of `win` seconds, relative to the mean. */
function maxSwing(series: number[], win: number): number {
  const w = Math.max(1, Math.round(win / DT));
  const mean = series.reduce((s, v) => s + v, 0) / series.length;
  let worst = 0;
  for (let i = 0; i + w < series.length; i++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let j = i; j <= i + w; j++) {
      lo = Math.min(lo, series[j]!);
      hi = Math.max(hi, series[j]!);
    }
    worst = Math.max(worst, (hi - lo) / mean);
  }
  return worst;
}

describe("NebulaLight", () => {
  it("never flashes: brightness barely moves inside a 1/3 s window even on a relentless 3-4 Hz kick", () => {
    for (const every of [4, 8, 2]) {
      const { pump } = hits(every, 20);
      // After the initial swell-in (first 4 s), the swing within 1/3 s stays under ~8% of the mean.
      expect(maxSwing(pump.slice(Math.round(4 / DT)), 1 / 3)).toBeLessThan(0.08);
    }
  });

  it("the whole brightness range is bounded and the beat bloom alone is tiny", () => {
    const { pump } = hits(8, 20);
    expect(Math.max(...pump)).toBeLessThanOrEqual(PUMP_BASE + PUMP_SWELL + PUMP_BLOOM * 0.7 + 1e-6);
    expect(Math.min(...pump)).toBeGreaterThanOrEqual(PUMP_BASE);
    expect(PUMP_BLOOM * 0.7 / PUMP_BASE).toBeLessThan(0.07);
  });

  it("swells slowly: from silence it takes a good fraction of a second to reach most of the loud level", () => {
    const l = new NebulaLight();
    let early = 0;
    for (let i = 0; i < 6 * 30; i++) {
      l.step({ bass: 0.9, energy: 0.9, bassHit: 0 }, DT);
      if (i === 7) early = l.out.lum; // 0.27 s
    }
    expect(early).toBeLessThan(0.6 * l.out.lum);
    expect(l.out.lum).toBeGreaterThan(0.6);
  });

  it("fires at most ~2 ripples per second and fades them out", () => {
    const { l } = hits(2, 10); // a hit every 67 ms (15 Hz)
    expect(l.ripples / 10).toBeLessThanOrEqual(1 / RIPPLE_COOLDOWN + 0.01);
    const quiet = new NebulaLight();
    quiet.step({ bass: 0.9, energy: 0.8, bassHit: 1 }, DT);
    expect(quiet.out.ripple).toBeLessThan(0.7); // eased in, not a step
    for (let i = 0; i < 90; i++) quiet.step({ bass: 0.1, energy: 0.1, bassHit: 0 }, DT);
    expect(quiet.out.ripple).toBe(0);
  });

  it("is dark and still in silence", () => {
    const l = new NebulaLight();
    for (let i = 0; i < 100; i++) l.step({ bass: 0, energy: 0, bassHit: 0 }, DT);
    expect(l.out.ripple).toBe(0);
    expect(l.pump()).toBeCloseTo(PUMP_BASE, 5);
  });
});
