import { describe, expect, it } from "vitest";
import { alignFor, effectiveTemplate, isCompactRegion, normalizeRegion, regionAlign, regionRect } from "./region";

const VW = 1920;
const VH = 1080;

describe("regionRect", () => {
  it("full is the margin-inset screen", () => {
    expect(regionRect(VW, VH, { grid: "full", cells: [0] })).toEqual({ x: 96, y: 65, width: 1728, height: 907 });
  });

  it("2x2 cells tile the area without overlapping and stay inside it", () => {
    const rects = [0, 1, 2, 3].map((cell) => regionRect(VW, VH, { grid: "2x2", cells: [cell] }));
    expect(rects[0]!.x).toBeLessThan(rects[1]!.x);
    expect(rects[0]!.x + rects[0]!.width).toBeLessThan(rects[1]!.x);
    expect(rects[0]!.y + rects[0]!.height).toBeLessThan(rects[2]!.y);
    expect(rects[0]!.width).toBe(rects[3]!.width);
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(VW * 0.05);
      expect(r.x + r.width).toBeLessThanOrEqual(VW * 0.95);
      expect(r.y).toBeGreaterThanOrEqual(VH * 0.06);
      expect(r.y + r.height).toBeLessThanOrEqual(VH * 0.9);
    }
  });

  it("3x3 centre cell is centred", () => {
    const r = regionRect(VW, VH, { grid: "3x3", cells: [4] });
    expect(r.x + r.width / 2).toBeCloseTo(VW / 2, -1);
    expect(r.width).toBeLessThan(VW / 3);
  });
});

describe("alignment", () => {
  it("is natural per cell", () => {
    expect(regionAlign({ grid: "2x2", cells: [0] })).toEqual({ h: "left", v: "top" });
    expect(regionAlign({ grid: "2x2", cells: [3] })).toEqual({ h: "right", v: "bottom" });
    expect(regionAlign({ grid: "3x3", cells: [4] })).toEqual({ h: "center", v: "middle" });
    expect(regionAlign({ grid: "3x3", cells: [5] })).toEqual({ h: "right", v: "middle" });
  });

  it("adapts templates to small cells", () => {
    expect(effectiveTemplate("split", { grid: "2x2", cells: [1] })).toBe("center");
    expect(effectiveTemplate("right", { grid: "3x3", cells: [0] })).toBe("cascade");
    expect(effectiveTemplate("cascade", { grid: "3x3", cells: [2] })).toBe("right");
    expect(effectiveTemplate("split", { grid: "full", cells: [0] })).toBe("split");
    expect(alignFor("center", { grid: "3x3", cells: [6] })).toEqual({ h: "left", v: "bottom" });
  });
});

describe("multi-select", () => {
  it("uses the bounding box of the selected cells", () => {
    const left = regionRect(VW, VH, { grid: "2x2", cells: [0, 2] });
    const tl = regionRect(VW, VH, { grid: "2x2", cells: [0] });
    const bl = regionRect(VW, VH, { grid: "2x2", cells: [2] });
    expect(left.x).toBe(tl.x);
    expect(left.y).toBe(tl.y);
    expect(left.y + left.height).toBe(bl.y + bl.height);
    expect(left.width).toBe(tl.width);
    const top = regionRect(VW, VH, { grid: "3x3", cells: [0, 1, 2] });
    expect(top.width).toBeGreaterThan(VW * 0.8);
    expect(top.height).toBeLessThan(VH / 3);
    const diag = regionRect(VW, VH, { grid: "3x3", cells: [0, 8] });
    expect(diag.width).toBeGreaterThan(VW * 0.8);
    expect(diag.height).toBeGreaterThan(VH * 0.7);
  });

  it("aligns by where the box sits", () => {
    expect(regionAlign({ grid: "2x2", cells: [0, 2] })).toEqual({ h: "left", v: "middle" });
    expect(regionAlign({ grid: "2x2", cells: [0, 1] })).toEqual({ h: "center", v: "top" });
    expect(regionAlign({ grid: "3x3", cells: [2, 5, 8] })).toEqual({ h: "right", v: "middle" });
    expect(regionAlign({ grid: "3x3", cells: [0, 1, 2] })).toEqual({ h: "center", v: "top" });
    expect(regionAlign({ grid: "3x3", cells: [3, 4] })).toEqual({ h: "left", v: "middle" });
  });
});

describe("normalizeRegion", () => {
  it("validates, dedupes and sorts", () => {
    expect(normalizeRegion({ grid: "3x3", cells: [8, 2, 2, 99, -1] })).toEqual({ grid: "3x3", cells: [2, 8] });
    expect(normalizeRegion({ grid: "2x2", cells: [] })).toEqual({ grid: "2x2", cells: [0] });
    expect(normalizeRegion({ grid: "full", cells: [5] })).toEqual({ grid: "full", cells: [0] });
    expect(normalizeRegion({ grid: "4x4", cells: [1] })).toBeNull();
    expect(normalizeRegion(null)).toBeNull();
  });
  it("migrates the legacy single cell", () => {
    expect(normalizeRegion({ grid: "3x3", cell: 8 })).toEqual({ grid: "3x3", cells: [8] });
    expect(normalizeRegion({ grid: "2x2", cell: 8 })).toEqual({ grid: "2x2", cells: [0] });
  });
});

describe("isCompactRegion", () => {
  it("is one or two 9-grid cells, or one 4-grid cell", () => {
    expect(isCompactRegion({ grid: "3x3", cells: [0] })).toBe(true);
    expect(isCompactRegion({ grid: "3x3", cells: [0, 1] })).toBe(true);
    expect(isCompactRegion({ grid: "3x3", cells: [0, 1, 2] })).toBe(false);
    expect(isCompactRegion({ grid: "2x2", cells: [3] })).toBe(true);
    expect(isCompactRegion({ grid: "2x2", cells: [0, 1] })).toBe(false);
    expect(isCompactRegion({ grid: "full", cells: [0] })).toBe(false);
  });
});
