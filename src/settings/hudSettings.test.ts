import { beforeAll, beforeEach, describe, expect, it } from "vitest";

const mem = new Map<string, string>();
let store: typeof import("./hudSettings");
const KEY = "audiovisualizer.hud.settings";

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>;
  g.localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };
  g.window = { addEventListener: () => {}, removeEventListener: () => {} };
  g.location = { search: "" };
  store = await import("./hudSettings");
});

beforeEach(() => mem.clear());

const loadFrom = (stored: unknown) => {
  mem.set(KEY, JSON.stringify(stored));
  return store.loadSettings();
};

describe("fresh-install defaults", () => {
  it("an empty store loads the new defaults", () => {
    const s = store.loadSettings();
    expect({
      lyricsVisible: s.lyricsVisible,
      hudOpacity: s.hudOpacity,
      hudFontScale: s.hudFontScale,
      hudFont: s.hudFont,
      hudHollow: s.hudHollow,
      lyricsRegion: s.lyricsRegion,
      titlePosition: s.titlePosition,
      lyricMaterial: s.lyricMaterial,
      visual: s.visual,
      visualLast: s.visualLast,
      effect: s.effect,
      effectLast: s.effectLast,
      effectOpacity: s.effectOpacity,
      effectIntensity: s.effectIntensity,
      barSides: s.barSides,
      barDepth: s.barDepth,
      barSpan: s.barSpan,
      barResponse: s.barResponse,
      barPeaks: s.barPeaks,
      barsOpacity: s.barsOpacity,
      colors: s.colors,
    }).toEqual({
      lyricsVisible: true,
      hudOpacity: 0.5,
      hudFontScale: 0.4,
      hudFont: "condensed",
      hudHollow: false,
      lyricsRegion: { grid: "2x2", cells: [0, 1] },
      titlePosition: "bottom-left",
      lyricMaterial: "solid",
      visual: "off",
      visualLast: "nebula",
      effect: "fireflies",
      effectLast: "fireflies",
      effectOpacity: 0.6,
      effectIntensity: 2,
      barSides: ["bottom"],
      barDepth: 0.2,
      barSpan: 1,
      barResponse: "spectrum",
      barPeaks: true,
      barsOpacity: 0.2,
      colors: { global: "palette-2", visual: "match", effects: "match", bars: "match", lyrics: "match" },
    });
  });
});

describe("migration of an old store", () => {
  it("journey wins over aurora weather and the nebula", () => {
    const s = loadFrom({ nebula: true, weather: "aurora", journey: "warp", journeyOpacity: 0.8, nebulaOpacity: 0.3 });
    expect(s.visual).toBe("warp");
    expect(s.visualLast).toBe("warp");
    expect(s.visualOpacity).toBe(0.8);
    expect(s.effect).toBe("off");
  });

  it("the removed rainbow unicorn journey migrates to the nebula (the effect keeps its fireflies default)", () => {
    const s = loadFrom({ nebula: true, journey: "unicorn", journeyOpacity: 0.8 });
    expect(s.visual).toBe("nebula");
    expect(s.visualLast).toBe("nebula");
    expect(s.visualOpacity).toBe(0.8);
    expect(s.effect).toBe("fireflies");
  });

  it("aurora weather becomes the visual (not an effect) when there is no journey", () => {
    const s = loadFrom({ nebula: true, weather: "aurora", journey: "off", weatherOpacity: 0.5 });
    expect(s.visual).toBe("aurora");
    expect(s.visualOpacity).toBe(0.5);
    expect(s.effect).toBe("off");
  });

  it("nebula on -> nebula, nebula off -> off (remembering nebula)", () => {
    const a = loadFrom({ nebula: true, nebulaOpacity: 0.3, nebulaEdgeFocus: 0.6 });
    expect([a.visual, a.visualOpacity, a.nebulaEdgeFocus]).toEqual(["nebula", 0.3, 0.6]);
    const b = loadFrom({ nebula: false, weather: "off", journey: "off" });
    expect([b.visual, b.visualLast]).toEqual(["off", "nebula"]);
  });

  it("snow / rain / fireflies weather become the effect and keep their opacity, alongside a journey", () => {
    for (const w of ["snow", "rain", "fireflies"] as const) {
      const s = loadFrom({ nebula: true, weather: w, weatherOpacity: 0.4, journey: "warp", journeyOpacity: 0.9 });
      expect([s.effect, s.effectLast, s.effectOpacity]).toEqual([w, w, 0.4]);
      expect(s.visual).toBe("warp");
    }
  });

  it("bars bottom / top / sides / off map to barSides", () => {
    expect(loadFrom({ bars: "bottom", barsLast: "bottom" }).barSides).toEqual(["bottom"]);
    expect(loadFrom({ bars: "top", barsLast: "top" }).barSides).toEqual(["top"]);
    const sides = loadFrom({ bars: "sides", barsLast: "sides" });
    expect(sides.barSides).toEqual(["left", "right"]);
    expect(sides.barSidesLast).toEqual(["left", "right"]);
    const off = loadFrom({ bars: "off", barsLast: "sides", barsOpacity: 0.3 });
    expect(off.barSides).toEqual([]);
    expect(off.barSidesLast).toEqual(["left", "right"]);
    expect(off.barsOpacity).toBe(0.3);
  });

  it("the old 9-grid title position becomes the screensaver corner; the normal card keeps its default", () => {
    const s = loadFrom({ titlePosition: "top-center" });
    expect(s.saverTitleCorner).toBe("top-left");
    expect(s.titlePosition).toBe("bottom-left");
    expect(loadFrom({ titlePosition: "middle-right" }).saverTitleCorner).toBe("bottom-right");
    expect(loadFrom({ titlePosition: "bottom-center" }).saverTitleCorner).toBe("bottom-left");
  });

  it("an old 9-grid value in a patch is read as its nearest corner", () => {
    expect(store.sanitize({ titlePosition: "top-center" }).titlePosition).toBe("top-left");
    expect(store.sanitize({ titlePosition: "middle-right" }).titlePosition).toBe("bottom-right");
    expect(store.sanitize({ titlePosition: "nowhere" }).titlePosition).toBeUndefined();
  });

  it("migrates once: new fields win over leftover old ones", () => {
    const s = loadFrom({ visual: "aurora", nebula: true, journey: "warp", effect: "rain", weather: "snow", barSides: ["top"], bars: "bottom" });
    expect([s.visual, s.effect, s.barSides]).toEqual(["aurora", "rain", ["top"]]);
  });

  it("keeps unrelated old settings", () => {
    const s = loadFrom({ nebula: true, hudOpacity: 0.7, theme: "ember", autoGain: false, sensitivity: 2 });
    expect([s.hudOpacity, s.theme, s.autoGain, s.sensitivity]).toEqual([0.7, "ember", false, 2]);
  });
});

describe("sanitize (new fields)", () => {
  it("clamps ranges", () => {
    const s = store.sanitize({ effectIntensity: 99, barDepth: 0, barSpan: 0.01, saverTitleHideAfter: 1 });
    expect([s.effectIntensity, s.barDepth, s.barSpan, s.saverTitleHideAfter]).toEqual([3, 0.05, 0.3, 3]);
  });

  it("limits bar sides to MAX_BAR_SIDES, drops invalid and duplicate entries", () => {
    expect(store.sanitize({ barSides: ["top", "left", "right"] }).barSides).toEqual(["top", "left"]);
    expect(store.sanitize({ barSides: ["top", "top", "middle", 3] }).barSides).toEqual(["top"]);
    expect(store.sanitize({ barSides: "top" }).barSides).toBeUndefined();
    expect(store.sanitize({ barSides: [] }).barSides).toEqual([]);
    expect(store.sanitize({ barSidesLast: [] }).barSidesLast).toBeUndefined();
  });

  it("rejects unknown enum values", () => {
    const s = store.sanitize({ visual: "plasma", visualLast: "off", effect: "aurora", barResponse: "x", barColor: "x" });
    expect(Object.keys(s)).toEqual([]);
    expect(store.sanitize({ visual: "off", effect: "off", barColor: "album-multi", barResponse: "wave" })).toEqual({
      visual: "off",
      effect: "off",
      barColor: "album-multi",
      barResponse: "wave",
    });
  });
});

describe("toggleBarSide", () => {
  it("adds, removes and caps at two (dropping the oldest)", () => {
    expect(store.toggleBarSide([], "top")).toEqual(["top"]);
    expect(store.toggleBarSide(["top"], "left")).toEqual(["top", "left"]);
    expect(store.toggleBarSide(["top", "left"], "right")).toEqual(["left", "right"]);
    expect(store.toggleBarSide(["top", "left"], "top")).toEqual(["left"]);
    expect(store.toggleBarSide(["top"], "top")).toEqual([]);
  });
});

describe("a pre-migration store", () => {
  it("keeps every choice and the old weather density", () => {
    const s = loadFrom({
      hudOpacity: 1, hudFontScale: 1.2, hudFont: "system", hudHollow: false, nebula: true, nebulaOpacity: 0.45,
      nebulaEdgeFocus: 0.25, bars: "bottom", barsLast: "bottom", barsOpacity: 0.5, autoGain: true, sensitivity: 1.6,
      titlePosition: "bottom-left", lyricsRegion: { grid: "full", cells: [0] }, theme: "ember", lyricsVisible: true,
      weather: "snow", weatherOpacity: 0.7, journey: "off", journeyOpacity: 0.9,
    });
    expect([s.visual, s.visualOpacity, s.effect, s.effectOpacity, s.effectIntensity]).toEqual(["nebula", 0.45, "snow", 0.7, 1.5]);
    expect([s.barSides, s.sensitivity, s.theme, s.hudFontScale, s.saverTitleCorner]).toEqual([["bottom"], 1.6, "ember", 1.2, "bottom-left"]);
    // Once saved in the new format it loads back unchanged (no second migration).
    mem.set(KEY, JSON.stringify(s));
    expect(store.loadSettings()).toEqual(s);
  });
});

describe("colours setting", () => {
  it("defaults: palette 2 globally, every target matching it", () => {
    expect(store.loadSettings().colors).toEqual({ global: "palette-2", visual: "match", effects: "match", bars: "match", lyrics: "match" });
  });

  it("migrates the three legacy fields once, keeping them readable", () => {
    const s = loadFrom({ theme: "ember", barColor: "theme", lyricColor: "theme" });
    expect(s.colors).toEqual({ global: "ember", visual: "match", effects: "match", bars: "match", lyrics: "match" });
    expect([s.theme, s.barColor, s.lyricColor]).toEqual(["ember", "theme", "theme"]);
    expect(loadFrom({ theme: "forest", barColor: "palette-2", lyricColor: "classic" }).colors).toEqual({
      global: "forest", visual: "match", effects: "match", bars: "palette-2", lyrics: "classic",
    });
    expect(loadFrom({ theme: "glacier", barColor: "album", lyricColor: "album-multi" }).colors).toEqual({
      global: "glacier", visual: "match", effects: "match", bars: "album", lyrics: "album-multi",
    });
    // Invalid legacy values take the legacy fallbacks (orchid theme, classic lyrics), not the fresh-install defaults.
    const legacyFallback = { global: "orchid", visual: "match", effects: "match", bars: "match", lyrics: "classic" };
    expect(loadFrom({ barColor: "nope", lyricColor: "nope", theme: "nope" }).colors).toEqual(legacyFallback);
    // An old store with none of the three fields has nothing to migrate: it gets the fresh-install defaults.
    expect(loadFrom({ nebula: true }).colors).toEqual(store.DEFAULTS.colors);
  });

  it("an existing `colors` wins over the legacy fields (no second migration)", () => {
    const stored = { theme: "ember", barColor: "palette-1", lyricColor: "palette-3", colors: { global: "glacier", visual: "match", effects: "palette-4", bars: "match", lyrics: "classic" } };
    const s = loadFrom(stored);
    expect(s.colors).toEqual(stored.colors);
    // Saved settings load back unchanged.
    mem.set(KEY, JSON.stringify(s));
    expect(store.loadSettings()).toEqual(s);
  });

  it("a corrupt `colors` is replaced strictly (valid fields kept, others default)", () => {
    expect(loadFrom({ colors: { global: "ember", visual: "bogus", bars: 4 } }).colors).toEqual({ ...store.DEFAULTS.colors, global: "ember" });
    expect(loadFrom({ colors: "ember" }).colors).toEqual(store.DEFAULTS.colors);
    // Not an object: the legacy fields still migrate.
    expect(loadFrom({ colors: 5, theme: "ember" }).colors.global).toBe("ember");
  });

  it("sanitize validates the nested object and drops non-objects", () => {
    expect(store.sanitize({ colors: { global: "forest", visual: "album", effects: "match", bars: "palette-3", lyrics: "classic" } }).colors).toEqual({
      global: "forest", visual: "album", effects: "match", bars: "palette-3", lyrics: "classic",
    });
    expect(store.sanitize({ colors: { global: "match", lyrics: "theme" } }).colors).toEqual(store.DEFAULTS.colors);
    expect(store.sanitize({ colors: "x" }).colors).toBeUndefined();
    expect(store.sanitize({ colors: [] }).colors).toBeUndefined();
    expect(store.sanitize({}).colors).toBeUndefined();
  });

  it("applyPatch replaces colours as a whole", () => {
    const next = store.applyPatch(store.DEFAULTS, { colors: { ...store.DEFAULTS.colors, bars: "palette-2" } });
    expect(next.colors.bars).toBe("palette-2");
    expect(next.colors.global).toBe("palette-2");
  });
});

describe("lyric colour and material settings", () => {
  it("default to the classic look with solid text", () => {
    const s = store.loadSettings();
    expect(s.lyricColor).toBe("classic");
    expect(s.lyricMaterial).toBe("solid");
    expect(s.lyricGlassStrength).toBe(0.6);
  });

  it("sanitize validates the colour and material ids and clamps the strength", () => {
    expect(store.sanitize({ lyricColor: "palette-3", lyricMaterial: "clear", lyricGlassStrength: 4 })).toEqual({ lyricColor: "palette-3", lyricMaterial: "clear", lyricGlassStrength: 1 });
    expect(store.sanitize({ lyricColor: "nope", lyricMaterial: "jelly", lyricGlassStrength: "x" })).toEqual({});
    expect(store.sanitize({ lyricGlassStrength: -1 })).toEqual({ lyricGlassStrength: 0 });
    for (const m of ["solid", "frosted", "clear", "liquid", "native-glass"]) expect(store.sanitize({ lyricMaterial: m })).toEqual({ lyricMaterial: m });
  });

  it("migrates the old glass-panel boolean to the liquid material", () => {
    expect(store.sanitize({ lyricGlass: true, lyricGlassTint: 0.4 })).toEqual({ lyricMaterial: "liquid" });
    expect(store.sanitize({ lyricGlass: false })).toEqual({});
    // An explicit material wins over the legacy flag.
    expect(store.sanitize({ lyricGlass: true, lyricMaterial: "frosted" })).toEqual({ lyricMaterial: "frosted" });
    expect(loadFrom({ lyricGlass: true }).lyricMaterial).toBe("liquid");
    expect(loadFrom({ lyricGlass: false }).lyricMaterial).toBe("solid");
  });
});

describe("bars off", () => {
  it("an empty barSides list stays off (does not fall back to the default)", () => {
    const s = loadFrom({ visual: "aurora", effect: "off", barSides: [], lyricsVisible: false });
    expect([s.visual, s.effect, s.barSides]).toEqual(["aurora", "off", []]);
  });
});

describe("shader plugin visuals and params", () => {
  it("accepts plugin:<id> visuals with a valid id and rejects malformed ones", () => {
    expect(store.sanitize({ visual: "plugin:pulse-rings", visualLast: "plugin:pulse-rings" })).toEqual({
      visual: "plugin:pulse-rings",
      visualLast: "plugin:pulse-rings",
    });
    for (const bad of ["plugin:", "plugin:a", "plugin:-x", "plugin:Pulse", "plugin:a_b", `plugin:${"a".repeat(41)}`, "plugins:abc", "pulse-rings"])
      expect(store.sanitize({ visual: bad })).toEqual({});
    expect(store.sanitize({ visual: `plugin:${"a".repeat(40)}` }).visual).toBe(`plugin:${"a".repeat(40)}`);
  });

  it("a stored plugin visual survives a reload and becomes visualLast", () => {
    const s = loadFrom({ visual: "plugin:plasma-dome" });
    expect(s.visual).toBe("plugin:plasma-dome");
    expect(store.applyPatch(s, { visual: "plugin:pulse-rings" }).visualLast).toBe("plugin:pulse-rings");
  });

  it("pluginParams defaults to {} and keeps finite numbers only", () => {
    expect(store.loadSettings().pluginParams).toEqual({});
    expect(
      store.sanitize({
        pluginParams: {
          "pulse-rings": { speed: 2, rings: Number.NaN, bad_id: 1, x: "3", y: Infinity, ok: -4.5 },
          "Bad Id": { speed: 1 },
          "plasma-dome": [1, 2],
          gone: null,
        },
      }),
    ).toEqual({ pluginParams: { "pulse-rings": { speed: 2, ok: -4.5 } } });
    expect(store.sanitize({ pluginParams: [] })).toEqual({});
    expect(store.sanitize({ pluginParams: "x" })).toEqual({});
  });

  it("caps pluginParams at 64 plugins and 8 params each", () => {
    const many: Record<string, Record<string, number>> = {};
    for (let i = 0; i < 70; i++) many[`p${i}x`] = { a: i };
    const params: Record<string, number> = {};
    for (let i = 0; i < 12; i++) params[`k${i}`] = i;
    many.p0x = params;
    const out = store.sanitize({ pluginParams: many }).pluginParams!;
    expect(Object.keys(out)).toHaveLength(64);
    expect(Object.keys(out.p0x!)).toEqual(["k0", "k1", "k2", "k3", "k4", "k5", "k6", "k7"]);
  });

  it("persists pluginParams through load", () => {
    expect(loadFrom({ pluginParams: { "pulse-rings": { speed: 1.5 } } }).pluginParams).toEqual({ "pulse-rings": { speed: 1.5 } });
  });

  it("readPluginParam clamps to the manifest range, defaults when missing, ignores prototype keys", () => {
    const p = { id: "speed", min: 0.1, max: 3, default: 1 };
    expect(store.readPluginParam({}, "pulse-rings", p)).toBe(1);
    expect(store.readPluginParam({ "pulse-rings": { speed: 2 } }, "pulse-rings", p)).toBe(2);
    expect(store.readPluginParam({ "pulse-rings": { speed: 9 } }, "pulse-rings", p)).toBe(3);
    expect(store.readPluginParam({}, "constructor", { ...p, id: "name" })).toBe(1);
    expect(store.readPluginParam({ x1: {} }, "x1", { ...p, id: "constructor" })).toBe(1);
  });

  it("withPluginParam sets one value without touching the others", () => {
    const before = { "pulse-rings": { speed: 2, rings: 4 }, other: { a: 1 } };
    const after = store.withPluginParam(before, "pulse-rings", "speed", 1.25);
    expect(after).toEqual({ "pulse-rings": { speed: 1.25, rings: 4 }, other: { a: 1 } });
    expect(before["pulse-rings"].speed).toBe(2);
    expect(store.withPluginParam({}, "new-one", "k", 3)).toEqual({ "new-one": { k: 3 } });
  });
});

describe("lyricsLeadSec", () => {
  it("defaults to a small lead and is clamped to a narrow range", () => {
    const { DEFAULTS, RANGES, sanitize } = store;
    expect(DEFAULTS.lyricsLeadSec).toBe(0.2);
    expect(sanitize({ lyricsLeadSec: 5 }).lyricsLeadSec).toBe(RANGES.lyricsLeadSec[1]);
    expect(sanitize({ lyricsLeadSec: -5 }).lyricsLeadSec).toBe(RANGES.lyricsLeadSec[0]);
    expect(sanitize({ lyricsLeadSec: 0.1 }).lyricsLeadSec).toBe(0.1);
    expect(sanitize({ lyricsLeadSec: "x" }).lyricsLeadSec).toBeUndefined();
  });
});
