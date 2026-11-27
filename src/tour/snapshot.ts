/**
 * Settings safety net for the guided tour: the tour never keeps anything. Before it changes a setting, the exact stored
 * settings string (and the overlay mode) is saved under `audiovisualizer.tour.snapshot`; Finish / Skip / Exit / Esc write it
 * back byte for byte, and if the app dies mid-tour the next launch does the same (`recoverPending`).
 * Pure of React and of Tauri: storage and the mode calls are injected, so the tests run in plain Node.
 */
import type { HudMode } from "../lib/tauri";

export const SNAPSHOT_KEY = "audiovisualizer.tour.snapshot";
/** The HUD settings store (src/settings/hudSettings.ts `KEY`). */
export const SETTINGS_KEY = "audiovisualizer.hud.settings";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface TourSnapshot {
  v: 1;
  /** The stored settings exactly as they were (null: nothing was stored yet, i.e. the defaults applied). */
  settingsRaw: string | null;
  /** The overlay mode before the tour. */
  mode: HudMode;
  takenAt: number;
}

const MODES: readonly string[] = ["off", "lyrics", "screensaver"];

export function parseSnapshot(raw: string | null): TourSnapshot | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Partial<TourSnapshot>;
    if (o.v !== 1 || typeof o.mode !== "string" || !MODES.includes(o.mode)) return null;
    if (o.settingsRaw !== null && typeof o.settingsRaw !== "string") return null;
    return { v: 1, settingsRaw: o.settingsRaw ?? null, mode: o.mode as HudMode, takenAt: typeof o.takenAt === "number" ? o.takenAt : 0 };
  } catch {
    return null;
  }
}

export const readSnapshot = (storage: StorageLike): TourSnapshot | null => parseSnapshot(storage.getItem(SNAPSHOT_KEY));

/**
 * Saves the snapshot. An existing valid one is kept (it is older, so closer to the user's own state: this happens only
 * when an earlier restore failed).
 */
export function takeSnapshot(storage: StorageLike, mode: HudMode, now: number): TourSnapshot {
  const existing = readSnapshot(storage);
  if (existing) return existing;
  const snap: TourSnapshot = { v: 1, settingsRaw: storage.getItem(SETTINGS_KEY), mode, takenAt: now };
  storage.setItem(SNAPSHOT_KEY, JSON.stringify(snap));
  return snap;
}

export interface RestoreDeps {
  storage: StorageLike;
  getMode(): Promise<HudMode>;
  setMode(mode: HudMode): Promise<unknown>;
  /** Tells the running windows to re-read the settings (the tour's windows adopt the restored store). */
  notify(): void | Promise<void>;
}

/** Puts the saved settings and mode back and deletes the snapshot. Returns false when there was none. */
export async function restoreSnapshot(deps: RestoreDeps): Promise<boolean> {
  const snap = readSnapshot(deps.storage);
  if (!snap) return false;
  if (snap.settingsRaw === null) deps.storage.removeItem(SETTINGS_KEY);
  else deps.storage.setItem(SETTINGS_KEY, snap.settingsRaw);
  try {
    await deps.notify();
  } catch {
    /* windows re-read on focus anyway */
  }
  try {
    if ((await deps.getMode()) !== snap.mode) await deps.setMode(snap.mode);
  } catch {
    /* the mode is best effort; the settings are what matters */
  }
  deps.storage.removeItem(SNAPSHOT_KEY);
  return true;
}

/** Crash recovery at launch: a snapshot still present means the last tour never finished. */
export const hasPending = (storage: StorageLike): boolean => readSnapshot(storage) !== null;
export const recoverPending = restoreSnapshot;
