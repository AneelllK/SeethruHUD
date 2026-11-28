# Plugins: your own visuals

A plugin is a custom visual for SeethruHUD, drawn instead of the built-in Nebula, Star trail or Aurora. It is two small
files in a folder, and you do not need to know how to program to make one.

- [Make your own](#make-your-own)
- [Let an AI write one](PROMPT.md): a ready-made prompt; describe the look, get the two files
- [Try the ready-made samples](#try-the-ready-made-samples)
- [Share a plugin](#share-a-plugin)
- [For shader writers](#for-shader-writers) (technical)

## Make your own

1. Copy the `plasma-dome` or `pulse-rings` folder (the app puts these in the plugins folder on first start) and give
   the copy a new name. In `manifest.json`, change `id` to that name and `name` to your title.
2. Edit `shader.frag`. The rules and the available values are in [For shader writers](#for-shader-writers), and
   [CONTRACT.md](CONTRACT.md) has the exact limits.
3. Save the two files as plain text with exactly those names, in a folder that matches the `id`. Make a new folder for the plugin inside the plugins folder. Name it after the plugin's `id`, the short lowercase
   name written in `manifest.json` (for example `green-rain`). Put both files in it. The folder name must match the `id`.
   The plugins folder is:

   ```
   ~/Library/Application Support/com.seethruhud.app/plugins/
   ```

   To open it, use **Settings > Visualization > Plugins > Open folder**. Or in Finder choose **Go > Go to Folder**
   and paste the path above.
4. Wait about 2 seconds. The app watches the folder and picks up new or changed plugins by itself; no restart is
   needed. The **Reload** button next to **Open folder** does it at once.
5. Choose your plugin under **Settings > Visualization > Visual**. Its sliders appear below.

### Change a plugin

Edit the two files in the plugin's folder, keeping the same folder name. The app reloads them within about 2 seconds, or press **Reload**. Keep the `id` the same, or the
app treats it as a different plugin and your slider settings do not carry over.

### Make more

Copy a folder, give it a new `id`, and edit it the same way. Each plugin is its own folder.

### If it does not appear or shows an error

- A plugin with a problem is listed under **Settings > Visualization > Plugins** with a short reason. Fix the file it names,
  using [For shader writers](#for-shader-writers) as a guide.
- "Failed to compile" means the drawing code has a mistake. Check the line the message names in `shader.frag`.
- Check that the folder name equals the `id` in `manifest.json`, and that both files are directly inside the folder
  (not in a folder inside a folder).
- More detail is in [Debugging](#debugging) below.

## Try the ready-made samples

Two samples are in [`plugins-examples/`](../../plugins-examples/): `plasma-dome` and `pulse-rings`. They are copied
into the plugins folder the first time the app starts. To add one of them again, copy its whole folder from
`plugins-examples/` into the plugins folder (see the path above), wait about 2 seconds, then pick it under
**Settings > Visualization > Visual**.

To install a plugin someone sent you as a zip file:

```sh
cd ~/Library/Application\ Support/com.seethruhud.app/plugins
ditto -x -k ~/Downloads/<id>.zip .
ls <id>          # must show manifest.json and the shader directly, not another nested folder
```

Double-clicking the zip in Finder and dragging the resulting folder in works too. If you get `<id>/<id>/manifest.json`,
move the inner folder up one level.

To remove a plugin, delete its folder. If it was selected, the app shows Nebula instead; reinstalling brings it back.

## Share a plugin

In Terminal, from inside the plugins folder (path above):

```sh
ditto -c -k --keepParent <id> <id>.zip
```

Send the zip file. The person you send it to can follow [the zip steps above](#try-the-ready-made-samples). To add your
plugin to this repository, see [CONTRIBUTING.md](../../CONTRIBUTING.md). More notes are further down under
[Share and publish](#share-and-publish) and [Contributing and sharing plugins](#contributing-and-sharing-plugins).

---

# For shader writers

Everything below is technical. A shader is a small program that runs on the graphics chip (GPU) and decides the colour
of every pixel. The exact rules are in [CONTRACT.md](CONTRACT.md).

## What a plugin is, technically

A folder with two files:

```
pulse-rings/
  manifest.json   name, id, adjustable parameters
  shader.frag     one GLSL ES 3.00 fragment shader
```

A *fragment shader* is a small program that runs on the GPU once for every pixel and decides that pixel's colour. A
*uniform* is a value the app hands to the shader every frame (the time, the bass level, the theme colours, your sliders).

- **Shader-only.** No JavaScript, no native code, no network access. The shader runs on the GPU and can only draw
  pixels from the inputs listed below, so installing a plugin is as safe as opening an image.
- One visualization is active at a time. A plugin replaces Nebula / Star trail / Aurora while it is selected.
- It draws on the transparent overlay: anything it leaves at alpha 0 shows the desktop.

The app seeds `pulse-rings` and `plasma-dome` into the plugins folder on first launch (sources in
[`plugins-examples/`](../../plugins-examples/)).

## Plugins folder

<!-- com.seethruhud.app is the app's bundle identifier. If it changes, update this path everywhere in docs/plugins/ and the root README. -->
```
~/Library/Application Support/com.seethruhud.app/plugins/
```

The folder name must equal the manifest `id`. Open it with **Settings > Visualization > Plugins > Open folder**. The app polls the folder and reloads plugins about
every 2 seconds; **Reload** forces it.


Sections: [Write a plugin](#write-a-plugin), [manifest.json reference](#manifestjson-reference),
[Shader environment](#shader-environment), [Rules](#rules), [Debugging](#debugging),
[Share and publish](#share-and-publish), [Contributing and sharing plugins](#contributing-and-sharing-plugins).

## Write a plugin

1. Create `plugins/my-visual/` with a `manifest.json` (copy one from an example and change `id` and `name`).
2. Add `shader.frag` defining `void mainImage(out vec4 color, in vec2 fragCoord)`.
3. Select it under Visual. Every save reloads it within about 2 seconds; keep the settings window open to see errors.

Minimal shader:

```glsl
void mainImage(out vec4 color, in vec2 fragCoord) {
    vec2 uv = fragCoord / iResolution.xy;            // 0..1, origin bottom-left
    float d = length(uv - vec2(0.5, 0.0));           // distance from bottom centre
    float a = smoothstep(0.4 + 0.1 * uBass, 0.0, d); // glow that grows with the bass
    color = vec4(mix(uColorA, uColorHot, uBeat), a * p_strength);
}
```

with `"params": [{ "id": "strength", "label": "Strength", "min": 0, "max": 1, "default": 0.8 }]`.

## manifest.json reference

| Field | Required | Type / rule | Notes |
|---|---|---|---|
| `apiVersion` | yes | must be `1` | |
| `id` | yes | `^[a-z0-9][a-z0-9-]{1,39}$`, equals the folder name | 2-40 chars, lowercase, digits, hyphens |
| `name` | yes | string, 1-40 chars, not blank | shown in the Visual picker |
| `version` | no | string, max 200 chars | use semver: `1.2.0` |
| `author` | no | string, max 200 chars | |
| `description` | no | string, max 200 chars | one sentence |
| `shader` | yes | bare file name ending `.frag` or `.glsl`; no `/`, `\`, `..` or leading dot | max 64 KiB, UTF-8 |
| `resolutionScale` | no | number, clamped to 0.25..1, default 1 | render below full resolution for heavy shaders |
| `params` | no | array, at most 8 | see below |

Each param:

| Field | Required | Rule |
|---|---|---|
| `id` | yes | `^[a-zA-Z][a-zA-Z0-9]{0,23}$`, unique; becomes the uniform `p_<id>` |
| `label` | yes | 1-24 chars, not blank, shown on the slider |
| `min`, `max` | yes | numbers, `min < max` |
| `default` | yes | inside `[min, max]` |
| `step` | no | `> 0`, default `(max - min) / 100`. Use `1` for counts and `floor(p_x + 0.5)` in the shader |

`manifest.json` itself must be strict JSON (no comments, no trailing commas) and at most 16 KiB. At most 64 plugin
folders are scanned; hidden files and folders (names starting with a dot) are skipped. A plugin that breaks a rule is
listed with its error and cannot be selected.

## Shader environment

The app prepends this header, so your file must **not** contain `#version` and must not redeclare these:

```glsl
#version 300 es
precision highp float;
uniform vec3  iResolution;
uniform float iTime;
uniform float uBass, uMids, uTreble;
uniform float uBeat;
uniform float uLevel;
uniform vec3  uColorA, uColorB, uColorHot;
uniform float p_<paramId>;   // one per manifest param
out vec4 fragColor;
void mainImage(out vec4 color, in vec2 fragCoord);
// plus a main() that calls mainImage and applies opacity, premultiplication and dithering
```

| Uniform | Range | Meaning |
|---|---|---|
| `iResolution` | pixels | canvas size; `z` is 1. `fragCoord` origin is bottom-left |
| `iTime` | seconds, from 0 | time since the layer mounted |
| `uBass` | 0..1 | low-band energy, auto-gained and smoothed |
| `uMids` | 0..1 | mid-band energy |
| `uTreble` | 0..1 | high-band energy |
| `uBeat` | 0..1 | eased beat envelope: rises fast, decays in about 300 ms. Use this for punches |
| `uLevel` | 0..1 | overall loudness (slow: it follows the music over a second or so) |
| `uColorA`, `uColorB` | 0..1 sRGB | the user's colour theme, primary and secondary |
| `uColorHot` | 0..1 sRGB | theme accent for hot spots and peaks |
| `p_<id>` | your `min..max` | current slider value (the `default` until the user moves it) |

There are no textures, no previous-frame buffer and no audio spectrum array. Output is
**straight (non-premultiplied) alpha**: write the colour you mean in `rgb` and the coverage in `a`. The app clamps it to
0..1, premultiplies, applies the Visualization opacity slider and dithers the result. Alpha below about 1% fades to
exactly zero. Do not use identifiers that start with `avl` (the app's wrapper uses them).

The audio values are already smoothed, so there is no need to smooth them again. The canvas is drawn at CSS-pixel
resolution (the device pixel ratio is capped at 1) times `resolutionScale`, so a 4K display at 2x renders about
1920x1080 pixels.

## Rules

- **Transparency.** Empty areas must be `alpha = 0`. Don't paint a full-screen background; the overlay sits over the
  desktop. In screensaver mode the same shader is drawn over black, so it should look good on both.
- **Keep room for lyrics.** Lyrics are drawn on top of the visualization, by default in the top half of the screen. A
  visual that is bright and busy behind the lyrics hurts readability, so favour the bottom and edges, or keep the top
  area soft and low in alpha.
- **Photosensitivity.** Never change full-screen brightness faster than about 3 Hz. Drive punches from `uBeat`
  (already eased), not from your own thresholds on `uBass`. No strobes, no hard cuts to white.
- **Performance.** Hold a smooth 60 fps at 1920x1080 on an Apple M1: the shader runs for every pixel every frame, and
  the overlay shares the GPU with everything else, so aim for a few milliseconds, not the full 16. Loops need constant
  bounds (`for (int i = 0; i < 10; i++)` with an early `break` on a param is fine). Return early for pixels you know are
  empty. If it is still heavy, set `resolutionScale` to 0.75 or 0.5.
- **A heavy shader can stall the GPU.** A plugin cannot reach your files or the network, but a very slow or
  near-endless shader can make the whole screen stutter, and macOS may reset the overlay's graphics (the overlay
  recovers by itself). If a downloaded plugin does this, pick another visualization and delete its folder.
- **GLSL ES 3.00 strictness.** No implicit int/float conversion (`1.0`, not `1`), no `#version`, no `texture()`,
  `pow()` with a negative base is undefined (use `x * x`), and avoid `atan(0, 0)`.
- **Limits.** Shader at most 64 KiB, at most 8 params, `manifest.json` at most 16 KiB.
- Use the theme colours (`uColorA`, `uColorB`, `uColorHot`) rather than hard-coded hues so the plugin follows the user's theme.

## Debugging

- **Invalid manifest:** the plugin shows under **Settings → Visualization → Plugins** with a one-line reason
  (for example `id "my-visual" must equal the folder name "my_visual"`). Fix the file; it reloads within about 2 seconds.
- **Shader compile error:** the plugin shows "failed to compile" in the same list and the overlay shows Nebula instead.
  The detailed compiler message (GL info log) is only printed in development builds, in the terminal running
  `pnpm tauri dev`. Its line numbers match your own `shader.frag`. In a normal install, check the shader with the
  command-line validator below, or paste the shader and the message back into your AI.
  Typical causes: a stray `#version`, an int literal where a float is expected (`1` instead of `1.0`), a `p_` uniform
  that has no matching param in `manifest.json`.
- **Nothing visible:** check alpha is not 0 everywhere and the Visualization opacity slider is up.
- **Quick syntax check without the app:** prepend the header above (with your `p_` uniforms) to the shader and run
  `glslangValidator -S frag file.frag` (`brew install glslang`).


## Share and publish

Package from inside the plugins folder:

```sh
cd ~/Library/Application\ Support/com.seethruhud.app/plugins
ditto -c -k --keepParent <id> <id>.zip
```

`--keepParent` keeps the `<id>/` folder at the top of the zip, so users can unzip straight into their plugins folder.

Where to post it:
- **GitHub release** (best): attach `<id>.zip` to a tagged release; the tag matches `version`.
- **Gist**: one gist with `manifest.json` and `shader.frag`; users download it as a zip and rename the folder to the `id`.
- **Collection repo**: many plugins in one repository.

Recommended repo layout:

```
<id>-plugin/               or   shader-plugins/
  <id>/                           <id-1>/
    manifest.json                   manifest.json
    shader.frag                     shader.frag
  preview.png  (or .gif)          <id-2>/...
  README.md                       README.md   (table: name, preview, description)
  LICENSE
```

Naming:
- Plugin `id`: short, lowercase, hyphenated, descriptive: `plasma-dome`, `neon-grid`. Prefix with your handle if it
  might clash: `jdoe-neon-grid`.
- Repository: `<id>-plugin` for one plugin, `shader-plugins` for a collection. Add a topic that names the app and
  `plugin`, so they are easy to find.
- Zip: `<id>.zip`, or `<id>-<version>.zip` for releases.

Versioning: bump `version` in `manifest.json` using semver. Patch for fixes, minor for new params or visual changes,
major if you rename or remove params (users' saved slider values are keyed by param id). Never change the `id` of a
published plugin; a new id is a new plugin, and the user's selection and slider values do not carry over.

## Contributing and sharing plugins

Plugins are small, so sharing them is easy. A few ground rules keep it friendly for everyone:

- **Zip the folder.** Share `<id>.zip` with the `<id>/` folder at the top (see the command above). Check that unzipping
  it into the plugins folder gives `<id>/manifest.json` and nothing nested deeper.
- **Your plugin, your licence.** Plugins only talk to SeethruHUD through the documented contract (a manifest and a shader the app loads as data), so the app's GPL does not apply to them: license your own plugin however you like. The bundled examples are MIT, so starting from one is fine too.
- **Choose a licence for your shader** and say which one in your README and a `LICENSE` file (MIT, CC0 or CC-BY are
  common for shaders). Without a licence, others have no permission to reuse your work. You can also put the licence name
  in the shader's first comment line.
- **Do not paste shader code you do not have permission to use.** Many shaders on the web are copyrighted or carry a
  licence that requires credit or forbids commercial use. Only reuse code if its licence allows it, keep the required
  attribution in a comment, and say so in your README. This includes code an AI reproduces from memory: if it looks like
  a well-known shader, check where it came from. Writing your own is always safe.
- **Test before you share.** Check it against [CONTRACT.md](CONTRACT.md), try it on a quiet song and a loud one, and
  confirm it stays calm (no flashing) and readable over lyrics.
- **Say what it does.** One sentence in `description`, a screenshot or short GIF in your README, and a note of anything
  heavy (so users know when to lower `resolutionScale`).
- **Improving the examples or these docs?** Pull requests to this repository are welcome. Keep plugins shader-only and
  small, and describe what changed and why.
