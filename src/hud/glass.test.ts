import { describe, expect, it } from "vitest";
import {
  MaskThrottle,
  baselineY,
  buildMask,
  drawMask,
  maskScale,
  maskOutsideHoles,
  masksDiffer,
  maskSignature,
  rectsDiffer,
  unionRect,
  type GlassRect,
  type GlyphMask,
  type MaskContext,
  type ThrottleEnv,
} from "./glass";

const R = (x = 100, y = 200, w = 400, h = 120): GlassRect => ({ x, y, w, h });
const word = (text: string, x: number, w = 100) => ({ text, x, y: 4, w, h: 60, font: "900 60px sans-serif", spacing: -2 });
const M = (x = 100, words = [word("hello", 4), word("glass", 120)]): GlyphMask => ({ rect: R(x), words });

/** Manual clock + timer queue. */
function fakeEnv() {
  let t = 1000;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const env: ThrottleEnv = {
    now: () => t,
    setTimer: (fn, ms) => {
      const id = next++;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimer: (id) => void timers.delete(id as number),
  };
  const advance = (ms: number): void => {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      t = Math.max(t, due[1].at);
      due[1].fn();
    }
    t = end;
  };
  return { env, advance, pending: () => timers.size };
}

describe("rectsDiffer", () => {
  it("ignores changes within the tolerance", () => {
    expect(rectsDiffer(R(), R(101, 201, 401, 119))).toBe(false);
    expect(rectsDiffer(R(), R(102))).toBe(true);
    expect(rectsDiffer(R(), R(100, 200, 400, 123))).toBe(true);
  });
  it("treats null as different from any rect only", () => {
    expect(rectsDiffer(null, null)).toBe(false);
    expect(rectsDiffer(null, R())).toBe(true);
    expect(rectsDiffer(R(), null)).toBe(true);
  });
});

describe("unionRect / buildMask", () => {
  it("is the padded union, snapped outwards to whole pixels", () => {
    expect(unionRect([{ x: 10.4, y: 20.2, w: 100, h: 50 }, { x: 150, y: 30, w: 40.5, h: 80 }], 2)).toEqual({ x: 8, y: 18, w: 185, h: 94 });
  });
  it("rejects nothing, tiny and invalid boxes", () => {
    expect(unionRect([], 2)).toBeNull();
    expect(unionRect([{ x: 0, y: 0, w: 3, h: 3 }], 0)).toBeNull();
    expect(unionRect([{ x: NaN, y: 0, w: 100, h: 50 }], 2)).toBeNull();
  });
  it("positions the words relative to the rect and drops blank ones", () => {
    const m = buildMask(
      [
        { text: "Hi", box: { x: 110, y: 205, w: 50, h: 40 }, font: "f", spacing: 0 },
        { text: " ", box: { x: 170, y: 205, w: 5, h: 40 }, font: "f", spacing: 0 },
        { text: "there", box: { x: 180, y: 210, w: 90, h: 40 }, font: "f", spacing: -1.234 },
      ],
      4,
    )!;
    expect(m.rect).toEqual({ x: 106, y: 201, w: 168, h: 53 });
    expect(m.words.map((w) => [w.text, w.x, w.y])).toEqual([["Hi", 4, 4], ["there", 74, 9]]);
    expect(m.words[1]!.spacing).toBe(-1.2);
  });
});

describe("masksDiffer", () => {
  it("is false for identical masks and for rect jitter within 1 px", () => {
    expect(masksDiffer(M(), M())).toBe(false);
    expect(masksDiffer(M(), M(101))).toBe(false);
  });
  it("sees moved rects, other words and other fonts", () => {
    expect(masksDiffer(M(), M(103))).toBe(true);
    expect(masksDiffer(M(), M(100, [word("hello", 4), word("glass", 121)]))).toBe(true);
    expect(masksDiffer(M(), M(100, [word("hello", 4), word("moon!", 120)]))).toBe(true);
    const f = M();
    f.words[0] = { ...f.words[0]!, font: "700 60px serif" };
    expect(masksDiffer(M(), f)).toBe(true);
  });
  it("treats null as different from any mask only", () => {
    expect(masksDiffer(null, null)).toBe(false);
    expect(masksDiffer(null, M())).toBe(true);
    expect(masksDiffer(M(), null)).toBe(true);
    expect(maskSignature(M())).toContain("hello");
  });
});

describe("drawMask", () => {
  it("draws every word in white at its baseline, scaled to device pixels", () => {
    const calls: string[] = [];
    const ctx = {
      font: "",
      fillStyle: "",
      textBaseline: "top",
      letterSpacing: "",
      setTransform: (...a: number[]) => void calls.push(`T${a.join(",")}`),
      clearRect: () => void calls.push("clear"),
      fillText: (t: string, x: number, y: number) => void calls.push(`${t}@${x},${y}|${ctx.font}|${ctx.letterSpacing}`),
      measureText: () => ({ fontBoundingBoxAscent: 50, fontBoundingBoxDescent: 14, actualBoundingBoxAscent: 40, actualBoundingBoxDescent: 10 }),
    } as unknown as MaskContext;
    drawMask(ctx, M(), 2);
    expect(calls[0]).toBe("T2,0,0,2,0,0");
    // h 60, glyph area 64 centred: baseline = 4 + (60 - 64) / 2 + 50 = 52
    expect(calls[2]).toBe("hello@4,52|900 60px sans-serif|-2px");
    expect(calls[3]).toBe("glass@120,52|900 60px sans-serif|-2px");
    expect(ctx.fillStyle).toBe("#fff");
    expect(ctx.textBaseline).toBe("alphabetic");
  });
  it("centres the glyph area in the line box", () => {
    expect(baselineY(10, 60, 50, 14)).toBe(10 + (60 - 64) / 2 + 50);
  });
  it("caps the raster scale so no side exceeds 4096 px", () => {
    expect(maskScale(R(0, 0, 1000, 200), 2)).toBe(2);
    expect(maskScale(R(0, 0, 3000, 200), 2)).toBeCloseTo(4096 / 3000);
    expect(maskScale(R(0, 0, 100, 100), NaN)).toBe(1);
  });
});

describe("MaskThrottle", () => {
  const setup = () => {
    const sent: (GlyphMask | null)[] = [];
    const f = fakeEnv();
    const th = new MaskThrottle((m) => void sent.push(m), 85, f.env);
    return { sent, th, ...f };
  };

  it("sends the first mask at once", () => {
    const { sent, th } = setup();
    th.push(M(), 0.6);
    expect(sent).toEqual([M()]);
  });

  it("skips an unchanged mask", () => {
    const { sent, th, advance } = setup();
    th.push(M(), 0.6);
    advance(500);
    th.push(M(101), 0.6);
    th.push(M(), 0.6);
    advance(500);
    expect(sent).toHaveLength(1);
  });

  it("limits to ~12 updates per second and keeps the latest value (trailing edge)", () => {
    const { sent, th, advance } = setup();
    th.push(M(100), 0.6);
    advance(30);
    th.push(M(150), 0.6);
    advance(30);
    th.push(M(200), 0.6);
    expect(sent).toHaveLength(1);
    advance(24);
    expect(sent).toHaveLength(1);
    advance(2);
    expect(sent).toEqual([M(100), M(200)]);
  });

  it("drops a pending update when the mask returns to the sent one", () => {
    const { sent, th, advance, pending } = setup();
    th.push(M(100), 0.6);
    advance(10);
    th.push(M(300), 0.6);
    expect(pending()).toBe(1);
    th.push(M(100), 0.6);
    expect(pending()).toBe(0);
    advance(500);
    expect(sent).toHaveLength(1);
  });

  it("sends a strength change even when the mask did not change, and a new line", () => {
    const { sent, th, advance } = setup();
    th.push(M(), 0.6);
    advance(200);
    th.push(M(), 0.9);
    expect(sent).toHaveLength(2);
    advance(200);
    th.push(M(100, [word("next", 4), word("line", 120)]), 0.9);
    expect(sent).toHaveLength(3);
  });

  it("hide sends null immediately, once", () => {
    const { sent, th, advance } = setup();
    th.push(M(), 0.6);
    advance(10);
    th.hide();
    th.hide();
    expect(sent).toEqual([M(), null]);
    th.push(null, 0.6);
    advance(500);
    expect(sent).toHaveLength(2);
  });

  it("never sends null when nothing was shown, and dispose hides", () => {
    const { sent, th, advance } = setup();
    th.push(null, 0.6);
    th.dispose();
    expect(sent).toEqual([]);
    th.push(M(), 0.6);
    advance(10);
    th.push(M(400), 0.6); // pending
    th.dispose();
    advance(500);
    expect(sent).toEqual([M(), null]);
  });
});

describe("maskOutsideHoles", () => {
  // M(): rect at x=100,y=200; words "hello" at page x 104..204 and "glass" at 220..320, both y 204..264.
  it("returns the same mask without holes or when no word is touched", () => {
    const m = M();
    expect(maskOutsideHoles(m, [])).toBe(m);
    expect(maskOutsideHoles(m, [{ x: 500, y: 0, w: 50, h: 50 }])).toBe(m);
    expect(maskOutsideHoles(null, [R()])).toBeNull();
  });
  it("drops only the words a hole touches", () => {
    const out = maskOutsideHoles(M(), [{ x: 300, y: 250, w: 100, h: 100 }])!;
    expect(out.words.map((w) => w.text)).toEqual(["hello"]);
    expect(out.rect).toEqual(R());
  });
  it("does not count touching edges", () => {
    expect(maskOutsideHoles(M(), [{ x: 204, y: 204, w: 10, h: 10 }])!.words).toHaveLength(2);
  });
  it("is null when every word is covered", () => {
    expect(maskOutsideHoles(M(), [{ x: 0, y: 0, w: 1000, h: 1000 }])).toBeNull();
  });
});
