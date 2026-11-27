import type { MusicSource } from "../hooks/useAppleMusic";
import type { LyricsLookup } from "../settings/featureTypes";
import type { LyricsResult } from "../lyrics/lrclib";

/**
 * Music apps report clean song metadata. Browser tabs, QuickTime and other Now Playing apps report whatever the
 * page or file is called (a video title, a channel name), so their titles are treated with more care.
 */
export const isMusicApp = (source: MusicSource): boolean => source === "music" || source === "spotify" || source === "amazon";

/** Whether the current track may be looked up on LRCLIB (`lyricsLookup` setting). */
export const mayFetchLyrics = (lookup: LyricsLookup, source: MusicSource): boolean => lookup === "all" || isMusicApp(source);

/**
 * What the corner card shows for a track from a non-music app once its lyrics result is known:
 * the title only when LRCLIB matched it (the match means it really is a song), otherwise a short note with no title.
 * `null` while the result is still loading (show nothing yet).
 */
export function browserCard(kind: LyricsResult["kind"] | undefined): { showTitle: boolean; note: string } | null {
  switch (kind) {
    case undefined:
      return null;
    case "synced":
      return { showTitle: true, note: "" };
    case "plain":
      return { showTitle: true, note: "Lyrics not time-synced" };
    case "instrumental":
      return { showTitle: true, note: "" };
    case "none":
      return { showTitle: false, note: "Lyrics not found" };
  }
}

/** Whether the screensaver may show the song title: always for music apps, after a match for anything else. */
export const saverTitleAllowed = (source: MusicSource, demo: boolean, kind: LyricsResult["kind"] | undefined): boolean =>
  demo || isMusicApp(source) || (kind !== undefined && kind !== "none");
