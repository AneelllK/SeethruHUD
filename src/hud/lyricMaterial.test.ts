import { describe, expect, it } from "vitest";
import { effectiveMaterial, isCssGlass, materialAttrs, wantsNative } from "./lyricMaterial";

const env = { inTauri: true, saver: false, nativeSupported: true as boolean | null };

describe("effectiveMaterial", () => {
  it("passes the CSS materials and solid through everywhere", () => {
    for (const m of ["solid", "frosted", "clear", "liquid"] as const) {
      expect(effectiveMaterial(m, env)).toBe(m);
      expect(effectiveMaterial(m, { inTauri: false, saver: true, nativeSupported: null })).toBe(m);
    }
  });
  it("uses native glass only in the Tauri overlay (normal mode) on a supporting system", () => {
    expect(effectiveMaterial("native-glass", env)).toBe("native-glass");
  });
  it("falls back to liquid in the screensaver, the browser, on older macOS and while support is unknown", () => {
    expect(effectiveMaterial("native-glass", { ...env, saver: true })).toBe("liquid");
    expect(effectiveMaterial("native-glass", { ...env, inTauri: false })).toBe("liquid");
    expect(effectiveMaterial("native-glass", { ...env, nativeSupported: false })).toBe("liquid");
    expect(effectiveMaterial("native-glass", { ...env, nativeSupported: null })).toBe("liquid");
  });
});

describe("wantsNative / isCssGlass", () => {
  it("probes only for native glass in the Tauri overlay", () => {
    expect(wantsNative("native-glass", { inTauri: true, saver: false })).toBe(true);
    expect(wantsNative("native-glass", { inTauri: true, saver: true })).toBe(false);
    expect(wantsNative("liquid", { inTauri: true, saver: false })).toBe(false);
  });
  it("flags the three CSS glass materials", () => {
    expect(["solid", "frosted", "clear", "liquid", "native-glass"].map((m) => isCssGlass(m as never))).toEqual([false, true, true, true, false]);
  });
});

describe("materialAttrs (CSS class selection)", () => {
  it("sets data-mat and data-glass only for the CSS glass materials", () => {
    expect(materialAttrs("solid", false)).toEqual({ "data-mat": "solid", "data-hollow": false });
    expect(materialAttrs("frosted", false)).toEqual({ "data-mat": "frosted", "data-glass": "", "data-hollow": false });
    expect(materialAttrs("clear", false)["data-glass"]).toBe("");
    expect(materialAttrs("liquid", false)["data-glass"]).toBe("");
    expect(materialAttrs("native-glass", false)).toEqual({ "data-mat": "native-glass", "data-hollow": false });
  });
  it("hollow text only applies to solid text (glass wins)", () => {
    expect(materialAttrs("solid", true)["data-hollow"]).toBe(true);
    expect(materialAttrs("liquid", true)["data-hollow"]).toBe(false);
    expect(materialAttrs("native-glass", true)["data-hollow"]).toBe(false);
  });
});
