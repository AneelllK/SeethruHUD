import { describe, expect, it } from "vitest";
import { extractPalette, hsvToRgb, rgbToHsv, samplePalette, vividness, type Rgb } from "./artwork";

/** Builds an RGBA buffer from [colour, pixel count] runs. */
function image(runs: [Rgb | [number, number, number, number], number][]): Uint8ClampedArray {
  const total = runs.reduce((s, [, n]) => s + n, 0);
  const out = new Uint8ClampedArray(total * 4);
  let p = 0;
  for (const [c, n] of runs) {
    for (let i = 0; i < n; i++) {
      out[p++] = c[0];
      out[p++] = c[1];
      out[p++] = c[2];
      out[p++] = c.length === 4 ? c[3]! : 255;
    }
  }
  return out;
}

const near = (a: Rgb, b: Rgb, tol = 40): boolean => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < tol;

describe("colour maths", () => {
  it("round-trips rgb <-> hsv", () => {
    for (const c of [[255, 0, 0], [12, 200, 90], [250, 250, 20], [30, 30, 200]] as Rgb[]) {
      const [h, s, v] = rgbToHsv(...c);
      const back = hsvToRgb(h, s, v);
      expect(near(back, c, 3)).toBe(true);
    }
  });
  it("vividness ranks a saturated bright colour above a dull one", () => {
    expect(vividness([255, 0, 80])).toBeGreaterThan(vividness([120, 100, 110]));
  });
  it("samplePalette interpolates and clamps", () => {
    const p: Rgb[] = [[0, 0, 0], [100, 100, 100], [200, 200, 200]];
    expect(samplePalette(p, 0)).toEqual([0, 0, 0]);
    expect(samplePalette(p, 1)).toEqual([200, 200, 200]);
    expect(samplePalette(p, 0.25)).toEqual([50, 50, 50]);
    expect(samplePalette([[5, 6, 7]], 0.7)).toEqual([5, 6, 7]);
  });
});

describe("extractPalette", () => {
  it("finds the distinct vivid colours of a synthetic image", () => {
    const red: Rgb = [230, 30, 40];
    const blue: Rgb = [30, 60, 230];
    const yellow: Rgb = [240, 220, 30];
    const px = image([[red, 400], [blue, 300], [yellow, 200]]);
    const pal = extractPalette(px);
    expect(pal).toHaveLength(3);
    expect(pal.some((c) => near(c, red))).toBe(true);
    expect(pal.some((c) => near(c, blue))).toBe(true);
    expect(pal.some((c) => near(c, yellow))).toBe(true);
  });

  it("drops near-black, near-white, grey and transparent pixels", () => {
    const px = image([
      [[5, 5, 5], 800], // black background
      [[250, 250, 250], 500], // white
      [[128, 128, 128], 500], // grey
      [[255, 0, 0, 0], 500], // transparent red
      [[20, 200, 120], 100], // the only real colour
    ]);
    const pal = extractPalette(px);
    expect(pal).toHaveLength(1);
    expect(near(pal[0]!, [20, 200, 120])).toBe(true);
  });

  it("returns [] for a black-and-white image", () => {
    expect(extractPalette(image([[[0, 0, 0], 100], [[255, 255, 255], 100], [[120, 120, 120], 100]]))).toEqual([]);
    expect(extractPalette(new Uint8ClampedArray(0))).toEqual([]);
  });

  it("sorts by vividness: a vivid colour outranks a dull one of similar size", () => {
    const vivid: Rgb = [255, 20, 120];
    const dull: Rgb = [150, 120, 130];
    const pal = extractPalette(image([[vivid, 300], [dull, 320]]));
    expect(near(pal[0]!, vivid)).toBe(true);
  });

  it("a tiny vivid speck does not beat the dominant colour", () => {
    const main: Rgb = [220, 90, 20];
    const speck: Rgb = [20, 255, 40];
    const pal = extractPalette(image([[main, 1000], [speck, 6]]));
    expect(near(pal[0]!, main)).toBe(true);
  });

  it("merges near-duplicate shades and caps the count", () => {
    const shades: [Rgb, number][] = [];
    for (let i = 0; i < 12; i++) shades.push([[200 + i, 40, 60], 50]); // one red family
    expect(extractPalette(image(shades))).toHaveLength(1);

    const many: [Rgb, number][] = [];
    for (let i = 0; i < 12; i++) many.push([hsvToRgb(i * 30, 0.9, 0.9) as Rgb, 40]);
    const pal = extractPalette(image(many), { count: 5 });
    expect(pal.length).toBeLessThanOrEqual(5);
    expect(pal.length).toBeGreaterThanOrEqual(4);
  });

  it("lifts dark colours so they read on black", () => {
    const pal = extractPalette(image([[[70, 10, 40], 500]]));
    expect(pal).toHaveLength(1);
    const [, , v] = rgbToHsv(...pal[0]!);
    expect(v).toBeGreaterThanOrEqual(0.69);
  });

  it("is deterministic", () => {
    const px = image([[[230, 30, 40], 300], [[30, 60, 230], 300], [[30, 230, 90], 300]]);
    expect(extractPalette(px)).toEqual(extractPalette(px));
  });
});
