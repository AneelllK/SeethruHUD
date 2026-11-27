import type { WeatherAudio } from "./audio";

/** Pre-rendered, theme-tinted sprites (offscreen canvases). Built once per theme and DPR in sprites.ts. */
export interface Sprites {
  /** Device pixel ratio the sprites were baked for (1..2); also the scale of the main canvas. */
  dpr: number;
  /** Six-armed snow crystal (square, drawn rotated at 4x its radius for the mid-depth flakes). */
  crystal: HTMLCanvasElement;
  /** Rain ground sheen tile (repeat-x), SHEEN_H CSS px tall. */
  sheen: HTMLCanvasElement;
  /** Height in sprite pixels of each curtain strip. */
  curtainH: number;
  /** Soft snowflake dot; drawn at 4x its radius. */
  flake: HTMLCanvasElement;
  /** Very soft, out-of-focus flake for the nearest layer. */
  flakeSoft: HTMLCanvasElement;
  /** Rain streak: transparent tail at the top, bright head at the bottom. */
  streak: HTMLCanvasElement;
  /** Rain splash ring colour (CSS colour string). */
  splash: string;
  /** Firefly glows (bright core, coloured halo), one per palette colour. */
  glow: readonly HTMLCanvasElement[];
  /** Large, faint out-of-focus discs, one per palette colour. */
  bokeh: readonly HTMLCanvasElement[];
  /** Aurora curtain strips, one per ribbon (CURTAIN_W dithered columns, `curtainH` tall; sample one column per curtain strip): bright lower edge, colour fading upward. */
  curtain: readonly HTMLCanvasElement[];
}

/**
 * One weather effect. Simulation (`step`) is pure arithmetic on preallocated
 * typed arrays so it can be unit-tested without a DOM; `draw` only issues
 * Canvas 2D calls. Neither allocates per frame.
 */
export interface WeatherSim {
  /** Canvas size changed (CSS px; the canvas backing store is `dpr` times larger and the context is pre-scaled). Keeps the particles that still fit. */
  resize(w: number, h: number): void;
  /** Effect strength 0.5..3 (1 = the original look): scales particle count, size and brightness. */
  setIntensity?(k: number): void;
  /** Releases GPU resources (the layer unmounted). */
  dispose?(): void;
  /** Re-seeds the scene across the screen (used when the effect is (re)selected). */
  reset(): void;
  /** Advances the simulation by `dt` seconds. */
  step(dt: number, a: WeatherAudio): void;
  /** Paints the current state; `fade` (0..1) scales everything (effect cross-fades). */
  draw(ctx: CanvasRenderingContext2D, s: Sprites, fade: number, a: WeatherAudio): void;
}
