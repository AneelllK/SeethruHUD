import { describe, expect, it, vi } from "vitest";
import { IDLE, LAST_INDEX, reduce, SAVER_INDEX, STEP_IDS, type TourAction, type TourState } from "./machine";
import { buildSteps, DEMO_BASE, MIN_VISUAL_MS, pickVisuals, TOUR_NEBULA_OPACITY } from "./steps";

// The settings store touches browser globals when it loads (location, window listeners); give plain Node inert ones first.
vi.hoisted(() => {
  const g = globalThis as { location?: unknown; window?: unknown };
  g.location ??= { search: "" };
  g.window ??= { addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true };
});

const run = (actions: TourAction[], from: TourState = IDLE): TourState => actions.reduce(reduce, from);

describe("tour step order", () => {
  it("is welcome, colours, bars, lyrics, effects, visuals, screensaver, finish", () => {
    expect([...STEP_IDS]).toEqual(["welcome", "colours", "bars", "lyrics", "effects", "visuals", "saver", "finish"]);
    expect(buildSteps([]).map((s) => s.id)).toEqual([...STEP_IDS]);
  });

  it("walks forward only on Next and stops at Done", () => {
    let s = run([{ type: "start" }]);
    const seen: number[] = [s.index];
    for (let i = 0; i < LAST_INDEX; i++) {
      s = reduce(s, { type: "next" });
      seen.push(s.index);
    }
    expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(reduce(s, { type: "next" }).running).toBe(false); // Done
  });

  it("never advances by itself: only next / back / the screensaver round trip change the index", () => {
    const s = run([{ type: "start" }, { type: "next" }, { type: "next" }]);
    for (const a of [{ type: "track", track: "cc0" }, { type: "mode", mode: "screensaver" }, { type: "mode", mode: "lyrics" }, { type: "mode", mode: "off" }] as TourAction[]) {
      expect(reduce(s, a).index).toBe(s.index);
    }
  });

  it("Back steps back and stops at the first step", () => {
    const s = run([{ type: "start" }, { type: "next" }, { type: "next" }, { type: "back" }]);
    expect(s.index).toBe(1);
    expect(run([{ type: "start" }, { type: "back" }, { type: "back" }]).index).toBe(0);
  });

  it("exit ends the tour from any step, keeping the chosen track", () => {
    const s = run([{ type: "start" }, { type: "track", track: "cc0" }, { type: "next" }, { type: "exit" }]);
    expect(s.running).toBe(false);
    expect(s.track).toBe("cc0");
  });

  it("screensaver step: switching it on, then back, moves to Finish; elsewhere the mode is ignored", () => {
    let s: TourState = { ...run([{ type: "start" }]), index: SAVER_INDEX };
    s = reduce(s, { type: "mode", mode: "screensaver" });
    expect(s.saverTried).toBe(true);
    expect(s.index).toBe(SAVER_INDEX);
    s = reduce(s, { type: "mode", mode: "lyrics" });
    expect(s.index).toBe(LAST_INDEX);
    const elsewhere = run([{ type: "start" }, { type: "mode", mode: "screensaver" }, { type: "mode", mode: "lyrics" }]);
    expect(elsewhere.index).toBe(0);
  });

  it("ignores next / back when not running", () => {
    expect(reduce(IDLE, { type: "next" })).toBe(IDLE);
    expect(reduce(IDLE, { type: "back" })).toBe(IDLE);
  });
});

describe("tour steps", () => {
  it("colours cycles Palette 2, Album art, Palette 3, Palette 4 (after selecting All)", () => {
    const colours = buildSteps([]).find((s) => s.id === "colours")!;
    expect(colours.script.map((a) => a.text)).toEqual(["All", "Palette 2", "Album art", "Palette 3", "Palette 4"]);
  });

  it("effects cycles fireflies, snow, rain", () => {
    const fx = buildSteps([]).find((s) => s.id === "effects")!;
    expect(fx.script.map((a) => a.text)).toEqual(["Fireflies", "Snow", "Rain"]);
  });

  it("visuals: Nebula, Aurora, Star trail without plugins; Pulse rings and Plasma dome in between when installed; Star trail always last", () => {
    expect(pickVisuals([]).map((v) => v.label)).toEqual(["Aurora", "Star trail", "Nebula"]);
    const v = pickVisuals([{ id: "plasma-dome", name: "Plasma dome" }, { id: "pulse-rings", name: "Pulse rings" }]);
    expect(v.map((x) => x.visual)).toEqual(["aurora", "plugin:pulse-rings", "plugin:plasma-dome", "warp", "nebula"]);
    expect(pickVisuals([{ id: "plasma-dome", name: "Plasma dome" }]).map((x) => x.visual)).toEqual(["aurora", "plugin:plasma-dome", "warp", "nebula"]);
    // Nebula comes last and faint (15-20 %); the others at the tour's normal strength.
    const last = v[v.length - 1]!;
    expect(last.opacity).toBe(TOUR_NEBULA_OPACITY);
    expect(last.opacity).toBeGreaterThanOrEqual(0.15);
    expect(last.opacity).toBeLessThanOrEqual(0.2);
    for (const x of v.slice(0, -1)) expect(x.opacity).toBeGreaterThan(0.2);
    const step = buildSteps([{ id: "pulse-rings", name: "Pulse rings" }]).find((s) => s.id === "visuals")!;
    expect(step.script).toHaveLength(4);
    expect(step.once).toBe(true);
    expect(step.endScene).toMatchObject({ visual: "nebula", visualOpacity: TOUR_NEBULA_OPACITY });
  });

  it("visuals: held Nebula and Aurora, ~3 s shader plugins, never faster than 1.5 s (photosensitivity)", () => {
    const v = pickVisuals([{ id: "pulse-rings", name: "Pulse rings" }, { id: "plasma-dome", name: "Plasma dome" }]);
    expect(v.map((x) => x.holdMs)).toEqual([7000, 3000, 3000, 6000, 7000]);
    for (const x of v) expect(x.holdMs).toBeGreaterThanOrEqual(MIN_VISUAL_MS);
  });

  it("the screensaver step starts from Star trail, where the visuals step ends", () => {
    expect(buildSteps([]).find((s) => s.id === "saver")!.scene.visual).toBe("warp");
  });

  it("colour patches set the global source (fallback when the chip is disabled)", () => {
    const colours = buildSteps([]).find((s) => s.id === "colours")!;
    const cur = { colors: { global: "theme", visual: "match", effects: "match", bars: "match", lyrics: "match" } } as never;
    const p3 = colours.script.find((a) => a.text === "Palette 3")!.patch!(cur) as { colors: { global: string } };
    expect(p3.colors.global).toBe("palette-3");
  });

  it("every step has copy and the base scene shows both bars and lyrics", () => {
    for (const s of buildSteps([])) {
      expect(s.title.length).toBeGreaterThan(3);
      expect(s.body.length).toBeGreaterThan(20);
    }
    expect(DEMO_BASE.lyricsVisible).toBe(true);
    expect(DEMO_BASE.barSides).toEqual(["bottom"]);
  });

  it("the screensaver step tells the user to click anywhere to come back (the cover hides the hint once on)", () => {
    const saver = buildSteps([]).find((s) => s.id === "saver")!;
    expect(saver.body).toMatch(/click anywhere/i);
    expect(saver.target).toBe('[data-tour="saver-toggle"]');
  });
});

describe("tour song", () => {
  it("can be the user's own music and keeps that choice across steps and exit", () => {
    let s = reduce(IDLE, { type: "start" });
    s = reduce(s, { type: "track", track: "mine" });
    s = reduce(s, { type: "next" });
    expect(s.track).toBe("mine");
    expect(reduce(s, { type: "exit" }).track).toBe("mine");
  });
});
