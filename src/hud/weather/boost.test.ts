import { describe, expect, it } from "vitest";
import { WeatherAudio } from "./audio";

describe("WeatherAudio reactivity boost", () => {
  it("is 0 at Default or below and eases to 1 at 200%", () => {
    const a = new WeatherAudio();
    for (const k of [undefined, 1, 0.5]) {
      a.feed({ bass: 0.5, mids: 0.5, treble: 0.5, beat: 0, reactivity: k }, 0);
      a.step(1, 0);
      expect(a.boost).toBe(0);
    }
    for (let t = 0; t < 2000; t += 16) {
      a.feed({ bass: 0.5, mids: 0.5, treble: 0.5, beat: 0, reactivity: 2 }, t);
      a.step(0.016, t);
    }
    expect(a.boost).toBeGreaterThan(0.99);
  });

  it("raised reactivity makes beat gusts stronger", () => {
    const gust = (k: number) => {
      const a = new WeatherAudio();
      for (let t = 0; t < 2000; t += 16) {
        a.feed({ bass: 0.5, mids: 0.5, treble: 0.5, beat: 0, reactivity: k }, t);
        a.step(0.016, t);
      }
      a.feed({ bass: 0.9, mids: 0.5, treble: 0.5, beat: 0.9, reactivity: k }, 2000);
      a.step(0.016, 2000);
      for (let t = 2016; t < 2600; t += 16) {
        a.feed({ bass: 0.5, mids: 0.5, treble: 0.5, beat: 0, reactivity: k }, t);
        a.step(0.016, t);
      }
      return Math.abs(a.gust);
    };
    expect(gust(2)).toBeGreaterThan(gust(1) * 2);
  });
});
