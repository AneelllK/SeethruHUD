/**
 * Settings contract for the reorganised HUD (Mode > Lyrics / Visualization /
 * Effects / Bars / Screensaver). Shared by the settings store, the panel and the
 * layers so they can be built independently. Values are persisted in
 * localStorage (`audiovisualizer.hud.settings`) via hudSettings.ts.
 */

import type { ThemeId } from "../visualizer/themes";

/** One full-screen visualization at a time; all share the colour theme. */
/** "warp" is the star-trail visualization (id kept for saved settings). */
export type BuiltinVisual = "nebula" | "warp" | "aurora";
/** A shader plugin is chosen as `plugin:<id>` (id rule: PLUGIN_ID_RE, docs/plugins/CONTRACT.md). */
export type PluginVisual = `plugin:${string}`;
export type Visual = "off" | BuiltinVisual | PluginVisual;
export const VISUALS: { id: BuiltinVisual; label: string }[] = [
  { id: "nebula", label: "Nebula" },
  { id: "warp", label: "Star trail" },
  { id: "aurora", label: "Aurora" },
];

/** Shader plugin id (manifest `id`, equals the folder name). */
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
/** Shader plugin param id (manifest `params[].id`). */
export const PLUGIN_PARAM_ID_RE = /^[a-zA-Z][a-zA-Z0-9]{0,23}$/;
export const PLUGIN_VISUAL_PREFIX = "plugin:";
/** Caps for the stored per-plugin params (contract: 64 plugins, 8 params each). */
export const MAX_PLUGINS = 64;
export const MAX_PLUGIN_PARAMS = 8;

/** The plugin id of a `plugin:<id>` visual, or null for built-ins / malformed values. */
export function pluginIdOf(v: unknown): string | null {
  if (typeof v !== "string" || !v.startsWith(PLUGIN_VISUAL_PREFIX)) return null;
  const id = v.slice(PLUGIN_VISUAL_PREFIX.length);
  return PLUGIN_ID_RE.test(id) ? id : null;
}

/** Overlay particle effect, drawn on top of the visualization. */
export type Effect = "off" | "snow" | "rain" | "fireflies";
export const EFFECTS: { id: Exclude<Effect, "off">; label: string }[] = [
  { id: "snow", label: "Snow" },
  { id: "rain", label: "Rain" },
  { id: "fireflies", label: "Fireflies" },
];

export type BarSide = "left" | "right" | "top" | "bottom";
export const BAR_SIDES: BarSide[] = ["bottom", "top", "left", "right"];
/** At most this many sides at once. */
export const MAX_BAR_SIDES = 2;

/**
 * How band energy becomes bar heights:
 * - spectrum: raw log-spaced spectrum (empty treble area when there is no treble)
 * - balanced: each region auto-levelled so bass, mids and treble all move
 * - weighted: every bar keeps a resting height and rises with a bass > mids > treble weighting
 * - wave: smoothed, mirrored spectrum curve that flows across the edge
 * - mirror: centre-out mirrored bars
 */
export type BarResponse = "spectrum" | "balanced" | "weighted" | "wave" | "mirror";
export const BAR_RESPONSES: { id: BarResponse; label: string }[] = [
  { id: "balanced", label: "Balanced" },
  { id: "weighted", label: "Always alive (bass-weighted)" },
  { id: "spectrum", label: "Raw spectrum" },
  { id: "wave", label: "Wave" },
  { id: "mirror", label: "Mirror (centre-out)" },
];

/**
 * Bar colours: mirror the visualization theme, pick from the current song's album
 * art (one gradient, or multi-colour across the bars), or one of four fixed
 * multi-colour palettes (defined in src/hud/bars/palettes.ts).
 */
export type BarColor = "theme" | "album" | "album-multi" | "palette-1" | "palette-2" | "palette-3" | "palette-4";

/**
 * Which players' songs are looked up on LRCLIB: every player (default), or only music apps (Apple Music, Spotify,
 * Amazon Music), so browser tab and video titles are never sent.
 */
export type LyricsLookup = "all" | "music-apps";

export const LYRICS_LOOKUPS: { id: LyricsLookup; label: string }[] = [
  { id: "all", label: "All players" },
  { id: "music-apps", label: "Music apps only" },
];

/** Song-title card corner (both normal and screensaver mode). */
export type TitleCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export const BAR_COLORS: { id: BarColor; label: string }[] = [
  { id: "theme", label: "Mirror theme colours" },
  { id: "album", label: "Album art" },
  { id: "album-multi", label: "Album art (multi-colour)" },
  { id: "palette-1", label: "Palette 1 · Sunset" },
  { id: "palette-2", label: "Palette 2 · Ocean" },
  { id: "palette-3", label: "Palette 3 · Neon" },
  { id: "palette-4", label: "Palette 4 · Rainbow" },
];

export const TITLE_CORNERS: { id: TitleCorner; label: string }[] = [
  { id: "bottom-left", label: "Bottom left" },
  { id: "bottom-right", label: "Bottom right" },
  { id: "top-left", label: "Top left" },
  { id: "top-right", label: "Top right" },
];

/**
 * Lyric word colours: "classic" is the original look (white words, hero words in cyan / magenta / yellow);
 * the others mirror the visualization theme, the current song's album art (two dominant colours, or cycling
 * through the whole palette) or one of the four fixed bar palettes. Resolved in src/hud/lyricColors.ts.
 */
export type LyricColor = "classic" | "theme" | "album" | "album-multi" | "palette-1" | "palette-2" | "palette-3" | "palette-4";

export const LYRIC_COLORS: { id: LyricColor; label: string }[] = [
  { id: "classic", label: "Classic (white + accents)" },
  { id: "theme", label: "Mirror theme colours" },
  { id: "album", label: "Album art" },
  { id: "album-multi", label: "Album art (multi-colour)" },
  { id: "palette-1", label: "Palette 1 · Sunset" },
  { id: "palette-2", label: "Palette 2 · Ocean" },
  { id: "palette-3", label: "Palette 3 · Neon" },
  { id: "palette-4", label: "Palette 4 · Rainbow" },
];

/**
 * How the lyric words are drawn. "solid" is the classic text. The glass materials make the WORDS themselves look like
 * glass (no panel behind the line): "frosted", "clear" and "liquid" are CSS (src/hud/hud.css), "native-glass" fills the
 * letters with a real macOS 26 NSGlassEffectView masked to the glyphs (experimental, normal overlay mode only; every
 * other situation shows "liquid" instead).
 */
export type LyricMaterial = "solid" | "frosted" | "clear" | "liquid" | "native-glass";

export const LYRIC_MATERIALS: { id: LyricMaterial; label: string }[] = [
  { id: "solid", label: "Solid" },
  { id: "frosted", label: "Frosted glass" },
  { id: "clear", label: "Clear glass" },
  { id: "liquid", label: "Liquid glass" },
  { id: "native-glass", label: "Liquid glass (native, experimental \u2014 macOS 26)" },
];

/**
 * Where colours come from: one of the five themes, the current song's album art (two dominant colours, or three
 * across the ramp) or one of the four fixed palettes (src/hud/bars/palettes.ts). Resolved in src/settings/colors.ts.
 */
export type ColorSource = ThemeId | "album" | "album-multi" | "palette-1" | "palette-2" | "palette-3" | "palette-4";

/** The parts of the HUD that are coloured. */
export type ColorTarget = "visual" | "effects" | "bars" | "lyrics";

/**
 * The colour setting: `global` colours everything whose own value is "match". Lyrics may also be "classic"
 * (white words with cyan / magenta / yellow accents, the original look).
 */
export interface Colors {
  global: ColorSource;
  visual: ColorSource | "match";
  effects: ColorSource | "match";
  bars: ColorSource | "match";
  lyrics: ColorSource | "match" | "classic";
}

/** The lead as a short readout: "+0.20 s" (early), "−0.10 s" (late), "0 s". */
export const leadLabel = (s: number): string => {
  const r = Math.round(s * 100) / 100;
  return r === 0 ? "0 s" : `${r > 0 ? "+" : "−"}${Math.abs(r).toFixed(2)} s`;
};
