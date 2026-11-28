import { describe, expect, it } from "vitest";
import type { Reactive } from "./reactive";
import { reactivityLabel, ReactivityShaper } from "./reactivity";

const DT = 1 / 60;
const base = (over: Partial<Reactive> = {}): Reactive => ({
  bass: 0.9,
  mids: 0.8,
  treble: 0.7,
  beat: 0,
  spectrumGain: 1,
  sensitivity: 1,
  autoGain: true,
  warm: 1,
  hit: 0,
  hitBass: 0,
  hitMid: 0,
  hitHigh: 0,
  swell: 0,
  ...over,
});

/** Runs a shaper at `k` over a saturated signal with a kick hit every 0.5 s; returns bass min/max and beats. */
function run(k: number) {
  const sh = new ReactivityShaper();
  let lo = 1;
  let hi = 0;
  let beats = 0;
  let prev = 0;
  for (let i = 0; i < 600; i++) {
    const t = i * DT;
    const kick = Math.exp(-((t % 0.5) / 0.14));
    const r = base({ bass: 0.88 + 0.04 * kick, hit: 0.8 * kick, hitBass: 0.8 * kick });
    const o = sh.apply(r, k, DT);
    if (i > 180) {
      lo = Math.min(lo, o.bass);
      hi = Math.max(hi, o.bass);
      if (o.beat > 0.45 && prev <= 0.45) beats++;
    }
    prev = o.beat;
  }
  return { swing: hi - lo, beats };
}

describe("ReactivityShaper", () => {
  it("is the identity at the default (1.0.3 look unchanged)", () => {
    const sh = new ReactivityShaper();
    const r = base({ hit: 1, hitBass: 1 });
    expect(sh.apply(r, 1, DT)).toBe(r);
  });

  it("raising it widens the swings and turns flux hits into beats", () => {
    const d = run(1);
    const up = run(1.6);
    const max = run(2);
    expect(d.beats).toBe(0);
    expect(up.beats).toBeGreaterThanOrEqual(12);
    expect(up.swing).toBeGreaterThan(d.swing * 4);
    expect(max.swing).toBeGreaterThan(up.swing);
  });

  it("lowering it calms: smaller swings and smaller beats; 0 is still", () => {
    const sh = new ReactivityShaper();
    for (let i = 0; i < 200; i++) sh.apply(base({ bass: 0.5 }), 0.5, DT);
    const o = sh.apply(base({ bass: 0.9, beat: 0.8 }), 0.5, DT);
    expect(o.bass).toBeGreaterThan(0.5);
    expect(o.bass).toBeLessThan(0.75);
    expect(o.beat).toBeCloseTo(0.4, 5);
    const z = new ReactivityShaper();
    for (let i = 0; i < 200; i++) z.apply(base({ bass: 0.5 }), 0, DT);
    const oz = z.apply(base({ bass: 0.9, beat: 0.8 }), 0, DT);
    expect(oz.bass).toBeCloseTo(0.5, 2);
    expect(oz.beat).toBe(0);
  });

  it("adds nothing while the audio is warming up", () => {
    const sh = new ReactivityShaper();
    const o = sh.apply(base({ warm: 0, hit: 1, hitBass: 1 }), 2, DT);
    expect(o.beat).toBe(0);
  });

  it("labels the default and percentages", () => {
    expect(reactivityLabel(1)).toBe("Default");
    expect(reactivityLabel(1.5)).toBe("150%");
    expect(reactivityLabel(0.25)).toBe("25%");
  });
});

describe("ReactivityShaper ramp", () => {
  it("fades flux hits in above Default instead of jumping", () => {
    const beatAt = (k: number) => new ReactivityShaper().apply(base({ hit: 1, hitBass: 1 }), k, DT).beat;
    expect(beatAt(1.05)).toBeCloseTo(0.075, 3);
    expect(beatAt(1.3)).toBeCloseTo(0.45, 3);
    expect(beatAt(1.7)).toBe(1);
    expect(beatAt(1.05)).toBeLessThan(beatAt(1.1));
  });
});
