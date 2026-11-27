import type { Theme } from "../../visualizer/themes";
import type { Sprites } from "./types";

export type Rgb = [number, number, number];

/** Curtain strip columns (each with its own dither noise) and CSS-px-independent base height; scaled by the sprite DPR. */
export const CURTAIN_W = 8;
const CURTAIN_BASE_H = 128;
/** Number of aurora ribbon sprites (one per ribbon). */
export const RIBBONS = 4;

const hex = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const rgba = (c: Rgb, a: number): string => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`;
const WHITE: Rgb = [255, 255, 255];

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D | null] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")];
}

export type Stop = readonly [number, Rgb, number];

/** Deterministic xorshift32 in [0,1) (sprites must look the same every build). */
function rng(seed: number): () => number {
  let x = seed | 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

/** Piecewise-linear colour/alpha at `t` (0..1) from sorted stops, written into `out` = [r, g, b, a]. */
function sampleStops(stops: readonly Stop[], t: number, out: number[]): void {
  let i = 1;
  while (i < stops.length - 1 && t > stops[i]![0]) i++;
  const [o0, c0, a0] = stops[i - 1]!;
  const [o1, c1, a1] = stops[i]!;
  const k = o1 > o0 ? Math.min(1, Math.max(0, (t - o0) / (o1 - o0))) : 1;
  out[0] = c0[0] + (c1[0] - c0[0]) * k;
  out[1] = c0[1] + (c1[1] - c0[1]) * k;
  out[2] = c0[2] + (c1[2] - c0[2]) * k;
  out[3] = a0 + (a1 - a0) * k;
}

/**
 * Bakes a sprite pixel by pixel instead of with a canvas gradient. A gradient is
 * stored as 8-bit premultiplied RGBA, so its faint tails (alpha < ~0.1) collapse to a
 * handful of levels: concentric rings and hue steps that show up on pure black. Here the
 * alpha is rounded stochastically (floor(a * 255 + noise)), which turns the contour steps
 * into fine, unbiased noise, and alphas below a quarter of a level snap to exact zero so
 * the sprite's outer tail is true transparent (no faint square edge). Each pixel's
 * [r, g, b, a] comes from `fn` (a 0..1, rgb 0..255).
 *
 * `dither = false` rounds alpha deterministically instead (below half a level is zero). Use it for
 * sprites whose falloff has no wide faint plateau: per-pixel noise in a soft rim turns into visible
 * grain when a scaled HiDPI mode or monitor sharpening resamples the canvas.
 */
export function bake(
  w: number,
  h: number,
  seed: number,
  fn: (x: number, y: number, out: number[]) => void,
  dither = true,
): HTMLCanvasElement {
  const [c, g] = canvas(w, h);
  if (!g) return c;
  const img = g.createImageData(w, h);
  const d = img.data;
  const rnd = rng(seed);
  const px = [0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      fn(x, y, px);
      const A = px[3]! * 255;
      const a8 = dither
        ? A < 0.25 ? 0 : Math.min(255, Math.floor(A + rnd()))
        : A < 0.5 ? 0 : Math.min(255, Math.round(A));
      const o = (y * w + x) * 4;
      if (a8 > 0) {
        d[o] = Math.round(px[0]!);
        d[o + 1] = Math.round(px[1]!);
        d[o + 2] = Math.round(px[2]!);
        d[o + 3] = a8;
      }
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** Dithered radial sprite (`size` x `size` px) from colour stops [offset, colour, alpha]. */
export function radial(stops: readonly Stop[], seed: number, size = 64): HTMLCanvasElement {
  const half = size / 2;
  return bake(size, size, seed, (x, y, out) => {
    const d = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
    sampleStops(stops, d > 1 ? 1 : d, out);
  });
}

function makeStreak(col: Rgb, S: number): HTMLCanvasElement {
  const W = Math.round(12 * S);
  const H = Math.round(192 * S);
  const stops: Stop[] = [
    [0, col, 0],
    [0.6, col, 0.4],
    [0.96, mix(col, WHITE, 0.55), 1],
    [1, col, 0],
  ];
  // Soft horizontal falloff (tent) so a scaled-down streak stays anti-aliased.
  return bake(W, H, 0x5eed, (x, y, out) => {
    sampleStops(stops, y / (H - 1), out);
    const t = 1 - Math.abs(((x + 0.5) / W) * 2 - 1);
    out[3] *= t * (2 - t); // a little fuller than linear so thin streaks keep body
  });
}

/**
 * Six-armed snow crystal (arms, two pairs of side branches, bright hub), drawn rotated per flake.
 * Folded into one 60 degree sector so the maths is one arm + one branch pair.
 */
function makeCrystal(col: Rgb, size: number, seed: number): HTMLCanvasElement {
  const SEC = Math.PI / 3;
  const branches: readonly (readonly [number, number])[] = [
    [0.42, 0.3],
    [0.68, 0.2],
  ];
  const segDist = (px: number, py: number, x0: number, y0: number, x1: number, y1: number): number => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
  };
  const hot = mix(col, WHITE, 0.4);
  return bake(size, size, seed, (x, y, out) => {
    const u = ((x + 0.5) / size) * 2 - 1;
    const v = ((y + 0.5) / size) * 2 - 1;
    const r = Math.hypot(u, v);
    let a = Math.atan2(v, u) % SEC;
    if (a < 0) a += SEC;
    const d = Math.min(a, SEC - a);
    const px = r * Math.cos(d);
    const py = r * Math.sin(d);
    let k = Math.exp(-Math.pow(segDist(px, py, 0, 0, 0.9, 0) / 0.05, 2)) * (1 - 0.3 * px);
    for (const [b, len] of branches) {
      k = Math.max(k, 0.8 * Math.exp(-Math.pow(segDist(px, py, b, 0, b + len * 0.5, len * 0.866) / 0.04, 2)));
    }
    k = Math.max(k, Math.exp(-Math.pow(r / 0.16, 2)));
    k = Math.max(k, 0.1 * Math.exp(-Math.pow(r / 0.5, 2)));
    k *= 1 - smoothstepLocal(0.78, 1, r);
    const c = mix(col, hot, Math.min(1, k * 1.2));
    out[0] = c[0];
    out[1] = c[1];
    out[2] = c[2];
    out[3] = Math.min(1, k);
  });
}

function smoothstepLocal(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Ground sheen for rain: transparent at the top, a faint wet glow at the bottom; tiled across the screen (repeat-x). */
function makeSheen(col: Rgb, S: number): HTMLCanvasElement {
  const W = Math.round(160 * S);
  const H = Math.round(SHEEN_H * S);
  return bake(W, H, 0x5ee7, (_x, y, out) => {
    const t = (y + 0.5) / H;
    const k = t * t * (3 - 2 * t);
    out[0] = col[0];
    out[1] = col[1];
    out[2] = col[2];
    out[3] = 0.34 * k * k;
  });
}

/** Height of the rain sheen band, CSS px. */
export const SHEEN_H = 150;

/**
 * Aurora curtain strip: sharp-ish bright lower edge at 88%, body colour, accent at the top fading out.
 * CURTAIN_W columns with independent dither noise; the aurora samples column (c % CURTAIN_W) so
 * neighbouring curtain strips do not share one banding pattern (which would show as horizontal bands).
 */
function makeCurtain(body: Rgb, top: Rgb, seed: number, H: number): HTMLCanvasElement {
  const stops: Stop[] = [
    [0, top, 0],
    [0.3, top, 0.16],
    [0.62, mix(top, body, 0.6), 0.42],
    [0.84, body, 0.85],
    [0.89, mix(body, WHITE, 0.45), 1],
    [0.94, body, 0.35],
    [1, body, 0],
  ];
  return bake(CURTAIN_W, H, seed, (_x, y, out) => sampleStops(stops, y / (H - 1), out));
}

/**
 * Firefly glow alpha at normalised radius `d` (0 centre, 1 sprite edge): hot Gaussian core, a tighter
 * halo and a short tail, faded to exactly 0 by d = 1 (smoothstep 0.7..1) so there is no wide faint
 * plateau to band or dither and no box edge. Non-increasing in d; ~1 at the centre.
 */
export function glowAlpha(d: number): number {
  // No wide faint tail: over the screensaver's pure black a low, broad halo reads as a milky disc with a rim.
  const a = 0.95 * Math.exp(-((d / 0.06) ** 2)) + 0.4 * Math.exp(-((d / 0.15) ** 2));
  return Math.min(1, a) * (1 - smoothstepLocal(0.7, 1, d));
}

/** Bokeh disc alpha at normalised radius `d`: soft, faint, no brighter rim, exactly 0 from d = 0.95. */
export function bokehAlpha(d: number): number {
  const k = 1 - smoothstepLocal(0.35, 0.95, d);
  return 0.08 * k * k;
}

/** Firefly glow: white-hot core into the saturated fly colour; baked without alpha dither (see `bake`). */
function makeGlow(col: Rgb, seed: number, size: number): HTMLCanvasElement {
  const half = size / 2;
  const core = mix(col, WHITE, 0.75);
  return bake(size, size, seed, (x, y, out) => {
    const d = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
    const c = mix(col, core, Math.exp(-((d / 0.07) ** 2)));
    out[0] = c[0];
    out[1] = c[1];
    out[2] = c[2];
    out[3] = glowAlpha(d);
  }, false);
}

/** Out-of-focus bokeh disc in the palette colour (not greyed); baked without alpha dither. */
function makeBokeh(col: Rgb, seed: number, size: number): HTMLCanvasElement {
  const half = size / 2;
  return bake(size, size, seed, (x, y, out) => {
    const d = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
    out[0] = col[0];
    out[1] = col[1];
    out[2] = col[2];
    out[3] = bokehAlpha(d);
  }, false);
}

/** Brightened theme colour (the nebula's `brighten`): keeps the hue, lifts it to a luminous 0.45..1 range. */
function glow(c: readonly [number, number, number]): Rgb {
  const m = Math.max(0.001, c[0], c[1], c[2]);
  return [255 * (c[0] / m * 0.55 + 0.45), 255 * (c[1] / m * 0.55 + 0.45), 255 * (c[2] / m * 0.55 + 0.45)];
}

/**
 * Builds every weather sprite for a theme at device resolution (`dpr` 1..2: sprite pixel sizes
 * scale with it so nothing is upscaled when drawn on a Retina canvas). Not for per-frame use.
 */
export function buildSprites(th: Theme, dprIn = 1): Sprites {
  const S = Math.max(1, Math.min(2, dprIn));
  const [sa, sb] = th.swatch;
  const a = hex(sa);
  const b = hex(sb);
  const hot = glow(th.gas.hot);
  const snow = mix(WHITE, a, 0.14);
  const rain = mix([210, 226, 255], a, 0.28);
  const warm: Rgb = [255, 226, 140];
  const palette: Rgb[] = [mix(warm, a, 0.3), mix(warm, b, 0.5), mix(a, WHITE, 0.25)];
  const dot = Math.round(64 * S);
  const big = Math.round(128 * S);
  const curtainH = Math.round(CURTAIN_BASE_H * S);
  return {
    dpr: S,
    flake: radial([
      [0, snow, 1],
      [0.22, snow, 0.94],
      [0.42, snow, 0.34],
      [0.7, snow, 0.06],
      [1, snow, 0],
    ], 0x1111, dot),
    flakeSoft: radial([
      [0, snow, 0.55],
      [0.45, snow, 0.36],
      [0.8, snow, 0.1],
      [1, snow, 0],
    ], 0x2222, Math.round(96 * S)),
    crystal: makeCrystal(snow, Math.round(96 * S), 0x6001),
    streak: makeStreak(rain, S),
    sheen: makeSheen(mix(rain, WHITE, 0.15), S),
    splash: rgba(mix(rain, WHITE, 0.3), 1),
    glow: palette.map((p, i) => makeGlow(p, 0x3300 + i, big)),
    bokeh: palette.map((p, i) => makeBokeh(p, 0x4400 + i, big)),
    curtainH,
    curtain: [
      makeCurtain(a, b, 0x5501, curtainH),
      makeCurtain(b, hot, 0x5502, curtainH),
      makeCurtain(glow(th.gas.mid), a, 0x5503, curtainH),
      makeCurtain(hot, b, 0x5504, curtainH),
    ],
  };
}
