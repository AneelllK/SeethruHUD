import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getAppFilter, inTauri, listRunningApps, setCutOutSettings, setFullscreenApps, setSkipApps, setSkipMode, type RunningApp, type SkipMode } from "../../lib/tauri";
import { Row, Section, Segmented, Toggle } from "../Controls";
import { FILTER_MIN_APPS, SKIP_MODES, filterApps, mergeApps, skipNotes, toggleSkip } from "./appFilterLogic";

/** Where the overlay is drawn: over full-screen apps, and which apps it skips. Native settings, persisted by Rust. */
export function AppFilterSection() {
  const [fullscreen, setFullscreen] = useState(true);
  const [skip, setSkip] = useState<string[]>([]);
  const [mode, setMode] = useState<SkipMode>("cutout");
  const [ownCut, setOwnCut] = useState(true);
  const [running, setRunning] = useState<RunningApp[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Always the latest list, so quick successive ticks build on each other instead of on a stale render.
  const skipRef = useRef<string[]>([]);

  const refresh = useCallback(async () => {
    setRunning(await listRunningApps());
  }, []);

  useEffect(() => {
    if (!inTauri) return;
    let alive = true;
    void getAppFilter().then((f) => {
      if (!alive) return;
      setFullscreen(f.fullscreen_apps);
      setMode(f.skip_mode);
      setOwnCut(f.cut_out_settings);
      skipRef.current = f.skip_apps;
      setSkip(f.skip_apps);
    });
    void refresh();
    return () => {
      alive = false;
    };
  }, [refresh]);

  const rows = useMemo(() => mergeApps(running, skip), [running, skip]);
  const shown = useMemo(() => filterApps(rows, query), [rows, query]);

  if (!inTauri) {
    return (
      <Section title="Over other apps">
        <p className="text-xs text-slate-500">Available in the app</p>
      </Section>
    );
  }

  const onSkip = (bundleId: string, skipped: boolean): void => {
    const previous = skipRef.current;
    const next = toggleSkip(previous, bundleId, skipped);
    skipRef.current = next;
    setSkip(next); // optimistic
    setError(null);
    void (async () => {
      const stored = await setSkipApps(next);
      // A newer tick may have happened meanwhile; only adopt the stored list when nothing else changed.
      if (skipRef.current === next) {
        skipRef.current = stored;
        setSkip(stored);
      }
    })().catch(() => {
      skipRef.current = previous;
      setSkip(previous);
      setError("Could not save the list.");
    });
  };

  return (
    <Section title="Over other apps">
      <div>
        <Toggle
          label="Show in full-screen apps"
          checked={fullscreen}
          onChange={(v) => {
            setFullscreen(v);
            void setFullscreenApps(v).then(setFullscreen);
          }}
        />
        <p className="mt-1 text-[11px] text-slate-500">Also draw over apps that are in full screen, such as a maximised Chrome. While on, the app runs from the menu bar only (no Dock icon or Cmd-Tab entry); changing it briefly re-creates the overlay.</p>
      </div>

      <Row label="Skip apps">
        <span className="text-[11px] text-slate-500">Don&apos;t draw over these apps</span>
        <button
          type="button"
          onClick={() => void refresh()}
          className="ml-auto h-6 cursor-pointer rounded-md border border-white/10 bg-white/5 px-2 text-xs text-slate-300 transition-colors hover:text-slate-100"
        >
          Refresh
        </button>
      </Row>
      <Row label="Mode">
        <Segmented<SkipMode>
          label="Skip mode"
          options={SKIP_MODES}
          value={mode}
          onChange={(m) => {
            setMode(m); // optimistic
            void setSkipMode(m).then(setMode);
          }}
        />
      </Row>
      {skip.length > 0 && (
        <div className="flex flex-col gap-1 text-[11px] text-amber-300/90">
          {skipNotes(mode).map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      )}
      {rows.length > FILTER_MIN_APPS && (
        <input
          type="search"
          aria-label="Filter apps"
          placeholder="Filter apps"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-7 w-full rounded-md border border-white/10 bg-[#12131c] px-2 text-xs text-slate-200 placeholder:text-slate-600"
        />
      )}
      <ul aria-label="Apps to skip" className="m-0 flex max-h-48 list-none flex-col gap-0.5 overflow-y-auto rounded-md border border-white/5 bg-black/20 p-1">
        <li>
          <label title="The overlay is cut out behind this Settings window (not during the tour or the screensaver)" className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs text-slate-300 hover:bg-white/5">
            <input
              type="checkbox"
              data-testid="skip-own-settings"
              checked={ownCut}
              onChange={(e) => {
                const v = e.target.checked;
                setOwnCut(v);
                void setCutOutSettings(v).then(setOwnCut);
              }}
              className="accent-cyan-400"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate">SeethruHUD Settings (this window)</span>
              <span className="block truncate text-[10px] text-slate-500">Always cut out of the overlay unless you untick it</span>
            </span>
          </label>
        </li>
        {shown.length === 0 && <li className="px-1.5 py-1 text-[11px] text-slate-500">{rows.length === 0 ? "No running apps found." : "No match."}</li>}
        {shown.map((r) => (
          <li key={r.bundleId}>
            <label title={r.bundleId} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs text-slate-300 hover:bg-white/5">
              <input type="checkbox" checked={r.skipped} onChange={(e) => onSkip(r.bundleId, e.target.checked)} className="accent-cyan-400" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  {r.name}
                  {!r.running && <span className="ml-1.5 text-[10px] text-slate-500">not running</span>}
                </span>
                {r.name !== r.bundleId && <span className="block truncate font-mono text-[10px] text-slate-500">{r.bundleId}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {error && <p className="text-[11px] text-rose-300">{error}</p>}
    </Section>
  );
}
