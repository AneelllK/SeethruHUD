export interface LyricLine {
  timeSec: number;
  /** Empty string marks an instrumental gap. */
  text: string;
}

const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const META_TAG = /^\[([a-zA-Z#]+):([^\]]*)\]\s*$/;

function tagToSec(min: string, sec: string, frac?: string): number {
  // ".5" is 500 ms, ".05" is 50 ms, ".500" is 500 ms: treat as a decimal fraction.
  const f = frac ? Number(`0.${frac}`) : 0;
  return Number(min) * 60 + Number(sec) + f;
}

/**
 * Parses LRC text into time-sorted lines. A line with timestamps but no text
 * is kept (empty text) so the HUD can show an instrumental marker.
 */
export function parseLrc(text: string): LyricLine[] {
  const lines: LyricLine[] = [];
  let offsetSec = 0;

  for (const raw of text.split(/\r\n|\r|\n/)) {
    const row = raw.trim();
    if (!row) continue;

    const meta = META_TAG.exec(row);
    if (meta && !/^\d+$/.test(meta[1]!)) {
      if (meta[1]!.toLowerCase() === "offset") {
        const ms = Number(meta[2]!.trim());
        if (Number.isFinite(ms)) offsetSec = ms / 1000;
      }
      continue;
    }

    const times: number[] = [];
    let lastEnd = 0;
    TIME_TAG.lastIndex = 0;
    for (let m = TIME_TAG.exec(row); m; m = TIME_TAG.exec(row)) {
      // Only leading tags count; a bracket mid-sentence is lyric text.
      if (m.index !== lastEnd) break;
      times.push(tagToSec(m[1]!, m[2]!, m[3]));
      lastEnd = TIME_TAG.lastIndex;
    }
    if (times.length === 0) continue;

    const body = row.slice(lastEnd).trim();
    for (const t of times) lines.push({ timeSec: t, text: body });
  }

  // Positive [offset] means lyrics appear earlier, so subtract.
  for (const l of lines) l.timeSec = Math.max(0, l.timeSec - offsetSec);
  // Array.sort is stable: equal timestamps keep file order.
  return lines.sort((a, b) => a.timeSec - b.timeSec);
}

/** Index of the last line whose time <= positionSec, or -1 before the first. */
export function findActiveLine(lines: readonly LyricLine[], positionSec: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.timeSec <= positionSec) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
