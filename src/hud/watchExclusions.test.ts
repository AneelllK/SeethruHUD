import { describe, expect, it, vi } from "vitest";
import { watchExclusions, type ExclusionSource } from "./watchExclusions";
import type { Rect } from "./exclusionClip";

const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const tick = () => new Promise((res) => setTimeout(res, 0));

function fake(current: Rect[]) {
  let emit: (p: unknown) => void = () => {};
  const unlisten = vi.fn();
  const order: string[] = [];
  let resolveCurrent: (v: Rect[]) => void = () => {};
  const source: ExclusionSource = {
    listen: (cb) => {
      order.push("listen");
      emit = cb;
      return Promise.resolve(unlisten);
    },
    current: () => {
      order.push("current");
      return new Promise((res) => (resolveCurrent = () => res(current)));
    },
  };
  return { source, emit: (p: unknown) => emit(p), unlisten, order, answer: () => resolveCurrent(current) };
}

describe("watchExclusions", () => {
  it("subscribes first, then applies the current value", async () => {
    const f = fake([r(1, 2, 3, 4)]);
    const apply = vi.fn();
    watchExclusions(f.source, apply);
    await tick();
    f.answer();
    await tick();
    expect(f.order).toEqual(["listen", "current"]);
    expect(apply).toHaveBeenCalledWith([r(1, 2, 3, 4)]);
  });
  it("ignores the current value when an event arrived meanwhile", async () => {
    const f = fake([r(1, 1, 1, 1)]);
    const apply = vi.fn();
    watchExclusions(f.source, apply);
    await tick();
    f.emit([r(9, 9, 9, 9)]);
    f.answer();
    await tick();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith([r(9, 9, 9, 9)]);
  });
  it("sanitizes event payloads", async () => {
    const f = fake([]);
    const apply = vi.fn();
    watchExclusions(f.source, apply);
    await tick();
    f.emit([r(0, 0, 5, 5), { x: NaN }, "junk"]);
    f.emit(null);
    expect(apply.mock.calls).toEqual([[[r(0, 0, 5, 5)]], [[]]]);
  });
  it("cleans up: unlistens and applies nothing afterwards", async () => {
    const f = fake([r(1, 1, 1, 1)]);
    const apply = vi.fn();
    const stop = watchExclusions(f.source, apply);
    await tick();
    stop();
    expect(f.unlisten).toHaveBeenCalledTimes(1);
    f.emit([r(2, 2, 2, 2)]);
    f.answer();
    await tick();
    expect(apply).not.toHaveBeenCalled();
  });
  it("unlistens at once when disposed before the subscription resolved", async () => {
    const unlisten = vi.fn();
    const source: ExclusionSource = { listen: () => Promise.resolve(unlisten), current: () => Promise.resolve([]) };
    const stop = watchExclusions(source, vi.fn());
    stop();
    await tick();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
