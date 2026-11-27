/**
 * Reads the bar options from the HUD settings object defensively: the settings store is being rewritten
 * concurrently, so every field may be missing (older settings only have `bars: "off" | "sides" | "top" | "bottom"`).
 */
import { BAR_COLORS, BAR_SIDES, MAX_BAR_SIDES, type BarColor, type BarSide } from "../../settings/featureTypes";
import type { HudSettings } from "../../settings/hudSettings";
import { isResponseMode, type ResponseMode } from "./response";

export interface BarConfig {
  sides: BarSide[];
  /** Fraction of the perpendicular screen dimension the bars reach in from their edge. */
  depth: number;
  /** Fraction of the edge length covered, centred. */
  span: number;
  response: ResponseMode;
  peaks: boolean;
  color: BarColor;
  opacity: number;
}

const num = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

export function normalizeSides(v: unknown): BarSide[] {
  if (!Array.isArray(v)) return [];
  const out: BarSide[] = [];
  for (const s of v) if ((BAR_SIDES as readonly unknown[]).includes(s) && !out.includes(s as BarSide)) out.push(s as BarSide);
  return out.slice(0, MAX_BAR_SIDES);
}

export const readBarColor = (v: unknown): BarColor => BAR_COLORS.find((c) => c.id === v)?.id ?? "theme";

export function readBarConfig(settings: HudSettings): BarConfig {
  const s = settings as unknown as Record<string, unknown>;
  let sides: BarSide[];
  if (Array.isArray(s.barSides)) sides = normalizeSides(s.barSides);
  else if (s.bars === "sides") sides = ["left", "right"];
  else if (s.bars === "top" || s.bars === "bottom") sides = [s.bars];
  else sides = [];
  const color = readBarColor(s.barColor);
  return {
    sides,
    depth: num(s.barDepth, 0.05, 0.5, 0.25),
    span: num(s.barSpan, 0.3, 1, 1),
    response: isResponseMode(s.barResponse) ? s.barResponse : "spectrum",
    peaks: typeof s.barPeaks === "boolean" ? s.barPeaks : true,
    color,
    opacity: num(s.barsOpacity, 0, 1, 0.5),
  };
}
