import type { WeatherAudio } from "./audio";
import { alphaGain, centreFade, clampIntensity, sizeGain, targetCount, wrap, type Rand } from "./field";
import type { Sprites, WeatherSim } from "./types";

export const FLY_CAP = 300;
export const FLY_PER_MPX = 26;
const MARGIN = 60;
const TAU = Math.PI * 2;
const PALETTE = 3;

/**
 * Fireflies and bokeh: glowing motes wander on smooth, self-steering paths and
 * are gently pushed away from the centre of the screen (where the lyrics are).
 * Each one glows on its own slow cycle (2.5-6 s, long dark, soft rise: never a
 * blink); bass swells every glow, beats kick a random share of them brighter
 * (through the eased beat envelope), mids speed up the wandering. The farthest
 * ones are drawn as large faint out-of-focus discs. Drawn additively.
 */
export class Fireflies implements WeatherSim {
  readonly x = new Float32Array(FLY_CAP);
  readonly y = new Float32Array(FLY_CAP);
  readonly z = new Float32Array(FLY_CAP);
  private readonly hd = new Float32Array(FLY_CAP); // heading, rad
  private readonly ph = new Float32Array(FLY_CAP);
  private readonly bf = new Float32Array(FLY_CAP); // glow cycle, rad/s
  private readonly ks = new Float32Array(FLY_CAP); // beat sensitivity
  readonly vis = new Float32Array(FLY_CAP); // eased presence 0..1 (fade in/out when the count changes)
  private readonly ci = new Uint8Array(FLY_CAP);
  active = 0;
  w = 1;
  h = 1;
  private time = 0;
  private intensity = 1;

  constructor(private readonly rand: Rand = Math.random) {}

  setIntensity(k: number): void {
    this.intensity = clampIntensity(k);
    this.resize(this.w, this.h);
  }

  resize(w: number, h: number): void {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    const before = this.active;
    this.active = targetCount(this.w, this.h, FLY_PER_MPX * this.intensity, FLY_CAP, 12);
    for (let i = 0; i < FLY_CAP; i++) {
      if (i >= before && i < this.active) this.spawn(i);
      this.x[i] = wrap(this.x[i]!, -MARGIN, this.w + MARGIN);
      this.y[i] = wrap(this.y[i]!, -MARGIN, this.h + MARGIN);
    }
  }

  reset(): void {
    for (let i = 0; i < FLY_CAP; i++) {
      this.spawn(i);
      this.vis[i] = 0;
    }
  }

  private spawn(i: number): void {
    const r = this.rand;
    this.x[i] = r() * this.w;
    this.y[i] = r() * this.h;
    this.z[i] = r();
    this.hd[i] = r() * TAU;
    this.ph[i] = r() * TAU;
    this.bf[i] = TAU / (2.5 + r() * 3.5);
    this.ks[i] = r() < 0.4 ? 0.5 + r() * 0.5 : r() * 0.2;
    this.ci[i] = Math.floor(r() * PALETTE) % PALETTE;
  }

  /** Glow level of fly `i` (0..1) at the current time, before audio. */
  glowOf(i: number): number {
    const c = 0.5 - 0.5 * Math.cos(this.time * this.bf[i]! + this.ph[i]!);
    return 0.1 + 0.9 * c * c * c;
  }

  step(dt: number, a: WeatherAudio): void {
    this.time += dt;
    const t = this.time;
    const { x, y, z, hd, ph, vis, w, h } = this;
    const pace = 1 + 0.9 * a.mids + 0.8 * a.boost * a.bass;
    const visK = 1 - Math.exp(-dt / 1.2);
    for (let i = 0; i < FLY_CAP; i++) {
      vis[i] = vis[i]! + ((i < this.active ? 1 : 0) - vis[i]!) * visK;
      if (vis[i]! < 0.002 && i >= this.active) continue;
      const zi = z[i]!;
      const p = ph[i]!;
      hd[i] = hd[i]! + (Math.sin(t * 0.37 + p) * 1.1 + Math.sin(t * 1.3 + p * 3) * 0.45 * pace) * dt;
      const sp = (9 + 20 * zi) * pace;
      let vx = Math.cos(hd[i]!) * sp;
      let vy = Math.sin(hd[i]!) * sp * 0.7 - (2 + 4 * zi);
      // Soft push out of the central ellipse.
      const dx = (x[i]! / w - 0.5) / 0.3;
      const dy = (y[i]! / h - 0.5) / 0.22;
      const g = Math.exp(-(dx * dx + dy * dy));
      vx += dx * g * 55;
      vy += dy * g * 40;
      x[i] = wrap(x[i]! + vx * dt, -MARGIN, w + MARGIN);
      y[i] = wrap(y[i]! + vy * dt, -MARGIN, h + MARGIN);
    }
  }

  draw(ctx: CanvasRenderingContext2D, s: Sprites, fade: number, a: WeatherAudio): void {
    const { x, y, z, ks, vis, ci, w, h } = this;
    const d = s.dpr;
    const sg = sizeGain(this.intensity);
    const ag = alphaGain(this.intensity);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < FLY_CAP; i++) {
      const v = vis[i]! * fade;
      if (v < 0.004) continue;
      const zi = z[i]!;
      const xi = x[i]!;
      const yi = y[i]!;
      let g = this.glowOf(i) + 0.3 * a.bass + (ks[i]! + 0.5 * a.boost) * a.beat;
      if (g > 1) g = 1;
      const cf = centreFade(xi, yi, w, h, 0.6);
      if (zi < 0.14) {
        // Far: big faint bokeh disc.
        const r = (26 + 95 * (0.14 - zi)) * (0.9 + 0.2 * a.bass) * (0.8 + 0.2 * sg);
        const alpha = (0.1 + 0.14 * g) * v * cf * ag;
        ctx.globalAlpha = alpha > 1 ? 1 : alpha;
        ctx.drawImage(s.bokeh[ci[i]!]!, xi - r, yi - r, 2 * r, 2 * r);
        continue;
      }
      const r = (6 + 12 * zi) * (0.75 + 0.35 * g + 0.3 * a.bass) * sg;
      const alpha = (0.2 + 0.8 * g) * v * cf * Math.min(1.5, ag);
      ctx.globalAlpha = alpha > 1 ? 1 : alpha;
      ctx.drawImage(s.glow[ci[i]!]!, xi - 2 * r, yi - 2 * r, 4 * r, 4 * r);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }
}
