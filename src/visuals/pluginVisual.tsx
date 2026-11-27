import { lazy } from "react";
import { PLUGIN_VISUAL_PREFIX } from "../settings/featureTypes";
import type { ShaderPlugin } from "./pluginShader";
import { getVisual, registerVisual, unregisterVisual, type VisualModule } from "./registry";

/**
 * One lazily loaded component for every shader plugin (src/hud/ShaderPluginLayer.tsx), so the settings window
 * never downloads the renderer, and switching between plugins keeps the layer mounted (it recompiles in place).
 */
export const ShaderPluginVisual = lazy(async () => {
  const { ShaderPluginLayer } = await import("../hud/ShaderPluginLayer");
  return { default: ShaderPluginLayer };
});

/** The registry descriptor of a valid plugin: id `plugin:<id>`, the plugin itself as `params.plugin`. */
export function pluginModule(plugin: ShaderPlugin): VisualModule {
  return { id: `${PLUGIN_VISUAL_PREFIX}${plugin.id}`, label: plugin.name, kind: "visual", component: ShaderPluginVisual, params: { plugin } };
}

/** Plugin ids this window has registered, with the plugin data they were registered with. */
const registered = new Map<string, ShaderPlugin>();

const samePlugin = (a: ShaderPlugin, b: ShaderPlugin): boolean =>
  a.hash === b.hash && a.name === b.name && a.resolutionScale === b.resolutionScale;

/**
 * Makes the registry hold exactly the valid plugins of `plugins`: registers new / changed ones, unregisters
 * removed or now-invalid ones. Unchanged plugins are left alone (no registry version bump, no re-render).
 */
export function syncPluginModules(plugins: readonly ShaderPlugin[]): void {
  const valid = new Map(plugins.filter((p) => !p.error).map((p) => [p.id, p] as const));
  for (const id of [...registered.keys()]) {
    if (!valid.has(id)) {
      registered.delete(id);
      unregisterVisual("visual", `${PLUGIN_VISUAL_PREFIX}${id}`);
    }
  }
  for (const p of valid.values()) {
    const prev = registered.get(p.id);
    if (prev && samePlugin(prev, p) && getVisual("visual", `${PLUGIN_VISUAL_PREFIX}${p.id}`)) continue;
    registered.set(p.id, p);
    registerVisual(pluginModule(p));
  }
}
