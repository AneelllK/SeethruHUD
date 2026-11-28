import { useEffect, useRef, type RefObject } from "react";
import { AudioEngine, type AudioFrame } from "../audio/AudioEngine";
import { AudioConditioner, type Reactive } from "../audio/reactive";
import { startPreferredSource } from "../audio/preferredSource";
import { debugLog, inTauri } from "../lib/tauri";
import { invoke } from "@tauri-apps/api/core";
import { ReactivityProbe } from "../audio/reactivityProbe";
import { REACTIVITY_DEFAULT, ReactivityShaper } from "../audio/reactivity";

export type FrameSink = (reactive: Reactive, frame: AudioFrame, timeMs: number) => void;

/** Fan-out of the conditioned frames to the visual layers. */
export class FrameBus {
  protected readonly sinks = new Set<FrameSink>();
  add(sink: FrameSink): () => void {
    this.sinks.add(sink);
    return () => this.sinks.delete(sink);
  }
  emit(r: Reactive, f: AudioFrame, t: number): void {
    for (const s of this.sinks) s(r, f, t);
  }
}

/**
 * A layer's view of the bus with its Reactivity slider applied (`k`, 1 = unchanged). Subscribes to the parent only
 * while it has sinks of its own, so an idle layer costs nothing.
 */
export class ShapedBus extends FrameBus {
  k = REACTIVITY_DEFAULT;
  private readonly shaper = new ReactivityShaper();
  private offParent: (() => void) | null = null;
  private lastMs = 0;

  constructor(private readonly parent: FrameBus) {
    super();
  }

  override add(sink: FrameSink): () => void {
    const off = super.add(sink);
    if (!this.offParent) {
      this.shaper.reset();
      this.lastMs = 0;
      this.offParent = this.parent.add((r, f, t) => {
        const dt = this.lastMs ? Math.min(0.1, Math.max(0, (t - this.lastMs) / 1000)) : 1 / 60;
        this.lastMs = t;
        this.emit(this.shaper.apply(r, this.k, dt), f, t);
      });
    }
    return () => {
      off();
      if (this.sinks.size === 0 && this.offParent) {
        this.offParent();
        this.offParent = null;
      }
    };
  }
}

export interface PulseGain {
  autoGain: boolean;
  sensitivity: number;
}

/**
 * Runs the audio engine and the shared AudioConditioner (auto-gain +
 * sensitivity + beat), then feeds the result to `bus` (nebula, bars) and into
 * CSS custom properties on `root`:
 *   --pulse  smoothed bass 0..1
 *   --punch  1 on a beat (bass onset), decaying to 0
 *   --treble smoothed treble 0..1 (shimmer)
 * Written straight to the DOM so React never re-renders per frame.
 */
export function usePulseDriver(
  root: RefObject<HTMLElement | null>,
  active: boolean,
  bus: FrameBus,
  gain: PulseGain,
): void {
  const gainRef = useRef(gain);
  gainRef.current = gain;

  useEffect(() => {
    if (!active) return;
    const engine = new AudioEngine();
    const cond = new AudioConditioner();
    let pulse = 0;
    let lastMs = 0;
    let wP = -1;
    let wK = -1;
    let treble = 0;
    let wT = -1;
    const sum = { rb: 0, rm: 0, rt: 0, b: 0, m: 0, t: 0, beats: 0, n: 0 };
    let prevBeat = 0;
    // Debug measurement (AV_PROBE=1 in a debug build): summaries printed through log_line every 5 s.
    let probe: ReactivityProbe | null = null;
    let probeId = 0;
    let disposed = false;
    if (inTauri) {
      void invoke<boolean>("probe_enabled")
        .then((on) => {
          if (!on || disposed) return;
          probe = new ReactivityProbe();
          probeId = window.setInterval(() => {
            const line = probe?.flush(5);
            if (line) void invoke("log_line", { message: line }).catch(() => {});
          }, 5000);
        })
        .catch(() => {});
    }

    const off = engine.onFrame((frame, timeMs) => {
      const dt = lastMs ? Math.min(0.1, (timeMs - lastMs) / 1000) : 1 / 60;
      lastMs = timeMs;
      const r = cond.process(frame, dt, gainRef.current);
      bus.emit(r, frame, timeMs);
      probe?.push(frame, r, dt);

      sum.rb += frame.bass;
      sum.rm += frame.mids;
      sum.rt += frame.treble;
      sum.b += r.bass;
      sum.m += r.mids;
      sum.t += r.treble;
      if (r.beat > 0.45 && prevBeat <= 0.45) sum.beats++;
      prevBeat = r.beat;
      sum.n++;

      const el = root.current;
      if (!el) return;
      treble += (r.treble - treble) * (1 - Math.exp(-dt / 0.08));
      // Fast attack, slower release so the glow breathes instead of flickering.
      pulse += (r.bass - pulse) * (r.bass > pulse ? 0.6 : 1 - Math.exp(-dt / 0.12));

      // Skip DOM writes when nothing visibly changed.
      if (Math.abs(pulse - wP) > 0.005) {
        el.style.setProperty("--pulse", pulse.toFixed(3));
        wP = pulse;
      }
      if (Math.abs(r.beat - wK) > 0.005) {
        el.style.setProperty("--punch", r.beat.toFixed(3));
        wK = r.beat;
      }
      if (Math.abs(treble - wT) > 0.005) {
        el.style.setProperty("--treble", treble.toFixed(3));
        wT = treble;
      }
    });
    const logId = setInterval(() => {
      const src = engine.sourceLabel || "none";
      if (sum.n === 0) return debugLog(`audio: no frames src=${src}`);
      const f = (v: number) => (v / sum.n).toFixed(2);
      debugLog(
        `audio: raw ${f(sum.rb)}/${f(sum.rm)}/${f(sum.rt)} -> out ${f(sum.b)}/${f(sum.m)}/${f(sum.t)} ` +
          `beats ${sum.beats} gain=${gainRef.current.autoGain ? "auto" : "fixed"}x${gainRef.current.sensitivity.toFixed(2)} src=${src}`,
      );
      sum.rb = sum.rm = sum.rt = sum.b = sum.m = sum.t = sum.beats = sum.n = 0;
    }, 5000);
    // Deferred so a StrictMode throwaway mount is cancelled before opening devices.
    const t = setTimeout(() => void startPreferredSource(engine), 0);

    return () => {
      disposed = true;
      clearTimeout(t);
      clearInterval(logId);
      clearInterval(probeId);
      off();
      engine.dispose();
    };
  }, [root, active, bus]);
}
