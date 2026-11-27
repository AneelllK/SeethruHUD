/**
 * Fixed multi-colour bar palettes (BarColor "palette-1" .. "palette-4"). Each is rendered across the row of bars
 * like the album-multi mode: bar i takes the colour at i / (count - 1) along the stops.
 */
import type { BarColor } from "../../settings/featureTypes";
import { hexToRgb, type Rgb } from "../../lib/artwork";

export type PaletteColor = Extract<BarColor, `palette-${number}`>;

const rgbs = (hex: readonly string[]): readonly Rgb[] => hex.map(hexToRgb);

export const BAR_PALETTES: Readonly<Record<PaletteColor, readonly Rgb[]>> = {
  // Sunset: deep magenta through coral and orange to gold.
  "palette-1": rgbs(["#7b2ff7", "#c2185b", "#ff3d5a", "#ff7a3d", "#ffb02e", "#ffe066"]),
  // Ocean: indigo, deep blue, teal, aqua, seafoam.
  "palette-2": rgbs(["#3a2fb8", "#1e6bff", "#0aa6d9", "#12d8c4", "#5cf0a6", "#b8ffd9"]),
  // Neon: hot pink, violet, electric blue, cyan, acid green.
  "palette-3": rgbs(["#ff2bd6", "#a335ff", "#3d5bff", "#00d9ff", "#19ffa6", "#d4ff3a"]),
  // Rainbow: the full spectrum.
  "palette-4": rgbs(["#ff2d2d", "#ff8a00", "#ffd800", "#3ddc4a", "#00c8d7", "#2f6bff", "#b43cff"]),
};

export const isPaletteColor = (c: BarColor): c is PaletteColor => c in BAR_PALETTES;

/** The fixed palette for a palette-* colour, else null. */
export const paletteFor = (c: BarColor): readonly Rgb[] | null => (isPaletteColor(c) ? BAR_PALETTES[c] : null);

/** CSS `linear-gradient(...)` preview of a palette (for the settings swatch). */
export function paletteGradientCss(c: PaletteColor): string {
  const p = BAR_PALETTES[c];
  const stops = p.map((rgb, i) => `rgb(${rgb[0]},${rgb[1]},${rgb[2]}) ${Math.round((i / (p.length - 1)) * 100)}%`);
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}
