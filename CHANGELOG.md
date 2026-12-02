# Changelog

What changed in each version of SeethruHUD. Each release on the [Releases page](https://github.com/AneelllK/SeethruHUD/releases) shows the section for its version.

## 1.0.7 (2026-12-02)

### Added

- Intel Macs are supported. Each release now has two downloads: `SeethruHUD_AppleSilicon.dmg` for Apple Silicon and `SeethruHUD_Universal.dmg`, which runs on Apple Silicon and Intel. The file names no longer include the version, so the README's two download buttons always get the latest release.

### Changed

- README: two download buttons (Apple Silicon, Intel or any Mac), an Installation steps button, and clearer first-launch steps (approve the `.dmg` once; what to do if it was moved to the Trash).

## 1.0.6 (2026-11-28)

### Changed

- **Licence: now GPL-3.0-or-later** (was MIT). SeethruHUD stays free and open source; anything distributed that is based on it must stay open source under the same licence. The shader examples in `plugins-examples/` are MIT, and your own plugins can use any licence.
- Copyright holder is now AneelllK (LICENSE, app info). The README notes that the SeethruHUD name and icon are trademarks: forks are welcome under the licence but need their own name and icon.
- Spotify is listed as supported in the README (no longer marked beta).
- Release builds use the current GitHub Actions (Node 24).

## 1.0.5 (2026-11-28)

### Fixed

- Reactivity: one step above Default no longer jumps; beat hits now fade in gradually (full strength from about 170 %).
- Rain at a raised Reactivity: the extra downpour now lands on the beat (drops appear in view) instead of half a second later.
- Closing Settings during the guided demo now ends the demo (settings restored, blur removed); before, cut-outs stayed paused until it was reopened.
- Beat detector: hi-hat timing after a kick, a full reset on a new audio source, and safe band limits at low sample rates.
- Debug builds: the reactivity probe timer no longer outlives the overlay.

## 1.0.4 (2026-11-28)

### Added

- **Reactivity** sliders in Settings > Visualization and Settings > Effects: how strongly each follows the music. The default looks exactly like 1.0.3; lower calms it, higher makes it pulse on kicks and snares. Saved in profiles.
- Effects (snow, rain, fireflies) and Aurora respond to a raised Reactivity with stronger beat motion: snow falls faster and gusts, rain thickens and splashes, fireflies flash, aurora ripples. Motion follows the bass and mids; treble only adds shimmer.
- Settings > Visualization > Plugins shows the plugins folder path.
- README: new "Where your files are" section (settings, profiles, plugins, cache, how to reset).
- A new beat detector that reads changes across bass, mids and treble, so loud, compressed songs (where the old bass-only detector missed about half the beats) still drive the visuals when Reactivity is raised. It never fires more than about three times a second, so nothing strobes.

### Fixed

- The guided demo showed no bars, effects or visualizations (since 1.0.2): its full-screen blur counted as one of SeethruHUD's own windows, so "cut out behind Settings" cut out the whole overlay. Cut-outs now pause while the demo runs.

## 1.0.3 (2026-11-27)

### Fixed

- Choosing a profile in Settings now also moves the overlay to that profile's monitor (it did so only from the menu-bar icon).

### Changed

- Clearer permission prompts: each says what the access is for, what happens if you choose Don't Allow, and where to change it later.
- Settings shows an **Open System Settings** button while no system audio arrives, to turn the permission on after a Don't Allow.
- Release builds no longer print routine status lines to the terminal; errors are still printed.
- The release workflow pins every GitHub Action to an exact commit, and Dependabot proposes updates.
- README: browser players, full-screen apps, live window cut-outs and profiles in Highlights; how the DMG is built; the tour works before any permission; the Spotify row is marked beta until tested with a live account; the Automation note says when the tour can start a player.

## 1.0.2 (2026-11-27)

### Added

- Settings > Lyrics > **Find lyrics for**: all players, or music apps only (Apple Music, Spotify, Amazon Music), so browser and video titles are never sent to LRCLIB.
- **Profiles** (Settings > Profile): save the current look (lyrics, visualization, effects, bars and colours, on/off and every option) and the monitor under a name, so one profile can use monitor 1 and another monitor 2 (names are Profile1, Profile2, … by default), and switch between looks in Settings or from the menu-bar icon. A built-in Default plus up to five of your own; past five, saving offers to overwrite one (never Default).
- Menu-bar menu: **Overlay** (on/off) and **Screensaver** replace the Mode submenu (Off / Lyrics / Screensaver), and a **Profile** submenu picks a profile.
- The Settings window shows the app version next to its title.
- The overlay is cut out behind the SeethruHUD Settings window, so settings are easy to read while you change them. It is the first, ticked row of the skip list in Settings > Over other apps; untick it to draw over Settings again. (Not during the tour or the screensaver.)
- Guided tour: starts on **My music** when something is already playing; the Visualizations step ends on a faint Nebula (18 %).
- Guided tour: the Skip button is red, and Next turns green and pulses when a step has waited a few seconds.
- Guided tour: pick **My music** to tour with your own player instead of the demo song; if nothing plays yet, the card offers to shuffle your Apple Music library or resume Spotify (only on your click).

### Changed

- Apple Music and Spotify: fixed lines that showed again a moment after being replaced. Between polls the app re-sent the last playback position without moving it on, so the lyrics clock jumped back about a second every other second (this also made lyrics feel late).
- Spectrum bars use a canvas only as big as the bars' strip instead of the whole screen, which lowers GPU work and memory.
- A browser or video track with no lyrics match shows a small "Lyrics not found" instead of its title.
- Lyrics appear a moment earlier (0.2 s by default), so each line is readable as it is sung. Adjust it in Settings > Lyrics > **Lyrics early by** (0.3 s late to 0.6 s early).
- One or two cells of the 9-grid: long lines may use smaller text, and the previous line clears quickly, so lines no longer draw over each other.

### Security

- Strict Content Security Policy for both windows, and narrower window permissions for the overlay.
- Album-art temp files live in a private folder in the app's cache.
- Test and recording hooks are switched off in release builds.

## 1.0.1 (2026-11-19)

Documentation release. The app is the same as 1.0.0.

### Changed

- README: download and install steps moved to the top, with the Privacy & Security steps for an unsigned build.
- README: desktop screenshots, and a gallery of screensaver GIFs for visualizations and for fireflies, snow and rain.
- GIFs re-encoded at 960 px to make them smaller.

## 1.0.0 (2026-11-18)

First release.

### Added

- Synced lyrics, word by word, from [LRCLIB](https://lrclib.net), placed anywhere on the screen.
- Visualizations: Nebula, Star trail and Aurora, plus shader plugins. Two samples ship with the app: Plasma dome and Pulse rings.
- Effects: Snow, Rain and Fireflies.
- Spectrum bars along up to two screen edges, with five response styles and peak caps.
- Colour themes, album-art colours and four palettes.
- Screensaver mode, with the song title, that can start by itself when you are idle.
- Choose which monitor shows the overlay.
- Click-through overlay, with a skip list for apps you pick.
- Global keyboard shortcuts.
- A guided tour with a built-in song.
- System audio is captured with a Core Audio process tap, so no BlackHole or other audio driver is needed.
- Now-playing information from Apple Music, Spotify (desktop app), Safari, QuickTime and other apps that publish to macOS Now Playing.

### Known limitations

- Apple Silicon and macOS 14.2 or later only.
- The app is not notarised by Apple, so the first open needs the steps in the [README](README.md#install).
- Native glass lyrics are experimental and need macOS 26.
