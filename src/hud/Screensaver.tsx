import { useEffect, useState, type CSSProperties } from "react";
import { fontStack, type HudSettings } from "../settings/hudSettings";

const FADE_MS = 900;
const DRIFT_MS = 60_000;
const DRIFT_PX = 14;

/**
 * Now-playing title for the screensaver, in the chosen corner, drifting slightly against burn-in.
 * With auto-hide on (default) it shows on entering the screensaver and on every song change, then fades
 * out after `saverTitleHideAfter` seconds; with auto-hide off it stays.
 */
export function SaverTitle({ settings, track, artist }: { settings: HudSettings; track: string; artist: string }) {
  const { saverTitleAutoHide: autoHide, saverTitleHideAfter: hideAfter, saverTitleCorner: corner } = settings;

  // Fade out, swap text, fade in when the track changes.
  const [shown, setShown] = useState({ track, artist });
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    if (track === shown.track && artist === shown.artist) return;
    setVisible(false);
    const t = window.setTimeout(() => {
      setShown({ track, artist });
      setVisible(true);
    }, FADE_MS);
    return () => clearTimeout(t);
  }, [track, artist, shown.track, shown.artist]);

  // Auto-hide: restarts whenever a (new) title is shown or the options change; auto-hide off keeps it up.
  useEffect(() => {
    if (!autoHide) {
      setVisible(true);
      return;
    }
    const t = window.setTimeout(() => setVisible(false), hideAfter * 1000);
    return () => clearTimeout(t);
  }, [shown, autoHide, hideAfter]);

  // Burn-in protection: nudge a few pixels once a minute.
  const [drift, setDrift] = useState({ x: 0, y: 0 });
  useEffect(() => {
    const id = window.setInterval(
      () => setDrift({ x: Math.round((Math.random() * 2 - 1) * DRIFT_PX), y: Math.round((Math.random() * 2 - 1) * DRIFT_PX) }),
      DRIFT_MS,
    );
    return () => clearInterval(id);
  }, []);

  const [v, h] = corner.split("-") as ["top" | "bottom", "left" | "right"];
  const style = {
    "--hud-font": fontStack(settings.hudFont),
    justifyContent: v === "top" ? "flex-start" : "flex-end",
    alignItems: h === "left" ? "flex-start" : "flex-end",
    textAlign: h,
  } as CSSProperties;

  return (
    <div className="hud-saver-title-layer" style={style}>
      {shown.track && (
        <div
          className="hud-saver-card"
          data-visible={visible}
          data-right={h === "right"}
          data-hollow={settings.hudHollow}
          style={{ transform: `translate(${drift.x}px, ${drift.y}px)` }}
        >
          <div className="hud-saver-title">{shown.track}</div>
          <div className="hud-saver-artist">{shown.artist}</div>
        </div>
      )}
    </div>
  );
}
