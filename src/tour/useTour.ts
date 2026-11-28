import { emit, listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { DEFAULT_DEMO_TRACK, DEMO_CHANNEL_KEY, DEMO_TRACKS, encodeDemoFlag, type DemoTrackId, type DemoTrackInfo } from "../hud/demo";
import {
  currentMode,
  debugLog,
  inTauri,
  setMode,
  setTourSeen,
  tourBackdrop,
  tourCenterSettings,
  tourDemo,
} from "../lib/tauri";
import { useShaderPlugins } from "../lib/shaderPlugins";
import { useAppleMusic } from "../hooks/useAppleMusic";
import { loadSettings, type HudSettings } from "../settings/hudSettings";
import { useMode } from "../settings/useMode";
import { IDLE, LAST_INDEX, reduce, type TourSong, type TourState } from "./machine";
import { PointerController } from "./pointer";
import { useReducedMotion } from "./reducedMotion";
import { restoreSnapshot, takeSnapshot, hasPending } from "./snapshot";
import { runScript, type ControlHandle } from "./runner";
import { buildSteps, DEMO_BASE, type ScriptAction, type TourStep } from "./steps";

export interface TourApi {
  state: TourState;
  step: TourStep;
  stepCount: number;
  /** The demo song's details; null when the user tours with their own music. */
  trackInfo: DemoTrackInfo | null;
  pointer: PointerController;
  reducedMotion: boolean;
  starting: boolean;
  start(): void;
  next(): void;
  back(): void;
  exit(): void;
  setTrack(t: TourSong): void;
}

const storage = (): Storage | null => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};

/** Tells the windows to re-read the (restored) settings store. */
async function notifySettings(): Promise<void> {
  if (inTauri) await emit("settings-changed", loadSettings()).catch(() => {});
  window.dispatchEvent(new Event("focus")); // this window's own hook instances resync on focus
}

function writeDemoFlag(on: boolean, track: DemoTrackId): void {
  try {
    localStorage.setItem(DEMO_CHANNEL_KEY, encodeDemoFlag(on, track, Date.now()));
  } catch {
    /* storage unavailable: the native event still reaches the HUD */
  }
}

/** Demo song on or off. "mine" counts as off: the HUD follows the user's own player and system audio. */
const sendDemo = (on: boolean, track: TourSong): void => {
  const demo = on && track !== "mine";
  const id: DemoTrackId = track === "mine" ? "original" : track;
  writeDemoFlag(demo, id);
  void tourDemo(demo, id);
};

const restoreDeps = () => {
  const st = storage();
  return st ? { storage: st, getMode: currentMode, setMode, notify: notifySettings } : null;
};

/**
 * Launch-time crash recovery: a snapshot still in storage means a tour never finished (crash, quit, force-quit).
 * Puts the user's settings and mode back and makes sure the backdrop and demo song are off.
 */
export async function recoverInterruptedTour(): Promise<boolean> {
  const deps = restoreDeps();
  if (!deps || !hasPending(deps.storage)) return false;
  debugLog("tour: restoring settings from an interrupted tour");
  const ok = await restoreSnapshot(deps);
  sendDemo(false, "original");
  void tourBackdrop(false);
  return ok;
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const t = window.setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });

const findEl = (a: ScriptAction): HTMLElement | null => {
  const root = document.querySelector(a.within);
  if (!root) return null;
  if (a.text !== undefined) {
    for (const b of root.querySelectorAll("button")) if (b.textContent?.trim() === a.text) return b;
    return null;
  }
  if (a.label !== undefined) {
    const byAria = root.querySelector<HTMLElement>(`[aria-label="${a.label}"]`);
    if (byAria) return byAria;
    // A checkbox wrapped in a <label>: match the label text, return its input.
    for (const l of root.querySelectorAll("label")) if (l.textContent?.trim().startsWith(a.label)) return l.querySelector("input") ?? l;
  }
  return null;
};

const findControl = (a: ScriptAction): ControlHandle | null => {
  const el = findEl(a);
  if (!el) return null;
  return {
    get disabled() {
      return el.matches(":disabled");
    },
    scrollIntoView: () => el.scrollIntoView({ block: "nearest" }),
    rect: () => el.getBoundingClientRect(),
    click: () => el.click(),
  };
};

/**
 * The guided tour: start (snapshot, backdrop, demo song), the paused step machine, the scripted pointer, and the
 * restore on every way out. Nothing advances on its own; the tour changes settings only through the normal store
 * (`update`), every change of which the snapshot undoes.
 */
export function useTour(update: (patch: Partial<HudSettings>) => void): TourApi {
  const plugins = useShaderPlugins();
  const pluginKey = plugins.plugins.filter((p) => !p.error).map((p) => `${p.id}:${p.name}`).join("|");
  const steps = useMemo(
    () => buildSteps(plugins.plugins.filter((p) => !p.error).map((p) => ({ id: p.id, name: p.name }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pluginKey],
  );
  const [state, dispatch] = useReducer(reduce, IDLE);
  const stateRef = useRef(state);
  stateRef.current = state;
  const startingRef = useRef(false);
  const pointer = useMemo(() => new PointerController(), []);
  const reduced = useReducedMotion();
  const mode = useMode();
  // Something already playing (Music, Spotify, a browser): the tour starts on "My music" instead of the demo song.
  const { info: nowPlaying } = useAppleMusic();
  const playingRef = useRef(false);
  playingRef.current = nowPlaying.status === "PLAYING" && nowPlaying.track !== "";
  const apply = useCallback(
    (patch: Partial<HudSettings>) => {
      update(patch);
      window.dispatchEvent(new Event("focus")); // sibling hook instances (the panel) resync from storage
    },
    [update],
  );

  const start = useCallback(() => {
    if (startingRef.current || stateRef.current.running) return;
    startingRef.current = true;
    void (async () => {
      try {
        const st = storage();
        const m = await currentMode().catch(() => "off" as const);
        if (st) takeSnapshot(st, m, Date.now()); // before the first change
        void setTourSeen(true);
        await tourCenterSettings();
        await tourBackdrop(true);
        if (m !== "lyrics") await setMode("lyrics").catch(() => {});
        const track: TourSong = playingRef.current ? "mine" : stateRef.current.track === "mine" ? DEFAULT_DEMO_TRACK : stateRef.current.track;
        sendDemo(true, track);
        dispatch({ type: "start", track });
      } finally {
        startingRef.current = false;
      }
    })();
  }, []);

  const exit = useCallback(() => {
    if (!stateRef.current.running && !startingRef.current) return;
    const track = stateRef.current.track;
    dispatch({ type: "exit" });
    pointer.hide();
    sendDemo(false, track);
    void (async () => {
      const deps = restoreDeps();
      if (deps) await restoreSnapshot(deps);
      await tourBackdrop(false);
    })();
  }, [pointer]);

  const next = useCallback(() => {
    if (stateRef.current.index >= LAST_INDEX) return exit(); // Done
    dispatch({ type: "next" });
  }, [exit]);
  const back = useCallback(() => dispatch({ type: "back" }), []);
  const setTrack = useCallback((t: TourSong) => {
    dispatch({ type: "track", track: t });
    if (stateRef.current.running) sendDemo(true, t);
  }, []);

  // The mode drives the Screensaver step (on: tried; back: on to Finish) and re-sends the demo to a HUD that just opened.
  const lastMode = useRef(mode);
  useEffect(() => {
    if (mode && mode !== lastMode.current) {
      dispatch({ type: "mode", mode });
      if (stateRef.current.running && mode !== "off") sendDemo(true, stateRef.current.track);
    }
    lastMode.current = mode;
  }, [mode]);

  // Keep the HUD's localStorage flag fresh while running (a HUD that opens late reads it).
  useEffect(() => {
    if (!state.running) return;
    const id = window.setInterval(() => {
      const t = stateRef.current.track;
      writeDemoFlag(t !== "mine", t === "mine" ? "original" : t);
    }, 2000);
    return () => clearInterval(id);
  }, [state.running]);

  // Each step: apply its scene, bring the target into view, run its pointer script until Next / Back / Exit.
  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  const idx = state.index;
  const running = state.running;
  useEffect(() => {
    if (!running) return;
    const step = stepsRef.current[idx]!;
    apply({ ...DEMO_BASE, ...step.scene });
    const ctl = new AbortController();
    void (async () => {
      await sleep(250, ctl.signal);
      if (ctl.signal.aborted) return;
      if (step.target) document.querySelector(step.target)?.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
      await runScript(step, { apply, load: loadSettings, find: findControl, pointer, sleep }, ctl.signal, reduced);
    })();
    return () => {
      ctl.abort();
      pointer.hide();
    };
  }, [running, idx, reduced, apply, pointer]);

  // Closing Settings (it only hides) ends the tour, like Exit.
  useEffect(() => {
    if (!inTauri) return;
    let off: (() => void) | null = null;
    let disposed = false;
    void listen("settings-closing", () => exit())
      .then((u) => (disposed ? u() : (off = u)))
      .catch(() => {});
    return () => {
      disposed = true;
      off?.();
    };
  }, [exit]);

  // Keyboard while the Settings window has focus.
  useEffect(() => {
    if (!running) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") return void (e.preventDefault(), exit());
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return; // sliders use the arrows
      if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [running, exit, next, back]);

  return {
    state,
    step: steps[state.index]!,
    stepCount: steps.length,
    trackInfo: state.track === "mine" ? null : DEMO_TRACKS[state.track],
    pointer,
    reducedMotion: reduced,
    starting: startingRef.current,
    start,
    next,
    back,
    exit,
    setTrack,
  };
}
