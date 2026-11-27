import type { Theme } from "../visualizer/themes";
import type { FrameBus } from "./usePulseDriver";
import { WeatherLayer } from "./WeatherLayer";

/**
 * Aurora as a full visualization: four overlapping curtain ribbons across the whole
 * sky, coloured from the selected colour theme (same swatch + gas colours as the
 * nebula and the bars), audio-reactive with slow, eased brightness changes.
 * Stacks like the other visualizations (below the bars), not as an effect overlay.
 */
export function AuroraLayer({ opacity, theme, bus }: { opacity: number; theme: Theme; bus: FrameBus }) {
  return <WeatherLayer effect="aurora" layer="visual" opacity={opacity} theme={theme} bus={bus} />;
}
