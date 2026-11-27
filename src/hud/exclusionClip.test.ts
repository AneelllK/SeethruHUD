import { describe, expect, it } from "vitest";
import { buildExclusionClip, MAX_EXCLUSIONS, rectIntersects, sameRects, sanitizeExclusions } from "./exclusionClip";

const r = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

describe("sanitizeExclusions", () => {
  it("keeps well-formed rects", () => {
    expect(sanitizeExclusions([r(1, 2, 3, 4)])).toEqual([r(1, 2, 3, 4)]);
  });
  it("drops non-finite, non-numeric, zero-sized and malformed entries", () => {
    const bad = [r(NaN, 0, 5, 5), r(0, 0, 0, 5), r(0, 0, 5, -1), { x: "1", y: 0, w: 5, h: 5 }, null, 7, r(0, 0, Infinity, 5), {}];
    expect(sanitizeExclusions([...bad, r(0, 0, 5, 5)])).toEqual([r(0, 0, 5, 5)]);
  });
  it("returns [] for anything that is not an array", () => {
    for (const v of [undefined, null, {}, "x", 3]) expect(sanitizeExclusions(v)).toEqual([]);
  });
});

describe("rectIntersects / sameRects", () => {
  it("detects overlap, not touching edges", () => {
    expect(rectIntersects(r(0, 0, 10, 10), r(5, 5, 10, 10))).toBe(true);
    expect(rectIntersects(r(0, 0, 10, 10), r(10, 0, 5, 5))).toBe(false);
    expect(rectIntersects(r(0, 0, 10, 10), r(20, 20, 5, 5))).toBe(false);
  });
  it("compares lists by value", () => {
    expect(sameRects([r(1, 2, 3, 4)], [r(1, 2, 3, 4)])).toBe(true);
    expect(sameRects([r(1, 2, 3, 4)], [r(1, 2, 3, 5)])).toBe(false);
    expect(sameRects([], [r(1, 2, 3, 4)])).toBe(false);
  });
});

describe("buildExclusionClip", () => {
  it("is undefined for no holes or an invalid viewport", () => {
    expect(buildExclusionClip([], 100, 100)).toBeUndefined();
    expect(buildExclusionClip([r(0, 0, 10, 10)], 0, 100)).toBeUndefined();
    expect(buildExclusionClip([r(0, 0, 10, 10)], NaN, 100)).toBeUndefined();
  });
  it("cuts one rectangle out of the viewport (even-odd)", () => {
    expect(buildExclusionClip([r(10, 20, 30, 40)], 200, 100)).toBe('path(evenodd, "M0 0H200V100H0Z M10 20H40V60H10Z")');
  });
  it("clamps to the viewport and rounds", () => {
    expect(buildExclusionClip([r(-10, -5, 30, 20.4), r(190.6, 90, 50, 50)], 200, 100)).toBe(
      'path(evenodd, "M0 0H200V100H0Z M0 0H20V15H0Z M191 90H200V100H191Z")',
    );
  });
  it("drops rects outside the viewport, empty or NaN; undefined when none are left", () => {
    expect(buildExclusionClip([r(300, 0, 10, 10), r(0, 0, NaN, 5), r(5, 5, 0, 5)], 200, 100)).toBeUndefined();
  });
  it("merges overlapping rects so the overlap is not filled back in", () => {
    const clip = buildExclusionClip([r(0, 0, 10, 10), r(5, 0, 10, 10)], 100, 100);
    expect(clip).toBe('path(evenodd, "M0 0H100V100H0Z M0 0H15V10H0Z")');
  });
  it("keeps an L-shaped union exact", () => {
    const clip = buildExclusionClip([r(0, 0, 10, 20), r(0, 10, 30, 10)], 100, 100)!;
    expect(clip).toContain("M0 0H10V10H0Z");
    expect(clip).toContain("M0 10H30V20H0Z");
  });
  it("uses at most MAX_EXCLUSIONS rects", () => {
    const many = Array.from({ length: MAX_EXCLUSIONS + 10 }, (_, i) => r(i * 20, 0, 10, 10));
    const clip = buildExclusionClip(many, 5000, 100)!;
    expect(clip.match(/Z/g)).toHaveLength(MAX_EXCLUSIONS + 1);
  });
});
