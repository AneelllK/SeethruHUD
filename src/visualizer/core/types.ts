import type * as THREE from "three";
import type { Theme } from "../themes";

export type SceneId = "nebula";

/** Raw 0..1 band levels as produced by the audio engine. */
export interface AudioBands {
  bass: number;
  mids: number;
  treble: number;
}

/** Smoothed bands plus transient impulses, shared by every scene. */
export interface VisualizerBands extends AudioBands {
  /** 0..1 impulse: jumps on a sharp bass rise, decays over ~250 ms. */
  bassHit: number;
  /** Same for the mids (snares, vocal onsets). */
  midsHit: number;
  /** Slow overall loudness, 0..1. */
  energy: number;
}

export interface VisualizerScene {
  readonly id: SceneId;
  resize(width: number, height: number, pixelRatio: number): void;
  update(bands: VisualizerBands, timeSec: number, deltaSec: number): void;
  render(): void;
  /** Optional: 0 = full-screen, 1 = only near the screen edges. */
  setEdgeFocus?(value: number): void;
  /** Optional: the sensitivity slider (0.25..4). Scales how hard the scene moves on bass and beats. */
  setReactivity?(sensitivity: number): void;
  /** Optional: the audio warm-up 0..1 (see `Reactive.warm`): scales the scene's reaction while the audio is (re)starting. */
  setWarmup?(warm: number): void;
  /** Optional: colour theme; `snap` skips the cross-fade (used at creation). */
  setTheme?(theme: Theme, snap?: boolean): void;
  dispose(): void;
}

export interface SceneOptions {
  /** Clear to alpha 0 and emit only light (no background fill) so the canvas overlays the desktop. */
  transparent?: boolean;
}

export type SceneFactory = (renderer: THREE.WebGLRenderer, options?: SceneOptions) => VisualizerScene;

export interface SceneEntry {
  id: SceneId;
  label: string;
  create: SceneFactory;
}
