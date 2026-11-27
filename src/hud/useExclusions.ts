import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getExclusions, inTauri } from "../lib/tauri";
import { sameRects, type Rect } from "./exclusionClip";
import { watchExclusions } from "./watchExclusions";

/** Native event: the rectangles (HUD-local CSS px) to cut out of the overlay (see src-tauri/src/exclusions.rs). */
export const HUD_EXCLUSIONS_EVENT = "hud-exclusions";

const NONE: Rect[] = [];

/**
 * The rectangles the native side currently cuts out of the HUD (cut-out skip mode). The state only changes when the
 * list differs by value, so identical payloads cause no re-render.
 */
export function useExclusions(): Rect[] {
  const [rects, setRects] = useState<Rect[]>(NONE);
  useEffect(() => {
    if (!inTauri) return;
    return watchExclusions(
      { listen: (cb) => listen<unknown>(HUD_EXCLUSIONS_EVENT, ({ payload }) => cb(payload)), current: getExclusions },
      (next) => setRects((prev) => (sameRects(prev, next) ? prev : next.length === 0 ? NONE : next)),
    );
  }, []);
  return rects;
}
