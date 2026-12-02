<div align="center">

# SeethruHUD

**Your music, drawn on your desktop.**

Synced lyrics and music-reactive visuals as a see-through overlay on your Mac, plus a full-screen screensaver. No audio driver to install.

![macOS 14.2+](https://img.shields.io/badge/macOS-14.2%2B-black?logo=apple)
![Apple Silicon and Intel](https://img.shields.io/badge/Mac-Apple%20Silicon%20%7C%20Intel-555)
![Tauri 2](https://img.shields.io/badge/Tauri-2-24c8db?logo=tauri&logoColor=white)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)

[![Download for Apple Silicon](https://img.shields.io/badge/Download-Apple%20Silicon-2ea44f?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/AneelllK/SeethruHUD/releases/latest/download/SeethruHUD_AppleSilicon.dmg)
[![Download for Intel or any Mac](https://img.shields.io/badge/Download-Intel%20or%20any%20Mac-2ea44f?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/AneelllK/SeethruHUD/releases/latest/download/SeethruHUD_Universal.dmg)
[![Installation steps](https://img.shields.io/badge/Installation%20steps-0969da?style=for-the-badge&logo=readthedocs&logoColor=white)](#install)

<sub>Apple Silicon means M1 or later. On an Intel Mac, or if unsure, use the second button. Free, open source. First launch needs one extra step: see [Get started](#get-started).</sub>

![SeethruHUD over a desktop: lyrics in the top half, fireflies and bars along the bottom](docs/media/default-lyrics.png)

</div>

| | |
|---|---|
| ![Aurora, fireflies and bottom bars over the desktop](docs/media/desktop-aurora-bars.jpg) | ![Rain and spectrum bars along the top, with lyrics in the bottom right](docs/media/vscode-rain-bars.jpg) |
| **Aurora, fireflies and bars** over your desktop | **Rain and top bars** over your code, with lyrics bottom right |

SeethruHUD is a small menu-bar app. While music plays, it shows the lyrics word by word and animates colourful visuals that follow the sound. All of it sits on a transparent layer above your desktop. The layer ignores the mouse, so you can keep working underneath it. Switch to screensaver mode and the same show fills the screen on black.

**Make it yours, then extend it.** Nearly everything is a setting: which layers show, where the lyrics sit and in which font and glass material, the colours (themes, album art or your own palettes), how strongly visuals and effects react to the music, and on which monitor. When the built-in looks are not enough, [make your own visual](#make-your-own-visuals), even without coding.

**Built to stay out of your way.** Every layer can be switched off, faded or moved: lyrics in one corner at low opacity, bars along one edge, no visuals at all, or the full show. Apps you choose (and the Settings window) are cut out of the overlay, and it can hide whenever one of them is in front. Save each setup as a **profile**, for example a quiet one for work and a full one for parties, and switch from the menu bar in one click.

It hears your music through a Core Audio process tap, a built-in macOS feature. You do not need BlackHole, Loopback or any other audio driver.

**And a full-screen screensaver:** the same show on black.

![Screensaver: star trail, bottom spectrum bars and lyrics](docs/media/screensaver-hero.gif)

## Make your own visuals

Visuals are plugins, and you can add your own. Two samples come with the app:

| | |
|---|---|
| ![Pulse rings: soft rings that ripple out with the beat](docs/media/plugin-pulse-rings.jpg) | ![Plasma dome: lightning tendrils that crackle with the music](docs/media/plugin-plasma-dome-saver.jpg) |
| **Pulse rings** | **Plasma dome** |

No coding needed. Let an AI write one for you:

1. Copy the [starter prompt](docs/plugins/PROMPT.md) into ChatGPT, Claude, Gemini or any capable AI chat, and describe the look you want, for example *"slow neon waves along the bottom that swell with the bass"*.
2. Save the two files it returns in a new folder inside the plugins folder (**Settings > Visualization > Plugins > Open folder**).
3. Pick it under **Settings > Visualization**. It appears within seconds, follows the music and your colours, and gets its own sliders.

Or copy one of the samples and tweak it. Share what you make in [Show your plugin](https://github.com/AneelllK/SeethruHUD/discussions/9). Plugins only draw on screen: no scripts, no network. Details for shader writers are in the [plugin guide](docs/plugins/README.md).

## Highlights

| | |
|---|---|
| **Make it yours** | Every layer has its own options: lyric position, font, size and glass material; visualizations (Nebula, Star trail, Aurora and plugins) and effects (snow, rain, fireflies) with opacity, intensity and a **Reactivity** slider; bars on up to two edges in five styles; colours from themes, album art or palettes. Save each look as a **profile**. |
| **Your own visuals** | Add visuals as plugins: two samples included, and a ready-made AI prompt writes new ones from a description. They follow the music and your colours, get their own sliders, and load live. See [Make your own visuals](#make-your-own-visuals). |
| **Stays out of your way** | Fade, move or switch off each layer (lyrics, visuals, effects, bars), keep the overlay off the apps you choose, and switch between saved setups with **profiles** from the menu bar. |
| **Kinetic synced lyrics** | Words animate in time with the song, sized by emphasis, in solid text or frosted, clear or liquid glass, in any part of the screen you pick. Timing is adjustable. Lyrics come from [LRCLIB](https://lrclib.net). |
| **Any player** | Apple Music, Spotify, and browser players such as YouTube or SoundCloud in Safari, Chrome, Edge, Firefox, Arc, Brave and more. Video titles are tidied up first ("- Topic", "VEVO", "(Official Video)" and the like are dropped). |
| **Visualizations** | Nebula, Star trail, Aurora, or your own [shader plugins](docs/plugins/README.md). |
| **Effects** | Snow, Rain and Fireflies, layered on top. |
| **Spectrum bars** | Along up to two screen edges, with five response styles and peak caps. |
| **Colours** | Five themes, album-art colours, or four palettes, set in one place. |
| **Screensaver mode** | The same view on black, with the song title drifting in a corner. It can start by itself when you are idle. |
| **Multiple monitors** | Keep the overlay on your main display or send it to any other connected monitor, chosen in the **Display** row in Settings or per profile. If that monitor is unplugged, it returns to the primary display. |
| **Profiles** | Save a whole look (and its monitor) under a name and switch from Settings or the menu-bar icon. A built-in Default plus up to five of your own. |
| **Works over full-screen apps** | The overlay also shows over other apps' full-screen windows (each full-screen Space). |
| **Live window cut-outs** | The overlay never takes mouse input, and it is cut out behind the windows of apps you choose (and behind its own Settings window) as they move, with no Screen Recording permission. Or hide it while one of those apps is in front. |
| **Private** | No telemetry. Audio is analysed in memory and never stored or sent. |

<details>
<summary>All features in detail</summary>

- **Lyrics placement:** full screen, a 2x2 or 3x3 grid, or any set of cells.
- **Lyric styling:** opacity, font size, ten macOS-bundled fonts, hollow text, and Solid, Frosted, Clear or Liquid glass materials (plus an experimental native glass on macOS 26).
- **Spectrum bar styles:** balanced, always alive, raw spectrum, wave and mirror.
- **Colours:** five themes, album art, album art multi-colour or four palettes, with an optional override for the visualization, effects, bars and lyrics.
- **Screensaver mode:** the song title sits in a corner, hides itself and drifts to protect against burn-in. It can cover the Dock and menu bar, and start after a chosen number of idle minutes. Any input ends it.
- **Over other apps:** the overlay also shows over other apps' full-screen windows. A per-app skip list keeps it out of the way of apps you pick, either by cutting the overlay out behind their windows (default) or by hiding it while one of them is in front. The Settings window is cut out by default (untick it in the list to change that).
- **Reactivity:** a slider each for the visualization and the effects. Default is the calm look; raise it and they pulse on kicks and snares (bass and mids lead, treble only shimmers), lower it for a slow drift. Never strobes (at most about three hits a second).
- **Profiles:** save the current look (lyrics, visualization, effects, bars and colours) and the monitor under a name and switch between looks in Settings or from the menu-bar icon. A built-in Default plus up to five of your own.
- **Menu-bar app** with global keyboard shortcuts, a display picker to choose which monitor shows the overlay, and a settings window.

</details>

## Gallery

| | |
|---|---|
| ![Nebula, fireflies, wave bars and liquid-glass lyrics together](docs/media/all-layers.jpg) | ![Aurora with snow and the song title card](docs/media/aurora-snow.jpg) |
| **All layers at once:** nebula, wave bars, liquid-glass lyrics | **Aurora with snow,** and the song title card |
| ![Nebula with balanced spectrum bars](docs/media/nebula-bars.jpg) | ![The Plasma dome shader plugin](docs/media/plugin-plasma-dome.jpg) |
| **Nebula with spectrum bars** | **Plasma dome,** a shader plugin that ships with the app |

| | |
|---|---|
| ![Nebula, aurora, star trail, pulse rings and plasma dome in the screensaver](docs/media/montage-visuals.gif) | ![Fireflies, snow and rain in the screensaver](docs/media/effects-screensaver.gif) |
| **Visualizations:** nebula, aurora, star trail and plugins | **Effects:** fireflies, snow and rain |

![A quick tour of star-trail visuals with bars in different places](docs/media/montage.gif)

All settings live in one window (Mode, Lyrics, Visualization, Effects, Colours, Bars, Screensaver, Keyboard shortcuts, Over other apps, Audio input, Now playing):

![Settings window with every section: profiles, lyrics, visualization, effects, colours, bars, screensaver, shortcuts and the skip list](docs/media/settings.png)

## Get started

### Requirements

- **macOS 14.2 or later**, needed for system audio capture.
- An **Apple Silicon** (M1 or later) or **Intel** Mac.
- For lyrics and song info: **Apple Music** or **Spotify** (desktop app), or another app that publishes to the macOS Now Playing feed (see [Supported players](#supported-players)). The visuals react to whatever audio your Mac plays, from any app.

### Download

Download one file from the **[latest release](https://github.com/AneelllK/SeethruHUD/releases/latest)**:

| Your Mac | File |
|---|---|
| Apple Silicon (M1 or later) | **[`SeethruHUD_AppleSilicon.dmg`](https://github.com/AneelllK/SeethruHUD/releases/latest/download/SeethruHUD_AppleSilicon.dmg)**, smaller download |
| Intel, or not sure | **[`SeethruHUD_Universal.dmg`](https://github.com/AneelllK/SeethruHUD/releases/latest/download/SeethruHUD_Universal.dmg)**, runs on any supported Mac |

To check your Mac: Apple menu → **About This Mac**. "Chip: Apple M…" means Apple Silicon; "Processor: … Intel …" means Intel.

What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

### Install

The first time, macOS asks you to approve SeethruHUD. This is normal for free, open-source Mac apps that are not yet signed with a paid Apple Developer ID; it does not mean anything is wrong with the app. You approve it once, and after that it opens like any other app.

> [!CAUTION]
> When macOS says the file was **Not Opened**, click **Done**. **Do NOT click Move to Trash.**

1. Double-click the downloaded `.dmg`. macOS shows the **Not Opened** message: click **Done**.
2. Open **System Settings**, then go to **Privacy & Security**.
3. Scroll down to the **Security** section. It says the SeethruHUD file was blocked. Click **Open Anyway**, then enter your password or use Touch ID.
4. In the confirmation window, click **Open**. The `.dmg` opens.
5. Drag **SeethruHUD** into **Applications**, then open it from **Applications**. No second approval is needed.

On some macOS versions the `.dmg` opens straight away and the block appears when you first open the app instead. Use the same steps: **Done**, then **Open Anyway** in Privacy & Security. On **macOS 14 (Sonoma)** you can skip the Settings trip: right-click **SeethruHUD** in Applications, choose **Open**, then click **Open** again.

**Clicked Move to Trash by mistake?** Open the **Trash** from the Dock, right-click the `.dmg` and choose **Put Back** (it returns to your Downloads folder), then start again at step 1. You can also simply download it again.

If the **Open Anyway** button does not appear, run one of these once in Terminal and try again:

```sh
xattr -d com.apple.quarantine ~/Downloads/SeethruHUD_*.dmg           # before opening the .dmg
xattr -dr com.apple.quarantine "/Applications/SeethruHUD.app"       # if the app is already installed
```

Both `.dmg` files are built from this repository's source by GitHub Actions ([release workflow](.github/workflows/release.yml)) when a version is tagged, and the code is open source (GPL-3.0), so you can check what you run. They are ad-hoc signed, not notarised, which is why the steps above are needed.

Want to build it yourself instead? See [Building from source](CONTRIBUTING.md#building-from-source).

### First run

1. The app opens in **Lyrics mode** and lives in the **menu bar** (the icon at the top right of your screen).
2. When macOS asks, click **Allow** for **System Audio Recording** (see [Permissions](#permissions)).
3. Play a song in **Apple Music**, **Spotify** or a browser player such as YouTube. Lyrics and visuals appear over your desktop.
4. Open the menu-bar icon and choose **Settings...** to change the look. The same menu switches the **Overlay** and **Screensaver** on and off and picks a **Profile**. Or press `Ctrl+Alt+Cmd+L` to switch the overlay on and off.

On first launch the app uses a light default look: lyrics in the top half, fireflies, and bars along the bottom. Your own settings are kept on later launches.

### Take the tour

New here? Open the menu-bar icon and choose **Take the tour**. You can also click **Start demo** at the top of Settings. The tour walks you through the main controls with a built-in song, so it works before you grant any permission or play anything. If music is already playing it uses yours (**My music**). When it ends, your settings go back exactly as they were.

## Permissions

macOS asks the first time each feature is used. You can change any of them later in **System Settings > Privacy & Security**.

| Prompt | Why | When |
|---|---|---|
| **System Audio Recording** (listed under **Screen & System Audio Recording**) | Analyses the sound your Mac plays to animate the visuals. Audio is analysed in memory on your Mac and never recorded or sent anywhere. If you deny it, the visuals stay still. | First start |
| **Automation: Music** and **Automation: Spotify** | Read the current track, artist, album, artwork and playback position, so lyrics can be synced. One prompt per player, only while that player is running. Checking what plays never launches either player; the guided tour starts one (hidden, in the background) only if you click **Shuffle my Apple Music library** or **Resume Spotify**. | First poll while the player runs |
| **Microphone** | Only if you choose an input device in **Settings > Audio input** (or on macOS older than 14.2, where there is no system audio tap). | Only then |

No Screen Recording permission is used.

**If you denied a prompt by mistake:** macOS asks only once, so it will not ask again on the next launch. Open **System Settings > Privacy & Security**, choose the section named in the table, turn **SeethruHUD** on, then quit and reopen the app. For system audio, the **Open System Settings** button in SeethruHUD's Settings (shown while no audio arrives) takes you to the right page.

## Keyboard shortcuts

Global, so they work from any app. Each can be switched off or rebound in **Settings > Keyboard shortcuts**.

| Shortcut | Action |
|---|---|
| `Ctrl+Alt+Cmd+L` | Overlay on / off |
| `Ctrl+Alt+Cmd+S` | Screensaver on / off |
| `Ctrl+Alt+Cmd+Y` | Lyrics on / off |
| `Ctrl+Alt+Cmd+N` | Visualization on / off (restores the last one used) |
| `Ctrl+Alt+Cmd+E` | Effects on / off (restores the last one used) |
| `Ctrl+Alt+Cmd+B` | Bars on / off (restores the last sides used) |

Pressing a feature shortcut while the overlay is off turns the overlay on with that feature enabled. In the screensaver, a click exits.

## Supported players

| Player | Lyrics and song info | Album-art colours |
|---|---|---|
| Apple Music | yes | yes |
| Spotify (desktop app) | yes | yes |
| Chrome, Edge, Safari, QuickTime and other apps that publish to macOS Now Playing | yes | where the app provides artwork |

## Developer

The [developer guide](docs/DEVELOPER-GUIDE.md) covers the code layout, the Tauri commands, events and settings, test hooks, how to swap the guided-tour demo songs, and debugging. [Architecture](docs/ARCHITECTURE.md) has diagrams of how the menu-bar app, the Rust core, the macOS services and the web overlay fit together.

### Plugins

Add your own visualizations as shader plugins: a folder with a `manifest.json` and one GLSL fragment shader. They are shader-only (no JavaScript, no native code, no network), so installing one is as safe as opening an image.

- **Where they go:** one folder, `~/Library/Application Support/com.seethruhud.app/plugins/`, with each plugin in its own subfolder (`plugins/<id>/manifest.json` and the shader). There is no second location: the two bundled examples are copied into this same folder on first launch, and you can edit or delete them there.
- **Install:** **Settings > Visualization > Plugins** shows this path; **Open folder** opens it in Finder. Copy the plugin folder in. The app checks the folder every 2 seconds, so new or changed plugins appear in the Visual list on their own; **Reload** forces it. Invalid plugins are listed there with the reason.

Not a shader writer? Copy a sample folder, change its `id` and edit the two files. The [plugin guide](docs/plugins/README.md#make-your-own) explains the steps.

- [Plugin guide](docs/plugins/README.md): install, write, debug and share plugins.
- [Contract](docs/plugins/CONTRACT.md): the exact manifest and shader rules.
- Samples: [`plasma-dome`](plugins-examples/plasma-dome/) and [`pulse-rings`](plugins-examples/pulse-rings/) ship with the app.

## Privacy

- **No telemetry, analytics or crash reporting.** The only diagnostics are log lines printed to the local terminal.
- **Lyrics** are fetched from the public [LRCLIB](https://lrclib.net) API using the song's artist, title, album and duration. Nothing is bundled. Results are cached locally (last 40 songs).
- **Browser and video players:** anything that publishes to macOS Now Playing (a browser tab, QuickTime) is looked up the same way, so a video's cleaned-up title and channel go to LRCLIB too. To stop that, set **Settings > Lyrics > Find lyrics for** to **Music apps only** (Apple Music, Spotify, Amazon Music). When a browser track has no match, the overlay shows "Lyrics not found" instead of its title.
- **Album art** (only if a colour setting uses it): Apple Music artwork is read locally; Spotify artwork is downloaded from Spotify's image CDN.
- **Audio** is analysed on your Mac and never recorded, stored or sent.
- Settings stay on your Mac (see [Where your files are](#where-your-files-are)).

## Where your files are

Everything stays in your user Library. Nothing is written anywhere else. (`~` is your home folder; in Finder use **Go > Go to Folder...** and paste the path.)

| What | Where |
|---|---|
| The app | `/Applications/SeethruHUD.app` (wherever you dragged it) |
| Window, mode and app-skip state (`state.json`) | `~/Library/Application Support/com.seethruhud.app/` |
| Shader plugins | `~/Library/Application Support/com.seethruhud.app/plugins/` |
| Look settings, profiles and the lyrics cache (last 40 songs) | The app's local storage: `~/Library/WebKit/com.seethruhud.app/` |
| Album artwork of the current song (for colours; owner-only folder, overwritten per song) | `~/Library/Caches/com.seethruhud.app/artwork/` |

**Reset or uninstall:** quit SeethruHUD from its menu-bar icon, then delete those three `com.seethruhud.app` folders (and the app, to uninstall). The permissions you granted are listed in **System Settings > Privacy & Security**; remove SeethruHUD there too if you uninstall.

## Roadmap

A Windows port, iOS and Android companion apps, a signed App Store build, and more visualizations and effects: see [ROADMAP.md](ROADMAP.md).

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, [building from source](CONTRIBUTING.md#building-from-source), and the checks to run before a pull request. Read the [developer guide](docs/DEVELOPER-GUIDE.md) first.

## Credits and license

Copyright (C) 2026 AneelllK. Licensed under the [GNU General Public License v3.0 or later](LICENSE): you may use, study, change and share SeethruHUD, and anything you distribute that is based on it must stay open source under the same licence, with this notice kept. The bundled shader examples in `plugins-examples/` are MIT, so you can start your own plugin from them under any licence. The guided-tour demo includes the CC0 track "Liquid Flame" by Of Far Different Nature (details in [`public/demo/LICENSE.txt`](public/demo/LICENSE.txt)). A vendored MediaRemote helper is BSD-3 licensed (see `src-tauri/helpers/mediaremote/`).

### Name and icon

The licence covers the code, not the brand. **SeethruHUD**, its icon and logo are trademarks of AneelllK. You are welcome to fork, modify and redistribute the code under the GPL, but please give your version a different name and icon, and do not present it as the official SeethruHUD. Official builds are only published on this repository's [Releases page](https://github.com/AneelllK/SeethruHUD/releases).
