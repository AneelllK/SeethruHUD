import { describe, expect, it } from "vitest";
import { WeatherAudio } from "./audio";

const loud = { bass: 1, mids: 1, treble: 1, beat: 0 };

describe("WeatherAudio", () => {
  it("eases the beat in (no instant step) and caps it", () => {
    const a = new WeatherAudio();
    a.feed({ ...loud, beat: 1 }, 0);
    a.step(1 / 60, 0);
    expect(a.beat).toBeGreaterThan(0);
    expect(a.beat).toBeLessThan(0.5); // ~25-30 ms attack: one 16 ms frame is well short of the peak
    for (let i = 1; i < 30; i++) {
      a.feed({ ...loud, beat: 1 }, i * 16);
      a.step(1 / 60, i * 16);
    }
    expect(a.beat).toBeLessThanOrEqual(WeatherAudio.BEAT_CAP + 1e-9);
    expect(a.beat).toBeGreaterThan(0.8);
  });

  it("counts one onset per beat even when it steps more often than it is fed", () => {
    const a = new WeatherAudio();
    let t = 0;
    for (let beat = 0; beat < 4; beat++) {
      let b = 0.9;
      for (let f = 0; f < 30; f++) {
        a.feed({ ...loud, beat: b }, t);
        a.step(1 / 120, t);
        a.step(1 / 120, t + 8); // an extra rAF step between two feeds
        b *= Math.exp(-(1 / 60) / 0.12);
        t += 16;
      }
    }
    expect(a.beats).toBe(4);
  });

  it("relaxes to silence when the bus stops delivering frames", () => {
    const a = new WeatherAudio();
    for (let i = 0; i < 60; i++) {
      a.feed(loud, i * 16);
      a.step(1 / 60, i * 16);
    }
    expect(a.energy).toBeGreaterThan(0.3);
    for (let i = 60; i < 60 + 600; i++) a.step(1 / 60, i * 16); // 10 s with no feed
    expect(a.bass).toBeLessThan(0.02);
    expect(a.energy).toBeLessThan(0.05);
  });

  it("keeps the gust bounded and lets it die down", () => {
    const a = new WeatherAudio();
    let t = 0;
    for (let i = 0; i < 2000; i++) {
      a.feed({ ...loud, beat: i % 30 === 0 ? 1 : 0 }, t);
      a.step(1 / 60, t);
      t += 16;
      expect(Math.abs(a.gust)).toBeLessThanOrEqual(1);
    }
    for (let i = 0; i < 900; i++) a.step(1 / 60, (t += 16));
    expect(Math.abs(a.gust)).toBeLessThan(0.05);
  });
});
