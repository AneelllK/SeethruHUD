/** Original placeholder lyrics for previewing the HUD in a plain browser. */
export const DEMO_LRC = `[ti:Demo]
[00:00.00]
[00:01.50]Neon rivers run beneath the sky
[00:05.00]Paper lanterns floating by
[00:08.50]Glow glow glow, we light the night
[00:12.00]Glow glow glow, everything's alright
[00:15.50]Static hums along the wire
[00:19.00]Carry me a little higher
[00:22.50]Glow glow glow, we light the night
[00:26.00]Glow glow glow, everything's alright
[00:29.50]
[00:40.00]Silver echoes fade away
`;

export const DEMO_DURATION_SEC = 44;
export const DEMO_TRACK = "Demo Track";
export const DEMO_ARTIST = "Preview Band";

// ---- guided-tour demo tracks (bundled in public/demo, see public/demo/LICENSE.txt) -------------------------------
export type DemoTrackId = "original" | "cc0";

export interface DemoTrackInfo {
  id: DemoTrackId;
  title: string;
  artist: string;
  /** Short label for the tour card's track switch. */
  label: string;
  audioUrl: string;
  lrcUrl: string;
  coverUrl: string;
  durationSec: number;
}

const base = (): string => {
  const b = import.meta.env?.BASE_URL ?? "/";
  return b.endsWith("/") ? b : `${b}/`;
};
const asset = (name: string): string => `${base()}demo/${name}`;

export const DEMO_TRACKS: Record<DemoTrackId, DemoTrackInfo> = {
  original: {
    id: "original",
    title: "Sunrise Circuit",
    artist: "SeethruHUD",
    label: "Original track",
    audioUrl: asset("original.m4a"),
    lrcUrl: asset("original.lrc"),
    coverUrl: asset("original-cover.png"),
    durationSec: 76,
  },
  cc0: {
    id: "cc0",
    title: "Liquid Flame",
    artist: "Of Far Different Nature",
    label: "CC0 track",
    audioUrl: asset("cc0.m4a"),
    lrcUrl: asset("cc0.lrc"),
    coverUrl: asset("cc0-cover.png"),
    durationSec: 76.8,
  },
};
export const DEFAULT_DEMO_TRACK: DemoTrackId = "original";
export const toDemoTrackId = (v: unknown): DemoTrackId => (v === "cc0" ? "cc0" : DEFAULT_DEMO_TRACK);

/**
 * localStorage channel from the Settings window to the HUD (both share it): `{ on, track, ts }`, refreshed by a
 * heartbeat while the tour runs. A freshly opened HUD reads it once at start (the native event may arrive late);
 * a flag older than DEMO_FLAG_FRESH_MS (crash, quit mid-tour) is ignored.
 */
export const DEMO_CHANNEL_KEY = "audiovisualizer.tour.demo";
export const DEMO_FLAG_FRESH_MS = 8000;

export function encodeDemoFlag(on: boolean, track: DemoTrackId, now: number): string {
  return JSON.stringify({ on, track, ts: now });
}

export function parseDemoFlag(raw: string | null, now: number): { on: boolean; track: DemoTrackId } | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as { on?: unknown; track?: unknown; ts?: unknown };
    if (typeof o.ts !== "number") return null;
    if (o.on === true && now - o.ts > DEMO_FLAG_FRESH_MS) return null;
    return { on: o.on === true, track: toDemoTrackId(o.track) };
  } catch {
    return null;
  }
}
