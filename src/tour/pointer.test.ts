import { describe, expect, it } from "vitest";
import { curvePoint, easeInOutCubic, travelMs } from "./pointer";
import { prefersReducedMotion } from "./reducedMotion";
import { DEMO_CHANNEL_KEY, DEMO_FLAG_FRESH_MS, encodeDemoFlag, parseDemoFlag, toDemoTrackId } from "../hud/demo";

describe("pointer motion", () => {
  it("eases from 0 to 1 monotonically", () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    let prev = 0;
    for (let t = 0.05; t <= 1; t += 0.05) {
      const v = easeInOutCubic(t);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
  it("the curve starts and ends exactly on its endpoints", () => {
    const a = { x: 10, y: 20 };
    const b = { x: 300, y: 150 };
    expect(curvePoint(a, b, 0)).toEqual(a);
    const e = curvePoint(a, b, 1);
    expect(e.x).toBeCloseTo(300);
    expect(e.y).toBeCloseTo(150);
  });
  it("travel time is bounded", () => {
    expect(travelMs(0)).toBeGreaterThanOrEqual(400);
    expect(travelMs(100000)).toBe(1300);
  });
});

describe("reduced motion", () => {
  it("reads the media query, and fails safe", () => {
    expect(prefersReducedMotion(() => ({ matches: true }))).toBe(true);
    expect(prefersReducedMotion(() => ({ matches: false }))).toBe(false);
    expect(prefersReducedMotion(() => { throw new Error("x"); })).toBe(false);
    expect(prefersReducedMotion(undefined)).toBe(false);
  });
});

describe("demo channel flag", () => {
  it("round-trips and expires a stale 'on' (crash mid-tour)", () => {
    const raw = encodeDemoFlag(true, "cc0", 1000);
    expect(parseDemoFlag(raw, 1000 + 500)).toEqual({ on: true, track: "cc0" });
    expect(parseDemoFlag(raw, 1000 + DEMO_FLAG_FRESH_MS + 1)).toBeNull();
    expect(parseDemoFlag(encodeDemoFlag(false, "original", 1000), 1e9)).toEqual({ on: false, track: "original" });
    expect(parseDemoFlag("junk", 0)).toBeNull();
    expect(parseDemoFlag(null, 0)).toBeNull();
    expect(toDemoTrackId("whatever")).toBe("original");
    expect(DEMO_CHANNEL_KEY).toBe("audiovisualizer.tour.demo");
  });
});
