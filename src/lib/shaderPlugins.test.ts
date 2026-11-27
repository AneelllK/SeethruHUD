import { beforeAll, describe, expect, it } from "vitest";
import { parsePluginList } from "../visuals/pluginShader";

let mod: typeof import("./shaderPlugins");

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>;
  const mem = new Map<string, string>();
  g.localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };
  g.window ??= { addEventListener: () => {}, removeEventListener: () => {} };
  g.location ??= { search: "" };
  mod = await import("./shaderPlugins");
});

const plugins = parsePluginList([
  { id: "pulse-rings", name: "Pulse rings", resolutionScale: 1, params: [], shader: "void mainImage(out vec4 c, in vec2 f) { c = vec4(0.0); }", error: null },
  { id: "broken", name: "broken", resolutionScale: 1, params: [], shader: "", error: "apiVersion must be 1" },
]);

describe("needsFallback", () => {
  it("never falls back for built-ins or while the list is loading", () => {
    const loading = { loaded: false, plugins: [], compileErrors: {} };
    expect(mod.needsFallback(loading, "plugin:pulse-rings")).toBe(false);
    expect(mod.needsFallback({ ...loading, loaded: true }, "nebula")).toBe(false);
    expect(mod.needsFallback({ ...loading, loaded: true }, "off")).toBe(false);
  });

  it("falls back for a missing, invalid or failed plugin once loaded", () => {
    const s = { loaded: true, plugins, compileErrors: {} };
    expect(mod.needsFallback(s, "plugin:pulse-rings")).toBe(false);
    expect(mod.needsFallback(s, "plugin:broken")).toBe(true);
    expect(mod.needsFallback(s, "plugin:gone")).toBe(true);
    expect(mod.needsFallback({ ...s, compileErrors: { "pulse-rings": "ERROR: 0:3" } }, "plugin:pulse-rings")).toBe(true);
  });

  it("findPlugin returns only valid plugins", () => {
    const s = { loaded: true, plugins, compileErrors: {} };
    expect(mod.findPlugin(s, "plugin:pulse-rings")?.name).toBe("Pulse rings");
    expect(mod.findPlugin(s, "plugin:broken")).toBeNull();
    expect(mod.findPlugin(s, "nebula")).toBeNull();
  });
});
