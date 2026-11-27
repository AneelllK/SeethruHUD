import { useEffect, useState } from "react";
import {
  DEFAULT_SHORTCUTS,
  debugLog,
  getShortcuts,
  setShortcut,
  type ShortcutAction,
  type ShortcutBinding,
  type Shortcuts,
} from "../../lib/tauri";
import { SHORTCUT_ROWS, presetsFor } from "../../settings/shortcuts";
import { Row, Section, Toggle } from "../Controls";
import { selectCls } from "./ToggleSection";

/** Global shortcuts; they work with the overlay off, so this section is never greyed out. */
export function ShortcutsSection() {
  const [shortcuts, setShortcuts] = useState<Shortcuts | null>(null);
  const [errors, setErrors] = useState<Partial<Record<ShortcutAction, string>>>({});

  useEffect(() => {
    void getShortcuts().then(setShortcuts).catch((e) => debugLog(`get_shortcuts failed: ${String(e)}`));
  }, []);

  const apply = (action: ShortcutAction, next: ShortcutBinding): void => {
    setErrors((m) => ({ ...m, [action]: undefined }));
    setShortcut(action, next)
      .then((b) => setShortcuts((prev) => ({ ...(prev ?? DEFAULT_SHORTCUTS), [action]: b })))
      .catch((e) => setErrors((m) => ({ ...m, [action]: String(e) })));
  };

  return (
    <Section title="Keyboard shortcuts">
      {SHORTCUT_ROWS.map(({ action, label, key }) => {
        const b = shortcuts?.[action] ?? DEFAULT_SHORTCUTS[action];
        return (
          <div key={action} className="flex flex-col gap-1">
            <Row label={label}>
              <Toggle label="On" checked={b.enabled} onChange={(v) => shortcuts && apply(action, { ...b, enabled: v })} />
              <select
                aria-label={`${label} shortcut`}
                disabled={!shortcuts}
                value={b.accelerator}
                onChange={(e) => apply(action, { ...b, accelerator: e.target.value })}
                className={selectCls}
              >
                {presetsFor(key, b.accelerator).map((p) => (
                  <option key={p.accelerator} value={p.accelerator}>
                    {p.label}
                  </option>
                ))}
              </select>
            </Row>
            {errors[action] && <p className="text-xs text-rose-300">{errors[action]}</p>}
          </div>
        );
      })}
      <p className="text-[11px] text-slate-500">While enabled, a combo is captured globally and won't reach other apps; disabling frees the keys.</p>
    </Section>
  );
}
