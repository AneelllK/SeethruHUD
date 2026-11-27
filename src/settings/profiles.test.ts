import { describe, expect, it, vi } from "vitest";

// hudSettings reads the browser environment when it loads; give it a minimal one before the imports run.
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  const mem = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  g.window = { addEventListener: () => {}, removeEventListener: () => {} };
  g.location = { search: "" };
});
import { DEFAULTS, type HudSettings } from "./hudSettings";
import {
  DEFAULT_PROFILE,
  DEFAULT_PROFILE_ID,
  MAX_USER_PROFILES,
  activeProfile,
  addProfile,
  checkName,
  deleteProfile,
  isFull,
  lookOf,
  matchesDisplay,
  matchesLook,
  overwriteProfile,
  parseStore,
  suggestedName,
  type ProfileStore,
} from "./profiles";

const EMPTY: ProfileStore = { profiles: [], activeId: DEFAULT_PROFILE_ID };
const withChanges = (patch: Partial<HudSettings>): HudSettings => ({ ...DEFAULTS, ...patch });
const ok = (r: { store: ProfileStore } | { error: string }): ProfileStore => {
  if ("error" in r) throw new Error(r.error);
  return r.store;
};

describe("profiles", () => {
  it("Default is the fresh-install look and the active one at first", () => {
    expect(matchesLook(DEFAULTS, DEFAULT_PROFILE.look)).toBe(true);
    expect(activeProfile(EMPTY).id).toBe(DEFAULT_PROFILE_ID);
  });

  it("a look covers on/off and options of lyrics, visualization, effects, bars and colours, nothing else", () => {
    const look = lookOf(DEFAULTS) as Record<string, unknown>;
    for (const k of ["lyricsVisible", "lyricsRegion", "visual", "visualOpacity", "effect", "effectIntensity", "barSides", "barResponse", "colors"]) {
      expect(look).toHaveProperty(k);
    }
    for (const k of ["saverTitleCorner", "lyricsLookup", "lyricsLeadSec"]) expect(look).not.toHaveProperty(k);
  });

  it("a change to a look setting shows as modified; screensaver and timing do not", () => {
    expect(matchesLook(withChanges({ barDepth: 0.33 }), DEFAULT_PROFILE.look)).toBe(false);
    expect(matchesLook(withChanges({ visual: "aurora" }), DEFAULT_PROFILE.look)).toBe(false);
    expect(matchesLook(withChanges({ lyricsLeadSec: 0.4, saverTitleAutoHide: false }), DEFAULT_PROFILE.look)).toBe(true);
    // Turning a visual on and off again only moves the remembered last choice.
    expect(matchesLook(withChanges({ visualLast: "aurora" }), DEFAULT_PROFILE.look)).toBe(true);
  });

  it("saves a new profile with the current look and makes it active", () => {
    const s = ok(addProfile(EMPTY, "  Night   drive ", lookOf(withChanges({ visual: "nebula" }))));
    expect(s.profiles).toHaveLength(1);
    expect(s.profiles[0]!.name).toBe("Night drive");
    expect(activeProfile(s).name).toBe("Night drive");
    expect(matchesLook(withChanges({ visual: "nebula" }), activeProfile(s).look)).toBe(true);
  });

  it("rejects empty, too long and duplicate names (Default included, any case)", () => {
    const s = ok(addProfile(EMPTY, "Focus", lookOf(DEFAULTS)));
    expect(checkName(s, "   ")).toHaveProperty("error");
    expect(checkName(s, "x".repeat(25))).toHaveProperty("error");
    expect(checkName(s, "focus")).toHaveProperty("error");
    expect(checkName(s, "DEFAULT")).toHaveProperty("error");
    expect(checkName(s, "Focus 2")).toEqual({ name: "Focus 2" });
  });

  it("allows five profiles; the sixth must overwrite one, never Default", () => {
    let s = EMPTY;
    for (let i = 1; i <= MAX_USER_PROFILES; i++) s = ok(addProfile(s, `P${i}`, lookOf(DEFAULTS)));
    expect(isFull(s)).toBe(true);
    expect(addProfile(s, "P6", lookOf(DEFAULTS))).toHaveProperty("error");
    expect(overwriteProfile(s, DEFAULT_PROFILE_ID, lookOf(DEFAULTS))).toHaveProperty("error");
    const target = s.profiles[2]!;
    const look = lookOf(withChanges({ effect: "snow" }));
    const after = ok(overwriteProfile(s, target.id, look, "P6"));
    expect(after.profiles).toHaveLength(MAX_USER_PROFILES);
    expect(activeProfile(after).name).toBe("P6");
    expect(activeProfile(after).look.effect).toBe("snow");
  });

  it("deleting the active profile falls back to Default", () => {
    const s = ok(addProfile(EMPTY, "Gone", lookOf(DEFAULTS)));
    const after = deleteProfile(s, s.activeId);
    expect(after.profiles).toHaveLength(0);
    expect(after.activeId).toBe(DEFAULT_PROFILE_ID);
  });

  it("reads stored profiles defensively", () => {
    expect(parseStore(null)).toEqual(EMPTY);
    expect(parseStore("not json")).toEqual(EMPTY);
    const stored = JSON.stringify({
      activeId: "a",
      profiles: [
        { id: "a", name: "Mine", look: { visual: "aurora", barDepth: 99, bogus: 1 } },
        { id: "a", name: "Duplicate id", look: {} },
        { id: "default", name: "Fake default", look: {} },
        { id: "b", name: "mine", look: {} },
        { id: "c", name: "", look: {} },
      ],
    });
    const s = parseStore(stored);
    expect(s.profiles.map((p) => p.name)).toEqual(["Mine"]);
    expect(s.activeId).toBe("a");
    const look = s.profiles[0]!.look as Record<string, unknown>;
    expect(look.visual).toBe("aurora");
    expect(look.barDepth).toBeLessThanOrEqual(1);
    expect(look).not.toHaveProperty("bogus");
  });
});

describe("suggested profile name", () => {
  it("is the first free ProfileN", () => {
    expect(suggestedName(EMPTY)).toBe("Profile1");
    let s = ok(addProfile(EMPTY, "Profile1", lookOf(DEFAULTS)));
    s = ok(addProfile(s, "profile3", lookOf(DEFAULTS)));
    expect(suggestedName(s)).toBe("Profile2");
    s = ok(addProfile(s, suggestedName(s), lookOf(DEFAULTS)));
    expect(suggestedName(s)).toBe("Profile4");
  });
});

describe("profile monitor", () => {
  it("is saved with the profile and counted when comparing; Default leaves the monitor alone", () => {
    const s = ok(addProfile(EMPTY, "Monitor 2", lookOf(DEFAULTS), "DELL|1728,0|2560x1440"));
    const p = s.profiles[0]!;
    expect(p.display).toBe("DELL|1728,0|2560x1440");
    expect(matchesDisplay(p, "DELL|1728,0|2560x1440")).toBe(true);
    expect(matchesDisplay(p, null)).toBe(false);
    expect(matchesDisplay(DEFAULT_PROFILE, "anything")).toBe(true);
    const primary = ok(addProfile(EMPTY, "Main", lookOf(DEFAULTS), null)).profiles[0]!;
    expect(primary.display).toBeNull();
    const over = ok(overwriteProfile(s, p.id, lookOf(DEFAULTS), undefined, null));
    expect(over.profiles[0]!.display).toBeNull();
  });

  it("survives storage, and junk monitor values are dropped", () => {
    const raw = JSON.stringify({
      activeId: "a",
      profiles: [
        { id: "a", name: "One", look: {}, display: "X|0,0|1920x1080" },
        { id: "b", name: "Two", look: {}, display: 42 },
        { id: "c", name: "Three", look: {}, display: null },
      ],
    });
    const s = parseStore(raw);
    expect(s.profiles.map((p) => p.display)).toEqual(["X|0,0|1920x1080", undefined, null]);
  });
});
