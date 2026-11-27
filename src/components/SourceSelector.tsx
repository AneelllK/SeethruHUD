import type { InputDevice } from "../audio/AudioEngine";
import { SYNTH_ID, SYSTEM_ID } from "../hooks/useAudioEngine";

interface Props {
  devices: InputDevice[];
  selected: string;
  monitor: boolean;
  systemSupported?: boolean;
  onSelect(id: string): void;
  onMonitor(on: boolean): void;
}

export function SourceSelector({ devices, selected, monitor, systemSupported, onSelect, onMonitor }: Props) {
  const synthetic = selected === SYNTH_ID;
  const loopbacks = devices.filter((d) => d.isLoopback);
  const microphones = devices.filter((d) => !d.isLoopback);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label="Audio input"
        id="audio-source"
        value={selected}
        onChange={(e) => onSelect(e.target.value)}
        className="h-7 min-w-0 max-w-full flex-1 rounded-md border border-white/10 bg-white/5 px-2 text-xs text-slate-100 outline-none focus:border-cyan-400/60"
      >
        {systemSupported && <option value={SYSTEM_ID}>System audio (built-in)</option>}
        <option value={SYNTH_ID}>Synthetic Test Beat</option>
        {loopbacks.length > 0 && (
          <optgroup label="System audio (loopback)">
            {loopbacks.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label}
              </option>
            ))}
          </optgroup>
        )}
        {microphones.length > 0 && (
          <optgroup label="Microphones & inputs">
            {microphones.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label}
              </option>
            ))}
          </optgroup>
        )}
        {devices.length === 0 && !systemSupported && <option disabled>No input devices detected</option>}
      </select>

      <button
        type="button"
        disabled={!synthetic}
        aria-pressed={monitor}
        onClick={() => onMonitor(!monitor)}
        title={
          synthetic
            ? "Play the test beat through your speakers"
            : "Live inputs are never played back, to avoid feedback"
        }
        className={`h-7 rounded-md border px-2.5 text-xs transition-colors disabled:opacity-35 ${
          monitor && synthetic
            ? "border-cyan-400/60 bg-cyan-400/15 text-cyan-200"
            : "border-white/10 bg-white/5 text-slate-300 enabled:hover:bg-white/10"
        }`}
      >
        {monitor && synthetic ? "Beat audible" : "Beat muted"}
      </button>
    </div>
  );
}
