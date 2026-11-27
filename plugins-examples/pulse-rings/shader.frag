// Pulse rings: soft concentric rings that travel outward from the bottom centre.
// Bass breathes the radius and width, the beat kicks ring brightness, treble adds shimmer.
// Straight alpha: empty space is alpha 0 so the desktop shows through.

void mainImage(out vec4 color, in vec2 fragCoord) {
    vec2 res = iResolution.xy;
    // Origin at bottom centre, units of screen height, y up.
    vec2 p = (fragCoord - vec2(0.5 * res.x, 0.0)) / res.y;
    float r = length(p);
    float px = 1.0 / res.y;

    float n = clamp(floor(p_rings + 0.5), 2.0, 12.0);
    float t = iTime * p_speed;

    // The rings fill about 1.15 screen heights; bass breathes them outward.
    float breathe = 1.0 + 0.16 * uBass + 0.04 * uLevel;
    float span = 1.15 * breathe;
    float spacing = span / n;

    // Rings move outward over time.
    float ph = r / spacing - t * 0.5;
    float idx = floor(ph);
    float f = fract(ph);
    float d = abs(f - 0.5) * spacing;

    // Soft ring profile: sharp core plus a wide glow.
    float w = max(0.006 + 0.014 * uBass, 1.5 * px);
    float core = exp(-(d * d) / (w * w));
    float glow = exp(-(d * d) / (6.0 * w * w)) * 0.22;

    // Fade in near the origin and out at the outer edge.
    float fadeIn = smoothstep(0.0, 0.6 * spacing, r);
    float fadeOut = 1.0 - smoothstep(0.55 * span, span, r);

    // Per-ring variation, beat kick and a slow treble shimmer.
    float h = fract(sin(idx * 12.9898) * 43758.5453);
    float shimmer = 1.0 + 0.25 * uTreble * sin(atan(p.x, p.y) * 9.0 + t * 1.3 + h * 6.28);
    float bright = (0.45 + 0.25 * uMids + 0.6 * uBeat) * (0.75 + 0.25 * h) * shimmer;

    float intensity = (core + glow) * bright * fadeIn * fadeOut;

    // Colour from theme A (inner) to B (outer); the beat warms ring cores toward the hot colour.
    float along = clamp(r / span, 0.0, 1.0);
    vec3 col = mix(uColorA, uColorB, along);
    col = mix(col, uColorHot, clamp(core * uBeat * 0.6, 0.0, 1.0));

    // A faint warm glow where the rings are born.
    float origin = exp(-(r * r) / 0.004) * (0.25 + 0.5 * uBass);
    col = mix(col, uColorHot, clamp(origin, 0.0, 1.0));
    intensity += origin;
    // Let the space between rings go fully transparent (no veil over a black background).
    intensity *= smoothstep(0.015, 0.06, intensity);

    float alpha = clamp(1.0 - exp(-1.6 * intensity), 0.0, 1.0);
    color = vec4(clamp(col, 0.0, 1.0), alpha);
}
