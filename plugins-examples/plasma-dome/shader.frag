// Plasma dome: a "Tesla" plasma ball as a glass half-dome rising from the bottom edge.
// A glowing core at the base centre sends forked electric tendrils to the glass.
// Bass thickens and brightens the tendrils; the (already eased) beat lifts a couple of them.
// Straight alpha: everything outside the dome is alpha 0.

const int MAX_TENDRILS = 10;
const float DOME_R = 0.85;      // dome radius in screen heights

// Hash without sine (Dave Hoskins), stable on highp float.
float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Three octaves, result roughly 0..1.
float fbm3(vec2 p) {
    float s = 0.0;
    float a = 0.5;
    for (int k = 0; k < 3; k++) {
        s += a * vnoise(p);
        p = p * 2.03 + vec2(17.1, 9.2);
        a *= 0.5;
    }
    return s / 0.875;
}

void mainImage(out vec4 color, in vec2 fragCoord) {
    vec2 res = iResolution.xy;
    // Origin at bottom centre, units of screen height, y up.
    vec2 p = (fragCoord - vec2(0.5 * res.x, 0.0)) / res.y;
    float r = length(p);
    float px = 1.0 / res.y;
    float R = DOME_R;

    // Outside the dome (plus a few pixels for the rim falloff): fully transparent, skip the work.
    if (r > R + 0.02) {
        color = vec4(0.0);
        return;
    }

    float a = atan(p.x, p.y);          // 0 = straight up, -pi/2 left, +pi/2 right
    float rn = r / R;
    float t = iTime;
    float nT = clamp(floor(p_tendrils + 0.5), 4.0, 10.0);
    int nTi = int(nT);
    float glow = p_glow;
    float bass = uBass;

    float inside = 1.0 - smoothstep(R - 0.012, R, r);
    float baseW = 0.0032 + 0.0050 * bass;          // tendril core half-width
    float rimSwell = smoothstep(R - 0.07, R, r);   // tendrils spread into a contact spot at the glass

    float I = 0.0;          // accumulated plasma intensity
    vec3 C = vec3(0.0);     // intensity-weighted tint

    for (int i = 0; i < MAX_TENDRILS; i++) {
        if (i >= nTi) break;
        float fi = float(i);
        float seed = fi * 7.31 + 3.7;

        // Base direction: evenly spread, wandering slowly.
        float base = ((fi + 0.5) / nT - 0.5) * 2.5;
        base += 0.40 * sin(t * 0.23 + fi * 2.17) + 0.22 * sin(t * 0.41 + fi * 5.30);
        base = clamp(base, -1.42, 1.42);

        // fbm wander along the arc; straighter near the core.
        float wander = fbm3(vec2(r * 3.2 - t * 0.9, seed + t * 0.35)) - 0.5;
        float theta = base + wander * 1.15 * rn;
        float d = abs(a - theta) * r;

        // Slow per-tendril shimmer (well under 3 Hz) and a smooth beat selection
        // that favours about two tendrils at a time.
        float pulse = 0.85 + 0.15 * sin(t * 1.7 + fi * 3.1);
        float sel = smoothstep(0.6, 1.0, 0.5 + 0.5 * sin(t * 0.6 + fi * 2.4));
        float amp = (0.7 + 0.75 * bass) * pulse * (1.0 + 1.3 * uBeat * sel);

        float wd = max(baseW * (1.0 + 0.5 * (1.0 - rn)) * (1.0 + 2.5 * rimSwell), 1.2 * px);
        float ti = exp(-(d * d) / (wd * wd)) * 1.5 + glow * 0.0020 / (d + 0.004);

        // One fork per tendril, starting part way out and drifting to one side.
        float rf = R * (0.35 + 0.30 * hash12(vec2(seed, 1.3)));
        float bm = smoothstep(rf, rf + 0.05, r);
        if (bm > 0.0) {
            float side = hash12(vec2(seed, 4.1)) < 0.5 ? -1.0 : 1.0;
            float k = clamp((r - rf) / (R - rf), 0.0, 1.0);
            float wander2 = fbm3(vec2(r * 4.1 - t * 1.1, seed * 1.7 + 11.0 + t * 0.4)) - 0.5;
            float thetaB = theta + side * 0.42 * k + wander2 * 0.7 * k;
            float dB = abs(a - thetaB) * r;
            float wB = wd * 0.7;
            ti += (exp(-(dB * dB) / (wB * wB)) * 1.1 + glow * 0.0012 / (dB + 0.004)) * bm;
        }

        ti *= amp * inside * smoothstep(0.02, 0.07, r);
        vec3 tint = mix(uColorA, uColorHot, 0.3 + 0.7 * (1.0 - rn));
        I += ti;
        C += ti * tint;
    }

    // Faint violet haze filling the globe.
    float haze = glow * 0.05 * (1.0 - 0.6 * rn) * (0.8 + 0.4 * uLevel) * inside;
    I += haze;
    C += haze * uColorA;

    // Glowing core at the base centre, white-hot in the middle.
    float coreI = 2.4 * exp(-(r * r) / 0.0016) + glow * 0.35 * exp(-(r * r) / 0.018);
    coreI *= 0.8 + 0.5 * bass + 0.3 * uBeat;
    I += coreI;
    C += coreI * mix(uColorHot, vec3(1.0), 0.5);

    vec3 tintAvg = C / max(I, 1e-4);
    vec3 plasma = mix(tintAvg, vec3(1.0), smoothstep(0.9, 3.0, I));
    float pa = 1.0 - exp(-1.3 * I);

    // Glass: thin rim, fresnel brightening toward the edge, soft specular highlights.
    float rimD = (r - R) / max(0.005, 1.5 * px);
    float rim = exp(-rimD * rimD) * 0.45;
    float fres = pow(clamp(rn, 0.0, 1.0), 8.0) * 0.16 * inside;
    float sa = (a + 0.62) / 0.16;
    float sr = (r - 0.80 * R) / 0.035;
    float spec = exp(-sa * sa) * exp(-sr * sr) * 0.5;
    float sa2 = (a - 0.95) / 0.07;
    float sr2 = (r - 0.88 * R) / 0.015;
    float spec2 = exp(-sa2 * sa2) * exp(-sr2 * sr2) * 0.25;
    float specT = spec + spec2;
    float ga = clamp(rim + fres + specT, 0.0, 1.0);
    vec3 gcol = mix(mix(uColorA, vec3(1.0), 0.65), vec3(1.0), clamp(specT / max(ga, 1e-4), 0.0, 1.0));

    // Glass in front of the plasma ("over").
    float outA = ga + pa * (1.0 - ga);
    vec3 outC = (gcol * ga + plasma * pa * (1.0 - ga)) / max(outA, 1e-4);
    color = vec4(clamp(outC, 0.0, 1.0), clamp(outA, 0.0, 1.0));
}
