/**
 * Geometry of the bar rows, one per selected screen side. Pure (no DOM): given the screen size, depth and span
 * it works out where each bar sits along its edge (snapped to device pixels so neighbours never leave seams),
 * how much to shorten bars next to a shared corner, and the rectangle the glow samples.
 *
 * Index 0 is the low-frequency end: the left end of top/bottom rows, the bottom end of left/right rows.
 */
import type { BarSide } from "../../settings/featureTypes";

export const GLOW_MARGIN = 28; // CSS px the glow may spread beyond the bars

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SideLayout {
  side: BarSide;
  /** Top/bottom rows run along x. */
  horizontal: boolean;
  count: number;
  /** Longest a bar may be (CSS px): the depth setting times the perpendicular screen dimension. */
  reach: number;
  /** Screen coordinate (x for horizontal rows, y for vertical) of each bar's two long edges, device-snapped. */
  p0: Float32Array;
  p1: Float32Array;
  /** 0..1 length multiplier per bar (corner shortening). */
  taper: Float32Array;
  /** Peak-cap thickness (CSS px). */
  capThick: number;
  /** Region sampled for glow, whole CSS px, clamped to the screen. */
  rect: Rect;
}

const isHorizontal = (s: BarSide): boolean => s === "top" || s === "bottom";

/** The sides whose row meets this side's low / high end at a screen corner. */
const NEIGHBOURS: Record<BarSide, readonly [BarSide, BarSide]> = {
  bottom: ["left", "right"],
  top: ["left", "right"],
  left: ["bottom", "top"],
  right: ["bottom", "top"],
};

const smoothstep = (t: number): number => {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  return x * x * (3 - 2 * x);
};

/** Length of a bar along a side's depth axis (CSS px) for the given screen size and depth fraction. */
export const reachOf = (side: BarSide, w: number, h: number, depth: number): number => (isHorizontal(side) ? h : w) * depth;

export function layoutSide(
  side: BarSide,
  sides: readonly BarSide[],
  w: number,
  h: number,
  depth: number,
  span: number,
  count: number,
  dpr: number,
): SideLayout {
  const horizontal = isHorizontal(side);
  const len = horizontal ? w : h;
  const covered = len * span;
  const start = (len - covered) / 2;
  const slot = covered / count;
  const gap = slot > 6 ? 2 : 1;
  const thick = Math.max(Math.min(1, slot), slot - gap);
  const reach = reachOf(side, w, h, depth);
  const snap = (v: number): number => Math.round(v * dpr) / dpr;

  const p0 = new Float32Array(count);
  const p1 = new Float32Array(count);
  const taper = new Float32Array(count);
  const [lowN, highN] = NEIGHBOURS[side];
  const zoneLow = sides.includes(lowN) ? reachOf(lowN, w, h, depth) : 0;
  const zoneHigh = sides.includes(highN) ? reachOf(highN, w, h, depth) : 0;
  for (let i = 0; i < count; i++) {
    const u0 = start + i * slot + (slot - thick) / 2; // bar centred in its slot
    const u1 = u0 + thick;
    // Vertical rows count up from the bottom of the screen.
    const a = horizontal ? u0 : len - u1;
    const b = horizontal ? u1 : len - u0;
    p0[i] = snap(a);
    p1[i] = Math.max(snap(b), p0[i]! + 1 / dpr);
    // Shorten bars near a shared corner: 0 at the corner, full length once past the neighbour's reach.
    const dLow = start + (i + 0.5) * slot;
    const dHigh = len - dLow;
    taper[i] = (zoneLow > 0 ? smoothstep(dLow / zoneLow) : 1) * (zoneHigh > 0 ? smoothstep(dHigh / zoneHigh) : 1);
  }

  // Glow source rect: the bars' zone plus a margin along the row and above the tips.
  // Where two rows meet at a corner, the vertical row's rect owns the corner square (it spans its whole
  // height); the horizontal row's rect stops at that square so the overlap is never glowed twice.
  const m = GLOW_MARGIN;
  const ownZone = (n: BarSide): number => Math.ceil(reachOf(n, w, h, depth) + m);
  // ...but only when that neighbour's rect really reaches the corner (a narrow span leaves the corner uncovered).
  const reachesCorner = (n: BarSide): boolean => ((isHorizontal(n) ? w : h) * (1 - span)) / 2 - m <= 0;
  let a0 = Math.max(0, Math.floor(start - m));
  let a1 = Math.min(len, Math.ceil(start + covered + m));
  if (horizontal) {
    if (zoneLow > 0 && reachesCorner(lowN)) a0 = Math.max(a0, ownZone(lowN));
    if (zoneHigh > 0 && reachesCorner(highN)) a1 = Math.min(a1, len - ownZone(highN));
  }
  const dd = Math.min(horizontal ? h : w, Math.ceil(reach + m));
  const rect: Rect =
    side === "bottom"
      ? { x: a0, y: h - dd, w: a1 - a0, h: dd }
      : side === "top"
        ? { x: a0, y: 0, w: a1 - a0, h: dd }
        : side === "left"
          ? { x: 0, y: h - a1, w: dd, h: a1 - a0 }
          : { x: w - dd, y: h - a1, w: dd, h: a1 - a0 };

  return { side, horizontal, count, reach, p0, p1, taper, capThick: Math.min(4, Math.max(2, thick * 0.12)), rect };
}

/** Layouts for the selected sides (deduplicated, at most two). */
export function layoutSides(
  sides: readonly BarSide[],
  w: number,
  h: number,
  depth: number,
  span: number,
  count: number,
  dpr: number,
): SideLayout[] {
  return sides.map((s) => layoutSide(s, sides, w, h, depth, span, count, dpr));
}

/**
 * The part of the window the bars can touch: the union of the rows' glow rects (bars, tips and glow margin),
 * rounded out to whole CSS px and kept inside the window. The bars canvas is only this big, so the GPU does not
 * composite a full-screen layer every frame for a strip along one edge. `null` with no rows.
 */
export function barBounds(layouts: readonly { rect: Rect }[], w: number, h: number): Rect | null {
  if (layouts.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const { rect: r } of layouts) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  x0 = Math.max(0, Math.floor(x0));
  y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(w, Math.ceil(x1));
  y1 = Math.min(h, Math.ceil(y1));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}
