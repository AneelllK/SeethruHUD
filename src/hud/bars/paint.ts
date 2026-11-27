/**
 * Colours for the bars: per-bar gradient endpoints (pure, tested) and the gradient atlases the renderer
 * blits from (DOM). A bar is a gradient from a dark base to a lightened tip, mapped over the full reach.
 */
import type { BarColor } from "../../settings/featureTypes";
import { lerpRgb, rgbToHex, samplePalette, hexToRgb, type Rgb } from "../../lib/artwork";
import { mixHex } from "../../visualizer/themes";
import { paletteFor } from "./palettes";

export const TEX = 256; // gradient length (px)

export interface BarColors {
  /** `#rrggbb` per bar: the body colour (the gradient base is a darkened copy). */
  a: string[];
  /** `#rrggbb` per bar: the tip colour (lightened a touch). */
  b: string[];
}

const lighten = (hex: string, t: number): string => rgbToHex(lerpRgb(hexToRgb(hex), [255, 255, 255], t));

/**
 * theme: every bar uses the theme swatch. album: every bar uses the two most vivid album colours.
 * album-multi: bar i takes its colour from the album palette across the row. Falls back to the theme when
 * there is no palette. palette-1..4: bar i takes its colour from the fixed palette (palettes.ts) across the row.
 */
export function resolveBarColors(
  swatch: readonly [string, string],
  mode: BarColor,
  palette: readonly Rgb[] | null,
  count: number,
): BarColors {
  const a: string[] = new Array(count);
  const b: string[] = new Array(count);
  const fixed = paletteFor(mode);
  if (fixed) palette = fixed;
  if (mode === "theme" || !palette || palette.length === 0) {
    a.fill(swatch[0]);
    b.fill(swatch[1]);
  } else if (mode === "album") {
    const c0 = rgbToHex(palette[0]!);
    const c1 = palette.length > 1 ? rgbToHex(palette[1]!) : lighten(c0, 0.25);
    a.fill(c0);
    b.fill(c1);
  } else {
    for (let i = 0; i < count; i++) {
      const c = rgbToHex(samplePalette(palette, count > 1 ? i / (count - 1) : 0));
      a[i] = c;
      b[i] = c;
    }
  }
  return { a, b };
}

/** Whether each bar gets its own colour (album-multi with a palette, or any fixed palette). */
export const isMultiColor = (mode: BarColor, albumPalette: readonly Rgb[] | null): boolean =>
  paletteFor(mode) !== null || (mode === "album-multi" && !!albumPalette && albumPalette.length > 0);

/** Whether the colour mode reads the current song's album art. */
export const usesAlbum = (mode: BarColor): boolean => mode === "album" || mode === "album-multi";

/** Same stops as the old single-colour strips, so the default look is unchanged. */
export function addStops(g: CanvasGradient, from: number, to: number, a: string, b: string): void {
  g.addColorStop(from, mixHex(a, "#000000", 0.5));
  g.addColorStop(from + (to - from) * 0.6, mixHex(a, b, 0.55));
  g.addColorStop(to, mixHex(b, "#ffffff", 0.25));
}

export interface Paint {
  /** Column i (vertical) / row i (horizontal) holds bar i's gradient, base at the named edge. */
  bottom: HTMLCanvasElement;
  top: HTMLCanvasElement;
  left: HTMLCanvasElement;
  right: HTMLCanvasElement;
  /** Peak-cap colour per bar. */
  cap: string[];
  /** Per-bar gradient endpoints (the wave uses them for its fill). */
  colors: BarColors;
  /** Each bar has its own colour (album-multi). */
  multi: boolean;
}

function makeAtlas(colors: BarColors, count: number, horizontal: boolean, baseAtStart: boolean): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = horizontal ? TEX : count;
  c.height = horizontal ? count : TEX;
  const g = c.getContext("2d");
  if (!g) return c;
  const [from, to] = baseAtStart ? [0, 1] : [1, 0];
  for (let i = 0; i < count; i++) {
    const grad = horizontal ? g.createLinearGradient(0, 0, TEX, 0) : g.createLinearGradient(0, 0, 0, TEX);
    addStops(grad, from, to, colors.a[i]!, colors.b[i]!);
    g.fillStyle = grad;
    if (horizontal) g.fillRect(0, i, TEX, 1);
    else g.fillRect(i, 0, 1, TEX);
  }
  return c;
}

export function buildPaint(colors: BarColors, count: number, multi: boolean): Paint {
  return {
    // Vertical bars (top/bottom rows): the atlas is `count` columns of TEX rows.
    bottom: makeAtlas(colors, count, false, false), // base at the bottom row
    top: makeAtlas(colors, count, false, true),
    // Horizontal bars (left/right rows): TEX columns of `count` rows.
    left: makeAtlas(colors, count, true, true),
    right: makeAtlas(colors, count, true, false),
    cap: colors.b.map((c) => mixHex(c, "#ffffff", 0.6)),
    colors,
    multi,
  };
}
