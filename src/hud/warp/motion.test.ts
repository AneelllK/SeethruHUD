import { describe, expect, it } from "vitest";
import { MOTION, cameraRoll, follow, musicDrive, starSpeed, streakLength, vanishOffset } from "./motion";

describe("star trail motion", () => {
  it("never stalls: speed is at least the cruise, even in silence", () => {
    expect(starSpeed(0, 0)).toBe(MOTION.cruise);
    expect(MOTION.cruise).toBeGreaterThan(0.3);
    expect(starSpeed(1, 1)).toBeGreaterThan(starSpeed(0.5, 0.2));
  });

  it("a beat push is a bounded addition on top of the cruise, not a separate regime", () => {
    const rest = starSpeed(0.3, 0);
    const pushed = starSpeed(0.3, 1);
    expect(pushed / rest).toBeLessThan(2);
  });

  it("follows with a fast attack and a slow release", () => {
    let up = 0;
    for (let i = 0; i < 7; i++) up = follow(up, 1, 1 / 60, MOTION.attackTau, MOTION.releaseTau); // ~117 ms
    expect(up).toBeGreaterThan(0.55);
    expect(up).toBeLessThan(0.7);
    let down = 1;
    for (let i = 0; i < 36; i++) down = follow(down, 0, 1 / 60, MOTION.attackTau, MOTION.releaseTau); // 600 ms
    expect(down).toBeGreaterThan(0.3);
    expect(down).toBeLessThan(0.45);
  });

  it("does not jump in one frame", () => {
    expect(follow(0, 1, 1 / 60, MOTION.attackTau, MOTION.releaseTau)).toBeLessThan(0.2);
  });

  it("clamps the music drive to 0..1", () => {
    expect(musicDrive(2, 2, 2)).toBe(1);
    expect(musicDrive(-1, 0, 0)).toBe(0);
    expect(musicDrive(1, 0, 0)).toBeCloseTo(0.55);
  });

  it("scales the streak with speed within bounds", () => {
    expect(streakLength(0.5)).toBeLessThan(streakLength(1.2));
    expect(streakLength(0)).toBe(MOTION.streakMin);
    expect(streakLength(100)).toBe(MOTION.streakMax);
  });

  it("keeps the vanishing point and camera roll small and bounded over time", () => {
    const o = { x: 0, y: 0 };
    for (let t = 0; t < 600; t += 0.7) {
      vanishOffset(t, o);
      expect(Math.abs(o.x)).toBeLessThan(0.06);
      expect(Math.abs(o.y)).toBeLessThan(0.06);
      expect(Math.abs(cameraRoll(t, 1))).toBeLessThan(0.2);
    }
  });
});
