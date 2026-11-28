import { useCallback, useEffect, useState } from "react";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { inTauri } from "../lib/tauri";
import { DEFAULT_THEME, THEME_IDS, type ThemeId } from "../visualizer/themes";
import { normalizeRegion, sameRegion, type LyricsRegion } from "../hud/region";
import { DEFAULT_COLORS, migrateColors, sameColors, sanitizeColors } from "./colors";
import {
  BAR_COLORS,
  BAR_RESPONSES,
  BAR_SIDES,
  EFFECTS,
  LYRIC_COLORS,
  LYRIC_MATERIALS,
  MAX_BAR_SIDES,
  MAX_PLUGIN_PARAMS,
  MAX_PLUGINS,
  PLUGIN_ID_RE,
  PLUGIN_PARAM_ID_RE,
  pluginIdOf,
  VISUALS,
  type BarColor,
  type BarResponse,
  type BarSide,
  type Colors,
  type Effect,
  type LyricColor,
  type LyricMaterial,
  type LyricsLookup,
  type TitleCorner,
  type Visual,
} from "./featureTypes";

export type { BarColor, BarResponse, BarSide, Effect, LyricColor, LyricMaterial, TitleCorner, Visual };

const BAR_COLOR_IDS: readonly BarColor[] = BAR_COLORS.map((c) => c.id);
const LYRIC_COLOR_IDS: readonly LyricColor[] = LYRIC_COLORS.map((c) => c.id);
const LYRIC_MATERIAL_IDS: readonly LyricMaterial[] = LYRIC_MATERIALS.map((m) => m.id);
const TITLE_CORNER_IDS: readonly TitleCorner[] = ["top-left", "top-right", "bottom-left", "bottom-right"];

/** Maps any old 9-grid title position (or a corner) to a corner; null when it is not a title position at all. */
export function toTitleCorner(v: unknown): TitleCorner | null {
  if (typeof v !== "string") return null;
  const [r, c] = v.split("-");
  if (!["top", "middle", "bottom"].includes(r ?? "") || !["left", "center", "right"].includes(c ?? "")) return null;
  return `${r === "top" ? "top" : "bottom"}-${c === "right" ? "right" : "left"}` as TitleCorner;
}

export interface FontOption {
  id: string;
  label: string;
  stack: string;
}

// Only fonts that ship with macOS; each stack degrades to the system UI font.
const FALLBACK = '-apple-system, "SF Pro Display", "Helvetica Neue", sans-serif';
export const HUD_FONTS: readonly FontOption[] = [
  { id: "system", label: "System (SF Pro)", stack: FALLBACK },
  { id: "rounded", label: "Rounded", stack: `ui-rounded, "SF Pro Rounded", ${FALLBACK}` },
  { id: "serif", label: "Serif (New York)", stack: `ui-serif, "New York", Georgia, serif` },
  { id: "mono", label: "Mono", stack: `ui-monospace, "SF Mono", Menlo, monospace` },
  { id: "avenir", label: "Avenir Next", stack: `"Avenir Next", Avenir, ${FALLBACK}` },
  { id: "futura", label: "Futura", stack: `Futura, "Futura Medium", ${FALLBACK}` },
  { id: "condensed", label: "Helvetica Condensed", stack: `"Helvetica Neue Condensed Bold", "HelveticaNeue-CondensedBold", "Arial Narrow", ${FALLBACK}` },
  { id: "didot", label: "Didot", stack: `Didot, "Bodoni 72", Georgia, serif` },
  { id: "impact", label: "Impact", stack: `Impact, "Arial Narrow Bold", ${FALLBACK}` },
  { id: "marker", label: "Marker Felt", stack: `"Marker Felt", "Comic Sans MS", ${FALLBACK}` },
];

export const fontStack = (id: string): string => (HUD_FONTS.find((f) => f.id === id) ?? HUD_FONTS[0]!).stack;

/** Names match the `settings-changed` payload fields. */
export interface HudSettings {
  // --- lyrics
  /** False hides the lyric lines (visuals and title card remain). */
  lyricsVisible: boolean;
  hudOpacity: number;
  hudFontScale: number;
  hudFont: string;
  hudHollow: boolean;
  /** Which part of the screen the kinetic lyrics use. */
  lyricsRegion: LyricsRegion;
  /** Normal-mode song title card corner. */
  titlePosition: TitleCorner;
  /** Which players' songs are looked up online (LRCLIB). */
  lyricsLookup: LyricsLookup;
  /** Seconds each lyric line is shown before its timestamp (negative: after), so words are readable as they are sung. */
  lyricsLeadSec: number;
  /** Legacy (pre `colors`): only read by the one-time migration. */
  lyricColor: LyricColor;
  /** How the words are drawn: solid text or one of the glass materials (see featureTypes.ts). */
  lyricMaterial: LyricMaterial;
  /** Glass strength (fill, rim and highlight intensity), glass materials only. */
  lyricGlassStrength: number;

  // --- visualization (one at a time)
  visual: Visual;
  /** Last non-off visual, restored by the toggle / shortcut. */
  visualLast: Exclude<Visual, "off">;
  visualOpacity: number;
  /** Nebula only: 0 = uniform over the screen, 1 = only near the four edges. */
  nebulaEdgeFocus: number;
  /** Shader plugin param values, by plugin id then param id. A missing value means the manifest default. */
  pluginParams: PluginParams;
  /** Legacy (pre `colors`): only read by the one-time migration. */
  theme: ThemeId;
  /** Normalise input level so quiet sources still fill the range. */
  autoGain: boolean;
  /** Multiplier applied after auto-gain. */
  sensitivity: number;
  /** How strongly the visualization follows the music (audio/reactivity.ts): 1 = as in 1.0.3, lower calms, higher livens. */
  visualReactivity: number;

  // --- effects
  effect: Effect;
  /** Last non-off effect, restored by the toggle / shortcut. */
  effectLast: Exclude<Effect, "off">;
  effectOpacity: number;
  /** Particle density / size multiplier. */
  effectIntensity: number;
  /** How strongly the effect follows the music (audio/reactivity.ts): 1 = as in 1.0.3. */
  effectsReactivity: number;

  // --- bars
  /** Edges the bars grow from; empty = off. At most MAX_BAR_SIDES. */
  barSides: BarSide[];
  /** Last non-empty selection, restored by the toggle / shortcut. */
  barSidesLast: BarSide[];
  /** How far the bars reach into the screen from their edge (fraction of that screen dimension). */
  barDepth: number;
  /** Fraction of the edge length the bars cover, centred. */
  barSpan: number;
  barResponse: BarResponse;
  /** Peak-hold caps. */
  barPeaks: boolean;
  /** Legacy (pre `colors`): only read by the one-time migration. */
  barColor: BarColor;
  barsOpacity: number;

  // --- colours
  /** Where the visualization, effects, bars and lyrics get their colours (see src/settings/colors.ts). */
  colors: Colors;

  // --- screensaver
  saverTitleCorner: TitleCorner;
  /** Show the title on every song change, hide it after `saverTitleHideAfter` seconds. */
  saverTitleAutoHide: boolean;
  saverTitleHideAfter: number;
}

export type PluginParams = Record<string, Record<string, number>>;

export const RANGES = {
  hudOpacity: [0.05, 1],
  hudFontScale: [0.3, 1.5],
  // Small on purpose: enough to suit a song or Bluetooth headphones, never enough to show the wrong line.
  lyricsLeadSec: [-0.3, 0.6],
  visualOpacity: [0.05, 1],
  nebulaEdgeFocus: [0, 1],
  sensitivity: [0.25, 4],
  effectOpacity: [0.05, 1],
  effectIntensity: [0.5, 3],
  visualReactivity: [0, 2],
  effectsReactivity: [0, 2],
  barsOpacity: [0.05, 1],
  barDepth: [0.05, 0.5],
  barSpan: [0.3, 1],
  lyricGlassStrength: [0, 1],
  saverTitleHideAfter: [3, 30],
} as const;

/** Fresh-install lyrics region: 2x2 grid, top row. */
const FIRST_RUN_REGION: LyricsRegion = { grid: "2x2", cells: [0, 1] };

/** Fresh-install settings. Existing stores keep their values; missing keys take these. */
export const DEFAULTS: HudSettings = {
  lyricsVisible: true,
  hudOpacity: 0.5,
  hudFontScale: 0.4,
  hudFont: "condensed",
  hudHollow: false,
  lyricsRegion: FIRST_RUN_REGION,
  titlePosition: "bottom-left",
  lyricsLookup: "all",
  lyricsLeadSec: 0.2,
  lyricColor: "classic",
  lyricMaterial: "solid",
  lyricGlassStrength: 0.6,

  visual: "off",
  visualLast: "nebula",
  visualOpacity: 0.6,
  nebulaEdgeFocus: 0.25,
  pluginParams: {},
  theme: DEFAULT_THEME,
  autoGain: true,
  sensitivity: 1,

  effect: "fireflies",
  effectLast: "fireflies",
  effectOpacity: 0.6,
  effectIntensity: 2,
  visualReactivity: 1,
  effectsReactivity: 1,

  barSides: ["bottom"],
  barSidesLast: ["bottom"],
  barDepth: 0.2,
  barSpan: 1,
  barResponse: "spectrum",
  barPeaks: true,
  barColor: "theme",
  barsOpacity: 0.2,

  colors: DEFAULT_COLORS,

  saverTitleCorner: "bottom-left",
  saverTitleAutoHide: true,
  saverTitleHideAfter: 8,
};

const KEY = "audiovisualizer.hud.settings";
// Legacy keys (plain numbers) written by earlier versions.
const LEGACY_FONT = "audiovisualizer.hud.fontScale";
const LEGACY_OPACITY = "audiovisualizer.hud.opacity";

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isVisual = (v: unknown): v is Exclude<Visual, "off"> => VISUALS.some((x) => x.id === v) || pluginIdOf(v) !== null;
const isEffect = (v: unknown): v is Exclude<Effect, "off"> => EFFECTS.some((x) => x.id === v);

/** A valid, de-duplicated side list capped at MAX_BAR_SIDES (extra entries are dropped); null if not an array. */
function cleanSides(v: unknown): BarSide[] | null {
  if (!Array.isArray(v)) return null;
  const out: BarSide[] = [];
  for (const x of v) if ((BAR_SIDES as readonly unknown[]).includes(x) && !out.includes(x as BarSide)) out.push(x as BarSide);
  return out.slice(0, MAX_BAR_SIDES);
}

/**
 * Valid stored plugin params: plugin ids and param ids per the contract rules, finite numbers only, at most
 * MAX_PLUGINS plugins and MAX_PLUGIN_PARAMS params each (extra entries dropped); null if not an object.
 * Values are not range-checked here (the manifest is not known); readers clamp to the manifest range.
 */
export function cleanPluginParams(v: unknown): PluginParams | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: PluginParams = {};
  let plugins = 0;
  for (const [id, raw] of Object.entries(v as Record<string, unknown>)) {
    if (plugins >= MAX_PLUGINS) break;
    if (!PLUGIN_ID_RE.test(id) || !raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const params: Record<string, number> = {};
    let n = 0;
    for (const [pid, val] of Object.entries(raw as Record<string, unknown>)) {
      if (n >= MAX_PLUGIN_PARAMS) break;
      if (!PLUGIN_PARAM_ID_RE.test(pid) || !isNum(val)) continue;
      params[pid] = val;
      n++;
    }
    out[id] = params;
    plugins++;
  }
  return out;
}

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/**
 * The value of one plugin param: the stored number clamped to [min, max], else the manifest default.
 * Uses own properties only, so ids such as "constructor" never read Object.prototype.
 */
export function readPluginParam(
  params: PluginParams,
  pluginId: string,
  p: { id: string; min: number; max: number; default: number },
): number {
  const forPlugin = own(params, pluginId) ? params[pluginId] : undefined;
  const v = forPlugin && own(forPlugin, p.id) ? forPlugin[p.id] : undefined;
  return isNum(v) ? Math.min(p.max, Math.max(p.min, v)) : p.default;
}

/** `pluginParams` with one value set, built on `params` (pass the freshly loaded settings' map). */
export function withPluginParam(params: PluginParams, pluginId: string, paramId: string, value: number): PluginParams {
  const prev = own(params, pluginId) ? params[pluginId] : undefined;
  return { ...params, [pluginId]: { ...prev, [paramId]: value } };
}

/** Validates an untrusted partial object (storage or event payload). */
export function sanitize(raw: unknown): Partial<HudSettings> {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Partial<HudSettings> = {};
  // lyrics
  if (typeof o.lyricsVisible === "boolean") out.lyricsVisible = o.lyricsVisible;
  if (isNum(o.hudOpacity)) out.hudOpacity = clamp(o.hudOpacity, RANGES.hudOpacity);
  if (isNum(o.hudFontScale)) out.hudFontScale = clamp(o.hudFontScale, RANGES.hudFontScale);
  if (typeof o.hudFont === "string" && HUD_FONTS.some((f) => f.id === o.hudFont)) out.hudFont = o.hudFont;
  if (typeof o.hudHollow === "boolean") out.hudHollow = o.hudHollow;
  const region = normalizeRegion(o.lyricsRegion);
  if (region) out.lyricsRegion = region;
  const title = toTitleCorner(o.titlePosition);
  if (title) out.titlePosition = title;
  if (o.lyricsLookup === "all" || o.lyricsLookup === "music-apps") out.lyricsLookup = o.lyricsLookup;
  if (isNum(o.lyricsLeadSec)) out.lyricsLeadSec = clamp(o.lyricsLeadSec, RANGES.lyricsLeadSec);
  if (typeof o.lyricColor === "string" && (LYRIC_COLOR_IDS as readonly string[]).includes(o.lyricColor)) out.lyricColor = o.lyricColor as LyricColor;
  // Migration: the old "glass panel" boolean becomes the liquid material (an explicit material wins).
  if (typeof o.lyricMaterial === "string" && (LYRIC_MATERIAL_IDS as readonly string[]).includes(o.lyricMaterial)) out.lyricMaterial = o.lyricMaterial as LyricMaterial;
  else if (o.lyricGlass === true) out.lyricMaterial = "liquid";
  if (isNum(o.lyricGlassStrength)) out.lyricGlassStrength = clamp(o.lyricGlassStrength, RANGES.lyricGlassStrength);
  // visualization
  if (o.visual === "off" || isVisual(o.visual)) out.visual = o.visual as Visual;
  if (isVisual(o.visualLast)) out.visualLast = o.visualLast;
  if (isNum(o.visualOpacity)) out.visualOpacity = clamp(o.visualOpacity, RANGES.visualOpacity);
  if (isNum(o.nebulaEdgeFocus)) out.nebulaEdgeFocus = clamp(o.nebulaEdgeFocus, RANGES.nebulaEdgeFocus);
  const pluginParams = cleanPluginParams(o.pluginParams);
  if (pluginParams) out.pluginParams = pluginParams;
  if (typeof o.theme === "string" && (THEME_IDS as readonly string[]).includes(o.theme)) out.theme = o.theme as ThemeId;
  if (typeof o.autoGain === "boolean") out.autoGain = o.autoGain;
  if (isNum(o.sensitivity)) out.sensitivity = clamp(o.sensitivity, RANGES.sensitivity);
  // effects
  if (o.effect === "off" || isEffect(o.effect)) out.effect = o.effect as Effect;
  if (isEffect(o.effectLast)) out.effectLast = o.effectLast;
  if (isNum(o.effectOpacity)) out.effectOpacity = clamp(o.effectOpacity, RANGES.effectOpacity);
  if (isNum(o.effectIntensity)) out.effectIntensity = clamp(o.effectIntensity, RANGES.effectIntensity);
  if (isNum(o.visualReactivity)) out.visualReactivity = clamp(o.visualReactivity, RANGES.visualReactivity);
  if (isNum(o.effectsReactivity)) out.effectsReactivity = clamp(o.effectsReactivity, RANGES.effectsReactivity);
  // bars
  const sides = cleanSides(o.barSides);
  if (sides) out.barSides = sides;
  const last = cleanSides(o.barSidesLast);
  if (last?.length) out.barSidesLast = last;
  if (isNum(o.barDepth)) out.barDepth = clamp(o.barDepth, RANGES.barDepth);
  if (isNum(o.barSpan)) out.barSpan = clamp(o.barSpan, RANGES.barSpan);
  if (typeof o.barResponse === "string" && BAR_RESPONSES.some((r) => r.id === o.barResponse)) out.barResponse = o.barResponse as BarResponse;
  if (typeof o.barPeaks === "boolean") out.barPeaks = o.barPeaks;
  if (typeof o.barColor === "string" && (BAR_COLOR_IDS as readonly string[]).includes(o.barColor)) out.barColor = o.barColor as BarColor;
  if (isNum(o.barsOpacity)) out.barsOpacity = clamp(o.barsOpacity, RANGES.barsOpacity);
  // colours
  if (o.colors && typeof o.colors === "object" && !Array.isArray(o.colors)) out.colors = sanitizeColors(o.colors);
  // screensaver
  if (typeof o.saverTitleCorner === "string" && (TITLE_CORNER_IDS as readonly string[]).includes(o.saverTitleCorner))
    out.saverTitleCorner = o.saverTitleCorner as TitleCorner;
  if (typeof o.saverTitleAutoHide === "boolean") out.saverTitleAutoHide = o.saverTitleAutoHide;
  if (isNum(o.saverTitleHideAfter)) out.saverTitleHideAfter = clamp(o.saverTitleHideAfter, RANGES.saverTitleHideAfter);
  return out;
}

/**
 * One-time upgrade of a stored object written by an earlier version. Old fields are read only when the
 * matching new field is absent, so an already-migrated store is never touched again:
 * - `nebula` / `journey` / `weather` -> `visual` (journey warp|unicorn, else weather aurora, else nebula on -> nebula, else off)
 *   and `effect` (weather snow|rain|fireflies); the opacity of whichever old layer became the visual / effect carries over.
 * - `bars` / `barsLast` (bottom|top|sides) -> `barSides` / `barSidesLast` (sides = left + right).
 * - `theme` / `barColor` / `lyricColor` -> `colors` (global = the old theme; "theme" bar / lyric colours become "match").
 * - the 9-grid `titlePosition` was the screensaver title position -> `saverTitleCorner` (nearest corner);
 *   the normal-mode card keeps its default corner.
 */
export function migrateLegacy(raw: unknown): Record<string, unknown> {
  const o = { ...((raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>) };
  const has = (k: string): boolean => o[k] !== undefined;

  if (!has("visual") && (has("nebula") || has("journey") || has("weather"))) {
    const nebulaOn = o.nebula !== false;
    let v: Visual;
    let opacity: unknown;
    if (o.journey === "warp" || o.journey === "unicorn") {
      // The rainbow unicorn visualization was removed: it becomes the nebula.
      v = o.journey === "warp" ? "warp" : "nebula";
      opacity = o.journeyOpacity;
    } else if (o.weather === "aurora") {
      v = "aurora";
      opacity = o.weatherOpacity;
    } else if (nebulaOn) {
      v = "nebula";
      opacity = o.nebulaOpacity;
    } else {
      v = "off";
      opacity = o.nebulaOpacity;
    }
    o.visual = v;
    if (v !== "off") o.visualLast = v;
    if (!has("visualOpacity") && isNum(opacity)) o.visualOpacity = opacity;
  }
  if (!has("effect") && has("weather")) {
    const w = o.weather;
    if (w === "snow" || w === "rain" || w === "fireflies") {
      o.effect = w;
      o.effectLast = w;
    } else {
      o.effect = "off";
    }
    if (!has("effectOpacity") && isNum(o.weatherOpacity)) o.effectOpacity = o.weatherOpacity;
    // Migrated stores take intensity 1.5 (the default when effects were introduced).
    if (!has("effectIntensity")) o.effectIntensity = 1.5;
  }
  if (!has("barSides") && has("bars")) {
    const sidesOf = (p: unknown): BarSide[] =>
      p === "bottom" ? ["bottom"] : p === "top" ? ["top"] : p === "sides" ? ["left", "right"] : [];
    const now = sidesOf(o.bars);
    const last = sidesOf(o.barsLast);
    o.barSides = now;
    if (now.length) o.barSidesLast = now;
    else if (last.length) o.barSidesLast = last;
  }
  if (!o.colors || typeof o.colors !== "object" || Array.isArray(o.colors)) {
    // Nothing to carry over on a fresh store: the defaults are the same.
    if (has("theme") || has("barColor") || has("lyricColor")) o.colors = migrateColors(o);
  }
  if (!has("saverTitleCorner") && has("titlePosition")) {
    const c = toTitleCorner(o.titlePosition);
    if (c) o.saverTitleCorner = c;
    delete o.titlePosition;
  }
  return o;
}

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Shallow two-level comparison of plugin param maps (key order ignored). */
function samePluginParams(a: PluginParams, b: PluginParams): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((id) => {
    if (!own(b, id)) return false;
    const x = a[id]!;
    const y = b[id]!;
    const kx = Object.keys(x);
    return kx.length === Object.keys(y).length && kx.every((k) => x[k] === y[k]);
  });
}

function sameSettings(a: HudSettings, b: HudSettings): boolean {
  return (Object.keys(a) as (keyof HudSettings)[]).every((k) => {
    const x = a[k];
    const y = b[k];
    if (k === "lyricsRegion") return sameRegion(a.lyricsRegion, b.lyricsRegion);
    if (k === "pluginParams") return samePluginParams(a.pluginParams, b.pluginParams);
    if (k === "colors") return sameColors(a.colors, b.colors);
    if (Array.isArray(x) && Array.isArray(y)) return sameList(x, y);
    return x === y;
  });
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function load(): HudSettings {
  let stored: unknown = null;
  try {
    stored = JSON.parse(read(KEY) ?? "null");
  } catch {
    /* corrupt */
  }
  if (!stored) {
    const f = read(LEGACY_FONT);
    const o = read(LEGACY_OPACITY);
    stored = { hudFontScale: f === null ? undefined : Number(f), hudOpacity: o === null ? undefined : Number(o) };
  }
  return { ...DEFAULTS, ...sanitize(migrateLegacy(stored)) };
}

function save(s: HudSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable */
  }
}

/** Merges a (sanitised) patch onto the freshly read settings; keeps each `*Last` in step with its live value. */
export function applyPatch(prev: HudSettings, patch: Partial<HudSettings>): HudSettings {
  const next = { ...prev, ...patch };
  if (patch.visual && patch.visual !== "off") next.visualLast = patch.visual;
  if (patch.effect && patch.effect !== "off") next.effectLast = patch.effect;
  if (patch.barSides?.length) next.barSidesLast = patch.barSides;
  return next;
}

/**
 * The next bar-side selection when the user clicks `side`: deselects it if selected, otherwise adds it,
 * dropping the oldest selected side when that would exceed MAX_BAR_SIDES.
 */
export function toggleBarSide(sides: readonly BarSide[], side: BarSide): BarSide[] {
  if (sides.includes(side)) return sides.filter((s) => s !== side);
  return [...sides, side].slice(-MAX_BAR_SIDES);
}

/** Current persisted settings (the source of truth shared by every window). */
export const loadSettings = (): HudSettings => load();

/**
 * Live HUD settings. localStorage is the source of truth: every edit is merged
 * onto the freshly read stored value (never onto this window's possibly stale
 * copy), persisted and broadcast on `settings-changed`. Windows re-read storage
 * when they become visible / focused or another window writes it, because a
 * hidden settings window is suspended and can miss events.
 */
export function useHudSettings(): { settings: HudSettings; update: (patch: Partial<HudSettings>) => void } {
  const [settings, setSettings] = useState<HudSettings>(load);

  const adopt = useCallback((next: HudSettings) => {
    setSettings((prev) => (sameSettings(next, prev) ? prev : next));
  }, []);

  const apply = useCallback(
    (patch: Partial<HudSettings>) => {
      const prev = load();
      const next = applyPatch(prev, patch);
      if (!sameSettings(next, prev)) save(next);
      adopt(next);
    },
    [adopt],
  );

  const update = useCallback(
    (patch: Partial<HudSettings>) => {
      const clean = sanitize(patch);
      apply(clean);
      if (inTauri) void emit("settings-changed", clean).catch(() => {});
    },
    [apply],
  );

  // Resync from storage: on show / focus (missed events while suspended) and on writes by other windows.
  useEffect(() => {
    const resync = (): void => adopt(load());
    const onVis = (): void => {
      if (document.visibilityState === "visible") resync();
    };
    const onStorage = (e: StorageEvent): void => {
      if (e.key === KEY || e.key === null) resync();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", resync);
    window.addEventListener("storage", onStorage);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", resync);
      window.removeEventListener("storage", onStorage);
    };
  }, [adopt]);

  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    let settle = 0;
    void listen<unknown>("settings-changed", ({ payload }) => {
      const clean = sanitize(payload);
      if (!Object.keys(clean).length) return;
      // The sender already persisted; merge onto storage so we never resurrect stale fields.
      adopt({ ...load(), ...clean });
      // Events can arrive late and out of order relative to a newer write by this or another
      // window (rapid toggles); the merge above would then show an older value than storage holds.
      // Storage is the truth, so settle on it once the burst is over.
      window.clearTimeout(settle);
      settle = window.setTimeout(() => adopt(load()), 150);
    }).then((fn) => (disposed ? fn() : (unlisten = fn)));
    return () => {
      disposed = true;
      window.clearTimeout(settle);
      unlisten?.();
    };
  }, [adopt]);

  return { settings, update };
}
