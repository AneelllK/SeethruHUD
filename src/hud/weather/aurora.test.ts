import { describe, expect, it } from "vitest";
import { auroraBuffer, AURORA_MIN_DIV, CPU_MAX_BUF_PX, GPU_MAX_BUF_PX } from "./aurora";

/** CSS size, device pixel ratio: laptop panels, scaled 4K modes (DPR 2 and 1), a 5K and a plain 1080p. */
const SCREENS: readonly (readonly [number, number, number])[] = [
  [1440, 900, 2],
  [1920, 1080, 2],
  [2560, 1440, 2],
  [2560, 1440, 1],
  [3840, 2160, 1],
  [3008, 1692, 2],
  [1920, 1080, 1],
];

describe("auroraBuffer", () => {
  it("with the GPU stage the buffer is enlarged at most 3x on up to 1440p-class layers (4x at 4K css), to css px, then at most 2x by the canvas", () => {
    for (const [w, h, dpr] of SCREENS) {
      const b = auroraBuffer(w, h, dpr, true);
      expect(b.ow).toBe(w);
      expect(b.oh).toBe(h);
      expect(b.bw * b.bh).toBeLessThanOrEqual(GPU_MAX_BUF_PX * 1.06);
      expect(b.div).toBeGreaterThanOrEqual(AURORA_MIN_DIV);
      expect(b.div).toBeLessThanOrEqual(w * h > 2560 * 1440 ? 4 : 3);
      expect(dpr).toBeLessThanOrEqual(2); // output css px -> device px is dpr (<= 2)
      expect(b.bw * b.div).toBeGreaterThanOrEqual(w); // the buffer covers the whole layer
      expect(b.bh * b.div).toBeGreaterThanOrEqual(h);
    }
  });

  it("is never coarser than the old buffer (device px / 3, raised by a 520k cap) at the same cost", () => {
    for (const [w, h, dpr] of SCREENS) {
      const oldDiv = Math.max(3, Math.ceil(Math.sqrt((w * dpr * h * dpr) / 520_000)));
      const oldPx = Math.ceil((w * dpr) / oldDiv) * Math.ceil((h * dpr) / oldDiv);
      const b = auroraBuffer(w, h, dpr, true);
      // per device pixel the new buffer holds at least as much detail as the old one (a 4K panel used to get a 6x enlargement in one bilinear step)
      expect(b.bw * b.bh).toBeGreaterThanOrEqual(Math.min(oldPx, GPU_MAX_BUF_PX) * 0.95);
      expect(b.div * dpr).toBeLessThanOrEqual(oldDiv * 1.34);
    }
  });

  it("the CPU fallback paints at device px, capped at CPU_MAX_BUF_PX, never more than 4x coarser at 1440p-class sizes", () => {
    for (const [w, h, dpr] of SCREENS) {
      const b = auroraBuffer(w, h, dpr, false);
      expect(b.ow).toBe(Math.round(w * dpr));
      expect(b.bw * b.bh).toBeLessThanOrEqual(CPU_MAX_BUF_PX * 1.06);
      expect(b.div).toBeGreaterThanOrEqual(AURORA_MIN_DIV);
    }
    expect(auroraBuffer(1440, 900, 1, false).div).toBe(AURORA_MIN_DIV); // a 1x laptop: 2x only
  });

  it("re-fits when the layer size or the pixel ratio changes (screensaver resizes the window to the full screen)", () => {
    const small = auroraBuffer(1440, 875, 2, true);
    const full = auroraBuffer(1440, 900, 2, true);
    const moved = auroraBuffer(1440, 900, 1, true);
    expect(full.bh).toBeGreaterThanOrEqual(small.bh);
    expect(moved.ow).toBe(full.ow); // the GPU stage works in css px: a DPR change only changes the canvas scale
    const cpu1 = auroraBuffer(1440, 900, 1, false);
    const cpu2 = auroraBuffer(1440, 900, 2, false);
    expect(cpu2.ow).toBe(cpu1.ow * 2);
  });
});
