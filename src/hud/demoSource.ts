/**
 * The HUD's demo source for the guided tour. While it is on, the HUD shows a bundled song
 * instead of the system's now-playing: the song plays through an <audio> element feeding the HUD's AudioEngine
 * (no system-audio permission needed), the lyrics come from the bundled LRC (never LRCLIB), and the title, artist
 * and cover are the demo's. Switched by the native `tour-demo` event (`onTourDemo`) and, as the fallback for a HUD
 * that opened late, by the localStorage flag the tour keeps fresh (`DEMO_CHANNEL_KEY`).
 */
import { useSyncExternalStore } from "react";
import { activeEngines, onEngineCreated, type AudioEngine } from "../audio/AudioEngine";
import { extractPalette, type Rgb } from "../lib/artwork";
import { debugLog, onTourDemo } from "../lib/tauri";
import { analyseEmphasis, type EmphasisLine } from "../lyrics/emphasis";
import type { LyricsResult } from "../lyrics/lrclib";
import { parseLrc } from "../lyrics/lrc";
import { DEMO_CHANNEL_KEY, DEMO_TRACKS, DEFAULT_DEMO_TRACK, parseDemoFlag, toDemoTrackId, type DemoTrackId, type DemoTrackInfo } from "./demo";

/** What the HUD reads. A new object whenever anything changes (lyrics / palette arrive asynchronously). */
export interface DemoState {
  track: DemoTrackInfo;
  /** null until the LRC has loaded. */
  result: LyricsResult | null;
  lines: EmphasisLine[];
  /** Colours of the demo cover (for the "Album art" colour sources); null until decoded. */
  palette: readonly Rgb[] | null;
}

let state: DemoState | null = null;
let player: HTMLAudioElement | null = null;
const listeners = new Set<() => void>();
const publish = (next: DemoState | null): void => {
  state = next;
  for (const l of listeners) l();
};

export const getDemoState = (): DemoState | null => state;

/** The demo song's playback position in seconds, or null when it is not playing (the HUD then uses a wall clock). */
export function demoPosition(): number | null {
  return player && !player.paused ? player.currentTime : null;
}

async function loadLyrics(track: DemoTrackInfo): Promise<LyricsResult> {
  try {
    const res = await fetch(track.lrcUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { kind: "synced", lines: parseLrc(await res.text()) };
  } catch (e) {
    debugLog(`demo lyrics failed: ${String(e)}`);
    return { kind: "none" };
  }
}

async function loadPalette(url: string): Promise<readonly Rgb[] | null> {
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, 32, 32);
    const colors = extractPalette(ctx.getImageData(0, 0, 32, 32).data);
    return colors.length ? colors : null;
  } catch (e) {
    debugLog(`demo cover palette failed: ${String(e)}`);
    return null;
  }
}

/** Gives `engine` a fresh <audio> element and starts the song. */
function attach(engine: AudioEngine): void {
  if (!state) return;
  const el = new Audio(state.track.audioUrl);
  el.loop = true;
  el.preload = "auto";
  try {
    engine.useMediaElement(el, `Demo song: ${state.track.title}`);
    player = el;
    engine.resume();
    void el.play().catch((e) => debugLog(`demo audio play blocked: ${String(e)}`));
  } catch (e) {
    debugLog(`demo audio attach failed: ${String(e)}`);
  }
}

let seq = 0;

/** Turns the demo source on (with `trackId`), switches the track, or turns it off. Idempotent. */
export function setDemo(on: boolean, trackId: DemoTrackId = DEFAULT_DEMO_TRACK): void {
  if (!on) {
    if (!state && !player) return;
    seq++;
    publish(null);
    for (const e of activeEngines()) e.releaseMedia();
    player?.pause();
    player = null;
    return;
  }
  if (state?.track.id === trackId) return;
  const track = DEMO_TRACKS[trackId];
  const mine = ++seq;
  publish({ track, result: null, lines: [], palette: null });
  void loadLyrics(track).then((result) => {
    if (mine !== seq || !state) return;
    publish({ ...state, result, lines: result.kind === "synced" ? analyseEmphasis(result.lines) : [] });
  });
  void loadPalette(track.coverUrl).then((palette) => {
    if (mine !== seq || !state) return;
    publish({ ...state, palette });
  });
  const old = player;
  for (const e of activeEngines()) {
    e.releaseMedia();
    attach(e);
  }
  if (old && old !== player) old.pause();
}

let started = false;
/** Wires the native event, the localStorage channel and engine creation. Call once from the HUD (idempotent). */
export function startDemoSourceListeners(): void {
  if (started) return;
  started = true;
  onEngineCreated(attach);
  onTourDemo((d) => setDemo(d.on, toDemoTrackId(d.track)));
  const readFlag = (): void => {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(DEMO_CHANNEL_KEY);
    } catch {
      /* storage unavailable */
    }
    const f = parseDemoFlag(raw, Date.now());
    if (f) setDemo(f.on, f.track);
  };
  readFlag(); // a HUD opened by the tour starts after the first events: read the current state
  window.addEventListener("storage", (e) => {
    if (e.key === DEMO_CHANNEL_KEY) readFlag();
  });
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The current demo state (null = normal now-playing). */
export function useDemoSource(): DemoState | null {
  return useSyncExternalStore(subscribe, getDemoState, getDemoState);
}
