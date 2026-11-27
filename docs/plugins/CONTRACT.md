# Shader plugin contract (v1)

The exact specification for SeethruHUD shader plugins. The app's loader, renderer and settings panel implement it, and
the plugin guide ([README.md](README.md)) is written from it. If a guide and this file ever
disagree, this file wins.

## What a plugin is

A folder holding `manifest.json` and one GLSL ES 3.00 fragment shader (a small GPU program that decides the colour of
every pixel). No JavaScript runs, so plugins need no sandbox. Plugins are full-screen **visualizations**: one is active
at a time, like the built-in Nebula, Star trail or Aurora.

<!-- The folder name below comes from the app's bundle identifier (com.seethruhud.app).
     If the bundle id changes, update every occurrence of it in docs/plugins/ and the root README. -->
Location: `~/Library/Application Support/com.seethruhud.app/plugins/<id>/`.
The app creates the `plugins` folder on launch. Only when it had to create it, the app also copies in the two bundled
examples (`pulse-rings`, `plasma-dome`; sources in `plugins-examples/` in this repository). It never overwrites or
changes existing folders.

## manifest.json

```json
{
  "apiVersion": 1,
  "id": "pulse-rings",
  "name": "Pulse rings",
  "version": "1.0.0",
  "author": "Jane Doe",
  "description": "Concentric rings that breathe with the bass.",
  "shader": "shader.frag",
  "resolutionScale": 1,
  "params": [
    { "id": "speed", "label": "Speed", "min": 0.1, "max": 3, "default": 1, "step": 0.05 }
  ]
}
```

Validation. A plugin that fails any rule is listed in Settings with a one-line reason and cannot be selected:

- `manifest.json` must be strict JSON (no comments, no trailing commas) and a JSON object, at most 16 KiB, UTF-8.
- `apiVersion` is required and must be 1.
- `id` is required, matches `^[a-z0-9][a-z0-9-]{1,39}$` (2-40 characters) and equals the folder name.
- `name` is required, 1-40 characters, not blank.
- `version`, `author` and `description` are optional strings (or `null`), at most 200 characters each.
- `shader` is required: a bare file name ending `.frag` or `.glsl`, with no `/`, no `\`, no `..` and not starting with
  a dot. The file must exist, be UTF-8 and be at most 64 KiB.
- `resolutionScale` is optional (default 1) and is clamped to 0.25..1. See "Resolution" below.
- `params` is optional, at most 8 entries. Each entry needs:
  - `id` matching `^[a-zA-Z][a-zA-Z0-9]{0,23}$`, unique within the plugin;
  - `label`, 1-24 characters, not blank;
  - `min` and `max`, finite numbers with `min < max`;
  - `default`, a number inside `[min, max]`;
  - `step`, optional, a number `> 0` (default `(max - min) / 100`).
- Files and folders whose name starts with a dot are ignored. At most 64 plugin folders are scanned (sorted by folder
  name). A folder, `manifest.json` or shader that is a symlink pointing outside the plugins folder is rejected.
- The shader source must not contain a line starting with `#version`.

## Loader behaviour

- The app lists plugins through the Tauri command `list_shader_plugins`, serialised in camelCase:
  `{ id, name, version, author, description, resolutionScale, params: [{id,label,min,max,default,step}], shader, error }`.
  For an invalid plugin, `id` and `name` are the folder name, `shader` is empty and `error` holds the reason.
- `open_plugins_folder` creates the folder if needed and opens it in Finder.
- A background thread checks the folder every 2 seconds (file names, sizes and modification times, two levels deep).
  When something changes, the app reloads the list and the settings panel and overlay update; no restart is needed.
  Settings also has a **Reload** button.

## Settings

- The selected visualization is stored as `plugin:<id>` (the id follows the rule above).
- Slider values are stored per plugin and per param id. A missing value means the manifest `default`; a stored value is
  clamped to the manifest's `[min, max]`. Settings keep at most 64 plugins and 8 params each.
- If the selected plugin is missing, invalid or fails to compile, the overlay shows Nebula instead. The selection itself
  is kept, so the plugin comes back as soon as it is fixed or reinstalled.

## Shader environment

The app prepends this header to the plugin source. The plugin must not contain `#version` and must define `mainImage`:

```glsl
#version 300 es
precision highp float;
uniform vec3  iResolution;  // canvas size in pixels (z = 1)
uniform float iTime;        // seconds since the layer mounted
uniform float uBass, uMids, uTreble;  // band energy 0..1 (auto-gained, smoothed)
uniform float uBeat;        // eased beat envelope 0..1 (rises fast, decays in ~300 ms)
uniform float uLevel;       // overall loudness 0..1 (slow)
uniform vec3  uColorA, uColorB, uColorHot;  // current colour theme, 0..1 sRGB
uniform float p_<paramId>;  // one float per manifest param
out vec4 fragColor;
void mainImage(out vec4 color, in vec2 fragCoord);
void main() { /* calls mainImage, then applies opacity, premultiplies, dithers */ }
```

(`#line 1` follows the header, so compiler messages use your file's own line numbers.)

Reserved names: the app's wrapper also declares an `avlOpacity` uniform and an `avlNoise` function. Do not use identifiers
starting with `avl` in a plugin.

- `fragCoord` is in pixels with its origin at the **bottom-left**. There are no textures, no previous-frame buffer, no
  spectrum array and no mouse input.
- Output is **straight (non-premultiplied) alpha** on a transparent full-screen overlay. Alpha 0 shows the desktop (or
  black in screensaver mode). The app clamps the output to 0..1, multiplies alpha by the Visualization opacity slider,
  premultiplies, and adds a +/-0.5-level dither to avoid banding. Very faint alpha (below about 1%) fades to exactly
  zero, so do not rely on near-invisible tails.
- `uBeat` is the beat envelope already eased (about 30 ms attack, about 300 ms release). `uBass`, `uMids`, `uTreble`
  and `uLevel` are smoothed too (`uLevel` is the slowest, roughly 1 s release), so do not smooth them again.
- The theme colours glide to a new theme over about a second.
- **Resolution.** The canvas is drawn at CSS-pixel resolution (the device pixel ratio is capped at 1), multiplied by
  `resolutionScale`. A 4K display at 2x therefore renders about 1920x1080 pixels, and `iResolution` reports the actual
  canvas size. Frames are drawn at up to 60 per second.
- On a compile or link error the overlay draws nothing from the plugin and falls back to Nebula, and Settings shows
  "failed to compile" next to the plugin. The full GL info log is printed to the debug log, which is only available in
  development builds (`pnpm tauri dev`); see [the plugin guide](README.md#debugging) for how to check a shader without it.
- Photosensitivity: authors must not change full-screen brightness faster than about 3 Hz. Use `uBeat` (already eased)
  rather than your own thresholds on raw values.
