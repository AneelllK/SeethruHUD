import * as THREE from "three";
import { createFullscreenQuad, disposeObject, DITHER_GLSL, EDGE_MASK_GLSL, ease, FULLSCREEN_VERT, NOISE_GLSL, OUTPUT_FRAG } from "../glsl";
import { DEFAULT_THEME, getTheme, type Rgb, type Theme } from "../../themes";
import { NebulaLight, PUMP_BASE, PUMP_BLOOM, PUMP_SWELL } from "./nebulaLight";
import { NebulaMotion, SHAKE_MAX_OFFSET } from "./nebulaMotion";
import type { SceneFactory, VisualizerBands, VisualizerScene } from "../types";

const STAR_COUNT = 14000;
const DEPTH = 320;
const SPREAD = 95;

// ---------------------------------------------------------------- nebula backdrop
const NEBULA_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uBass;
  uniform float uMids;
  uniform float uTreble;
  uniform float uAspect;
  uniform float uWarp;
  uniform float uBeat;
  uniform float uEdge;
  uniform float uFlow;     // accumulated flow time (mids speed it up)
  uniform float uLum;      // slow loudness swell 0..1 (see nebulaLight.ts)
  uniform float uBloom;    // small eased beat pulse 0..0.7
  uniform float uRipple;   // beat ripple strength 0..1 (eased in, fades out)
  uniform float uRippleR;  // ripple ring radius (aspect-corrected screen units)
  uniform float uZoom;     // push-in: bass swell + beat punch (geometry only, never brightness)
  uniform float uSwirl;    // accumulated rotation of the whole field (rad)
  uniform float uTwist;    // extra rotation per unit radius: the field winds into a spiral (rad)
  uniform vec2 uShake;     // jitter offset (field units)
  uniform vec3 uDeep;
  uniform vec3 uMid;
  uniform vec3 uHot;
  varying vec2 vUv;
  ${NOISE_GLSL}
  ${DITHER_GLSL}
  ${EDGE_MASK_GLSL}
  void main() {
    // Bass and beats push the field in (zoom), swirl and twist it, and shake it. All of this is motion of
    // the gas pattern, driven by eased envelopes on the CPU; brightness is handled separately (see pump).
    // Beat ripple: a soft, wavy front travelling out from the centre. The front is bent by slow angular waves
    // (a perfect circle reads as a ring), wide (about 0.3 screen heights), it bends the field a little outwards and
    // shifts the gas colour toward the hot end only where there is gas (see h below). Not a brightness pop.
    vec2 pc = (vUv - 0.5) * vec2(uAspect, 1.0);
    float rr = length(pc);
    float a0 = atan(pc.y + 1e-5, pc.x);
    float rw = rr + 0.09 * sin(a0 * 3.0 + uRippleR * 5.0 + uTime * 0.2) + 0.05 * sin(a0 * 5.0 - uTime * 0.35 + 1.7);
    float ring = exp(-pow((rw - uRippleR) / 0.3, 2.0)) * uRipple;
    vec2 p = (pc + pc / max(rr, 0.001) * ring * 0.025) * 2.2 / (1.0 + uZoom);
    float ang = uSwirl + uTwist * length(p);
    float cs = cos(ang), sn = sin(ang);
    p = mat2(cs, -sn, sn, cs) * p + uShake;
    float t = uFlow * 0.03;
    // Domain-warped fbm for drifting gas.
    vec2 q = vec2(fbm(p + vec2(t, -t * 0.7)), fbm(p + vec2(5.2, 1.3) - t));
    float n = fbm(p + 2.4 * q + vec2(-t * 0.6, t * 0.4));
    // Filaments: ridges where the warped field crosses 0.5 give the gas clear structure.
    float ridge = pow(1.0 - abs(n * 2.0 - 1.0), 5.0);
#ifdef TRANSPARENT
    float dens = smoothstep(0.36, 0.72, n);
    dens = dens * sqrt(dens);                       // soft falloff, still visible gaps
    float core = smoothstep(0.58, 0.88, n);
#else
    float dens = smoothstep(0.50, 0.84, n);
    dens *= dens;                                   // contrast: dark gaps, rich cores
    float core = smoothstep(0.66, 0.95, n);
#endif

    vec3 navy = vec3(0.004, 0.007, 0.026);
    // Colour drifts slowly within the theme (two incommensurate slow waves) and rides the ripple.
    float h = clamp(q.x * 1.5 - 0.15 + uMids * 0.2 + uTreble * 0.08 + sin(uTime * 0.03) * 0.15
                    + 0.09 * sin(uTime * 0.11 + n * 2.5) + 0.22 * ring * (0.4 + 0.9 * n), 0.0, 1.0);
    vec3 cloud = mix(mix(uDeep, uMid, smoothstep(0.1, 0.5, h)), uHot, smoothstep(0.5, 0.95, h));

    // Brightness follows a slow loudness swell plus a tiny eased bloom on beats (about 5%): nothing flashes.
    float pump = ${PUMP_BASE.toFixed(2)} + ${PUMP_SWELL.toFixed(2)} * uLum + ${PUMP_BLOOM.toFixed(2)} * uBloom + 0.04 * ring;
#ifdef TRANSPARENT
    vec3 col = (cloud * dens * 1.5 + uHot * core * 0.4 + uMid * ridge * dens * 0.55) * pump;
#else
    float vig = 1.0 - smoothstep(0.4, 1.6, length(vUv - 0.5) * 1.7);
    vec3 col = navy + (cloud * dens * 0.7 + uHot * core * 0.18 + uMid * ridge * dens * 0.25) * pump;
    col *= mix(0.5, 1.0, vig);
#endif
    // Edge focus: 0 = uniform, 1 = only near the four edges (centre almost clear).
    col *= mix(1.0, edgeMask(abs(vUv * 2.0 - 1.0)), uEdge);

#ifdef TRANSPARENT
    gl_FragColor = vec4(col, 1.0);
    ${OUTPUT_FRAG}
    gl_FragColor.rgb = finishDark(gl_FragColor.rgb);
    // Premultiplied light: alpha follows the brightest channel, so empty sky stays fully transparent.
    gl_FragColor.a = max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b));
#else
    gl_FragColor = vec4(col, 0.97);
    ${OUTPUT_FRAG}
    gl_FragColor.rgb = finishDark(gl_FragColor.rgb);
#endif
  }
`;

// ---------------------------------------------------------------- stars
const STAR_VERT = /* glsl */ `
  attribute vec4 aSeed;      // x: size, y: colour pick, z: phase, w: speed variation
  uniform float uTravel;     // accumulated forward distance
  uniform float uWarp;       // 0..1 smoothed warp amount
  uniform float uTreble;
  uniform float uMids;
  uniform float uTime;
  uniform float uBeat;
  uniform float uEdge;
  uniform vec3 uTintA;
  uniform vec3 uTintB;
  uniform float uPixelRatio;
  uniform vec2 uRes;         // drawing buffer size in pixels
  ${EDGE_MASK_GLSL}
  varying vec2 vDir;
  varying float vLen;
  varying float vRadius;
  varying float vAlpha;
  varying vec3 vColor;

  const float DEPTH = ${DEPTH.toFixed(1)};

  void main() {
    // Distance ahead of the camera: wraps so the field is endless.
    float d = mod(position.z - uTravel * aSeed.w, DEPTH);
    vec3 head = (modelViewMatrix * vec4(position.xy, -d, 1.0)).xyz;
    float trail = uWarp * (8.0 + aSeed.w * 10.0) + 0.2;
    vec3 tail = (modelViewMatrix * vec4(position.xy, -(d + trail), 1.0)).xyz;

    vec4 ch = projectionMatrix * vec4(head, 1.0);
    vec4 ct = projectionMatrix * vec4(tail, 1.0);
    vec2 nh = ch.xy / max(ch.w, 0.001);
    vec2 nt = ct.xy / max(ct.w, 0.001);
    vec2 delta = (nt - nh) * 0.5 * uRes;
    float len = min(length(delta), 40.0);
    vDir = len > 0.001 ? delta / length(delta) : vec2(1.0, 0.0);
    vLen = len;

    float radius = clamp(aSeed.x * uPixelRatio * clamp(22.0 / d, 0.6, 2.5) * (1.0 + 0.15 * uBeat), 0.55, 3.6);
    vRadius = radius;
    gl_PointSize = len + radius * 4.0 + 2.0;
    gl_Position = vec4((nh + nt) * 0.5, 0.0, 1.0);

    // Colour: mostly cool white tinted by the theme, some theme-coloured stars, a few warm ones.
    float c = aSeed.y;
    vec3 white = vec3(0.88, 0.92, 1.0);
    vec3 col = c < 0.55 ? mix(white, uTintA, 0.25)
             : c < 0.75 ? uTintA
             : c < 0.9  ? uTintB
                        : vec3(1.0, 0.82, 0.55);
    col = mix(col, col.zxy * 0.5 + col * 0.6, uMids * 0.35);

    float twinkle = 0.72 + 0.28 * sin(uTime * (1.5 + aSeed.z * 3.0) + aSeed.z * 60.0);
    float sparkle = pow(max(sin(uTime * 7.0 + aSeed.z * 90.0), 0.0), 10.0) * uTreble * 4.6
                  + pow(max(sin(uTime * 3.1 + aSeed.z * 40.0), 0.0), 6.0) * uTreble * 1.2;
    float fade = smoothstep(1.0, 18.0, d) * (1.0 - smoothstep(DEPTH * 0.72, DEPTH, d));
    float bright = mix(0.3, 0.8, smoothstep(0.5, 1.6, aSeed.x));   // most stars are dim
    float conserve = 1.0 / (1.0 + len * 0.09);                       // longer streak => dimmer
    float edgeFade = mix(1.0, edgeMask(abs((nh + nt) * 0.5)), uEdge);
    vAlpha = (twinkle + sparkle) * fade * bright * conserve * (1.0 + 0.18 * uBeat + 0.2 * uTreble) * edgeFade;
    vColor = col;
  }
`;
const STAR_FRAG = /* glsl */ `
  varying vec2 vDir;
  varying float vLen;
  varying float vRadius;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    // Pixel offset from the sprite centre, in a frame aligned with the streak.
    vec2 pc = (gl_PointCoord - 0.5) * vec2(1.0, -1.0);
    float size = vLen + vRadius * 4.0 + 2.0;
    vec2 px = pc * size;
    float along = dot(px, vDir);
    float across = dot(px, vec2(-vDir.y, vDir.x));
    float dist = length(vec2(max(abs(along) - vLen * 0.5, 0.0), across));
    float core = exp(-pow(dist / vRadius, 2.0) * 1.6);
    // The Gaussian never reaches 0, but the point sprite is a hard square (half-size 2r + 1 px):
    // at its edge it still carries ~0.2% light, which tone mapping + sRGB lifts to a visible faint box
    // around every star on black. Window it to exactly 0 well inside the sprite.
    core *= 1.0 - smoothstep(1.2 * vRadius, 2.0 * vRadius, dist);
    // Streaks fade toward the tail (tail is along +vDir).
    float t = vLen > 1.0 ? clamp(0.5 - along / vLen, 0.0, 1.0) : 1.0;
    float tailFade = mix(1.0, 0.2 + 0.8 * t, smoothstep(2.0, 12.0, vLen));
    float a = core * tailFade * vAlpha;
    gl_FragColor = vec4(vColor * a, a);
    ${OUTPUT_FRAG}
#ifdef TRANSPARENT
    gl_FragColor.a = max(gl_FragColor.a, max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)));
#endif
  }
`;

function buildStars(): THREE.BufferGeometry {
  const pos = new Float32Array(STAR_COUNT * 3);
  const seed = new Float32Array(STAR_COUNT * 4);
  for (let i = 0; i < STAR_COUNT; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * SPREAD;
    pos[i * 3] = Math.cos(a) * r;
    pos[i * 3 + 1] = Math.sin(a) * r * 0.75;
    pos[i * 3 + 2] = Math.random() * DEPTH;
    seed[i * 4] = 0.5 + Math.pow(Math.random(), 8) * 1.7;
    seed[i * 4 + 1] = Math.random();
    seed[i * 4 + 2] = Math.random();
    seed[i * 4 + 3] = 0.6 + Math.random() * 0.8;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 4));
  return g;
}

export const createNebula: SceneFactory = (renderer, options): VisualizerScene => {
  const transparent = options?.transparent === true;
  const defines = transparent ? { TRANSPARENT: 1 } : {};
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, 1, 0.1, DEPTH + 50);

  const backdropMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uBass: { value: 0 },
      uMids: { value: 0 },
      uTreble: { value: 0 },
      uAspect: { value: 1 },
      uWarp: { value: 0 },
      uBeat: { value: 0 },
      uEdge: { value: 0 },
      uFlow: { value: 0 },
      uLum: { value: 0 },
      uBloom: { value: 0 },
      uRipple: { value: 0 },
      uRippleR: { value: 0 },
      uZoom: { value: 0 },
      uSwirl: { value: 0 },
      uTwist: { value: 0 },
      uShake: { value: new THREE.Vector2() },
      uDeep: { value: new THREE.Vector3() },
      uMid: { value: new THREE.Vector3() },
      uHot: { value: new THREE.Vector3() },
    },
    defines,
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: NEBULA_FRAG,
  });
  scene.add(createFullscreenQuad(backdropMat));

  const starMat = new THREE.ShaderMaterial({
    uniforms: {
      uTravel: { value: 0 },
      uWarp: { value: 0 },
      uTreble: { value: 0 },
      uMids: { value: 0 },
      uTime: { value: 0 },
      uBeat: { value: 0 },
      uEdge: { value: 0 },
      uTintA: { value: new THREE.Vector3() },
      uTintB: { value: new THREE.Vector3() },
      uPixelRatio: { value: 1 },
      uRes: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: STAR_VERT,
    fragmentShader: STAR_FRAG,
    defines,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const stars = new THREE.Points(buildStars(), starMat);
  stars.frustumCulled = false;
  scene.add(stars);

  const bu = backdropMat.uniforms;
  const su = starMat.uniforms;
  let warp = 0;
  let speed = 8;
  let travel = 0;
  let flow = 0;
  const motion = new NebulaMotion();
  const light = new NebulaLight();

  // Theme colours cross-fade (~0.4 s) by easing the live uniforms toward the target: no scene rebuild.
  const cur = { deep: new THREE.Vector3(), mid: new THREE.Vector3(), hot: new THREE.Vector3() };
  const tgt = { deep: new THREE.Vector3(), mid: new THREE.Vector3(), hot: new THREE.Vector3() };
  const set = (v: THREE.Vector3, c: Rgb): void => void v.set(c[0], c[1], c[2]);
  const brighten = (out: THREE.Vector3, v: THREE.Vector3): void => {
    out.copy(v).multiplyScalar(1 / Math.max(0.001, v.x, v.y, v.z)).multiplyScalar(0.55).addScalar(0.45);
  };
  const applyColours = (): void => {
    (bu.uDeep!.value as THREE.Vector3).copy(cur.deep);
    (bu.uMid!.value as THREE.Vector3).copy(cur.mid);
    (bu.uHot!.value as THREE.Vector3).copy(cur.hot);
    brighten(su.uTintA!.value as THREE.Vector3, cur.mid);
    brighten(su.uTintB!.value as THREE.Vector3, cur.hot);
  };
  const setTheme = (theme: Theme, snap = false): void => {
    const g = theme.gas;
    set(tgt.deep, g.deep);
    set(tgt.mid, g.mid);
    set(tgt.hot, g.hot);
    if (snap) {
      cur.deep.copy(tgt.deep);
      cur.mid.copy(tgt.mid);
      cur.hot.copy(tgt.hot);
      applyColours();
    }
  };
  setTheme(getTheme(DEFAULT_THEME), true);

  return {
    id: "nebula",
    resize(width, height, pixelRatio) {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      bu.uAspect!.value = camera.aspect;
      su.uPixelRatio!.value = pixelRatio;
      (su.uRes!.value as THREE.Vector2).set(width * pixelRatio, height * pixelRatio);
    },
    update(b: VisualizerBands, t, dt) {
      // Warp ramps in quickly on a hit and relaxes slowly: smooth, never a hard switch.
      const drive = motion.drive; // the sensitivity gain faded in over the first seconds (see NebulaMotion)
      const warmth = motion.warmth;
      const x = Math.min(1, Math.max(0, (b.bassHit * (0.8 + 0.2 * drive) - 0.28) / 0.45));
      const target = x * x * (3 - 2 * x) * warmth; // engages on a solid hit (a little easier at higher sensitivity)
      warp += (target - warp) * ease(dt, target > warp ? 0.05 : 0.1);
      speed += (6 + b.energy * 14 + warp * 45 - speed) * ease(dt, 0.35);
      travel += speed * dt;

      // Flow speed follows the mids. Light: slow swell + small bloom + beat ripple (see nebulaLight.ts).
      flow += dt * (1 + 3 * b.mids);
      const lt = light.step(b, dt);
      const k = ease(dt, 0.8); // theme colours glide over ~2 s
      cur.deep.lerp(tgt.deep, k);
      cur.mid.lerp(tgt.mid, k);
      cur.hot.lerp(tgt.hot, k);
      applyColours();
      bu.uFlow!.value = flow;
      bu.uLum!.value = lt.lum;
      bu.uBloom!.value = lt.bloom;
      bu.uRipple!.value = lt.ripple;
      bu.uRippleR!.value = lt.rippleR;

      su.uTravel!.value = travel;
      su.uWarp!.value = warp;
      su.uTreble!.value = b.treble;
      su.uMids!.value = b.mids;
      su.uBeat!.value = lt.bloom; // eased: stars swell a few percent, never pop
      bu.uBeat!.value = b.bassHit;
      su.uTime!.value = t;
      bu.uTime!.value = t;
      bu.uBass!.value = b.bass;
      bu.uMids!.value = b.mids;
      bu.uTreble!.value = b.treble;
      bu.uWarp!.value = warp;

      // --- bass / beat reactivity (zoom, swirl, twist, shake): geometry only, see NebulaMotion.
      const m = motion.step(b, dt, t);
      bu.uZoom!.value = m.zoom;
      bu.uSwirl!.value = m.swirl;
      bu.uTwist!.value = m.twist;
      (bu.uShake!.value as THREE.Vector2).set(m.shakeX, m.shakeY);

      camera.fov = 62 + warp * 6 + m.shake * 3.5;
      camera.updateProjectionMatrix();
      const sx = m.shakeX / SHAKE_MAX_OFFSET; // -1..1 (shakeX/shakeY already include the amplitude, the cap and the slew limit)
      const sy = m.shakeY / SHAKE_MAX_OFFSET;
      camera.rotation.set(
        Math.sin(t * 0.09) * 0.05 + sy * 0.008,
        Math.sin(t * 0.07) * 0.06 + sx * 0.008,
        Math.sin(t * 0.05) * 0.08 + b.mids * 0.02 * motion.warmth + sx * 0.01 + m.shake * 0.022,
      );
    },
    setTheme,
    setReactivity(sensitivity) {
      motion.setSensitivity(sensitivity);
    },
    setWarmup(w) {
      motion.setWarm(w);
    },
    setEdgeFocus(v) {
      bu.uEdge!.value = v;
      su.uEdge!.value = v;
    },
    render() {
      if (transparent) renderer.setClearColor(0x000000, 0);
      else renderer.setClearColor(0x03030a, 0.9);
      renderer.render(scene, camera);
    },
    dispose() {
      disposeObject(scene);
      scene.clear();
    },
  };
};
