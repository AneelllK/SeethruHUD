import { describe, expect, it } from "vitest";
import { barBounds, layoutSide, layoutSides, reachOf } from "./layout";
import { readBarConfig, normalizeSides } from "./config";
import type { HudSettings } from "../../settings/hudSettings";

const W = 1440;
const H = 900;
const N = 56;

describe("layoutSide", () => {
  it("reach is depth times the perpendicular dimension", () => {
    expect(reachOf("bottom", W, H, 0.25)).toBe(225);
    expect(reachOf("left", W, H, 0.25)).toBe(360);
  });

  it("a single bottom row has no taper and spans the width", () => {
    const L = layoutSide("bottom", ["bottom"], W, H, 0.25, 1, N, 2);
    expect(Array.from(L.taper).every((t) => t === 1)).toBe(true);
    expect(L.p0[0]).toBeLessThan(W / N);
    expect(L.p1[N - 1]).toBeGreaterThan(W - W / N);
  });

  it("span centres the row and shrinks it", () => {
    const L = layoutSide("top", ["top"], W, H, 0.25, 0.5, N, 2);
    expect(L.p0[0]).toBeGreaterThanOrEqual(W * 0.25 - 1);
    expect(L.p1[N - 1]).toBeLessThanOrEqual(W * 0.75 + 1);
    expect(L.rect.x).toBeGreaterThan(0);
  });

  it("bar edges sit on device pixels and neighbours never overlap or leave negative widths", () => {
    for (const dpr of [1, 2]) {
      const L = layoutSide("bottom", ["bottom"], W, H, 0.25, 0.83, N, dpr);
      for (let i = 0; i < N; i++) {
        expect((L.p0[i]! * dpr) % 1).toBeCloseTo(0, 4);
        expect((L.p1[i]! * dpr) % 1).toBeCloseTo(0, 4);
        expect(L.p1[i]!).toBeGreaterThan(L.p0[i]!);
        if (i > 0) expect(L.p0[i]!).toBeGreaterThanOrEqual(L.p1[i - 1]! - 1e-6);
      }
    }
  });

  it("vertical rows count up from the bottom of the screen", () => {
    const L = layoutSide("left", ["left"], W, H, 0.25, 1, N, 2);
    expect(L.p0[0]!).toBeGreaterThan(L.p0[1]!); // bar 0 is lower on screen (larger y)
    expect(L.p1[0]!).toBeGreaterThan(H - H / N - 1);
  });

  it("shortens bars next to a shared corner only", () => {
    const [bottom, left] = layoutSides(["bottom", "left"], W, H, 0.25, 1, N, 2);
    // bottom's low (left) end meets the left row: its first bars are shortened, the far end is untouched
    expect(bottom!.taper[0]!).toBeLessThan(0.2);
    expect(bottom!.taper[N - 1]!).toBe(1);
    expect(bottom!.taper[N / 2]!).toBe(1);
    // left's low (bottom) end meets the bottom row
    expect(left!.taper[0]!).toBeLessThan(0.2);
    expect(left!.taper[N - 1]!).toBe(1);
    // tapers rise monotonically away from the corner
    for (let i = 1; i < N; i++) expect(bottom!.taper[i]!).toBeGreaterThanOrEqual(bottom!.taper[i - 1]! - 1e-9);
  });

  it("opposite sides share no corner, so nothing is tapered", () => {
    for (const L of layoutSides(["left", "right"], W, H, 0.25, 1, N, 2)) {
      expect(Array.from(L.taper).every((t) => t === 1)).toBe(true);
    }
    for (const L of layoutSides(["top", "bottom"], W, H, 0.25, 1, N, 2)) {
      expect(Array.from(L.taper).every((t) => t === 1)).toBe(true);
    }
  });

  it("a narrow span keeps bars out of the corner zone, so no taper is needed", () => {
    const [bottom] = layoutSides(["bottom", "left"], W, H, 0.1, 0.5, N, 2); // reach(left) = 144 < 360 margin
    expect(Array.from(bottom!.taper).every((t) => t === 1)).toBe(true);
  });

  it("the glow rect stays on screen and hugs the right edge for the right row", () => {
    for (const side of ["bottom", "top", "left", "right"] as const) {
      const { rect } = layoutSide(side, [side], W, H, 0.5, 1, N, 2);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.w).toBeLessThanOrEqual(W);
      expect(rect.y + rect.h).toBeLessThanOrEqual(H);
    }
    expect(layoutSide("right", ["right"], W, H, 0.25, 1, N, 2).rect.x + 360).toBeGreaterThanOrEqual(W - 40);
  });
});

describe("glow rects at a shared corner", () => {
  it("the horizontal row's rect stops at the vertical row's rect, so no area is glowed twice", () => {
    const [bottom, left] = layoutSides(["bottom", "left"], W, H, 0.25, 1, N, 2);
    expect(bottom!.rect.x).toBeGreaterThanOrEqual(left!.rect.x + left!.rect.w);
    const [top, right] = layoutSides(["top", "right"], W, H, 0.25, 1, N, 2);
    expect(top!.rect.x + top!.rect.w).toBeLessThanOrEqual(right!.rect.x);
  });
});

describe("readBarConfig", () => {
  const cfg = (o: Record<string, unknown>) => readBarConfig(o as unknown as HudSettings);

  it("falls back to the legacy `bars` setting and to today's behaviour", () => {
    expect(cfg({ bars: "bottom" })).toMatchObject({ sides: ["bottom"], response: "spectrum", color: "theme", peaks: true, depth: 0.25, span: 1 });
    expect(cfg({ bars: "sides" }).sides).toEqual(["left", "right"]);
    expect(cfg({ bars: "off" }).sides).toEqual([]);
    expect(cfg({}).sides).toEqual([]);
  });

  it("reads the new fields and clamps them", () => {
    const c = cfg({ barSides: ["top", "left", "right"], barDepth: 2, barSpan: 0, barResponse: "wave", barPeaks: false, barColor: "album-multi", barsOpacity: 0.3 });
    expect(c).toMatchObject({ sides: ["top", "left"], depth: 0.5, span: 0.3, response: "wave", peaks: false, color: "album-multi", opacity: 0.3 });
  });

  it("an explicit empty barSides wins over the legacy field", () => {
    expect(cfg({ barSides: [], bars: "bottom" }).sides).toEqual([]);
  });

  it("ignores junk", () => {
    expect(normalizeSides(["bottom", "bottom", "diagonal", 4])).toEqual(["bottom"]);
    expect(cfg({ barResponse: "nonsense", barColor: 7, barDepth: "x" })).toMatchObject({ response: "spectrum", color: "theme", depth: 0.25 });
  });
});

describe("barBounds", () => {
  it("is just the strip the rows use, inside the window", () => {
    const rows = layoutSides(["bottom"], 1600, 1000, 0.2, 1, 64, 2);
    const b = barBounds(rows, 1600, 1000)!;
    expect(b.y + b.h).toBe(1000);
    expect(b.h).toBeLessThan(1000 * 0.5);
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.w).toBeLessThanOrEqual(1600);
    for (const r of rows) {
      expect(r.rect.y).toBeGreaterThanOrEqual(b.y);
      expect(r.rect.x).toBeGreaterThanOrEqual(b.x);
    }
  });

  it("covers both rows when bars run along two edges, and is null with none", () => {
    const rows = layoutSides(["bottom", "left"], 1600, 1000, 0.2, 1, 64, 2);
    const b = barBounds(rows, 1600, 1000)!;
    for (const r of rows) {
      expect(r.rect.x).toBeGreaterThanOrEqual(b.x);
      expect(Math.ceil(r.rect.x + r.rect.w)).toBeLessThanOrEqual(b.x + b.w);
      expect(Math.ceil(r.rect.y + r.rect.h)).toBeLessThanOrEqual(b.y + b.h);
    }
    expect(barBounds([], 1600, 1000)).toBeNull();
  });
});
