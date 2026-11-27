import { useEffect, useRef, useState } from "react";
import { lyricGlassSupported, setLyricGlassMask } from "../lib/tauri";
import { MaskThrottle, type GlyphMask } from "./glass";
import { rasterizeMask } from "./glyphMask";

/** Asks Rust once whether the native glyph glass exists (macOS 26 NSGlassEffectView). null = not asked / unknown yet. */
export function useNativeSupport(want: boolean): boolean | null {
  const [supported, setSupported] = useState<boolean | null>(null);
  useEffect(() => {
    if (!want) return;
    let live = true;
    void lyricGlassSupported().then((ok) => live && setSupported(ok));
    return () => {
      live = false;
    };
  }, [want]);
  return want ? supported : null;
}

/**
 * Drives the native glyph glass (EXPERIMENTAL): forwards the live line's mask (words as data) to Rust, throttled
 * (~12/s) and only on real changes; rasterises to PNG only when a send actually happens. Hides the glass when
 * `active` turns off, the mask is null or the HUD unmounts. Out-of-order results are dropped (latest wins).
 */
export function useNativeGlyphGlass(mask: GlyphMask | null, strength: number, active: boolean): void {
  const throttle = useRef<MaskThrottle | null>(null);

  useEffect(() => {
    if (!active) return;
    let seq = 0;
    const t = new MaskThrottle((m, s) => {
      const mine = ++seq;
      if (!m) {
        void setLyricGlassMask(null, null, s);
        return;
      }
      void rasterizeMask(m, window.devicePixelRatio || 1).then((png) => {
        if (png && mine === seq) void setLyricGlassMask(m.rect, png, s);
      });
    });
    throttle.current = t;
    return () => {
      seq++;
      t.dispose();
      throttle.current = null;
    };
  }, [active]);

  useEffect(() => {
    throttle.current?.push(active ? mask : null, strength);
  }, [mask, strength, active]);
}
