import { loadSettings, readPluginParam, withPluginParam, type HudSettings } from "../../settings/hudSettings";
import type { ShaderPlugin } from "../../visuals/pluginShader";
import type { VisualOption } from "../../visuals";
import { pct, Row, Slider } from "../Controls";

/** Renders a visual module's own sub-options (its settings schema) as slider rows. */
export function OptionSliders({ options, settings, update }: { options: readonly VisualOption[] | undefined; settings: HudSettings; update(patch: Partial<HudSettings>): void }) {
  if (!options?.length) return null;
  return (
    <>
      {options.map((o) => {
        const v = settings[o.key];
        return (
          <Row key={o.key} label={o.label} value={o.format === "times" ? `${v.toFixed(2)}×` : pct(v)}>
            <Slider label={o.label} min={o.min} max={o.max} step={o.step} value={v} onChange={(n) => update({ [o.key]: n })} />
          </Row>
        );
      })}
    </>
  );
}

/** Digits for a param readout: enough to show one step. */
const digitsFor = (step: number): number => (step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step) - 1e-9)));

/** A shader plugin's manifest params as slider rows, writing into `pluginParams[plugin.id]`. */
export function PluginParamSliders({ plugin, settings, update }: { plugin: ShaderPlugin | null; settings: HudSettings; update(patch: Partial<HudSettings>): void }) {
  if (!plugin?.params.length) return null;
  return (
    <>
      {plugin.params.map((p) => {
        const v = readPluginParam(settings.pluginParams, plugin.id, p);
        return (
          <Row key={p.id} label={p.label} value={v.toFixed(digitsFor(p.step))}>
            <Slider
              label={p.label}
              min={p.min}
              max={p.max}
              step={p.step}
              value={v}
              // Built on the freshly stored map so edits from another window are not overwritten.
              onChange={(n) => update({ pluginParams: withPluginParam(loadSettings().pluginParams, plugin.id, p.id, n) })}
            />
          </Row>
        );
      })}
    </>
  );
}
