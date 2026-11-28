import { describe, expect, it } from "vitest";
import { WeatherAudio } from "./audio";
import { Rain, RAIN_CAP } from "./rain";

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** Drops visible in the upper 40 % of the screen, 1 frame after a beat at the given reactivity. */
function visibleAfterBeat(k: number): number {
  const r = new Rain(seeded(7));
  r.resize(1600, 1000);
  r.reset();
  const a = new WeatherAudio();
  let t = 0;
  const frame = (beat: number) => {
    a.feed({ bass: 0.3, mids: 0.3, treble: 0.3, beat, reactivity: k }, t);
    a.step(1 / 60, t);
    r.step(1 / 60, a);
    t += 1000 / 60;
  };
  for (let i = 0; i < 180; i++) frame(0);
  const before = count(r);
  frame(0.9);
  return count(r) - before;
}

function count(r: Rain): number {
  const { y, alive } = r as unknown as { y: Float32Array; alive: Uint8Array };
  let n = 0;
  for (let i = 0; i < RAIN_CAP; i++) if (alive[i] && y[i]! >= 0 && y[i]! <= 400) n++;
  return n;
}

describe("Rain beat burst", () => {
  it("adds drops in view on the beat only when Reactivity is raised", () => {
    expect(visibleAfterBeat(1)).toBeLessThan(5);
    expect(visibleAfterBeat(2)).toBeGreaterThan(20);
  });
});
