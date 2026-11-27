import { describe, expect, it } from "vitest";
import { buildFragmentSource, HEADER_UNIFORMS, hashString, hexToRgb01, OPACITY_UNIFORM, parsePluginList, type ShaderPlugin } from "./pluginShader";
import { getVisual, visualsVersion } from "./registry";
import { syncPluginModules } from "./pluginVisual";

const rust = (over: Record<string, unknown> = {}) => ({
  id: "pulse-rings",
  name: "Pulse rings",
  version: "1.0.0",
  author: null,
  description: null,
  resolutionScale: 1.0,
  params: [
    { id: "speed", label: "Speed", min: 0.1, max: 3.0, default: 1.0, step: 0.05 },
    { id: "rings", label: "Rings", min: 2, max: 12, default: 6, step: 1 },
  ],
  shader: "void mainImage(out vec4 color, in vec2 fragCoord) { color = vec4(uColorA, uBass); }",
  error: null,
  ...over,
});

describe("fragment source", () => {
  const [plugin] = parsePluginList([rust()]) as [ShaderPlugin];

  it("declares every contract uniform and exactly one p_ uniform per param", () => {
    const src = buildFragmentSource(plugin);
    expect(src.startsWith("#version 300 es\n")).toBe(true);
    expect(src.match(/#version/g)).toHaveLength(1);
    for (const u of HEADER_UNIFORMS) expect(src).toMatch(new RegExp(`uniform (float|vec3)\\s+[^;]*\\b${u}\\b`));
    expect(src.match(/uniform float p_\w+;/g)).toEqual(["uniform float p_speed;", "uniform float p_rings;"]);
    expect(src).toContain("out vec4 fragColor;");
    expect(src).toContain("void mainImage(out vec4 color, in vec2 fragCoord);");
    expect(src).toContain(`uniform float ${OPACITY_UNIFORM};`);
    // The plugin source follows a #line reset so errors carry its own line numbers.
    expect(src).toContain(`#line 1\n${plugin.shader}`);
    expect(src.indexOf("void main()")).toBeLessThan(src.indexOf("#line 1"));
  });

  it("has no p_ uniforms without params and strips a BOM", () => {
    const src = buildFragmentSource({ params: [], shader: "﻿void mainImage(out vec4 c, in vec2 f) { c = vec4(0.0); }" });
    expect(src).not.toMatch(/p_/);
    expect(src).not.toContain("﻿");
  });
});

describe("hexToRgb01", () => {
  it("converts #rrggbb and #rgb to 0..1", () => {
    expect(hexToRgb01("#ffffff")).toEqual([1, 1, 1]);
    expect(hexToRgb01("#000000")).toEqual([0, 0, 0]);
    const [r, g, b] = hexToRgb01("#22d3ee");
    expect([r * 255, g * 255, b * 255].map(Math.round)).toEqual([0x22, 0xd3, 0xee]);
    expect(hexToRgb01("#f0a")).toEqual([1, 0, 170 / 255]);
    expect(hexToRgb01("nope")).toEqual([0, 0, 0]);
  });
});

describe("parsePluginList", () => {
  it("parses the Rust shape (nulls for missing optionals)", () => {
    const [p] = parsePluginList([rust()]);
    expect(p).toMatchObject({ id: "pulse-rings", name: "Pulse rings", version: "1.0.0", author: null, description: null, error: null, resolutionScale: 1 });
    expect(p!.params.map((x) => x.id)).toEqual(["speed", "rings"]);
    expect(p!.hash).toMatch(/^[0-9a-f]{8}$/);
  });

  it("keeps invalid entries with their error and no shader", () => {
    const [p] = parsePluginList([rust({ id: "My Plugin", name: "My Plugin", shader: "", params: [], error: "apiVersion must be 1" })]);
    expect(p).toMatchObject({ id: "My Plugin", error: "apiVersion must be 1", shader: "", hash: "" });
  });

  it("flags entries that break the contract even without an error", () => {
    expect(parsePluginList([rust({ id: "Bad" })])[0]!.error).toBe("invalid plugin id");
    expect(parsePluginList([rust({ shader: "  " })])[0]!.error).toBe("empty shader");
    expect(parsePluginList([rust({ params: [{ id: "a", label: "A", min: 1, max: 1, default: 1, step: 1 }] })])[0]!.error).toBe("invalid params");
    expect(parsePluginList([rust({ params: [{ id: "a", label: "A", min: 0, max: 1, default: 2, step: 1 }] })])[0]!.error).toBe("invalid params");
  });

  it("clamps resolutionScale, defaults step, drops duplicates and junk", () => {
    const list = parsePluginList([
      rust({ resolutionScale: 0.1, params: [{ id: "a", label: "A", min: 0, max: 2, default: 1 }] }),
      rust({ name: "dup" }),
      null,
      42,
      { name: "no id" },
    ]);
    expect(list).toHaveLength(1);
    expect(list[0]!.resolutionScale).toBe(0.25);
    expect(list[0]!.params[0]!.step).toBeCloseTo(0.02);
    expect(parsePluginList("nope")).toEqual([]);
  });

  it("the hash changes with the shader or params", () => {
    const a = parsePluginList([rust()])[0]!.hash;
    expect(parsePluginList([rust()])[0]!.hash).toBe(a);
    expect(parsePluginList([rust({ shader: "void mainImage(out vec4 c, in vec2 f) { c = vec4(1.0); }" })])[0]!.hash).not.toBe(a);
    expect(parsePluginList([rust({ params: [] })])[0]!.hash).not.toBe(a);
    expect(hashString("")).toBe("811c9dc5");
  });
});

describe("syncPluginModules", () => {
  it("registers valid plugins as plugin:<id>, skips invalid ones and unregisters removed ones", () => {
    const list = parsePluginList([rust(), rust({ id: "broken", name: "broken", error: "bad manifest" })]);
    syncPluginModules(list);
    const m = getVisual("visual", "plugin:pulse-rings");
    expect(m).toMatchObject({ id: "plugin:pulse-rings", label: "Pulse rings", kind: "visual" });
    expect((m!.params as { plugin: ShaderPlugin }).plugin.id).toBe("pulse-rings");
    expect(getVisual("visual", "plugin:broken")).toBeUndefined();

    // An unchanged list does not bump the registry.
    const v = visualsVersion();
    syncPluginModules(parsePluginList([rust()]));
    expect(visualsVersion()).toBe(v);

    // A changed shader re-registers; a removed plugin is unregistered.
    syncPluginModules(parsePluginList([rust({ name: "Renamed" })]));
    expect(getVisual("visual", "plugin:pulse-rings")?.label).toBe("Renamed");
    syncPluginModules([]);
    expect(getVisual("visual", "plugin:pulse-rings")).toBeUndefined();
  });
});
