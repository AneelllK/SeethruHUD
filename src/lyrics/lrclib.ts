import { parseLrc, type LyricLine } from "./lrc";

export interface LyricsQuery {
  track: string;
  artist: string;
  album?: string;
  durationSec?: number;
}

export type LyricsResult =
  | { kind: "synced"; lines: LyricLine[] }
  | { kind: "plain"; text: string }
  | { kind: "instrumental" }
  | { kind: "none" };

interface LrclibEntry {
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

const BASE = "https://lrclib.net/api";
const CACHE_KEY = "audiovisualizer.lyrics.cache";
const CACHE_MAX = 40;
const NONE_TTL_MS = 24 * 60 * 60 * 1000;
const SEARCH_TOLERANCE_SEC = 5;

/** Raw, serialisable form of a result (synced lyrics kept as LRC text). */
type Stored =
  | { kind: "synced"; text: string }
  | { kind: "plain"; text: string }
  | { kind: "instrumental" }
  | { kind: "none" };
interface CacheEntry {
  key: string;
  at: number;
  value: Stored;
}

/** Removes "(Remastered 2011)", "- Live", "[feat. X]" and similar noise. */
export function cleanTitle(title: string): string {
  return title
    .replace(/\s*[([][^)\]]*(remaster|live|feat|ft\.|version|edit|mix|deluxe|mono|stereo|bonus)[^)\]]*[)\]]/gi, "")
    .replace(/\s+-\s+(remaster(ed)?.*|live.*|.*version|.*edit|.*mix|mono|stereo)$/i, "")
    .trim();
}

function cacheKey(q: LyricsQuery): string {
  return `${q.artist}|${q.track}|${Math.round(q.durationSec ?? 0)}`.toLowerCase();
}

function readCache(): CacheEntry[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as CacheEntry[]) : [];
  } catch {
    return [];
  }
}

function writeCache(entries: CacheEntry[]): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(entries.slice(0, CACHE_MAX)));
  } catch {
    /* quota or unavailable: caching is best effort */
  }
}

function toResult(s: Stored): LyricsResult {
  if (s.kind === "synced") {
    const lines = parseLrc(s.text);
    return lines.length > 0 ? { kind: "synced", lines } : { kind: "none" };
  }
  return s;
}

/** Most-recently-used first; moves a hit to the front. */
function cacheGet(key: string): Stored | null {
  const entries = readCache();
  const i = entries.findIndex((e) => e.key === key);
  if (i < 0) return null;
  const [hit] = entries.splice(i, 1);
  if (!hit) return null;
  if (hit.value.kind === "none" && Date.now() - hit.at > NONE_TTL_MS) {
    writeCache(entries);
    return null;
  }
  writeCache([hit, ...entries]);
  return hit.value;
}

function cachePut(key: string, value: Stored): void {
  const entries = readCache().filter((e) => e.key !== key);
  writeCache([{ key, at: Date.now(), value }, ...entries]);
}

function entryToStored(e: LrclibEntry): Stored | null {
  if (e.syncedLyrics && e.syncedLyrics.trim()) return { kind: "synced", text: e.syncedLyrics };
  if (e.instrumental) return { kind: "instrumental" };
  if (e.plainLyrics && e.plainLyrics.trim()) return { kind: "plain", text: e.plainLyrics };
  return null;
}

class NetworkError extends Error {}

/** Resolves null on 404; throws NetworkError on anything else that fails. */
async function getJson<T>(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<T | null> {
  const url = `${BASE}/${path}?${new URLSearchParams(params)}`;
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new NetworkError("network");
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new NetworkError(`http ${res.status}`);
  try {
    return (await res.json()) as T;
  } catch {
    throw new NetworkError("bad json");
  }
}

async function lookup(q: LyricsQuery, signal?: AbortSignal): Promise<Stored> {
  const base = { artist_name: q.artist, track_name: q.track };
  const dur = q.durationSec && q.durationSec > 0 ? Math.round(q.durationSec) : 0;

  // (a) exact match including album + duration.
  if (dur > 0) {
    const exact: Record<string, string> = { ...base, duration: String(dur) };
    if (q.album) exact.album_name = q.album;
    const hit = await getJson<LrclibEntry>("get", exact, signal);
    const s = hit && entryToStored(hit);
    if (s) return s;
  }

  // (b) artist + title only, then again with a decoration-free title.
  const clean = cleanTitle(q.track) || q.track;
  const variants = [base, ...(clean !== q.track ? [{ artist_name: q.artist, track_name: clean }] : [])];
  for (const v of variants) {
    const hit = await getJson<LrclibEntry>("get", v, signal);
    const s = hit && entryToStored(hit);
    if (s) return s;
  }

  // (c) fuzzy search; prefer synced entries with the closest duration.
  const results = await getJson<LrclibEntry[]>("search", { track_name: clean, artist_name: q.artist }, signal);
  if (Array.isArray(results)) {
    const synced = results
      .filter((r) => r.syncedLyrics && r.syncedLyrics.trim())
      .map((r) => ({ r, d: dur > 0 && r.duration ? Math.abs(r.duration - dur) : 0 }))
      .filter((x) => dur === 0 || x.d <= SEARCH_TOLERANCE_SEC)
      .sort((a, b) => a.d - b.d);
    const best = synced[0];
    if (best) return { kind: "synced", text: best.r.syncedLyrics! };
    const other = results.map(entryToStored).find((s): s is Stored => s !== null);
    if (other) return other;
  }
  return { kind: "none" };
}

const inflight = new Map<string, Promise<LyricsResult>>();

/**
 * Fetches lyrics from LRCLIB with an LRU localStorage cache. Never throws
 * (network failures resolve to `none` and are not cached). Concurrent calls
 * for the same track share one request; an abort only affects the caller's
 * own result, not the shared request.
 */
export function fetchLyrics(query: LyricsQuery, signal?: AbortSignal): Promise<LyricsResult> {
  if (!query.track || !query.artist) return Promise.resolve({ kind: "none" });
  const key = cacheKey(query);

  const cached = cacheGet(key);
  if (cached) return Promise.resolve(toResult(cached));

  let shared = inflight.get(key);
  if (!shared) {
    shared = lookup(query)
      .then((stored): LyricsResult => {
        cachePut(key, stored);
        return toResult(stored);
      })
      .catch((): LyricsResult => ({ kind: "none" }))
      .finally(() => inflight.delete(key));
    inflight.set(key, shared);
  }

  if (!signal) return shared;
  return new Promise<LyricsResult>((resolve) => {
    if (signal.aborted) return resolve({ kind: "none" });
    signal.addEventListener("abort", () => resolve({ kind: "none" }), { once: true });
    void shared.then(resolve);
  });
}
