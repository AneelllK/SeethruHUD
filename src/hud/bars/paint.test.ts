import { describe, expect, it } from "vitest";
import { isMultiColor, resolveBarColors, usesAlbum } from "./paint";
import { BAR_PALETTES, isPaletteColor, paletteFor } from "./palettes";
import { readBarColor } from "./config";
import { BAR_COLORS } from "../../settings/featureTypes";
import type { Rgb } from "../../lib/artwork";

const swatch = ["#8b5cf6", "#ec4899"] as const;
const pal: Rgb[] = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
];

describe("resolveBarColors", () => {
  it("theme: every bar uses the swatch", () => {
    const c = resolveBarColors(swatch, "theme", pal, 8);
    expect(new Set(c.a)).toEqual(new Set([swatch[0]]));
    expect(new Set(c.b)).toEqual(new Set([swatch[1]]));
  });
  it("album / album-multi fall back to the theme without a palette", () => {
    expect(resolveBarColors(swatch, "album", null, 4).a[0]).toBe(swatch[0]);
    expect(resolveBarColors(swatch, "album-multi", [], 4).b[3]).toBe(swatch[1]);
  });
  it("album: gradient from the two dominant colours", () => {
    const c = resolveBarColors(swatch, "album", pal, 5);
    expect(new Set(c.a)).toEqual(new Set(["#ff0000"]));
    expect(new Set(c.b)).toEqual(new Set(["#00ff00"]));
  });
  it("album with a single colour still gives a gradient (lightened tip)", () => {
    const c = resolveBarColors(swatch, "album", [[200, 0, 0]], 3);
    expect(c.a[0]).toBe("#c80000");
    expect(c.b[0]).not.toBe(c.a[0]);
  });
  it("album-multi: bars run across the palette", () => {
    const c = resolveBarColors(swatch, "album-multi", pal, 5);
    expect(c.a[0]).toBe("#ff0000");
    expect(c.a[2]).toBe("#00ff00");
    expect(c.a[4]).toBe("#0000ff");
    expect(c.a[1]).not.toBe(c.a[0]);
    expect(c.a).toHaveLength(5);
  });
});

describe("fixed palettes", () => {
  const fixed = BAR_COLORS.filter((c) => isPaletteColor(c.id)).map((c) => c.id);
  it("every palette-* option has a 5-7 stop palette", () => {
    expect(fixed).toHaveLength(4);
    for (const id of fixed) {
      const p = paletteFor(id)!;
      expect(p.length).toBeGreaterThanOrEqual(5);
      expect(p.length).toBeLessThanOrEqual(7);
      expect(BAR_PALETTES[id as keyof typeof BAR_PALETTES]).toBe(p);
    }
    expect(paletteFor("theme")).toBeNull();
    expect(paletteFor("album-multi")).toBeNull();
  });
  it("palette-N: bars run across the palette regardless of the album palette", () => {
    for (const id of fixed) {
      const p = paletteFor(id)!;
      const c = resolveBarColors(swatch, id, null, 9);
      expect(c.a).toHaveLength(9);
      expect(c.a[0]).toBe(resolveBarColors(swatch, id, pal, 9).a[0]);
      expect(new Set(c.a).size).toBeGreaterThan(p.length - 1);
      expect(c.a[0]).not.toBe(c.a[8]);
    }
  });
  it("rainbow starts red and ends violet", () => {
    const c = resolveBarColors(swatch, "palette-4", null, 7);
    expect(c.a[0]).toBe("#ff2d2d");
    expect(c.a[6]).toBe("#b43cff");
  });
  it("isMultiColor / usesAlbum", () => {
    expect(isMultiColor("palette-1", null)).toBe(true);
    expect(isMultiColor("album-multi", null)).toBe(false);
    expect(isMultiColor("album-multi", pal)).toBe(true);
    expect(isMultiColor("theme", pal)).toBe(false);
    expect(usesAlbum("album")).toBe(true);
    expect(usesAlbum("palette-2")).toBe(false);
  });
  it("config accepts every BarColor and falls back to theme", () => {
    for (const c of BAR_COLORS) expect(readBarColor(c.id)).toBe(c.id);
    expect(readBarColor("palette-9")).toBe("theme");
    expect(readBarColor(3)).toBe("theme");
  });
});

