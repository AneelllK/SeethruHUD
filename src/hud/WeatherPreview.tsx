import { useEffect, useMemo, useState } from "react";
import { AudioEngine, type AudioFrame } from "../audio/AudioEngine";
import { AudioConditioner, type Reactive } from "../audio/reactive";
import { SYNTH_BPM } from "../audio/syntheticBeat";
import { DEFAULT_THEME, getTheme, THEMES, type ThemeId } from "../visualizer/themes";
import { FrameBus } from "./usePulseDriver";
import { WEATHER_EFFECTS, WeatherLayer, type WeatherEffect } from "./WeatherLayer";

/**
 * Browser-only preview of the weather layer: `?view=weather&effect=snow`
 * (`&bg=desktop` for a fake desktop, `&theme=<id>`, `&audio=synth|sim|off`,
 * `&lyrics=0`, `&ui=0`). `synth` runs the real engine on the synthetic test
 * beat (click once if the browser keeps audio suspended); `sim` fakes the
 * conditioned values at the same tempo without Web Audio.
 */
type AudioMode = "synth" | "sim" | "off";

const params = new URLSearchParams(location.search);
const pick = <T extends string>(v: string | null, ok: readonly T[], d: T): T => (v && (ok as readonly string[]).includes(v) ? (v as T) : d);
const EFFECT_IDS = WEATHER_EFFECTS.map((e) => e.id).filter((id): id is Exclude<WeatherEffect, "off"> => id !== "off");
const THEME_IDS = THEMES.map((t) => t.id);

const DESKTOP_BG =
  "radial-gradient(120% 90% at 15% 10%, #4b6cb7 0%, transparent 55%), radial-gradient(90% 80% at 85% 85%, #c06c84 0%, transparent 60%), linear-gradient(160deg, #1f3b73 0%, #6c5b7b 55%, #f8b195 100%)";

function useAudio(bus: FrameBus, mode: AudioMode): string {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (mode === "off") return setStatus("audio off");
    if (mode === "sim") return simulate(bus, setStatus);
    const engine = new AudioEngine();
    const cond = new AudioConditioner();
    const gain = { autoGain: true, sensitivity: 1 };
    let last = 0;
    const off = engine.onFrame((frame, t) => {
      const dt = last ? Math.min(0.1, (t - last) / 1000) : 1 / 60;
      last = t;
      bus.emit(cond.process(frame, dt, gain), frame, t);
    });
    engine.useSynthetic();
    engine.resume();
    const show = () => setStatus(engine.ctx.state === "running" ? `synthetic beat ${SYNTH_BPM} BPM` : "click to start audio");
    show();
    engine.ctx.onstatechange = show;
    const kick = () => engine.resume();
    window.addEventListener("pointerdown", kick);
    return () => {
      window.removeEventListener("pointerdown", kick);
      engine.ctx.onstatechange = null;
      off();
      engine.dispose();
    };
  }, [bus, mode]);
  return status;
}

/** Fake conditioned audio at the synth tempo: kick on every beat, a breakdown every 8th bar. */
function simulate(bus: FrameBus, setStatus: (s: string) => void): () => void {
  setStatus(`simulated ${SYNTH_BPM} BPM`);
  const r: Reactive = { bass: 0, mids: 0, treble: 0, beat: 0, spectrumGain: 1, sensitivity: 1, autoGain: true };
  const frame = { bass: 0, mids: 0, treble: 0, rmsDb: -30, peakDb: -20, dominantHz: 60, sampleRate: 48000, fps: 60, spectrum: new Uint8Array(512) } as AudioFrame;
  const beatSec = 60 / SYNTH_BPM;
  const t0 = performance.now();
  let lastBeat = -1;
  const id = window.setInterval(() => {
    const now = performance.now();
    const s = (now - t0) / 1000;
    const n = Math.floor(s / beatSec);
    const ph = s / beatSec - n;
    const breakdown = Math.floor(n / 4) % 8 === 7;
    r.bass = breakdown ? 0.08 : 0.15 + 0.8 * Math.exp(-ph * 5);
    r.mids = 0.35 + 0.25 * Math.sin(s * 1.3) * Math.sin(s * 0.31) + (n % 2 === 1 ? 0.25 * Math.exp(-ph * 6) : 0);
    r.treble = 0.3 + 0.25 * Math.abs(Math.sin(s * Math.PI * 2 * (SYNTH_BPM / 60)));
    if (n !== lastBeat && !breakdown) r.beat = 0.9;
    lastBeat = n;
    r.beat *= Math.exp(-0.016 / 0.12);
    bus.emit(r, frame, now);
  }, 16);
  return () => clearInterval(id);
}

export default function WeatherPreview() {
  const bus = useMemo(() => new FrameBus(), []);
  const [effect, setEffect] = useState(pick(params.get("effect"), EFFECT_IDS, "snow"));
  const [theme, setTheme] = useState<ThemeId>(pick(params.get("theme"), THEME_IDS, DEFAULT_THEME));
  const [bg, setBg] = useState(pick(params.get("bg"), ["black", "desktop"] as const, "black"));
  const audioMode = pick(params.get("audio"), ["synth", "sim", "off"] as const, "synth");
  const opacity = Math.min(1, Math.max(0.05, Number(params.get("opacity") ?? 1) || 1));
  const status = useAudio(bus, audioMode);
  const showUi = params.get("ui") !== "0";

  const btn = (on: boolean): React.CSSProperties => ({
    padding: "4px 10px",
    borderRadius: 6,
    border: "1px solid rgba(255,255,255,0.25)",
    background: on ? "rgba(255,255,255,0.25)" : "rgba(0,0,0,0.35)",
    color: "#fff",
    font: "12px -apple-system, sans-serif",
    cursor: "pointer",
  });

  return (
    <div style={{ position: "fixed", inset: 0, overflow: "hidden", background: bg === "desktop" ? DESKTOP_BG : "#000" }}>
      {bg === "desktop" && (
        <>
          <div style={{ position: "absolute", left: "8%", top: "14%", width: "38%", height: "46%", borderRadius: 12, background: "rgba(250,250,252,0.92)", boxShadow: "0 20px 60px rgba(0,0,0,0.35)" }} />
          <div style={{ position: "absolute", right: "7%", top: "30%", width: "30%", height: "52%", borderRadius: 12, background: "rgba(30,30,36,0.9)", boxShadow: "0 20px 60px rgba(0,0,0,0.45)" }} />
        </>
      )}
      <WeatherLayer effect={effect} opacity={opacity} theme={getTheme(theme)} bus={bus} />
      {params.get("lyrics") !== "0" && (
        <div style={{ position: "fixed", inset: 0, zIndex: 3, display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none", color: "#fff", font: "900 64px -apple-system, sans-serif", textShadow: "0 2px 16px rgba(0,0,0,0.6)" }}>
          Lyrics sit right here
        </div>
      )}
      {showUi && (
        <div style={{ position: "fixed", left: 12, bottom: 12, zIndex: 4, display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", maxWidth: "calc(100% - 24px)" }}>
          {EFFECT_IDS.map((id) => (
            <button key={id} style={btn(id === effect)} onClick={() => setEffect(id)}>
              {id}
            </button>
          ))}
          <span style={{ width: 8 }} />
          {THEME_IDS.map((id) => (
            <button key={id} style={btn(id === theme)} onClick={() => setTheme(id)}>
              {id}
            </button>
          ))}
          <span style={{ width: 8 }} />
          <button style={btn(false)} onClick={() => setBg(bg === "black" ? "desktop" : "black")}>
            bg: {bg}
          </button>
          <span style={{ color: "rgba(255,255,255,0.7)", font: "12px -apple-system, sans-serif" }}>{status}</span>
        </div>
      )}
    </div>
  );
}
