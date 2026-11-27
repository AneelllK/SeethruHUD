/**
 * Pure helpers for the native glyph glass (experimental): the line's words as plain data (`GlyphMask`), a signature
 * to diff them, the throttle that keeps native updates to ~12 per second, and the canvas drawing of the alpha mask
 * (against a minimal context interface, so it is testable without a DOM).
 *
 * The mask is a PNG of the words in white on transparent, at device-pixel resolution, covering `rect` (CSS px,
 * top-left origin, relative to the HUD window). Rust sets it as the layer mask of an NSGlassEffectView, so only
 * the letters are glass.
 */

export interface GlassRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One word, positioned relative to the mask rect's top-left corner (CSS px). */
export interface GlyphWord {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Canvas font shorthand at the on-screen size ("900 64px -apple-system, ..."). */
  font: string;
  /** Letter spacing in on-screen px (0 = none). */
  spacing: number;
}

export interface GlyphMask {
  rect: GlassRect;
  words: GlyphWord[];
}

/** Rect changes up to this many px are not worth a native update. */
export const MASK_TOLERANCE_PX = 1;
/** At most ~12 native updates per second. */
export const MASK_MIN_INTERVAL_MS = 85;
/** Masks smaller than this (px) are not shown (empty lines). */
export const MASK_MIN_SIZE_PX = 8;
/** The raster is never wider / taller than this many device pixels (keeps the PNG small). */
export const MASK_MAX_PIXELS = 4096;

/** True when `a` and `b` differ by more than `tol` px in any field (null vs rect always differs). */
export function rectsDiffer(a: GlassRect | null, b: GlassRect | null, tol = MASK_TOLERANCE_PX): boolean {
  if (!a || !b) return a !== b;
  return Math.abs(a.x - b.x) > tol || Math.abs(a.y - b.y) > tol || Math.abs(a.w - b.w) > tol || Math.abs(a.h - b.h) > tol;
}

const round1 = (v: number): number => Math.round(v * 10) / 10;

/** Smallest rect holding all `boxes`, grown by `pad` px; null for nothing / invalid / too small. */
export function unionRect(boxes: readonly GlassRect[], pad: number): GlassRect | null {
  if (!boxes.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of boxes) {
    if (![b.x, b.y, b.w, b.h].every(Number.isFinite)) return null;
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  const x = Math.floor(x0 - pad);
  const y = Math.floor(y0 - pad);
  const w = Math.ceil(x1 + pad) - x;
  const h = Math.ceil(y1 + pad) - y;
  return w >= MASK_MIN_SIZE_PX && h >= MASK_MIN_SIZE_PX ? { x, y, w, h } : null;
}

/** Words of a line given each word's page rect and style; `rect` is their (padded) union. Null when there is nothing to show. */
export function buildMask(
  items: readonly { text: string; box: GlassRect; font: string; spacing: number }[],
  pad: number,
): GlyphMask | null {
  const rect = unionRect(items.map((i) => i.box), pad);
  if (!rect) return null;
  const words = items
    .filter((i) => i.text.trim() !== "")
    .map((i) => ({
      text: i.text,
      x: round1(i.box.x - rect.x),
      y: round1(i.box.y - rect.y),
      w: round1(i.box.w),
      h: round1(i.box.h),
      font: i.font,
      spacing: round1(i.spacing),
    }));
  return words.length ? { rect, words } : null;
}

/**
 * The mask without the words that touch any of `holes` (HUD-local CSS px). The native glass view is not covered by
 * the CSS clip, so words behind a skipped app's window must not be sent. Same mask object when nothing is dropped;
 * null when no word is left.
 */
export function maskOutsideHoles(mask: GlyphMask | null, holes: readonly GlassRect[]): GlyphMask | null {
  if (!mask || holes.length === 0) return mask;
  const { x: ox, y: oy } = mask.rect;
  const words = mask.words.filter((w) => !holes.some((h) => ox + w.x < h.x + h.w && h.x < ox + w.x + w.w && oy + w.y < h.y + h.h && h.y < oy + w.y + w.h));
  if (words.length === mask.words.length) return mask;
  return words.length ? { rect: mask.rect, words } : null;
}

/** Identity of a mask's content (rect excluded): equal signatures draw the same pixels. */
export function maskSignature(m: GlyphMask): string {
  return m.words.map((w) => `${w.text}|${w.x},${w.y},${w.w},${w.h}|${w.font}|${w.spacing}`).join("\n");
}

/** True when sending `b` after `a` would change anything natively. */
export function masksDiffer(a: GlyphMask | null, b: GlyphMask | null): boolean {
  if (!a || !b) return a !== b;
  return rectsDiffer(a.rect, b.rect) || maskSignature(a) !== maskSignature(b);
}

/** Alphabetic baseline of a line box of height `h` whose text has font ascent / descent `asc` / `desc`: the glyph area is centred in it. */
export function baselineY(top: number, h: number, asc: number, desc: number): number {
  return top + (h - (asc + desc)) / 2 + asc;
}

/** The subset of CanvasRenderingContext2D the mask drawing uses. */
export interface MaskContext {
  font: string;
  fillStyle: string | CanvasGradient | CanvasPattern;
  textBaseline: CanvasTextBaseline;
  letterSpacing?: string;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { fontBoundingBoxAscent?: number; fontBoundingBoxDescent?: number; actualBoundingBoxAscent: number; actualBoundingBoxDescent: number };
}

/** Raster scale (device px per CSS px) for a mask: the device pixel ratio, capped so no side exceeds MASK_MAX_PIXELS. */
export function maskScale(rect: GlassRect, dpr: number): number {
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return Math.max(0.25, Math.min(d, MASK_MAX_PIXELS / Math.max(rect.w, rect.h, 1)));
}

/** Draws the mask's words in white at `scale`; the canvas must be ceil(rect.w * scale) x ceil(rect.h * scale). */
export function drawMask(ctx: MaskContext, mask: GlyphMask, scale: number): void {
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, mask.rect.w + 1, mask.rect.h + 1);
  ctx.fillStyle = "#fff";
  ctx.textBaseline = "alphabetic";
  for (const w of mask.words) {
    ctx.font = w.font;
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${w.spacing}px`;
    const m = ctx.measureText(w.text);
    const asc = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent;
    const desc = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent;
    ctx.fillText(w.text, w.x, baselineY(w.y, w.h, asc, desc));
  }
}

export interface ThrottleEnv {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
}

const REAL_ENV: ThrottleEnv = {
  now: () => performance.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/**
 * Forwards (mask, strength) updates to `send`, at most one per `minIntervalMs` (the latest value wins, sent on the
 * trailing edge) and only when the mask really changed (rect beyond the tolerance, or different words) or the
 * strength moved. `hide()` sends null at once (if something is showing).
 */
export class MaskThrottle {
  private sent: GlyphMask | null = null;
  private sentStrength = NaN;
  private lastAt = -Infinity;
  private pending: { mask: GlyphMask | null; strength: number } | null = null;
  private timer: unknown = null;

  constructor(
    private readonly send: (mask: GlyphMask | null, strength: number) => void,
    private readonly minIntervalMs = MASK_MIN_INTERVAL_MS,
    private readonly env: ThrottleEnv = REAL_ENV,
  ) {}

  private changed(mask: GlyphMask | null, strength: number): boolean {
    if (mask === null) return this.sent !== null;
    return masksDiffer(this.sent, mask) || !(Math.abs(strength - this.sentStrength) <= 0.01);
  }

  private flush(mask: GlyphMask | null, strength: number): void {
    this.cancel();
    this.sent = mask;
    this.sentStrength = strength;
    this.lastAt = this.env.now();
    this.send(mask, strength);
  }

  private cancel(): void {
    if (this.timer !== null) this.env.clearTimer(this.timer);
    this.timer = null;
    this.pending = null;
  }

  push(mask: GlyphMask | null, strength: number): void {
    if (!this.changed(mask, strength)) {
      this.cancel();
      return;
    }
    const wait = this.lastAt + this.minIntervalMs - this.env.now();
    if (wait <= 0) {
      this.flush(mask, strength);
      return;
    }
    this.pending = { mask, strength };
    if (this.timer === null) {
      this.timer = this.env.setTimer(() => {
        this.timer = null;
        const p = this.pending;
        this.pending = null;
        if (p && this.changed(p.mask, p.strength)) this.flush(p.mask, p.strength);
      }, wait);
    }
  }

  /** Hides the glass immediately (no-op when nothing is showing). */
  hide(): void {
    this.cancel();
    if (this.sent !== null) this.flush(null, this.sentStrength);
  }

  dispose(): void {
    this.hide();
  }
}
