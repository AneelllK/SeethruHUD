import { featureFlip } from "../../settings/featureFlip";
import { BAR_RESPONSES, BAR_SIDES, MAX_BAR_SIDES } from "../../settings/featureTypes";
import { RANGES, toggleBarSide, type HudSettings } from "../../settings/hudSettings";
import { pct, Row, Slider, Toggle } from "../Controls";
import { selectCls, ToggleSection } from "./ToggleSection";

interface Props {
  settings: HudSettings;
  update(patch: Partial<HudSettings>): void;
  disabled: boolean;
}

const cap = (s: string): string => s[0]!.toUpperCase() + s.slice(1);

export function BarsSection({ settings, update, disabled }: Props) {
  return (
    <ToggleSection title="Bars" tour="bars" on={settings.barSides.length > 0} disabled={disabled} onToggle={(v) => update(featureFlip(settings, "bars", v).patch)}>
      <Row label="Sides">
        <div role="group" aria-label="Bar sides" className="flex flex-wrap gap-1.5">
          {BAR_SIDES.map((side) => {
            const on = settings.barSides.includes(side);
            return (
              <button
                key={side}
                type="button"
                aria-pressed={on}
                onClick={() => update({ barSides: toggleBarSide(settings.barSides, side) })}
                className={`h-6 cursor-pointer rounded-full border px-2.5 text-xs transition-colors ${
                  on ? "border-cyan-400/70 bg-cyan-400/20 text-cyan-200" : "border-white/10 bg-white/5 text-slate-400 hover:bg-white/10"
                }`}
              >
                {cap(side)}
              </button>
            );
          })}
        </div>
        <span className="text-[11px] text-slate-500">up to {MAX_BAR_SIDES}</span>
      </Row>
      <Row label="Depth" value={pct(settings.barDepth)}>
        <Slider label="Bar depth" min={RANGES.barDepth[0]} max={RANGES.barDepth[1]} step={0.01} value={settings.barDepth} onChange={(v) => update({ barDepth: v })} />
      </Row>
      <Row label="Span" value={pct(settings.barSpan)}>
        <Slider label="Bar span" min={RANGES.barSpan[0]} max={RANGES.barSpan[1]} step={0.01} value={settings.barSpan} onChange={(v) => update({ barSpan: v })} />
      </Row>
      <Row label="Response">
        <select aria-label="Bar response" value={settings.barResponse} onChange={(e) => update({ barResponse: e.target.value as HudSettings["barResponse"] })} className={selectCls}>
          {BAR_RESPONSES.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
        <Toggle label="Peak caps" checked={settings.barPeaks} onChange={(v) => update({ barPeaks: v })} />
      </Row>
      <Row label="Opacity" value={pct(settings.barsOpacity)}>
        <Slider label="Bars opacity" min={RANGES.barsOpacity[0]} max={RANGES.barsOpacity[1]} step={0.01} value={settings.barsOpacity} onChange={(v) => update({ barsOpacity: v })} />
      </Row>
    </ToggleSection>
  );
}
