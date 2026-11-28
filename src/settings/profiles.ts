/**
 * Profiles: named looks. A look is the lyric, visualization, effect, bar and colour settings (each feature's on/off
 * state and its options). Screensaver, display, shortcuts, the skip list, lyric timing and the online-lyrics choice
 * are not part of a look: they belong to the Mac and the listener, not to a style.
 *
 * "Default" is built in (the fresh-install look) and can't be changed or deleted. Up to MAX_USER_PROFILES more can be
 * saved. Stored in localStorage under PROFILES_KEY (the Settings window reads and writes it). Pure apart from the
 * storage helpers, so the rules are unit-tested.
 */
import { DEFAULTS, sanitize, type HudSettings } from "./hudSettings";

export const PROFILES_KEY = "audiovisualizer.profiles";
export const DEFAULT_PROFILE_ID = "default";
export const MAX_USER_PROFILES = 5;
export const MAX_NAME_LENGTH = 24;

/** The settings a profile saves and applies. */
export const LOOK_KEYS = [
  // lyrics
  "lyricsVisible",
  "hudOpacity",
  "hudFontScale",
  "hudFont",
  "hudHollow",
  "lyricsRegion",
  "titlePosition",
  "lyricMaterial",
  "lyricGlassStrength",
  // visualization
  "visual",
  "visualLast",
  "visualOpacity",
  "nebulaEdgeFocus",
  "pluginParams",
  "autoGain",
  "sensitivity",
  "visualReactivity",
  // effects
  "effect",
  "effectLast",
  "effectOpacity",
  "effectIntensity",
  "effectsReactivity",
  // bars
  "barSides",
  "barSidesLast",
  "barDepth",
  "barSpan",
  "barResponse",
  "barPeaks",
  "barsOpacity",
  // colours
  "colors",
] as const satisfies readonly (keyof HudSettings)[];

export type LookKey = (typeof LOOK_KEYS)[number];
export type Look = Pick<HudSettings, LookKey>;

/**
 * Remembered "last used" choices. They are saved with a look (so turning a feature back on brings its option back)
 * but do not count as a change: turning a visual on and off again leaves the look as it was.
 */
const MEMORY_KEYS: ReadonlySet<LookKey> = new Set(["visualLast", "effectLast", "barSidesLast"]);

export interface Profile {
  id: string;
  name: string;
  look: Look;
  /**
   * The monitor the overlay uses with this profile (a display id from the monitor picker; null = the primary display).
   * Undefined = leave the monitor as it is (Default, and profiles saved before profiles remembered it).
   */
  display?: string | null;
}

/** A display id as stored by the monitor picker: a short printable string (or null for the primary display). */
export const cleanDisplay = (v: unknown): string | null | undefined =>
  v === null ? null : typeof v === "string" && v.length > 0 && v.length <= 200 && !/[\u0000-\u001f]/.test(v) ? v : undefined;

/** Whether the current monitor is the profile's (always true for a profile that does not set one). */
export const matchesDisplay = (p: Profile, current: string | null): boolean => p.display === undefined || p.display === current;

export interface ProfileStore {
  /** User profiles, oldest first (Default is not stored). */
  profiles: Profile[];
  /** The profile last applied or saved ("default" for the built-in one). */
  activeId: string;
}

export function lookOf(s: HudSettings): Look {
  const out = {} as Record<LookKey, unknown>;
  for (const k of LOOK_KEYS) out[k] = structuredClone(s[k]);
  return out as Look;
}

export const DEFAULT_PROFILE: Profile = { id: DEFAULT_PROFILE_ID, name: "Default", look: lookOf(DEFAULTS) };

/** JSON with object keys sorted, so equal looks compare equal whatever order their fields were written in. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/** Whether the current settings show `look` (ignoring the remembered last-used choices). */
export function matchesLook(s: HudSettings, look: Look): boolean {
  return LOOK_KEYS.every((k) => MEMORY_KEYS.has(k) || stable(s[k]) === stable(look[k]));
}

export const allProfiles = (store: ProfileStore): Profile[] => [DEFAULT_PROFILE, ...store.profiles];

export function activeProfile(store: ProfileStore): Profile {
  return store.profiles.find((p) => p.id === store.activeId) ?? DEFAULT_PROFILE;
}

/** Trims and checks a new name; returns the clean name or the problem to show. */
export function checkName(store: ProfileStore, raw: string, exceptId?: string): { name: string } | { error: string } {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name) return { error: "Give the profile a name." };
  if (name.length > MAX_NAME_LENGTH) return { error: `Use at most ${MAX_NAME_LENGTH} characters.` };
  const taken = allProfiles(store).some((p) => p.id !== exceptId && p.name.toLowerCase() === name.toLowerCase());
  return taken ? { error: "A profile with that name already exists." } : { name };
}

export const isFull = (store: ProfileStore): boolean => store.profiles.length >= MAX_USER_PROFILES;

/** The name offered for a new profile: the first free "Profile1", "Profile2", … (the user can change it). */
export function suggestedName(store: ProfileStore): string {
  const taken = new Set(allProfiles(store).map((p) => p.name.toLowerCase()));
  for (let n = 1; ; n++) if (!taken.has(`profile${n}`)) return `Profile${n}`;
}

let idCounter = 0;
const newId = (): string => `p${Date.now().toString(36)}${(idCounter++).toString(36)}`;

/** Adds a profile with the current look (and monitor) and makes it active. Fails when full (overwrite one instead) or the name is bad. */
export function addProfile(store: ProfileStore, rawName: string, look: Look, display?: string | null): { store: ProfileStore } | { error: string } {
  if (isFull(store)) return { error: `You have ${MAX_USER_PROFILES} profiles. Overwrite one of them instead.` };
  const checked = checkName(store, rawName);
  if ("error" in checked) return checked;
  const p: Profile = { id: newId(), name: checked.name, look: structuredClone(look), ...(display !== undefined ? { display } : {}) };
  return { store: { profiles: [...store.profiles, p], activeId: p.id } };
}

/** Replaces a user profile's look (Default can't be overwritten), optionally renaming it, and makes it active. */
export function overwriteProfile(store: ProfileStore, id: string, look: Look, rawName?: string, display?: string | null): { store: ProfileStore } | { error: string } {
  const target = store.profiles.find((p) => p.id === id);
  if (!target) return { error: "Default can't be changed. Save a new profile instead." };
  let name = target.name;
  if (rawName !== undefined && rawName.trim() !== "") {
    const checked = checkName(store, rawName, id);
    if ("error" in checked) return checked;
    name = checked.name;
  }
  const profiles = store.profiles.map((p) =>
    p.id === id ? { ...p, name, look: structuredClone(look), ...(display !== undefined ? { display } : {}) } : p,
  );
  return { store: { profiles, activeId: id } };
}

export function deleteProfile(store: ProfileStore, id: string): ProfileStore {
  const profiles = store.profiles.filter((p) => p.id !== id);
  return { profiles, activeId: store.activeId === id ? DEFAULT_PROFILE_ID : store.activeId };
}

/** A look read from storage, made safe: unknown or invalid fields fall back to Default's. */
function cleanLook(raw: unknown): Look {
  const clean = sanitize(raw) as Partial<HudSettings>;
  const out = lookOf(DEFAULTS) as Record<LookKey, unknown>;
  for (const k of LOOK_KEYS) if (clean[k] !== undefined) out[k] = clean[k];
  return out as Look;
}

/** Parses the stored value; anything malformed is dropped rather than trusted. */
export function parseStore(raw: string | null): ProfileStore {
  const empty: ProfileStore = { profiles: [], activeId: DEFAULT_PROFILE_ID };
  if (!raw) return empty;
  try {
    const o = JSON.parse(raw) as { profiles?: unknown; activeId?: unknown };
    const seen = new Set<string>();
    const profiles: Profile[] = [];
    for (const p of Array.isArray(o.profiles) ? o.profiles : []) {
      if (!p || typeof p !== "object") continue;
      const { id, name, look, display } = p as Record<string, unknown>;
      if (typeof id !== "string" || !id || id === DEFAULT_PROFILE_ID || typeof name !== "string" || !name.trim()) continue;
      const lower = name.trim().toLowerCase();
      if (seen.has(id) || seen.has(`n:${lower}`) || lower === "default") continue;
      seen.add(id).add(`n:${lower}`);
      const d = cleanDisplay(display);
      profiles.push({ id, name: name.trim().slice(0, MAX_NAME_LENGTH), look: cleanLook(look), ...(d !== undefined ? { display: d } : {}) });
      if (profiles.length >= MAX_USER_PROFILES) break;
    }
    const activeId = typeof o.activeId === "string" && profiles.some((p) => p.id === o.activeId) ? o.activeId : DEFAULT_PROFILE_ID;
    return { profiles, activeId };
  } catch {
    return empty;
  }
}

export function loadProfiles(): ProfileStore {
  try {
    return parseStore(localStorage.getItem(PROFILES_KEY));
  } catch {
    return parseStore(null);
  }
}

export function saveProfiles(store: ProfileStore): void {
  try {
    localStorage.setItem(PROFILES_KEY, JSON.stringify(store));
  } catch {
    /* storage unavailable: profiles last for this session only */
  }
}
