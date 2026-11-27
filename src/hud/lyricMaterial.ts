/**
 * Pure: which lyric material is actually drawn. The setting is what the user picked; the effective material
 * accounts for where we run. "native-glass" (a real macOS 26 NSGlassEffectView masked to the letters) needs the
 * Tauri overlay in normal mode and a system that has the class; everywhere else it shows the CSS "liquid" glass.
 */
import type { LyricMaterial } from "../settings/featureTypes";

export interface MaterialEnv {
  /** Running inside Tauri (not the browser demo). */
  inTauri: boolean;
  /** Screensaver mode (opaque black window: nothing for a native view below the webview to show through). */
  saver: boolean;
  /** Result of the native probe: true = NSGlassEffectView exists, false = it does not, null = not known yet. */
  nativeSupported: boolean | null;
}

/** The three CSS glass materials (words get their glass look from hud.css). */
export function isCssGlass(m: LyricMaterial): boolean {
  return m === "frosted" || m === "clear" || m === "liquid";
}

/** True when the native glyph glass could be used here, support aside (decides whether to probe). */
export function wantsNative(m: LyricMaterial, env: Pick<MaterialEnv, "inTauri" | "saver">): boolean {
  return m === "native-glass" && env.inTauri && !env.saver;
}

/** The material to draw: the setting, with "native-glass" replaced by "liquid" unless the native path is usable. */
export function effectiveMaterial(m: LyricMaterial, env: MaterialEnv): LyricMaterial {
  if (m !== "native-glass") return m;
  return wantsNative(m, env) && env.nativeSupported === true ? "native-glass" : "liquid";
}

/**
 * Attributes for `.hud-root`: `data-mat` carries the material, `data-glass` is present for the CSS glass materials
 * (hud.css keys the glass-text rules on it). Hollow text only applies to solid text: glass wins over hollow.
 */
export function materialAttrs(m: LyricMaterial, hollow: boolean): { "data-mat": LyricMaterial; "data-glass"?: ""; "data-hollow": boolean } {
  return { "data-mat": m, ...(isCssGlass(m) ? { "data-glass": "" as const } : null), "data-hollow": hollow && m === "solid" };
}
