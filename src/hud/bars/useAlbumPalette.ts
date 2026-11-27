import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { inTauri } from "../../lib/tauri";
import { loadTrackPalette, type Rgb } from "../../lib/artwork";
import { APPLE_MUSIC_EVENT, type AppleMusicSync } from "../../hooks/useAppleMusic";

const RETRY_MS = [2500, 7000]; // artwork of a just-started (streaming) track may arrive late

/**
 * The current track's album palette while `enabled`, or null (no artwork / disabled). Re-fetched only when the
 * track changes (the Rust side also caches per track).
 */
export function useAlbumPalette(enabled: boolean): readonly Rgb[] | null {
  const [palette, setPalette] = useState<readonly Rgb[] | null>(null);

  useEffect(() => {
    if (!enabled) {
      setPalette(null);
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let timer = 0;
    let busy = false;
    let again = false; // a track change arrived while a fetch was in flight
    let lastKey = "";
    let attempts = 0;

    const fetchNow = async (): Promise<void> => {
      if (disposed) return;
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        const p = await loadTrackPalette();
        if (disposed) return;
        setPalette(p ? p.colors : null);
        if (!p && attempts < RETRY_MS.length) {
          timer = window.setTimeout(() => void fetchNow(), RETRY_MS[attempts++]);
        }
      } finally {
        busy = false;
        if (again) {
          again = false;
          void fetchNow();
        }
      }
    };

    attempts = 0;
    void fetchNow();
    if (inTauri) {
      void listen<AppleMusicSync>(APPLE_MUSIC_EVENT, ({ payload }) => {
        if (payload.status !== "PLAYING") return;
        const key = `${payload.track}||${payload.artist}||${payload.album}`;
        if (key === lastKey) return;
        lastKey = key;
        attempts = 0;
        window.clearTimeout(timer);
        void fetchNow();
      }).then((fn) => (disposed ? fn() : (unlisten = fn)));
    }
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      unlisten?.();
    };
  }, [enabled]);

  return palette;
}
