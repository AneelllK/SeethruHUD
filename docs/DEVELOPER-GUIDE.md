# SeethruHUD: developer guide

A contributor guide for the code as it is today. If this file and the source disagree, the source wins; please fix the guide. For the design diagrams read [ARCHITECTURE.md](ARCHITECTURE.md), for custom visualizations read [plugins/README.md](plugins/README.md), and for planned work see [../ROADMAP.md](../ROADMAP.md).

## 1. What it is

SeethruHUD is a macOS (Apple Silicon or Intel, 14.2 or later) menu-bar app that draws a full-screen, transparent, click-through overlay (the "HUD") over the desktop. The overlay shows kinetic synced lyrics (from LRCLIB) for the track that is playing, one audio-reactive visualization (Nebula, Star trail, Aurora or a shader plugin), an optional particle effect, and spectrum bars. A separate Settings window (`main`) controls everything, and a screensaver mode shows the same view on black. Audio comes from a Core Audio process tap, so no virtual audio driver is needed.

## 2. Prerequisites and commands

Prerequisites: Mac (Apple Silicon or Intel) with macOS 14.2+, Xcode Command Line Tools, Node, pnpm, and Rust via rustup. Homebrew's `rustup` is keg-only, so `cargo` is not on `PATH` after installing it. Add it once:

```sh
export PATH="/opt/homebrew/opt/rustup/bin:$PATH"   # put this in ~/.zshrc
rustup default stable
```

| Task | Command |
|---|---|
| Install JS dependencies | `pnpm install` |
| Run the app (Vite on :1420, hot reload; Rust edits rebuild and restart) | `pnpm tauri dev` |
| Type-check and unit tests | `pnpm typecheck && pnpm test` |
| Rust tests | `(cd src-tauri && cargo test)` |
| Frontend production build only | `pnpm build` (`tsc --noEmit` then `vite build` into `dist/`) |
| Release bundle (this Mac's architecture) | `pnpm tauri build --bundles app,dmg` |
| Release bundles as published (needs `rustup target add aarch64-apple-darwin x86_64-apple-darwin`) | `pnpm tauri build --target aarch64-apple-darwin --bundles app,dmg` and `pnpm tauri build --target universal-apple-darwin --bundles app,dmg` |

- The first `pnpm tauri dev` compiles every Rust crate and takes several minutes; later restarts are much faster. `touch src-tauri/src/lib.rs` forces a Rust rebuild and restart.
- `pnpm tauri build` runs `pnpm build` first and also builds the MediaRemote helper (`src-tauri/build.rs` runs `helpers/mediaremote/build.sh`). If the helper fails to build, the app still builds but loses browser and Amazon Music now-playing.
- Bundles land in `src-tauri/target/release/bundle/macos/SeethruHUD.app` and `src-tauri/target/release/bundle/dmg/SeethruHUD_<version>_<arch>.dmg`, where `<arch>` is `aarch64` on Apple Silicon and `x64` on Intel. With `--target`, they land in `src-tauri/target/<target>/release/bundle/` instead, and the universal DMG is named `SeethruHUD_<version>_universal.dmg`. The release workflow publishes these two as `SeethruHUD_AppleSilicon.dmg` and `SeethruHUD_Universal.dmg` (fixed names, so the README buttons can link to `releases/latest/download/<name>`). They are ad-hoc signed (`bundle.macOS.signingIdentity` is `"-"`) and not notarised, so a copy that arrives with the quarantine flag needs the Gatekeeper steps in the [README](../README.md#install).
- Bundle identifier `com.seethruhud.app` (the early builds used `com.audiovisualizer.direct`; `src-tauri/src/migrate.rs` copies their `state.json`, `display.json`, plugins and web-view storage on the first launch of the real app, never for test builds with another identifier), product name `SeethruHUD`. Rust-owned state lives in `~/Library/Application Support/com.seethruhud.app/` (`state.json`, `display.json`, and the `plugins/` folder). The webview's `localStorage` is stored by WebKit under the same identifier.
- Tee the dev run so you can read it later: `mkdir -p .debug && pnpm tauri dev 2>&1 | tee .debug/app.log` (`.debug/` is git-ignored). "The log" below means this output.
- Browser preview without Tauri: `pnpm dev`, then open `http://localhost:1420/?view=hud&mode=screensaver` (HUD with a fake track), `?view=main` (settings), or `?view=weather&effect=<id>` (one effect). In a plain browser `inTauri` is false, Tauri calls are no-ops and the audio is the synthetic beat.
- `debugLog()` (frontend) and the Rust `log_line` command print to the terminal prefixed with the window label (`[hud]`, `[main]`). Both are no-ops in release builds.

## 3. Architecture and directory map

[ARCHITECTURE.md](ARCHITECTURE.md) has the diagrams. In short: the Rust core owns the tray, global shortcuts, windows, mode state, audio tap and now-playing; one React bundle renders two windows, chosen by window label in `src/main.tsx` (`main` is the Settings window, `hud` is the overlay). The overlay window exists only while the mode is not `off` (Rust destroys it otherwise). Audio is analysed in the webview with Web Audio, and now-playing and lyrics reach the HUD through the `apple-music-sync` event and LRCLIB.

### src/ (frontend)

| Path | What it does |
|---|---|
| `main.tsx`, `App.tsx` | Entry (lazy view per window label) and the Settings window layout |
| `lib/tauri.ts` | The single Tauri bridge: `invoke` wrappers, event names, `windowLabel`, `debugLog`, `inTauri`, browser stand-ins |
| `lib/artwork.ts` | Album art to a colour palette (k-means) |
| `lib/shaderPlugins.ts` | Plugin list and compile status, open folder, reload |
| `audio/` | `AudioEngine` (analyser, source switching, rAF loop plus timer watchdog), band maths, `reactive.ts` (auto-gain, sensitivity, beat), synthetic test beat, system-audio feed, source preference |
| `hooks/` | `useAudioEngine` (Settings window's engine and device list), `useAppleMusic` (`apple-music-sync` listener and position clock) |
| `components/`, `components/settings/` | Settings UI: one `*Section.tsx` per card (Mode, Colours, Lyrics, Visualization, Effects, Bars, Screensaver, Shortcuts, App filter), shared `ToggleSection`, `OptionSliders` |
| `settings/` | `hudSettings.ts` (type, `RANGES`, `DEFAULTS`, `sanitize`, `migrateLegacy`, storage and sync), `featureTypes.ts` (ids and labels), `colors.ts` (colour sources, `resolveTheme`), `featureFlip.ts` (toggle logic), `shortcuts.ts`, `useMode.ts` |
| `visuals/` | Registry of visualizations and effects (`registry.ts`), built-in registrations (`builtins.tsx`), shader-plugin registration (`pluginVisual.tsx`, `pluginShader.ts`) |
| `hud/` | The overlay: `HudApp.tsx` (mode and toggle handling, lyric timer, layer stack), layers (`BarsLayer`, `WeatherLayer`, `AuroraLayer`, `WarpLayer`, `AmbientLayer` for the Nebula, `ShaderPluginLayer`), `LayerBoundary` (a failing layer is skipped, lyrics stay), `usePulseDriver` (owns the HUD audio engine, fans frames out, writes `--pulse`/`--punch`/`--treble` CSS variables), `kinetic.ts` and `KineticLine.tsx` (lyric layout and animation), `region.ts` (lyric region maths), glass and lyric-material helpers, `Screensaver.tsx`, `useAudioSelfHeal.ts` and `audioWatchdog.ts` (restart the engine after sustained silence while music plays), `useSuppressed.ts` and `useExclusions.ts` (skip-list events), `demo.ts` and `demoSource.ts` (tour demo songs) |
| `hud/bars/`, `hud/weather/`, `hud/warp/` | Bars (response modes, layout, paint, glow), snow/rain/fireflies/aurora internals, Star trail motion |
| `lyrics/` | `lrc.ts` (LRC parser), `lrclib.ts` (lookup chain and cache), `emphasis.ts` (hero-word analysis) |
| `visualizer/` | `themes.ts` (colour themes), `core/` (three.js runtime, band processor, Nebula scene), loaded only while the Nebula is on |
| `tour/` | Guided tour: `steps.ts` (script), `machine.ts` (state), `runner.ts`, `useTour.ts`, `TourOverlay.tsx`, `FakePointer.tsx`, `snapshot.ts` (saves and restores the user's settings around the tour) |

### src-tauri/ (Rust)

| File | What it does |
|---|---|
| `lib.rs` | Builder: global-shortcut plugin, setup order, close-to-hide for `main`, Dock-click shows Settings, command list |
| `mode.rs` | Mode state machine (`off`, `lyrics`, `screensaver`), `state.json`, global shortcuts, pending-feature hand-over to a newly opened HUD |
| `windows.rs` | Creates and destroys the HUD window, window levels and collection behaviour, Dock/menu-bar cover for the screensaver, `AV_HUD_SETTINGS` seeding |
| `display.rs` | Which monitor the HUD covers; choice saved in `display.json` |
| `systap.rs`, `system_audio.rs` | Core Audio process tap (symbols resolved with `dlsym`, so the app still launches below macOS 14.2) and the PCM channel to the webview |
| `music.rs` | `osascript` poller for Apple Music and Spotify, helper process for system Now Playing, artwork, the `apple-music-sync` event |
| `now_playing.rs` | Pure logic for the system Now Playing source (helper JSON lines, merging, position extrapolation, source choice) |
| `helpers/mediaremote/` | Vendored `ungive/mediaremote-adapter` (BSD-3, see its `NOTICE.md`); bundled as a resource and used to read Now Playing from browsers, Amazon Music and other apps |
| `appfilter.rs` | Per-app rules: show over other apps' full-screen windows, and the skip list in `hide_all` mode (HUD alpha 0 while a skipped app is frontmost) |
| `exclusions.rs` | Skip list in `cutout` mode: tracks skipped apps' window rectangles via `CGWindowListCopyWindowInfo` and emits them so the overlay is cut out behind them |
| `idle.rs` | Starts the app's own screensaver after N idle minutes (0 = off) and ends it on input |
| `tour.rs` | Native part of the guided tour: blurred backdrop panel, centre Settings, switch the HUD to the demo song, "tour seen" flag |
| `plugins.rs` | Shader plugin folder: seed examples on first launch, scan, validate, watch (see `plugins/CONTRACT.md`) |
| `glass.rs` | Experimental native glass (`NSGlassEffectView`, macOS 26+) masked to the lyric letters |
| `tray.rs` | Menu-bar icon and menu: Overlay (on/off), Screensaver, Profile submenu (list pushed by the windows via `set_menu_profiles`; a click emits `apply-profile` and is kept for `take_pending_profile`), Settings, Take the tour, Quit |
| `telemetry.rs` | `[fft]` console readout, `log_line`, debug-only snapshot saver (local stdout and files only; no network) |

Other: `plugins-examples/` (example shader plugins seeded on first launch), `public/demo/` (tour songs).

## 4. Contracts

### Tauri commands

Registered in `src-tauri/src/lib.rs`; the frontend calls them only through `src/lib/tauri.ts` (plus `shaderPlugins.ts` and `systemAudio.ts`).

| Command | Purpose |
|---|---|
| `current_mode`, `set_mode`, `toggle_screensaver` | Read or change the mode (`set_mode` also accepts the legacy `"ambient"`, mapped to `lyrics`) |
| `take_pending_feature` | A feature shortcut pressed while the overlay was off: returns `lyrics`, `bars`, `nebula` or `effects` once, then clears it |
| `get_shortcuts`, `set_shortcut` | Read and rebind the six global shortcuts (errors on unknown action, invalid or duplicate accelerator, registration failure) |
| `get_hud_shortcut`, `set_hud_shortcut` | Legacy aliases for the `hud` shortcut; not called by the frontend |
| `get_cover_dock`, `set_cover_dock` | Screensaver covers the Dock and menu bar |
| `list_displays`, `get_display`, `set_display` | Monitor list and the saved choice (`null` = primary) |
| `system_audio_status`, `system_audio_start(onData: Channel)`, `system_audio_stop(channelId)` | Core Audio tap: support and running state, stream mono f32 PCM chunks (about 20 ms), unsubscribe (the tap stops with its last subscriber) |
| `get_app_filter`, `set_fullscreen_apps`, `set_skip_apps`, `set_skip_mode`, `list_running_apps` | Over-other-apps settings: full-screen visibility, skip list (bundle ids), mode `cutout` or `hide_all`, running apps with a Dock icon |
| `get_exclusions` | Current cut-out rectangles in HUD-local points (the HUD also receives them as an event) |
| `get_idle_saver_min`, `set_idle_saver_min` | Idle screensaver delay in minutes (0 = off) |
| `tour_backdrop(show)`, `tour_center_settings`, `tour_demo(on, track)`, `get_tour_seen`, `set_tour_seen` | Guided-tour support |
| `current_artwork` | 96 px artwork `{key, mime, data_base64}` of the current track, or null; cached per track, never launches a player |
| `lyric_glass_supported`, `set_lyric_glass_mask` | Experimental native glass: capability check; PNG word mask as the raw request body with rect and strength in headers |
| `list_shader_plugins`, `open_plugins_folder` | Validated plugin list (creates and seeds the folder on first use); reveal the folder in Finder |
| `log_telemetry`, `log_line`, `save_snapshot` | Diagnostics (`log_line` and `save_snapshot` work in debug builds only) |
| `toggle_window`, `open_windows` | Legacy window helpers; not called by the frontend |

### Events

| Event | From | Payload |
|---|---|---|
| `apple-music-sync` | Rust poller, every poll | `{status: PLAYING\|PAUSED\|NOT_RUNNING\|ERROR, source: music\|spotify\|browser\|amazon\|other\|none, track, artist, album, duration_sec, position_sec, error?, app?, position_known?}` |
| `mode-changed` | Rust | `{mode}` |
| `toggle-feature` | Rust, on a feature shortcut while the mode is not `off` | `{feature}`; handled only by the HUD so each press fires once |
| `hud-suppressed` | Rust (`appfilter.rs`) | `{on: bool}`: the HUD is hidden because a skipped app is frontmost (hide-all mode); the HUD stops rendering |
| `hud-exclusions` | Rust (`exclusions.rs`) | Array of `{x, y, w, h}` in HUD-local CSS px; empty means no hole; emitted only when the list changes |
| `shader-plugins-changed` | Rust plugin watcher (polls every 2 s) | none; `lib/shaderPlugins.ts` re-lists |
| `tour-start` | Rust, tray item "Take the tour" | `{}`, to the Settings window |
| `apply-profile` | Rust, tray Profile submenu | `{ id }`; any awake window applies it (`src/settings/profileMenu.ts`) |
| `tour-demo` | Rust (`tour_demo`) | `{on, track}`, to the HUD: switch to or from a bundled demo song |
| `settings-changed` | Frontend to frontend (via `emit`) | Partial `HudSettings`, sanitised on receipt |
| `shader-plugin-compile-status` | Frontend to frontend | none; windows re-read the status from `localStorage` |
| `window-toggled`, `open-settings` | Rust | Emitted, but no frontend listener |

### state.json (Rust, `mode.rs` `Persisted`)

`mode`, `last_active_mode`, `shortcuts.{hud,saver,lyrics,bars,nebula,effects}.{enabled, accelerator}`, `cover_dock` (default true), `tour_seen` (a fresh install starts false; an existing file without the field counts as seen), `fullscreen_apps` (default true), `skip_apps` (bundle ids, sorted and deduped), `skip_mode` (`cutout` default, or `hide_all`), `idle_saver_min` (default 0), `cut_out_settings` (default true: the overlay is cut out behind this app's Settings window in lyrics mode, outside the tour; `exclusions.rs` `own_wanted`). Legacy `shortcut_enabled` and `shortcut_accelerator` are read for migration and never written. Corrupt or partial files fall back to defaults. The saved `mode` is ignored at launch: the app always starts in `lyrics` (see `AV_OPEN` in section 8). Default shortcuts, all enabled: overlay `Ctrl+Alt+Cmd+L`, screensaver `S`, lyrics `Y`, bars `B`, Visualization `N`, effects `E`. A shortcut that fails to register at start is disabled and saved as such.

### localStorage (shared by both windows)

| Key | Content |
|---|---|
| `audiovisualizer.hud.settings` | JSON of all `HudSettings`; the source of truth |
| `audiovisualizer.profiles` | Saved profiles `{profiles: [{id, name, look, display?}], activeId}` (`display`: monitor id, null = primary, missing = leave as is) (Settings window only). A look is the `LOOK_KEYS` subset of `HudSettings` (`src/settings/profiles.ts`); Default is built in, max 5 user profiles |
| `audiovisualizer.hud.fontScale`, `audiovisualizer.hud.opacity` | Legacy numbers, read once for migration |
| `audiovisualizer.source` | `"system"`, `"device"` or `"synthetic"` audio source preference |
| `audiovisualizer.lyrics.cache` | LRU array (max 40) of lyric lookups; "no lyrics" results expire after 24 h |
| `audiovisualizer.shaderPlugins.compile` | Shader plugin compile status shared between windows |
| `audiovisualizer.tour.demo` | Settings-to-HUD demo flag `{on, track, ts}`; ignored when older than 8 s |
| `audiovisualizer.tour.snapshot` | The user's settings and mode saved while the tour runs, restored when it ends |

### HudSettings

Defined in `src/settings/hudSettings.ts` (type, `RANGES`, `DEFAULTS`) with ids and labels in `featureTypes.ts`. Defaults below are for a fresh install.

| Group | Fields (default) |
|---|---|
| Lyrics | `lyricsVisible` (true), `hudOpacity` 0.05-1 (0.5), `hudFontScale` 0.3-1.5 (0.4), `hudFont` (condensed; macOS-bundled fonts only), `hudHollow` (false), `lyricMaterial` solid/frosted/clear/liquid/native-glass (solid), `lyricGlassStrength` 0-1 (0.6), `lyricsRegion` `{grid: full\|2x2\|3x3, cells[]}` (2x2, cells `[0,1]`), `titlePosition` corner (bottom-left), `lyricsLeadSec` -0.3 to 0.6 s (0.2; lines show this early), `lyricsLookup` all/music-apps (all; `src/hud/lyricsPolicy.ts`: non-music-app tracks only show their title after an LRCLIB match) |
| Visualization | `visual` off/nebula/warp/aurora/`plugin:<id>` (off), `visualLast` (nebula), `visualOpacity` 0.05-1 (0.6), `nebulaEdgeFocus` 0-1 (0.25), `pluginParams` `{pluginId: {paramId: number}}` (`{}`; max 64 plugins x 8 params, clamped to the manifest range), `autoGain` (true), `sensitivity` 0.25-4 (1) |
| Effects | `effect` off/snow/rain/fireflies (fireflies), `effectLast`, `effectOpacity` 0.05-1 (0.6), `effectIntensity` 0.5-3 (2) |
| Bars | `barSides` subset of bottom/top/left/right, max 2, empty = off (`["bottom"]`), `barSidesLast`, `barDepth` 0.05-0.5 (0.2), `barSpan` 0.3-1 (1), `barResponse` balanced/weighted/spectrum/wave/mirror (spectrum), `barPeaks` (true), `barsOpacity` 0.05-1 (0.2) |
| Colours | `colors` `{global, visual, effects, bars, lyrics}`: a source (`aurora`, `ember`, `orchid`, `glacier`, `forest`, `album`, `album-multi`, `palette-1`..`palette-4`) or `"match"` (lyrics also `"classic"`); default global `palette-2`, targets `match` |
| Screensaver | `saverTitleCorner` (bottom-left), `saverTitleAutoHide` (true), `saverTitleHideAfter` 3-30 s (8) |
| Legacy | `theme`, `barColor`, `lyricColor`: read only by the one-time migration into `colors` |

Sync model: there is no Rust-side settings store. Every edit is merged onto the freshly read `localStorage` value, saved, and broadcast on `settings-changed`; windows also re-read on show/focus and on the `storage` event, because the hidden Settings window is suspended and misses events. Shortcut toggles read the stored value at press time. Only mode, shortcuts and the Rust-owned fields above live in `state.json`.

## 5. Modes and shortcuts

- Modes: `off` (HUD window destroyed, player polling paused), `lyrics`, `screensaver` (same view on opaque black, click to exit, optionally covering the Dock and menu bar). `mode.rs` `apply()` persists, applies the windows and emits `mode-changed`; the HUD is click-through except in the screensaver.
- The overlay shortcut toggles `off` and `lyrics`; the screensaver shortcut returns to the mode it was entered from. Feature shortcuts (lyrics, bars, Visualization, effects) flip that feature; pressed while the mode is `off` they open the overlay and switch the feature on (Rust keeps it as the pending feature and the new HUD calls `take_pending_feature`).
- Shortcut presets in Settings are `Ctrl+Alt+Cmd+<key>`, `Ctrl+Alt+<key>` and `Ctrl+Shift+<key>`. `Cmd+Shift` and `Cmd+Alt` letters are left out on purpose because they clash with Chrome and macOS. `mode.rs` `LEGACY_DEFAULTS` upgrades accelerators that exactly equal the first release's defaults; custom values are left alone.
- Toggle logic is the pure `src/settings/featureFlip.ts`, shared by the shortcuts and the Settings section switches; each flip restores the remembered `visualLast`, `effectLast` or `barSidesLast`.
- Idle screensaver (`idle.rs`): after the configured idle minutes the app starts its own screensaver; input ends it only if the idle timer started it.
- Skip list: `hide_all` hides the whole HUD (alpha 0, a `hud-suppressed` event so layers stop drawing) while a skipped app is frontmost; `cutout` keeps the HUD up and cuts it out behind the skipped apps' windows. Neither applies in the screensaver, while the tour runs, or while the overlay is off.

## 6. Settings and migration rules

- Never remove or repurpose a stored field or id without a migration. Old `localStorage` blobs and `state.json` files must keep loading: unknown keys are ignored, missing keys take the defaults, and `sanitize()` clamps and validates everything on load and on every received patch.
- `migrateLegacy()` upgrades older shapes only for fields whose new counterpart is absent, and never writes back until the next edit. Examples: the old `nebula`/`weather`/`journey` layer flags become `visual` and `effect`; `bars` becomes `barSides`; a legacy `lyricGlass: true` becomes `lyricMaterial: "liquid"`; `theme`/`barColor`/`lyricColor` become `colors` (`migrateColors`).
- Defaults only apply to keys missing from a store, so changing a default never changes an existing user's look.
- In Rust, a new `Persisted` field needs a serde default so old `state.json` files load, and a test for the old-file case (see the existing tests in `mode.rs`).

## 7. How to add things

**A visualization.** Write a component taking `VisualProps` (`opacity`, resolved `theme`, `bus` of conditioned audio frames, `settings`, optional `params`). Register it in `src/visuals/builtins.tsx` with `registerVisual({id, label, kind: "visual", component, options?})`, loading it with `React.lazy` so only the active one is fetched. Add the id to `BuiltinVisual` and `VISUALS` in `featureTypes.ts` (and to `sanitize` if it validates ids), and add any new setting as in the last item below. Follow the rules in section 10.

**An effect.** Same as a visualization with `kind: "effect"`. Snow, rain and fireflies share one component (`WeatherLayer`) via `params`, so switching between them keeps the layer mounted and cross-fades. Add the id to `Effect` and `EFFECTS`.

**A shader plugin.** No app code: a folder with `manifest.json` and a GLSL ES 3.00 fragment shader in the plugins folder. See [plugins/README.md](plugins/README.md) and the exact rules in [plugins/CONTRACT.md](plugins/CONTRACT.md). Plugins are listed by `plugins.rs`, registered by `visuals/pluginVisual.tsx` and drawn by `hud/ShaderPluginLayer.tsx`. To ship an example, add it to `plugins-examples/` (seeded only when the plugins folder is first created).

**A setting.** In `hudSettings.ts`: add the field to `HudSettings`, `RANGES` (if numeric) and `DEFAULTS`; handle it in `sanitize()` (and `sameSettings` if it is not a primitive); add the control in the right `components/settings/*Section.tsx`; read it where it takes effect through refs, not React state per frame; add a case to `hudSettings.test.ts`. A setting Rust must know about goes into `Persisted` and gets a command pair in `lib.rs`, a wrapper in `lib/tauri.ts` with a browser fallback, and a contract entry in section 4.

**A Tauri command.** Define the name, arguments, return value and error strings first, implement it in Rust, add it to `generate_handler!` in `lib.rs`, wrap it in `lib/tauri.ts` (every `invoke` and `listen` lives there and degrades to a no-op in a browser), and update section 4. The `capabilities/default.json` file lists the permissions for the `main` and `hud` windows; a new window label needs an entry there.

## 8. Testing

- `pnpm test` runs Vitest. The 35 test files sit beside the code (`*.test.ts`) and cover pure logic: audio conditioning, lyrics parsing and emphasis, region and bar maths, settings sanitising and migration, colours, shortcuts, the tour machine and runner, exclusion clipping, glass maths, plugin validation. `cargo test` covers the Rust modules (mode and shortcut migration, display matching, plugins validation, now-playing merging, music parsing, skip-list and exclusion logic, idle decisions, glass encoding). Add a test with every change to that logic.
- Whatever draws on screen needs a look at the real overlay as well; tests and the browser preview do not prove it.

Environment hooks, read by the Rust side at start-up (debug aids; set them on the `pnpm tauri dev` command line). Only debug builds read them. The shipped release build ignores them all; a release build made with `--features test-hooks` (the recording kit in `scripts/record/`) reads them, but the self-tests (`AV_GLASS_TEST`, `AV_TOUR_TEST`, `AV_SKIP_*`, `AV_UI_TEST`, `AV_APPFILTER_TEST`) run in debug builds only:

| Variable | Effect |
|---|---|
| `AV_OPEN` | Comma list. `saver` starts in the screensaver, `off` starts with nothing on screen; anything else (including `hud`) is the default, Lyrics mode |
| `AV_HUD_SETTINGS='<json>'` | Seeds the HUD's `audiovisualizer.hud.settings` before it loads (`windows.rs`) |
| `AV_GLASS_TEST=1` | Native glass self-test: shows a static "GLASS" mask 2 s after launch, moves it at 4 s, hides it at 6 s |
| `AV_TOUR_TEST=1` | Tour self-test: centres Settings, shows the backdrop, switches the demo song on and off, logging each step |
| `AV_SKIP_TEST=<bundle id>` | Adds that app to the skip list 4 s after start |
| `AV_SKIP_MODE_TEST=cutout\|hide_all` | With `AV_SKIP_TEST`, picks the skip mode |
| `AV_SKIP_TEST_REMOVE_AFTER=<s>` | With `AV_SKIP_TEST`, removes the app again after this many seconds and re-reads `state.json` |
| `AV_UI_TEST=<app name fragment>` | Drives the Settings UI's skip-list checkbox for that app with DOM clicks and logs the backend state |
| `AV_APPFILTER_TEST=1` | Flips the full-screen-apps setting off at 10 s and on at 20 s |
| `AV_IDLE_TEST_SECS=<n>` | Overrides the idle-screensaver threshold with `n` seconds |
| `AV_MEDIAREMOTE_DIR=<dir>` | Debug builds only: use another build of the MediaRemote helper |

Inspecting the overlay without disturbing the desktop: the HUD is an ordinary window, so ask the window server about it instead of taking screenshots or moving windows. `CGWindowListCopyWindowInfo` needs no permission for bounds, layer and alpha. For example, with a few lines of Swift (`swift file.swift`):

```swift
import CoreGraphics
let all = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as! [[String: Any]]
for w in all where (w[kCGWindowOwnerName as String] as? String)?.contains("SeethruHUD") == true {
    print(w[kCGWindowNumber as String]!, w[kCGWindowLayer as String]!, w[kCGWindowBounds as String]!, w[kCGWindowAlpha as String]!, w[kCGWindowIsOnscreen as String] ?? "")
}
```

The window's owner process is named `SeethruHUD` in a release build and the Cargo binary name (`audio-visualizer`) under `pnpm tauri dev`; adjust the filter. Alpha 0 means hidden by the skip list, a window level of 1000 (the layer field) means the screensaver cover is active, and no window means the mode is `off`. `scripts/fullscreen-test.swift` opens a window in its own full-screen Space to test that the overlay shows over full-screen apps, and `scripts/shot.sh` takes a shrunk screenshot of the main display.

## 9. Debugging tips

Log prefixes in the dev output: `[mode]`, `[window]`, `[tray]`, `[shortcut]`, `[display]`, `[system-audio]`, `[plugins]`, `[appfilter]`, `[exclusions]`, `[idle]`, `[tour]`, `[now-playing]`, `[music]` (every poll in debug builds), `[fft]` (Settings window's 1 Hz band readout, only while it is visible), `[hud]` and `[main]` (frontend `debugLog`).

- `[hud] audio: raw a/b/c -> out a/b/c ... src=...` every 5 s shows the capture source and levels. All zeros while music plays means no signal: check System Settings > Privacy & Security > Screen & System Audio Recording (a denied tap delivers silence rather than an error).
- `[hud] ambient: canvas WxH nonzero=n/5` is a `readPixels` probe of the Nebula; `nonzero=0` means nothing is drawn.
- `[main|hud] JS error` and `Unhandled rejection` lines are forwarded window errors. A "Rendered more hooks" error right after editing a hook is a hot-reload artefact; restart to confirm.
- A shortcut that does nothing usually failed to register (`[shortcut] could not register ...`) or the mode is `off`.
- Do not use synthetic keystrokes to test global shortcuts: posting key events needs Accessibility permission. Test the shortcut logic through unit tests and `set_mode`/`toggle-feature` paths instead.
- Only one build with a given bundle id should run at a time. Two copies share `state.json` and the same default global shortcuts, so the second cannot register them and disables its own. Do not run a release build next to `pnpm tauri dev`.
- To test a release build beside your dev setup, build an isolated copy with its own identifier (and so its own `state.json` and `localStorage`):
  `pnpm tauri build --bundles app --config '{"identifier":"com.example.test","productName":"Test"}'`
  It still uses the same default shortcuts, so quit the other copy while you test it.
- Inspect the lyrics cache in the webview console with `localStorage.getItem("audiovisualizer.lyrics.cache")`.
- A System Audio Recording or Automation prompt that was missed or denied is changed under System Settings > Privacy & Security (Automation for Music and Spotify; the poller reports error -1743 when denied).

## 10. Gotchas

- **Photosensitivity.** Nothing may change full-screen brightness faster than about 3 Hz. Ease every transient (attack of about 25 ms at the quickest), cap flashes, no strobes or hard cuts to white. Shader plugins follow the same rule (see the plugin guide).
- **No per-frame allocation in layers.** Pre-allocate typed arrays and pre-render sprites; the pulse driver and the bar and effect layers allocate nothing per frame. Do not set React state per audio frame; write CSS variables or refs, change-gated.
- **rAF plus timer watchdog.** WebKit can withhold animation frames from an overlay window. Layers that must keep moving (`AudioEngine`, `AmbientLayer`, `BarsLayer`, `WeatherLayer`) run their own `requestAnimationFrame` loop plus a `setInterval` watchdog that ticks at a reduced rate when frames stall. The HUD window has `backgroundThrottling: "disabled"`; the Settings window has `"suspend"` and parks its audio engine while hidden.
- **Canvas resolution.** Size canvases with `fitCanvas` (`hud/canvas.ts`): backing store at `min(devicePixelRatio, 2)`, context pre-scaled so layers draw in CSS pixels.
- **Lazy loading.** Each layer is `React.lazy`, and three.js is a further dynamic import inside `AmbientLayer`. Keep three.js out of the Settings window bundle.
- **Ids kept for saved-state compatibility.** The visualization id `warp` is the Star trail. The shortcut action `nebula` is the Visualization toggle. The `hud` shortcut action is the overlay on/off. Do not rename them; change only the labels.
- **Dock and activation policy.** The app runs as a menu-bar app (`LSUIElement`). With "show over full-screen apps" off it switches to a regular app, which shows a Dock icon; a Dock click or reopening from Finder shows Settings.
- **Native glass is experimental** and macOS 26+ only; elsewhere the CSS Liquid material is shown. The mask is a snapshot, so the words are kept static for that material.
- **Hidden-window rules.** The skip list never hides the HUD while this app itself is frontmost, so the Settings window stays usable.

## 11. Replacing the guided-tour demo tracks

The tour plays a bundled song through an `<audio>` element feeding the HUD's audio engine (no system-audio permission needed), takes lyrics from a bundled LRC file (never LRCLIB), and shows its title, artist and cover.

- Files in `public/demo/`: `original.m4a`, `original.lrc`, `original-cover.png` and `cc0.m4a`, `cc0.lrc`, `cc0-cover.png`. Licences and sources are recorded in `public/demo/LICENSE.txt`.
- Declaration: `DEMO_TRACKS` in `src/hud/demo.ts`. Each entry has `id`, `title`, `artist`, `label` (the button text in the tour card), `audioUrl`, `lrcUrl`, `coverUrl` and `durationSec`. `DemoTrackId` and `toDemoTrackId` restrict the ids to the declared set; a new track means extending those too.
- Selection: `src/hud/demoSource.ts` loads the LRC, decodes the cover for the album-colour sources and plays the audio looped (`el.loop = true`); the track id travels in the `tour-demo` event and the `audiovisualizer.tour.demo` flag. `src/tour/useTour.ts` and `src/tour/TourOverlay.tsx` read `DEMO_TRACKS` to offer the track switch.
- Provenance: the tour tracks and their cover images were made with project tooling that is not part of this repository. The sources and licences are in `public/demo/LICENSE.txt`.
- LRC format: one timed line per row, `[mm:ss.xx]text`, with optional `[ti:]`, `[ar:]`, `[al:]` tags. An empty text after a timestamp marks a gap. Time lines against the music, not the video of the tour.
- Duration: keep tracks near 76 s. `durationSec` is used for the HUD's wall-clock fallback (position modulo duration) when the audio element is not playing, and the loop length is the audio file's own. Nothing in `src/tour` depends on the song length (steps wait for the user), but a very short loop makes the lyrics repeat quickly.
- Rights: only add a track you have the right to redistribute (your own work, or a licence such as CC0 or CC-BY that allows it), and add its title, author, source URL, licence and any changes to `public/demo/LICENSE.txt` in the same change.
- Test: rebuild (`pnpm tauri dev`, or a release build) and run **Take the tour** from the menu-bar icon (or Settings), switching between tracks. `AV_TOUR_TEST=1` exercises the native demo switch without the tour UI.
