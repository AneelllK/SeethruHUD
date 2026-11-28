import { featureFlip } from "../../settings/featureFlip";
import { EFFECTS } from "../../settings/featureTypes";
import { RANGES, type HudSettings } from "../../settings/hudSettings";
import { reactivityLabel } from "../../audio/reactivity";
import { pct, Row, Segmented, Slider } from "../Controls";
import { ToggleSection } from "./ToggleSection";

interface Props {
  settings: HudSettings;
  update(patch: Partial<HudSettings>): void;
  disabled: boolean;
}

export function EffectsSection({ settings, update, disabled }: Props) {
  const shown = settings.effect === "off" ? settings.effectLast : settings.effect;
  return (
    <ToggleSection title="Effects" tour="effects" on={settings.effect !== "off"} disabled={disabled} onToggle={(v) => update(featureFlip(settings, "effects", v).patch)}>
      <Row label="Effect">
        <Segmented label="Effect" options={EFFECTS} value={shown} onChange={(v) => update({ effect: v })} />
      </Row>
      <Row label="Opacity" value={pct(settings.effectOpacity)}>
        <Slider label="Effect opacity" min={RANGES.effectOpacity[0]} max={RANGES.effectOpacity[1]} step={0.01} value={settings.effectOpacity} onChange={(v) => update({ effectOpacity: v })} />
      </Row>
      <Row label="Intensity" value={`${settings.effectIntensity.toFixed(2)}×`}>
        <Slider label="Effect intensity" min={RANGES.effectIntensity[0]} max={RANGES.effectIntensity[1]} step={0.05} value={settings.effectIntensity} onChange={(v) => update({ effectIntensity: v })} />
      </Row>
      <Row label="Reactivity" value={reactivityLabel(settings.effectsReactivity)}>
        <Slider label="Effect reactivity" min={RANGES.effectsReactivity[0]} max={RANGES.effectsReactivity[1]} step={0.05} value={settings.effectsReactivity} onChange={(v) => update({ effectsReactivity: v })} />
      </Row>
    </ToggleSection>
  );
}
