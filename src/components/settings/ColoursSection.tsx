import { useState } from "react";
import { paletteGradientCss, type PaletteColor } from "../../hud/bars/palettes";
import { COLOR_SOURCES, COLOR_TARGETS, effectiveSource, isAlbumSource, isThemeSource, type ColorSource, type ColorTarget } from "../../settings/colors";
import { loadSettings, type HudSettings } from "../../settings/hudSettings";
import { getTheme } from "../../visualizer/themes";
import { Row, Segmented } from "../Controls";
import { Dimmable } from "./ToggleSection";

interface Props {
  settings: HudSettings;
  update(patch: Partial<HudSettings>): void;
  disabled: boolean;
}

type Scope = "all" | ColorTarget;
type Choice = ColorSource | "match" | "classic";

const SCOPES: readonly { id: Scope; label: string }[] = [
  { id: "all", label: "All" },
  { id: "visual", label: "Visualization" },
  { id: "effects", label: "Effects" },
  { id: "bars", label: "Bars" },
  { id: "lyrics", label: "Lyrics" },
];
const TARGET_LABEL: Record<ColorTarget, string> = { visual: "Visualization", effects: "Effects", bars: "Bars", lyrics: "Lyrics" };

/** Stand-in for album sources: the colours depend on the song, which this window has no artwork for. */
const ALBUM_CSS = "linear-gradient(90deg, #475569, #94a3b8, #475569)";
const CLASSIC_CSS = "linear-gradient(90deg, #ffffff, #22d3ee, #ec4899, #fbbf24)";

/** Gradient for a source (the settings window cannot know the album colours). */
function sourceCss(s: ColorSource | "classic"): string {
  if (s === "classic") return CLASSIC_CSS;
  if (isThemeSource(s)) {
    const [a, b] = getTheme(s).swatch;
    return `linear-gradient(90deg, ${a}, ${b})`;
  }
  return isAlbumSource(s) ? ALBUM_CSS : paletteGradientCss(s as PaletteColor);
}

const labelOf = (v: Choice): string => (v === "match" ? "match" : v === "classic" ? "Classic" : (COLOR_SOURCES.find((s) => s.id === v)?.label ?? v));

/**
 * One place for every colour: a global source plus an optional override per target (visualization, effects,
 * bars, lyrics). "Apply to: All" edits the global source; picking a target edits that target ("Match global"
 * makes it follow the global one again). Sits in its own card, no on/off switch.
 */
export function ColoursSection({ settings, update, disabled }: Props) {
  const [scope, setScope] = useState<Scope>("all");
  const { colors } = settings;
  const value: Choice = scope === "all" ? colors.global : colors[scope];
  const shown = scope === "all" ? colors.global : effectiveSource(colors, scope);

  // Merge onto the freshly stored colours, never a possibly stale copy.
  const pick = (v: Choice): void => {
    const fresh = loadSettings().colors;
    update({ colors: { ...fresh, [scope === "all" ? "global" : scope]: v } as HudSettings["colors"] });
  };

  const chips: { id: Choice; label: string; css: string }[] = [
    ...(scope === "all" ? [] : [{ id: "match" as const, label: "Match global", css: sourceCss(colors.global) }]),
    ...(scope === "lyrics" ? [{ id: "classic" as const, label: "Classic", css: CLASSIC_CSS }] : []),
    ...COLOR_SOURCES.map((s) => ({ id: s.id as Choice, label: s.label, css: sourceCss(s.id) })),
  ];
  const summary = COLOR_TARGETS.map((t) => `${TARGET_LABEL[t]}: ${labelOf(colors[t])}`).join(" · ");

  return (
    <section data-tour="colours" className="mb-3 break-inside-avoid rounded-xl border border-white/8 bg-white/[0.03]">
      <h2 className="border-b border-white/5 px-3 py-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">Colours</h2>
      <Dimmable disabled={disabled}>
        <Row label="Apply to">
          <Segmented<Scope> label="Apply colours to" options={SCOPES} value={scope} onChange={setScope} />
        </Row>
        <Row label="Colours">
          <div role="group" aria-label="Colours" className="flex flex-wrap gap-1.5">
            {chips.map((c) => (
              <button
                key={c.id}
                type="button"
                title={c.label}
                aria-label={c.label}
                aria-pressed={value === c.id}
                onClick={() => pick(c.id)}
                className={`flex h-6 cursor-pointer items-center gap-1 rounded-full border px-1.5 text-[11px] transition-colors ${
                  value === c.id ? "border-cyan-400/70 bg-white/10 text-slate-100" : "border-white/10 bg-white/5 text-slate-400 hover:bg-white/10"
                }`}
              >
                <span className="h-3 w-3 rounded-full" style={{ background: c.css }} />
                {c.label}
              </button>
            ))}
          </div>
        </Row>
        <Row label="Preview">
          <span aria-hidden className="h-3.5 w-16 shrink-0 rounded-full border border-white/10" style={{ background: sourceCss(shown) }} />
          {shown !== "classic" && isAlbumSource(shown) && <span className="text-[11px] text-slate-500">from the playing song</span>}
        </Row>
        <p className="m-0 text-[11px] text-slate-500">{summary}</p>
      </Dimmable>
    </section>
  );
}
