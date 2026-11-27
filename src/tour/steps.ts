/**
 * The tour script. Every step PAUSES: nothing advances until the user presses Next. A step may loop a scripted
 * animation (the fake pointer clicking real controls) until then. Each step has a `scene`: the settings it needs on
 * the HUD, applied on top of DEMO_BASE (so Back always shows the same picture). All of it is reverted by the snapshot.
 */
import type { ColorSource, Colors } from "../settings/featureTypes";
import { DEFAULTS, RANGES, type HudSettings } from "../settings/hudSettings";
import { STEP_IDS, type StepId } from "./machine";

export { STEP_IDS };
export type { StepId };

/**
 * One pointer action: find the control inside `within` (a button whose text is `text`, or the element whose aria-label
 * / wrapping <label> text starts with `label`), glide to it, then act on it.
 * - mode "click" (default): clicks the real control; `patch` is applied instead when the control is missing or disabled.
 * - mode "set": for controls a click cannot drive (a slider, a select, a checkbox, an already-selected chip): the pointer
 *   glides there, ripples, and `patch` is applied through the store, which moves the real control.
 * - `settle`: apply `patch` after the click too, so the result is exactly the patch (e.g. one bar edge, not two).
 */
export interface ScriptAction {
  within: string;
  text?: string;
  label?: string;
  mode?: "click" | "set";
  settle?: boolean;
  /** Horizontal pointer position over the control, 0..1 (a slider's thumb). Default 0.5. */
  at?: number;
  patch?: (cur: HudSettings) => Partial<HudSettings>;
  /** Pause after the action, ms. */
  dwellMs: number;
}

export interface TourStep {
  id: StepId;
  title: string;
  body: string;
  /** CSS selector of the spotlighted element (a `data-tour` attribute); null = a centred card. */
  target: string | null;
  scene: Partial<HudSettings>;
  /** Looped until Next, or run once when `once` is set (the step then holds on its last state). */
  script: ScriptAction[];
  once?: boolean;
  /**
   * The state the step ends in. Applied when a one-shot script finishes, and straight away under reduced motion
   * (no animation). Tour-only: finish / skip / exit restore the user's own snapshot regardless.
   */
  endScene?: Partial<HudSettings>;
}

export interface PluginChoice {
  id: string;
  name: string;
}

const allMatch = (global: ColorSource): Colors => ({ global, visual: "match", effects: "match", bars: "match", lyrics: "match" });

/** The app's own bars settings (fresh install): where the Bars step ends so later steps look normal. */
export const BARS_DEFAULTS: Partial<HudSettings> = {
  barSides: DEFAULTS.barSides,
  barDepth: DEFAULTS.barDepth,
  barSpan: DEFAULTS.barSpan,
  barResponse: DEFAULTS.barResponse,
  barPeaks: DEFAULTS.barPeaks,
  barsOpacity: DEFAULTS.barsOpacity,
};

/** The app's own lyrics settings (fresh install): where the Lyrics step ends. */
export const LYRICS_DEFAULTS: Partial<HudSettings> = {
  lyricsVisible: true,
  lyricsRegion: DEFAULTS.lyricsRegion,
  hudOpacity: DEFAULTS.hudOpacity,
  hudFontScale: DEFAULTS.hudFontScale,
  hudFont: DEFAULTS.hudFont,
  hudHollow: DEFAULTS.hudHollow,
  lyricMaterial: DEFAULTS.lyricMaterial,
  lyricGlassStrength: DEFAULTS.lyricGlassStrength,
};

/** Applied at the start of every step first: a known, readable picture whatever the user had (bars: Raw spectrum, the app defaults). */
export const DEMO_BASE: Partial<HudSettings> = {
  ...LYRICS_DEFAULTS,
  ...BARS_DEFAULTS,
  visual: "off",
  visualOpacity: 0.6,
  effect: "off",
  effectOpacity: 0.8,
  effectIntensity: 2,
  autoGain: true,
  sensitivity: 1,
  colors: allMatch("palette-2"),
};

/** Before the Bars step the picture is brightened so the recolouring is easy to see; later steps use the app defaults. */
const BRIGHT: Partial<HudSettings> = { barsOpacity: 0.8, hudOpacity: 0.9 };

/** Slider fraction of a value, for the pointer to land on the thumb. */
const frac = (v: number, [lo, hi]: readonly [number, number]): number => (v - lo) / (hi - lo);

const BARS = '[data-tour="bars"]';
const LYRICS = '[data-tour="lyrics"]';

const barsScript = (): ScriptAction[] => {
  const edge = (text: string, side: "bottom" | "top" | "left" | "right", mode: "click" | "set"): ScriptAction => ({
    within: BARS, text, mode, settle: mode === "click", patch: () => ({ barSides: [side] }), dwellMs: 1500,
  });
  const slider = (label: string, key: "barDepth" | "barSpan", v: number): ScriptAction => ({
    within: BARS, label, mode: "set", at: frac(v, RANGES[key]), patch: () => ({ [key]: v }), dwellMs: 1100,
  });
  return [
    edge("Bottom", "bottom", "set"), // already selected: a click would switch it off
    edge("Top", "top", "click"),
    edge("Left", "left", "click"),
    edge("Right", "right", "click"),
    { within: BARS, label: "Bar response", mode: "set", patch: () => ({ barResponse: "wave" }), dwellMs: 1200 },
    slider("Bar depth", "barDepth", 0.5),
    slider("Bar depth", "barDepth", 0.1),
    slider("Bar span", "barSpan", 0.4),
    slider("Bar span", "barSpan", 1),
  ];
};

const lyricsScript = (): ScriptAction[] => {
  const grid = (text: string, region: HudSettings["lyricsRegion"]): ScriptAction => ({
    within: LYRICS, text, settle: true, patch: () => ({ lyricsRegion: region }), dwellMs: 1500,
  });
  const font = (v: number): ScriptAction => ({
    within: LYRICS, label: "Font size", mode: "set", at: frac(v, RANGES.hudFontScale), patch: () => ({ hudFontScale: v }), dwellMs: 1200,
  });
  const material = (m: HudSettings["lyricMaterial"], dwellMs: number): ScriptAction => ({
    within: LYRICS, label: "Lyric material", mode: "set", patch: () => ({ lyricMaterial: m }), dwellMs,
  });
  return [
    grid("4", { grid: "2x2", cells: [0, 1] }), // the top row
    grid("9", { grid: "3x3", cells: [6, 7, 8] }), // the bottom row
    grid("Full", { grid: "full", cells: [0] }),
    font(0.9),
    font(DEFAULTS.hudFontScale),
    material("clear", 1800),
    material("liquid", 1800),
    // Experimental: where the native glass is unavailable the HUD itself shows Liquid glass instead (nothing to handle here).
    material("native-glass", 1800),
    material("solid", 500),
    { within: LYRICS, label: "Hollow text", mode: "set", patch: () => ({ hudHollow: true }), dwellMs: 2000 },
  ];
};

const globalColour = (global: ColorSource) => (cur: HudSettings): Partial<HudSettings> => ({ colors: { ...cur.colors, global } });

export interface VisualChoice {
  label: string;
  visual: HudSettings["visual"];
  /** How long it stays on screen, ms. Never below MIN_VISUAL_MS: no full-screen change faster than ~0.7 Hz (photosensitivity). */
  holdMs: number;
  /** Opacity it is shown at. */
  opacity: number;
}

/** The tour's usual visualization opacity (as DEMO_BASE). */
const TOUR_VISUAL_OPACITY = 0.6;
/** Nebula is bright and busy at full strength; the tour shows it faint, the way it reads best behind lyrics. */
export const TOUR_NEBULA_OPACITY = 0.18;

export const MIN_VISUAL_MS = 1500;

/**
 * The visualization order: Aurora (held), a quick pass through the Pulse rings and Plasma dome shader plugins (only
 * those installed), Star trail, and last Nebula, faint (TOUR_NEBULA_OPACITY).
 */
export function pickVisuals(plugins: readonly PluginChoice[]): VisualChoice[] {
  const out: VisualChoice[] = [{ label: "Aurora", visual: "aurora", holdMs: 7000, opacity: TOUR_VISUAL_OPACITY }];
  for (const id of ["pulse-rings", "plasma-dome"]) {
    const p = plugins.find((x) => x.id === id);
    if (p) out.push({ label: p.name, visual: `plugin:${p.id}`, holdMs: 3000, opacity: TOUR_VISUAL_OPACITY });
  }
  out.push({ label: "Star trail", visual: "warp", holdMs: 6000, opacity: TOUR_VISUAL_OPACITY });
  out.push({ label: "Nebula", visual: "nebula", holdMs: 7000, opacity: TOUR_NEBULA_OPACITY });
  return out;
}

export function buildSteps(plugins: readonly PluginChoice[]): TourStep[] {
  const visuals = pickVisuals(plugins);
  const steps: Record<StepId, TourStep> = {
    welcome: {
      id: "welcome",
      title: "Welcome to SeethruHUD",
      body: "A short guided demo. A built-in song plays so everything reacts (or pick My music below to use your own), and nothing here is permanent: when it ends your own settings come back exactly as they were. Press Next whenever you are ready; you can click around in between.",
      target: null,
      scene: BRIGHT,
      script: [],
    },
    colours: {
      id: "colours",
      title: "Colours for the bars and the lyrics",
      body: "Bars and lyrics share these colours. Watch the pointer try Palette 2, the song's album art, Palette 3 and Palette 4, and see both recolour live. Click a chip yourself too, then press Next.",
      target: '[data-tour="colours"]',
      scene: BRIGHT,
      script: [
        { within: '[data-tour="colours"]', text: "All", dwellMs: 300 },
        { within: '[data-tour="colours"]', text: "Palette 2", patch: globalColour("palette-2"), dwellMs: 2600 },
        { within: '[data-tour="colours"]', text: "Album art", patch: globalColour("album"), dwellMs: 2800 },
        { within: '[data-tour="colours"]', text: "Palette 3", patch: globalColour("palette-3"), dwellMs: 2600 },
        { within: '[data-tour="colours"]', text: "Palette 4", patch: globalColour("palette-4"), dwellMs: 2600 },
      ],
    },
    bars: {
      id: "bars",
      title: "Bars",
      body: "Spectrum bars along the screen edges. Watch the pointer show Bottom, Top, Left and Right, then switch the response to Wave and change Depth and Span. When it finishes, the bars go back to the app defaults. Try the controls yourself, then press Next.",
      target: '[data-tour="bars"]',
      scene: { barSides: ["bottom"], barResponse: "spectrum", barsOpacity: 0.8 },
      script: barsScript(),
      once: true,
      endScene: BARS_DEFAULTS,
    },
    lyrics: {
      id: "lyrics",
      title: "Lyrics",
      body: "Where the lyrics appear: the top row of the 4-view grid, the bottom row of the 9-view grid, then the full screen. Then the font size, and the material: Clear glass, Liquid glass, the experimental native Liquid glass (macOS 26 only; elsewhere it shows Liquid glass) and Hollow text. Afterwards the lyrics go back to the app defaults.",
      target: '[data-tour="lyrics"]',
      scene: {},
      script: lyricsScript(),
      once: true,
      endScene: LYRICS_DEFAULTS,
    },
    effects: {
      id: "effects",
      title: "Effects",
      body: "Particles drift over everything: fireflies, snow, rain. The pointer flips between them; pick one yourself if you like, then press Next.",
      target: '[data-tour="effects"]',
      scene: { effect: "fireflies", effectLast: "fireflies" },
      script: [
        { within: '[data-tour="effects"]', text: "Fireflies", patch: () => ({ effect: "fireflies" }), dwellMs: 2800 },
        { within: '[data-tour="effects"]', text: "Snow", patch: () => ({ effect: "snow" }), dwellMs: 2800 },
        { within: '[data-tour="effects"]', text: "Rain", patch: () => ({ effect: "rain" }), dwellMs: 2800 },
      ],
    },
    visuals: {
      id: "visuals",
      title: "Visualizations",
      body: `A full-screen visual behind the lyrics, reacting to the music. The pointer shows ${visuals.map((v) => v.label).join(", ")}: the shader plugins pass quickly, and it ends on a faint Nebula (it reads best at low opacity). There are more, and you can add your own shader plugins. Press Next when you have seen enough.`,
      target: '[data-tour="visual"]',
      scene: { visual: "aurora", visualLast: "aurora" },
      script: visuals.map((v) => ({
        within: '[data-tour="visual"]',
        text: v.label,
        patch: () => ({ visual: v.visual, visualOpacity: v.opacity }),
        dwellMs: v.holdMs,
      })),
      once: true,
      endScene: { visual: "nebula", visualLast: "nebula", visualOpacity: TOUR_NEBULA_OPACITY },
    },
    saver: {
      id: "saver",
      title: "Screensaver",
      body: "Your turn: switch Screensaver on (the highlighted switch). When you have seen it, click anywhere on the screen to come back here.",
      target: '[data-tour="saver-toggle"]',
      scene: { visual: "warp", visualLast: "warp", effect: "fireflies", effectLast: "fireflies" },
      script: [],
    },
    finish: {
      id: "finish",
      title: "That is the tour",
      body: "Press Done to put your settings back exactly as they were. You can run this demo again any time from the Start demo button at the top of this window.",
      target: null,
      scene: {},
      script: [],
    },
  };
  return STEP_IDS.map((id) => steps[id]);
}
