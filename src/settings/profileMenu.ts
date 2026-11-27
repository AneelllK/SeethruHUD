/**
 * Keeps the menu-bar Profile submenu in step with the saved profiles, and applies a profile picked there.
 * Profiles live in this origin's localStorage (shared by the Settings and overlay windows), so whichever window is
 * awake applies a menu choice; one that was asleep or not open picks it up later from Rust (`take_pending_profile`).
 */
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { inTauri, setDisplay } from "../lib/tauri";
import type { HudSettings } from "./hudSettings";
import { allProfiles, loadProfiles, PROFILES_KEY, saveProfiles, type ProfileStore } from "./profiles";

/** Fired on this window when the stored profiles changed here (ProfilesSection reloads on it). */
export const PROFILES_CHANGED = "seethru-profiles-changed";
/** Fired on this window when the overlay's monitor was changed here (monitor picker, or a profile). */
export const DISPLAY_CHANGED = "seethru-display-changed";

/** Sends the profile names and the active one to the menu bar. */
export function pushMenuProfiles(store: ProfileStore): void {
  if (!inTauri) return;
  const profiles = allProfiles(store).map((p) => ({ id: p.id, name: p.name }));
  void invoke("set_menu_profiles", { profiles, active: store.activeId }).catch(() => {});
}

async function takePendingProfile(): Promise<string | null> {
  if (!inTauri) return null;
  try {
    return (await invoke<string | null>("take_pending_profile")) ?? null;
  } catch {
    return null;
  }
}

/** Applies a stored profile's look and makes it the active one. Unknown ids are ignored. */
export function applyProfileById(id: string, update: (patch: Partial<HudSettings>) => void): boolean {
  const store = loadProfiles();
  const p = allProfiles(store).find((x) => x.id === id);
  if (!p) return false;
  update(p.look);
  // A profile that remembers a monitor moves the overlay there (an unplugged one falls back to the primary display).
  if (p.display !== undefined) void setDisplay(p.display).then(() => window.dispatchEvent(new Event(DISPLAY_CHANGED)));
  const next = { ...store, activeId: p.id };
  saveProfiles(next);
  pushMenuProfiles(next);
  window.dispatchEvent(new Event(PROFILES_CHANGED));
  return true;
}

/**
 * Mount once per window: reports the profiles to the menu, applies a menu choice (live, or one made while this
 * window was asleep / closed) and follows changes another window made to the stored profiles.
 */
export function useProfileMenu(update: (patch: Partial<HudSettings>) => void): void {
  useEffect(() => {
    pushMenuProfiles(loadProfiles());
    const catchUp = (): void => {
      void takePendingProfile().then((id) => id && applyProfileById(id, update));
    };
    catchUp();
    const onVis = (): void => {
      if (document.visibilityState === "visible") catchUp();
    };
    const onStorage = (e: StorageEvent): void => {
      if (e.key === PROFILES_KEY) window.dispatchEvent(new Event(PROFILES_CHANGED));
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", catchUp);
    window.addEventListener("storage", onStorage);
    let disposed = false;
    let unlisten: (() => void) | undefined;
    if (inTauri) {
      void listen<{ id?: unknown }>("apply-profile", ({ payload }) => {
        if (typeof payload?.id !== "string") return;
        applyProfileById(payload.id, update);
        void takePendingProfile(); // handled here: nothing left for a window that wakes later
      }).then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    }
    return () => {
      disposed = true;
      unlisten?.();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", catchUp);
      window.removeEventListener("storage", onStorage);
    };
  }, [update]);
}
