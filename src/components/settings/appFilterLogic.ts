import type { RunningApp, SkipMode } from "../../lib/tauri";

export interface AppRow {
  bundleId: string;
  name: string;
  /** In the saved skip list. */
  skipped: boolean;
  /** False for a saved app that is not running now (kept so it can be unticked). */
  running: boolean;
}

const byName = (a: AppRow, b: AppRow): number => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.bundleId.localeCompare(b.bundleId);

/** Running apps merged with the saved skip list: deduped by bundle id, saved-but-not-running flagged, sorted by name. */
export function mergeApps(running: readonly RunningApp[], skip: readonly string[]): AppRow[] {
  const skipSet = new Set(skip);
  const rows = new Map<string, AppRow>();
  for (const a of running) {
    if (!a.bundle_id || rows.has(a.bundle_id)) continue;
    rows.set(a.bundle_id, { bundleId: a.bundle_id, name: a.name || a.bundle_id, skipped: skipSet.has(a.bundle_id), running: true });
  }
  for (const id of skipSet) {
    if (id && !rows.has(id)) rows.set(id, { bundleId: id, name: id, skipped: true, running: false });
  }
  return [...rows.values()].sort(byName);
}

/** The skip list with `bundleId` added or removed; deduped and sorted. */
export function toggleSkip(skip: readonly string[], bundleId: string, skipped: boolean): string[] {
  const set = new Set(skip);
  if (skipped) set.add(bundleId);
  else set.delete(bundleId);
  return [...set].sort();
}

/** Case-insensitive match on name or bundle id; an empty query keeps everything. */
export function filterApps(rows: readonly AppRow[], query: string): AppRow[] {
  const q = query.trim().toLowerCase();
  return q ? rows.filter((r) => r.name.toLowerCase().includes(q) || r.bundleId.toLowerCase().includes(q)) : [...rows];
}

/** The filter box only earns its place once the list is long. */
export const FILTER_MIN_APPS = 12;

export const SKIP_MODES: readonly { id: SkipMode; label: string }[] = [
  { id: "cutout", label: "Cut out behind their windows" },
  { id: "hide_all", label: "Hide everything while one is in front" },
];

/** The notes shown under the skip list while something is ticked; what each mode does and where it falls short. */
export function skipNotes(mode: SkipMode): string[] {
  if (mode === "hide_all") {
    return [
      'The overlay is hidden whenever one of the ticked apps is in front, and the menu bar then shows "hidden". If your music plays in one of them (for example Chrome), the lyrics will not show there. Untick it to see the overlay again.',
    ];
  }
  return [
    "Every visible window of a ticked app is cut out of the overlay, whether it is in front or not.",
    "A window that is partly covered by another app is cut out in full, so the overlay also disappears behind whatever covers it.",
    "Small gaps can show at the rounded corners of a window. Menus and popups are not cut out.",
    'While something is cut out, the menu bar shows "cutout".',
  ];
}
