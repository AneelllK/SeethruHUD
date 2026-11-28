import type { WeatherAudio } from "./audio";
import { alphaGain, centreFade, clampIntensity, sizeGain, targetCount, wrap, type Rand } from "./field";
import type { Sprites, WeatherSim } from "./types";

export const SNOW_CAP = 1500;
export const SNOW_PER_MPX = 210;
const MARGIN = 24;
const TAU = Math.PI * 2;
/** Depth above which flakes are drawn as crystals, and above which as out-of-focus discs. */
const CRYSTAL_Z = 0.68;
const BLUR_Z = 0.9;

/**
 * Snowfall in depth: far flakes are small, dim and slow, mid-depth ones larger
 * six-armed crystals turning slowly, near ones faster; the nearest few are drawn
 * as soft out-of-focus discs. `intensity` scales count, size and brightness. Each flake sways
 * on its own slow sine; mids widen the sway and add a curl ("swirl"), beats push
 * an eased wind gust through the whole field, energy speeds the fall slightly and
 * treble adds a gentle twinkle. Flakes are recycled: one that leaves the bottom
 * respawns above the top while its slot is within the active count.
 */
export class Snow implements WeatherSim {
  readonly x = new Float32Array(SNOW_CAP);
  readonly y = new Float32Array(SNOW_CAP);
  readonly z = new Float32Array(SNOW_CAP);
  private readonly ph = new Float32Array(SNOW_CAP);
  private readonly fr = new Float32Array(SNOW_CAP);
  readonly alive = new Uint8Array(SNOW_CAP);
  active = 0;
  w = 1;
  h = 1;
  private time = 0;
  private intensity = 1;

  constructor(private readonly rand: Rand = Math.random) {}

  setIntensity(k: number): void {
    this.intensity = clampIntensity(k);
    this.active = targetCount(this.w, this.h, SNOW_PER_MPX * this.intensity, SNOW_CAP, 40);
  }

  resize(w: number, h: number): void {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.active = targetCount(this.w, this.h, SNOW_PER_MPX * this.intensity, SNOW_CAP, 40);
    for (let i = 0; i < SNOW_CAP; i++) {
      if (!this.alive[i]) continue;
      this.x[i] = wrap(this.x[i]!, -MARGIN, this.w + MARGIN);
      if (this.y[i]! > this.h + MARGIN) this.y[i] = this.rand() * this.h;
    }
  }

  reset(): void {
    for (let i = 0; i < SNOW_CAP; i++) {
      if (i < this.active) this.spawn(i, this.rand() * (this.h + MARGIN) - MARGIN);
      else this.alive[i] = 0;
    }
  }

  private spawn(i: number, y: number): void {
    const r = this.rand;
    this.x[i] = r() * (this.w + 2 * MARGIN) - MARGIN;
    this.y[i] = y;
    this.z[i] = Math.pow(r(), 1.5); // more far flakes than near ones
    this.ph[i] = r() * TAU;
    this.fr[i] = 0.35 + r() * 0.9;
    this.alive[i] = 1;
  }

  step(dt: number, a: WeatherAudio): void {
    this.time += dt;
    const t = this.time;
    const wind = 0.2 * Math.sin(t * 0.05) + 0.1 * Math.sin(t * 0.13 + 1) + a.gust * 1.4;
    const sway = 0.45 + 1.1 * a.mids + 0.9 * a.boost * a.bass;
    const curl = a.mids * 26;
    const fall = 1 + 0.35 * a.energy + 0.2 * a.beat + a.boost * (1.4 * a.beat + 0.3 * a.bass);
    const { x, y, z, ph, fr, alive } = this;
    for (let i = 0; i < SNOW_CAP; i++) {
      if (!alive[i]) {
        // Stagger new flakes (when the active count grows) instead of dropping a line of them at once.
        if (i < this.active && this.rand() < dt * 1.5) this.spawn(i, -MARGIN - this.rand() * 40);
        continue;
      }
      const zi = z[i]!;
      const p = ph[i]!;
      const vy = (15 + 50 * zi) * fall;
      const vx =
        wind * (22 + 70 * zi) +
        Math.sin(t * fr[i]! + p) * (7 + 18 * zi) * sway +
        Math.cos(t * 0.6 + y[i]! * 0.006 + p) * curl * (0.3 + zi);
      x[i] = wrap(x[i]! + vx * dt, -MARGIN, this.w + MARGIN);
      y[i] = y[i]! + vy * dt;
      if (y[i]! > this.h + MARGIN) {
        if (i < this.active) this.spawn(i, -MARGIN - this.rand() * 30);
        else alive[i] = 0; // finishes its fall, then the slot rests
      }
    }
  }

  draw(ctx: CanvasRenderingContext2D, s: Sprites, fade: number, a: WeatherAudio): void {
    const { x, y, z, ph, fr, alive, w, h } = this;
    const t = this.time;
    const d = s.dpr;
    const sg = sizeGain(this.intensity);
    const ag = alphaGain(this.intensity);
    const lift = (1 + (0.15 + 0.25 * a.boost) * a.beat) * fade * ag;
    const sparkle = 0.4 * a.treble;
    for (let i = 0; i < SNOW_CAP; i++) {
      if (!alive[i]) continue;
      const zi = z[i]!;
      const xi = x[i]!;
      const yi = y[i]!;
      let alpha = (0.45 + 0.55 * zi) * centreFade(xi, yi, w, h, 0.5) * lift;
      alpha *= 1 + sparkle * Math.max(0, Math.sin(t * 2.2 + ph[i]! * 7));
      if (zi > CRYSTAL_Z && zi <= BLUR_Z) {
        // Mid-depth: a turning six-armed crystal (rotated about its own centre, no pixel snapping).
        const hs = (4 + (zi - CRYSTAL_Z) * 30) * sg;
        const ang = ph[i]! * 3 + t * (fr[i]! - 0.8) * 0.5;
        const c = Math.cos(ang) * d;
        const sn = Math.sin(ang) * d;
        ctx.setTransform(c, sn, -sn, c, xi * d, yi * d);
        ctx.globalAlpha = alpha > 1 ? 1 : alpha;
        ctx.drawImage(s.crystal, -hs, -hs, 2 * hs, 2 * hs);
        continue;
      }
      ctx.setTransform(d, 0, 0, d, 0, 0);
      let r: number;
      let img = s.flake;
      if (zi > BLUR_Z) {
        r = (4.5 + (zi - BLUR_Z) * 55) * sg; // up to ~10 px (x gain), out of focus
        alpha *= 0.42;
        img = s.flakeSoft;
      } else {
        r = (1.1 + zi * 3.2) * sg;
      }
      ctx.globalAlpha = alpha > 1 ? 1 : alpha;
      ctx.drawImage(img, xi - 2 * r, yi - 2 * r, 4 * r, 4 * r);
    }
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.globalAlpha = 1;
  }
}
