/**
 * The colour setting (`HudSettings.colors`): one global source plus an optional override per target, and the
 * pure resolver every layer shares. A source is a built-in theme, the current song's album art or a fixed
 * palette; `resolveTheme` turns any of them into a `Theme`, so the visualizations and effects can use album
 * art and palettes too. Built-in themes resolve to the existing Theme objects; the others are derived and tuned
 * (minimum saturation and luminance) so dark or grey artwork still shows. No DOM / three.js.
 */
import { rgbToHex, type Rgb as Rgb255 } from "../lib/artwork";
import { BAR_PALETTES, isPaletteColor } from "../hud/bars/palettes";
import { DEFAULT_THEME, getTheme, THEME_IDS, THEMES, type BuiltinTheme, type Rgb, type Theme, type ThemeId } from "../visualizer/themes";
import type { BarColor, ColorSource, Colors, ColorTarget, LyricColor } from "./featureTypes";
import { BAR_COLORS, LYRIC_COLORS } from "./featureTypes";

export type { ColorSource, Colors, ColorTarget };

export const COLOR_TARGETS: readonly ColorTarget[] = ["visual", "effects", "bars", "lyrics"];

export const COLOR_SOURCES: readonly { id: ColorSource; label: string }[] = [
  ...THEMES.map((t) => ({ id: t.id as ColorSource, label: t.label })),
  { id: "album", label: "Album art" },
  { id: "album-multi", label: "Album multi" },
  { id: "palette-1", label: "Palette 1" },
  { id: "palette-2", label: "Palette 2" },
  { id: "palette-3", label: "Palette 3" },
  { id: "palette-4", label: "Palette 4" },
];

const SOURCE_IDS: readonly string[] = COLOR_SOURCES.map((s) => s.id);

/** Fresh-install colours: Palette 2 everywhere, every target matching it. */
export const DEFAULT_COLORS: Colors = { global: "palette-2", visual: "match", effects: "match", bars: "match", lyrics: "match" };

export const isColorSource = (v: unknown): v is ColorSource => typeof v === "string" && SOURCE_IDS.includes(v);
export const isThemeSource = (s: string): s is ThemeId => (THEME_IDS as readonly string[]).includes(s);
export const isAlbumSource = (s: string): s is "album" | "album-multi" => s === "album" || s === "album-multi";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Strictly validated colours: every invalid or missing field takes the value from `base`. */
export function sanitizeColors(raw: unknown, base: Colors = DEFAULT_COLORS): Colors {
  const o = isObj(raw) ? raw : {};
  const src = (v: unknown): ColorSource | undefined => (isColorSource(v) ? v : undefined);
  const pick = <T extends string>(v: unknown, fallback: ColorSource | T, extra: readonly T[]): ColorSource | T =>
    typeof v === "string" && (extra as readonly string[]).includes(v) ? (v as T) : (src(v) ?? fallback);
  return {
    global: src(o.global) ?? base.global,
    visual: pick(o.visual, base.visual, ["match"]) as Colors["visual"],
    effects: pick(o.effects, base.effects, ["match"]) as Colors["effects"],
    bars: pick(o.bars, base.bars, ["match"]) as Colors["bars"],
    lyrics: pick(o.lyrics, base.lyrics, ["match", "classic"]) as Colors["lyrics"],
  };
}

/**
 * One-time upgrade from the three separate colour fields: `global` is the old theme; "theme" in the bar and
 * lyric colours meant "follow the theme", which is now "match". Missing / invalid old values take the defaults.
 */
/** Pre-`colors` stores keep their old look: missing theme -> the old default theme, missing lyric colour -> classic. */
export function migrateColors(old: { theme?: unknown; barColor?: unknown; lyricColor?: unknown }): Colors {
  const barIds: readonly string[] = BAR_COLORS.map((c) => c.id);
  const lyricIds: readonly string[] = LYRIC_COLORS.map((c) => c.id);
  const bar = old.barColor;
  const lyric = old.lyricColor;
  return {
    global: typeof old.theme === "string" && isThemeSource(old.theme) ? old.theme : DEFAULT_THEME,
    visual: "match",
    effects: "match",
    bars: typeof bar === "string" && barIds.includes(bar) && bar !== "theme" ? (bar as ColorSource) : "match",
    lyrics:
      lyric === "theme" ? "match" : typeof lyric === "string" && lyricIds.includes(lyric) ? (lyric as Colors["lyrics"]) : "classic",
  };
}

export const sameColors = (a: Colors, b: Colors): boolean =>
  a.global === b.global && a.visual === b.visual && a.effects === b.effects && a.bars === b.bars && a.lyrics === b.lyrics;

/** A target's own value, or the global source when it is "match" (lyrics may be "classic"). */
export function effectiveSource(colors: Colors, target: "lyrics"): ColorSource | "classic";
export function effectiveSource(colors: Colors, target: Exclude<ColorTarget, "lyrics">): ColorSource;
export function effectiveSource(colors: Colors, target: ColorTarget): ColorSource | "classic";
export function effectiveSource(colors: Colors, target: ColorTarget): ColorSource | "classic" {
  const v = colors[target];
  return v === "match" ? colors.global : v;
}

/** Whether any target currently reads the song's album art (what enables the album palette fetch). */
export const usesAlbumArt = (colors: Colors): boolean => COLOR_TARGETS.some((t) => isAlbumSource(effectiveSource(colors, t)));

/** The built-in theme that stands in for an album source without artwork: the global theme if it is one, else the default. */
export const fallbackTheme = (global: ColorSource): BuiltinTheme => getTheme(isThemeSource(global) ? global : DEFAULT_THEME);

/** The bar colour mode of a source ("theme" = the swatch gradient of the theme the bars are given). */
export const barModeOf = (s: ColorSource): BarColor => (isThemeSource(s) ? "theme" : s);

/** The lyric colour mode of a source or "classic". */
export const lyricModeOf = (s: ColorSource | "classic"): LyricColor => (s === "classic" ? "classic" : isThemeSource(s) ? "theme" : s);

// ---- derived themes ---------------------------------------------------------------------------------------------

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const lin = (v: number): number => {
  const x = v / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
/** WCAG relative luminance of an sRGB colour (channels 0..255). */
const lum = (c: Rgb255): number => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);

function toHsl(c: Rgb255): [number, number, number] {
  const r = c[0] / 255;
  const g = c[1] / 255;
  const b = c[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return [h, d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1)), l];
}

function fromHsl(h: number, s: number, l: number): Rgb255 {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

/** Mixes `c` towards white just far enough to reach luminance `y`. */
function liftTo(c: Rgb255, y: number): Rgb255 {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i++) {
    const t = (lo + hi) / 2;
    const m: Rgb255 = [c[0] + (255 - c[0]) * t, c[1] + (255 - c[1]) * t, c[2] + (255 - c[2]) * t];
    if (lum(m) >= y) hi = t;
    else lo = t;
  }
  return [c[0] + (255 - c[0]) * hi, c[1] + (255 - c[1]) * hi, c[2] + (255 - c[2]) * hi];
}

/** Colours below this HSL saturation are greys: they keep their (lack of) hue, only the luminance is enforced. */
const GREY_S = 0.06;
interface Tone {
  sMin: number;
  lMin: number;
  lMax: number;
  /** Minimum linear luminance (artwork that is nearly black still has to show). */
  yMin: number;
  /** Darkening factor applied to the lightness first. */
  lScale?: number;
}
/** Nebula gas ramp roles: dark body, mid cloud, hot highlight (the built-in themes sit in these ranges). */
const DEEP: Tone = { sMin: 0.55, lMin: 0.14, lMax: 0.3, yMin: 0.01, lScale: 0.45 };
const MID: Tone = { sMin: 0.45, lMin: 0.42, lMax: 0.6, yMin: 0.12 };
const HOT: Tone = { sMin: 0.4, lMin: 0.62, lMax: 0.78, yMin: 0.3 };

function tone(c: Rgb255, t: Tone): Rgb255 {
  const [h, s0, l0] = toHsl(c);
  const s = s0 >= GREY_S ? Math.min(1, Math.max(s0, t.sMin)) : s0;
  const out = fromHsl(h, s, clamp(l0 * (t.lScale ?? 1), t.lMin, t.lMax));
  return lum(out) < t.yMin ? liftTo(out, t.yMin) : out;
}

const toGas = (c: Rgb255): Rgb => [clamp(lin(c[0]), 0, 1), clamp(lin(c[1]), 0, 1), clamp(lin(c[2]), 0, 1)];

function derive(id: string, label: string, deepSrc: Rgb255, midSrc: Rgb255, hotSrc: Rgb255, swA: Rgb255, swB: Rgb255): Theme {
  return {
    id,
    label,
    swatch: [rgbToHex(tone(swA, MID)), rgbToHex(tone(swB, HOT))],
    gas: { deep: toGas(tone(deepSrc, DEEP)), mid: toGas(tone(midSrc, MID)), hot: toGas(tone(hotSrc, HOT)) },
  };
}

/** FNV-1a over the rounded colours: a short stable id suffix. */
function hashColors(cs: readonly Rgb255[]): string {
  let h = 0x811c9dc5;
  for (const c of cs) {
    for (let i = 0; i < 3; i++) {
      h ^= Math.max(0, Math.min(255, Math.round(c[i]!)));
      h = Math.imul(h, 0x01000193);
    }
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

const dist2 = (a: Rgb255, b: Rgb255): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
/** Colours closer than this (RGB distance) count as the same colour when picking the three for "album-multi". */
const DISTINCT = 60;

/** Up to three distinct colours of the (vividness-sorted) album palette, repeating the last when there are fewer. */
function distinctThree(album: readonly Rgb255[]): [Rgb255, Rgb255, Rgb255] {
  const out: Rgb255[] = [album[0]!];
  for (const c of album) {
    if (out.length === 3) break;
    if (out.every((o) => dist2(o, c) >= DISTINCT * DISTINCT)) out.push(c);
  }
  for (const c of album) {
    if (out.length === 3) break;
    if (!out.includes(c)) out.push(c);
  }
  while (out.length < 3) out.push(out[out.length - 1]!);
  return out as [Rgb255, Rgb255, Rgb255];
}

function albumTheme(album: readonly Rgb255[]): Theme {
  const main = album[0]!;
  // The accent: the brightest of the next colours (the hot highlight), else the main colour again.
  let accent = main;
  let best = -1;
  for (const c of album.slice(1, 4)) {
    const y = lum(c);
    if (y > best) {
      best = y;
      accent = c;
    }
  }
  return derive(`album:${hashColors(album)}`, "Album art", main, main, accent, main, accent);
}

function albumMultiTheme(album: readonly Rgb255[]): Theme {
  const [dark, mid, bright] = distinctThree(album).sort((a, b) => lum(a) - lum(b)) as [Rgb255, Rgb255, Rgb255];
  return derive(`album-multi:${hashColors(album)}`, "Album multi", dark, mid, bright, dark, bright);
}

const paletteThemes = new Map<string, Theme>();
function paletteTheme(id: Extract<ColorSource, `palette-${number}`>): Theme {
  let t = paletteThemes.get(id);
  if (!t) {
    const p = BAR_PALETTES[id];
    const first = p[0]!;
    const last = p[p.length - 1]!;
    t = derive(id, `Palette ${id.slice(-1)}`, first, p[Math.floor((p.length - 1) / 2)]!, last, first, last);
    paletteThemes.set(id, t);
  }
  return t;
}

// One derivation per album palette array (the HUD resolves several targets from the same one).
const albumCache = new WeakMap<readonly Rgb255[], Theme>();
const albumMultiCache = new WeakMap<readonly Rgb255[], Theme>();

/**
 * The Theme for a colour source. Built-in themes return the existing (identity-stable) object; palettes and
 * album art are derived. An album source without artwork (null / empty: none yet, or the song has none) falls
 * back to `fallback` when that is a built-in theme, else the default theme.
 */
export function resolveTheme(source: ColorSource, album: readonly Rgb255[] | null, fallback: ColorSource = DEFAULT_THEME): Theme {
  if (isThemeSource(source)) return getTheme(source);
  if (isAlbumSource(source)) {
    if (!album || album.length === 0) return fallbackTheme(fallback);
    const cache = source === "album" ? albumCache : albumMultiCache;
    let t = cache.get(album);
    if (!t) {
      t = source === "album" ? albumTheme(album) : albumMultiTheme(album);
      cache.set(album, t);
    }
    return t;
  }
  return isPaletteColor(source) ? paletteTheme(source) : fallbackTheme(fallback);
}
