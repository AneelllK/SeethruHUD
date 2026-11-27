import { useState, type ReactNode } from "react";
import { debugLog, setMode, toggleScreensaver } from "../lib/tauri";
import { useHudSettings } from "../settings/hudSettings";
import { useProfileMenu } from "../settings/profileMenu";
import { useMode } from "../settings/useMode";
import { BarsSection } from "./settings/BarsSection";
import { ColoursSection } from "./settings/ColoursSection";
import { EffectsSection } from "./settings/EffectsSection";
import { LyricsSection } from "./settings/LyricsSection";
import { ModeSection } from "./settings/ModeSection";
import { ProfilesSection } from "./settings/ProfilesSection";
import { ScreensaverSection } from "./settings/ScreensaverSection";
import { ShortcutsSection } from "./settings/ShortcutsSection";
import { VisualizationSection } from "./settings/VisualizationSection";

/**
 * Settings by function: Mode (master switch + display), Colours, Lyrics, Visualization, Effects, Bars,
 * Screensaver, Shortcuts. Each feature section has a header switch and greys out its options while off; the
 * Mode switch greys out everything below it. Settings apply live to an open HUD.
 *
 * Layout: two full-height panes side by side (left: Mode, Lyrics, Visualization, Effects; right: Colours, Bars,
 * Screensaver, Shortcuts, then `rightExtra`), each with its own scrollbar; the window body does not scroll.
 * Below the 820px breakpoint it falls back to one column with a single scroll.
 */
export function HudSettingsPanel({ rightExtra }: { rightExtra?: ReactNode }) {
  const { settings, update } = useHudSettings();
  useProfileMenu(update);
  const mode = useMode();
  const [error, setError] = useState<string | null>(null);

  const ready = mode !== null;
  const masterOn = ready && mode !== "off";
  const off = !masterOn;

  const fail = (what: string) => (e: unknown): void => {
    debugLog(`${what} failed: ${String(e)}`);
    setError(String(e));
  };
  const toggleMaster = (on: boolean): void => {
    setError(null);
    setMode(on ? "lyrics" : "off").catch(fail("set_mode"));
  };
  const toggleSaver = (): void => {
    setError(null);
    toggleScreensaver().catch(fail("toggle_screensaver"));
  };

  return (
    <div className="settings-panes mx-auto w-full max-w-[1100px] min-[820px]:grid min-[820px]:h-full min-[820px]:grid-cols-2 min-[820px]:gap-3">
      <div className="settings-pane">
        <ModeSection on={masterOn} ready={ready} error={error} onToggle={toggleMaster} />
        <ProfilesSection settings={settings} update={update} />
        <LyricsSection settings={settings} update={update} disabled={off} />
        <VisualizationSection settings={settings} update={update} disabled={off} />
        <EffectsSection settings={settings} update={update} disabled={off} />
      </div>
      <div className="settings-pane">
        <ColoursSection settings={settings} update={update} disabled={off} />
        <BarsSection settings={settings} update={update} disabled={off} />
        <ScreensaverSection settings={settings} update={update} active={mode === "screensaver"} ready={ready} onToggle={toggleSaver} />
        <ShortcutsSection />
        {rightExtra}
      </div>
    </div>
  );
}
