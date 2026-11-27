import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULTS, type HudSettings } from "../settings/hudSettings";
import { runScript, type ControlHandle, type RunnerDeps } from "./runner";
import { restoreSnapshot, SETTINGS_KEY, takeSnapshot, type StorageLike } from "./snapshot";
import { BARS_DEFAULTS, buildSteps, DEMO_BASE, LYRICS_DEFAULTS, type ScriptAction, type TourStep } from "./steps";

// The settings store touches browser globals when it loads (location, window listeners); give plain Node inert ones first.
vi.hoisted(() => {
  const g = globalThis as { location?: unknown; window?: unknown };
  g.location ??= { search: "" };
  g.window ??= { addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true };
});

const step = (id: string, plugins: { id: string; name: string }[] = []): TourStep => buildSteps(plugins).find((s) => s.id === id)!;

/** A fake HUD: a settings object, a log of every click / apply, and a control per (within, text|label) that exists. */
function harness(id: string, opts: { missing?: (a: ScriptAction) => boolean } = {}) {
  let cur = { ...DEFAULTS, ...DEMO_BASE, ...step(id).scene } as HudSettings;
  const log: string[] = [];
  const history: Partial<HudSettings>[] = [];
  const clickAt: number[] = [];
  const deps: RunnerDeps = {
    apply: (p) => {
      history.push(p);
      cur = { ...cur, ...p };
      log.push(`apply ${JSON.stringify(p)}`);
    },
    load: () => cur,
    find: (a) => {
      if (opts.missing?.(a)) return null;
      const h: ControlHandle = {
        disabled: false,
        scrollIntoView: () => {},
        rect: () => ({ left: 100, top: 50, width: 200, height: 20 }),
        click: () => (clickAt.push(Date.now()), log.push(`click ${a.text ?? a.label}`)),
      };
      return h;
    },
    pointer: {
      moveTo: async (p) => void log.push(`move ${Math.round(p.x)}`),
      click: async () => {},
    },
    sleep: (ms, signal) =>
      new Promise((resolve) => {
        const t = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
      }),
  };
  return { deps, log, history, clickAt, get cur() { return cur; } };
}

const clicks = (log: string[]): string[] => log.filter((l) => l.startsWith("click ")).map((l) => l.slice(6));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("tour: Bars step", () => {
  it("starts on bars on + Raw spectrum", () => {
    const s = step("bars");
    expect(s.scene).toMatchObject({ barSides: ["bottom"], barResponse: "spectrum" });
    expect(DEMO_BASE.barResponse).toBe("spectrum");
  });

  it("shows Bottom, Top, Left, Right (~1.5 s each), then Wave, depth and span, and ends on the app defaults", async () => {
    const h = harness("bars");
    const done = runScript(step("bars"), h.deps, new AbortController().signal, false);
    let now = 0;
    const to = async (t: number): Promise<void> => {
      await vi.advanceTimersByTimeAsync(t - now);
      now = t;
    };
    await to(700);
    expect(h.cur.barSides).toEqual(["bottom"]);
    await to(2200);
    expect(h.cur.barSides).toEqual(["top"]); // exactly one edge each time, not two
    await to(3700);
    expect(h.cur.barSides).toEqual(["left"]);
    await to(5200);
    expect(h.cur.barSides).toEqual(["right"]);
    await to(6700);
    expect(h.cur.barResponse).toBe("wave");
    await to(7900);
    expect(h.cur.barDepth).toBe(0.5);
    await to(9000);
    expect(h.cur.barDepth).toBe(0.1);
    await to(10100);
    expect(h.cur.barSpan).toBe(0.4);
    expect(h.cur.barResponse).toBe("wave"); // not reset until the very end
    await to(11200);
    expect(h.cur.barSpan).toBe(1);
    expect(h.cur.barsOpacity).toBe(0.8);
    await to(12300);
    await done;
    for (const k of Object.keys(BARS_DEFAULTS) as (keyof HudSettings)[]) expect(h.cur[k]).toEqual(DEFAULTS[k]);
    expect(h.cur).toMatchObject({ barSides: ["bottom"], barDepth: 0.2, barSpan: 1, barResponse: "spectrum", barPeaks: true, barsOpacity: 0.2 });
    // the pointer clicked the real edge chips (Bottom is already on: a click would switch it off)
    expect(clicks(h.log)).toEqual(["Top", "Left", "Right"]);
  });

  it("falls back to patches when a control is missing, and still ends on the defaults", async () => {
    const h = harness("bars", { missing: () => true });
    const done = runScript(step("bars"), h.deps, new AbortController().signal, false);
    await vi.runAllTimersAsync();
    await done;
    expect(clicks(h.log)).toEqual([]);
    expect(h.cur.barSides).toEqual(["bottom"]);
    expect(h.cur.barsOpacity).toBe(0.2);
  });
});

describe("tour: Lyrics step", () => {
  it("region 4 (top row), 9 (bottom row), Full, then font up and back, then the materials, Hollow, and the app defaults", async () => {
    const h = harness("lyrics");
    const done = runScript(step("lyrics"), h.deps, new AbortController().signal, false);
    let now = 0;
    const to = async (t: number): Promise<void> => {
      await vi.advanceTimersByTimeAsync(t - now);
      now = t;
    };
    await to(700);
    expect(h.cur.lyricsRegion).toEqual({ grid: "2x2", cells: [0, 1] });
    await to(2200);
    expect(h.cur.lyricsRegion).toEqual({ grid: "3x3", cells: [6, 7, 8] });
    await to(3700);
    expect(h.cur.lyricsRegion).toEqual({ grid: "full", cells: [0] });
    await to(5200);
    expect(h.cur.hudFontScale).toBe(0.9);
    await to(6400);
    expect(h.cur.hudFontScale).toBe(0.4);
    await to(7600);
    expect(h.cur.lyricMaterial).toBe("clear");
    await to(9400);
    expect(h.cur.lyricMaterial).toBe("liquid");
    await to(11200);
    expect(h.cur.lyricMaterial).toBe("native-glass");
    await to(13000);
    expect(h.cur.lyricMaterial).toBe("solid");
    await to(13500);
    expect(h.cur.hudHollow).toBe(true);
    await to(15500);
    await done;
    for (const k of Object.keys(LYRICS_DEFAULTS) as (keyof HudSettings)[]) expect(h.cur[k]).toEqual(DEFAULTS[k]);
    expect(h.cur).toMatchObject({ lyricsRegion: { grid: "2x2", cells: [0, 1] }, hudOpacity: 0.5, hudFontScale: 0.4, hudFont: "condensed", lyricMaterial: "solid", hudHollow: false });
  });

  it("clicks the real region chips 4, 9 and Full", async () => {
    const h = harness("lyrics");
    const done = runScript(step("lyrics"), h.deps, new AbortController().signal, false);
    await vi.runAllTimersAsync();
    await done;
    expect(clicks(h.log)).toEqual(["4", "9", "Full"]);
  });
});

describe("tour: Visualizations step", () => {
  it("Aurora, Pulse rings, Plasma dome, Star trail, Nebula; each held at least 1.5 s; ends on a faint Nebula", async () => {
    const plugins = [{ id: "pulse-rings", name: "Pulse rings" }, { id: "plasma-dome", name: "Plasma dome" }];
    const h = harness("visuals");
    const done = runScript(step("visuals", plugins), h.deps, new AbortController().signal, false);
    await vi.runAllTimersAsync();
    await done;
    // the switches are never closer than 1.5 s; the shader plugins get ~3 s, Aurora and Star trail longer
    const gaps = h.clickAt.slice(1).map((t, i) => t - h.clickAt[i]!);
    expect(gaps).toEqual([7000, 3000, 3000, 6000]);
    for (const g of gaps) expect(g).toBeGreaterThanOrEqual(1500);
    expect(h.cur.visual).toBe("nebula");
    expect(h.cur.visualOpacity).toBeLessThanOrEqual(0.2);
    expect(clicks(h.log)).toEqual(["Aurora", "Pulse rings", "Plasma dome", "Star trail", "Nebula"]);
  });
});

describe("tour: cancelling and reduced motion", () => {
  it("Back / Next / Skip (abort) stops the script: no further clicks, applies or timers, and no end-of-step reset", async () => {
    const h = harness("bars");
    const ctl = new AbortController();
    const done = runScript(step("bars"), h.deps, ctl.signal, false);
    await vi.advanceTimersByTimeAsync(700 + 1500 + 100); // mid-way: Top clicked
    const n = h.log.length;
    ctl.abort();
    await done;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.log.length).toBe(n);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.cur.barSides).toEqual(["top"]); // frozen where it was; the end-of-step reset never ran
    expect(h.cur.barsOpacity).toBe(0.8);
  });

  it("abort before the first action leaves nothing pending", async () => {
    const h = harness("lyrics");
    const ctl = new AbortController();
    const done = runScript(step("lyrics"), h.deps, ctl.signal, false);
    ctl.abort();
    await done;
    expect(h.log).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reduced motion: no pointer, no timers; the end state is applied at once (defaults / faint Nebula)", async () => {
    for (const [id, expected] of [["bars", { barResponse: "spectrum", barsOpacity: 0.2 }], ["lyrics", { hudOpacity: 0.5, lyricMaterial: "solid" }], ["visuals", { visual: "nebula", visualOpacity: 0.18 }]] as const) {
      const h = harness(id);
      await runScript(step(id), h.deps, new AbortController().signal, true);
      expect(h.log.filter((l) => !l.startsWith("apply"))).toEqual([]);
      expect(h.cur).toMatchObject(expected);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("looped scripts (colours, effects) still repeat until aborted", async () => {
    const h = harness("effects");
    const ctl = new AbortController();
    const done = runScript(step("effects"), h.deps, ctl.signal, false);
    await vi.advanceTimersByTimeAsync(700 + 3 * 2800 * 2 + 100);
    expect(clicks(h.log).length).toBeGreaterThan(3);
    ctl.abort();
    await done;
  });
});

describe("tour: the step-end reset is tour-only; finish / skip restore the user's own snapshot", () => {
  class Mem implements StorageLike {
    m = new Map<string, string>();
    getItem = (k: string) => this.m.get(k) ?? null;
    setItem = (k: string, v: string) => void this.m.set(k, v);
    removeItem = (k: string) => void this.m.delete(k);
  }
  it("restores the exact user settings after the bars + lyrics scripts wrote the app defaults", async () => {
    const USER = '{"barDepth":0.33,"barResponse":"mirror","hudFontScale":0.77,"lyricMaterial":"frosted"}';
    const st = new Mem();
    st.setItem(SETTINGS_KEY, USER);
    takeSnapshot(st, "lyrics", 1);
    for (const id of ["bars", "lyrics"]) {
      const h = harness(id);
      h.deps.apply = (p) => st.setItem(SETTINGS_KEY, JSON.stringify(p)); // the tour writes through the store
      const done = runScript(step(id), h.deps, new AbortController().signal, false);
      await vi.runAllTimersAsync();
      await done;
    }
    expect(st.getItem(SETTINGS_KEY)).not.toBe(USER);
    await restoreSnapshot({ storage: st, getMode: async () => "lyrics" as const, setMode: async () => {}, notify: () => {} });
    expect(st.getItem(SETTINGS_KEY)).toBe(USER);
  });
});
