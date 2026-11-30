# Starter prompt for AI-generated visualizations

Use this prompt to have any capable AI model (ChatGPT, Claude, Gemini, a local model) write a visualization plugin for
SeethruHUD. You describe the look you want; the model asks a couple of quick questions (optional) and returns two files
you can drop straight into the app.

**How to use it**

1. Copy everything inside the big fence below into a new chat.
2. Replace `<<WRITE YOUR IDEA IN PLAIN WORDS>>` with what you want to see (keep it as simple as you like).
3. Send it. If the model asks 2-4 quick lettered questions, reply with your picks, or reply `just build it` to skip.
4. The model answers with two files: `manifest.json` and `shader.frag`.
5. Save them in a folder named after the plugin id, for example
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

USER IDEA:
<<WRITE YOUR IDEA IN PLAIN WORDS>>

=== STEP 1: FEASIBILITY & QUICK QUESTIONS (before writing any code) ===
1. Feasibility check: if the idea asks for something a stateless single-pass fragment shader cannot do well (for example
   photorealistic animals, readable text, faces, or multi-frame feedback trails), briefly explain why and suggest 1-2
   abstract, geometric, or atmospheric alternatives that capture the same mood, then ask which the user prefers.
2. Otherwise, if key details are open (placement, mood, reactivity, or cost), ask 2-4 short lettered questions with
   concise options so the user can reply with just letters (e.g. "A2, B1"). Include a brief note that they can reply
   "just build it" or "use defaults" to skip straight to the files.
   - If you offer a "fill the screen" placement option, note that empty background pixels must still stay completely
     transparent (alpha 0.0, no dark background or void tint) because the same shader runs over the desktop and over
     black in screensaver mode.
   - If you ask for an optional author name/handle, omit "author" from manifest.json if they skip it (never default it
     to "SeethruHUD").
3. Turn discipline: EITHER ask your 2-4 questions and wait (with zero code in that reply), OR (once answered, or if the
   user said "just build it" / "use defaults") output ONLY the two headed code blocks described in OUTPUT FORMAT below.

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
  "author": "Your name",                 // optional string, max 200 chars (omit if not provided)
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

=== QUALITY BAR & SHADER CRAFT ===
1. Transparency (strict): everything outside the visual is alpha exactly 0.0. No full-screen background, vignette, or
   dark tint. It must look clean over a bright desktop (overlay mode) AND over black (screensaver mode).
2. Straight-alpha colour & glow: when accumulating additive light (vec3 Irgb), take its scalar intensity
   I = max(Irgb.r, max(Irgb.g, Irgb.b)), compute colour from the unscaled intensity first, then fade alpha (never scale
   I before dividing):
     vec3 rgb = Irgb / max(I, 1e-4);
     float a = clamp(I, 0.0, 1.0) * smoothstep(0.004, 0.02, I);
     color = vec4(clamp(rgb, 0.0, 1.0), a);
3. Lyrics sit on top of the visual, by default in the top half of the screen. Unless asked otherwise, anchor the visual
   to the bottom or edges, or keep the top half soft and low-contrast (alpha well below 0.4) so text stays readable.
4. Photosensitivity (strict): never change full-screen brightness faster than about 3 times per second. No strobes, no
   flashes to white, no hard cuts. Drive accents from uBeat (already eased), keep beat accents moderate (at most about
   +30% brightness on the visual), and never threshold raw bands to flash the whole screen.
5. Performance: smooth 60 fps at 1920x1080 on an Apple M1, a few ms per frame. Cost cap for "light" (default): at most
   about 32 loop iterations per pixel in total (nested loops multiply), fbm/noise at most 3 octaves, no nested loops
   deeper than 2. "Medium": at most about 64 iterations, fbm at most 4 octaves. Loops must have CONSTANT bounds (a param
   may only `break` early). Return early for pixels that are certainly empty. Avoid per-pixel sin/cos/pow in inner
   loops when a cheap approximation will do. Set resolutionScale to 0.75 only if it is still heavy.
6. Craft & anti-aliasing:
   - Use fwidth() or pixel-sized smoothstep() for crisp, >=1 px anti-aliased edges without shimmer or banding.
   - Avoid polar seams (atan(y, x) wrap discontinuities) by driving angular patterns with sin(k * a) / cos(k * a),
     symmetric folds, or 2D/3D coordinates.
   - Prefer analytic 3D/2.5D projections and closed-form SDFs over heavy raymarching loops.
   - Add white-hot cores (mix(themeColor, vec3(1.0), coreMask)) on bright peaks so highlights pop cleanly.
7. Strict GLSL ES 3.00: every float literal has a dot (1.0, not 1); no implicit int/float conversions (use float(i));
   no pow() with a negative base (use x * x); guard divisions and atan(0.0, 0.0); no recursion; array indexing only
   with constants or loop indices.
8. Music reactivity that reads well: uBass drives size, thickness and glow; uBeat drives short eased accents; uMids add
   motion or detail; uTreble adds thin shimmer or sparkle; uLevel scales overall activity. The audio values are already
   smoothed, so do not smooth them again. It must still look alive and pleasant in silence (all audio values 0): keep
   slow idle motion driven by iTime.
9. Use uColorA, uColorB and uColorHot for colour (mixes of them, plus white for hot cores) so it follows the user's
   theme. Do not hard-code hues.
10. Aspect-correct coordinates (divide by iResolution.y). 2-6 useful params with sensible ranges; the defaults must look
    good. Choose a short descriptive id (lowercase, hyphens) and a clear name.

=== OUTPUT FORMAT ===
When generating the plugin, reply with exactly two files and nothing else (no introduction, no explanation, no
checklist). Put the heading line immediately before each code block, with the real plugin id in place of <id> and the
same id in both headings:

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
[ ] author is omitted unless the user provided one (never "SeethruHUD")
[ ] shader is "shader.frag" and listed in the manifest
[ ] the shader has no #version line, no redeclared header uniforms and the exact mainImage signature
[ ] every p_ uniform used has a manifest param (same id) and every param is used
[ ] only header uniforms are used; no texture(), no samplers, no identifiers starting with "avl"
[ ] every float literal has a dot; no implicit int/float mixing; no pow() on negatives; divisions and atan guarded
[ ] all loops have constant bounds and the cost cap is respected; empty pixels return early
[ ] alpha is exactly 0.0 in empty areas; output is straight alpha (rgb computed before alpha fade); top half readable
[ ] no full-screen brightness change faster than ~3 Hz; accents come from uBeat (+30% max); looks alive in silence
[ ] colours come from uColorA / uColorB / uColorHot (plus white for hot cores)
[ ] the answer is either 2-4 questions (no code) OR exactly two headed code blocks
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
