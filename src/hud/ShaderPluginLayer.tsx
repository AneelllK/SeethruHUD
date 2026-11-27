import { useEffect, useRef } from "react";
import { debugLog } from "../lib/tauri";
import { reportShaderCompile } from "../lib/shaderPlugins";
import { readPluginParam } from "../settings/hudSettings";
import type { Theme } from "../visualizer/themes";
import {
  buildFragmentSource,
  HEADER_UNIFORMS,
  hexToRgb01,
  OPACITY_UNIFORM,
  paramUniform,
  vertexSource,
  type HeaderUniform,
  type ShaderPlugin,
} from "../visuals/pluginShader";
import type { VisualProps } from "../visuals/registry";
import { WeatherAudio } from "./weather/audio";

const FRAME_MS = 1000 / 60;
const WATCHDOG_MS = 250;
/** Time constant of the colour glide to a new theme. */
const COLOUR_EASE_S = 0.4;

type Locations = Record<HeaderUniform, WebGLUniformLocation | null>;

interface Program {
  prog: WebGLProgram;
  vs: WebGLShader;
  fs: WebGLShader;
  loc: Locations;
  opacity: WebGLUniformLocation | null;
  params: (WebGLUniformLocation | null)[];
}

/** Compiles and links header + plugin source; on failure returns the info log (and frees what it made). */
function buildProgram(gl: WebGL2RenderingContext, plugin: ShaderPlugin): Program | string {
  const shader = (type: number, src: string): WebGLShader | string => {
    const s = gl.createShader(type);
    if (!s) return "createShader failed";
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) return s;
    const log = gl.getShaderInfoLog(s) || "compile failed";
    gl.deleteShader(s);
    return log;
  };
  const vs = shader(gl.VERTEX_SHADER, vertexSource());
  if (typeof vs === "string") return `vertex: ${vs}`;
  const fs = shader(gl.FRAGMENT_SHADER, buildFragmentSource(plugin));
  if (typeof fs === "string") {
    gl.deleteShader(vs);
    return fs;
  }
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return "createProgram failed";
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || "link failed";
    gl.deleteProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return `link: ${log}`;
  }
  const loc = {} as Locations;
  for (const u of HEADER_UNIFORMS) loc[u] = gl.getUniformLocation(prog, u);
  return {
    prog,
    vs,
    fs,
    loc,
    opacity: gl.getUniformLocation(prog, OPACITY_UNIFORM),
    params: plugin.params.map((p) => gl.getUniformLocation(prog, paramUniform(p.id))),
  };
}

/** Writes the theme's A / B swatch and gas.hot colours (0..1) into `out` (9 floats). */
function themeColours(t: Theme, out: Float32Array): void {
  out.set(hexToRgb01(t.swatch[0]), 0);
  out.set(hexToRgb01(t.swatch[1]), 3);
  out.set(t.gas.hot, 6);
}

/**
 * A shader plugin as a full-screen visualization (docs/plugins/CONTRACT.md): WebGL2, one full-screen triangle,
 * the plugin's `mainImage` wrapped by a main() that applies the opacity, premultiplies and dithers. The canvas
 * is transparent (premultiplied alpha) at min(devicePixelRatio, 1) x the manifest resolutionScale.
 * Audio arrives through the bus and is eased by the same WeatherAudio the aurora uses; it renders from its own
 * rAF loop plus a timer watchdog (WebKit withholds rAF from overlay windows) and from bus frames, gated to
 * one draw per frame interval. Nothing is allocated per frame. A compile / link error is logged, reported to
 * the plugin store (the HUD then shows Nebula, settings show "failed to compile") and nothing is drawn.
 */
export function ShaderPluginLayer({ opacity, theme, bus, settings, params }: VisualProps) {
  const plugin = params?.plugin as ShaderPlugin | undefined;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const live = useRef({ opacity, theme, settings });
  live.current.opacity = opacity;
  live.current.theme = theme;
  live.current.settings = settings;
  const pluginRef = useRef(plugin);
  pluginRef.current = plugin;

  useEffect(() => {
    const canvas = canvasRef.current;
    const p = pluginRef.current;
    if (!canvas || !p) return;
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "low-power",
    }) as WebGL2RenderingContext | null;
    if (!gl) {
      debugLog(`shader plugin ${p.id}: WebGL2 unavailable`);
      reportShaderCompile(p, "WebGL2 unavailable");
      return;
    }

    let program: Program | null = null;
    let lost = gl.isContextLost();
    const build = (): void => {
      const r = buildProgram(gl, p);
      if (typeof r === "string") {
        program = null;
        debugLog(`shader plugin ${p.id} failed to compile: ${r}`);
        reportShaderCompile(p, r);
        return;
      }
      program = r;
      reportShaderCompile(p, null);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.clearColor(0, 0, 0, 0);
    };
    if (!lost) build();

    const audio = new WeatherAudio();
    const colours = new Float32Array(9);
    const targetColours = new Float32Array(9);
    let coloursFor: string | null = null;
    const scale = p.resolutionScale;
    let w = 0;
    let h = 0;
    const fit = (): void => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1) * scale;
      const nw = Math.max(1, Math.round((canvas.clientWidth || window.innerWidth) * dpr));
      const nh = Math.max(1, Math.round((canvas.clientHeight || window.innerHeight) * dpr));
      if (nw === w && nh === h) return;
      w = canvas.width = nw;
      h = canvas.height = nh;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(canvas);
    window.addEventListener("resize", fit);

    const start = performance.now();
    let lastDraw = -Infinity;
    let lastT = 0;
    const render = (): void => {
      const now = performance.now();
      if (now - lastDraw < FRAME_MS - 2) return;
      const dt = lastT ? Math.min(0.1, Math.max(0, (now - lastT) / 1000)) : FRAME_MS / 1000;
      lastT = lastDraw = now;
      audio.step(dt, now);
      const prog = program;
      if (!prog || lost) return;
      const { opacity: op, theme: th, settings: s } = live.current;
      if (th.id !== coloursFor) {
        const first = coloursFor === null;
        coloursFor = th.id;
        themeColours(th, targetColours);
        if (first) colours.set(targetColours); // first frame: nothing to ease from
      }
      // A theme change (e.g. new album colours) glides in over ~1 s instead of switching in one frame.
      const k = 1 - Math.exp(-dt / COLOUR_EASE_S);
      for (let i = 0; i < 9; i++) colours[i] = colours[i]! + (targetColours[i]! - colours[i]!) * k;
      const { loc } = prog;
      gl.useProgram(prog.prog);
      gl.viewport(0, 0, w, h);
      gl.uniform3f(loc.iResolution, w, h, 1);
      gl.uniform1f(loc.iTime, (now - start) / 1000);
      gl.uniform1f(loc.uBass, audio.bass);
      gl.uniform1f(loc.uMids, audio.mids);
      gl.uniform1f(loc.uTreble, audio.treble);
      gl.uniform1f(loc.uBeat, Math.min(1, audio.beat / WeatherAudio.BEAT_CAP));
      gl.uniform1f(loc.uLevel, audio.energy);
      gl.uniform3f(loc.uColorA, colours[0]!, colours[1]!, colours[2]!);
      gl.uniform3f(loc.uColorB, colours[3]!, colours[4]!, colours[5]!);
      gl.uniform3f(loc.uColorHot, colours[6]!, colours[7]!, colours[8]!);
      gl.uniform1f(prog.opacity, op);
      for (let i = 0; i < p.params.length; i++) gl.uniform1f(prog.params[i] ?? null, readPluginParam(s.pluginParams, p.id, p.params[i]!));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const onLost = (e: Event): void => {
      e.preventDefault(); // allows webglcontextrestored
      lost = true;
      program = null; // its objects died with the context
      debugLog(`shader plugin ${p.id}: WebGL context lost`);
    };
    const onRestored = (): void => {
      lost = false;
      build();
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);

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
      window.removeEventListener("resize", fit);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      // The canvas (and its context) may be reused by the next plugin: free this plugin's objects only.
      const prog: Program | null = program;
      program = null;
      if (prog && !gl.isContextLost()) {
        gl.deleteProgram(prog.prog);
        gl.deleteShader(prog.vs);
        gl.deleteShader(prog.fs);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    };
  }, [bus, plugin?.id, plugin?.hash, plugin?.resolutionScale]);

  return <canvas ref={canvasRef} className="hud-layer" style={{ zIndex: 1, display: "block" }} aria-hidden />;
}
