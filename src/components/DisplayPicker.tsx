import { useCallback, useEffect, useState } from "react";
import { getDisplay, listDisplays, setDisplay, type DisplayInfo } from "../lib/tauri";
import { DISPLAY_CHANGED } from "../settings/profileMenu";
import { Row } from "./Controls";

const PRIMARY = "";
const MISSING = "__missing__";

/** The monitor label: name, pixel size and a Primary marker. */
const label = (d: DisplayInfo): string => `${d.name} (${d.width}×${d.height})${d.is_primary ? " · primary" : ""}`;

/** "Display" row: pin the HUD to Primary display (default) or a specific monitor. Re-reads the monitors when the window is focused. */
export function DisplayPicker() {
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [saved, setSaved] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void Promise.all([listDisplays(), getDisplay()]).then(([list, choice]) => {
      setDisplays(list);
      setSaved(choice);
    });
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);

  const connected = displays.find((d) => d.is_selected);
  // A remembered monitor that is not plugged in: HUD uses the primary, the choice is kept.
  const missing = saved !== null && !connected;
  const value = connected ? connected.id : missing ? MISSING : PRIMARY;

  const pick = (v: string): void => {
    if (v === MISSING) return;
    const id = v === PRIMARY ? null : v;
    setSaved(id);
    void setDisplay(id).then((list) => {
      setDisplays(list);
      void getDisplay().then(setSaved);
      window.dispatchEvent(new Event(DISPLAY_CHANGED));
    });
  };

  return (
    <Row label="Display">
      <select aria-label="Display" value={value} onChange={(e) => pick(e.target.value)} className="h-7 max-w-full rounded-md border border-white/10 bg-[#12131c] px-2 text-xs text-slate-200 disabled:opacity-40">
        <option value={PRIMARY}>Primary display</option>
        {displays.map((d) => (
          <option key={d.id} value={d.id}>
            {label(d)}
          </option>
        ))}
        {missing && (
          <option value={MISSING} disabled>
            Saved display (not connected)
          </option>
        )}
      </select>
    </Row>
  );
}
