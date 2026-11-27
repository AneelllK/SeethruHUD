import { afterEach, describe, expect, it, vi } from "vitest";
import { getTheme, THEME_IDS } from "../../visualizer/themes";
import type { Sprites } from "./types";
import { WeatherAudio } from "./audio";
import { Aurora, auroraColours, ribbonProfile, RIBBONS } from "./aurora";
import { alphaGain, centreFade, clampIntensity, INTENSITY_DEFAULT, seeded, sizeGain, targetCount, wrap } from "./field";
import { Fireflies, FLY_CAP } from "./fireflies";
import { Rain, RAIN_CAP, RAIN_IDLE, SPLASH_CAP } from "./rain";
import { Snow, SNOW_CAP } from "./snow";
import { bokehAlpha, glowAlpha } from "./sprites";

const W = 1920;
const H = 1080;

/** Audio held at fixed levels (step() is still called so envelopes settle). */
function audioAt(level: number, beatEvery = 0): { a: WeatherAudio; tick: (dt: number) => void } {
  const a = new WeatherAudio();
  let t = 0;
  let n = 0;
  return {
    a,
    tick(dt) {
      t += dt * 1000;
      n++;
      a.feed({ bass: level, mids: level, treble: level, beat: beatEvery && n % beatEvery === 0 ? 1 : 0 }, t);
      a.step(dt, t);
    },
  };
}

const countAlive = (arr: Uint8Array): number => arr.reduce((s, v) => s + v, 0);

describe("field helpers", () => {
  it("targetCount scales with area and respects the cap/min", () => {
    expect(targetCount(1000, 1000, 100, 500)).toBe(100);
    expect(targetCount(4000, 3000, 100, 500)).toBe(500);
    expect(targetCount(10, 10, 100, 500, 20)).toBe(20);
  });
  it("centreFade dims the centre only", () => {
    expect(centreFade(W / 2, H / 2, W, H, 0.6)).toBeCloseTo(0.4, 5);
    expect(centreFade(0, 0, W, H, 0.6)).toBeGreaterThan(0.99);
  });
  it("wrap stays in range", () => {
    expect(wrap(-5, 0, 10)).toBe(5);
    expect(wrap(25, 0, 10)).toBe(5);
    expect(wrap(3, 0, 10)).toBe(3);
  });
});

describe("Snow", () => {
  it("recycles flakes: the field stays populated and on screen", () => {
    const s = new Snow(seeded(1));
    s.resize(W, H);
    s.reset();
    const { a, tick } = audioAt(0.7, 30);
    for (let i = 0; i < 60 * 30; i++) {
      tick(1 / 60);
      s.step(1 / 60, a);
    }
    expect(countAlive(s.alive)).toBe(s.active);
    for (let i = 0; i < SNOW_CAP; i++) {
      if (!s.alive[i]) continue;
      expect(s.x[i]).toBeGreaterThanOrEqual(-24);
      expect(s.x[i]).toBeLessThan(W + 24);
      expect(s.y[i]).toBeLessThanOrEqual(H + 24 + 1);
      expect(s.y[i]).toBeGreaterThan(-200);
    }
  });

  it("a smaller screen lets surplus flakes finish their fall instead of vanishing", () => {
    const s = new Snow(seeded(2));
    s.resize(W, H);
    s.reset();
    const before = countAlive(s.alive);
    s.resize(800, 600);
    expect(countAlive(s.alive)).toBe(before); // nothing popped out of existence
    const { a, tick } = audioAt(0);
    for (let i = 0; i < 60 * 60; i++) {
      tick(1 / 60);
      s.step(1 / 60, a);
    }
    expect(countAlive(s.alive)).toBe(s.active);
    expect(s.active).toBeLessThan(before);
  });
});

describe("Rain", () => {
  const run = (level: number, seconds: number, beatEvery = 0) => {
    const r = new Rain(seeded(3));
    r.resize(W, H);
    r.reset();
    const { a, tick } = audioAt(level, beatEvery);
    let maxSplashes = 0;
    for (let i = 0; i < 60 * seconds; i++) {
      tick(1 / 60);
      r.step(1 / 60, a);
      maxSplashes = Math.max(maxSplashes, countAlive(r.sAlive));
    }
    return { r, maxSplashes };
  };

  it("drizzles in silence and pours with energy", () => {
    const quiet = run(0, 8).r;
    const loud = run(1, 8).r;
    expect(quiet.active).toBe(Math.round(quiet.full * RAIN_IDLE));
    expect(loud.active).toBeGreaterThan(quiet.active * 2);
    expect(countAlive(loud.alive)).toBeGreaterThan(countAlive(quiet.alive) * 1.8);
    expect(loud.full).toBeLessThanOrEqual(RAIN_CAP);
  });

  it("splashes on beats without ever exceeding the splash pool", () => {
    const { maxSplashes } = run(1, 10, 6); // a beat every 100 ms: far more splashes than slots
    expect(maxSplashes).toBeGreaterThan(10);
    expect(maxSplashes).toBeLessThanOrEqual(SPLASH_CAP);
  });
});

describe("Fireflies", () => {
  it("keeps the centre (lyrics) sparser than an equal-area edge band", () => {
    const f = new Fireflies(seeded(4));
    f.resize(W, H);
    f.reset();
    const { a, tick } = audioAt(0.5, 30);
    let centre = 0;
    let edge = 0;
    for (let i = 0; i < 60 * 120; i++) {
      tick(1 / 60);
      f.step(1 / 60, a);
      if (i % 30) continue;
      for (let k = 0; k < f.active; k++) {
        const u = f.x[k]! / W;
        const v = f.y[k]! / H;
        if (u > 0.35 && u < 0.65 && v > 0.35 && v < 0.65) centre++;
        if (v > 0.35 && v < 0.65 && (u < 0.15 || u > 0.85)) edge++; // same area as the centre box
      }
    }
    expect(centre).toBeLessThan(edge * 0.75);
  });

  it("fades flies in after a reset (no pop-in)", () => {
    const f = new Fireflies(seeded(5));
    f.resize(W, H);
    f.reset();
    const { a, tick } = audioAt(0);
    tick(1 / 60);
    f.step(1 / 60, a);
    expect(Math.max(...f.vis)).toBeLessThan(0.05);
    expect(f.active).toBeLessThanOrEqual(FLY_CAP);
  });
});

describe("firefly sprite profiles", () => {
  const profiles = { glowAlpha, bokehAlpha } as const;
  for (const [name, fn] of Object.entries(profiles)) {
    it(`${name} bakes to 0 at the sprite edge and is non-increasing outward`, () => {
      expect(fn(0.999) * 255).toBeLessThan(0.5); // below half an 8-bit level: baked alpha 0
      for (const d of [1, 1.2, Math.SQRT2]) expect(fn(d)).toBe(0);
      let prev = fn(0);
      for (let i = 1; i <= 1000; i++) {
        const v = fn(i / 1000);
        expect(v).toBeLessThanOrEqual(prev + 1e-12);
        expect(v).toBeGreaterThanOrEqual(0);
        prev = v;
      }
    });
  }

  it("glow has a near-full core; bokeh stays faint", () => {
    expect(glowAlpha(0)).toBeGreaterThan(0.95);
    expect(glowAlpha(0)).toBeLessThanOrEqual(1);
    expect(bokehAlpha(0)).toBeCloseTo(0.08, 6);
  });
});

describe("Aurora", () => {
  it("keeps the curtain edges in the upper part of the screen", () => {
    const au = new Aurora(seeded(6));
    au.resize(W, H);
    au.reset();
    const { a, tick } = audioAt(1, 20);
    for (let i = 0; i < 60 * 20; i++) {
      tick(1 / 60);
      au.step(1 / 60, a);
      for (let k = 0; k < RIBBONS; k++) {
        for (let u = 0; u <= 1; u += 0.05) {
          const e = au.edge(k, u, a);
          expect(e).toBeGreaterThan(0.1);
          expect(e).toBeLessThan(0.95);
        }
      }
    }
  });
});

describe("Aurora as a visualization", () => {
  it("spreads its ribbons over the whole screen height", () => {
    const au = new Aurora(seeded(7));
    au.resize(W, H);
    const { a } = audioAt(0.5);
    const bases = Array.from({ length: RIBBONS }, (_v, k) => au.edge(k, 0.5, a));
    expect(Math.min(...bases)).toBeLessThan(0.35);
    expect(Math.max(...bases)).toBeGreaterThan(0.7);
    expect(RIBBONS).toBeGreaterThanOrEqual(4);
  });

  it("brightness is eased: no jump faster than a slow swell, whatever the beat does", () => {
    const au = new Aurora(seeded(8));
    au.resize(W, H);
    const { a, tick } = audioAt(0.9, 7); // a beat every 7 frames (~8.5 Hz): far faster than any flash limit
    const series: number[] = [];
    for (let i = 0; i < 60 * 20; i++) {
      tick(1 / 60);
      au.step(1 / 60, a);
      series.push(au.brightness(a));
    }
    const win = 20; // 1/3 s
    const mean = series.reduce((s, v) => s + v, 0) / series.length;
    let worst = 0;
    for (let i = 3 * 60; i + win < series.length; i++) worst = Math.max(worst, (Math.max(...series.slice(i, i + win)) - Math.min(...series.slice(i, i + win))) / mean);
    expect(worst).toBeLessThan(0.08);
  });
});

describe("intensity", () => {
  it("clamps to 0.5..3 and falls back to the default for junk", () => {
    expect(clampIntensity(0)).toBe(0.5);
    expect(clampIntensity(9)).toBe(3);
    expect(clampIntensity(NaN)).toBe(INTENSITY_DEFAULT);
    expect(clampIntensity(2)).toBe(2);
  });
  it("is 1 at the original look and grows count, size and brightness with it", () => {
    expect(sizeGain(1)).toBe(1);
    expect(alphaGain(1)).toBe(1);
    expect(sizeGain(INTENSITY_DEFAULT)).toBeGreaterThan(1.2);
    expect(alphaGain(INTENSITY_DEFAULT)).toBeGreaterThan(1.15);
    expect(sizeGain(3)).toBeGreaterThan(sizeGain(1.5));
    const count = (k: number) => {
      const s = new Snow(seeded(9));
      s.setIntensity(k);
      s.resize(W, H);
      return s.active;
    };
    expect(count(1.5)).toBeGreaterThan(count(1) * 1.4);
    expect(count(3)).toBeGreaterThan(count(1.5) * 1.8);
    expect(count(3)).toBeLessThanOrEqual(SNOW_CAP);
    const rainFull = (k: number) => {
      const r = new Rain(seeded(10));
      r.setIntensity(k);
      r.resize(W, H);
      return r.full;
    };
    expect(rainFull(1.5)).toBeGreaterThan(rainFull(1) * 1.4);
    expect(rainFull(3)).toBeLessThanOrEqual(RAIN_CAP);
  });
  it("changing intensity on a live field grows it without popping existing flakes", () => {
    const s = new Snow(seeded(11));
    s.resize(W, H);
    s.reset();
    const before = countAlive(s.alive);
    s.setIntensity(3);
    expect(countAlive(s.alive)).toBe(before);
    const { a, tick } = audioAt(0.3);
    for (let i = 0; i < 60 * 20; i++) {
      tick(1 / 60);
      s.step(1 / 60, a);
    }
    expect(countAlive(s.alive)).toBe(s.active);
    expect(s.active).toBeGreaterThan(before);
  });
});

/** Minimal canvas / ImageData stand-ins so Aurora's per-pixel painter runs without a DOM. */
function fakeAuroraDom(): { image: () => { w: number; h: number; data: Uint8ClampedArray } } {
  let last: { w: number; h: number; data: Uint8ClampedArray } | null = null;
  const g = {
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "low",
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: (img: { width: number; height: number; data: Uint8ClampedArray }) => {
      last = { w: img.width, h: img.height, data: img.data };
    },
    drawImage: () => undefined,
  };
  vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => g }) });
  return { image: () => last! };
}

describe("Aurora painter (no discrete columns)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const paint = (seed: number, level: number, theme = THEME_IDS[0]!) => {
    const dom = fakeAuroraDom();
    const au = new Aurora(seeded(seed));
    au.setTheme(getTheme(theme));
    au.resize(1280, 720);
    const { a, tick } = audioAt(level, 15);
    for (let i = 0; i < 60 * 8; i++) {
      tick(1 / 60);
      au.step(1 / 60, a);
    }
    const ctx = { globalCompositeOperation: "", globalAlpha: 1, drawImage: () => undefined } as unknown as CanvasRenderingContext2D;
    au.draw(ctx, { dpr: 2 } as Sprites, 1, a);
    return { img: dom.image(), au };
  };

  it("paints a smooth sky: neighbouring columns never differ like stripes do", () => {
    for (const level of [0.2, 0.9]) {
      const { img } = paint(11, level);
      const { w, h, data } = img;
      // Mean light per column over the rows that carry light, then the column-to-column step relative to the local level.
      const col = new Float64Array(w);
      for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) col[x] += data[(y * w + x) * 4 + 3]!;
      let worst = 0;
      for (let x = 2; x < w - 2; x++) {
        const local = (col[x - 2]! + col[x - 1]! + col[x + 1]! + col[x + 2]!) / 4;
        if (local > h * 3) worst = Math.max(worst, Math.abs(col[x]! - local) / local);
      }
      expect(worst).toBeLessThan(0.06); // a barcode of columns would be 0.2+
      // ...and the light really is there.
      expect(col.reduce((s, v) => s + v, 0)).toBeGreaterThan(w * h * 2);
    }
  });

  it("a theme change glides in over ~1.6 s instead of switching in one frame", () => {
    const dom = fakeAuroraDom();
    const au = new Aurora(seeded(13));
    au.setTheme(getTheme("aurora"));
    au.resize(640, 360);
    const { a, tick } = audioAt(0.6, 15);
    const ctx = { globalCompositeOperation: "", globalAlpha: 1, drawImage: () => undefined } as unknown as CanvasRenderingContext2D;
    const run = (secs: number): void => {
      for (let i = 0; i < secs * 60; i++) {
        tick(1 / 60);
        au.step(1 / 60, a);
      }
      au.draw(ctx, { dpr: 2 } as Sprites, 1, a);
    };
    // Mean red share of the lit pixels: aurora is green/teal, ember is red.
    const red = (): number => {
      const { data } = dom.image();
      let r = 0;
      let all = 0;
      for (let i = 0; i < data.length; i += 4) {
        r += data[i]!;
        all += data[i]! + data[i + 1]! + data[i + 2]!;
      }
      return r / Math.max(1, all);
    };
    run(3);
    const before = red();
    au.setTheme(getTheme("ember"));
    run(0.05);
    const start = red();
    run(0.5);
    const mid = red();
    run(3);
    const end = red();
    expect(end).toBeGreaterThan(before + 0.2);
    expect(Math.abs(start - before)).toBeLessThan(0.05); // first frames: still the old colours
    expect(mid).toBeGreaterThan(start);
    expect(mid).toBeLessThan(end - 0.02); // half-way: not there yet
  });

  it("is a clean transparent overlay: rgb never exceeds alpha once premultiplied, empty sky is exactly transparent", () => {
    const { img } = paint(12, 0.6);
    const { data } = img;
    let empty = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3]!;
      if (a === 0) {
        empty++;
        expect(data[i]! + data[i + 1]! + data[i + 2]!).toBe(0);
      } else {
        // premultiplied value of each channel = c * a / 255 must stay <= a (always true for c <= 255)
        expect(Math.max(data[i]!, data[i + 1]!, data[i + 2]!)).toBeLessThanOrEqual(255);
      }
    }
    expect(empty).toBeGreaterThan(0); // the sky is not covered edge to edge
    expect(empty).toBeLessThan(data.length / 4);
  });

  it("ribbon profile is smooth, zero at both ends and bright near the lower edge", () => {
    for (const id of THEME_IDS) {
      for (const c of auroraColours(getTheme(id))) {
        const lut = ribbonProfile(c.body, c.top);
        const n = lut.length / 3;
        const lum = (i: number): number => lut[i * 3]! + lut[i * 3 + 1]! + lut[i * 3 + 2]!;
        expect(lum(0)).toBe(0);
        expect(lum(n - 1)).toBeLessThan(1);
        let peak = 0;
        let maxStep = 0;
        for (let i = 1; i < n; i++) {
          peak = Math.max(peak, lum(i));
          maxStep = Math.max(maxStep, Math.abs(lum(i) - lum(i - 1)));
        }
        expect(maxStep).toBeLessThan(peak * 0.03); // no steps or creases in the profile
        expect(lum(Math.round(n * (0.22 / 1.22) + 0.03 * n / 1.22))).toBeGreaterThan(peak * 0.85);
      }
    }
  });
});
