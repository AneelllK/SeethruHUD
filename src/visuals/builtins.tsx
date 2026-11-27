import { lazy } from "react";
import { registerVisual, type VisualProps } from "./registry";

/**
 * Adapters from the common `VisualProps` to the built-in layers' own props. Each layer is loaded lazily, so
 * the settings window (which only reads the descriptors) never downloads them and the HUD only fetches the
 * visual / effect that is actually on.
 */
const Nebula = lazy(async () => {
  const { AmbientLayer } = await import("../hud/AmbientLayer");
  return { default: ({ opacity, theme, bus, settings }: VisualProps) => <AmbientLayer opacity={opacity} edgeFocus={settings.nebulaEdgeFocus} theme={theme} bus={bus} /> };
});

const Warp = lazy(async () => {
  const { WarpLayer } = await import("../hud/WarpLayer");
  return { default: ({ opacity, theme, bus }: VisualProps) => <WarpLayer opacity={opacity} theme={theme} bus={bus} /> };
});

const Aurora = lazy(async () => {
  const { AuroraLayer } = await import("../hud/AuroraLayer");
  return { default: ({ opacity, theme, bus }: VisualProps) => <AuroraLayer opacity={opacity} theme={theme} bus={bus} /> };
});

type WeatherEffectId = "snow" | "rain" | "fireflies";

/** One component for every weather effect, so switching effect keeps the layer mounted and it cross-fades. */
const Weather = lazy(async () => {
  const { WeatherLayer } = await import("../hud/WeatherLayer");
  return {
    default: ({ opacity, theme, bus, settings, params }: VisualProps) => {
      // `intensity` is spread rather than written as an attribute so this compiles before and after
      // WeatherLayer declares the prop (extra properties in a spread are not an error).
      const extra: { intensity?: number } = { intensity: settings.effectIntensity };
      return <WeatherLayer effect={params?.effect as WeatherEffectId} opacity={opacity} theme={theme} bus={bus} {...extra} />;
    },
  };
});

registerVisual({
  id: "nebula",
  label: "Nebula",
  kind: "visual",
  component: Nebula,
  options: [{ kind: "slider", key: "nebulaEdgeFocus", label: "Edge focus", min: 0, max: 1, step: 0.01 }],
});
registerVisual({ id: "warp", label: "Star trail", kind: "visual", component: Warp });
registerVisual({ id: "aurora", label: "Aurora", kind: "visual", component: Aurora });

for (const [id, label] of [["snow", "Snow"], ["rain", "Rain"], ["fireflies", "Fireflies"]] as const) {
  registerVisual({ id, label, kind: "effect", component: Weather, params: { effect: id } });
}
