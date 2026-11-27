/** The tour's step state machine: pure, so the order and the transitions are unit-tested. */
import { DEFAULT_DEMO_TRACK, type DemoTrackId } from "../hud/demo";

/** The tour's song: one of the bundled demo songs, or "mine" (whatever the user plays in their own music app). */
export type TourSong = DemoTrackId | "mine";
import type { HudMode } from "../lib/tauri";

/** Fixed order. The tour never advances by itself: only Next / Back (or the Screensaver round trip) move it. */
export const STEP_IDS = ["welcome", "colours", "bars", "lyrics", "effects", "visuals", "saver", "finish"] as const;
export type StepId = (typeof STEP_IDS)[number];
export const SAVER_INDEX = STEP_IDS.indexOf("saver");
export const LAST_INDEX = STEP_IDS.length - 1;

export interface TourState {
  running: boolean;
  index: number;
  track: TourSong;
  /** The user switched the screensaver on during the screensaver step. */
  saverTried: boolean;
}

export const IDLE: TourState = { running: false, index: 0, track: DEFAULT_DEMO_TRACK, saverTried: false };

export type TourAction =
  | { type: "start"; track?: TourSong }
  | { type: "next" }
  | { type: "back" }
  | { type: "exit" }
  | { type: "track"; track: TourSong }
  | { type: "mode"; mode: HudMode };

export function reduce(s: TourState, a: TourAction): TourState {
  switch (a.type) {
    case "start":
      return { running: true, index: 0, track: a.track ?? s.track, saverTried: false };
    case "exit":
      return { ...IDLE, track: s.track };
    case "track":
      return { ...s, track: a.track };
    case "next":
      if (!s.running) return s;
      // Next on the Finish card = Done.
      return s.index >= LAST_INDEX ? { ...IDLE, track: s.track } : { ...s, index: s.index + 1, saverTried: false };
    case "back":
      return s.running && s.index > 0 ? { ...s, index: s.index - 1, saverTried: false } : s;
    case "mode":
      if (!s.running || s.index !== SAVER_INDEX) return s;
      if (a.mode === "screensaver") return { ...s, saverTried: true };
      // Back from the screensaver (a click on it): on to the Finish card.
      return s.saverTried ? { ...s, index: LAST_INDEX, saverTried: false } : s;
  }
}
