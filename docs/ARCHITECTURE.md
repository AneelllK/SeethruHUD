# SeethruHUD: architecture

SeethruHUD is a macOS menu-bar app built with Tauri 2. The Rust core owns OS integration (tray, shortcuts, windows, audio taps, now-playing). A React/TypeScript webview renders the HUD and the Settings window. The diagrams below show the current design.

## 1. System context

```mermaid
flowchart LR
    user["User"]
    tray["Menu-bar tray (tray.rs)"]
    keys["Global shortcuts (mode.rs)"]
    settings["Settings window (React, App.tsx)"]
    core["Rust core (src-tauri)"]
    os["OS services: Core Audio tap, osascript, MediaRemote helper, NSWindow, NSGlassEffectView"]
    net["Network: LRC lyrics"]
    hud["HUD webview (full-screen, transparent, click-through)"]
    screen["What the user sees: visuals, lyrics, artwork, glass glyphs"]
    state["state.json, display.json, localStorage"]

    user --> tray
    user --> keys
    user --> settings
    tray --> core
    keys --> core
    settings --> core
    core --> os
    core --> net
    core --> state
    core --> hud
    os --> core
    hud --> screen
    screen --> user
```

The tray switches the overlay and screensaver, picks a profile, and offers "Take the tour". Shortcuts drive the mode state machine (hud, saver, lyrics, bars, nebula, effects). The Settings window stores preferences in the browser-side `hudSettings.ts` store and in `localStorage`. The Rust core persists mode and display state under `~/Library/Application Support/com.seethruhud.app/`.

## 2. Audio and now-playing pipeline

```mermaid
flowchart TB
    subgraph sources["Sources"]
        tap["Core Audio process tap (macOS 14.2+, systap.rs via dlsym)"]
        music["Apple Music / Spotify (AppleScript, music.rs)"]
        mr["MediaRemote helper (perl, now_playing.rs): browsers, Amazon Music, QuickTime"]
    end

    subgraph rust["Rust core"]
        sa["system_audio.rs: PCM stream over Tauri channel"]
        np["now_playing.rs: picks source music, spotify, browser, amazon, other, none"]
        art["Artwork via sips (music.rs)"]
    end

    subgraph web["Webview"]
        sad["systemAudio.ts"]
        eng["AudioEngine.ts"]
        rx["reactive.ts: AudioConditioner, auto-gain, beat"]
        pulse["usePulseDriver.ts: FrameBus"]
        wd["audioWatchdog.ts + useAudioSelfHeal.ts"]
        lyr["Lyrics: src/lyrics/* (LRC)"]
        layers["HUD layers (HudApp.tsx)"]
    end

    tap --> sa --> sad --> eng --> rx
    music --> np
    mr --> np
    music --> art
    np -->|"now playing events"| lyr
    np -->|"source selection"| eng
    rx --> pulse
    rx --> layers
    pulse --> layers
    eng -.->|"stall check"| wd
    wd -.->|"restart feed"| sad
    lyr --> layers
    art --> layers
```

System audio is the only path that carries samples. Apple Music and Spotify report track state through AppleScript, and browsers and other players report through the MediaRemote helper. The Rust side picks one active source. `reactive.ts` conditions the raw bands (gain, knee, warm-up, silence reset) before any layer reads them.

## 3. HUD layer stack and windows

```mermaid
flowchart TB
    subgraph z["Window z-order (top is front)"]
        direction TB
        settingsw["Settings window (normal, interactive)"]
        hudw["HUD window: full-screen transparent overlay, click-through, covers the Dock"]
        backdrop["Tour backdrop: NSVisualEffectView blur window (tour.rs)"]
    end
    glassw["Lyric glass: NSGlassEffectView masked to the glyphs (macOS 26+, CSS fallback), inside the HUD window"]

    subgraph stack["HUD web layers (back to front)"]
        direction TB
        ambient["AmbientLayer: nebula (three.js)"]
        aurora["AuroraLayer: CPU field + WebGL2 upscale"]
        warp["WarpLayer: star trail"]
        weather["WeatherLayer: snow, rain, fireflies"]
        bars["BarsLayer"]
        plugins["Shader plugins"]
        kinetic["KineticLine: lyrics"]
    end

    settingsw -->|"in front of"| hudw
    hudw -->|"in front of"| backdrop
    hudw --> glassw
    hudw --> ambient --> aurora --> warp --> weather --> bars --> plugins --> kinetic
```

`windows.rs` creates and places the HUD window on the monitor chosen in `display.rs`. `mode.rs` sets the NSWindow level for the screensaver and HUD modes (`apply_windows`, `click_through`). Click-through means the HUD passes mouse events to apps beneath it, except where `glass.rs` sets a mask for lyric hit areas. The tour uses the backdrop window and plays demo audio.

## 4. Per-app rules, idle screensaver and guided tour

```mermaid
flowchart LR
    ws["NSWorkspace: frontmost app, launch, quit"]
    cg["CGWindowList: bounds of skipped apps' windows"]
    af["appfilter.rs: skip list, hide-all mode"]
    ex["exclusions.rs: cut-out mode"]
    idle["idle.rs: idle time and power assertions"]
    mode["mode.rs: mode state machine"]
    hud["HUD webview"]

    ws --> af
    ws --> ex
    cg --> ex
    af -->|"alpha 0 on the NSWindow + hud-suppressed"| hud
    ex -->|"hud-exclusions: rectangles"| hud
    idle -->|"start / end screensaver"| mode
```

- **Skip list.** The user lists apps in Settings. With the default `cutout` setting, `exclusions.rs` tracks the on-screen windows of those apps and emits `hud-exclusions` (HUD-local rectangles) only when they change. The HUD clips itself around them (`src/hud/exclusionClip.ts`), so the overlay is drawn everywhere else. With `hide_all`, `appfilter.rs` sets the HUD window's alpha to 0 while a skipped app is frontmost and emits `hud-suppressed`, so the web layers stop rendering. The same module applies the "show over full-screen apps" window behaviour. There is no polling in `appfilter.rs`; it reacts to workspace notifications. Neither mode runs during the tour.
- **Idle screensaver.** macOS cannot host this app as a `.saver`, so `idle.rs` polls the idle time and starts the app's own screensaver mode after the configured number of minutes (0 = off, the default). It skips while something keeps the display awake and ends the saver on any input.
- **Guided tour.** `tour.rs` shows the blurred backdrop window, centres Settings and switches the HUD to a built-in demo song (`tour-demo` event). The coach marks, step list, state machine and settings snapshot/restore live in `src/tour/`. The tour is started on first run or from the tray.

## Performance notes

- The render loop uses requestAnimationFrame with a timer watchdog that restarts stalled audio and frames.
- Per-frame code avoids allocation; buffers are reused.
- Canvas DPR is capped at 2.
- The aurora field is computed on the CPU and upscaled on the GPU with WebGL2.
- The glass mask is pushed to Rust at about 12 Hz, not per frame.
- Flashing effects respect the 3 Hz photosensitivity limit.
- Visuals ramp up over a 4 s warm-up (`WARM_S`, `WARMUP_S`) after audio starts.

## Main modules

| File | Responsibility |
| --- | --- |
| `src-tauri/src/mode.rs` | Mode state machine, shortcuts, `state.json`, window levels, click-through |
| `src-tauri/src/tray.rs` | Menu-bar tray: Overlay and Screensaver items, Profile submenu, "Take the tour", open Settings |
| `src-tauri/src/systap.rs` | Core Audio process tap and aggregate device, loaded via dlsym |
| `src-tauri/src/music.rs` | Apple Music and Spotify state through AppleScript, artwork |
| `src-tauri/src/now_playing.rs` | System Now Playing state from the `helpers/mediaremote` helper (browsers, Amazon Music, other players) |
| `src-tauri/src/glass.rs` | NSGlassEffectView lyric mask (macOS 26+) |
| `src-tauri/src/appfilter.rs` | Skip list (hide-all mode), full-screen-app behaviour, `hud-suppressed` |
| `src-tauri/src/exclusions.rs` | Skip list cut-out mode, `hud-exclusions` |
| `src-tauri/src/idle.rs` | Idle-triggered screensaver |
| `src-tauri/src/tour.rs`, `src/tour/` | Guided tour: backdrop window, demo source, coach marks |
| `src-tauri/src/plugins.rs`, `src/visuals/` | Shader plugin loader and the visual registry (see `docs/plugins/`) |
| `src/audio/reactive.ts` | Audio conditioning: auto-gain, knee, warm-up, beat |
