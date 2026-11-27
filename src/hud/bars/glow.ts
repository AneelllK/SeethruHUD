/**
 * Soft glow for one bar row. The row's region of the main canvas is repeatedly halved (device px: 1/2, 1/4,
 * 1/8, 1/16; every step is a 2x bilinear reduction, so there is no aliasing or blocky 20x jumps) and the
 * levels are added back up additively, which reads as a smooth bloom. Only the row's own rectangle is
 * touched, never the whole screen. Buffers are created once per layout; drawing allocates nothing.
 */
import type { Rect } from "./layout";

const LEVELS = 4;
/** Additive weight of each level (1/2 res = tight halo ... 1/16 res = wide haze). */
const WEIGHT = [0.12, 0.22, 0.3, 0.32] as const;

interface Level {
  c: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
}

export class GlowStrip {
  private readonly levels: Level[] = [];
  /** Source rect in device px. */
  private readonly sx: number;
  private readonly sy: number;
  private readonly sw: number;
  private readonly sh: number;

  /** `ox`, `oy`: where the bars canvas starts in the window (CSS px); `rect` is in window coordinates. */
  constructor(readonly rect: Rect, dpr: number, ox = 0, oy = 0) {
    this.sx = Math.round((rect.x - ox) * dpr);
    this.sy = Math.round((rect.y - oy) * dpr);
    this.sw = Math.max(1, Math.round(rect.w * dpr));
    this.sh = Math.max(1, Math.round(rect.h * dpr));
    for (let k = 0; k < LEVELS; k++) {
      const c = document.createElement("canvas");
      c.width = Math.max(2, Math.ceil(this.sw / 2 ** (k + 1)));
      c.height = Math.max(2, Math.ceil(this.sh / 2 ** (k + 1)));
      const g = c.getContext("2d");
      if (!g) continue;
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      g.globalCompositeOperation = "copy"; // replaces the previous frame, no clear needed
      this.levels.push({ c, g });
    }
  }

  /** Reads the row's pixels from `src` (the bars canvas, device px) into the pyramid. Call before adding glow back. */
  downsample(src: HTMLCanvasElement): void {
    const L = this.levels;
    if (L.length === 0) return;
    L[0]!.g.drawImage(src, this.sx, this.sy, this.sw, this.sh, 0, 0, L[0]!.c.width, L[0]!.c.height);
    for (let k = 1; k < L.length; k++) {
      L[k]!.g.drawImage(L[k - 1]!.c, 0, 0, L[k]!.c.width, L[k]!.c.height);
    }
  }

  /** Adds the pyramid back into `ctx` (CSS px transform) over the row's rect. Caller sets the "lighter" composite. */
  add(ctx: CanvasRenderingContext2D, strength: number): void {
    const r = this.rect;
    for (let k = 0; k < this.levels.length; k++) {
      ctx.globalAlpha = strength * WEIGHT[k]!;
      ctx.drawImage(this.levels[k]!.c, r.x, r.y, r.w, r.h);
    }
  }
}
