import { useEffect, useRef } from "react";
import { debugLog } from "../lib/tauri";
import type { Reactive } from "../audio/reactive";
import type { Theme } from "../visualizer/themes";
import type { FrameBus } from "./usePulseDriver";
import { HUD_MAX_DPR } from "./canvas";

const FRAME_MS = 1000 / 30;
const WATCHDOG_MS = 250;
const PROBE_AFTER_MS = 4000;
const FPS_LOG_MS = 10_000;

/**
 * Full-screen nebula behind the lyrics, over a transparent canvas (only gas,
 * stars and dust add light; the desktop - or black in screensaver - shows
 * through). three.js is imported dynamically, so it only loads and holds a GL
 * context while the nebula is on; the runtime is disposed on unmount.
 *
 * The drawing buffer follows the screen's pixel ratio (max 2) so the dither, stars and gas
 * edges are native-resolution, not a 1x buffer stretched 2x on Retina.
 *
 * Rendering is driven by its own rAF loop plus a timer watchdog (WebKit may
 * withhold animation frames from an overlay window), reading the latest
 * conditioned audio the bus delivered.
 */
export function AmbientLayer({ opacity, edgeFocus, theme, bus }: { opacity: number; edgeFocus: number; theme: Theme; bus: FrameBus }) {
  const host = useRef<HTMLDivElement>(null);
  const edgeRef = useRef(edgeFocus);
  edgeRef.current = edgeFocus;
  const applyEdge = useRef<(() => void) | null>(null);
  useEffect(() => applyEdge.current?.(), [edgeFocus]);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const applyTheme = useRef<(() => void) | null>(null);
  useEffect(() => applyTheme.current?.(), [theme.id]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let cancelled = false;
    let cleanup: (() => void) | undefined;

    void Promise.all([import("../visualizer/core/VisualizerRuntime"), import("../visualizer/core/hudScenes")])
      .then(([{ VisualizerRuntime }, { HUD_SCENES }]) => {
        if (cancelled) return;
        const canvas = document.createElement("canvas");
        canvas.style.cssText = "display:block;width:100%;height:100%";
        el.appendChild(canvas);
        let runtime: InstanceType<typeof VisualizerRuntime>;
        try {
          runtime = new VisualizerRuntime(canvas, "nebula", HUD_MAX_DPR, {
            scenes: HUD_SCENES,
            transparent: true,
            preconditioned: true,
            ignoreHidden: true,
          });
        } catch (err) {
          canvas.remove();
          debugLog(`ambient: WebGL unavailable (${String(err)})`);
          return;
        }
        runtime.setWarmup(0);
        applyEdge.current = () => runtime.setEdgeFocus(edgeRef.current);
        applyEdge.current();
        applyTheme.current = () => runtime.setTheme(themeRef.current);
        applyTheme.current();
        debugLog(`ambient: start (nebula) hidden=${document.hidden} visibility=${document.visibilityState}`);

        const bands = { bass: 0, mids: 0, treble: 0 };
        let beat = 0;
        let sensitivity = 1;
        let warm = 0; // until the first audio frame: nothing has played yet, start from a calm field
        let lastRender = -Infinity;
        let frames = 0;
        let probed = false;
        const started = performance.now();
        let fpsSince = started;

        const render = (t: number): void => {
          lastRender = t;
          runtime.frame(bands, t, beat);
          frames++;
          if (!probed && t - started > PROBE_AFTER_MS) {
            probed = true;
            const { width, height } = runtime.size;
            const p = runtime.probe();
            debugLog(`ambient: canvas ${width}x${height} nonzero=${p.nonzero}/${p.total}`);
          }
          if (t - fpsSince >= FPS_LOG_MS) {
            debugLog(`ambient: fps ${((frames * 1000) / (t - fpsSince)).toFixed(1)}`);
            frames = 0;
            fpsSince = t;
          }
        };

        const off = bus.add((r: Reactive) => {
          if (r.sensitivity !== sensitivity) runtime.setReactivity((sensitivity = r.sensitivity));
          const w = r.warm ?? 1;
          if (w !== warm) runtime.setWarmup((warm = w));
          bands.bass = r.bass;
          bands.mids = r.mids;
          bands.treble = r.treble;
          beat = Math.max(beat, r.beat);
        });
        let raf = 0;
        const loop = (t: number): void => {
          raf = requestAnimationFrame(loop);
          if (t - lastRender >= FRAME_MS - 2) {
            render(t);
            beat = 0; // consumed: the processor decays its own impulse
          }
        };
        raf = requestAnimationFrame(loop);
        const watchdog = window.setInterval(() => {
          const t = performance.now();
          if (t - lastRender > WATCHDOG_MS) render(t);
        }, WATCHDOG_MS);

        cleanup = () => {
          applyEdge.current = null;
          applyTheme.current = null;
          off();
          cancelAnimationFrame(raf);
          clearInterval(watchdog);
          runtime.dispose();
          canvas.remove();
          debugLog("ambient: stop");
        };
      })
      .catch((err) => debugLog(`ambient: load failed ${String(err)}`));

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [bus]);

  return <div ref={host} className="hud-layer hud-ambient" style={{ opacity }} aria-hidden />;
}
