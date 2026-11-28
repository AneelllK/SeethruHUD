# Starter prompt for AI-generated visualizations

Use this prompt to have any capable AI model (ChatGPT, Claude, Gemini, a local model) write a visualization plugin for
SeethruHUD. You describe the look you want; the model returns two files you can drop straight into the app.

**How to use it**

1. Copy everything inside the big fence below into a new chat.
2. Fill in the block under `THE VISUAL I WANT` (the idea is the only required field; delete lines you do not need).
3. Send it. The model answers with two files: `manifest.json` and `shader.frag`.
4. Save them in a folder named after the plugin id, for example
   `~/Library/Application Support/com.seethruhud.app/plugins/neon-grid/`, wait a couple of seconds and pick the
   plugin under **Settings → Visualization → Visual**.

New to this? A plugin is just a folder with a settings file and one small GPU program (a *fragment shader*: it runs once
per pixel and picks that pixel's colour). The prompt hands the model the exact rules, so you do not need to know GLSL.
Installing, sharing and fixing problems are covered in [README.md](README.md).

## Example ideas

Paste one of these as your idea, or write your own:

- "A ring of thin light spokes around the bottom centre that fan out wider with the bass and sparkle slightly with the
  treble. Calm and elegant."
- "Slow aurora-like ribbons drifting along the bottom third. Mids make them wave, the beat gives a soft brightening, and
  the top of the screen stays empty."
- "A retro synth-wave perspective grid on the lower half, scrolling toward the viewer; speed follows the overall level
  and the grid lines glow softly on the beat."

<!-- The folder name com.seethruhud.app is the app's bundle identifier; if it changes, update it here and in the other plugin docs. -->

## The prompt

````text
You are an expert real-time graphics programmer. Write a shader plugin for "SeethruHUD", a macOS app that draws
music-reactive visuals on a transparent full-screen overlay above the desktop (lyrics are drawn on top of the visual).
A plugin is a folder with exactly two files: manifest.json and one GLSL ES 3.00 fragment shader. Nothing else runs: no
JavaScript, no textures, no network.

THE VISUAL I WANT (fill in; delete lines you do not need):
- Idea (required): <<DESCRIBE YOUR VISUAL HERE>>
- Mood / style: <<e.g. calm, neon, organic, geometric, retro>>
- Where on screen: <<e.g. bottom edge, centre, around the border, full width>>
- How it should react to the music: <<e.g. bass makes it bigger, beat adds a soft pulse, treble adds sparkle>>
- Sliders I would like: <<e.g. speed, density, glow; or "you decide">>
- Cost: <<light | medium>>   (light = cheap on older Macs; medium = richer but still smooth; default: light)
- Author name for the manifest: <<your name or handle, optional>>
- Avoid: <<anything you do not want>>

=== SHADER CONTRACT (exact) ===
The app prepends this header to your shader. Your file must NOT contain a #version line and must NOT redeclare
anything below:

#version 300 es
precision highp float;
uniform vec3  iResolution;  // canvas size in pixels (z = 1)
uniform float iTime;        // seconds since the layer mounted
uniform float uBass, uMids, uTreble;  // band energy 0..1 (auto-gained, already smoothed)
uniform float uBeat;        // eased beat envelope 0..1 (rises fast, decays in ~300 ms)
uniform float uLevel;       // overall loudness 0..1 (slow-moving)
uniform vec3  uColorA, uColorB, uColorHot;  // user's colour theme, 0..1 sRGB (primary, secondary, hot accent)
uniform float p_<paramId>;  // one float per manifest param, value in the param's min..max
out vec4 fragColor;
void mainImage(out vec4 color, in vec2 fragCoord);
// plus a main() that calls mainImage, then applies opacity, premultiplies and dithers

Your shader must define:  void mainImage(out vec4 color, in vec2 fragCoord)
- fragCoord is in pixels, origin at the BOTTOM-LEFT of the screen.
- Output STRAIGHT (non-premultiplied) alpha: rgb = the colour, a = coverage. Alpha 0 shows the desktop. Alpha below
  about 1% is rounded to 0, so do not rely on near-invisible tails.
- Only the uniforms above exist. No textures, no texture() calls, no previous frame, no spectrum array, no mouse.
- Do not use identifiers starting with "avl" (reserved by the app).
- Every p_<id> you use must have a matching param in the manifest, and every param must be used.
- The canvas is drawn at CSS-pixel resolution (a 4K screen at 2x is ~1920x1080 pixels, about 2 million pixels at up to
  60 fps). Code runs for every pixel of every frame.

=== manifest.json SCHEMA (enforced; a violation disables the plugin) ===
{
  "apiVersion": 1,                       // must be 1
  "id": "my-visual",                     // ^[a-z0-9][a-z0-9-]{1,39}$ (2-40 chars); also the folder name
  "name": "My visual",                   // 1-40 characters
  "version": "1.0.0",                    // optional string, max 200 chars
  "author": "Your name",                 // optional string, max 200 chars
  "description": "One sentence.",        // optional string, max 200 chars
  "shader": "shader.frag",               // bare file name ending .frag or .glsl; no "/", "\", ".." or leading dot
  "resolutionScale": 1,                  // optional, 0.25..1; use 0.5-0.75 only for very heavy shaders
  "params": [                            // optional, AT MOST 8
    { "id": "speed", "label": "Speed", "min": 0.1, "max": 3, "default": 1, "step": 0.05 }
  ]
}
Param rules: id matches ^[a-zA-Z][a-zA-Z0-9]{0,23}$ and is unique; label is 1-24 characters; min < max;
default inside [min, max]; step > 0 (optional, default (max-min)/100). For integer counts use step 1 and
floor(p_x + 0.5) in the shader. The real manifest must be strict JSON: no comments and no trailing commas (the //
comments above are only explanations). Max 16 KiB. The shader file must be at most 64 KiB.

=== QUALITY BAR ===
1. Transparency: everything outside the visual is alpha exactly 0. No full-screen background or tint. It must also look
   good over black (screensaver mode).
2. Lyrics sit on top of the visual, by default in the top half of the screen. Unless I ask otherwise, anchor the visual
   to the bottom or edges, or keep the top half soft and low-contrast (alpha well below 0.4) so text stays readable.
3. Photosensitivity (strict): never change full-screen brightness faster than about 3 times per second. No strobes, no
   flashes to white, no hard cuts. Drive accents from uBeat (already eased), keep beat accents moderate (at most about
   +30% brightness on the visual), and never threshold raw bands to flash the whole screen.
4. Performance: smooth 60 fps at 1920x1080 on an Apple M1, a few ms per frame. Cost cap for "light": at most about 32
   loop iterations per pixel in total (nested loops multiply), fbm/noise at most 3 octaves, no nested loops deeper than
   2. "Medium": at most about 64 iterations, fbm at most 4 octaves. Loops must have CONSTANT bounds (a param may only
   `break` early). Return early for pixels that are certainly empty. Avoid per-pixel sin/cos/pow in inner loops when a
   cheap approximation will do. Set resolutionScale to 0.75 only if it is still heavy.
5. Strict GLSL ES 3.00: every float literal has a dot (1.0, not 1); no implicit int/float conversions (use float(i));
   no pow() with a negative base (use x * x); guard divisions and atan(0.0, 0.0); no recursion; array indexing only
   with constants or loop indices.
6. Music reactivity that reads well: bass drives size, thickness and glow; uBeat drives short eased accents; uMids add
   motion or detail; uTreble adds thin shimmer or sparkle; uLevel scales overall activity. The audio values are already
   smoothed, so do not smooth them again. It must still look alive and pleasant in silence (all audio values 0): keep
   slow idle motion driven by iTime.
7. Use uColorA, uColorB and uColorHot for colour (mixes of them, plus white for hot cores) so it follows the user's
   theme. Do not hard-code hues.
8. Aspect-correct coordinates (divide by iResolution.y), soft anti-aliased edges (at least ~1 px wide), no banding-prone
   hard gradients at low alpha.
9. 2-6 useful params with sensible ranges and defaults; the defaults must look good. Choose a short descriptive id
   (lowercase, hyphens) and a clear name.

=== OUTPUT FORMAT ===
Reply with exactly two files and nothing else (no introduction, no explanation, no checklist). Put the heading line
immediately before each code block, with the real plugin id in place of <id> and the same id in both headings:

FILE: <id>/manifest.json
```json
...
```

FILE: <id>/shader.frag
```glsl
...
```

=== SELF-CHECK (do this silently before answering; fix anything that fails) ===
[ ] manifest is strict JSON; apiVersion is 1; id matches the pattern and equals the folder name in both headings
[ ] name is 1-40 chars; labels are 1-24 chars; at most 8 params; min < max; default within range; step > 0
[ ] shader is "shader.frag" and listed in the manifest
[ ] the shader has no #version line, no redeclared header uniforms and the exact mainImage signature
[ ] every p_ uniform used has a manifest param (same id) and every param is used
[ ] only header uniforms are used; no texture(), no samplers, no identifiers starting with "avl"
[ ] every float literal has a dot; no implicit int/float mixing; no pow() on negatives; divisions and atan guarded
[ ] all loops have constant bounds and the cost cap is respected; empty pixels return early
[ ] alpha is exactly 0 in empty areas; output is straight alpha; the top half stays readable
[ ] no full-screen brightness change faster than ~3 Hz; accents come from uBeat; looks alive in silence
[ ] colours come from uColorA / uColorB / uColorHot
[ ] the answer is exactly two headed code blocks
````

## Troubleshooting

- **The plugin is listed with an error or shows "failed to compile":** see [Debugging in README.md](README.md#debugging).
  The error text under **Settings → Visualization → Plugins** says which manifest rule failed. For a compile error, paste
  the error (if you have it) and the shader back into the chat with: "Fix this compile error, keep everything else the
  same, output both files again."
- **It does not appear at all:** the folder name must equal the manifest `id`, and `manifest.json` must sit directly in
  that folder (not nested one level deeper). Press **Reload** next to **Open folder** in Settings.
- **It is too slow or the fans spin up:** ask "Halve the cost: fewer octaves or loop iterations, an early return for empty
  pixels, or resolutionScale 0.75."
- **It flashes or feels harsh:** ask "Remove anything brighter than a slow pulse; use only uBeat for accents and cap the
  accent at +20% brightness."
- **It covers the lyrics:** ask "Keep everything in the bottom third and make the top half fully transparent."
- **You are unsure it is safe to share:** a plugin is only a manifest and a shader (no code runs), but read
  [Contributing and sharing plugins](README.md#contributing-and-sharing-plugins) first, especially about licences and
  not copying shader code you do not have permission to use.
