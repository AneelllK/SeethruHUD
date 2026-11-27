import { useSyncExternalStore, type ComponentType } from "react";
import type { FrameBus } from "../hud/usePulseDriver";
import type { HudSettings } from "../settings/hudSettings";
import type { Theme } from "../visualizer/themes";

/**
 * The one props shape every visual / effect / overlay component receives, so a new visualization is a
 * standalone module: implement a component with these props, describe it with a `VisualModule`, register it.
 */
export interface VisualProps {
  /** 0..1, already the right slider for the module's kind (visualOpacity / effectOpacity). */
  opacity: number;
  /** Resolved colours for this module's target (settings `colors`): a built-in theme or one derived from album art / a palette. */
  theme: Theme;
  /** Conditioned audio frames (bass / mids / treble / beat) fan-out. */
  bus: FrameBus;
  /** The full live settings object, for module-specific options (e.g. `nebulaEdgeFocus`, `effectIntensity`). */
  settings: HudSettings;
  /** Static per-module parameters from the descriptor (e.g. which weather effect to draw). */
  params?: Record<string, unknown>;
}

/** Keys of HudSettings holding a number (what a slider option can edit). */
export type NumericSettingKey = { [K in keyof HudSettings]: HudSettings[K] extends number ? K : never }[keyof HudSettings];

/** A module-specific sub-option shown in the settings panel while the module is the active one. */
export interface SliderOption {
  kind: "slider";
  key: NumericSettingKey;
  label: string;
  min: number;
  max: number;
  step: number;
  /** How the value is read out: a percentage (default) or a multiplier. */
  format?: "percent" | "times";
}
export type VisualOption = SliderOption;

export type VisualKind =
  /** Full-screen visualization; one active at a time (settings `visual`). */
  | "visual"
  /** Particle effect drawn over the visualization; one active at a time (settings `effect`). */
  | "effect"
  /** Extra layer on top (reserved; the bars are rendered directly by HudApp today). */
  | "overlay";

export interface VisualModule {
  /** Stable id; for built-ins the settings value (`Visual` / `Effect`). */
  id: string;
  label: string;
  kind: VisualKind;
  component: ComponentType<VisualProps>;
  /** Passed to the component as `params`. Modules of one kind that share a component instance keep it mounted across switches. */
  params?: Record<string, unknown>;
  /** Sub-options the settings panel shows only while this module is chosen. */
  options?: readonly VisualOption[];
}

const modules = new Map<string, VisualModule>();
const key = (kind: VisualKind, id: string): string => `${kind}:${id}`;
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version++;
  for (const l of listeners) l();
}

/** Registers (or replaces) a module. Built-ins call it at import time; shader plugins when the plugin list loads. */
export function registerVisual(mod: VisualModule): void {
  modules.set(key(mod.kind, mod.id), mod);
  changed();
}

/** Removes a module; returns whether it was registered. */
export function unregisterVisual(kind: VisualKind, id: string): boolean {
  const had = modules.delete(key(kind, id));
  if (had) changed();
  return had;
}

export function getVisual(kind: VisualKind, id: string): VisualModule | undefined {
  return modules.get(key(kind, id));
}

export function listVisuals(kind: VisualKind): VisualModule[] {
  return [...modules.values()].filter((m) => m.kind === kind);
}

/** Bumped on every register / unregister. */
export const visualsVersion = (): number => version;

/** Calls `cb` after every register / unregister; returns the unsubscribe function. */
export function subscribeVisuals(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** Re-renders the calling component whenever the registry changes; returns the registry version. */
export function useVisualsVersion(): number {
  return useSyncExternalStore(subscribeVisuals, visualsVersion, visualsVersion);
}
