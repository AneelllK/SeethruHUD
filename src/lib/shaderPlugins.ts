/**
 * Shader plugin list (docs/plugins/CONTRACT.md) shared by the HUD and the settings window: loads it from the
 * Rust `list_shader_plugins` command, reloads on `shader-plugins-changed`, keeps the visual registry in step
 * (`plugin:<id>` modules) and tracks which plugins failed to compile in the HUD.
 *
 * Compile results are written by the HUD and read by the settings window (separate webviews), so they live in
 * localStorage (shared by both windows), keyed by plugin id with the plugin `hash`: a changed shader is never
 * shown as failed until it has been tried. Other windows re-read on `storage`, focus / visibility and a
 * frontend-only `shader-plugin-compile-status` event.
 */
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { debugLog, inTauri } from "./tauri";
import { parsePluginList, type ShaderPlugin } from "../visuals/pluginShader";
import { syncPluginModules } from "../visuals/pluginVisual";
import { pluginIdOf } from "../settings/featureTypes";

export type { ShaderPlugin, ShaderPluginParam } from "../visuals/pluginShader";

export const SHADER_PLUGINS_CHANGED_EVENT = "shader-plugins-changed";
const COMPILE_STATUS_EVENT = "shader-plugin-compile-status";
const COMPILE_KEY = "audiovisualizer.shaderPlugins.compile";

export interface ShaderPluginsState {
  /** False until the first list arrived (or failed to arrive). */
  loaded: boolean;
  /** Every scanned plugin, invalid ones included (`error` set). */
  plugins: readonly ShaderPlugin[];
  /** Plugin id -> GL info log, for plugins whose current source failed to compile or link in the HUD. */
  compileErrors: Readonly<Record<string, string>>;
}

type CompileRecord = Record<string, { hash: string; error: string }>;

let plugins: readonly ShaderPlugin[] = [];
let loaded = !inTauri;
let compile: CompileRecord = readCompile();
let state: ShaderPluginsState = derive();
const listeners = new Set<() => void>();
let started = false;
let inFlight: Promise<ShaderPlugin[]> | null = null;
let again = false;

function readCompile(): CompileRecord {
  try {
    const raw = JSON.parse(localStorage.getItem(COMPILE_KEY) ?? "null") as unknown;
    if (!raw || typeof raw !== "object") return {};
    const out: CompileRecord = {};
    for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
      const r = v as { hash?: unknown; error?: unknown } | null;
      if (r && typeof r.hash === "string" && typeof r.error === "string") out[id] = { hash: r.hash, error: r.error };
    }
    return out;
  } catch {
    return {};
  }
}

function writeCompile(): void {
  try {
    localStorage.setItem(COMPILE_KEY, JSON.stringify(compile));
  } catch {
    /* storage unavailable: this window still knows */
  }
}

function derive(): ShaderPluginsState {
  const compileErrors: Record<string, string> = {};
  for (const p of plugins) {
    const r = Object.prototype.hasOwnProperty.call(compile, p.id) ? compile[p.id] : undefined;
    if (!p.error && r && r.hash === p.hash) compileErrors[p.id] = r.error;
  }
  return { loaded, plugins, compileErrors };
}

function publish(): void {
  state = derive();
  for (const l of listeners) l();
}

function adoptCompile(): void {
  const next = readCompile();
  if (JSON.stringify(next) === JSON.stringify(compile)) return;
  compile = next;
  publish();
}

/** Fetches the plugin list (empty outside Tauri), updates the store and the visual registry. */
export function loadShaderPlugins(): Promise<ShaderPlugin[]> {
  if (!inTauri) return Promise.resolve([]);
  if (inFlight) {
    again = true;
    return inFlight;
  }
  inFlight = (async () => {
    try {
      const list = parsePluginList(await invoke<unknown>("list_shader_plugins"));
      plugins = list;
      syncPluginModules(list);
    } catch (e) {
      debugLog(`list_shader_plugins failed: ${String(e)}`);
    }
    loaded = true;
    publish();
    return [...plugins];
  })().finally(() => {
    inFlight = null;
    if (again) {
      again = false;
      void loadShaderPlugins();
    }
  });
  return inFlight;
}

/** The Reload button: rescans here and asks every other window (the HUD) to rescan too. */
export function reloadShaderPlugins(): void {
  void loadShaderPlugins();
  if (inTauri) void emit(SHADER_PLUGINS_CHANGED_EVENT).catch(() => {});
}

/** Opens the plugins folder in Finder (creating it if needed). */
/** The plugins folder for display (`~/Library/...`), or null outside the app. */
export async function pluginsFolderPath(): Promise<string | null> {
  if (!inTauri) return null;
  try {
    return await invoke<string>("plugins_folder_path");
  } catch (e) {
    debugLog(`plugins_folder_path failed: ${String(e)}`);
    return null;
  }
}

export async function openPluginsFolder(): Promise<void> {
  if (!inTauri) return;
  try {
    await invoke("open_plugins_folder");
  } catch (e) {
    debugLog(`open_plugins_folder failed: ${String(e)}`);
  }
}

/** Called by the HUD layer after compiling `plugin`: `error` is the GL info log, null on success. */
export function reportShaderCompile(plugin: Pick<ShaderPlugin, "id" | "hash">, rawError: string | null): void {
  const error = rawError === null ? null : rawError.slice(0, 2000) || "failed to compile";
  const fresh = readCompile();
  const prev = Object.prototype.hasOwnProperty.call(fresh, plugin.id) ? fresh[plugin.id] : undefined;
  if (error === null ? !prev : prev?.hash === plugin.hash && prev.error === error) {
    if (JSON.stringify(fresh) !== JSON.stringify(compile)) {
      compile = fresh;
      publish();
    }
    return;
  }
  if (error === null) delete fresh[plugin.id];
  else fresh[plugin.id] = { hash: plugin.hash, error };
  compile = fresh;
  writeCompile();
  publish();
  if (inTauri) void emit(COMPILE_STATUS_EVENT).catch(() => {});
}

function start(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  window.addEventListener("storage", (e) => {
    if (e.key === COMPILE_KEY || e.key === null) adoptCompile();
  });
  window.addEventListener("focus", adoptCompile);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") adoptCompile();
  });
  if (!inTauri) return;
  void listen(SHADER_PLUGINS_CHANGED_EVENT, () => void loadShaderPlugins()).catch(() => {});
  void listen(COMPILE_STATUS_EVENT, adoptCompile).catch(() => {});
  void loadShaderPlugins();
}

function subscribe(cb: () => void): () => void {
  start();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

const snapshot = (): ShaderPluginsState => state;

/** The live plugin list; the first caller starts loading and watching it. */
export function useShaderPlugins(): ShaderPluginsState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** The valid plugin a `plugin:<id>` visual refers to, or null (built-in, missing, invalid). */
export function findPlugin(s: ShaderPluginsState, visual: string): ShaderPlugin | null {
  const id = pluginIdOf(visual);
  if (!id) return null;
  const p = s.plugins.find((x) => x.id === id);
  return p && !p.error ? p : null;
}

/**
 * Whether the HUD must draw Nebula instead of `visual`: a plugin visual, once the list has loaded, whose plugin
 * is missing, invalid or failed to compile. Built-ins and a list still loading never fall back.
 */
export function needsFallback(s: ShaderPluginsState, visual: string): boolean {
  if (!visual.startsWith("plugin:")) return false;
  if (!s.loaded) return false;
  const p = findPlugin(s, visual);
  return !p || Object.prototype.hasOwnProperty.call(s.compileErrors, p.id);
}
