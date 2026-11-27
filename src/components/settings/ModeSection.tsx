import { DisplayPicker } from "../DisplayPicker";
import { ToggleSection } from "./ToggleSection";

/**
 * Master switch: off = nothing on screen and the other sections are greyed out; on restores the lyrics mode.
 * The display picker stays usable either way.
 */
export function ModeSection({ on, ready, error, onToggle }: { on: boolean; ready: boolean; error: string | null; onToggle(v: boolean): void }) {
  return (
    <ToggleSection
      title="Mode" tour="mode"
      on={on}
      disabled={!ready}
      onToggle={onToggle}
      shared={
        <>
          <p className="text-[11px] text-slate-500">{on ? "The overlay is on." : "The overlay is off: nothing is drawn on screen."}</p>
          {error && <p className="text-xs text-rose-300">{error}</p>}
          <DisplayPicker />
        </>
      }
    />
  );
}
