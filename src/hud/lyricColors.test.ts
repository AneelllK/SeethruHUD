import { describe, expect, it } from "vitest";
import type { Rgb } from "../lib/artwork";
import { MIN_HERO_LUMINANCE, colorWord, liftLuminance, luminance, resolveLyricScheme } from "./lyricColors";
import { BAR_PALETTES } from "./bars/palettes";

const SWATCH = ["#22d3ee", "#2dd4a8"] as const;
const ALBUM: Rgb[] = [
  [255, 70, 130],
  [20, 40, 200],
  [250, 200, 20],
];
const parse = (s: string): number[] => s.split(",").map(Number);

describe("luminance / liftLuminance", () => {
  it("orders black < blue < white", () => {
    expect(luminance([0, 0, 0])).toBe(0);
    expect(luminance([255, 255, 255])).toBeCloseTo(1);
    expect(luminance([0, 0, 255])).toBeLessThan(luminance([255, 0, 0]));
  });
  it("lifts a dark colour to the minimum and leaves bright ones alone", () => {
    const dark: Rgb = [10, 20, 160];
    const lifted = liftLuminance(dark, 0.2);
    expect(luminance(lifted)).toBeGreaterThanOrEqual(0.199);
    expect(liftLuminance([250, 220, 40], 0.2)).toEqual([250, 220, 40]);
  });
});

describe("resolveLyricScheme", () => {
  it("classic has no scheme (today's look)", () => {
    expect(resolveLyricScheme("classic", SWATCH, ALBUM)).toBeNull();
    expect(colorWord(null, "hero", 0, 0, 1)).toEqual({ rgb: null, tint: null });
  });

  it("theme uses the theme's two colours, lifted", () => {
    const s = resolveLyricScheme("theme", SWATCH, null)!;
    expect(s.heroes).toHaveLength(2);
    expect(s.cycle).toBe(false);
    expect(parse(colorWord(s, "hero", 0, 0, 5).rgb!)[1]).toBeGreaterThan(150); // #22d3ee green channel
  });

  it("album: first hero is the most vivid, second hero the runner-up", () => {
    const s = resolveLyricScheme("album", SWATCH, ALBUM)!;
    expect(s.cycle).toBe(false);
    const a = parse(colorWord(s, "hero", 3, 0, 9).rgb!);
    const b = parse(colorWord(s, "hero", 7, 1, 9).rgb!);
    expect(a).toEqual(s.heroes[0]!.map((v) => Math.round(v)));
    expect(a).toEqual([255, 70, 130]); // already bright enough: unchanged
    expect(b).not.toEqual(a);
    expect(luminance(b as unknown as Rgb)).toBeGreaterThanOrEqual(MIN_HERO_LUMINANCE - 0.01); // the deep blue was lifted
  });

  it("album falls back to the theme without artwork", () => {
    const a = resolveLyricScheme("album", SWATCH, null)!;
    const t = resolveLyricScheme("theme", SWATCH, null)!;
    expect(a).toEqual(t);
    expect(resolveLyricScheme("album-multi", SWATCH, [])).toEqual(t);
  });

  it("album-multi cycles hero words through the palette", () => {
    const s = resolveLyricScheme("album-multi", SWATCH, ALBUM)!;
    expect(s.cycle).toBe(true);
    const seen = new Set([0, 1, 2].map((i) => colorWord(s, "hero", i, 0, 0).rgb));
    expect(seen.size).toBe(3);
    expect(colorWord(s, "hero", 0, 0, 3).rgb).toBe(colorWord(s, "hero", 0, 0, 0).rgb); // seed shifts by whole cycles
  });

  it("palette-N uses the fixed bar palette and ignores the album", () => {
    for (const id of ["palette-1", "palette-2", "palette-3", "palette-4"] as const) {
      const s = resolveLyricScheme(id, SWATCH, ALBUM)!;
      expect(s.heroes).toHaveLength(BAR_PALETTES[id].length);
      expect(s.cycle).toBe(true);
    }
  });
});

describe("colorWord legibility", () => {
  it("every hero colour of every mode meets the minimum luminance", () => {
    for (const mode of ["theme", "album", "album-multi", "palette-1", "palette-2", "palette-3", "palette-4"] as const) {
      const s = resolveLyricScheme(mode, ["#1d4ed8", "#312e81"], [[10, 10, 120], [30, 0, 90]])!;
      for (const h of s.heroes) expect(luminance(h)).toBeGreaterThanOrEqual(MIN_HERO_LUMINANCE - 0.005);
    }
  });

  it("small words stay nearly white, normal words only lightly tinted, hero words get no tint", () => {
    const s = resolveLyricScheme("album-multi", SWATCH, ALBUM)!;
    const small = parse(colorWord(s, "small", 1, 0, 4).tint!);
    const normal = parse(colorWord(s, "normal", 1, 0, 4).tint!);
    expect(Math.min(...small)).toBeGreaterThan(215);
    expect(Math.min(...normal)).toBeGreaterThan(150);
    expect(Math.min(...small)).toBeGreaterThanOrEqual(Math.min(...normal));
    expect(colorWord(s, "hero", 0, 0, 4).tint).toBeNull();
    expect(colorWord(s, "normal", 0, 0, 4).rgb).toBeNull();
  });
});
