import { LYRICS_GRIDS, cellSpan, gridSize, type LyricsGrid } from "../../hud/region";
import { HUD_FONTS, RANGES, type HudSettings } from "../../settings/hudSettings";
import { LYRIC_MATERIALS, LYRICS_LOOKUPS, TITLE_CORNERS, leadLabel } from "../../settings/featureTypes";
import { pct, Row, Segmented, Slider, Toggle } from "../Controls";
import { selectCls, ToggleSection } from "./ToggleSection";

const GRID_LABEL: Record<LyricsGrid, string> = { full: "Full", "2x2": "4", "3x3": "9" };
const GRIDS = LYRICS_GRIDS.map((id) => ({ id, label: GRID_LABEL[id] }));

interface Props {
  settings: HudSettings;
  update(patch: Partial<HudSettings>): void;
  disabled: boolean;
}

export function LyricsSection({ settings, update, disabled }: Props) {
  const fontCss = HUD_FONTS.find((f) => f.id === settings.hudFont)?.stack;
  return (
    <ToggleSection title="Lyrics" tour="lyrics" on={settings.lyricsVisible} disabled={disabled} onToggle={(v) => update({ lyricsVisible: v })}>
      <Row label="Region">
        <Segmented
          label="Lyrics region"
          options={GRIDS}
          value={settings.lyricsRegion.grid}
          onChange={(grid) => update({ lyricsRegion: { grid, cells: [grid === "3x3" ? 4 : 0] } })}
        />
        {settings.lyricsRegion.grid !== "full" && <RegionPicker settings={settings} update={update} />}
      </Row>
      <Row label="Opacity" value={pct(settings.hudOpacity)}>
        <Slider label="Lyrics opacity" min={RANGES.hudOpacity[0]} max={RANGES.hudOpacity[1]} step={0.01} value={settings.hudOpacity} onChange={(v) => update({ hudOpacity: v })} />
      </Row>
      <Row label="Font size" value={pct(settings.hudFontScale)}>
        <Slider label="Font size" min={RANGES.hudFontScale[0]} max={RANGES.hudFontScale[1]} step={0.01} value={settings.hudFontScale} onChange={(v) => update({ hudFontScale: v })} />
      </Row>
      <Row label="Font">
        <select aria-label="Font" value={settings.hudFont} onChange={(e) => update({ hudFont: e.target.value })} style={{ fontFamily: fontCss }} className={selectCls}>
          {HUD_FONTS.map((f) => (
            <option key={f.id} value={f.id} style={{ fontFamily: f.stack }}>
              {f.label}
            </option>
          ))}
        </select>
        <Toggle label={settings.lyricMaterial === "solid" ? "Hollow text" : "Hollow text (solid only)"} checked={settings.hudHollow} onChange={(v) => update({ hudHollow: v })} />
      </Row>
      <Row label="Material">
        <select aria-label="Lyric material" value={settings.lyricMaterial} onChange={(e) => update({ lyricMaterial: e.target.value as HudSettings["lyricMaterial"] })} className={selectCls}>
          {LYRIC_MATERIALS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </Row>
      {settings.lyricMaterial !== "solid" && (
        <Row label="Glass strength" value={pct(settings.lyricGlassStrength)}>
          <Slider label="Glass strength" min={RANGES.lyricGlassStrength[0]} max={RANGES.lyricGlassStrength[1]} step={0.01} value={settings.lyricGlassStrength} onChange={(v) => update({ lyricGlassStrength: v })} />
        </Row>
      )}
      <Row label="Song title">
        <select aria-label="Song title corner" value={settings.titlePosition} onChange={(e) => update({ titlePosition: e.target.value as HudSettings["titlePosition"] })} className={selectCls}>
          {TITLE_CORNERS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Lyrics early by" value={leadLabel(settings.lyricsLeadSec)}>
        <Slider label="Lyrics timing" min={RANGES.lyricsLeadSec[0]} max={RANGES.lyricsLeadSec[1]} step={0.05} value={settings.lyricsLeadSec} onChange={(v) => update({ lyricsLeadSec: v })} />
      </Row>
      <Row label="Find lyrics for">
        <select aria-label="Find lyrics online for" value={settings.lyricsLookup} onChange={(e) => update({ lyricsLookup: e.target.value as HudSettings["lyricsLookup"] })} className={selectCls}>
          {LYRICS_LOOKUPS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </Row>
    </ToggleSection>
  );
}

function RegionPicker({ settings, update }: Pick<Props, "settings" | "update">) {
  const { grid, cells } = settings.lyricsRegion;
  const n = gridSize(grid);
  const span = cellSpan(settings.lyricsRegion);
  const toggle = (i: number): void => {
    const next = cells.includes(i) ? cells.filter((c) => c !== i) : [...cells, i].sort((a, b) => a - b);
    if (next.length) update({ lyricsRegion: { grid, cells: next } });
  };
  return (
    <div className="relative" style={{ width: n === 2 ? "4.5rem" : "6.75rem" }}>
      <div role="group" aria-label="Lyrics region cells" className="grid gap-1" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
        {Array.from({ length: n * n }, (_, i) => (
          <button
            key={i}
            type="button"
            title={`Cell ${i + 1}`}
            aria-label={`Cell ${i + 1}`}
            aria-pressed={cells.includes(i)}
            onClick={() => toggle(i)}
            className={`h-5 cursor-pointer rounded-sm border transition-colors ${
              cells.includes(i) ? "border-cyan-400/70 bg-cyan-400/30" : "border-white/10 bg-white/5 hover:bg-white/10"
            }`}
          />
        ))}
      </div>
      {/* Outline of the resulting lyric box (bounding box of the selection). */}
      <div
        aria-hidden
        data-testid="region-box"
        className="pointer-events-none absolute rounded-[3px] border border-dashed border-cyan-300/60"
        style={{
          left: `calc(${span.c0} * (100% + 0.25rem) / ${n} - 2px)`,
          top: `calc(${span.r0} * 1.5rem - 2px)`,
          width: `calc(${(span.c1 - span.c0 + 1) / n} * (100% + 0.25rem) - 0.25rem + 4px)`,
          height: `calc(${span.r1 - span.r0 + 1} * 1.5rem - 0.25rem + 4px)`,
        }}
      />
    </div>
  );
}
