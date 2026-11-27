import { useEffect, useRef } from "react";
import type { Theme } from "../visualizer/themes";
import type { FrameBus } from "./usePulseDriver";
import { WeatherAudio } from "./weather/audio";
import { Aurora } from "./weather/aurora";
import { clampIntensity, INTENSITY_DEFAULT } from "./weather/field";
import { dprChanged, fitLayer, type LayerFit } from "./weather/fit";
import { Fireflies } from "./weather/fireflies";
import { Rain } from "./weather/rain";
import { Snow } from "./weather/snow";
import { buildSprites } from "./weather/sprites";
import type { WeatherSim } from "./weather/types";
import "./weather.css";

export type WeatherEffect = "off" | "snow" | "rain" | "fireflies" | "aurora";

export const WEATHER_EFFECTS: readonly { id: WeatherEffect; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "snow", label: "Snowfall" },
  { id: "rain", label: "Rain" },
  { id: "fireflies", label: "Fireflies" },
  { id: "aurora", label: "Aurora" },
];

type ActiveEffect = Exclude<WeatherEffect, "off">;

const FRAME_MS = 1000 / 60;
const WATCHDOG_MS = 250;
const FADE_IN = 0.7; // s, effect cross-fade (also on mount)
const FADE_OUT = 0.25;

function makeSim(id: ActiveEffect): WeatherSim {
  switch (id) {
    case "snow":
      return new Snow();
    case "rain":
      return new Rain();
    case "fireflies":
      return new Fireflies();
    case "aurora":
      return new Aurora();
  }
}

/**
 * Ambient, audio-reactive weather on a transparent Canvas 2D layer at native
 * DPR (max 2; see canvas.ts): the canvas backing store is dpr x the CSS size, the
 * context is pre-scaled so everything is drawn in CSS px, and the sprites are
 * baked at device resolution (rebuilt on theme or DPR change).
 * `intensity` (0.5..3, default 1.5; 1 = the original look) scales particle count,
 * size and brightness. `layer="visual"` stacks it like the other full-screen
 * visualizations (below the bars) instead of as an overlay effect.
 * It animates on its own rAF loop (capped at 60 fps) with a timer watchdog
 * (WebKit withholds frames from overlay windows) and also draws from the bus
 * callback when frames arrive, all gated to one draw per frame interval; the
 * bus only stores the latest conditioned values, so with no audio the weather
 * keeps drifting gently. Effect switches cross-fade without remounting; theme
 * changes rebuild the sprites. No per-frame allocations.
 */
export function WeatherLayer({
  effect,
  opacity,
  theme,
  bus,
  intensity = INTENSITY_DEFAULT,
  layer = "effect",
}: {
  effect: ActiveEffect;
  opacity: number;
  theme: Theme;
  bus: FrameBus;
  intensity?: number;
  layer?: "effect" | "visual";
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const effectRef = useRef(effect);
  effectRef.current = effect;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const intensityRef = useRef(intensity);
  intensityRef.current = clampIntensity(intensity);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const audio = new WeatherAudio();
    const sims: Partial<Record<ActiveEffect, WeatherSim>> = {};
    const simFor = (id: ActiveEffect): WeatherSim => (sims[id] ??= makeSim(id));
    const fit: LayerFit = { w: 1, h: 1, dpr: 1 };
    let appliedIntensity = intensityRef.current;
    const simFor2 = (id: ActiveEffect): WeatherSim => {
      const made = !sims[id];
      const sm = simFor(id);
      if (made) {
        sm.setIntensity?.(appliedIntensity);
        if (sm instanceof Aurora) sm.setTheme(themeRef.current);
      }
      return sm;
    };
    fitLayer(canvas, ctx, fit);
    let sprites = buildSprites(themeRef.current, fit.dpr);
    let spritesTheme = themeRef.current.id;
    let spritesDpr = fit.dpr;
    let current = effectRef.current;
    let sim = simFor2(current);
    let fade = 0;
    let lastDraw = -Infinity;
    let lastT = 0;

    const onResize = (): void => {
      fitLayer(canvas, ctx, fit);
      for (const id of Object.keys(sims) as ActiveEffect[]) sims[id]!.resize(fit.w, fit.h);
    };
    sim.resize(fit.w, fit.h);
    sim.reset();
    const ro = new ResizeObserver(onResize);
    ro.observe(canvas);
    window.addEventListener("resize", onResize);

    const render = (): void => {
      const now = performance.now();
      if (now - lastDraw < FRAME_MS - 2) return;
      const dt = lastT ? Math.min(0.1, Math.max(0, (now - lastT) / 1000)) : FRAME_MS / 1000;
      lastT = lastDraw = now;
      audio.step(dt, now);

      // Cross-fade: fade the old effect out, switch, fade the new one in.
      const want = effectRef.current;
      if (want !== current && fade < 0.02) {
        current = want;
        sim = simFor2(current);
        sim.resize(fit.w, fit.h);
        sim.reset();
      }
      if (dprChanged(fit)) onResize();
      if (intensityRef.current !== appliedIntensity) {
        appliedIntensity = intensityRef.current;
        for (const id of Object.keys(sims) as ActiveEffect[]) sims[id]!.setIntensity?.(appliedIntensity);
      }
      const target = want === current ? 1 : 0;
      fade += (target - fade) * (1 - Math.exp(-dt / (target > fade ? FADE_IN : FADE_OUT)));
      if (themeRef.current.id !== spritesTheme || fit.dpr !== spritesDpr) {
        spritesTheme = themeRef.current.id;
        spritesDpr = fit.dpr;
        sprites = buildSprites(themeRef.current, spritesDpr);
      }
      const au = sims.aurora;
      if (au instanceof Aurora) au.setTheme(themeRef.current);

      sim.step(dt, audio);
      ctx.setTransform(fit.dpr, 0, 0, fit.dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, fit.w, fit.h);
      sim.draw(ctx, sprites, fade, audio);
    };

    const off = bus.add((r, _frame, t) => {
      audio.feed(r, t);
      render();
    });
    let raf = 0;
    const loop = (): void => {
      raf = requestAnimationFrame(loop);
      render();
    };
    raf = requestAnimationFrame(loop);
    const watchdog = window.setInterval(() => {
      if (performance.now() - lastDraw > WATCHDOG_MS) render();
    }, WATCHDOG_MS);

    return () => {
      off();
      cancelAnimationFrame(raf);
      clearInterval(watchdog);
      ro.disconnect();
      window.removeEventListener("resize", onResize);
      for (const id of Object.keys(sims) as ActiveEffect[]) sims[id]!.dispose?.();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [bus]);

  return <canvas ref={canvasRef} className={`hud-layer hud-weather${layer === "visual" ? " hud-weather-visual" : ""}`} style={{ opacity }} aria-hidden />;
}
