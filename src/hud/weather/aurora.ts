import type { WeatherAudio } from "./audio";
import { clampIntensity, smoothstep, type Rand } from "./field";
import type { Sprites, WeatherSim } from "./types";
import { DEFAULT_THEME, getTheme, type Theme } from "../../visualizer/themes";
import { AuroraGpu } from "./auroraGl";

/** Number of aurora ribbons. */
export const RIBBONS = 4;
/**
 * The sky is painted pixel by pixel into a float buffer, then enlarged. With the GPU stage (auroraGl.ts) the buffer is
 * enlarged to the layer's CSS size with bicubic sampling and dithered there per output pixel; the 2D canvas then scales
 * that (at most 2x, on a Retina display). Without WebGL2 the buffer is dithered on the CPU and enlarged to device pixels
 * by the 2D canvas (the old path, but with a bigger buffer and a gentler dither).
 */
export const AURORA_MIN_DIV = 2;
/** Never more buffer pixels than this with the GPU stage (a larger display raises the divisor instead; ~3 ms per repaint)... */
export const GPU_MAX_BUF_PX = 600_000;
/** ...or than this on the CPU fallback path. */
export const CPU_MAX_BUF_PX = 700_000;
/** Colours glide to a new theme (e.g. at a song change with album colours) over this long. */
const THEME_FADE_S = 1.6;
const REPAINT_S = 1 / 30; // the curtains move slowly: repaint at 30 Hz, composite every frame

/**
 * Buffer geometry for a layer of `w` x `h` CSS px at pixel ratio `dpr`. `ow` x `oh` is the size the buffer is enlarged
 * to (CSS px with the GPU stage, device px on the CPU path); `bw` x `bh` the buffer; `div` the enlargement factor.
 */
export function auroraBuffer(w: number, h: number, dpr: number, gpu: boolean): { bw: number; bh: number; ow: number; oh: number; div: number } {
  const k = gpu ? 1 : dpr;
  const ow = Math.max(1, Math.round(w * k));
  const oh = Math.max(1, Math.round(h * k));
  const div = Math.max(AURORA_MIN_DIV, Math.ceil(Math.sqrt((ow * oh) / (gpu ? GPU_MAX_BUF_PX : CPU_MAX_BUF_PX))));
  return { bw: Math.max(8, Math.ceil(ow / div)), bh: Math.max(8, Math.ceil(oh / div)), ow, oh, div };
}
const BASE = [0.27, 0.43, 0.6, 0.78] as const; // lower-edge height of each ribbon, fraction of the screen
const PHASE = [0.0, 2.4, 4.1, 5.6] as const;
const DIR = [1, -1, 1, -1] as const;
const KB = [1, 0.85, 0.75, 0.7] as const; // per-ribbon brightness (the lower ribbons are fainter)
const FREQ = [1, 1.19, 0.83, 1.33] as const; // per-ribbon fold frequency scale, so the ribbons are not copies of each other
const KNEE = 0.02;
/** Light profile across a ribbon, sampled in d = (lower edge - y) / height: 0 at the lower edge, 1 at the top. */
const D_MIN = -0.22;
const D_MAX = 1;
const LUT_N = 640;
const LUT_SCALE = (LUT_N - 1) / (D_MAX - D_MIN);
const GAIN = 2.4; // overall light gain (the profile peaks near 1)
const NOISE_N = 64;
/** How much the ray modulation applies at each height of the curtain: none at the lower edge, full from about a third of the way up. */
const RAY_W = new Float32Array(LUT_N).map((_v, i) => smoothstep(0.02, 0.4, D_MIN + i / LUT_SCALE));
const RAY_N = 256;

type Rgb = readonly [number, number, number];
type Stop = readonly [number, Rgb, number];

const hex = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const WHITE: Rgb = [255, 255, 255];
/** Brightened theme colour (the nebula's `brighten`): keeps the hue, lifts it to a luminous 0.45..1 range. Input linear 0..1, output 0..255. */
const glow = (c: Rgb): Rgb => {
  const m = Math.max(0.001, c[0], c[1], c[2]);
  return [255 * ((c[0] / m) * 0.55 + 0.45), 255 * ((c[1] / m) * 0.55 + 0.45), 255 * ((c[2] / m) * 0.55 + 0.45)];
};

/** Body / top colours of the four ribbons for a theme: the two swatch colours plus the nebula's mid and hot colours. */
export function auroraColours(th: Theme): { body: Rgb; top: Rgb }[] {
  const a = hex(th.swatch[0]);
  const b = hex(th.swatch[1]);
  const hot = glow(th.gas.hot);
  return [
    { body: a, top: b },
    { body: b, top: hot },
    { body: glow(th.gas.mid), top: a },
    { body: hot, top: b },
  ];
}

/**
 * Light across a ribbon as a smooth function of d (0 = lower edge, 1 = top): a soft bright lower
 * edge, the body colour, then the accent colour fading out upward, with a short soft falloff
 * below the edge. Stops are blended with a smoothstep, so there are no creases in the profile.
 * Returns r, g, b light (0..255, colour x alpha) per LUT entry.
 */
export function ribbonProfile(body: Rgb, top: Rgb): Float32Array {
  const edge = mix(body, WHITE, 0.42);
  const stops: Stop[] = [
    [D_MIN, body, 0],
    [-0.1, body, 0.12],
    [-0.03, mix(body, edge, 0.6), 0.6],
    [0.03, edge, 1],
    [0.1, mix(edge, body, 0.5), 0.88],
    [0.26, body, 0.7],
    [0.55, mix(body, top, 0.55), 0.36],
    [0.82, top, 0.12],
    [D_MAX, top, 0],
  ];
  const out = new Float32Array(LUT_N * 3);
  for (let i = 0; i < LUT_N; i++) {
    const d = D_MIN + i / LUT_SCALE;
    let j = 1;
    while (j < stops.length - 1 && d > stops[j]![0]) j++;
    const [d0, c0, a0] = stops[j - 1]!;
    const [d1, c1, a1] = stops[j]!;
    const t = smoothstep(0, 1, Math.min(1, Math.max(0, (d - d0) / (d1 - d0))));
    const al = a0 + (a1 - a0) * t;
    out[i * 3] = (c0[0] + (c1[0] - c0[0]) * t) * al;
    out[i * 3 + 1] = (c0[1] + (c1[1] - c0[1]) * t) * al;
    out[i * 3 + 2] = (c0[2] + (c1[2] - c0[2]) * t) * al;
  }
  return out;
}

/** Static triangular noise in [-1, 1] (interleaved-gradient based, tiled): dithers the 8-bit output so faint gradients don't contour. */
function makeNoise(): Float32Array {
  const ign = (x: number, y: number): number => {
    const v = 52.9829189 * ((0.06711056 * x + 0.00583715 * y) % 1);
    return v - Math.floor(v);
  };
  const n = new Float32Array(NOISE_N * NOISE_N);
  for (let y = 0; y < NOISE_N; y++) for (let x = 0; x < NOISE_N; x++) n[y * NOISE_N + x] = ign(x, y) + ign(y + 17, x + 5) - 1;
  return n;
}

/**
 * Aurora across the whole sky: four ribbons in the theme's colours (two swatch colours plus the
 * nebula's mid and hot colours). Each ribbon is a smooth field, not a row of strips: its lower
 * edge is a curve folded by slow travelling waves, and the light above it is a smooth function
 * of the height over that edge (a soft bright lower edge fading upward, see `ribbonProfile`).
 * The soft "ray" look is a very low-contrast, wide (many pixels) streak modulation that varies
 * smoothly across the sky, not per-pixel columns. The ribbons overlap additively and the centre
 * (lyrics) is dimmed a little. Bass lengthens and (slowly) brightens the curtains, mids deepen
 * and quicken the folds, treble adds a slow shimmer, beats send an eased ripple through the
 * folds and add a few percent of brightness. Everything is painted per pixel into a small
 * float buffer at 30 Hz (a few ms); a small WebGL pass enlarges it (bicubic) and dithers it to 8 bits per output pixel (a CPU
 * dither + the 2D canvas' bilinear scale is the fallback).
 * Brightness changes are slow (photosensitivity: nothing flashes).
 */
export class Aurora implements WeatherSim {
  w = 1;
  h = 1;
  private time = 0;
  /** Integrated fold phase (mids speed it up without jumps). */
  private flow = 0;
  /** Slowly eased loudness (0..1) that drives curtain brightness and height. */
  swell = 0;
  private intensity = 1.5;
  private sinceDraw = Infinity;
  private theme: Theme = getTheme(DEFAULT_THEME);
  /** The ribbon profiles being painted: the last theme's, easing into the new one's over THEME_FADE_S (no jump). */
  private luts: Float32Array[] = [];
  private lutTheme: string | null = null;
  private lutFrom: Float32Array[] = [];
  private lutTo: Float32Array[] = [];
  private lutMix = 1;
  private buf: HTMLCanvasElement | null = null;
  private g: CanvasRenderingContext2D | null = null;
  private img: ImageData | null = null;
  private acc = new Float32Array(0);
  private bufKey = "";
  private gpu: AuroraGpu | null = null;
  private gpuTried = false;
  private bw = 0;
  private bh = 0;
  private colYb = new Float32Array(0);
  private colInvH = new Float32Array(0);
  private colI = new Float32Array(0);
  private colRay = new Float32Array(0);
  private colCx = new Float32Array(0);
  private rowCy = new Float32Array(0);
  private readonly noise = makeNoise();
  /** Smooth random values for the wide ray modulation (wraps). */
  private readonly rays: Float32Array;
  /** Milliseconds the last repaint took (diagnostic). */
  lastPaintMs = 0;

  constructor(rand: Rand = Math.random) {
    this.rays = new Float32Array(RAY_N);
    for (let i = 0; i < RAY_N; i++) this.rays[i] = rand();
  }

  /** Smooth ray noise at fractional position `p` (smoothstep-interpolated value noise, wraps), 0..1. */
  private ray(p: number): number {
    const f = Math.floor(p);
    const i = ((f % RAY_N) + RAY_N) % RAY_N;
    const j = (i + 1) % RAY_N;
    const k = p - f;
    const s = k * k * (3 - 2 * k);
    return this.rays[i]! + (this.rays[j]! - this.rays[i]!) * s;
  }

  setIntensity(k: number): void {
    this.intensity = clampIntensity(k);
  }

  /** A new theme id eases the colours in (a theme object with the same id is ignored). */
  setTheme(theme: Theme): void {
    this.theme = theme;
  }

  resize(w: number, h: number): void {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.sinceDraw = Infinity;
  }

  reset(): void {
    this.flow = 0;
    this.swell = 0;
    this.sinceDraw = Infinity;
  }

  step(dt: number, a: WeatherAudio): void {
    this.time += dt;
    this.sinceDraw += dt;
    this.flow += dt * (0.6 + 1.2 * a.mids + (0.5 + 1.2 * a.boost) * a.beat);
    if (this.lutMix < 1) this.easeLuts(dt);
    // Slow swell: ~0.25 s attack, ~1.2 s release (a flash needs sub-300 ms swings).
    const target = Math.min(1, 0.6 * a.bass + 0.4 * a.energy);
    this.swell += (target - this.swell) * (1 - Math.exp(-dt / (target > this.swell ? 0.25 : 1.2)));
  }

  /** Blends the shown profiles from the previous theme's towards the new one's (in place, no allocation). */
  private easeLuts(dt: number): void {
    this.lutMix = Math.min(1, this.lutMix + dt / THEME_FADE_S);
    const e = smoothstep(0, 1, this.lutMix);
    for (let k = 0; k < this.luts.length; k++) {
      const out = this.luts[k]!;
      const from = this.lutFrom[k]!;
      const to = this.lutTo[k]!;
      for (let i = 0; i < out.length; i++) out[i] = from[i]! + (to[i]! - from[i]!) * e;
    }
  }

  /** Lower-edge height (fraction of the screen) of ribbon `k` at horizontal position `u` (0..1). Pure, for tests. */
  edge(k: number, u: number, a: WeatherAudio): number {
    const p = PHASE[k]!;
    const d = DIR[k]!;
    const f = this.flow;
    const q = u * FREQ[k]!;
    const fold =
      0.6 * Math.sin(q * 7.5 + f * 0.18 * d + p) +
      0.28 * Math.sin(q * 19 - f * 0.31 * d + p * 2) +
      (0.06 + 0.12 * a.mids) * Math.sin(q * 41 + f * 0.9 + p) +
      0.14 * (1 + 3 * a.boost) * a.beat * Math.sin(q * 27 - this.time * 3.2 + p);
    return BASE[k]! + 0.05 * fold * (1 + 0.5 * a.mids);
  }

  /** Overall curtain brightness factor (0..~1.4) for the current swell/beat/intensity. Pure, for tests. */
  brightness(a: WeatherAudio): number {
    return (0.55 + 0.3 * this.swell + 0.06 * a.beat) * (0.7 + 0.2 * clampIntensity(this.intensity));
  }

  private ensure(dpr: number): boolean {
    if (!this.gpuTried) {
      this.gpuTried = true;
      this.gpu = AuroraGpu.create();
    }
    if (this.gpu && !this.gpu.ok) {
      // context lost / upload failed: continue on the CPU path
      this.gpu.dispose();
      this.gpu = null;
      this.bufKey = "";
    }
    const gpu = this.gpu;
    if (!gpu && !this.buf) {
      this.buf = document.createElement("canvas");
      this.g = this.buf.getContext("2d");
    }
    if (!gpu && !this.g) return false;
    const { bw, bh, ow, oh } = auroraBuffer(this.w, this.h, dpr, !!gpu);
    const key = `${gpu ? "g" : "c"}${bw}x${bh}>${ow}x${oh}`;
    if (key !== this.bufKey) {
      this.bufKey = key;
      this.bw = bw;
      this.bh = bh;
      if (gpu) {
        gpu.resize(ow, oh);
        this.img = null;
      } else {
        const g = this.g!;
        this.buf!.width = bw;
        this.buf!.height = bh;
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = "high";
        this.img = g.createImageData(bw, bh);
      }
      this.acc = new Float32Array(bw * bh * 3);
      this.colYb = new Float32Array(bw);
      this.colInvH = new Float32Array(bw);
      this.colI = new Float32Array(bw);
      this.colRay = new Float32Array(bw);
      this.colCx = new Float32Array(bw);
      this.rowCy = new Float32Array(bh);
      // Centre dimming (lyrics): separable gaussian, 1 - 0.4 * cx(x) * cy(y).
      for (let x = 0; x < bw; x++) {
        const dx = ((x + 0.5) / bw - 0.5) / 0.3;
        this.colCx[x] = Math.exp(-dx * dx);
      }
      for (let y = 0; y < bh; y++) {
        const dy = ((y + 0.5) / bh - 0.5) / 0.22;
        this.rowCy[y] = Math.exp(-dy * dy);
      }
      this.sinceDraw = Infinity;
    }
    if (this.lutTheme !== this.theme.id) {
      this.lutTheme = this.theme.id;
      const next = auroraColours(this.theme).map((c) => ribbonProfile(c.body, c.top));
      if (this.luts.length === 0) {
        this.luts = next; // first paint: no previous colours to ease from
      } else {
        this.lutFrom = this.luts.map((l) => l.slice());
        this.lutTo = next;
        this.lutMix = 0;
      }
      this.sinceDraw = Infinity;
    }
    return true;
  }

  /** Releases the WebGL context (the layer unmounted). */
  dispose(): void {
    this.gpu?.dispose();
    this.gpu = null;
    this.gpuTried = true; // stay on the CPU path if painted again
    this.bufKey = "";
  }

  /** Paints all four ribbons into the float accumulator, then hands it to the GPU stage (or the CPU fallback). */
  private repaint(a: WeatherAudio): void {
    const t0 = performance.now();
    const bw = this.bw;
    const bh = this.bh;
    const acc = this.acc;
    const t = this.time;
    acc.fill(0);
    const reach = 0.8 + 0.3 * this.swell + (0.12 + 0.2 * a.boost) * a.beat;
    const bright = this.brightness(a) * GAIN;
    const colYb = this.colYb;
    const colInvH = this.colInvH;
    const colI = this.colI;
    const colRay = this.colRay;
    const colCx = this.colCx;
    const rowCy = this.rowCy;
    for (let k = 0; k < RIBBONS; k++) {
      const p = PHASE[k]!;
      const lut = this.luts[k]!;
      const kb = KB[k]! * bright;
      // The whole ribbon breathes very slowly (tens of seconds), so the sky never looks static.
      const breath = 0.8 + 0.2 * Math.sin(t * 0.07 + p * 3);
      const drift = t * 0.02 * DIR[k]!;
      // Per column: lower edge, height and light of the ribbon. Every term is a smooth function of u.
      for (let x = 0; x < bw; x++) {
        const u = (x + 0.5) / bw;
        // Where along the sky this ribbon is lit (drifts slowly), faded out at the screen edges.
        let e = smoothstep(-0.25, 0.6, 0.5 + 0.5 * Math.sin(u * 4.1 + t * 0.045 + p * 1.7));
        e *= 0.65 + 0.35 * Math.sin(u * 9.3 - t * 0.08 + p);
        e *= smoothstep(0, 0.07, u) * smoothstep(1, 0.93, u);
        // Rays: wide (about 1/25 of the sky), soft streaks that grow toward the top of the curtain (see RAY_W), +-30%,
        // drifting slowly; plus a slow treble shimmer (~0.3 Hz). Smooth in u, never per-pixel.
        const r = this.ray(u * 25 + k * 41 + drift * 6) * 0.6 + this.ray(u * 11 + k * 17 - drift * 4) * 0.4 - 0.5;
        colRay[x] = 0.6 * r;
        const shimmer = 1 + 0.12 * a.treble * Math.sin(u * 21 + t * 1.9 + p);
        const I = (e * (1 + 0.14 * r) * shimmer * kb * breath - KNEE) * (1 / (1 - KNEE));
        if (I <= 0.002) {
          colI[x] = 0;
          continue;
        }
        colI[x] = I;
        colYb[x] = this.edge(k, u, a) * bh;
        const H = bh * (0.12 + 0.09 * (0.5 + 0.5 * Math.sin(u * 5 + t * 0.07 + p))) * reach;
        colInvH[x] = 1 / H;
      }
      for (let x = 0; x < bw; x++) {
        const I = colI[x]!;
        if (I === 0) continue;
        const yb = colYb[x]!;
        const inv = colInvH[x]!;
        const cx = 0.4 * colCx[x]!;
        const ra = colRay[x]!;
        let y0 = Math.floor(yb - D_MAX / inv);
        let y1 = Math.ceil(yb - D_MIN / inv);
        if (y0 < 0) y0 = 0;
        if (y1 > bh - 1) y1 = bh - 1;
        for (let y = y0; y <= y1; y++) {
          let li = (((yb - y) * inv - D_MIN) * LUT_SCALE + 0.5) | 0;
          if (li < 0) li = 0;
          else if (li > LUT_N - 1) li = LUT_N - 1;
          const w = I * (1 - cx * rowCy[y]!) * (1 + ra * RAY_W[li]!);
          const o = (y * bw + x) * 3;
          li *= 3;
          acc[o] += lut[li]! * w;
          acc[o + 1] += lut[li + 1]! * w;
          acc[o + 2] += lut[li + 2]! * w;
        }
      }
    }

    if (this.gpu) this.gpu.render(acc, bw, bh);
    else this.finishOnCpu();
    this.lastPaintMs = performance.now() - t0;
  }

  /**
   * CPU fallback: float light -> premultiplied 8-bit with a light dither (a coarse buffer enlarged by the 2D canvas turns
   * strong noise into blocks, so it is kept to half a level); alpha follows the brightest channel (the canvas is a
   * transparent overlay: empty sky must stay fully transparent).
   */
  private finishOnCpu(): void {
    const bw = this.bw;
    const bh = this.bh;
    const acc = this.acc;
    const d = this.img!.data;
    const noise = this.noise;
    for (let y = 0; y < bh; y++) {
      const nrow = (y & (NOISE_N - 1)) * NOISE_N;
      for (let x = 0; x < bw; x++) {
        const i = y * bw + x;
        const o = i * 3;
        let r = acc[o]!;
        let g = acc[o + 1]!;
        let b = acc[o + 2]!;
        const q = i * 4;
        let m = r > g ? r : g;
        if (b > m) m = b;
        if (m < 0.5) {
          d[q] = d[q + 1] = d[q + 2] = d[q + 3] = 0;
          continue;
        }
        if (m > 200) {
          // soft shoulder instead of a hard clip: no flat, saturated patches
          const s = (200 + 55 * (1 - Math.exp(-(m - 200) / 55))) / m;
          r *= s;
          g *= s;
          b *= s;
          m *= s;
        }
        let a8 = m + 0.5 * noise[nrow + (x & (NOISE_N - 1))]!;
        if (a8 < 1) a8 = 1;
        // Unpremultiplied colour for the premultiplied light (r, g, b); the canvas premultiplies it again by a8.
        const kk = 255 / m;
        d[q] = Math.min(255, r * kk + 0.5);
        d[q + 1] = Math.min(255, g * kk + 0.5);
        d[q + 2] = Math.min(255, b * kk + 0.5);
        d[q + 3] = a8 > 255 ? 255 : a8 + 0.5;
      }
    }
    this.g!.putImageData(this.img!, 0, 0);
  }

  draw(ctx: CanvasRenderingContext2D, s: Sprites, fade: number, a: WeatherAudio): void {
    if (fade < 0.004 || !this.ensure(s.dpr)) return;
    if (this.sinceDraw >= REPAINT_S) {
      this.sinceDraw = 0;
      this.repaint(a);
    }
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = fade > 1 ? 1 : fade;
    ctx.drawImage((this.gpu ? this.gpu.canvas : this.buf)!, 0, 0, this.w, this.h);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }
}
