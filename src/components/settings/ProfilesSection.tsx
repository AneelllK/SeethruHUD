import { useEffect, useState } from "react";
import type { HudSettings } from "../../settings/hudSettings";
import {
  DEFAULT_PROFILE_ID,
  MAX_NAME_LENGTH,
  MAX_USER_PROFILES,
  activeProfile,
  addProfile,
  allProfiles,
  deleteProfile,
  isFull,
  loadProfiles,
  lookOf,
  matchesDisplay,
  matchesLook,
  overwriteProfile,
  saveProfiles,
  suggestedName,
  type ProfileStore,
} from "../../settings/profiles";
import { DISPLAY_CHANGED, PROFILES_CHANGED, applyProfileById, pushMenuProfiles } from "../../settings/profileMenu";
import { getDisplay } from "../../lib/tauri";
import { Row, Section } from "../Controls";
import { selectCls } from "./ToggleSection";

interface Props {
  settings: HudSettings;
  update(patch: Partial<HudSettings>): void;
}

type Panel = { kind: "none" } | { kind: "new" } | { kind: "overwrite" } | { kind: "switch"; to: string } | { kind: "delete" };

const btn = "h-7 cursor-pointer rounded-md border border-white/10 bg-white/5 px-2.5 text-xs text-slate-200 hover:bg-white/10 disabled:cursor-default disabled:opacity-40";
const primary = "h-7 cursor-pointer rounded-md border border-cyan-300/40 bg-cyan-400/15 px-2.5 text-xs text-cyan-100 hover:bg-cyan-400/25";
const danger = "h-7 cursor-pointer rounded-md border border-rose-400/40 bg-rose-500/15 px-2.5 text-xs text-rose-100 hover:bg-rose-500/25";
const inputCls = "h-7 min-w-0 flex-1 rounded-md border border-white/10 bg-[#12131c] px-2 text-xs text-slate-200 placeholder:text-slate-600";

/**
 * Profiles: switch between named looks (lyrics, visualization, effects, bars, colours), save the current look as a
 * new profile, update or delete one. "Default" is the built-in look. At most MAX_USER_PROFILES of your own; past
 * that, saving offers to overwrite one of them (never Default).
 */
export function ProfilesSection({ settings, update }: Props) {
  const [store, setStore] = useState<ProfileStore>(loadProfiles);
  const [panel, setPanel] = useState<Panel>({ kind: "none" });
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [error, setError] = useState<string | null>(null);

  // The overlay's monitor: saved with a profile, so one profile can use monitor 1 and another monitor 2.
  const [display, setDisplayId] = useState<string | null>(null);
  useEffect(() => {
    const read = (): void => void getDisplay().then(setDisplayId);
    read();
    window.addEventListener(DISPLAY_CHANGED, read);
    window.addEventListener("focus", read);
    return () => {
      window.removeEventListener(DISPLAY_CHANGED, read);
      window.removeEventListener("focus", read);
    };
  }, []);

  const active = activeProfile(store);
  const modified = !matchesLook(settings, active.look) || !matchesDisplay(active, display);
  const isDefault = active.id === DEFAULT_PROFILE_ID;
  const full = isFull(store);

  // A profile picked in the menu bar (applied by whichever window was awake) or changed by another window.
  useEffect(() => {
    const reload = (): void => setStore(loadProfiles());
    window.addEventListener(PROFILES_CHANGED, reload);
    window.addEventListener("focus", reload);
    return () => {
      window.removeEventListener(PROFILES_CHANGED, reload);
      window.removeEventListener("focus", reload);
    };
  }, []);

  const commit = (next: ProfileStore): void => {
    saveProfiles(next);
    pushMenuProfiles(next);
    setStore(next);
    setPanel({ kind: "none" });
    setName("");
    setError(null);
  };
  // Same path as the menu bar: the look, the profile's monitor and the menu check mark.
  const apply = (id: string): void => {
    if (!applyProfileById(id, update)) return;
    setStore(loadProfiles());
    setPanel({ kind: "none" });
    setName("");
    setError(null);
  };
  const choose = (id: string): void => {
    if (id === store.activeId && !modified) return;
    if (modified) {
      setError(null);
      setPanel({ kind: "switch", to: id });
    } else apply(id);
  };
  const openNew = (): void => {
    setError(null);
    setName(full ? "" : suggestedName(store));
    if (full) {
      setTarget(store.profiles[0]!.id);
      setPanel({ kind: "overwrite" });
    } else setPanel({ kind: "new" });
  };
  const saveNew = (): void => {
    const r = addProfile(store, name, lookOf(settings), display);
    if ("error" in r) setError(r.error);
    else commit(r.store);
  };
  const saveOver = (id: string, newName?: string): void => {
    const r = overwriteProfile(store, id, lookOf(settings), newName, display);
    if ("error" in r) setError(r.error);
    else commit(r.store);
  };
  const cancel = (): void => {
    setPanel({ kind: "none" });
    setError(null);
  };
  const switchTo = panel.kind === "switch" ? allProfiles(store).find((p) => p.id === panel.to) : undefined;

  return (
    <Section title="Profile">
      <div data-tour="profiles" className="flex flex-col gap-2.5">
        <Row label="Profile">
          <select
            aria-label="Profile"
            data-testid="profile-select"
            value={store.activeId}
            onChange={(e) => choose(e.target.value)}
            className={`${selectCls} min-w-[9rem]`}
          >
            {allProfiles(store).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <span data-testid="profile-status" className={`text-[11px] ${modified ? "text-amber-300" : "text-slate-500"}`}>
            {modified ? "Changed, not saved" : "Saved"}
          </span>
        </Row>

        {panel.kind === "none" && (
          <div className="flex flex-wrap gap-2 pl-[calc(6.5rem+0.75rem)]">
            {!isDefault && modified && (
              <button type="button" className={primary} onClick={() => saveOver(active.id)}>
                Save to “{active.name}”
              </button>
            )}
            <button type="button" data-testid="profile-save-new" className={isDefault && modified ? primary : btn} onClick={openNew}>
              Save as new…
            </button>
            {!isDefault && (
              <button type="button" className={btn} onClick={() => setPanel({ kind: "delete" })}>
                Delete
              </button>
            )}
            <span className="self-center text-[10.5px] text-slate-500">
              {store.profiles.length} of {MAX_USER_PROFILES} saved
            </span>
          </div>
        )}

        {panel.kind === "new" && (
          <form
            className="flex flex-wrap items-center gap-2 pl-[calc(6.5rem+0.75rem)]"
            onSubmit={(e) => {
              e.preventDefault();
              saveNew();
            }}
          >
            <input
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              aria-label="New profile name"
              data-testid="profile-name"
              maxLength={MAX_NAME_LENGTH}
              placeholder={suggestedName(store)}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputCls}
            />
            <button type="submit" className={primary}>
              Save
            </button>
            <button type="button" className={btn} onClick={cancel}>
              Cancel
            </button>
          </form>
        )}

        {panel.kind === "overwrite" && (
          <form
            className="flex flex-col gap-2 pl-[calc(6.5rem+0.75rem)]"
            onSubmit={(e) => {
              e.preventDefault();
              saveOver(target, name);
            }}
          >
            <p className="m-0 text-[11px] text-amber-200/90">
              You have {MAX_USER_PROFILES} profiles, the most there can be. Overwrite one with the current look:
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Profile to overwrite" data-testid="profile-overwrite-target" value={target} onChange={(e) => setTarget(e.target.value)} className={selectCls}>
                {store.profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <input
                aria-label="New name (optional)"
                maxLength={MAX_NAME_LENGTH}
                placeholder="New name (optional)"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={inputCls}
              />
            </div>
            <div className="flex gap-2">
              <button type="submit" className={danger}>
                Overwrite
              </button>
              <button type="button" className={btn} onClick={cancel}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {panel.kind === "switch" && switchTo && (
          <div className="flex flex-col gap-2 pl-[calc(6.5rem+0.75rem)]">
            <p className="m-0 text-[11px] text-amber-200/90">
              Your changes to “{active.name}” are not saved. Switch to “{switchTo.name}” anyway?
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={primary} onClick={() => apply(switchTo.id)}>
                Switch
              </button>
              <button type="button" className={btn} onClick={openNew}>
                Save as new first
              </button>
              <button type="button" className={btn} onClick={cancel}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {panel.kind === "delete" && (
          <div className="flex flex-wrap items-center gap-2 pl-[calc(6.5rem+0.75rem)]">
            <span className="text-[11px] text-slate-300">Delete “{active.name}”? Your current look stays on screen.</span>
            <button type="button" className={danger} onClick={() => commit(deleteProfile(store, active.id))}>
              Delete
            </button>
            <button type="button" className={btn} onClick={cancel}>
              Cancel
            </button>
          </div>
        )}

        {error && <p className="m-0 pl-[calc(6.5rem+0.75rem)] text-[11px] text-rose-300">{error}</p>}
      </div>
    </Section>
  );
}
