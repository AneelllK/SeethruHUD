import type { ShortcutAction } from "../lib/tauri";

export const SHORTCUT_ROWS: readonly { action: ShortcutAction; label: string; key: string }[] = [
  { action: "hud", label: "Overlay on/off", key: "L" },
  { action: "saver", label: "Screensaver", key: "S" },
  { action: "lyrics", label: "Lyrics", key: "Y" },
  { action: "bars", label: "Bars", key: "B" },
  { action: "nebula", label: "Visualization", key: "N" },
  { action: "effects", label: "Effects", key: "E" },
];

/** Ordered by preference; Cmd+Shift+letter and Cmd+Alt+letter are left out (they clash with Chrome / macOS). */
const MODIFIER_SETS = ["Ctrl+Alt+Cmd", "Ctrl+Alt", "Ctrl+Shift"] as const;

const SYMBOLS: Record<string, string> = {
  ctrl: "⌃",
  control: "⌃",
  alt: "⌥",
  option: "⌥",
  cmd: "⌘",
  command: "⌘",
  super: "⌘",
  meta: "⌘",
  cmdorctrl: "⌘",
  commandorcontrol: "⌘",
  shift: "⇧",
};

/** "CmdOrCtrl+Alt+Y" -> "⌃⌥⌘⇧"-style symbols in canonical order, then the key: "⌥⌘ Y". */
export function formatAccelerator(acc: string): string {
  const parts = acc.split("+").filter(Boolean);
  const key = parts.pop() ?? "";
  const mods = new Set(parts.map((p) => SYMBOLS[p.toLowerCase()] ?? p));
  const ordered = ["⌃", "⌥", "⌘", "⇧"].filter((m) => mods.has(m));
  const extra = [...mods].filter((m) => !ordered.includes(m));
  return `${[...ordered, ...extra].join("")} ${key}`.trim();
}

export interface ShortcutPreset {
  accelerator: string;
  label: string;
}

/** Preset combos for an action's letter; the current accelerator is appended if it isn't one of them. */
export function presetsFor(key: string, current?: string): ShortcutPreset[] {
  const list = MODIFIER_SETS.map((m) => ({ accelerator: `${m}+${key}`, label: formatAccelerator(`${m}+${key}`) }));
  if (current && !list.some((p) => p.accelerator === current)) list.push({ accelerator: current, label: formatAccelerator(current) });
  return list;
}
