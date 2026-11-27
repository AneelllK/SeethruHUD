/**
 * Shared canvas sizing for HUD layers. Canvases used to render at DPR 1 and get
 * stretched 2x on Retina, which shows as soft/jagged edges and blocky glows on
 * black. Layers size their backing store with `fitCanvas` instead: CSS size in
 * CSS px, backing store at min(devicePixelRatio, maxDpr), and the context scaled
 * so drawing code keeps working in CSS px.
 */
export const HUD_MAX_DPR = 2;

export function hudDpr(maxDpr = HUD_MAX_DPR): number {
  const d = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  return Math.max(1, Math.min(maxDpr, d));
}

/**
 * Resizes `canvas` to `cssW` x `cssH` CSS px at the HUD DPR if needed and returns
 * the DPR used. When it resizes, the 2D context transform is reset to scale(dpr)
 * (callers that draw in device px should pass dpr 1 via `maxDpr`).
 */
export function fitCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D | null,
  cssW: number,
  cssH: number,
  maxDpr = HUD_MAX_DPR,
): number {
  const dpr = hudDpr(maxDpr);
  const w = Math.max(1, Math.round(cssW * dpr));
  const h = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  return dpr;
}
