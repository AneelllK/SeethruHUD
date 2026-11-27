import type { ToggleFeature } from "../lib/tauri";
import type { BarSide, HudSettings } from "./hudSettings";
import { BAR_SIDES, MAX_BAR_SIDES } from "./featureTypes";

type FlipState = Pick<
  HudSettings,
  "lyricsVisible" | "visual" | "visualLast" | "effect" | "effectLast" | "barSides" | "barSidesLast"
>;

export interface FlipResult {
  patch: Partial<HudSettings>;
  /** Human-readable "before -> after" for the debug log. */
  from: string;
  to: string;
}

const sidesText = (s: readonly BarSide[]): string => (s.length ? s.join("+") : "off");

/** A usable side list from possibly stale / corrupt storage: valid, unique, capped, non-empty or null. */
function validSides(v: unknown): BarSide[] | null {
  if (!Array.isArray(v)) return null;
  const out = v.filter((x, i): x is BarSide => (BAR_SIDES as readonly unknown[]).includes(x) && v.indexOf(x) === i).slice(0, MAX_BAR_SIDES);
  return out.length ? out : null;
}

/**
 * The settings change a feature toggle makes, as a pure function of the current
 * persisted settings. `force` (a feature shortcut that just opened the overlay)
 * switches the feature on regardless of its current state.
 *
 * - lyrics: `lyricsVisible` flips.
 * - nebula (= Visualization): off <-> `visualLast`.
 * - effects: off <-> `effectLast`.
 * - bars: no sides <-> `barSidesLast`.
 * Each "on" restores the remembered choice and can never resolve to off, even if an old/corrupt store lacks it.
 */
export function featureFlip(s: FlipState, feature: ToggleFeature, force?: boolean): FlipResult {
  if (feature === "lyrics") {
    const v = force ?? !s.lyricsVisible;
    return { patch: { lyricsVisible: v }, from: String(s.lyricsVisible), to: String(v) };
  }
  if (feature === "nebula") {
    const on = force ?? s.visual === "off";
    const last: string | undefined = s.visualLast;
    const restore = last && last !== "off" ? (last as Exclude<HudSettings["visual"], "off">) : "nebula";
    const next = on ? (s.visual !== "off" ? s.visual : restore) : "off";
    return { patch: { visual: next }, from: s.visual, to: next };
  }
  if (feature === "effects") {
    const on = force ?? s.effect === "off";
    const last: string | undefined = s.effectLast;
    const restore = last && last !== "off" ? (last as Exclude<HudSettings["effect"], "off">) : "snow";
    const next = on ? (s.effect !== "off" ? s.effect : restore) : "off";
    return { patch: { effect: next }, from: s.effect, to: next };
  }
  const current = validSides(s.barSides) ?? [];
  const on = force ?? current.length === 0;
  const restore = validSides(s.barSidesLast) ?? (["bottom"] as BarSide[]);
  const next: BarSide[] = on ? (current.length ? current : restore) : [];
  return { patch: { barSides: next }, from: sidesText(current), to: sidesText(next) };
}

export interface FlipDeps {
  /** Reads the persisted settings (never a render's possibly stale copy). */
  load: () => FlipState;
  update: (patch: Partial<HudSettings>) => void;
  log: (message: string) => void;
}

/** Applies a feature toggle against the persisted settings and logs it (one line per flip). */
export function flipFeature(deps: FlipDeps, feature: ToggleFeature, source: string, force?: boolean): FlipResult {
  const r = featureFlip(deps.load(), feature, force);
  deps.log(`flip ${feature} (${source}): ${r.from} -> ${r.to}`);
  deps.update(r.patch);
  return r;
}
