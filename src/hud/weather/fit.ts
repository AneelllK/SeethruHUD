import { fitCanvas, hudDpr } from "../canvas";

/** Current CSS size and DPR of a layer canvas (mutated in place; no per-call allocation). */
export interface LayerFit {
  w: number;
  h: number;
  dpr: number;
}

/**
 * Sizes a full-screen layer canvas to its CSS box at the HUD DPR (see ../canvas.ts) and keeps
 * `imageSmoothingQuality` high (resizing a canvas resets the context state). `fitCanvas` pins
 * the CSS size in px, which would stop the canvas following a resized window, so the inline
 * size is cleared first and the stylesheet (100% x 100%) decides the size again.
 * Returns true when the backing store changed size.
 */
export function fitLayer(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, out: LayerFit): boolean {
  canvas.style.width = "";
  canvas.style.height = "";
  const w = Math.max(1, Math.floor(canvas.clientWidth));
  const h = Math.max(1, Math.floor(canvas.clientHeight));
  const bw = canvas.width;
  const bh = canvas.height;
  out.dpr = fitCanvas(canvas, ctx, w, h);
  out.w = w;
  out.h = h;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return canvas.width !== bw || canvas.height !== bh;
}

/** True when the monitor's pixel ratio no longer matches `fit` (window dragged to another display). */
export const dprChanged = (fit: LayerFit): boolean => hudDpr() !== fit.dpr;
