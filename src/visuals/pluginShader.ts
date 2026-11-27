/**
 * Pure helpers for shader plugins (docs/plugins/CONTRACT.md): the plugin data shape the Rust loader sends,
 * a defensive parser for it, and the fragment-shader source the HUD compiles. No DOM, no Tauri, no WebGL.
 */
import { MAX_PLUGIN_PARAMS, MAX_PLUGINS, PLUGIN_ID_RE, PLUGIN_PARAM_ID_RE } from "../settings/featureTypes";

export interface ShaderPluginParam {
  id: string;
  label: string;
  min: number;
  max: number;
  default: number;
  step: number;
}

/** One entry of `list_shader_plugins` (camelCase), plus `hash`, a fingerprint of everything the compiled program depends on. */
export interface ShaderPlugin {
  id: string;
  name: string;
  version: string | null;
  author: string | null;
  description: string | null;
  /** 0.25..1; scales the canvas DPR (which is capped at 1). */
  resolutionScale: number;
  params: ShaderPluginParam[];
  /** GLSL ES 3.00 source without `#version`, defining `mainImage`. Empty for an invalid plugin. */
  shader: string;
  /** One-line reason the plugin is invalid; null for a selectable plugin. */
  error: string | null;
  hash: string;
}

/** Uniforms the header declares for every plugin, in contract order (plus one `p_<paramId>` per param). */
export const HEADER_UNIFORMS = [
  "iResolution",
  "iTime",
  "uBass",
  "uMids",
  "uTreble",
  "uBeat",
  "uLevel",
  "uColorA",
  "uColorB",
  "uColorHot",
] as const;
export type HeaderUniform = (typeof HEADER_UNIFORMS)[number];

/** Opacity uniform of the wrapper main(); an app-private name, not part of the plugin API. */
export const OPACITY_UNIFORM = "avlOpacity";

/** The uniform name of a manifest param. */
export const paramUniform = (paramId: string): string => `p_${paramId}`;

/** 32-bit FNV-1a of a string, as 8 hex digits. */
export function hashString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** `#rrggbb` (or `#rgb`) as sRGB 0..1 components; black when malformed. */
export function hexToRgb01(hex: string): [number, number, number] {
  let h = hex.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.replace(/./g, (c) => c + c);
  if (!/^[0-9a-f]{6}$/i.test(h)) return [0, 0, 0];
  const n = parseInt(h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const VERTEX = `#version 300 es
void main() {
  // One oversized triangle covering the viewport.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
export const vertexSource = (): string => VERTEX;

/**
 * The contract header (uniform names exactly as listed) with the app's wrapper main(): it calls the plugin's
 * `mainImage`, takes its straight-alpha colour, applies the opacity, premultiplies and dithers to 8 bits
 * (floor(x + u), u in [0, 1): an unbiased +-0.5-level dither that keeps exact zeros at zero, so alpha 0
 * stays fully transparent). `#line 1` makes compiler errors carry the plugin file's own line numbers.
 */
export function buildFragmentSource(plugin: Pick<ShaderPlugin, "params" | "shader">): string {
  const params = plugin.params.map((p) => `uniform float ${paramUniform(p.id)};\n`).join("");
  const src = plugin.shader.replace(/^﻿/, "");
  return `#version 300 es
precision highp float;
uniform vec3  iResolution;
uniform float iTime;
uniform float uBass, uMids, uTreble;
uniform float uBeat;
uniform float uLevel;
uniform vec3  uColorA, uColorB, uColorHot;
${params}out vec4 fragColor;
void mainImage(out vec4 color, in vec2 fragCoord);
uniform float ${OPACITY_UNIFORM};
float avlNoise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec4 c = vec4(0.0);
  mainImage(c, gl_FragCoord.xy);
  c = clamp(c, 0.0, 1.0);
  float a = c.a * ${OPACITY_UNIFORM};
  // Faint tails fade to exact zero (no dither speckle or grey veil on the screensaver's black).
  a *= smoothstep(0.75 / 255.0, 3.0 / 255.0, a);
  vec3 rgb = c.rgb * a;
  vec2 p = gl_FragCoord.xy;
  float qa = min(floor(a * 255.0 + avlNoise(p + vec2(13.0, 71.0))), 255.0);
  vec3 q = floor(rgb * 255.0 + vec3(avlNoise(p), avlNoise(p + vec2(37.0, 17.0)), avlNoise(p + vec2(91.0, 53.0))));
  q = min(q, vec3(qa));
  fragColor = vec4(q, qa) / 255.0;
}
#line 1
${src}
`;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const optStr = (v: unknown): string | null => (typeof v === "string" ? v.slice(0, 200) : null);

function parseParams(v: unknown): ShaderPluginParam[] | null {
  if (!Array.isArray(v) || v.length > MAX_PLUGIN_PARAMS) return null;
  const out: ShaderPluginParam[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object") return null;
    const p = raw as Record<string, unknown>;
    if (typeof p.id !== "string" || !PLUGIN_PARAM_ID_RE.test(p.id) || out.some((q) => q.id === p.id)) return null;
    if (!isNum(p.min) || !isNum(p.max) || !isNum(p.default) || !(p.min < p.max)) return null;
    if (p.default < p.min || p.default > p.max) return null;
    const step = isNum(p.step) && p.step > 0 ? p.step : (p.max - p.min) / 100;
    const label = typeof p.label === "string" && p.label.length ? p.label.slice(0, 24) : p.id;
    out.push({ id: p.id, label, min: p.min, max: p.max, default: p.default, step });
  }
  return out;
}

/**
 * Validates the untrusted `list_shader_plugins` result. Entries with an `error` are kept (for the settings
 * panel); an entry the Rust side passed as valid but that breaks a contract rule here gets an error instead.
 * Duplicate ids keep the first; at most MAX_PLUGINS entries.
 */
export function parsePluginList(raw: unknown): ShaderPlugin[] {
  if (!Array.isArray(raw)) return [];
  const out: ShaderPlugin[] = [];
  for (const item of raw) {
    if (out.length >= MAX_PLUGINS) break;
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id || out.some((p) => p.id === o.id)) continue;
    const id = o.id.slice(0, 64);
    const name = typeof o.name === "string" && o.name.length ? o.name.slice(0, 40) : id;
    const scale = isNum(o.resolutionScale) ? Math.min(1, Math.max(0.25, o.resolutionScale)) : 1;
    let error = typeof o.error === "string" && o.error ? o.error.slice(0, 300) : null;
    const params = parseParams(o.params ?? []);
    const shader = typeof o.shader === "string" ? o.shader : "";
    if (!error) {
      if (!PLUGIN_ID_RE.test(id)) error = "invalid plugin id";
      else if (!params) error = "invalid params";
      else if (!shader.trim()) error = "empty shader";
    }
    const ps = error ? [] : params!;
    out.push({
      id,
      name,
      version: optStr(o.version),
      author: optStr(o.author),
      description: optStr(o.description),
      resolutionScale: scale,
      params: ps,
      shader: error ? "" : shader,
      error,
      hash: error ? "" : hashString(`${id}\n${JSON.stringify(ps)}\n${shader}`),
    });
  }
  return out;
}
