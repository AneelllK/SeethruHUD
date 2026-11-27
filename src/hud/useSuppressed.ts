import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { inTauri } from "../lib/tauri";

/** Native event: the HUD is hidden because a skipped app is in front (see src-tauri/src/appfilter.rs). */
export const HUD_SUPPRESSED_EVENT = "hud-suppressed";

/**
 * True while the native side has hidden the HUD (alpha 0) for a skipped app. The HUD then renders nothing, so its
 * canvases, WebGL contexts and timers stop instead of drawing into an invisible window.
 */
export function useSuppressed(): boolean {
  const [suppressed, setSuppressed] = useState(false);
  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let un: (() => void) | undefined;
    void listen<{ on?: boolean }>(HUD_SUPPRESSED_EVENT, ({ payload }) => setSuppressed(payload?.on === true)).then((fn) => {
      if (disposed) fn();
      else un = fn;
    });
    return () => {
      disposed = true;
      un?.();
    };
  }, []);
  return suppressed;
}
