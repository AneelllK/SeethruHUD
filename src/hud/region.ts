import type { Template } from "./kinetic";

/** Which part of the screen the kinetic lyrics may use. Pure maths, no DOM. */
export type LyricsGrid = "full" | "2x2" | "3x3";
export const LYRICS_GRIDS: readonly LyricsGrid[] = ["full", "2x2", "3x3"];

export interface LyricsRegion {
  grid: LyricsGrid;
  /** Selected row-major cell indices (sorted, unique, at least one): 0..3 for 2x2, 0..8 for 3x3; [0] for full. */
  cells: number[];
}

export const DEFAULT_REGION: LyricsRegion = { grid: "full", cells: [0] };

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type HAlign = "left" | "center" | "right";
export type VAlign = "top" | "middle" | "bottom";

/** Cells per side. */
export const gridSize = (grid: LyricsGrid): number => (grid === "2x2" ? 2 : grid === "3x3" ? 3 : 1);

/**
 * A region of a quarter of the lyric area or less (one or two cells of the 9-grid, one of the 4-grid).
 * Long lines do not fit there at the normal readable size, so these regions allow smaller text and
 * clear the previous line faster (see KineticLine).
 */
export const isCompactRegion = (region: LyricsRegion): boolean => {
  const n = gridSize(region.grid);
  return n > 1 && region.cells.length / (n * n) <= 0.25;
};

/** Validates an untrusted region (migrates the legacy single `cell`); invalid cells are dropped, none left falls back to the first. */
export function normalizeRegion(raw: unknown): LyricsRegion | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.grid !== "string" || !(LYRICS_GRIDS as readonly string[]).includes(o.grid)) return null;
  const grid = o.grid as LyricsGrid;
  if (grid === "full") return { grid, cells: [0] };
  const max = gridSize(grid) ** 2;
  const input: unknown[] = Array.isArray(o.cells) ? o.cells : [o.cell];
  const cells = [...new Set(input.filter((c): c is number => typeof c === "number" && Number.isInteger(c) && c >= 0 && c < max))].sort((x, y) => x - y);
  return { grid, cells: cells.length ? cells : [0] };
}

export const sameRegion = (a: LyricsRegion, b: LyricsRegion): boolean =>
  a.grid === b.grid && a.cells.length === b.cells.length && a.cells.every((c, i) => c === b.cells[i]);

/** Bounding box of the selected cells, in cell units (inclusive column / row ranges). */
export function cellSpan(region: LyricsRegion): { c0: number; c1: number; r0: number; r1: number } {
  const n = gridSize(region.grid);
  if (n === 1) return { c0: 0, c1: 0, r0: 0, r1: 0 };
  let c0 = n, c1 = -1, r0 = n, r1 = -1;
  for (const cell of region.cells.length ? region.cells : [0]) {
    const c = cell % n;
    const r = Math.floor(cell / n);
    if (c < c0) c0 = c;
    if (c > c1) c1 = c;
    if (r < r0) r0 = r;
    if (r > r1) r1 = r;
  }
  return { c0, c1, r0, r1 };
}

// Screen margins for the whole lyric area: 5vw sides, clear of the menu bar (top 6vh) and Dock (bottom 10vh).
const AREA = { x: 0.05, y: 0.06, w: 0.9, h: 0.84 };
/** Inner margin inside a cell, as a fraction of the cell's width / height. */
const CELL_INSET = 0.06;
/** `AREA.w`: the full rect is this wide relative to the viewport (used to scale vw-based caps). */
export const AREA_WIDTH_FRACTION = AREA.w;

/** The rect (px) the lyrics may use: the bounding box of the selected cells of a vw x vh screen. */
export function regionRect(vw: number, vh: number, region: LyricsRegion): Box {
  const ax = vw * AREA.x;
  const ay = vh * AREA.y;
  const aw = vw * AREA.w;
  const ah = vh * AREA.h;
  const n = gridSize(region.grid);
  if (n === 1) return { x: Math.round(ax), y: Math.round(ay), width: vw - 2 * Math.round(ax), height: Math.round(ah) };
  const cw = aw / n;
  const ch = ah / n;
  const { c0, c1, r0, r1 } = cellSpan(region);
  const mx = cw * CELL_INSET;
  const my = ch * CELL_INSET;
  return {
    x: Math.round(ax + c0 * cw + mx),
    y: Math.round(ay + r0 * ch + my),
    width: Math.round((c1 - c0 + 1) * cw - 2 * mx),
    height: Math.round((r1 - r0 + 1) * ch - 2 * my),
  };
}

/** Alignment follows where the bounding box sits: left / centre / right (a full-width box is centred), same vertically. */
export function regionAlign(region: LyricsRegion): { h: HAlign; v: VAlign } {
  const n = gridSize(region.grid);
  if (n === 1) return { h: "center", v: "middle" };
  const { c0, c1, r0, r1 } = cellSpan(region);
  const mid = (n - 1) / 2;
  const pick = <T,>(lo: number, hi: number, a: T, b: T, c: T): T => {
    const centre = (lo + hi) / 2;
    return centre < mid ? a : centre > mid ? c : b;
  };
  return { h: pick<HAlign>(c0, c1, "left", "center", "right"), v: pick<VAlign>(r0, r1, "top", "middle", "bottom") };
}

/** True when the box spans every column (like the full screen horizontally). */
const spansWidth = (region: LyricsRegion): boolean => {
  const n = gridSize(region.grid);
  const { c0, c1 } = cellSpan(region);
  return n > 1 && c0 === 0 && c1 === n - 1;
};

/** Templates that make no sense in a cell are swapped: no side-by-side columns, and left/right flows follow the cell's side. */
export function effectiveTemplate(template: Template, region: LyricsRegion): Template {
  if (region.grid === "full") return template;
  const { h } = regionAlign(region);
  if (template === "split") return spansWidth(region) ? template : "center";
  if (template === "right" && h === "left") return "cascade";
  if (template === "cascade" && h === "right") return "right";
  return template;
}

/** Where the composition hugs inside its rect for a (effective) template. */
export function alignFor(template: Template, region: LyricsRegion): { h: HAlign; v: VAlign } {
  const base = regionAlign(region);
  if (region.grid === "full") {
    // Whole screen: cascade starts top-left, right ends bottom-right, the rest is centred.
    if (template === "cascade") return { h: "left", v: "top" };
    if (template === "right") return { h: "right", v: "bottom" };
    return base;
  }
  if (template === "cascade") return { h: "left", v: base.v };
  if (template === "right") return { h: "right", v: base.v };
  return base;
}
