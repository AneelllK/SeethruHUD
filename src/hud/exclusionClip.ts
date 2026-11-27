/**
 * Cut-out skip mode: the native side reports rectangles (HUD-local CSS px, top-left origin) where skipped apps'
 * windows are; the HUD is clipped so nothing is drawn there. Pure helpers, no DOM.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** More holes than this are ignored (a clip-path with hundreds of subpaths is slow, and nobody has that many windows). */
export const MAX_EXCLUSIONS = 32;

const isRect = (r: unknown): r is Rect => {
  if (typeof r !== "object" || r === null) return false;
  const { x, y, w, h } = r as Record<string, unknown>;
  return [x, y, w, h].every((v) => typeof v === "number" && Number.isFinite(v)) && (w as number) > 0 && (h as number) > 0;
};

/** Validates a `hud-exclusions` payload: keeps well-formed rects (finite numbers, w and h > 0), drops the rest. Not an array -> []. */
export function sanitizeExclusions(payload: unknown): Rect[] {
  if (!Array.isArray(payload)) return [];
  const out: Rect[] = [];
  for (const r of payload) if (isRect(r)) out.push({ x: r.x, y: r.y, w: r.w, h: r.h });
  return out;
}

/** True when the two rects overlap by a non-empty area (touching edges do not count). */
export function rectIntersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** True when both lists hold the same rects in the same order. */
export function sameRects(a: readonly Rect[], b: readonly Rect[]): boolean {
  return a.length === b.length && a.every((r, i) => r.x === b[i]!.x && r.y === b[i]!.y && r.w === b[i]!.w && r.h === b[i]!.h);
}

type Box = [x0: number, y0: number, x1: number, y1: number];

/**
 * The union of `boxes` as disjoint boxes. Even-odd filling would re-fill the overlap of two holes, so overlaps are
 * resolved here: horizontal bands between all distinct y edges, each band's x intervals merged, equal neighbouring
 * bands joined again.
 */
function disjointUnion(boxes: readonly Box[]): Box[] {
  const ys = [...new Set(boxes.flatMap((b) => [b[1], b[3]]))].sort((a, b) => a - b);
  const out: Box[] = [];
  let open: { key: string; spans: [number, number][]; y0: number } | null = null;
  const close = (y1: number): void => {
    if (open) for (const [a, b] of open.spans) out.push([a, open.y0, b, y1]);
    open = null;
  };
  for (let i = 0; i + 1 < ys.length; i++) {
    const y0 = ys[i]!;
    const spans: [number, number][] = boxes
      .filter((b) => b[1] <= y0 && b[3] >= ys[i + 1]!)
      .map((b): [number, number] => [b[0], b[2]])
      .sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const s of spans) {
      const last = merged[merged.length - 1];
      if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
      else merged.push([s[0], s[1]]);
    }
    const key = merged.join(";");
    if (open && open.key === key) continue;
    close(y0);
    if (merged.length) open = { key, spans: merged, y0 };
  }
  close(ys[ys.length - 1] ?? 0);
  return out;
}

/**
 * CSS `clip-path` that keeps the whole viewport except the given rects (even-odd fill), or undefined when there is
 * nothing to cut. Each rect is clamped to the viewport and rounded to whole px; empty, non-finite and invalid ones
 * are dropped, at most MAX_EXCLUSIONS are used, and overlapping rects are merged so no overlap is filled back in.
 */
export function buildExclusionClip(rects: readonly Rect[], width: number, height: number): string | undefined {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
  const W = Math.round(width);
  const H = Math.round(height);
  const boxes: Box[] = [];
  for (const r of rects) {
    if (boxes.length >= MAX_EXCLUSIONS) break;
    if (!r || ![r.x, r.y, r.w, r.h].every(Number.isFinite)) continue;
    const x0 = Math.max(0, Math.round(r.x));
    const y0 = Math.max(0, Math.round(r.y));
    const x1 = Math.min(W, Math.round(r.x + r.w));
    const y1 = Math.min(H, Math.round(r.y + r.h));
    if (x1 > x0 && y1 > y0) boxes.push([x0, y0, x1, y1]);
  }
  const holes = disjointUnion(boxes).map(([x0, y0, x1, y1]) => `M${x0} ${y0}H${x1}V${y1}H${x0}Z`);
  if (holes.length === 0) return undefined;
  return `path(evenodd, "M0 0H${W}V${H}H0Z ${holes.join(" ")}")`;
}
