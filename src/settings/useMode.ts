import { useEffect, useState } from "react";
import { currentMode, debugLog, onModeChanged, type HudMode } from "../lib/tauri";

/** Current HUD mode: initial from `current_mode`, then follows `mode-changed`. */
export function useMode(): HudMode | null {
  const [mode, setMode] = useState<HudMode | null>(null);
  useEffect(() => {
    let alive = true;
    const set = (m: HudMode): void => {
      if (!alive) return;
      setMode((prev) => {
        if (prev !== m) debugLog(`mode: ${prev ?? "?"} -> ${m}`);
        return m;
      });
    };
    const off = onModeChanged(set);
    const sync = (): void => void currentMode().then(set).catch(() => set("off"));
    sync();
    // A hidden (suspended) settings window can miss `mode-changed` (shortcuts and the tray change the mode
    // while it is away), so re-read the real mode whenever it is shown or focused again.
    const onVis = (): void => {
      if (document.visibilityState === "visible") sync();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", sync);
    return () => {
      alive = false;
      off();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", sync);
    };
  }, []);
  return mode;
}
