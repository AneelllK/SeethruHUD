import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { sanitizeExclusions, type Rect } from "../hud/exclusionClip";
import type { GlassRect } from "../hud/glass";

/** False when the UI is opened in a plain browser (e.g. `pnpm dev` alone). */
export const inTauri = isTauri();

export interface TelemetryLine {
  source: string;
  bass: number;
  mids: number;
  treble: number;
  rmsDb: number;
  peakDb: number;
  dominantHz: number;
  fps: number;
}

/** Prints one ASCII band readout in the `tauri dev` terminal. */
export function logTelemetry(telemetry: TelemetryLine): void {
  if (!inTauri) return;
  void invoke("log_telemetry", { telemetry }).catch(() => {});
}

/** Debug builds only: writes `.debug/<name>.png` in the project. */
export function saveSnapshot(name: string, canvas: HTMLCanvasElement): void {
  if (!inTauri) return;
  const pngBase64 = canvas.toDataURL("image/png").split(",")[1] ?? "";
  void invoke("save_snapshot", { name, pngBase64 }).catch((err) => console.warn("snapshot:", err));
}

/**
 * Which app window this webview is: "main" (settings) or "hud". In a plain browser, `?view=hud` selects one for previewing.
 */
export const windowLabel: string = inTauri
  ? getCurrentWindow().label
  : (new URLSearchParams(location.search).get("view") ?? "main");

/** Prints a line in the `tauri dev` terminal, prefixed with this window's label. Debug builds only. */
export function debugLog(message: string): void {
  if (!import.meta.env.DEV) return;
  if (!inTauri) return console.debug(`[hud] ${message}`);
  void invoke("log_line", { message }).catch(() => {});
}

window.addEventListener("error", (e) => debugLog(`JS error: ${e.message} (${e.filename}:${e.lineno})`));
window.addEventListener("unhandledrejection", (e) => debugLog(`Unhandled rejection: ${String(e.reason)}`));
// A blocked resource is reported in any Tauri build (Rust prints it only in debug builds), so a too-tight
// CSP in tauri.conf.json shows up when testing a bundled debug app, not only under `tauri dev`.
window.addEventListener("securitypolicyviolation", (e) => {
  if (!inTauri) return;
  const message = `CSP blocked ${e.effectiveDirective}: ${e.blockedURI || "(inline)"}`;
  void invoke("log_line", { message }).catch(() => {});
});

// ---- HUD mode & shortcut (Rust contract) -------------------------------------
export type HudMode = "off" | "lyrics" | "screensaver";
export const HUD_MODES: readonly HudMode[] = ["off", "lyrics", "screensaver"];
/** Validates a mode; the retired "ambient" maps to "lyrics". */
export const toHudMode = (v: unknown): HudMode | null =>
  v === "ambient" ? "lyrics" : typeof v === "string" && (HUD_MODES as readonly string[]).includes(v) ? (v as HudMode) : null;
export const MODE_CHANGED_EVENT = "mode-changed";
export const OPEN_SETTINGS_EVENT = "open-settings";

/** Browser-preview stand-in for the Rust mode state (`?view=hud&mode=screensaver`). */
const localModeTarget = new EventTarget();
let localMode: HudMode = toHudMode(new URLSearchParams(location.search).get("mode")) ?? "lyrics";

export async function currentMode(): Promise<HudMode> {
  if (!inTauri) return localMode;
  return toHudMode(await invoke<string>("current_mode")) ?? "off";
}

export async function setMode(mode: HudMode): Promise<HudMode> {
  debugLog(`set_mode -> ${mode}`);
  if (!inTauri) {
    localMode = mode;
    localModeTarget.dispatchEvent(new CustomEvent("mode", { detail: mode }));
    return mode;
  }
  return toHudMode(await invoke<string>("set_mode", { mode })) ?? mode;
}

/** Subscribes to mode changes (Tauri event, or the local stand-in in a browser). */
export function onModeChanged(cb: (mode: HudMode) => void): () => void {
  if (!inTauri) {
    const h = (e: Event): void => cb((e as CustomEvent<HudMode>).detail);
    localModeTarget.addEventListener("mode", h);
    return () => localModeTarget.removeEventListener("mode", h);
  }
  let disposed = false;
  let un: (() => void) | undefined;
  void listen<{ mode: string }>(MODE_CHANGED_EVENT, ({ payload }) => {
    const m = toHudMode(payload?.mode);
    if (m) cb(m);
  }).then((fn) => (disposed ? fn() : (un = fn)));
  return () => {
    disposed = true;
    un?.();
  };
}

/** Screensaver on, or off back to the mode it was entered from. */
export async function toggleScreensaver(): Promise<HudMode> {
  if (!inTauri) return setMode(localMode === "screensaver" ? "lyrics" : "screensaver");
  return toHudMode(await invoke<string>("toggle_screensaver")) ?? "lyrics";
}

/** A feature (lyrics / bars / visualization / effects) to switch on because its shortcut opened the overlay; null otherwise. */
export async function takePendingFeature(): Promise<ToggleFeature | null> {
  if (!inTauri) return null;
  try {
    const f = await invoke<string | null>("take_pending_feature");
    return isToggleFeature(f) ? f : null;
  } catch {
    return null;
  }
}

/** Whether the screensaver HUD covers the Dock and menu bar. Fails soft (true) if the command is missing. */
export async function getCoverDock(): Promise<boolean> {
  if (!inTauri) return true;
  try {
    return Boolean(await invoke<boolean>("get_cover_dock"));
  } catch {
    return true;
  }
}

export async function setCoverDock(enabled: boolean): Promise<boolean> {
  if (!inTauri) return enabled;
  try {
    return Boolean(await invoke<boolean>("set_cover_dock", { enabled }));
  } catch (e) {
    debugLog(`set_cover_dock failed: ${String(e)}`);
    return enabled;
  }
}

/** Shortcut action ids (Rust `mode::ACTIONS`). "nebula" is the Visualization shortcut (id kept so saved state.json keeps working). */
export type ShortcutAction = "hud" | "saver" | "lyrics" | "bars" | "nebula" | "effects";
export interface ShortcutBinding {
  enabled: boolean;
  accelerator: string;
}
export type Shortcuts = Record<ShortcutAction, ShortcutBinding>;

export const DEFAULT_SHORTCUTS: Shortcuts = {
  hud: { enabled: false, accelerator: "Ctrl+Alt+Cmd+L" },
  saver: { enabled: false, accelerator: "Ctrl+Alt+Cmd+S" },
  lyrics: { enabled: false, accelerator: "Ctrl+Alt+Cmd+Y" },
  bars: { enabled: false, accelerator: "Ctrl+Alt+Cmd+B" },
  nebula: { enabled: false, accelerator: "Ctrl+Alt+Cmd+N" },
  effects: { enabled: false, accelerator: "Ctrl+Alt+Cmd+E" },
};

/** Rejects if the command is missing; callers fall back to disabled defaults. */
export function getShortcuts(): Promise<Shortcuts> {
  if (!inTauri) return Promise.resolve(DEFAULT_SHORTCUTS);
  return invoke<Shortcuts>("get_shortcuts");
}

/** Rejects with an error string when the combo cannot be parsed, is taken, or cannot be registered. */
export function setShortcut(action: ShortcutAction, binding: ShortcutBinding): Promise<ShortcutBinding> {
  if (!inTauri) return Promise.resolve(binding);
  return invoke<ShortcutBinding>("set_shortcut", { action, ...binding });
}

/** Feature toggles a shortcut can fire: lyrics, bars, "nebula" = the Visualization toggle, effects. */
export type ToggleFeature = "lyrics" | "bars" | "nebula" | "effects";
const isToggleFeature = (f: unknown): f is ToggleFeature => f === "lyrics" || f === "bars" || f === "nebula" || f === "effects";
export const TOGGLE_FEATURE_EVENT = "toggle-feature";

/** Subscribes to the global-shortcut feature toggles emitted by Rust. */
export function onToggleFeature(cb: (feature: ToggleFeature) => void): () => void {
  if (!inTauri) return () => {};
  let disposed = false;
  let un: (() => void) | undefined;
  void listen<{ feature?: string }>(TOGGLE_FEATURE_EVENT, ({ payload }) => {
    const f = payload?.feature;
    if (isToggleFeature(f)) cb(f);
  }).then((fn) => (disposed ? fn() : (un = fn)));
  return () => {
    disposed = true;
    un?.();
  };
}

// ---- Display (which monitor the HUD covers) ------------------------------------
/** One connected monitor, as reported by the Rust `list_displays` command. */
export interface DisplayInfo {
  /** Stable-ish id (`name|x,y|WxH`); pass it to `setDisplay`. */
  id: string;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
  scale: number;
  is_primary: boolean;
  /** The monitor explicitly chosen (false for all when "Primary display" is chosen or the choice is disconnected). */
  is_selected: boolean;
}

/** Browser-preview stand-in: a single fake primary display. */
const FAKE_DISPLAY: DisplayInfo = {
  id: "Demo display|0,0|1920x1080",
  name: "Demo display",
  width: 1920,
  height: 1080,
  x: 0,
  y: 0,
  scale: 1,
  is_primary: true,
  is_selected: false,
};
let localDisplay: string | null = null;

export async function listDisplays(): Promise<DisplayInfo[]> {
  if (!inTauri) return [{ ...FAKE_DISPLAY, is_selected: localDisplay === FAKE_DISPLAY.id }];
  try {
    return await invoke<DisplayInfo[]>("list_displays");
  } catch (e) {
    debugLog(`list_displays failed: ${String(e)}`);
    return [];
  }
}

/** The saved choice (null = primary display), kept even while that monitor is disconnected. */
export async function getDisplay(): Promise<string | null> {
  if (!inTauri) return localDisplay;
  try {
    return (await invoke<string | null>("get_display")) ?? null;
  } catch {
    return null;
  }
}

/** Pins the HUD to a monitor id, or null for the primary display; an open HUD moves live. Returns the fresh list. */
export async function setDisplay(id: string | null): Promise<DisplayInfo[]> {
  if (!inTauri) {
    localDisplay = id;
    return listDisplays();
  }
  try {
    return await invoke<DisplayInfo[]>("set_display", { id });
  } catch (e) {
    debugLog(`set_display failed: ${String(e)}`);
    return listDisplays();
  }
}

// ---- Native glyph glass, EXPERIMENTAL (Rust: glass.rs) -----------------------------------
/** True when this system has NSGlassEffectView (macOS 26+); false elsewhere and outside Tauri. */
export async function lyricGlassSupported(): Promise<boolean> {
  if (!inTauri) return false;
  try {
    return await invoke<boolean>("lyric_glass_supported");
  } catch {
    return false;
  }
}

/**
 * Shows / updates the native glass inside the letters: `png` is the word mask (white on transparent, device-pixel
 * resolution) covering `rect` (CSS px, top-left origin, relative to the HUD window); `strength` is 0..1.
 * Both null hides it. The PNG travels as the raw request body (no base64), the rect in a header.
 */
export async function setLyricGlassMask(rect: GlassRect | null, png: Uint8Array | null, strength: number): Promise<void> {
  if (!inTauri) return;
  try {
    const headers: Record<string, string> = { "x-glass-strength": String(strength) };
    if (rect && png) headers["x-glass-rect"] = `${rect.x},${rect.y},${rect.w},${rect.h}`;
    await invoke("set_lyric_glass_mask", png ?? new Uint8Array(0), { headers });
  } catch (e) {
    debugLog(`set_lyric_glass_mask failed: ${String(e)}`);
  }
}

// ---- Guided tour, native side (Rust: tour.rs) ------------------------------------------------
export const TOUR_START_EVENT = "tour-start";
export const TOUR_DEMO_EVENT = "tour-demo";
/** Payload of `tour-demo` (sent to the HUD): switch to the built-in demo song (`on`) or back; `track` names it, null = default. */
export interface TourDemo {
  on: boolean;
  track: string | null;
}

/** Browser-preview stand-ins: `window.dispatchEvent(new Event("av-tour-start"))` starts the tour in a plain browser. */
const BROWSER_TOUR_START = "av-tour-start";
const BROWSER_TOUR_DEMO = "av-tour-demo";

/** Shows / hides the blurred full-screen backdrop behind the Settings window (fades ~250 ms). No-op in a browser. */
export async function tourBackdrop(show: boolean): Promise<void> {
  if (!inTauri) return;
  try {
    await invoke("tour_backdrop", { show });
  } catch (e) {
    debugLog(`tour_backdrop failed: ${String(e)}`);
  }
}

/** Centres and raises the Settings window on its display. No-op in a browser. */
export async function tourCenterSettings(): Promise<void> {
  if (!inTauri) return;
  try {
    await invoke("tour_center_settings");
  } catch (e) {
    debugLog(`tour_center_settings failed: ${String(e)}`);
  }
}

/** Tells the HUD to switch to the demo song (`on`) or back; opens the HUD if the overlay was off. No-op in a browser. */
/** Opens System Settings at a privacy page (macOS asks for a permission only once; later changes happen there). */
export async function openPrivacySettings(pane: "audio" | "automation" | "microphone"): Promise<void> {
  if (!inTauri) return;
  await invoke("open_privacy_settings", { pane }).catch((e) => debugLog(`open_privacy_settings failed: ${String(e)}`));
}

/** Players the tour can start for the user (Apple Music is always there; Spotify only when installed). */
export async function tourPlayers(): Promise<{ music: boolean; spotify: boolean }> {
  if (!inTauri) return { music: false, spotify: false };
  try {
    return await invoke<{ music: boolean; spotify: boolean }>("tour_players");
  } catch {
    return { music: false, spotify: false };
  }
}

/**
 * Starts music the user asked for from the tour card: "music" shuffles their Apple Music library, "spotify"
 * resumes Spotify. Resolves to an error message, or null when the player accepted.
 */
export async function tourPlay(player: "music" | "spotify"): Promise<string | null> {
  if (!inTauri) return "Only available in the app.";
  try {
    await invoke("tour_play", { player });
    return null;
  } catch (e) {
    return String(e);
  }
}

export async function tourDemo(on: boolean, track: string | null = null): Promise<void> {
  if (!inTauri) return;
  try {
    await invoke("tour_demo", { on, track });
  } catch (e) {
    debugLog(`tour_demo failed: ${String(e)}`);
  }
}

/** Whether the tour was already shown. Existing installs count as seen; a browser preview counts as seen. */
export async function getTourSeen(): Promise<boolean> {
  if (!inTauri) return true;
  try {
    return Boolean(await invoke<boolean>("get_tour_seen"));
  } catch {
    return true; // fail soft: never show the tour unasked
  }
}

export async function setTourSeen(seen: boolean): Promise<void> {
  if (!inTauri) return;
  try {
    await invoke("set_tour_seen", { seen });
  } catch (e) {
    debugLog(`set_tour_seen failed: ${String(e)}`);
  }
}

function onTourEvent<T>(tauriEvent: string, browserEvent: string, cb: (payload: T) => void): () => void {
  if (!inTauri) {
    const h = (e: Event): void => cb((e as CustomEvent<T>).detail);
    window.addEventListener(browserEvent, h);
    return () => window.removeEventListener(browserEvent, h);
  }
  let disposed = false;
  let un: (() => void) | undefined;
  void listen<T>(tauriEvent, ({ payload }) => cb(payload)).then((fn) => (disposed ? fn() : (un = fn)));
  return () => {
    disposed = true;
    un?.();
  };
}

/** Settings window: the tray item "Take the tour" was clicked. */
export function onTourStart(cb: () => void): () => void {
  return onTourEvent<unknown>(TOUR_START_EVENT, BROWSER_TOUR_START, () => cb());
}

/** HUD window: switch to / from the demo song (see `TourDemo`). */
export function onTourDemo(cb: (demo: TourDemo) => void): () => void {
  return onTourEvent<{ on?: unknown; track?: unknown }>(TOUR_DEMO_EVENT, BROWSER_TOUR_DEMO, (p) =>
    cb({ on: p?.on === true, track: typeof p?.track === "string" ? p.track : null }),
  );
}

/** Over-other-apps settings (Rust `app_filter`): full-screen visibility and the apps the overlay is not drawn over. */
export type SkipMode = "cutout" | "hide_all";

export interface AppFilter {
  fullscreen_apps: boolean;
  skip_apps: string[];
  /** cutout: the overlay is cut out behind the skipped apps' windows; hide_all: hidden while one is in front. */
  skip_mode: SkipMode;
  /** The overlay is cut out behind this app's own Settings window (default on). */
  cut_out_settings: boolean;
}

/** Cut the overlay out behind the Settings window, or draw over it. Returns the stored value. */
export async function setCutOutSettings(enabled: boolean): Promise<boolean> {
  if (!inTauri) return enabled;
  try {
    return (await invoke<boolean>("set_cut_out_settings", { enabled })) !== false;
  } catch (e) {
    debugLog(`set_cut_out_settings failed: ${String(e)}`);
    return !enabled;
  }
}

/** Anything but "hide_all" (missing, unknown, wrong type) is the default, "cutout". */
export function parseSkipMode(v: unknown): SkipMode {
  return v === "hide_all" ? "hide_all" : "cutout";
}

export interface RunningApp {
  bundle_id: string;
  name: string;
}

const DEFAULT_APP_FILTER: AppFilter = { fullscreen_apps: true, skip_apps: [], cut_out_settings: true, skip_mode: "cutout" };

/** Fails soft (defaults) if the command is missing or this is a browser preview. */
export async function getAppFilter(): Promise<AppFilter> {
  if (!inTauri) return { ...DEFAULT_APP_FILTER, skip_apps: [] };
  try {
    const f = await invoke<Partial<AppFilter>>("get_app_filter");
    return {
      fullscreen_apps: f?.fullscreen_apps !== false,
      skip_apps: Array.isArray(f?.skip_apps) ? f.skip_apps.map(String) : [],
      skip_mode: parseSkipMode(f?.skip_mode),
      cut_out_settings: f?.cut_out_settings !== false,
    };
  } catch (e) {
    debugLog(`get_app_filter failed: ${String(e)}`);
    return { ...DEFAULT_APP_FILTER, skip_apps: [] };
  }
}

export async function setFullscreenApps(enabled: boolean): Promise<boolean> {
  if (!inTauri) return enabled;
  try {
    return Boolean(await invoke<boolean>("set_fullscreen_apps", { enabled }));
  } catch (e) {
    debugLog(`set_fullscreen_apps failed: ${String(e)}`);
    return enabled;
  }
}

/** Stores the skip list (the native side dedupes and sorts it) and returns what was stored; on error returns `bundleIds` unchanged. */
export async function setSkipApps(bundleIds: string[]): Promise<string[]> {
  if (!inTauri) return bundleIds;
  try {
    return (await invoke<string[]>("set_skip_apps", { bundleIds })).map(String);
  } catch (e) {
    debugLog(`set_skip_apps failed: ${String(e)}`);
    return bundleIds;
  }
}

/** Stores the skip mode and returns what was stored; on error returns `mode` unchanged. */
export async function setSkipMode(mode: SkipMode): Promise<SkipMode> {
  if (!inTauri) return mode;
  try {
    return parseSkipMode(await invoke<string>("set_skip_mode", { mode }));
  } catch (e) {
    debugLog(`set_skip_mode failed: ${String(e)}`);
    return mode;
  }
}

/** The rectangles (HUD-local CSS px) currently cut out of the overlay. Empty outside the app or on error. */
export async function getExclusions(): Promise<Rect[]> {
  if (!inTauri) return [];
  try {
    return sanitizeExclusions(await invoke<unknown>("get_exclusions"));
  } catch (e) {
    debugLog(`get_exclusions failed: ${String(e)}`);
    return [];
  }
}

/** Regular GUI apps currently running, this app excluded. Empty on error. */
export async function listRunningApps(): Promise<RunningApp[]> {
  if (!inTauri) return [];
  try {
    const apps = await invoke<RunningApp[]>("list_running_apps");
    return Array.isArray(apps) ? apps.map((a) => ({ bundle_id: String(a.bundle_id), name: String(a.name) })) : [];
  } catch (e) {
    debugLog(`list_running_apps failed: ${String(e)}`);
    return [];
  }
}

/** Minutes of no input before the app starts its own screensaver (0 = off). Fails soft (0) outside the app. */
export async function getIdleSaverMin(): Promise<number> {
  if (!inTauri) return 0;
  try {
    return Number(await invoke<number>("get_idle_saver_min")) || 0;
  } catch {
    return 0;
  }
}

export async function setIdleSaverMin(minutes: number): Promise<number> {
  if (!inTauri) return minutes;
  try {
    return Number(await invoke<number>("set_idle_saver_min", { minutes })) || 0;
  } catch (e) {
    debugLog(`set_idle_saver_min failed: ${String(e)}`);
    return minutes;
  }
}
