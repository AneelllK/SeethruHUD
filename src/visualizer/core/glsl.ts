import * as THREE from "three";

/** Applies the renderer's ACES tone mapping + sRGB output inside ShaderMaterials. */
export const OUTPUT_FRAG = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

/**
 * Final-stage anti-banding for dark output. The 8-bit canvas turns smooth, very dark
 * gradients (gas edges, halos) into visible contour steps and leaves faint grey haze where
 * the shader output is a hair above zero. `finishDark(rgb)` runs on the already tone-mapped,
 * sRGB-encoded colour: it fades anything below ~2 levels to exact black (so empty sky is
 * true black / fully transparent) and adds +-0.75 level of interleaved-gradient noise
 * (Jimenez; blue-ish spectrum, static so it never shimmers) elsewhere. The noise is gated
 * by the same fade, so pure-black pixels stay pure black instead of speckling.
 */
/** Dither amplitude in 8-bit levels (triangular, so +-amp at most). */
export const DITHER_AMP = 0.75;
export const DITHER_GLSL = /* glsl */ `
  float ign(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }
  vec3 finishDark(vec3 c) {
    float m = max(c.r, max(c.g, c.b));
    float k = smoothstep(0.5 / 255.0, 2.5 / 255.0, m);
    // Triangular-distributed noise in [-1, 1] levels from two decorrelated samples.
    float n = ign(gl_FragCoord.xy) + ign(gl_FragCoord.yx + 17.0) - 1.0;
    return max(c * k + n * (${DITHER_AMP.toFixed(2)} * k / 255.0), 0.0);
  }
`;

/**
 * Edge-focus mask: 0.04 in the middle of the screen rising smoothly to 1 at the four edges, from
 * `s` = |position| in -1..1 screen units. The distance is a rounded square (p = 4 norm) so the mask
 * has no diagonal creases or straight iso-contours (a max(|x|, |y|) box shows as a faint X and a
 * rectangle on smooth gas).
 */
export const EDGE_MASK_GLSL = /* glsl */ `
  float edgeMask(vec2 s) {
    vec2 s2 = s * s;
    float d = sqrt(sqrt(dot(s2, s2)));
    return 0.04 + 0.96 * smoothstep(0.08, 1.0, d);
  }
`;

/** Vertex shader for a screen-covering quad (PlaneGeometry 2x2). */
export const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }
`;

/** hash / value noise / fbm helpers. */
export const NOISE_GLSL = /* glsl */ `
  float hash11(float p) {
    p = fract(p * 0.1031); p *= p + 33.33; p *= p + p;
    return fract(p);
  }
  float hash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1, 0)), u.x),
               mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 11.7; a *= 0.5; }
    return s;
  }
`;

/** A 2x2 plane drawn behind everything (no depth, clip-space positions). */
export function createFullscreenQuad(material: THREE.ShaderMaterial): THREE.Mesh {
  material.depthTest = false;
  material.depthWrite = false;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -100;
  return mesh;
}

/** Frees geometries, materials and textures under `root`. */
export function disposeObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const renderable = obj as THREE.Mesh;
    renderable.geometry?.dispose();
    const mat = renderable.material as THREE.Material | THREE.Material[] | undefined;
    if (!mat) return;
    for (const m of Array.isArray(mat) ? mat : [mat]) {
      for (const value of Object.values(m)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      m.dispose();
    }
  });
}

export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Frame-rate independent exponential smoothing factor for time constant tau (s). */
export const ease = (dt: number, tau: number): number => 1 - Math.exp(-dt / tau);
