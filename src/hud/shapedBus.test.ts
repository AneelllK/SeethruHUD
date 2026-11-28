import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => false) }));
vi.mock("../lib/tauri", () => ({ inTauri: false, debugLog: () => {} }));

import type { AudioFrame } from "../audio/AudioEngine";
import type { Reactive } from "../audio/reactive";
import { FrameBus, ShapedBus } from "./usePulseDriver";

const r: Reactive = { bass: 0.9, mids: 0.8, treble: 0.7, beat: 0, spectrumGain: 1, sensitivity: 1, autoGain: true, warm: 1, hit: 1, hitBass: 1 };
const f = {} as AudioFrame;

describe("ShapedBus", () => {
  it("passes the shared object through at the default and subscribes only while it has sinks", () => {
    const parent = new FrameBus();
    const add = vi.spyOn(parent, "add");
    const bus = new ShapedBus(parent);
    expect(add).not.toHaveBeenCalled();
    const got: Reactive[] = [];
    const off = bus.add((x) => got.push(x));
    expect(add).toHaveBeenCalledTimes(1);
    parent.emit(r, f, 16);
    expect(got[0]).toBe(r);
    off();
    parent.emit(r, f, 32);
    expect(got).toHaveLength(1);
  });

  it("applies its k", () => {
    const parent = new FrameBus();
    const bus = new ShapedBus(parent);
    bus.k = 2;
    let beat = 0;
    bus.add((x) => (beat = x.beat));
    parent.emit(r, f, 16);
    expect(beat).toBeGreaterThan(0.9);
  });
});
