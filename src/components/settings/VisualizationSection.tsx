import { featureFlip } from "../../settings/featureFlip";
import { PLUGIN_VISUAL_PREFIX, VISUALS, type Visual } from "../../settings/featureTypes";
import { inTauri } from "../../lib/tauri";
import { useEffect, useState } from "react";
import { findPlugin, openPluginsFolder, pluginsFolderPath, reloadShaderPlugins, useShaderPlugins, type ShaderPluginsState } from "../../lib/shaderPlugins";
import { RANGES, type HudSettings } from "../../settings/hudSettings";
import { getVisual } from "../../visuals";
import { reactivityLabel } from "../../audio/reactivity";
import { pct, Row, Segmented, Slider, Toggle } from "../Controls";
import { OptionSliders, PluginParamSliders } from "./OptionSliders";
import { ToggleSection } from "./ToggleSection";

interface Props {
  settings: HudSettings;
  update(patch: Partial<HudSettings>): void;
  disabled: boolean;
}

const pillCls = "h-6 cursor-pointer rounded-full border border-white/10 bg-white/5 px-2.5 text-xs text-slate-400 transition-colors hover:bg-white/10";

/** Plugins folder / reload buttons, and every plugin that is invalid or failed to compile, with the reason. */
function PluginsRow({ plugins }: { plugins: ShaderPluginsState }) {
  const problems = plugins.plugins.flatMap((p) => {
    if (p.error) return [{ id: p.id, text: `${p.name} \u2014 ${p.error}` }];
    if (Object.prototype.hasOwnProperty.call(plugins.compileErrors, p.id)) return [{ id: p.id, text: `${p.name} \u2014 failed to compile` }];
    return [];
  });
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    void pluginsFolderPath().then(setPath);
  }, []);
  return (
    <Row label="Plugins">
      <button type="button" className={pillCls} onClick={() => void openPluginsFolder()}>
        Open folder
      </button>
      <button type="button" className={pillCls} onClick={reloadShaderPlugins}>
        Reload
      </button>
      {path && (
        <p className="w-full text-[11px] leading-snug text-slate-500">
          Put each plugin in its own folder in <span className="select-text break-all font-mono text-slate-400">{path}</span>. New or changed plugins load within a few seconds; Reload forces it.
        </p>
      )}
      {problems.length > 0 && (
        <ul className="w-full text-[11px] text-rose-300/80">
          {problems.map((p) => (
            <li key={p.id}>{p.text}</li>
          ))}
        </ul>
      )}
    </Row>
  );
}

export function VisualizationSection({ settings, update, disabled }: Props) {
  const [sLo, sHi] = RANGES.sensitivity;
  const shownVisual = settings.visual === "off" ? settings.visualLast : settings.visual;
  const plugins = useShaderPlugins();
  const visualOptions: { id: Exclude<Visual, "off">; label: string }[] = [
    ...VISUALS,
    ...plugins.plugins.filter((p) => !p.error).map((p) => ({ id: `${PLUGIN_VISUAL_PREFIX}${p.id}` as const, label: p.name })),
  ];
  const shownPlugin = findPlugin(plugins, shownVisual);
  return (
    <ToggleSection
      title="Visualization" tour="visual"
      on={settings.visual !== "off"}
      disabled={disabled}
      onToggle={(v) => update(featureFlip(settings, "nebula", v).patch)}
      shared={
        <>
          <Row label="Sensitivity" value={`${settings.sensitivity.toFixed(2)}×`}>
            {/* Log scale: equal slider distance is an equal ratio. */}
            <Slider label="Sensitivity" min={Math.log2(sLo)} max={Math.log2(sHi)} step={0.05} value={Math.log2(settings.sensitivity)} onChange={(v) => update({ sensitivity: 2 ** v })} />
          </Row>
          <Row label="Auto-gain">
            <Toggle label="Normalise quiet input" checked={settings.autoGain} onChange={(v) => update({ autoGain: v })} />
          </Row>
        </>
      }
    >
      <Row label="Visual">
        <Segmented label="Visualization" options={visualOptions} value={shownVisual} onChange={(v) => update({ visual: v })} />
      </Row>
      {inTauri && <PluginsRow plugins={plugins} />}
      <Row label="Opacity" value={pct(settings.visualOpacity)}>
        <Slider label="Visualization opacity" min={RANGES.visualOpacity[0]} max={RANGES.visualOpacity[1]} step={0.01} value={settings.visualOpacity} onChange={(v) => update({ visualOpacity: v })} />
      </Row>
      <Row label="Reactivity" value={reactivityLabel(settings.visualReactivity)}>
        <Slider label="Visualization reactivity" min={RANGES.visualReactivity[0]} max={RANGES.visualReactivity[1]} step={0.05} value={settings.visualReactivity} onChange={(v) => update({ visualReactivity: v })} />
      </Row>
      <OptionSliders options={getVisual("visual", shownVisual)?.options} settings={settings} update={update} />
      <PluginParamSliders plugin={shownPlugin} settings={settings} update={update} />
    </ToggleSection>
  );
}
