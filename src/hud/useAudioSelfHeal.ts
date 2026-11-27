import { useEffect, useRef, useState } from "react";
import { debugLog } from "../lib/tauri";
import { AudioStallDetector, DIGITAL_SILENCE_DB } from "./audioWatchdog";
import type { FrameBus } from "./usePulseDriver";

const CHECK_MS = 1000;
const RESTART_GAP_MS = 400;

/**
 * Keeps the HUD's audio engine alive. The capture stream can die while the HUD
 * window stays open (the OS/WebKit mutes or ends it, or suspends the context) and
 * nothing in the engine notices: every layer that draws from audio frames (the bars
 * above all) goes blank and no toggle can bring it back, because the dead engine
 * lives above the layers. While music plays, sustained exact-digital-silence (or no
 * frames at all) means the engine is dead; this returns `false` for a moment so
 * `usePulseDriver` tears the engine down and builds a fresh one on the same bus.
 */
export function useAudioSelfHeal(bus: FrameBus, playing: boolean): boolean {
  const [engineOn, setEngineOn] = useState(true);
  const playingRef = useRef(playing);
  playingRef.current = playing;

  useEffect(() => {
    const det = new AudioStallDetector();
    let revive = 0;
    const off = bus.add((_r, frame) => det.frame(performance.now(), frame.rmsDb <= DIGITAL_SILENCE_DB));
    const id = window.setInterval(() => {
      const now = performance.now();
      if (!det.check(now, playingRef.current)) return;
      det.restarted(now);
      debugLog("audio: capture silent/dead while playing -> restarting the audio engine");
      setEngineOn(false);
      revive = window.setTimeout(() => setEngineOn(true), RESTART_GAP_MS);
    }, CHECK_MS);
    return () => {
      off();
      clearInterval(id);
      clearTimeout(revive);
      setEngineOn(true);
    };
  }, [bus]);

  return engineOn;
}
