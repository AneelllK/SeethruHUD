import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { featureFlip, flipFeature } from "./featureFlip";
import type { HudSettings } from "./hudSettings";

// hudSettings pulls in lib/tauri, which touches window/location at import time; give it a tiny DOM-less stand-in.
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

/** What `useHudSettings().update` does: merge the sanitised patch onto storage, persist, adopt into the window's state. */
function makeWindow(name: string) {
  const win = {
    name,
    state: store.loadSettings(),
    /** Events this window has not received yet (the `settings-changed` fan-out, delivered later). */
    inbox: [] as Partial<HudSettings>[],
    update(patch: Partial<HudSettings>, others: { inbox: Partial<HudSettings>[] }[] = []) {
      const clean = store.sanitize(patch);
      const next = store.applyPatch(store.loadSettings(), clean);
      mem.set(KEY, JSON.stringify(next));
      win.state = next;
      for (const o of others) o.inbox.push(clean); // emit("settings-changed")
      win.inbox.push(clean); // a window hears its own emit too
    },
    /** The `settings-changed` listener: merge the payload onto storage, then settle on storage. */
    deliver(settle = true) {
      for (const p of win.inbox.splice(0)) win.state = { ...store.loadSettings(), ...p };
      if (settle) win.state = store.loadSettings();
    },
  };
  return win;
}

describe("defaults", () => {
  it("a fresh install shows lyrics and bars at the bottom, no visual, fireflies effect remembered", () => {
    const s = store.loadSettings();
    expect(s.lyricsVisible).toBe(true);
    expect(s.visual).toBe("off");
    expect(s.visualLast).toBe("nebula");
    expect(s.effect).toBe("fireflies");
    expect(s.effectLast).toBe("fireflies");
    expect(s.barSides).toEqual(["bottom"]);
    expect(s.barSidesLast).toEqual(["bottom"]);
  });

  it("missing fields in an old store fall back to the new defaults", () => {
    mem.set(KEY, JSON.stringify({ hudOpacity: 0.8 }));
    const s = store.loadSettings();
    expect(s.hudOpacity).toBe(0.8);
    expect(s.barSides).toEqual(["bottom"]);
    expect(s.visual).toBe("off");
    expect(s.visualLast).toBe("nebula");
    expect(s.lyricsVisible).toBe(true);
  });
});

describe("featureFlip (pure)", () => {
  const base = {
    lyricsVisible: true,
    visual: "warp",
    visualLast: "warp",
    effect: "rain",
    effectLast: "rain",
    barSides: ["top"],
    barSidesLast: ["top"],
  } as const satisfies Parameters<typeof featureFlip>[0];

  it("toggles bars off, then back to the last sides", () => {
    const off = featureFlip(base, "bars");
    expect(off.patch).toEqual({ barSides: [] });
    const on = featureFlip({ ...base, barSides: [] }, "bars");
    expect(on.patch).toEqual({ barSides: ["top"] });
    const two = featureFlip({ ...base, barSides: [], barSidesLast: ["left", "right"] }, "bars");
    expect(two.patch).toEqual({ barSides: ["left", "right"] });
  });

  it("restores valid sides even when barSidesLast is missing, empty or garbage", () => {
    for (const bad of [undefined, [], ["nope"], "bottom"]) {
      expect(featureFlip({ ...base, barSides: [], barSidesLast: bad as never }, "bars").patch).toEqual({ barSides: ["bottom"] });
    }
  });

  it("toggles the visualization between off and the last one, never to off on restore", () => {
    expect(featureFlip(base, "nebula").patch).toEqual({ visual: "off" });
    expect(featureFlip({ ...base, visual: "off" }, "nebula").patch).toEqual({ visual: "warp" });
    expect(featureFlip({ ...base, visual: "off", visualLast: undefined as never }, "nebula").patch).toEqual({ visual: "nebula" });
    expect(featureFlip({ ...base, visual: "off", visualLast: "off" as never }, "nebula").patch).toEqual({ visual: "nebula" });
  });

  it("toggles the effect between off and the last one", () => {
    expect(featureFlip(base, "effects").patch).toEqual({ effect: "off" });
    expect(featureFlip({ ...base, effect: "off" }, "effects").patch).toEqual({ effect: "rain" });
    expect(featureFlip({ ...base, effect: "off", effectLast: undefined as never }, "effects").patch).toEqual({ effect: "snow" });
  });

  it("force switches on and never turns off", () => {
    expect(featureFlip({ ...base, barSides: [] }, "bars", true).patch).toEqual({ barSides: ["top"] });
    expect(featureFlip(base, "bars", true).patch).toEqual({ barSides: ["top"] });
    expect(featureFlip({ ...base, visual: "off" }, "nebula", true).patch).toEqual({ visual: "warp" });
    expect(featureFlip(base, "nebula", true).patch).toEqual({ visual: "warp" });
    expect(featureFlip({ ...base, effect: "off" }, "effects", true).patch).toEqual({ effect: "rain" });
    expect(featureFlip({ ...base, lyricsVisible: false }, "lyrics", true).patch).toEqual({ lyricsVisible: true });
  });

  it("applyPatch keeps the remembered choices in step", () => {
    const s = store.loadSettings();
    const a = store.applyPatch(s, { visual: "aurora", effect: "fireflies", barSides: ["left", "right"] });
    expect([a.visualLast, a.effectLast, a.barSidesLast]).toEqual(["aurora", "fireflies", ["left", "right"]]);
    const b = store.applyPatch(a, { visual: "off", effect: "off", barSides: [] });
    expect([b.visualLast, b.effectLast, b.barSidesLast]).toEqual(["aurora", "fireflies", ["left", "right"]]);
  });
});

describe("bars off -> on in screensaver (the reported sequence)", () => {
  it("every press from the shortcut flips the persisted state, 100 times in a row", () => {
    const hud = makeWindow("hud");
    const log: string[] = [];
    const deps = { load: store.loadSettings, update: (p: Partial<HudSettings>) => hud.update(p), log: (m: string) => log.push(m) };
    for (let i = 0; i < 100; i++) {
      flipFeature(deps, "bars", "shortcut");
      hud.deliver(false); // own echo
      expect(hud.state.barSides.length > 0).toBe(i % 2 === 1);
      expect(hud.state).toEqual(store.loadSettings()); // rendered state == storage after each press
    }
    expect(log).toHaveLength(100);
    expect(log[0]).toBe("flip bars (shortcut): bottom -> off");
    expect(log[1]).toBe("flip bars (shortcut): off -> bottom");
  });

  it("the other feature toggles do not disturb bars", () => {
    const hud = makeWindow("hud");
    const deps = { load: store.loadSettings, update: (p: Partial<HudSettings>) => hud.update(p), log: () => {} };
    flipFeature(deps, "bars", "shortcut"); // off
    for (let i = 0; i < 5; i++) {
      flipFeature(deps, "nebula", "shortcut");
      flipFeature(deps, "effects", "shortcut");
      flipFeature(deps, "lyrics", "shortcut");
    }
    expect(hud.state.barSides).toEqual([]);
    flipFeature(deps, "bars", "shortcut");
    expect(hud.state.barSides).toEqual(["bottom"]);
  });

  it("a shortcut off, the settings window choosing sides, then a shortcut off again", () => {
    const hud = makeWindow("hud");
    const main = makeWindow("main");
    const deps = { load: store.loadSettings, update: (p: Partial<HudSettings>) => hud.update(p, [main]), log: () => {} };
    flipFeature(deps, "bars", "shortcut");
    expect(store.loadSettings().barSides).toEqual([]);
    main.update({ barSides: ["left", "right"] }, [hud]); // UI chips
    hud.deliver();
    main.deliver();
    expect(hud.state.barSides).toEqual(["left", "right"]);
    flipFeature(deps, "bars", "shortcut");
    hud.deliver();
    main.deliver();
    expect(hud.state.barSides).toEqual([]);
    expect(main.state.barSides).toEqual([]);
    flipFeature(deps, "bars", "shortcut"); // restores the sides the UI chose
    hud.deliver();
    expect(hud.state.barSides).toEqual(["left", "right"]);
  });

  it("late and out-of-order settings-changed events cannot leave the HUD showing a stale value", () => {
    const hud = makeWindow("hud");
    const main = makeWindow("main");
    const deps = { load: store.loadSettings, update: (p: Partial<HudSettings>) => hud.update(p, [main]), log: () => {} };
    // Main toggles bars off in the UI; its event is still in flight when three shortcut presses land.
    main.update({ barSides: [] }, [hud]);
    flipFeature(deps, "bars", "shortcut"); // -> bottom
    flipFeature(deps, "bars", "shortcut"); // -> off
    flipFeature(deps, "bars", "shortcut"); // -> bottom
    hud.deliver(false);
    expect(hud.state.barSides).toEqual(["bottom"]); // last payload in order happens to be right here
    hud.inbox.push({ barSides: [] }); // a straggler from the earlier toggle arrives last
    hud.deliver(false);
    expect(hud.state.barSides).toEqual([]); // diverged from storage...
    expect(store.loadSettings().barSides).toEqual(["bottom"]);
    hud.deliver(true); // ...until the settle step (storage is the truth)
    expect(hud.state.barSides).toEqual(["bottom"]);
    // And the next press acts on what is rendered.
    flipFeature(deps, "bars", "shortcut");
    expect(store.loadSettings().barSides).toEqual([]);
  });

  it("opening the overlay with the bars shortcut switches bars on (pending feature)", () => {
    mem.set(KEY, JSON.stringify({ bars: "off", barsLast: "top" })); // old-style store, migrated on read
    const hud = makeWindow("hud");
    const deps = { load: store.loadSettings, update: (p: Partial<HudSettings>) => hud.update(p), log: () => {} };
    flipFeature(deps, "bars", "opened-by-shortcut", true);
    expect(hud.state.barSides).toEqual(["top"]);
    flipFeature(deps, "bars", "opened-by-shortcut", true); // forced twice stays on
    expect(hud.state.barSides).toEqual(["top"]);
  });
});
