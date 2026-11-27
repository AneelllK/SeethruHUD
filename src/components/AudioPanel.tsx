import { useEffect, useRef, useState } from "react";
import type { AudioFrame } from "../audio/AudioEngine";
import { BANDS } from "../audio/bands";
import { SYNTH_ID, type AudioEngineState } from "../hooks/useAudioEngine";
import { logTelemetry, openPrivacySettings } from "../lib/tauri";
import { Section } from "./Controls";
import { SourceSelector } from "./SourceSelector";

const SILENT_AFTER_MS = 3000;
const SIGNAL_RAW = 0.004; // raw band level that counts as "audio is arriving"
const METER_MS = 66;
const LOG_MS = 1000;

/** Audio input picker, a tiny live level meter and a no-signal hint. Also logs `[fft]` telemetry once a second. */
export function AudioPanel({ audio }: { audio: AudioEngineState }) {
  const { engine } = audio;
  const fills = useRef<Record<string, HTMLDivElement | null>>({});
  const [silent, setSilent] = useState(false);

  // Analysis (and the 1 Hz telemetry) only runs while the window is visible.
  useEffect(() => {
    if (!engine) return;
    let lastSignal = performance.now();
    let lastMeter = 0;
    let lastLog = 0;
    let isSilent = false;
    const onFrame = (frame: AudioFrame, t: number): void => {
      if (Math.max(frame.bass, frame.mids, frame.treble) > SIGNAL_RAW) lastSignal = t;
      const nowSilent = t - lastSignal > SILENT_AFTER_MS;
      if (nowSilent !== isSilent) setSilent((isSilent = nowSilent));

      if (t - lastMeter >= METER_MS) {
        lastMeter = t;
        for (const band of BANDS) {
          const el = fills.current[band.key];
          // sqrt so that quiet signals are still visible on the meter.
          if (el) el.style.transform = `scaleX(${Math.min(1, Math.sqrt(frame[band.key] * 1.5)).toFixed(3)})`;
        }
      }
      if (t - lastLog >= LOG_MS) {
        lastLog = t;
        logTelemetry({
          source: engine.sourceLabel,
          bass: frame.bass,
          mids: frame.mids,
          treble: frame.treble,
          rmsDb: frame.rmsDb,
          peakDb: frame.peakDb,
          dominantHz: frame.dominantHz,
          fps: frame.fps,
        });
      }
    };
    let off: (() => void) | null = null;
    const sync = (): void => {
      if (document.hidden) {
        off?.();
        off = null;
      } else if (!off) {
        lastSignal = performance.now(); // don't report "silent" for time spent hidden
        off = engine.onFrame(onFrame);
      }
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      off?.();
    };
  }, [engine]);

  return (
    <Section title="Audio input">
      <SourceSelector
        devices={audio.devices}
        selected={audio.selected}
        monitor={audio.monitor}
        systemSupported={audio.systemSupported}
        onSelect={audio.select}
        onMonitor={audio.setMonitor}
      />
      <div className="flex flex-col gap-1.5" aria-label="Input level">
        {BANDS.map((band) => (
          <div key={band.key} className="flex items-center gap-2">
            <span className="w-12 text-[10px] tracking-wider text-slate-500 uppercase">{band.label}</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/6">
              <div
                ref={(el) => {
                  fills.current[band.key] = el;
                }}
                className="h-full origin-left rounded-full will-change-transform"
                style={{ background: band.color, transform: "scaleX(0)" }}
              />
            </div>
          </div>
        ))}
      </div>
      {audio.needsGesture && <p className="text-xs text-amber-300">Click anywhere in this window to start audio.</p>}
      {silent && audio.selected !== SYNTH_ID && (
        <p className="text-xs text-amber-300">
          {audio.selected === "system"
            ? "No audio arriving — play some music, or allow SeethruHUD in System Settings › Privacy & Security › Screen & System Audio Recording (System Audio Recording Only)."
            : "No audio arriving — check the selected input, or pick System audio (built-in)."}{" "}
          {audio.selected === "system" && (
            <button
              type="button"
              data-testid="open-audio-privacy"
              onClick={() => void openPrivacySettings("audio")}
              className="cursor-pointer rounded border border-amber-300/40 bg-amber-400/10 px-1.5 py-0.5 text-amber-100 hover:bg-amber-400/20"
            >
              Open System Settings
            </button>
          )}
        </p>
      )}
    </Section>
  );
}
