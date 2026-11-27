import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  const mem = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  g.window = { addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true };
  g.location = { search: "" };
});

import { getDisplay } from "../lib/tauri";
import { DEFAULTS } from "./hudSettings";
import { applyProfileById } from "./profileMenu";
import { PROFILES_KEY, lookOf, loadProfiles } from "./profiles";

describe("applyProfileById (Settings dropdown and menu bar)", () => {
  it("applies the look, moves the overlay to the profile's monitor and makes it active", async () => {
    const look = { ...lookOf(DEFAULTS), effect: "snow" as const };
    localStorage.setItem(PROFILES_KEY, JSON.stringify({ activeId: "default", profiles: [{ id: "p1", name: "Two", look, display: "MON2|1920,0|2560x1440" }] }));
    const update = vi.fn();
    expect(applyProfileById("p1", update)).toBe(true);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ effect: "snow" }));
    await Promise.resolve();
    expect(await getDisplay()).toBe("MON2|1920,0|2560x1440");
    expect(loadProfiles().activeId).toBe("p1");
  });

  it("ignores an unknown profile", () => {
    const update = vi.fn();
    expect(applyProfileById("nope", update)).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });
});
