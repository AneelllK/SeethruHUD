/**
 * DOM side of the native glyph glass (experimental): measures a rendered lyric line into a `GlyphMask` and rasterises
 * it to PNG bytes. Pure parts live in glass.ts.
 *
 * Accuracy relies on the words being static for this material (hud.css drops the per-word drift / pulse / reveal
 * animations when `data-mat="native-glass"`): the mask is a snapshot, sent when the line, region or font changes.
 */
import { buildMask, drawMask, maskScale, type GlyphMask, type GlassRect, type MaskContext } from "./glass";

/** Measures the words (`.kw-i`) of a lyric composition. `fit` is its `.kc-fit` box (its scale converts layout px to screen px). */
export function measureLine(kc: HTMLElement, fit: HTMLElement): GlyphMask | null {
  const fr = fit.getBoundingClientRect();
  const k = fit.offsetWidth > 0 ? fr.width / fit.offsetWidth : 1;
  const items: { text: string; box: GlassRect; font: string; spacing: number }[] = [];
  let size = 0;
  for (const el of Array.from(kc.querySelectorAll<HTMLElement>(".kw-i"))) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const px = (parseFloat(cs.fontSize) || 0) * k;
    const spacing = (parseFloat(cs.letterSpacing) || 0) * k;
    size = Math.max(size, px);
    items.push({
      text: el.textContent ?? "",
      box: { x: r.left, y: r.top, w: r.width, h: r.height },
      font: `${cs.fontStyle} ${cs.fontWeight} ${px.toFixed(2)}px ${cs.fontFamily}`,
      spacing,
    });
  }
  return buildMask(items, Math.max(2, size * 0.08));
}

/** Rasterises the mask (white words on transparent) to PNG bytes at device resolution. Null when no canvas is available. */
export async function rasterizeMask(mask: GlyphMask, dpr: number): Promise<Uint8Array | null> {
  const scale = maskScale(mask.rect, dpr);
  const w = Math.max(1, Math.ceil(mask.rect.w * scale));
  const h = Math.max(1, Math.ceil(mask.rect.h * scale));
  let blob: Blob | null = null;
  if (typeof OffscreenCanvas !== "undefined") {
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    drawMask(ctx as unknown as MaskContext, mask, scale);
    blob = await c.convertToBlob({ type: "image/png" });
  } else {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    drawMask(ctx as unknown as MaskContext, mask, scale);
    blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/png"));
  }
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}
