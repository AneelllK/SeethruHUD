import { useEffect, useRef } from "react";
import { mixHex, type Theme } from "../visualizer/themes";
import type { FrameBus } from "./usePulseDriver";
import { BoostEnvelope } from "./warp/boost";
import { MOTION, cameraRoll, follow, musicDrive, starSpeed, streakLength, vanishOffset } from "./warp/motion";
import { dprChanged, fitLayer, type LayerFit } from "./weather/fit";
import { bake, type Rgb } from "./weather/sprites";

/**
 * "Star trail": a continuous flight toward a vanishing point through a layered, streaking
 * starfield with passing, very faint gas clouds (theme colours). There is deliberately no glow at
 * the vanishing point: a radial gradient there read as a distant disc whose edge and size pulsed
 * with the bass, and on a 4K panel its 8-bit contour rings showed on black. It never
 * stalls: a brisk cruise speed is always on, the smoothed music drive (bass/mids/treble,
 * attack ~120 ms, release ~600 ms) lifts it continuously, and bass hits add an eased push
 * on top (warp/boost.ts) that blends into the cruise instead of starting a separate rush.
 * Streaks are proportional to speed and drawn as a faint long tail plus a brighter head
 * (motion-blur look); stars have per-star speed (parallax layers), a few take theme-coloured
 * tints; the camera drifts in a slow roll, the vanishing point orbits gently and nearer
 * stars swirl a little more than far ones (subtle tunnel twist). Distant stars are fixed-size
 * points (a hairline streak when they move fast); only the nearest layer is thicker.
 *
 * Canvas 2D at native DPR (max 2, see canvas.ts; drawn in CSS px), own rAF loop + timer
 * watchdog (WebKit withholds frames from overlay windows), keeps flying in silence. No
 * per-frame allocations: typed arrays for stars/clouds, sprites pre-rendered per theme,
 * streaks batched into a handful of paths. Every change is eased and no full-screen element
 * pulses, so there are no brightness flashes (photosensitivity).
 */

const STARS = 1100;
// Gas clouds are off: on pure black (screensaver, 4K panels) even very faint discs read as "circles". Set > 0 to bring them back.
const CLOUDS = 0;
const FRAME_MS = 1000 / 60;
const DEPTH_BUCKETS = 4;
const TINTS = 4; // white, pale theme light, theme A, theme B
const NEAR = 0.02;
const SWIRL = 0.22; // extra rotation (rad) of the nearest stars relative to the far ones
const KEY_SKIP = 255;

interface Sprites {
  clouds: HTMLCanvasElement[];
  tints: string[];
}

/**
 * Gas cloud sprite: alpha follows (1 - smoothstep(d))^2 over the radius, so it reaches 0 with zero slope (no visible rim,
 * unlike the piecewise-linear gradient this replaced) and is dithered per pixel (see weather/sprites.ts: no banding rings on black).
 */
function cloudSprite(size: number, rgb: Rgb, peak: number, seed: number): HTMLCanvasElement {
  const half = size / 2;
  return bake(size, size, seed, (x, y, out) => {
    const d = Math.min(1, Math.hypot(x + 0.5 - half, y + 0.5 - half) / half);
    const k = 1 - d * d * (3 - 2 * d);
    out[0] = rgb[0];
    out[1] = rgb[1];
    out[2] = rgb[2];
    out[3] = peak * k * k;
  });
}

const gasRgb = (v: readonly [number, number, number]): Rgb => [v[0] * 255, v[1] * 255, v[2] * 255];

function buildSprites(t: Theme, dpr: number): Sprites {
  const [a, b] = t.swatch;
  const S = Math.max(1, Math.min(2, dpr));
  const hot = gasRgb(t.gas.hot);
  const mid = gasRgb(t.gas.mid);
  const deep = gasRgb(t.gas.deep);
  return {
    clouds: [deep, mid, hot].map((g, i) => cloudSprite(Math.round(256 * S), g, i === 2 ? 0.3 : 0.4, 0x7110 + i)),
    tints: ["#ffffff", mixHex(b, "#ffffff", 0.55), mixHex(a, "#ffffff", 0.3), mixHex(b, "#ffffff", 0.2)],
  };
}

export function StarTrailLayer({ opacity, theme, bus }: { opacity: number; theme: Theme; bus: FrameBus }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const themeRef = useRef(theme);
  themeRef.current = theme;

  useEffect(() => {
    const cv = canvasRef.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;

    // Stars in a unit tunnel: x,y in world units, z depth (1 far .. NEAR), sp = per-star speed factor (parallax).
    const sx = new Float32Array(STARS);
    const sy = new Float32Array(STARS);
    const sz = new Float32Array(STARS);
    const sp = new Float32Array(STARS);
    const tint = new Uint8Array(STARS);
    // Screen-space segment per star, rebuilt each frame (head, tail) and its batch key (bucket * TINTS + tint).
    const hxA = new Float32Array(STARS);
    const hyA = new Float32Array(STARS);
    const txA = new Float32Array(STARS);
    const tyA = new Float32Array(STARS);
    const keyA = new Uint8Array(STARS);
    const cx = new Float32Array(CLOUDS);
    const cy = new Float32Array(CLOUDS);
    const cz = new Float32Array(CLOUDS);
    const ck = new Uint8Array(CLOUDS);
    const rnd = Math.random;
    const spawn = (i: number, z: number): void => {
      // Keep a small empty core so nothing sits still at the vanishing point.
      let x = 0;
      let y = 0;
      do {
        x = (rnd() * 2 - 1) * 1.9;
        y = (rnd() * 2 - 1) * 1.2;
      } while (x * x + y * y < 0.012);
      sx[i] = x;
      sy[i] = y;
      sz[i] = z;
      sp[i] = 0.65 + rnd() * 0.85;
      const r = rnd();
      tint[i] = r < 0.7 ? 0 : r < 0.82 ? 1 : r < 0.92 ? 2 : 3;
    };
    for (let i = 0; i < STARS; i++) spawn(i, NEAR + rnd() * (1 - NEAR));
    const spawnCloud = (i: number, z: number): void => {
      const ang = rnd() * Math.PI * 2;
      const rad = 0.35 + rnd() * 0.9;
      cx[i] = Math.cos(ang) * rad * 1.4;
      cy[i] = Math.sin(ang) * rad * 0.9;
      cz[i] = z;
      ck[i] = Math.floor(rnd() * 3);
    };
    for (let i = 0; i < CLOUDS; i++) spawnCloud(i, 0.15 + (i / CLOUDS) * 0.85);

    const fit: LayerFit = { w: 1, h: 1, dpr: 1 };
    fitLayer(cv, ctx, fit);
    let sprites = buildSprites(themeRef.current, fit.dpr);
    let spritesTheme = themeRef.current.id;
    let spritesDpr = fit.dpr;
    const boost = new BoostEnvelope();
    const onResize = (): void => void fitLayer(cv, ctx, fit);
    const ro = new ResizeObserver(onResize);
    ro.observe(cv);

    // Latest audio (the bus may go quiet: values relax to 0 on their own).
    let aBass = 0;
    let aMids = 0;
    let aTreble = 0;
    let aBeat = 0;
    let lastAudio = 0;
    const offBus = bus.add((r, _f, t) => {
      aBass = r.bass;
      aMids = r.mids;
      aTreble = r.treble;
      aBeat = r.beat;
      lastAudio = t;
    });

    let driveS = 0;
    let time = 0;
    let lastT = 0;
    let lastDraw = 0;
    const vo = { x: 0, y: 0 };

    const draw = (now: number): void => {
      if (now - lastDraw < FRAME_MS - 2) return;
      const dt = lastT ? Math.min(0.1, (now - lastT) / 1000) : FRAME_MS / 1000;
      lastT = lastDraw = now;
      time += dt;
      if (dprChanged(fit)) onResize();
      if (themeRef.current.id !== spritesTheme || fit.dpr !== spritesDpr) {
        spritesTheme = themeRef.current.id;
        spritesDpr = fit.dpr;
        sprites = buildSprites(themeRef.current, spritesDpr);
      }
      const { w, h, dpr } = fit;
      const stale = now - lastAudio > 250;
      const bass = stale ? 0 : aBass;
      const mids = stale ? 0 : aMids;
      const treble = stale ? 0 : aTreble;
      const beat = stale ? 0 : aBeat;
      boost.update(beat, bass, dt);
      const B = boost.level;
      driveS = follow(driveS, musicDrive(bass, mids, treble), dt, MOTION.attackTau, MOTION.releaseTau);

      // Motion: an always-on cruise, the smoothed drive and the eased beat push all add into one speed.
      const speed = starSpeed(driveS, B);
      const streak = streakLength(speed);
      vanishOffset(time, vo);
      const vx = w * (0.5 + vo.x);
      const vy = h * (0.45 + vo.y);
      const f = Math.min(w, h) * 0.55 * (1 + 0.05 * B + 0.03 * driveS);
      const roll = cameraRoll(time, driveS);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, w, h);

      // Gas clouds drifting past (slower than the stars: parallax), carried round by the camera roll.
      ctx.globalCompositeOperation = "lighter";
      const rc = Math.cos(roll);
      const rs = Math.sin(roll);
      for (let i = 0; i < CLOUDS; i++) {
        let z = cz[i]! - speed * 0.3 * dt;
        if (z <= 0.08) {
          spawnCloud(i, 1);
          z = 1;
        }
        cz[i] = z;
        const wx = cx[i]! * rc - cy[i]! * rs;
        const wy = cx[i]! * rs + cy[i]! * rc;
        const px = vx + (wx / z) * f * 0.6;
        const py = vy + (wy / z) * f * 0.6;
        const size = (f * 0.9) / z;
        // Fade in only once it is big and close (z < ~0.85), so no small, distant disc is ever visible; out as it gets near.
        const fin = Math.min(1, Math.max(0, (0.92 - z) / 0.3));
        const fade = fin * fin * (3 - 2 * fin) * Math.min(1, (z - 0.08) * 6);
        if (fade <= 0.01) continue;
        ctx.globalAlpha = 0.16 * fade;
        ctx.drawImage(sprites.clouds[ck[i]!]!, px - size / 2, py - size / 2, size, size);
      }

      // Stars: advance, project head and tail once per frame, then draw batched by depth bucket and tint.
      for (let i = 0; i < STARS; i++) {
        let z = sz[i]! - speed * sp[i]! * dt;
        if (z <= NEAR) {
          spawn(i, 1);
          z = 1;
        }
        sz[i] = z;
        const x = sx[i]!;
        const y = sy[i]!;
        // Head.
        let a = roll + SWIRL * (1 - z);
        let c = Math.cos(a);
        let s = Math.sin(a);
        const hx = vx + ((x * c - y * s) / z) * f;
        const hy = vy + ((x * s + y * c) / z) * f;
        if (hx < -60 || hx > w + 60 || hy < -60 || hy > h + 60) {
          sz[i] = NEAR; // off screen: recycle next frame
          keyA[i] = KEY_SKIP;
          continue;
        }
        // Tail: where the star was a moment ago (longer with speed and for fast layers), slightly less twisted.
        const tz = Math.min(1.2, z + streak * sp[i]!);
        a = roll + SWIRL * (1 - tz);
        c = Math.cos(a);
        s = Math.sin(a);
        hxA[i] = hx;
        hyA[i] = hy;
        txA[i] = vx + ((x * c - y * s) / tz) * f;
        tyA[i] = vy + ((x * s + y * c) / tz) * f;
        let b = Math.floor((1 - z) * DEPTH_BUCKETS);
        if (b >= DEPTH_BUCKETS) b = DEPTH_BUCKETS - 1;
        keyA[i] = b * TINTS + tint[i]!;
      }

      ctx.globalCompositeOperation = "source-over";
      ctx.lineCap = "round";
      for (let pass = 0; pass < 2; pass++) {
        // pass 0: the whole motion-blur tail, faint and thin; pass 1: the bright head part of the streak.
        const head = pass === 1;
        for (let key = 0; key < DEPTH_BUCKETS * TINTS; key++) {
          const b = (key / TINTS) | 0;
          const near = (b + 0.5) / DEPTH_BUCKETS; // 0 far .. 1 near
          // Fixed width for the far layers (they must not swell into discs with the music); only the nearest breathes a little.
          const lw = (0.6 + near * near * 2.0 * (1 + 0.15 * B * near)) * (head ? 1 : 0.65);
          const al = Math.min(0.9, 0.14 + near * 0.7) * (head ? 1 : 0.4);
          ctx.strokeStyle = sprites.tints[key % TINTS]!;
          ctx.lineWidth = lw;
          ctx.globalAlpha = al;
          ctx.beginPath();
          for (let i = 0; i < STARS; i++) {
            if (keyA[i] !== key) continue;
            const hx = hxA[i]!;
            const hy = hyA[i]!;
            const k = head ? 0.4 : 1;
            const ex = hx + (txA[i]! - hx) * k;
            const ey = hy + (tyA[i]! - hy) * k;
            ctx.moveTo(ex, ey);
            // A visible dot even when the streak is tiny.
            ctx.lineTo(hx + (hx === ex ? 0.01 : 0), hy);
          }
          ctx.stroke();
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
    };

    let raf = 0;
    let lastRaf = performance.now();
    const loop = (t: number): void => {
      lastRaf = performance.now();
      draw(t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    // Watchdog: WebKit can withhold animation frames from overlay windows.
    const watchdog = window.setInterval(() => {
      const now = performance.now();
      if (now - lastRaf > 120) draw(now);
    }, 33);

    return () => {
      cancelAnimationFrame(raf);
      clearInterval(watchdog);
      offBus();
      ro.disconnect();
    };
  }, [bus]);

  return <canvas ref={canvasRef} className="hud-layer hud-warp" style={{ opacity }} aria-hidden />;
}

/** Back-compat alias (src/visuals/builtins.tsx and the visualization id stay "warp"). */
export const WarpLayer = StarTrailLayer;
