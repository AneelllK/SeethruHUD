import { useEffect, useRef, useState, type RefObject } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { inTauri } from "../lib/tauri";

export const APPLE_MUSIC_EVENT = "apple-music-sync";

/**
 * Which player the payload describes; "none" when nothing plays. "music" and "spotify" come from AppleScript;
 * "browser", "amazon" and "other" from the system Now Playing (Safari, Chrome… , Amazon Music, any other app).
 */
export type MusicSource = "music" | "spotify" | "browser" | "amazon" | "other" | "none";

/** User-facing name of a source ("" for none). Now Playing sources usually carry the real app name (`app`). */
export const SOURCE_LABEL: Record<MusicSource, string> = {
  music: "Apple Music",
  spotify: "Spotify",
  browser: "Browser",
  amazon: "Amazon Music",
  other: "Other app",
  none: "",
};

/** The label to show for a payload / info: the app name when Now Playing gave one ("Safari"), else the source's. */
export const sourceLabel = (source: MusicSource, app?: string): string => app || SOURCE_LABEL[source];

/**
 * Payload emitted by the Rust poller (src-tauri/src/music.rs) for Apple Music, Spotify or a Now Playing app,
 * whichever is active. The event keeps its historical name.
 */
export interface AppleMusicSync {
  status: "PLAYING" | "PAUSED" | "NOT_RUNNING" | "ERROR";
  track: string;
  artist: string;
  album: string;
  /** Track length in seconds; 0 when unknown. */
  duration_sec: number;
  position_sec: number;
  error?: string;
  source: MusicSource;
  /** Now Playing sources only: the app's name ("Safari", "Amazon Music"). */
  app?: string;
  /** `false` when the app reports no playback position and `position_sec` is only an estimate. Absent otherwise. */
  position_known?: boolean;
}

export interface MusicInfo {
  /** WAITING: no poll received yet. NO_BRIDGE: not running inside Tauri. */
  status: AppleMusicSync["status"] | "WAITING" | "NO_BRIDGE";
  track: string;
  artist: string;
  album: string;
  durationSec: number;
  error?: string;
  /** Active player; "none" until a player reports. */
  source: MusicSource;
  /** Name of the app behind a Now Playing source ("Safari"); undefined for Apple Music / Spotify. */
  app?: string;
  /** False when lyrics cannot be time-synced to the real position (the app reports none; the clock is an estimate). */
  positionKnown: boolean;
}

/** Mutable playback clock — read it from an animation frame, not from render. */
export interface MusicClock {
  positionSec: number;
  /** `performance.now()` when `positionSec` was received. */
  receivedAtMs: number;
  playing: boolean;
  polls: number;
}

/** Playback position right now, interpolated from the last 1 Hz poll. */
export function positionAt(clock: MusicClock, nowMs: number): number {
  return clock.playing ? clock.positionSec + (nowMs - clock.receivedAtMs) / 1000 : clock.positionSec;
}

export function useAppleMusic(): { info: MusicInfo; clock: RefObject<MusicClock> } {
  const [info, setInfo] = useState<MusicInfo>({
    status: inTauri ? "WAITING" : "NO_BRIDGE",
    track: "",
    artist: "",
    album: "",
    durationSec: 0,
    source: "none",
    positionKnown: true,
  });
  const clock = useRef<MusicClock>({ positionSec: 0, receivedAtMs: 0, playing: false, polls: 0 });

  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let unlisten: UnlistenFn | undefined;

    void listen<AppleMusicSync>(APPLE_MUSIC_EVENT, ({ payload }) => {
      const c = clock.current;
      c.positionSec = payload.position_sec;
      c.receivedAtMs = performance.now();
      c.playing = payload.status === "PLAYING";
      c.polls++;

      // Position changes every poll; only re-render when what's shown changes.
      setInfo((prev) =>
        prev.status === payload.status &&
        prev.track === payload.track &&
        prev.artist === payload.artist &&
        prev.error === payload.error &&
        prev.source === (payload.source ?? "none") &&
        prev.app === payload.app &&
        prev.positionKnown === (payload.position_known !== false)
          ? prev
          : {
              status: payload.status,
              track: payload.track,
              artist: payload.artist,
              album: payload.album,
              durationSec: payload.duration_sec,
              error: payload.error,
              source: payload.source ?? "none",
              app: payload.app,
              positionKnown: payload.position_known !== false,
            },
      );
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return { info, clock };
}
