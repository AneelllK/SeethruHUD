import { useEffect } from "react";
import { AudioPanel } from "./components/AudioPanel";
import { HudSettingsPanel } from "./components/HudSettingsPanel";
import { NowPlaying } from "./components/NowPlaying";
import { AppFilterSection } from "./components/settings/AppFilterSection";
import { useAudioEngine } from "./hooks/useAudioEngine";
import { getTourSeen, onTourStart } from "./lib/tauri";
import { useHudSettings } from "./settings/hudSettings";
import { TourOverlay } from "./tour/TourOverlay";
import { recoverInterruptedTour, useTour } from "./tour/useTour";

/** Runs the launch check once per page load (StrictMode mounts effects twice in dev). */
let launchChecked = false;

export default function App() {
  const audio = useAudioEngine();
  const { update } = useHudSettings();
  const tour = useTour(update);
  const { start } = tour;

  // Launch: put back the settings of a tour that never finished, then offer the tour on the very first launch.
  useEffect(() => {
    if (launchChecked) return;
    launchChecked = true;
    void (async () => {
      await recoverInterruptedTour();
      if (!(await getTourSeen())) start();
    })();
  }, [start]);
  // The tray item "Take the tour".
  useEffect(() => onTourStart(start), [start]);

  return (
    <div className="flex h-full flex-col bg-[#0a0b12]/95 text-slate-200">
      {/* Sits under the overlay title bar: left padding clears the traffic lights. */}
      <header data-tauri-drag-region className="flex h-12 shrink-0 items-center justify-between border-b border-white/5 pr-4 pl-24">
        <h1 data-tauri-drag-region className="text-[13px] font-semibold tracking-wide text-slate-100">
          SeethruHUD Settings
          <span data-testid="app-version" className="ml-2 text-[11px] font-normal tracking-normal text-slate-500">
            v{__APP_VERSION__}
          </span>
        </h1>
        {!tour.state.running && (
          <button
            type="button"
            data-testid="start-demo"
            onClick={start}
            className="cursor-pointer rounded-full border border-cyan-300/40 bg-cyan-400/15 px-3 py-1 text-xs text-cyan-100 transition-colors hover:bg-cyan-400/25"
          >
            ▶ Start demo
          </button>
        )}
      </header>

      {/* Narrow window: this scrolls as one column. Wide: it stays put and each pane scrolls on its own. */}
      <main className="settings-main min-h-0 flex-1 overflow-y-auto p-3 min-[820px]:overflow-hidden">
        <HudSettingsPanel
          rightExtra={
            <>
              <AppFilterSection />
              <AudioPanel audio={audio} />
              <NowPlaying />
            </>
          }
        />
      </main>
      <TourOverlay tour={tour} />
    </div>
  );
}
