import { describe, expect, it } from "vitest";
import { AudioStallDetector } from "./audioWatchdog";

/** Feeds a frame every 16 ms from `from` to `to`, then returns check() at `to`. */
function run(d: AudioStallDetector, from: number, to: number, silent: boolean, playing = true): boolean {
  d.check(from, playing); // the HUD polls once a second, so playback is noticed at the start
  for (let t = from; t <= to; t += 16) d.frame(t, silent);
  return d.check(to, playing);
}

describe("AudioStallDetector", () => {
  it("never restarts while audio flows", () => {
    const d = new AudioStallDetector();
    expect(run(d, 0, 60_000, false)).toBe(false);
  });

  it("restarts after sustained digital silence while playing", () => {
    const d = new AudioStallDetector();
    expect(run(d, 0, 3000, true)).toBe(false);
    expect(run(d, 3000, 4100, true)).toBe(true);
  });

  it("ignores silence while paused, and counts from when playback starts", () => {
    const d = new AudioStallDetector();
    expect(run(d, 0, 30_000, true, false)).toBe(false);
    expect(d.check(30_100, true)).toBe(false); // silence before playing does not count
    expect(run(d, 30_100, 33_000, true)).toBe(false);
    expect(run(d, 33_000, 34_200, true)).toBe(true);
  });

  it("restarts when frames stop arriving altogether", () => {
    const d = new AudioStallDetector();
    run(d, 0, 1000, false);
    expect(d.check(2000, true)).toBe(false);
    expect(d.check(3600, true)).toBe(true);
  });

  it("backs off between restarts while the audio stays dead, and resets once it returns", () => {
    const d = new AudioStallDetector();
    run(d, 0, 4100, true);
    expect(d.check(4100, true)).toBe(true);
    d.restarted(4100);
    expect(run(d, 4100, 8100, true)).toBe(false); // inside the cooldown (12 s after the first doubling)
    expect(run(d, 8100, 16_200, true)).toBe(true);
    d.restarted(16_200);
    run(d, 16_200, 20_000, false); // audio is back
    expect(d.check(20_000, true)).toBe(false);
    run(d, 20_000, 40_000, true); // dies again later: the base cooldown applies again
    expect(d.check(40_000, true)).toBe(true);
  });
});
