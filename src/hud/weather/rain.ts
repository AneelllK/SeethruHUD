import type { WeatherAudio } from "./audio";
import { alphaGain, centreFade, clampIntensity, sizeGain, targetCount, wrap, type Rand } from "./field";
import { SHEEN_H } from "./sprites";
import type { Sprites, WeatherSim } from "./types";

export const RAIN_CAP = 2000;
export const RAIN_PER_MPX = 260;
export const SPLASH_CAP = 192;
/** Fraction of the full drop count that keeps falling in silence (a light drizzle). */
export const RAIN_IDLE = 0.4;
const SPLASH_ATTACK = 0.05; // s, eased ring fade-in

/**
 * Slanted rain in depth. The number of falling drops follows the (slowly eased)
 * energy, from a drizzle in silence to a downpour; speed and streak length rise
 * with energy, mids and beats lean the slant (wind gust). Near drops land on the
 * bottom edge with small eased splash rings; each beat onset adds a burst of
 * splashes along the bottom, and a faint wet sheen glows along the bottom edge.
 * `intensity` scales drop count, thickness, brightness and splashes. Drops are
 * recycled through a fixed pool.
 */
export class Rain implements WeatherSim {
  readonly x = new Float32Array(RAIN_CAP);
  readonly y = new Float32Array(RAIN_CAP);
  readonly z = new Float32Array(RAIN_CAP);
  private readonly gy = new Float32Array(RAIN_CAP); // landing height
  readonly alive = new Uint8Array(RAIN_CAP);
  readonly sx = new Float32Array(SPLASH_CAP);
  readonly sy = new Float32Array(SPLASH_CAP);
  readonly sAge = new Float32Array(SPLASH_CAP);
  private readonly sLife = new Float32Array(SPLASH_CAP);
  private readonly sSize = new Float32Array(SPLASH_CAP);
  private readonly sStr = new Float32Array(SPLASH_CAP);
  readonly sAlive = new Uint8Array(SPLASH_CAP);
  private sCursor = 0;
  /** Full-intensity drop count for this screen size. */
  full = 0;
  /** Drops currently allowed to (re)spawn. */
  active = 0;
  w = 1;
  h = 1;
  private time = 0;
  private slant = 0.12;
  private speedK = 1;
  private lastBeats = -1;
  private intensity = 1;
  private pattern: CanvasPattern | null = null;
  private patternSrc: HTMLCanvasElement | null = null;
  private patternDpr = 0;

  constructor(private readonly rand: Rand = Math.random) {}

  setIntensity(k: number): void {
    this.intensity = clampIntensity(k);
    this.recount();
  }

  private recount(): void {
    this.full = targetCount(this.w, this.h, RAIN_PER_MPX * this.intensity, RAIN_CAP, 60);
    this.active = Math.min(this.active || Math.round(this.full * RAIN_IDLE), this.full);
  }

  resize(w: number, h: number): void {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.full = targetCount(this.w, this.h, RAIN_PER_MPX * this.intensity, RAIN_CAP, 60);
    this.active = Math.min(this.active || Math.round(this.full * RAIN_IDLE), this.full);
    for (let i = 0; i < RAIN_CAP; i++) if (this.alive[i]) this.x[i] = wrap(this.x[i]!, -this.span(), this.w);
  }

  private span(): number {
    return this.h * 0.45; // drops spawn this far left of the screen so the slant still covers the left edge
  }

  reset(): void {
    this.active = Math.round(this.full * RAIN_IDLE);
    for (let i = 0; i < RAIN_CAP; i++) {
      if (i < this.active) this.spawn(i, this.rand() * this.h);
      else this.alive[i] = 0;
    }
    this.sAlive.fill(0);
    this.lastBeats = -1;
  }

  private spawn(i: number, y: number): void {
    const r = this.rand;
    this.x[i] = r() * (this.w + this.span()) - this.span();
    this.y[i] = y;
    const z = Math.pow(r(), 1.3);
    this.z[i] = z;
    this.gy[i] = z > 0.55 ? this.h - r() * this.h * 0.035 : this.h + 120;
    this.alive[i] = 1;
  }

  /** Starts a splash ring; reuses a free slot, else the next slot in rotation (oldest-ish). */
  splash(x: number, y: number, size: number, strength: number, life: number): void {
    let k = -1;
    for (let n = 0; n < SPLASH_CAP; n++) {
      const j = (this.sCursor + n) % SPLASH_CAP;
      if (!this.sAlive[j]) {
        k = j;
        break;
      }
    }
    if (k < 0) k = this.sCursor;
    this.sCursor = (k + 1) % SPLASH_CAP;
    this.sx[k] = x;
    this.sy[k] = y;
    this.sAge[k] = 0;
    this.sLife[k] = life;
    this.sSize[k] = size;
    this.sStr[k] = strength;
    this.sAlive[k] = 1;
  }

  step(dt: number, a: WeatherAudio): void {
    this.time += dt;
    const t = this.time;
    const idle = RAIN_IDLE * (1 - 0.4 * a.boost);
    this.active = Math.min(this.full, Math.round(this.full * Math.min(1, idle + (1 - idle) * a.energy)));
    this.slant = 0.1 + 0.05 * Math.sin(t * 0.04) + a.gust * 0.22 + a.mids * 0.05;
    this.speedK = 0.8 + 0.45 * a.energy + (0.15 + 0.6 * a.boost) * a.beat;
    const { x, y, z, gy, alive } = this;
    for (let i = 0; i < RAIN_CAP; i++) {
      if (!alive[i]) {
        if (i < this.active && this.rand() < dt * 3) this.spawn(i, -this.rand() * this.h * 0.25 - 20);
        continue;
      }
      const zi = z[i]!;
      const v = (650 + 850 * zi) * this.speedK;
      y[i] = y[i]! + v * dt;
      x[i] = x[i]! + this.slant * v * dt;
      if (y[i]! >= gy[i]!) {
        if (zi > 0.55 && this.rand() < 0.3 + 0.1 * Math.min(2, this.intensity)) this.splash(x[i]!, gy[i]!, (3 + 7 * zi) * sizeGain(this.intensity), 0.4 + 0.3 * zi, 0.35 + 0.2 * this.rand());
        if (i < this.active) this.spawn(i, -this.rand() * 60 - 20);
        else alive[i] = 0;
      }
    }
    // A burst of splashes along the bottom on each beat onset.
    if (this.lastBeats < 0) this.lastBeats = a.beats;
    if (a.beats !== this.lastBeats) {
      this.lastBeats = a.beats;
      // Raised Reactivity: a burst of extra drops already in the upper screen, so the downpour lands on the beat
      // (drops respawning above the screen would only show up ~0.5 s later). Spare slots die when they land.
      if (a.boost > 0.01) {
        let extra = Math.round(this.full * 0.18 * a.boost);
        for (let i = 0; i < this.full && extra > 0; i++) {
          if (alive[i]) continue;
          this.spawn(i, this.rand() * this.h * 0.35);
          extra--;
        }
      }
      const n = Math.round((6 + 6 * a.energy) * (1 + a.boost) * Math.min(2.5, this.intensity));
      for (let k = 0; k < n; k++) {
        this.splash(this.rand() * this.w, this.h - this.rand() * this.h * 0.03, (7 + this.rand() * 10) * sizeGain(this.intensity), 0.55 + 0.25 * this.rand(), 0.5 + 0.25 * this.rand());
      }
    }
    for (let k = 0; k < SPLASH_CAP; k++) {
      if (!this.sAlive[k]) continue;
      this.sAge[k] = this.sAge[k]! + dt;
      if (this.sAge[k]! >= this.sLife[k]!) this.sAlive[k] = 0;
    }
  }

  draw(ctx: CanvasRenderingContext2D, s: Sprites, fade: number, a: WeatherAudio): void {
    const { x, y, z, alive, w, h } = this;
    const slant = this.slant;
    const d = s.dpr;
    const sg = sizeGain(this.intensity);
    const ag = alphaGain(this.intensity);
    const lift = (0.9 + 0.2 * a.beat) * fade * ag;

    this.drawSheen(ctx, s, (0.5 + 0.5 * a.energy) * Math.min(1, 0.55 * ag) * fade);

    // Skew so a vertical sprite becomes a streak along the fall direction: x' = x + slant * y.
    ctx.setTransform(d, 0, d * slant, d, 0, 0);
    for (let i = 0; i < RAIN_CAP; i++) {
      if (!alive[i]) continue;
      const zi = z[i]!;
      const xi = x[i]!;
      const yi = y[i]!;
      if (xi < -40 || xi > w + 40) continue;
      const len = (650 + 850 * zi) * this.speedK * 0.042 * (0.85 + 0.15 * sg);
      const wd = (1.5 + zi * 2.2) * (0.8 + 0.2 * sg);
      const alpha = (0.26 + 0.5 * zi) * centreFade(xi, yi, w, h, 0.55) * lift;
      ctx.globalAlpha = alpha > 1 ? 1 : alpha;
      ctx.drawImage(s.streak, xi - slant * yi - wd / 2, yi - len, wd, len);
    }
    ctx.setTransform(d, 0, 0, d, 0, 0);

    ctx.strokeStyle = s.splash;
    ctx.fillStyle = s.splash;
    ctx.lineWidth = 1 + 0.25 * sg;
    const dot = 1.5 * (0.8 + 0.2 * sg);
    for (let k = 0; k < SPLASH_CAP; k++) {
      if (!this.sAlive[k]) continue;
      const p = this.sAge[k]! / this.sLife[k]!;
      const out = 1 - (1 - p) * (1 - p); // ease-out
      const rx = this.sSize[k]! * (0.25 + 0.75 * out);
      const att = this.sAge[k]! < SPLASH_ATTACK ? this.sAge[k]! / SPLASH_ATTACK : 1;
      const alpha = this.sStr[k]! * att * (1 - p) * (1 - p) * fade * 0.75 * Math.min(1.4, ag);
      if (alpha < 0.01) continue;
      ctx.globalAlpha = alpha > 1 ? 1 : alpha;
      ctx.beginPath();
      ctx.ellipse(this.sx[k]!, this.sy[k]!, rx, rx * 0.24, 0, 0, Math.PI * 2);
      ctx.stroke();
      // Two droplets thrown up and out.
      const hop = Math.sin(p * Math.PI) * this.sSize[k]! * 0.9;
      ctx.fillRect(this.sx[k]! - rx * 0.7 - dot / 2, this.sy[k]! - hop - dot / 2, dot, dot);
      ctx.fillRect(this.sx[k]! + rx * 0.6 - dot / 2, this.sy[k]! - hop * 0.8 - dot / 2, dot, dot);
    }
    ctx.globalAlpha = 1;
  }

  /** Faint wet glow along the bottom edge (a dithered, repeat-x pattern so a gradient never bands on black). */
  private drawSheen(ctx: CanvasRenderingContext2D, s: Sprites, alpha: number): void {
    if (alpha < 0.01 || typeof DOMMatrix === "undefined") return;
    const d = s.dpr;
    if (this.patternSrc !== s.sheen || this.patternDpr !== d) {
      this.pattern = ctx.createPattern(s.sheen, "repeat-x");
      this.pattern?.setTransform(new DOMMatrix([1 / d, 0, 0, 1 / d, 0, 0]));
      this.patternSrc = s.sheen;
      this.patternDpr = d;
    }
    if (!this.pattern) return;
    ctx.setTransform(d, 0, 0, d, 0, (this.h - SHEEN_H) * d);
    ctx.globalAlpha = alpha > 1 ? 1 : alpha;
    ctx.fillStyle = this.pattern;
    ctx.fillRect(0, 0, this.w, SHEEN_H);
    ctx.setTransform(d, 0, 0, d, 0, 0);
  }
}
