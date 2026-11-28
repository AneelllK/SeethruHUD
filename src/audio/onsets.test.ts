import { describe, expect, it } from "vitest";
import { MIN_GAP_S, OnsetDetector } from "./onsets";

const N = 512;
const SR = 48000;
const DT = 1 / 60;

/** A loud, compressed "song": constant bed with a kick (low bins) every `period` s. */
function frame(t: number, period: number, bed = 180): Uint8Array {
  const s = new Uint8Array(N).fill(bed);
  const phase = t % period;
  if (phase < 0.05) for (let i = 1; i < 6; i++) s[i] = 255;
  // a little noise so the statistics have a spread
  for (let i = 0; i < N; i += 7) s[i] = bed + ((i * 31 + Math.round(t * 600)) % 9);
  return s;
}

describe("OnsetDetector", () => {
  it("finds kicks on a saturated bed that a level detector would miss", () => {
    const d = new OnsetDetector();
    for (let t = 0; t < 10; t += DT) d.process(frame(t, 0.5), SR, 0.9, DT);
    // 20 kicks in 10 s; the first ~second is warm-up.
    expect(d.count).toBeGreaterThanOrEqual(15);
    expect(d.count).toBeLessThanOrEqual(21);
  });

  it("never fires faster than MIN_GAP_S (photosensitivity)", () => {
    const d = new OnsetDetector();
    for (let t = 0; t < 10; t += DT) d.process(frame(t, 0.1), SR, 0.9, DT);
    expect(d.count).toBeLessThanOrEqual(Math.ceil(10 / MIN_GAP_S) + 1);
  });

  it("stays quiet on a steady sound", () => {
    const d = new OnsetDetector();
    const s = new Uint8Array(N).fill(200);
    for (let t = 0; t < 5; t += DT) d.process(s, SR, 0.9, DT);
    expect(d.count).toBe(0);
    expect(d.hit).toBe(0);
  });

  it("reports a positive swell while the level rises and decays its impulses", () => {
    const d = new OnsetDetector();
    const s = new Uint8Array(N).fill(100);
    for (let t = 0; t < 4; t += DT) d.process(s, SR, 0.2, DT);
    for (let t = 0; t < 1; t += DT) d.process(s, SR, 0.2 + t * 0.4, DT);
    expect(d.swell).toBeGreaterThan(0.3);
    d.hit = 1;
    for (let t = 0; t < 1; t += DT) d.process(s, SR, 0.6, DT);
    expect(d.hit).toBeLessThan(0.01);
  });
});

describe("OnsetDetector bands", () => {
  it("hats alone add treble shimmer but no beat", () => {
    const d = new OnsetDetector();
    let maxHigh = 0;
    for (let t = 0; t < 8; t += DT) {
      const s = new Uint8Array(N).fill(150);
      for (let i = 0; i < N; i += 7) s[i] = 150 + ((i * 31 + Math.round(t * 600)) % 9);
      if (t % 0.5 < 0.05) for (let i = 60; i < 250; i++) s[i] = 255; // ~5.6-23 kHz only
      d.process(s, SR, 0.5, DT);
      maxHigh = Math.max(maxHigh, d.hitHigh);
    }
    expect(d.count).toBe(0);
    expect(maxHigh).toBeGreaterThan(0.5);
  });
});

describe("OnsetDetector edge cases", () => {
  it("survives a sample rate whose Nyquist is below the treble band", () => {
    const d = new OnsetDetector();
    for (let t = 0; t < 5; t += DT) d.process(frame(t, 0.5), 16000, 0.9, DT);
    expect(Number.isFinite(d.hit)).toBe(true);
    expect(d.count).toBeGreaterThan(0);
  });

  it("reset clears both cooldowns", () => {
    const d = new OnsetDetector();
    (d as unknown as { cool: number; coolHigh: number }).cool = 1;
    (d as unknown as { cool: number; coolHigh: number }).coolHigh = 1;
    d.reset();
    const c = d as unknown as { cool: number; coolHigh: number };
    expect(c.cool).toBe(0);
    expect(c.coolHigh).toBe(0);
  });
});
