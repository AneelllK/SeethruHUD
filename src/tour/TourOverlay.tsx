import { useEffect, useState } from "react";
import { DEMO_TRACKS, type DemoTrackId } from "../hud/demo";
import { useAppleMusic } from "../hooks/useAppleMusic";
import { tourPlay, tourPlayers } from "../lib/tauri";
import { FakePointer } from "./FakePointer";
import type { TourApi } from "./useTour";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const PAD = 6;

/** Rect of the spotlighted element, kept current while panes scroll and the window resizes. */
function useTargetBox(selector: string | null, active: boolean): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  useEffect(() => {
    if (!active || !selector) return setBox(null);
    const measure = (): void => {
      const el = document.querySelector(selector);
      if (!el) return setBox(null);
      const r = el.getBoundingClientRect();
      const next = { x: r.left - PAD, y: r.top - PAD, w: r.width + PAD * 2, h: r.height + PAD * 2 };
      setBox((p) => (p && p.x === next.x && p.y === next.y && p.w === next.w && p.h === next.h ? p : next));
    };
    measure();
    const id = window.setInterval(measure, 160);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      clearInterval(id);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [selector, active]);
  return box;
}

/** How long a step waits before the Next button starts to draw attention. */
export const NUDGE_MS = 7000;

const pill = "pointer-events-auto cursor-pointer rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs text-slate-100 transition-colors hover:bg-white/20";

/** Spotlight, caption card, fake pointer and the always-visible Skip demo button. Rendered once, inside the Settings window. */
/**
 * "My music": the tour follows whatever plays in Apple Music, Spotify or a browser. Until something plays it says so
 * and offers to start music, only on a click: shuffle the Apple Music library, or resume Spotify when installed.
 */
function MyMusicHint() {
  const { info } = useAppleMusic();
  const [players, setPlayers] = useState<{ music: boolean; spotify: boolean }>({ music: false, spotify: false });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void tourPlayers().then(setPlayers);
  }, []);
  const playing = info.status === "PLAYING" && info.track !== "";
  const play = (p: "music" | "spotify"): void => {
    setError(null);
    void tourPlay(p).then(setError);
  };
  if (playing)
    return (
      <div className="mt-1 truncate text-[10.5px] text-slate-500">
        Playing: {info.track}
        {info.artist ? ` by ${info.artist}` : ""}
      </div>
    );
  return (
    <div className="mt-1 text-[10.5px] text-slate-500">
      <div>Play a song in Apple Music, Spotify or your browser. Visuals need the System Audio permission.</div>
      {(players.music || players.spotify) && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {players.music && (
            <button type="button" data-testid="tour-play-music" onClick={() => play("music")} className={pill}>
              Shuffle my Apple Music library
            </button>
          )}
          {players.spotify && (
            <button type="button" data-testid="tour-play-spotify" onClick={() => play("spotify")} className={pill}>
              Resume Spotify
            </button>
          )}
        </div>
      )}
      {error && <div className="mt-1 text-rose-300/90">{error}</div>}
    </div>
  );
}

export function TourOverlay({ tour }: { tour: TourApi }) {
  const { state, step, reducedMotion: reduced } = tour;
  const box = useTargetBox(step.target, state.running);
  // After NUDGE_MS on one step the Next button turns green and pulses, hinting that the tour waits for it.
  const [nudge, setNudge] = useState(false);
  useEffect(() => {
    setNudge(false);
    if (!state.running) return;
    const t = window.setTimeout(() => setNudge(true), NUDGE_MS);
    return () => clearTimeout(t);
  }, [state.running, state.index]);
  if (!state.running) return null;

  const centred = !step.target || !box;
  const last = state.index === tour.stepCount - 1;
  const first = state.index === 0;
  const ease = reduced ? "none" : "all 380ms cubic-bezier(.4,0,.2,1)";
  const below = !!box && box.y + box.h / 2 < window.innerHeight * 0.5;
  const info = tour.trackInfo;

  return (
    <div data-testid="tour-overlay" className="pointer-events-none fixed inset-0 z-[60]">
      {/* The dimmed window with a hole around the target (box-shadow trick); eased, never flashing. */}
      {centred ? (
        <div className="absolute inset-0" style={{ background: "rgba(5,6,12,0.55)", transition: reduced ? "none" : "opacity 400ms" }} />
      ) : (
        <div
          className="absolute rounded-xl border-2 border-cyan-300/80"
          style={{ left: box.x, top: box.y, width: box.w, height: box.h, boxShadow: "0 0 0 100vmax rgba(5,6,12,0.55), 0 0 18px rgba(103,232,249,0.45)", transition: ease }}
        />
      )}

      <button
        type="button"
        data-testid="tour-skip"
        onClick={tour.exit}
        className="pointer-events-auto fixed top-2.5 right-4 z-[65] cursor-pointer rounded-full border border-rose-400/60 bg-rose-500/25 px-3 py-1 text-xs font-medium text-rose-100 transition-colors hover:bg-rose-500/40"
      >
        Skip demo ✕
      </button>

      <div
        role="dialog"
        aria-live="polite"
        aria-label={`Demo, step ${state.index + 1} of ${tour.stepCount}: ${step.title}`}
        className="pointer-events-auto fixed left-1/2 z-[65] w-[min(440px,calc(100vw-32px))] rounded-2xl border border-white/12 bg-[#10121c]/95 p-4 shadow-2xl"
        style={{ [centred ? "top" : below ? "bottom" : "top"]: centred ? "50%" : 16, transform: centred ? "translate(-50%,-50%)" : "translateX(-50%)", transition: ease }}
      >
        <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500">
          <span>
            Step {state.index + 1} of {tour.stepCount}
          </span>
          <span className="flex gap-1" aria-hidden>
            {Array.from({ length: tour.stepCount }, (_, i) => (
              <span key={i} className={`h-1.5 w-1.5 rounded-full ${i === state.index ? "bg-cyan-300" : "bg-white/15"}`} />
            ))}
          </span>
        </div>
        <h3 className="m-0 text-sm font-semibold text-slate-100">{step.title}</h3>
        <p className="mt-1.5 mb-0 text-xs leading-relaxed text-slate-300">{step.body}</p>

        <div className="mt-3 flex items-center gap-2 text-[11px] text-slate-400">
          <span>Song</span>
          <div role="group" aria-label="Tour song" className="flex rounded-md border border-white/10 bg-white/5 p-0.5">
            {(Object.keys(DEMO_TRACKS) as DemoTrackId[]).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={state.track === id}
                onClick={() => tour.setTrack(id)}
                className={`h-5 cursor-pointer rounded px-2 text-[11px] ${state.track === id ? "bg-cyan-400/20 text-cyan-200" : "text-slate-400 hover:text-slate-200"}`}
              >
                {DEMO_TRACKS[id].label}
              </button>
            ))}
            <button
              type="button"
              data-testid="tour-song-mine"
              aria-pressed={state.track === "mine"}
              onClick={() => tour.setTrack("mine")}
              className={`h-5 cursor-pointer rounded px-2 text-[11px] ${state.track === "mine" ? "bg-cyan-400/20 text-cyan-200" : "text-slate-400 hover:text-slate-200"}`}
            >
              My music
            </button>
          </div>
        </div>
        {info ? (
          <div className="mt-1 text-[10.5px] text-slate-500">
            {info.title} by {info.artist}
            {info.id === "cc0" ? " (CC0, public domain)" : " (original, made for this app)"}
          </div>
        ) : (
          <MyMusicHint />
        )}

        <div className="mt-3 flex items-center justify-between">
          <span className="text-[10.5px] text-slate-500">← → to move, Esc to exit</span>
          <span className="flex gap-2">
            {!first && (
              <button type="button" data-testid="tour-back" onClick={tour.back} className={pill}>
                Back
              </button>
            )}
            <button
              type="button"
              data-testid="tour-next"
              data-nudge={nudge || undefined}
              onClick={tour.next}
              className={`tour-next pointer-events-auto cursor-pointer rounded-full border px-4 py-1 text-xs font-medium transition-colors ${
                nudge
                  ? "border-emerald-300/80 bg-emerald-500/35 text-emerald-50 hover:bg-emerald-500/50"
                  : "border-cyan-300/60 bg-cyan-400/25 text-cyan-100 hover:bg-cyan-400/35"
              }`}
            >
              {first ? "Start" : last ? "Done" : "Next"}
            </button>
          </span>
        </div>
      </div>

      {!reduced && <FakePointer controller={tour.pointer} />}
    </div>
  );
}
