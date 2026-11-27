import { DEFAULT_REGION, regionRect, sameRegion, type LyricsRegion } from "./region";

export type SubtitleAnchor = "full" | "bottom-third" | "top" | "split-corners";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SubtitleRect extends Rect {
  anchor: SubtitleAnchor;
}

type Listener = (rect: SubtitleRect) => void;

const ANCHOR_ORDER: readonly SubtitleAnchor[] = ["full", "bottom-third", "top", "split-corners"];

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * Decides where the subtitle block may sit. Framework-free so future signals
 * (cursor position, focused editor, fullscreen video) can feed it through
 * `reportAvoidZone` without touching the React layer.
 */
export class ScreenOcclusionManager {
  private preferred: SubtitleAnchor = "full";
  private region: LyricsRegion = DEFAULT_REGION;
  private avoid: Rect | null = null;
  private current: SubtitleRect;
  private readonly listeners = new Set<Listener>();
  private readonly onResize = () => this.recompute();

  constructor() {
    this.current = this.compute();
    window.addEventListener("resize", this.onResize);
  }

  getSafeSubtitleRect(): SubtitleRect {
    return this.current;
  }

  setPreferredAnchor(anchor: SubtitleAnchor): void {
    this.preferred = anchor;
    this.recompute();
  }

  /** Restricts the "full" anchor to a cell of the screen (see region.ts). */
  setRegion(region: LyricsRegion): void {
    if (sameRegion(region, this.region)) return;
    this.region = region;
    this.recompute();
  }

  /** Region subtitles should stay out of (null clears it). */
  reportAvoidZone(rect: Rect | null): void {
    this.avoid = rect;
    this.recompute();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    window.removeEventListener("resize", this.onResize);
    this.listeners.clear();
  }

  private recompute(): void {
    const next = this.compute();
    const c = this.current;
    if (c.anchor === next.anchor && c.x === next.x && c.y === next.y && c.width === next.width && c.height === next.height) return;
    this.current = next;
    for (const l of this.listeners) l(next);
  }

  private rectFor(anchor: SubtitleAnchor): SubtitleRect {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(1100, Math.round(vw * 0.7));
    const height = Math.round(vh * 0.2);
    const x = Math.round((vw - width) / 2);
    switch (anchor) {
      case "full":
        // The chosen screen region (whole screen minus margins by default).
        return { anchor, ...regionRect(vw, vh, this.region) };
      case "bottom-third":
        // Bottom 14% stays clear for the Dock.
        return { anchor, x, width, height, y: Math.round(vh * 0.86 - height) };
      case "top":
        return { anchor, x, width, height, y: Math.round(vh * 0.06) };
      case "split-corners": {
        // Narrow column in the bottom-left corner; the HUD left-aligns inside it.
        const w = Math.min(520, Math.round(vw * 0.3));
        return { anchor, x: Math.round(vw * 0.03), width: w, height, y: Math.round(vh * 0.86 - height) };
      }
    }
  }

  private compute(): SubtitleRect {
    const order = [this.preferred, ...ANCHOR_ORDER.filter((a) => a !== this.preferred)];
    for (const a of order) {
      const r = this.rectFor(a);
      if (!this.avoid || !intersects(r, this.avoid)) return r;
    }
    return this.rectFor(this.preferred);
  }
}
