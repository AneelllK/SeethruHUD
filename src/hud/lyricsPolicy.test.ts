import { describe, expect, it } from "vitest";
import { browserCard, isMusicApp, mayFetchLyrics, saverTitleAllowed } from "./lyricsPolicy";

describe("lyricsPolicy", () => {
  it("treats Music, Spotify and Amazon Music as music apps", () => {
    expect(isMusicApp("music")).toBe(true);
    expect(isMusicApp("spotify")).toBe(true);
    expect(isMusicApp("amazon")).toBe(true);
    expect(isMusicApp("browser")).toBe(false);
    expect(isMusicApp("other")).toBe(false);
    expect(isMusicApp("none")).toBe(false);
  });

  it("looks up every player by default and only music apps when restricted", () => {
    expect(mayFetchLyrics("all", "browser")).toBe(true);
    expect(mayFetchLyrics("music-apps", "browser")).toBe(false);
    expect(mayFetchLyrics("music-apps", "other")).toBe(false);
    expect(mayFetchLyrics("music-apps", "spotify")).toBe(true);
  });

  it("hides a browser title until LRCLIB matches it", () => {
    expect(browserCard(undefined)).toBeNull();
    expect(browserCard("none")).toEqual({ showTitle: false, note: "Lyrics not found" });
    expect(browserCard("synced")).toEqual({ showTitle: true, note: "" });
    expect(browserCard("plain")).toEqual({ showTitle: true, note: "Lyrics not time-synced" });
    expect(browserCard("instrumental")).toEqual({ showTitle: true, note: "" });
  });

  it("shows the screensaver title for music apps, the demo, and matched browser tracks", () => {
    expect(saverTitleAllowed("music", false, undefined)).toBe(true);
    expect(saverTitleAllowed("browser", true, undefined)).toBe(true);
    expect(saverTitleAllowed("browser", false, undefined)).toBe(false);
    expect(saverTitleAllowed("browser", false, "none")).toBe(false);
    expect(saverTitleAllowed("browser", false, "synced")).toBe(true);
  });
});
