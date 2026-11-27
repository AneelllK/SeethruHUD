import { describe, expect, it } from "vitest";
import { layoutSides } from "./layout";
import { BAR_COUNT, BarDynamics, BarResponder, RESPONSE_MODES, lengthScale, type ResponseDrive, type ResponseMode } from "./response";

const FFT = 1024;
const SR = 48000;
const BINS = FFT / 2;
const binHz = SR / FFT;

/** Deterministic pseudo-random 0..1. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * A loud, dynamic, music-like spectrum: strong bass tilting down to the treble, a 2 Hz pulse, a slow verse/chorus
 * swell, and bins that flicker independently (so most frames are well below their own recent maximum).
 * `gain` scales the whole thing (1 = loud).
 */
function makeSource(gain: number): (t: number, out: Uint8Array) => void {
  const rand = rng(7);
  const flick = new Float32Array(BINS).fill(0.5);
  return (t, out) => {
    const pulse = 0.6 + 0.4 * Math.max(0, Math.sin(t * Math.PI * 4));
    const swell = 0.75 + 0.25 * Math.sin(t * 0.7);
    for (let b = 0; b < BINS; b++) {
      flick[b] = flick[b]! * 0.8 + rand() * 0.2; // slow-ish noise around 0.5
      const f = Math.max(30, b * binHz);
      const tilt = 1 - 0.55 * (Math.log(f / 30) / Math.log(16000 / 30));
      const v = tilt * pulse * swell * (0.3 + 1.4 * flick[b]!) * gain;
      out[b] = Math.max(0, Math.min(255, Math.round(255 * v)));
    }
  };
}

/** Runs 14 s and returns the median / max of the tallest bar (fraction of the configured reach). */
function reach(mode: ResponseMode, gain: number): { typical: number; max: number } {
  const r = new BarResponder(BAR_COUNT);
  const dyn = new BarDynamics(BAR_COUNT);
  const spec = new Uint8Array(BINS);
  const src = makeSource(gain);
  const g = Math.min(1, gain * 4); // the conditioned band levels follow the loudness
  const d: ResponseDrive = { bass: 0.9 * g, mids: 0.7 * g, treble: 0.5 * g, beat: 0, sensitivity: 1, autoGain: true };
  const tops: number[] = [];
  for (let f = 0; f < 60 * 14; f++) {
    src(f / 60, spec);
    d.beat = f % 30 === 0 ? 0.8 * g : 0;
    dyn.step(r.update(mode, spec, SR, FFT, d, 1 / 60, true), 1 / 60);
    if (f > 60 * 6) {
      let m = 0;
      for (let i = 0; i < BAR_COUNT; i++) m = Math.max(m, Math.min(1, dyn.level[i]! * lengthScale(d.bass, r.beat)));
      tops.push(m);
    }
  }
  tops.sort((a, b) => a - b);
  return { typical: tops[Math.floor(tops.length * 0.5)]!, max: tops[tops.length - 1]! };
}

describe("depth reach (loud synthetic spectrum)", () => {
  for (const mode of RESPONSE_MODES) {
    it(`${mode}: the tallest bars reach the configured depth`, () => {
      const { typical, max } = reach(mode, 1);
      expect(max).toBeGreaterThan(0.97);
      expect(typical).toBeGreaterThan(0.85);
    });
    it(`${mode}: near-silence stays low`, () => {
      expect(reach(mode, 0.01).typical).toBeLessThan(0.4);
    });
  }
});

describe("depth geometry", () => {
  it("depth 0.5 reaches exactly the middle of the screen from each edge", () => {
    const [b] = layoutSides(["bottom"], 1600, 900, 0.5, 1, BAR_COUNT, 2);
    const [l] = layoutSides(["left"], 1600, 900, 0.5, 1, BAR_COUNT, 2);
    expect(b!.reach).toBe(450);
    expect(l!.reach).toBe(800);
  });
  it("opposite sides at 0.5 meet in the middle without exceeding it", () => {
    const [t, b] = layoutSides(["top", "bottom"], 1600, 900, 0.5, 1, BAR_COUNT, 2);
    expect(t!.reach + b!.reach).toBe(900);
  });
  it("a full-height bar is clamped to the reach even with the bass/beat boost", () => {
    expect(Math.min(1, 1 * lengthScale(1, 1))).toBe(1);
    expect(lengthScale(0, 0)).toBe(1);
  });
});
