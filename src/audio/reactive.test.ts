import { describe, expect, it } from "vitest";
import type { AudioFrame } from "./AudioEngine";
import { AudioConditioner, SILENCE_RESET_S, WARM_S } from "./reactive";

const DT = 1 / 60;
const G = { autoGain: true, sensitivity: 1 };

function frame(bass: number, mids = bass * 0.8, treble = bass * 0.6): AudioFrame {
  return { bass, mids, treble, rmsDb: -20, spectrum: new Uint8Array(64).fill(Math.round(bass * 255)), sampleRate: 48000 } as unknown as AudioFrame;
}

/** Kick-like bass: a decaying pulse every 0.5 s on a quiet bed. */
const kick = (t: number): number => 0.08 + 0.3 * Math.exp(-(t % 0.5) / 0.08);

describe("AudioConditioner warm-up", () => {
  it("starts cold, warms to 1 over WARM_S of live audio and stays", () => {
    const c = new AudioConditioner();
    expect(c.out.warm).toBe(0);
    let t = 0;
    c.process(frame(0.3), DT, G);
    expect(c.out.warm).toBeLessThan(0.01);
    for (; t < WARM_S / 2; t += DT) c.process(frame(kick(t)), DT, G);
    expect(c.out.warm).toBeGreaterThan(0.3);
    expect(c.out.warm).toBeLessThan(0.7);
    for (; t < WARM_S + 1; t += DT) c.process(frame(kick(t)), DT, G);
    expect(c.out.warm).toBe(1);
  });

  it("does not peg every band at 1 or fire a phantom beat on the first loud frame", () => {
    const c = new AudioConditioner();
    const o = c.process(frame(0.35), DT, G);
    expect(o.bass).toBeLessThan(0.85); // used to be 1: the running peak was this very frame
    expect(o.mids).toBeLessThan(0.85);
    expect(o.beat).toBe(0); // the jump from nothing is not an onset
    // a few frames later the level is still not pegged and still no beat
    let maxBeat = 0;
    for (let i = 0; i < 20; i++) maxBeat = Math.max(maxBeat, c.process(frame(0.35), DT, G).beat);
    expect(maxBeat).toBe(0);
  });

  it("restarts the warm-up after silence (source change / recovery) and forgets the old peak", () => {
    const c = new AudioConditioner();
    for (let t = 0; t < WARM_S + 1; t += DT) c.process(frame(kick(t) * 3), DT, G);
    expect(c.out.warm).toBe(1);
    for (let t = 0; t < SILENCE_RESET_S + 0.2; t += DT) c.process(frame(0), DT, G);
    expect(c.out.warm).toBe(0);
    // a much quieter source: auto-gain re-references to it instead of the old loud peak
    const o = c.process(frame(0.1), DT, G);
    expect(o.warm).toBeLessThan(0.01);
    expect(o.bass).toBeGreaterThan(0.2);
  });

  it("short gaps (a rest between notes) do not reset", () => {
    const c = new AudioConditioner();
    for (let t = 0; t < WARM_S + 1; t += DT) c.process(frame(kick(t)), DT, G);
    for (let t = 0; t < SILENCE_RESET_S * 0.5; t += DT) c.process(frame(0), DT, G);
    c.process(frame(0.3), DT, G);
    expect(c.out.warm).toBe(1);
  });

  it("reset() starts over", () => {
    const c = new AudioConditioner();
    for (let t = 0; t < WARM_S + 1; t += DT) c.process(frame(kick(t)), DT, G);
    c.reset();
    expect(c.out.warm).toBe(0);
  });

  it("settled levels are unchanged by the warm-up (steady state reaches full scale)", () => {
    const c = new AudioConditioner();
    let peak = 0;
    for (let t = 0; t < WARM_S + 3; t += DT) {
      const o = c.process(frame(kick(t)), DT, G);
      if (t > WARM_S + 1) peak = Math.max(peak, o.bass);
    }
    expect(peak).toBeGreaterThan(0.95);
  });
});
