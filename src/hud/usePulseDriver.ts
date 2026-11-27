import { useEffect, useRef, type RefObject } from "react";
import { AudioEngine, type AudioFrame } from "../audio/AudioEngine";
import { AudioConditioner, type Reactive } from "../audio/reactive";
import { startPreferredSource } from "../audio/preferredSource";
import { debugLog } from "../lib/tauri";

export type FrameSink = (reactive: Reactive, frame: AudioFrame, timeMs: number) => void;

/** Fan-out of the conditioned frames to the visual layers. */
export class FrameBus {
  private readonly sinks = new Set<FrameSink>();
  add(sink: FrameSink): () => void {
    this.sinks.add(sink);
    return () => this.sinks.delete(sink);
  }
  emit(r: Reactive, f: AudioFrame, t: number): void {
    for (const s of this.sinks) s(r, f, t);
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

    const off = engine.onFrame((frame, timeMs) => {
      const dt = lastMs ? Math.min(0.1, (timeMs - lastMs) / 1000) : 1 / 60;
      lastMs = timeMs;
      const r = cond.process(frame, dt, gainRef.current);
      bus.emit(r, frame, timeMs);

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
      clearTimeout(t);
      clearInterval(logId);
      off();
      engine.dispose();
    };
  }, [root, active, bus]);
}
