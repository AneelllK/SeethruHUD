import { useEffect, useMemo, useState } from "react";
import { debugLog } from "../lib/tauri";
import { analyseEmphasis, type EmphasisLine } from "../lyrics/emphasis";
import { fetchLyrics, type LyricsResult } from "../lyrics/lrclib";
import { parseLrc } from "../lyrics/lrc";
import { DEMO_LRC } from "./demo";

export interface LyricsState {
  /** null while loading (or while the stored result belongs to another track). */
  result: LyricsResult | null;
  lines: EmphasisLine[];
}

const DEMO_RESULT: LyricsResult = { kind: "synced", lines: parseLrc(DEMO_LRC) };
/** What a track gets when it may not be looked up online (`lyricsLookup` setting): no request is made. */
const NOT_LOOKED_UP: LyricsResult = { kind: "none" };

/**
 * Loads lyrics for the current track. Keyed on track identity (not play
 * state) so pausing and resuming does not refetch; aborts on change/unmount.
 * With `online` false nothing is sent and the track counts as having no lyrics.
 */
export function useLyrics(
  q: { track: string; artist: string; album: string; durationSec: number },
  demo: boolean,
  online = true,
): LyricsState {
  const { track, artist, album, durationSec } = q;
  const key = `${track}|${artist}|${album}|${durationSec}`;
  const [stored, setStored] = useState<{ key: string; result: LyricsResult } | null>(null);

  useEffect(() => {
    if (demo || !track || !online) return;
    const ctl = new AbortController();
    const t0 = performance.now();
    void fetchLyrics({ track, artist, album, durationSec }, ctl.signal).then((r) => {
      if (ctl.signal.aborted) return;
      const ms = Math.round(performance.now() - t0);
      const src = ms < 25 ? "cache" : `network ${ms}ms`;
      const what =
        r.kind === "synced" ? `synced, ${r.lines.length} lines` : r.kind;
      debugLog(`lyrics: ${what} (${src}) for "${track}"`);
      setStored({ key, result: r });
    });
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo, key, online]);

  // A result is only valid for the track it was fetched for.
  const result = demo ? DEMO_RESULT : !online && track ? NOT_LOOKED_UP : stored && stored.key === key ? stored.result : null;
  const lines = useMemo(() => (result?.kind === "synced" ? analyseEmphasis(result.lines) : []), [result]);
  return { result, lines };
}
