import { describe, expect, it } from "vitest";
import {
  BAR_COUNT,
  BarDynamics,
  BarResponder,
  REST,
  interp3,
  makeBinMap,
  fillBinMap,
  mirrorFromCentre,
  readLevels,
  regionOf,
  smooth3,
  type ResponseDrive,
  type ResponseMode,
} from "./response";

const FFT = 1024;
const SR = 48000;
const BINS = FFT / 2;
const binHz = SR / FFT;

const drive = (o: Partial<ResponseDrive> = {}): ResponseDrive => ({
  bass: 0,
  mids: 0,
  treble: 0,
  beat: 0,
  sensitivity: 1,
  autoGain: true,
  ...o,
});

/** Spectrum with `level` (0..255) between f0 and f1 Hz. */
function band(f0: number, f1: number, level: number, base: Uint8Array<ArrayBuffer> = new Uint8Array(BINS)): Uint8Array<ArrayBuffer> {
  for (let b = Math.floor(f0 / binHz); b <= Math.ceil(f1 / binHz) && b < BINS; b++) base[b] = level;
  return base;
}

/** Runs `frames` updates at 60 fps and returns the last output (copied). */
function settle(mode: ResponseMode, spec: Uint8Array, d: ResponseDrive, frames = 240, live = true): Float32Array {
  const r = new BarResponder(BAR_COUNT);
  let out = r.bars;
  for (let i = 0; i < frames; i++) out = r.update(mode, spec, SR, FFT, d, 1 / 60, live);
  return Float32Array.from(out);
}

const mean = (a: Float32Array, from: number, to: number): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i]!;
  return s / (to - from);
};

describe("bin mapping", () => {
  it("covers 40 Hz..16 kHz in rising, non-overlapping log order", () => {
    const m = makeBinMap(BAR_COUNT);
    fillBinMap(m, SR, FFT, BINS);
    for (let i = 1; i < BAR_COUNT; i++) {
      expect(m.lo[i]!).toBeGreaterThanOrEqual(m.lo[i - 1]!);
      expect(m.hi[i]!).toBeGreaterThanOrEqual(m.lo[i]!);
    }
    expect(m.hi[BAR_COUNT - 1]!).toBeLessThanOrEqual(BINS - 1);
    expect(m.pos[0]).toBeLessThan(0.02);
    expect(m.pos[BAR_COUNT - 1]).toBeGreaterThan(0.98);
  });
  it("readLevels subtracts the noise floor and takes the loudest bin", () => {
    const m = makeBinMap(BAR_COUNT);
    fillBinMap(m, SR, FFT, BINS);
    const spec = new Uint8Array(BINS);
    spec[m.lo[10]!] = 3; // below the noise floor
    spec[m.lo[20]!] = 255;
    const out = new Float32Array(BAR_COUNT);
    readLevels(spec, m, out);
    expect(out[10]).toBe(0);
    expect(out[20]).toBeGreaterThan(0.9);
  });
});

describe("helpers", () => {
  it("interp3 is flat outside and linear between anchors", () => {
    expect(interp3(0, 1, 0.75, 0.55)).toBe(1);
    expect(interp3(1, 1, 0.75, 0.55)).toBe(0.55);
    expect(interp3(0.53, 1, 0.75, 0.55)).toBeCloseTo(0.75, 6);
    expect(interp3(0.34, 1, 0.75, 0.55)).toBeCloseTo(0.875, 3);
  });
  it("regionOf splits bass / mids / treble", () => {
    expect([regionOf(0.1), regionOf(0.5), regionOf(0.9)]).toEqual([0, 1, 2]);
  });
  it("smooth3 keeps a flat line flat and spreads a spike", () => {
    const a = Float32Array.from([0.5, 0.5, 0.5, 0.5]);
    smooth3(a, 4, 0.2);
    expect(Array.from(a).every((v) => Math.abs(v - 0.5) < 1e-6)).toBe(true);
    const b = Float32Array.from([0, 0, 1, 0, 0]);
    smooth3(b, 5, 0.25);
    expect(b[2]).toBeCloseTo(0.5, 6);
    expect(b[1]).toBeGreaterThan(0);
  });
  it("mirrorFromCentre is symmetric with index 0 at the centre", () => {
    const half = Float32Array.from([9, 8, 7]);
    const out = new Float32Array(6);
    mirrorFromCentre(half, 3, out, 6);
    expect(Array.from(out)).toEqual([7, 8, 9, 9, 8, 7]);
    const odd = new Float32Array(5);
    mirrorFromCentre(half, 3, odd, 5);
    expect(Array.from(odd)).toEqual([7, 8, 9, 8, 7]);
  });
});

describe("response modes", () => {
  const silent = new Uint8Array(BINS);
  const allModes: ResponseMode[] = ["spectrum", "balanced", "weighted", "wave", "mirror"];

  it.each(allModes)("%s: stays within 0..1 and is finite on loud and silent input", (mode) => {
    const loud = new Uint8Array(BINS).fill(255);
    for (const spec of [silent, loud]) {
      const out = settle(mode, spec, drive({ bass: 1, mids: 1, treble: 1, beat: 1, sensitivity: 4 }), 30);
      for (const v of out) {
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });

  it.each(["spectrum", "balanced", "wave", "mirror"] as ResponseMode[])("%s: silence gives (almost) flat zero", (mode) => {
    const out = settle(mode, silent, drive(), 60);
    expect(Math.max(...out)).toBeLessThan(0.01);
  });

  it("spectrum: a bass-only signal leaves the treble end empty", () => {
    const out = settle("spectrum", band(60, 200, 230), drive({ bass: 0.8 }));
    expect(mean(out, 0, 12)).toBeGreaterThan(0.4);
    expect(mean(out, 40, 56)).toBeLessThan(0.02);
  });

  it("balanced: quiet treble still moves (levelled against its own region)", () => {
    // Loud bass, treble 12x quieter. Raw spectrum mode leaves the treble low; balanced lifts it.
    const spec = band(60, 200, 240);
    band(6000, 12000, 22, spec);
    const spectrum = settle("spectrum", spec, drive());
    const balanced = settle("balanced", spec, drive());
    expect(mean(balanced, 47, 54)).toBeGreaterThan(mean(spectrum, 47, 54) + 0.2);
    expect(mean(balanced, 47, 54)).toBeGreaterThan(0.5);
    expect(mean(balanced, 0, 10)).toBeGreaterThan(0.5);
  });

  it("weighted: every bar rests at REST while live, and rises bass > mids > treble for equal drive", () => {
    const resting = settle("weighted", silent, drive({ bass: 0.001 }), 240);
    // silence fades the rest out only after ~2.5 s; at 4 s it is gone
    expect(Math.max(...resting)).toBeLessThan(REST + 0.01);
    const live = settle("weighted", silent, drive(), 60);
    for (const v of live) expect(v).toBeGreaterThan(REST * 0.4);

    const spec = new Uint8Array(BINS).fill(200);
    const out = settle("weighted", spec, drive({ bass: 1, mids: 1, treble: 1 }), 90);
    const bass = mean(out, 0, 8);
    const mids = mean(out, 20, 34);
    const treble = mean(out, 48, 56);
    expect(bass).toBeGreaterThan(mids);
    expect(mids).toBeGreaterThan(treble);
    expect(treble).toBeGreaterThan(REST + 0.3); // the whole row still moves
  });

  it("weighted: the resting height fades on a stalled input", () => {
    const r = new BarResponder(BAR_COUNT);
    let out = r.bars;
    for (let i = 0; i < 90; i++) out = r.update("weighted", silent, SR, FFT, drive(), 1 / 60, true);
    expect(out[10]).toBeGreaterThan(0.08);
    for (let i = 0; i < 180; i++) out = r.update("weighted", silent, SR, FFT, drive(), 1 / 60, false);
    expect(out[10]).toBeLessThan(0.01);
  });

  it("wave and mirror: symmetric about the centre, loudest at the centre for bass", () => {
    for (const mode of ["wave", "mirror"] as ResponseMode[]) {
      const out = settle(mode, band(60, 250, 230), drive({ bass: 1 }));
      for (let i = 0; i < BAR_COUNT; i++) expect(out[i]).toBeCloseTo(out[BAR_COUNT - 1 - i]!, 6);
      expect(out[27]).toBeGreaterThan(out[2]!);
      expect(out[27]).toBeGreaterThan(0.5);
    }
  });

  it("wave is smoother than mirror (smaller bar-to-bar steps)", () => {
    const spec = new Uint8Array(BINS);
    for (let b = 1; b < BINS; b++) spec[b] = b % 5 === 0 ? 230 : 40;
    const roughness = (a: Float32Array): number => {
      let s = 0;
      for (let i = 1; i < a.length; i++) s += Math.abs(a[i]! - a[i - 1]!);
      return s;
    };
    expect(roughness(settle("wave", spec, drive()))).toBeLessThan(roughness(settle("mirror", spec, drive())));
  });

  it("a beat kicks the low bars", () => {
    const r = new BarResponder(BAR_COUNT);
    const base = Float32Array.from(r.update("spectrum", silent, SR, FFT, drive(), 1 / 60, true));
    const kicked = r.update("spectrum", silent, SR, FFT, drive({ beat: 1 }), 1 / 60, true);
    expect(kicked[0]).toBeGreaterThan(base[0]! + 0.2);
    expect(kicked[BAR_COUNT - 1]).toBeLessThan(0.01);
  });
});

describe("BarDynamics", () => {
  const target = (v: number): Float32Array => new Float32Array(BAR_COUNT).fill(v);

  it("attacks fast", () => {
    const d = new BarDynamics(BAR_COUNT);
    d.step(target(1), 1 / 60);
    expect(d.level[0]).toBeGreaterThan(0.5);
  });

  it("releases eased: monotonic fall with growing speed, never below the target", () => {
    const d = new BarDynamics(BAR_COUNT);
    for (let i = 0; i < 10; i++) d.step(target(1), 1 / 60);
    let prev = d.level[0]!;
    let prevStep = 0;
    for (let i = 0; i < 60; i++) {
      d.step(target(0), 1 / 60);
      const l = d.level[0]!;
      expect(l).toBeLessThanOrEqual(prev);
      expect(l).toBeGreaterThanOrEqual(0);
      const stepSize = prev - l;
      if (l > 0) expect(stepSize).toBeGreaterThanOrEqual(prevStep - 1e-6);
      prev = l;
      prevStep = stepSize;
    }
    expect(prev).toBeLessThan(1);
  });

  it("peak caps hold, then fall, and never drop below the level", () => {
    const d = new BarDynamics(BAR_COUNT);
    for (let i = 0; i < 10; i++) d.step(target(0.8), 1 / 60);
    const top = d.peak[0]!;
    for (let i = 0; i < 6; i++) d.step(target(0), 1 / 60); // 0.1 s: inside the 0.28 s hold
    expect(d.peak[0]).toBeCloseTo(top, 6);
    for (let i = 0; i < 120; i++) d.step(target(0), 1 / 60);
    expect(d.peak[0]).toBeLessThan(top);
    expect(d.peak[0]).toBeGreaterThanOrEqual(d.level[0]!);
  });
});
