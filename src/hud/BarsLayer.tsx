import { useEffect, useRef } from "react";
import { FFT_SIZE } from "../audio/AudioEngine";
import type { Reactive } from "../audio/reactive";
import type { HudSettings } from "../settings/hudSettings";
import type { Theme } from "../visualizer/themes";
import type { BarColor } from "../settings/featureTypes";
import type { Rgb } from "../lib/artwork";
import { fitCanvas, hudDpr } from "./canvas";
import { readBarConfig } from "./bars/config";
import { GlowStrip } from "./bars/glow";
import { barBounds, layoutSides, type SideLayout } from "./bars/layout";
import { addStops, buildPaint, isMultiColor, resolveBarColors, TEX, type Paint } from "./bars/paint";
import { BAR_COUNT, BarDynamics, BarResponder, lengthScale } from "./bars/response";
import type { FrameBus } from "./usePulseDriver";

const FRAME_MS = 1000 / 60;
const STALE_MS = 400; // no audio frame for this long: treat the input as silence so the bars fall instead of freezing
const WATCHDOG_MS = 250;
const WAVE_STOPS = 8;

// Stand-ins used until the first frame and whenever frames stop arriving.
const IDLE_SPECTRUM = new Uint8Array(FFT_SIZE / 2);
const IDLE_SAMPLE_RATE = 48000;
const IDLE_REACTIVE: Reactive = { bass: 0, mids: 0, treble: 0, beat: 0, spectrumGain: 1, sensitivity: 1, autoGain: true };

/**
 * Spectrum bars on a Canvas 2D layer, from up to two screen edges.
 *
 * - Audio -> heights: `bars/response.ts` (spectrum / balanced / weighted / wave / mirror), then fast-attack,
 *   eased-release dynamics with peak-hold caps (`BarDynamics`).
 * - Geometry: `bars/layout.ts` (depth, span, device-pixel-snapped bar edges, shortened bars at shared corners).
 * - Colour: the theme, or the current album's palette (`bars/paint.ts`); gradients are pre-rendered atlases that
 *   each bar blits a slice of, so a frame is a few dozen drawImage calls and no allocation.
 * - Sharpness: the canvas is backed at the real device pixel ratio (max 2, `fitCanvas`) and everything is drawn in
 *   CSS px. The glow (`bars/glow.ts`) is a halving pyramid of just the bar rows, added back additively.
 *
 * The layer owns its draw loop (rAF + timer watchdog, like the nebula and weather layers, all on
 * `performance.now()`); bus frames only deliver the latest audio and trigger an extra draw. So a remounted layer
 * always starts drawing, and if the audio engine stalls the bars decay to nothing rather than freezing.
 */
export function BarsLayer({
  settings,
  theme,
  mode,
  palette,
  bus,
}: {
  settings: HudSettings;
  /** Supplies the swatch gradient for mode "theme" (and the fallback while an album mode has no artwork). */
  theme: Theme;
  /** The colour mode, from the bars' colour source (settings `colors`; see barModeOf in settings/colors.ts). */
  mode: BarColor;
  /** The current song's album palette (null: none / not needed). */
  palette: readonly Rgb[] | null;
  bus: FrameBus;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cfg = readBarConfig(settings);
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const paletteRef = useRef<readonly Rgb[] | null>(palette);
  paletteRef.current = palette;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const responder = new BarResponder(BAR_COUNT);
    const dyn = new BarDynamics(BAR_COUNT);

    let layouts: SideLayout[] = [];
    let glows: GlowStrip[] = [];
    let paint: Paint | null = null;
    let waveFills: CanvasGradient[] = [];
    // What the cached layout / paint were built from.
    let lCfg: unknown = null;
    let lKey = "";
    let lW = 0;
    let lH = 0;
    let lDpr = 0;
    let pTheme = "";
    let pColor = "";
    let pPalette: readonly Rgb[] | null | undefined;
    let fillsDirty = true;

    let lastDraw = 0;
    let lastT = 0;
    let blank = true; // canvas currently holds nothing, so silence needs no clear/draw
    let w = 0;
    let h = 0;
    let dpr = 1;

    const latest: { r: Reactive | null; frame: { spectrum: Uint8Array; sampleRate: number } | null; at: number } = {
      r: null,
      frame: null,
      at: -Infinity,
    };

    const snap = (v: number): number => Math.round(v * dpr) / dpr;

    // ---- wave helpers (no allocation: results go through these two variables) ----
    let px = 0;
    let py = 0;
    const pt = (side: string, a: number, d: number): void => {
      if (side === "bottom") {
        px = a;
        py = h - d;
      } else if (side === "top") {
        px = a;
        py = d;
      } else if (side === "left") {
        px = d;
        py = a;
      } else {
        px = w - d;
        py = a;
      }
    };
    const depthAt = (L: SideLayout, lv: Float32Array, i: number, scale: number): number =>
      Math.min(L.reach, lv[i]! * L.reach * scale) * L.taper[i]!;
    const alongAt = (L: SideLayout, i: number): number => (L.p0[i]! + L.p1[i]!) / 2;

    /** Smooth curve through the per-bar depths, quadratic through midpoints. `fill` closes it down to the edge. */
    const trace = (L: SideLayout, lv: Float32Array, scale: number, fill: boolean): void => {
      const n = L.count;
      const s = L.side;
      ctx.beginPath();
      if (fill) {
        pt(s, alongAt(L, 0), 0);
        ctx.moveTo(px, py);
        pt(s, alongAt(L, 0), depthAt(L, lv, 0, scale));
        ctx.lineTo(px, py);
      } else {
        pt(s, alongAt(L, 0), depthAt(L, lv, 0, scale));
        ctx.moveTo(px, py);
      }
      for (let i = 0; i < n - 1; i++) {
        const a0 = alongAt(L, i);
        const a1 = alongAt(L, i + 1);
        const d0 = depthAt(L, lv, i, scale);
        const d1 = depthAt(L, lv, i + 1, scale);
        pt(s, a0, d0);
        const cx = px;
        const cy = py;
        pt(s, (a0 + a1) / 2, (d0 + d1) / 2);
        ctx.quadraticCurveTo(cx, cy, px, py);
      }
      pt(s, alongAt(L, n - 1), depthAt(L, lv, n - 1, scale));
      ctx.lineTo(px, py);
      if (fill) {
        pt(s, alongAt(L, n - 1), 0);
        ctx.lineTo(px, py);
        ctx.closePath();
      }
    };

    // ---- layout / paint caches ----
    const rebuildLayout = (): void => {
      const c = cfgRef.current;
      layouts = layoutSides(c.sides, w, h, c.depth, c.span, BAR_COUNT, dpr);
      // The canvas covers only the rows' area; drawing stays in window coordinates through the transform.
      const b = barBounds(layouts, w, h) ?? { x: 0, y: 0, w: 1, h: 1 };
      fitCanvas(canvas, null, b.w, b.h);
      canvas.style.left = `${b.x}px`;
      canvas.style.top = `${b.y}px`;
      ctx.setTransform(dpr, 0, 0, dpr, -b.x * dpr, -b.y * dpr);
      glows = layouts.map((L) => new GlowStrip(L.rect, dpr, b.x, b.y));
      lCfg = c;
      lKey = `${c.sides.join()}|${c.depth}|${c.span}`;
      lW = w;
      lH = h;
      lDpr = dpr;
      fillsDirty = true;
      ctx.clearRect(0, 0, w, h);
      blank = true;
    };

    const buildWaveFills = (p: Paint): void => {
      waveFills = layouts.map((L) => {
        let g: CanvasGradient;
        if (p.multi) {
          const first = L.horizontal ? L.p0[0]! : L.p1[0]!;
          const last = L.horizontal ? L.p1[L.count - 1]! : L.p0[L.count - 1]!;
          g = L.horizontal ? ctx.createLinearGradient(first, 0, last, 0) : ctx.createLinearGradient(0, first, 0, last);
          for (let j = 0; j <= WAVE_STOPS; j++) {
            g.addColorStop(j / WAVE_STOPS, p.colors.b[Math.round((j / WAVE_STOPS) * (L.count - 1))]!);
          }
        } else {
          const s = L.side;
          g =
            s === "bottom"
              ? ctx.createLinearGradient(0, h, 0, h - L.reach)
              : s === "top"
                ? ctx.createLinearGradient(0, 0, 0, L.reach)
                : s === "left"
                  ? ctx.createLinearGradient(0, 0, L.reach, 0)
                  : ctx.createLinearGradient(w, 0, w - L.reach, 0);
          addStops(g, 0, 1, p.colors.a[0]!, p.colors.b[0]!);
        }
        return g;
      });
      fillsDirty = false;
    };

    const step = (t: number): void => {
      if (t - lastDraw < FRAME_MS - 2) return;
      const live = latest.r !== null && latest.frame !== null && t - latest.at < STALE_MS;
      const r = live ? latest.r! : IDLE_REACTIVE;
      const spec = live ? latest.frame!.spectrum : IDLE_SPECTRUM;
      const sampleRate = latest.frame?.sampleRate ?? IDLE_SAMPLE_RATE;
      const dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : FRAME_MS / 1000;
      lastT = lastDraw = t;

      // Window size and DPR; the canvas itself is sized to the rows in rebuildLayout.
      const cw = Math.max(1, window.innerWidth);
      const ch = Math.max(1, window.innerHeight);
      if (cw !== w || ch !== h || hudDpr() !== dpr) {
        w = cw;
        h = ch;
        dpr = hudDpr();
      }
      const c = cfgRef.current;
      if (c !== lCfg || w !== lW || h !== lH || dpr !== lDpr) {
        if (`${c.sides.join()}|${c.depth}|${c.span}` !== lKey || w !== lW || h !== lH || dpr !== lDpr) rebuildLayout();
        else lCfg = c; // a settings object that changed only in fields the layout does not use
      }
      if (layouts.length === 0) {
        if (!blank) {
          ctx.clearRect(0, 0, w, h);
          blank = true;
        }
        return;
      }

      // Colours.
      const th = themeRef.current;
      const md = modeRef.current;
      const pal = paletteRef.current;
      if (!paint || th.id !== pTheme || md !== pColor || pal !== pPalette) {
        pTheme = th.id;
        pColor = md;
        pPalette = pal;
        const colors = resolveBarColors(th.swatch, md, pal, BAR_COUNT);
        paint = buildPaint(colors, BAR_COUNT, isMultiColor(md, pal));
        fillsDirty = true;
      }
      if (fillsDirty && c.response === "wave") buildWaveFills(paint);

      // Audio -> heights -> dynamics.
      const targets = responder.update(c.response, spec, sampleRate, FFT_SIZE, r, dt, live);
      dyn.step(targets, dt);
      const beatEnv = responder.beat;
      const scale = lengthScale(r.bass, beatEnv);
      const bright = Math.min(1, 0.72 + 0.28 * r.mids + 0.3 * beatEnv);
      const wave = c.response === "wave";

      let any = false;
      if (!blank) for (const L of layouts) ctx.clearRect(L.rect.x, L.rect.y, L.rect.w, L.rect.h);
      ctx.globalCompositeOperation = "source-over";

      for (let s = 0; s < layouts.length; s++) {
        const L = layouts[s]!;
        const reach = L.reach;
        if (wave) {
          let top = 0;
          for (let i = 0; i < L.count; i++) {
            const d = depthAt(L, dyn.level, i, scale);
            if (d > top) top = d;
          }
          if (top < 0.5) continue;
          any = true;
          ctx.globalAlpha = Math.min(1, 0.82 * bright);
          trace(L, dyn.level, scale, true);
          ctx.fillStyle = waveFills[s]!;
          ctx.fill();
          if (c.peaks) {
            trace(L, dyn.peak, scale, false);
            ctx.globalAlpha = Math.min(1, 0.85 * bright);
            ctx.strokeStyle = paint.cap[Math.floor(L.count / 2)]!;
            ctx.lineWidth = Math.max(1, L.capThick * 0.5);
            ctx.lineJoin = "round";
            ctx.stroke();
          }
          continue;
        }
        const side = L.side;
        for (let i = 0; i < L.count; i++) {
          const tp = L.taper[i]!;
          const lvl = dyn.level[i]!;
          const len = snap(Math.min(reach, lvl * reach * scale) * tp);
          const pLen = c.peaks ? snap(Math.min(reach, dyn.peak[i]! * reach * scale) * tp) : 0;
          if (len < 0.5 && pLen < 1) continue;
          any = true;
          const a0 = L.p0[i]!;
          const th = L.p1[i]! - a0;
          if (len >= 0.5) {
            ctx.globalAlpha = Math.min(1, (0.55 + 0.45 * lvl) * bright);
            const sl = Math.max(1, Math.min(1, len / reach) * 0.999 * TEX);
            if (side === "bottom") ctx.drawImage(paint.bottom, i, TEX - sl, 1, sl, a0, h - len, th, len);
            else if (side === "top") ctx.drawImage(paint.top, i, 0, 1, sl, a0, 0, th, len);
            else if (side === "left") ctx.drawImage(paint.left, 0, i, sl, 1, 0, a0, len, th);
            else ctx.drawImage(paint.right, TEX - sl, i, sl, 1, w - len, a0, len, th);
          }
          if (pLen > len + 1.5) {
            ctx.globalAlpha = Math.min(1, 0.9 * bright);
            ctx.fillStyle = paint.cap[i]!;
            const ct = L.capThick;
            if (side === "bottom") ctx.fillRect(a0, h - pLen - ct, th, ct);
            else if (side === "top") ctx.fillRect(a0, pLen, th, ct);
            else if (side === "left") ctx.fillRect(pLen, a0, ct, th);
            else ctx.fillRect(w - pLen - ct, a0, ct, th);
          }
        }
      }
      ctx.globalAlpha = 1;
      blank = !any;

      // Glow: reduce each row's region (before any glow is added back), then add the levels up.
      if (any) {
        const strength = Math.min(1, 0.3 + 0.6 * r.mids + 0.4 * beatEnv) * (wave ? 0.35 : 1);
        for (let s = 0; s < glows.length; s++) glows[s]!.downsample(canvas);
        ctx.globalCompositeOperation = "lighter";
        for (let s = 0; s < glows.length; s++) glows[s]!.add(ctx, strength);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
      }
    };

    const off = bus.add((r, f) => {
      latest.r = r;
      latest.frame = f;
      latest.at = performance.now();
      step(latest.at);
    });
    let raf = 0;
    const loop = (): void => {
      raf = requestAnimationFrame(loop);
      step(performance.now());
    };
    raf = requestAnimationFrame(loop);
    const watchdog = window.setInterval(() => {
      const t = performance.now();
      if (t - lastDraw > WATCHDOG_MS) step(t);
    }, WATCHDOG_MS);

    return () => {
      off();
      cancelAnimationFrame(raf);
      clearInterval(watchdog);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [bus]);

  return <canvas ref={canvasRef} className="hud-layer hud-bars" style={{ opacity: cfg.opacity }} aria-hidden />;
}
