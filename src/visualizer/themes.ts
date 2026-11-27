/** Curated two-tone colour themes shared by the nebula (gas + stars) and the spectrum bars. No DOM / three.js. */
export type ThemeId = "aurora" | "ember" | "orchid" | "glacier" | "forest";
export type Rgb = readonly [number, number, number];

export interface Theme {
  /** A built-in `ThemeId`, or a derived id (`album:<hash>`, `palette-n`, see settings/colors.ts): layers detect a change by it. */
  id: string;
  label: string;
  /** Two display colours (sRGB hex): base/primary and accent. Swatches and the bars gradient. */
  swatch: readonly [string, string];
  /** Nebula gas ramp, linear 0..1: dark body, mid cloud, hot highlight. */
  gas: { deep: Rgb; mid: Rgb; hot: Rgb };
}

/** One of the five curated themes (its id is a `ThemeId`). */
export interface BuiltinTheme extends Theme {
  id: ThemeId;
}

export const THEMES: readonly BuiltinTheme[] = [
  { id: "aurora", label: "Aurora", swatch: ["#22d3ee", "#2dd4a8"], gas: { deep: [0.01, 0.2, 0.36], mid: [0.02, 0.5, 0.64], hot: [0.1, 0.78, 0.56] } },
  { id: "ember", label: "Ember", swatch: ["#e11d48", "#fbbf24"], gas: { deep: [0.3, 0.02, 0.07], mid: [0.72, 0.07, 0.12], hot: [0.95, 0.5, 0.06] } },
  { id: "orchid", label: "Orchid", swatch: ["#8b5cf6", "#ec4899"], gas: { deep: [0.12, 0.03, 0.44], mid: [0.36, 0.08, 0.8], hot: [0.82, 0.08, 0.5] } },
  { id: "glacier", label: "Glacier", swatch: ["#7dd3fc", "#e2e8f0"], gas: { deep: [0.03, 0.16, 0.44], mid: [0.18, 0.5, 0.82], hot: [0.62, 0.78, 0.92] } },
  { id: "forest", label: "Forest", swatch: ["#10b981", "#d9f04a"], gas: { deep: [0.01, 0.22, 0.14], mid: [0.04, 0.6, 0.34], hot: [0.62, 0.78, 0.1] } },
];

export const THEME_IDS: readonly ThemeId[] = THEMES.map((t) => t.id);
/** Closest to the original violet / magenta look. */
export const DEFAULT_THEME: ThemeId = "orchid";

export const getTheme = (id: ThemeId): BuiltinTheme => THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME)!;

/** Mixes two `#rrggbb` colours into a CSS rgb() string (t = 0 gives a). Not for per-frame use. */
export function mixHex(a: string, b: string, t: number): string {
  const ch = (h: string, o: number): number => parseInt(h.slice(1 + o * 2, 3 + o * 2), 16);
  const m = (o: number): number => Math.round(ch(a, o) + (ch(b, o) - ch(a, o)) * t);
  return `rgb(${m(0)},${m(1)},${m(2)})`;
}
