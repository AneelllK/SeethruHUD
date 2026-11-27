import * as THREE from "three";
import { BandProcessor } from "./BandProcessor";
import type { Theme } from "../themes";
import type { AudioBands, SceneEntry, SceneId, SceneOptions, VisualizerScene } from "./types";

const MAX_PIXEL_RATIO = 1.5;
const FADE_HALF_SECONDS = 0.125;

export interface RuntimeOptions extends SceneOptions {
  /** Scene registry. Passed in so a host (the HUD) can bundle only the scenes it uses. */
  scenes: readonly SceneEntry[];
  /** Bands already went through the shared AudioConditioner; skip the local fixed gain. */
  preconditioned?: boolean;
  /** Keep rendering while `document.hidden` (an overlay window may report hidden). */
  ignoreHidden?: boolean;
  /** Multiplies the pixel ratio (0.5..1, default 1): a cheap resolution scale if the GPU cost is too high. */
  renderScale?: number;
}

type Phase = "idle" | "out" | "in";

/**
 * Owns the single WebGL renderer, the active scene, resize handling and the
 * cross-fade between scenes. Framework-free: the host just calls `frame`.
 * Throws from the constructor when WebGL is unavailable.
 */
export class VisualizerRuntime {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly resizeObserver: ResizeObserver;
  private readonly bands: BandProcessor;
  private edgeFocus = 0;
  private theme: Theme | null = null;
  private reactivity = 1;
  private warmup = 1;
  private scene: VisualizerScene | null = null;
  private pendingId: SceneId | null = null;
  private phase: Phase = "idle";
  private opacity = 1;
  private startMs = -1;
  private lastMs = -1;
  private disposed = false;

  /** Called after a scene switch has built its new scene successfully. */
  onSceneReady: ((id: SceneId) => void) | null = null;

  private readonly onWindowResize = (): void => this.resize();
  private readonly onContextLost = (e: Event): void => e.preventDefault();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    initial: SceneId,
    private readonly maxPixelRatio = MAX_PIXEL_RATIO,
    private readonly options: RuntimeOptions,
  ) {
    this.bands = new BandProcessor(options.preconditioned);
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      premultipliedAlpha: true,
      antialias: !options.transparent,
      powerPreference: "low-power",
    });
    if (options.transparent) this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    canvas.addEventListener("webglcontextlost", this.onContextLost);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement ?? canvas);
    // The HUD window is resized to the monitor after creation; follow it.
    window.addEventListener("resize", this.onWindowResize);
    this.resize();
    this.scene = this.createScene(initial);
    this.resize();
  }

  get sceneId(): SceneId | null {
    return this.pendingId ?? this.scene?.id ?? null;
  }

  /** Cross-fades to another scene (fade out, swap, fade in). */
  setScene(id: SceneId): void {
    if (this.disposed || id === this.sceneId) return;
    this.pendingId = id;
    this.phase = "out";
  }

  /** Feed one audio frame; renders the active scene. */
  frame(raw: AudioBands, timeMs: number, beat = 0): void {
    if (this.disposed || (document.hidden && !this.options.ignoreHidden)) {
      this.lastMs = -1; // avoid a huge delta after being hidden
      return;
    }
    if (this.startMs < 0) this.startMs = timeMs;
    const dt = this.lastMs < 0 ? 1 / 60 : Math.min(0.05, Math.max(0.001, (timeMs - this.lastMs) / 1000));
    this.lastMs = timeMs;

    this.advanceFade(dt);
    const scene = this.scene;
    if (!scene) return;
    scene.update(this.bands.process(raw, dt, beat), (timeMs - this.startMs) / 1000, dt);
    scene.render();
  }

  setEdgeFocus(value: number): void {
    this.edgeFocus = value;
    this.scene?.setEdgeFocus?.(value);
  }

  /** Sensitivity slider value; scenes scale their bass/beat motion by it. */
  setReactivity(sensitivity: number): void {
    this.reactivity = sensitivity;
    this.scene?.setReactivity?.(sensitivity);
  }

  /** Audio warm-up 0..1 from the conditioner: scenes fade their reaction in while the audio (re)starts. */
  setWarmup(warm: number): void {
    this.warmup = warm;
    this.scene?.setWarmup?.(warm);
  }

  setTheme(theme: Theme): void {
    this.theme = theme;
    this.scene?.setTheme?.(theme);
  }

  /** Drawing-buffer size in pixels. */
  get size(): { width: number; height: number } {
    const gl = this.renderer.getContext();
    return { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight };
  }

  /**
   * Diagnostic: reads ~5 pixels of the drawing buffer. Call right after
   * `frame()` (the buffer is not preserved). Counts samples with any non-zero channel.
   */
  probe(): { nonzero: number; total: number } {
    const gl = this.renderer.getContext();
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const pts: [number, number][] = [[0.12, 0.5], [0.88, 0.5], [0.5, 0.1], [0.5, 0.9], [0.5, 0.5]];
    const px = new Uint8Array(4);
    let nonzero = 0;
    for (const [fx, fy] of pts) {
      gl.readPixels(Math.floor(fx * w), Math.floor(fy * h), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      if (px[0] || px[1] || px[2] || px[3]) nonzero++;
    }
    return { nonzero, total: pts.length };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener("resize", this.onWindowResize);
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.scene?.dispose();
    this.scene = null;
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }

  private advanceFade(dt: number): void {
    if (this.phase === "out") {
      this.opacity = Math.max(0, this.opacity - dt / FADE_HALF_SECONDS);
      if (this.opacity <= 0 && this.pendingId) {
        this.scene?.dispose();
        this.scene = null;
        const next = this.createScene(this.pendingId);
        this.pendingId = null;
        this.scene = next;
        this.resize();
        this.onSceneReady?.(next.id);
        this.phase = "in";
      }
    } else if (this.phase === "in") {
      this.opacity = Math.min(1, this.opacity + dt / FADE_HALF_SECONDS);
      if (this.opacity >= 1) this.phase = "idle";
    } else {
      return;
    }
    this.canvas.style.opacity = String(this.opacity);
  }

  private createScene(id: SceneId): VisualizerScene {
    const entry = this.options.scenes.find((s) => s.id === id) ?? this.options.scenes[0]!;
    const scene = entry.create(this.renderer, this.options);
    scene.setEdgeFocus?.(this.edgeFocus);
    scene.setReactivity?.(this.reactivity);
    scene.setWarmup?.(this.warmup);
    if (this.theme) scene.setTheme?.(this.theme, true);
    return scene;
  }

  private resize(): void {
    const parent = this.canvas.parentElement ?? this.canvas;
    const width = Math.max(1, Math.floor(parent.clientWidth));
    const height = Math.max(1, Math.floor(parent.clientHeight));
    const scale = Math.min(1, Math.max(0.5, this.options.renderScale ?? 1));
    const pixelRatio = Math.min(window.devicePixelRatio || 1, this.maxPixelRatio) * scale;
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.scene?.resize(width, height, pixelRatio);
  }
}
