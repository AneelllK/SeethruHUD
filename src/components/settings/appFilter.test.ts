import { describe, expect, it } from "vitest";
import { SKIP_MODES, filterApps, mergeApps, skipNotes, toggleSkip } from "./appFilterLogic";

const app = (bundle_id: string, name: string) => ({ bundle_id, name });

describe("mergeApps", () => {
  it("lists running apps sorted by name, ticking the saved ones", () => {
    const rows = mergeApps([app("com.b", "Zed"), app("com.a", "alpha"), app("com.c", "Beta")], ["com.c"]);
    expect(rows.map((r) => r.name)).toEqual(["alpha", "Beta", "Zed"]);
    expect(rows.find((r) => r.bundleId === "com.c")).toMatchObject({ skipped: true, running: true });
    expect(rows.find((r) => r.bundleId === "com.a")).toMatchObject({ skipped: false, running: true });
  });
  it("keeps saved apps that are not running, flagged and checked", () => {
    const rows = mergeApps([app("com.a", "Alpha")], ["com.gone"]);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.bundleId === "com.gone")).toEqual({ bundleId: "com.gone", name: "com.gone", skipped: true, running: false });
  });
  it("dedupes running and saved entries by bundle id", () => {
    const rows = mergeApps([app("com.a", "Alpha"), app("com.a", "Alpha again")], ["com.a", "com.a"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "Alpha", skipped: true, running: true });
  });
  it("handles empty inputs and falls back to the bundle id for a blank name", () => {
    expect(mergeApps([], [])).toEqual([]);
    expect(mergeApps([app("com.x", "")], [])[0]?.name).toBe("com.x");
  });
});

describe("toggleSkip", () => {
  it("adds, deduped and sorted", () => {
    expect(toggleSkip(["b", "d"], "c", true)).toEqual(["b", "c", "d"]);
    expect(toggleSkip(["b"], "b", true)).toEqual(["b"]);
  });
  it("removes, and ignores an id that is not there", () => {
    expect(toggleSkip(["a", "b"], "a", false)).toEqual(["b"]);
    expect(toggleSkip(["a"], "z", false)).toEqual(["a"]);
  });
  it("does not mutate its input", () => {
    const list = ["b"];
    toggleSkip(list, "a", true);
    expect(list).toEqual(["b"]);
  });
});

describe("filterApps", () => {
  const rows = mergeApps([app("com.google.Chrome", "Google Chrome"), app("com.apple.Safari", "Safari")], []);
  it("matches name or bundle id, case-insensitively", () => {
    expect(filterApps(rows, "chrome").map((r) => r.name)).toEqual(["Google Chrome"]);
    expect(filterApps(rows, "APPLE").map((r) => r.name)).toEqual(["Safari"]);
  });
  it("keeps everything for a blank query", () => {
    expect(filterApps(rows, "  ")).toHaveLength(2);
  });
});

describe("skipNotes", () => {
  it("hide_all keeps the original wording", () => {
    const text = skipNotes("hide_all").join(" ");
    expect(text).toContain("hidden whenever one of the ticked apps is in front");
    expect(text).toContain('shows "hidden"');
  });
  it("cutout explains what is and is not cut", () => {
    const text = skipNotes("cutout").join(" ");
    expect(text).toMatch(/whether it is in front or not/);
    expect(text).toMatch(/cut out in full/);
    expect(text).toMatch(/rounded corners/);
    expect(text).toMatch(/Menus and popups are not cut out/);
    expect(text).toContain('shows "cutout"');
  });
  it("offers both modes, cutout first", () => {
    expect(SKIP_MODES.map((m) => m.id)).toEqual(["cutout", "hide_all"]);
  });
});
