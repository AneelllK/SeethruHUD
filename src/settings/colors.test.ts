import { describe, expect, it } from "vitest";
import type { Rgb } from "../lib/artwork";
import { DEFAULT_THEME, THEMES, getTheme } from "../visualizer/themes";
import {
  COLOR_SOURCES,
  DEFAULT_COLORS,
  barModeOf,
  effectiveSource,
  fallbackTheme,
  isColorSource,
  lyricModeOf,
  migrateColors,
  resolveTheme,
  sameColors,
  sanitizeColors,
  usesAlbumArt,
} from "./colors";
import type { Colors } from "./featureTypes";

const ALBUM: Rgb[] = [
  [230, 60, 120],
  [30, 70, 210],
  [250, 210, 40],
  [20, 20, 30],
  [120, 120, 130],
];
const NEAR_BLACK: Rgb[] = [
  [5, 5, 8],
  [10, 8, 12],
  [3, 3, 3],
  [0, 0, 0],
];
const GREY: Rgb[] = [
  [128, 128, 128],
  [100, 100, 100],
];
const HEX = /^#[0-9a-f]{6}$/;
const lin = (v: number): number => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const hexLum = (h: string): number => 0.2126 * lin(parseInt(h.slice(1, 3), 16)) + 0.7152 * lin(parseInt(h.slice(3, 5), 16)) + 0.0722 * lin(parseInt(h.slice(5, 7), 16));
const colors = (c: Partial<Colors>): Colors => ({ ...DEFAULT_COLORS, ...c });

describe("effectiveSource", () => {
  it("a target's own value wins, match follows the global source", () => {
    const c = colors({ global: "forest", visual: "match", effects: "album", bars: "palette-2", lyrics: "match" });
    expect(effectiveSource(c, "visual")).toBe("forest");
    expect(effectiveSource(c, "effects")).toBe("album");
    expect(effectiveSource(c, "bars")).toBe("palette-2");
    expect(effectiveSource(c, "lyrics")).toBe("forest");
  });
  it("lyrics may be classic, everything else cannot", () => {
    expect(effectiveSource(DEFAULT_COLORS, "lyrics")).toBe("palette-2");
    expect(effectiveSource(DEFAULT_COLORS, "bars")).toBe("palette-2");
    expect(effectiveSource(colors({ lyrics: "classic" }), "lyrics")).toBe("classic");
  });
  it("usesAlbumArt is true only when some effective source is album art", () => {
    expect(usesAlbumArt(DEFAULT_COLORS)).toBe(false);
    expect(usesAlbumArt(colors({ global: "album" }))).toBe(true);
    expect(usesAlbumArt(colors({ global: "album-multi", visual: "ember", effects: "ember", bars: "ember", lyrics: "classic" }))).toBe(false);
    expect(usesAlbumArt(colors({ lyrics: "album-multi" }))).toBe(true);
  });
});

describe("sanitizeColors", () => {
  it("accepts every valid value", () => {
    for (const s of COLOR_SOURCES) {
      expect(sanitizeColors({ global: s.id, visual: s.id, effects: s.id, bars: s.id, lyrics: s.id })).toEqual({ global: s.id, visual: s.id, effects: s.id, bars: s.id, lyrics: s.id });
    }
    expect(sanitizeColors({ visual: "match", effects: "match", bars: "match", lyrics: "classic" })).toEqual({ ...DEFAULT_COLORS, lyrics: "classic" });
    expect(sanitizeColors({ lyrics: "match" }).lyrics).toBe("match");
  });
  it("rejects bad values per field, falling back to the defaults", () => {
    const bad = sanitizeColors({ global: "match", visual: "classic", effects: 7, bars: "theme", lyrics: "nope" });
    expect(bad).toEqual(DEFAULT_COLORS);
    expect(sanitizeColors({ global: "classic" }).global).toBe(DEFAULT_COLORS.global);
    expect(sanitizeColors({ bars: { x: 1 } }).bars).toBe("match");
    expect(sanitizeColors("x")).toEqual(DEFAULT_COLORS);
    expect(sanitizeColors(null)).toEqual(DEFAULT_COLORS);
    expect(sanitizeColors([])).toEqual(DEFAULT_COLORS);
    expect(sanitizeColors({ global: "__proto__", visual: "constructor" })).toEqual(DEFAULT_COLORS);
  });
  it("keeps the valid fields when others are invalid", () => {
    expect(sanitizeColors({ global: "ember", bars: "palette-9", lyrics: "album" })).toEqual({ ...DEFAULT_COLORS, global: "ember", lyrics: "album" });
  });
  it("isColorSource", () => {
    expect(isColorSource("palette-4")).toBe(true);
    expect(isColorSource("match")).toBe(false);
    expect(isColorSource("theme")).toBe(false);
    expect(isColorSource(undefined)).toBe(false);
  });
});

describe("migrateColors", () => {
  it("the old theme becomes global, visual and effects match", () => {
    expect(migrateColors({ theme: "ember" })).toEqual({ global: "ember", visual: "match", effects: "match", bars: "match", lyrics: "classic" });
  });
  it("an invalid or missing theme takes the default", () => {
    expect(migrateColors({ theme: "neon" }).global).toBe(DEFAULT_THEME);
    expect(migrateColors({}).global).toBe(DEFAULT_THEME);
  });
  it("bar colour: theme -> match, others carry over, invalid -> match", () => {
    expect(migrateColors({ barColor: "theme" }).bars).toBe("match");
    for (const v of ["album", "album-multi", "palette-1", "palette-2", "palette-3", "palette-4"]) expect(migrateColors({ barColor: v }).bars).toBe(v);
    expect(migrateColors({ barColor: "x" }).bars).toBe("match");
    expect(migrateColors({}).bars).toBe("match");
  });
  it("lyric colour: theme -> match, classic stays, others carry over, invalid -> classic", () => {
    expect(migrateColors({ lyricColor: "theme" }).lyrics).toBe("match");
    expect(migrateColors({ lyricColor: "classic" }).lyrics).toBe("classic");
    for (const v of ["album", "album-multi", "palette-1", "palette-4"]) expect(migrateColors({ lyricColor: v }).lyrics).toBe(v);
    expect(migrateColors({ lyricColor: 3 }).lyrics).toBe("classic");
    expect(migrateColors({}).lyrics).toBe("classic");
  });
  it("combines the three fields", () => {
    expect(migrateColors({ theme: "glacier", barColor: "palette-2", lyricColor: "theme" })).toEqual({
      global: "glacier",
      visual: "match",
      effects: "match",
      bars: "palette-2",
      lyrics: "match",
    });
  });
});

describe("source -> legacy modes", () => {
  it("barModeOf / lyricModeOf", () => {
    expect(barModeOf("forest")).toBe("theme");
    expect(barModeOf("album-multi")).toBe("album-multi");
    expect(barModeOf("palette-3")).toBe("palette-3");
    expect(lyricModeOf("classic")).toBe("classic");
    expect(lyricModeOf("ember")).toBe("theme");
    expect(lyricModeOf("album")).toBe("album");
  });
  it("fallbackTheme: the global theme when built-in, else the default", () => {
    expect(fallbackTheme("ember").id).toBe("ember");
    expect(fallbackTheme("album").id).toBe(DEFAULT_THEME);
    expect(fallbackTheme("palette-1").id).toBe(DEFAULT_THEME);
  });
  it("sameColors compares every field", () => {
    expect(sameColors(DEFAULT_COLORS, { ...DEFAULT_COLORS })).toBe(true);
    expect(sameColors(DEFAULT_COLORS, { ...DEFAULT_COLORS, bars: "album" })).toBe(false);
  });
});

describe("resolveTheme", () => {
  it("built-in themes return the existing Theme objects", () => {
    for (const t of THEMES) expect(resolveTheme(t.id, ALBUM)).toBe(getTheme(t.id));
  });

  it("every source yields a valid theme: hex swatch, gas in 0..1", () => {
    for (const s of COLOR_SOURCES) {
      for (const album of [ALBUM, NEAR_BLACK, GREY, [[200, 30, 30]] as Rgb[]]) {
        const t = resolveTheme(s.id, album);
        expect(t.swatch[0]).toMatch(HEX);
        expect(t.swatch[1]).toMatch(HEX);
        for (const ramp of [t.gas.deep, t.gas.mid, t.gas.hot]) {
          expect(ramp).toHaveLength(3);
          for (const v of ramp) {
            expect(Number.isFinite(v)).toBe(true);
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThanOrEqual(1);
          }
        }
      }
    }
  });

  it("enforces a minimum luminance on near-black and grey artwork", () => {
    for (const source of ["album", "album-multi"] as const) {
      for (const album of [NEAR_BLACK, GREY]) {
        const t = resolveTheme(source, album);
        const y = (c: readonly number[]): number => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
        expect(y(t.gas.mid)).toBeGreaterThanOrEqual(0.11);
        expect(y(t.gas.hot)).toBeGreaterThanOrEqual(0.29);
        expect(y(t.gas.hot)).toBeGreaterThan(y(t.gas.deep));
        expect(hexLum(t.swatch[0])).toBeGreaterThanOrEqual(0.11);
        expect(hexLum(t.swatch[1])).toBeGreaterThanOrEqual(0.29);
      }
    }
  });

  it("the deep body is darker than the mid cloud and the highlight is bright", () => {
    const y = (c: readonly number[]): number => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    for (const source of ["album", "album-multi", "palette-1", "palette-2", "palette-3", "palette-4"] as const) {
      const t = resolveTheme(source, ALBUM);
      expect(y(t.gas.deep)).toBeLessThan(y(t.gas.mid));
      expect(y(t.gas.hot)).toBeGreaterThanOrEqual(0.29);
    }
  });

  it("saturates a dull colour but keeps its hue", () => {
    const t = resolveTheme("album", [[90, 100, 120], [90, 100, 120]]);
    const [r, , b] = t.gas.mid;
    expect(b).toBeGreaterThan(r); // still blue-ish
  });

  it("album without artwork falls back to the global theme if built-in, else the default", () => {
    expect(resolveTheme("album", null, "ember")).toBe(getTheme("ember"));
    expect(resolveTheme("album-multi", [], "glacier")).toBe(getTheme("glacier"));
    expect(resolveTheme("album", null, "album")).toBe(getTheme(DEFAULT_THEME));
    expect(resolveTheme("album", null, "palette-3")).toBe(getTheme(DEFAULT_THEME));
    expect(resolveTheme("album", null)).toBe(getTheme(DEFAULT_THEME));
  });

  it("album-multi uses three distinct album colours", () => {
    const t = resolveTheme("album-multi", ALBUM);
    const hexes = [t.gas.deep, t.gas.mid, t.gas.hot].map((c) => c.map((v) => v.toFixed(2)).join());
    expect(new Set(hexes).size).toBe(3);
    expect(t.swatch[0]).not.toBe(t.swatch[1]);
  });

  it("ids: palettes are palette-n, album ids are derived from the colours and distinct per mode", () => {
    expect(resolveTheme("palette-2", null).id).toBe("palette-2");
    const a = resolveTheme("album", ALBUM);
    const m = resolveTheme("album-multi", ALBUM);
    expect(a.id).toMatch(/^album:[0-9a-f]{8}$/);
    expect(m.id).toMatch(/^album-multi:[0-9a-f]{8}$/);
    expect(resolveTheme("album", [...ALBUM.slice().reverse()]).id).not.toBe(a.id);
    const ids = COLOR_SOURCES.map((s) => resolveTheme(s.id, ALBUM).id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("same album palette array resolves to the same theme object (cached)", () => {
    expect(resolveTheme("album", ALBUM)).toBe(resolveTheme("album", ALBUM));
    expect(resolveTheme("palette-1", null)).toBe(resolveTheme("palette-1", null));
  });
});
