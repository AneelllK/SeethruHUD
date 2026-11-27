/**
 * Lyric word colours. Pure: resolves a LyricColor mode (+ theme swatch, album palette) into a scheme, and a
 * scheme into per-word CSS colours. "classic" has no scheme: the original look (white words, hero words in
 * the plan's cyan / magenta / yellow) is left untouched.
 *
 * Legibility rules: hero words are lifted to a minimum luminance so a deep album blue still reads on dark
 * windows; ordinary words only get a light tint towards the scheme and small words stay mostly white. The
 * dark outline / shadow in hud.css does the rest on bright backgrounds.
 */
import type { Rgb } from "../lib/artwork";
import type { BarColor, LyricColor } from "../settings/featureTypes";
import { paletteFor } from "./bars/palettes";
import type { WordKind } from "./kinetic";

export interface LyricScheme {
  /** Hero (accent) word colours, already lifted for legibility. */
  heroes: readonly Rgb[];
  /** True: a hero takes `heroes[(seed + wordIndex) % n]`; false: the n-th hero of the line takes `heroes[n % len]`. */
  cycle: boolean;
  /** Colours the light tints of ordinary and small words are mixed from (white-ward). */
  tints: readonly Rgb[];
  /** Share of the tint colour in normal / small words (rest is white). */
  normalMix: number;
  smallMix: number;
}

export interface WordColor {
  /** "r, g, b" for hero words (the `--rgb` custom property), else null. */
  rgb: string | null;
  /** "r, g, b" light tint for normal / small words (the `--tint` custom property), else null. */
  tint: string | null;
}

/** WCAG relative luminance of an sRGB colour (channels 0..255). */
export function luminance(c: Rgb): number {
  const f = (v: number): number => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const WHITE: Rgb = [255, 255, 255];

/** Mixes `c` towards white just far enough to reach luminance `minLum` (unchanged when it already has it). */
export function liftLuminance(c: Rgb, minLum: number): Rgb {
  if (luminance(c) >= minLum) return c;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (luminance(mix(c, WHITE, mid)) >= minLum) hi = mid;
    else lo = mid;
  }
  return mix(c, WHITE, hi);
}

/** Hero words must stay readable on dark and mid-tone backgrounds (pure red is 0.21; the dark outline covers bright ones). */
export const MIN_HERO_LUMINANCE = 0.2;

const css = (c: Rgb): string => `${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}`;
const hexRgb = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const lift = (cs: readonly Rgb[]): Rgb[] => cs.map((c) => liftLuminance(c, MIN_HERO_LUMINANCE));

/** The theme's two colours (`getTheme(id).swatch`). */
export type Swatch = readonly [string, string];

/**
 * The scheme for a mode, or null for "classic". Album modes without artwork (or while it loads) fall back to
 * the theme colours, like the bars do.
 */
export function resolveLyricScheme(mode: LyricColor, swatch: Swatch, album: readonly Rgb[] | null): LyricScheme | null {
  if (mode === "classic") return null;
  const fixed = paletteFor(mode as BarColor);
  if (fixed && fixed.length) {
    const heroes = lift(fixed);
    return { heroes, cycle: true, tints: heroes, normalMix: 0.3, smallMix: 0.1 };
  }
  if (mode === "album-multi" && album && album.length) {
    const heroes = lift(album);
    return { heroes, cycle: true, tints: heroes, normalMix: 0.3, smallMix: 0.1 };
  }
  if (mode === "album" && album && album.length) {
    // Two dominant colours: the most vivid for hero words, the runner-up tints the rest (palette is vividness-sorted).
    const heroes = lift([album[0]!, album[1] ?? album[0]!]);
    return { heroes, cycle: false, tints: [heroes[1]!], normalMix: 0.24, smallMix: 0.1 };
  }
  const heroes = lift([hexRgb(swatch[0]), hexRgb(swatch[1])]);
  return { heroes, cycle: false, tints: [heroes[1]!], normalMix: 0.24, smallMix: 0.1 };
}

/**
 * The colours of one word. `index` is its position in the line, `heroOrdinal` its rank among the line's hero
 * words (0 for the first), `seed` the line's seed (varies the cycle between lines).
 */
export function colorWord(s: LyricScheme | null, kind: WordKind, index: number, heroOrdinal: number, seed: number): WordColor {
  if (!s) return { rgb: null, tint: null };
  if (kind === "hero") {
    const i = s.cycle ? (seed + index) % s.heroes.length : heroOrdinal % s.heroes.length;
    return { rgb: css(s.heroes[i]!), tint: null };
  }
  const base = s.tints[s.cycle ? (seed + index) % s.tints.length : 0]!;
  const t = mix(WHITE, base, kind === "small" ? s.smallMix : s.normalMix);
  return { rgb: null, tint: css(t) };
}
