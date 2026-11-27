/**
 * GPU finishing stage of the aurora. The CPU paints the sky into a small float buffer (RGB light,
 * 0..~255 per channel, see aurora.ts); this uploads it as a half-float texture and draws it at the
 * output resolution with
 *   - B-spline bicubic sampling (a 3x enlargement of a smooth field shows no blocks or diamonds), and
 *   - the dither applied per output pixel (and per colour channel), so the noise is 1 pixel fine
 *     instead of being enlarged with the buffer into blotches along the ribbon edges.
 * Output is premultiplied light (alpha = brightest channel), exactly transparent where there is no light.
 * Everything is optional: `AuroraGpu.create()` returns null when WebGL2 or float textures are missing
 * (and `ok` turns false if the context is lost), and the caller keeps its CPU path.
 */

const VERT = `#version 300 es
void main() {
  // One oversized triangle covering the viewport.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uSrc;   // source texture size, texels
uniform vec2 uOut;   // output size, pixels
out vec4 o;

// Cubic B-spline sampling with four bilinear taps (Sigg & Hadwiger): C2-smooth, no overshoot.
vec3 bicubic(vec2 uv) {
  vec2 x = uv * uSrc - 0.5;
  vec2 i = floor(x);
  vec2 f = x - i;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (3.0 * f * f * f - 6.0 * f * f + 4.0) / 6.0;
  vec2 w2 = (-3.0 * f * f * f + 3.0 * f * f + 3.0 * f + 1.0) / 6.0;
  vec2 w3 = f * f * f / 6.0;
  vec2 g0 = w0 + w1;
  vec2 g1 = w2 + w3;
  vec2 p0 = (i - 1.0 + w1 / g0 + 0.5) / uSrc;
  vec2 p1 = (i + 1.0 + w3 / g1 + 0.5) / uSrc;
  vec3 a = texture(uTex, vec2(p0.x, p0.y)).rgb;
  vec3 b = texture(uTex, vec2(p1.x, p0.y)).rgb;
  vec3 c = texture(uTex, vec2(p0.x, p1.y)).rgb;
  vec3 d = texture(uTex, vec2(p1.x, p1.y)).rgb;
  return mix(mix(c, d, g1.x / (g0.x + g1.x)), mix(a, b, g1.x / (g0.x + g1.x)), g0.y / (g0.y + g1.y));
}

// Interleaved gradient noise: a fine, static, evenly spread pattern in [0, 1).
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

void main() {
  // GL's origin is bottom-left; the buffer's first row is the top of the sky.
  vec2 uv = vec2(gl_FragCoord.x / uOut.x, 1.0 - gl_FragCoord.y / uOut.y);
  vec3 c = max(bicubic(uv), 0.0);
  float m = max(c.r, max(c.g, c.b));
  if (m > 200.0) {
    // soft shoulder instead of a hard clip: no flat, saturated patches
    c *= (200.0 + 55.0 * (1.0 - exp(-(m - 200.0) / 55.0))) / m;
  }
  // Unbiased dither to 8 bits at the output resolution (floor(x + u) keeps exact zeros at zero).
  vec2 p = gl_FragCoord.xy;
  vec3 q = floor(c + vec3(ign(p), ign(p + vec2(37.0, 17.0)), ign(p + vec2(91.0, 53.0))));
  q = min(q, 255.0);
  o = vec4(q / 255.0, max(q.r, max(q.g, q.b)) / 255.0);
}`;

export class AuroraGpu {
  /** The output canvas (premultiplied RGBA, preserved between draws): drawImage it where the sky belongs. */
  readonly canvas: HTMLCanvasElement;
  /** False once the context is lost or an upload failed: switch back to the CPU path. */
  ok = true;
  private readonly gl: WebGL2RenderingContext;
  private readonly tex: WebGLTexture;
  private readonly uSrc: WebGLUniformLocation | null;
  private readonly uOut: WebGLUniformLocation | null;
  private sw = 0;
  private sh = 0;
  private ow = 0;
  private oh = 0;
  private checks = 0;
  private readonly onLost = (e: Event): void => {
    e.preventDefault();
    this.ok = false;
  };

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, tex: WebGLTexture, prog: WebGLProgram) {
    this.canvas = canvas;
    this.gl = gl;
    this.tex = tex;
    this.uSrc = gl.getUniformLocation(prog, "uSrc");
    this.uOut = gl.getUniformLocation(prog, "uOut");
    canvas.addEventListener("webglcontextlost", this.onLost);
  }

  /** Builds the pipeline, or returns null when WebGL2 (with linear-filtered half floats, which core WebGL2 guarantees) is unavailable. */
  static create(): AuroraGpu | null {
    try {
      if (typeof document === "undefined") return null;
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2", {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: true,
        powerPreference: "low-power",
      }) as WebGL2RenderingContext | null;
      if (!gl || typeof gl.createShader !== "function") return null;
      const compile = (type: number, src: string): WebGLShader | null => {
        const s = gl.createShader(type);
        if (!s) return null;
        gl.shaderSource(s, src);
        gl.compileShader(s);
        return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
      };
      const vs = compile(gl.VERTEX_SHADER, VERT);
      const fs = compile(gl.FRAGMENT_SHADER, FRAG);
      const prog = gl.createProgram();
      if (!vs || !fs || !prog) return null;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
      const tex = gl.createTexture();
      if (!tex) return null;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.useProgram(prog);
      gl.uniform1i(gl.getUniformLocation(prog, "uTex"), 0);
      gl.disable(gl.BLEND);
      gl.clearColor(0, 0, 0, 0);
      return new AuroraGpu(canvas, gl, tex, prog);
    } catch {
      return null;
    }
  }

  /** Output size in pixels (the canvas backing store). */
  resize(w: number, h: number): void {
    if (w === this.ow && h === this.oh) return;
    this.ow = w;
    this.oh = h;
    this.canvas.width = w;
    this.canvas.height = h;
    this.gl.viewport(0, 0, w, h);
  }

  /** Uploads the float RGB light buffer (`w` x `h`, rows top to bottom) and draws it at the output size. */
  render(light: Float32Array, w: number, h: number): void {
    if (!this.ok || this.gl.isContextLost()) {
      this.ok = false;
      return;
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (w !== this.sw || h !== this.sh) {
      this.sw = w;
      this.sh = h;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16F, w, h, 0, gl.RGB, gl.FLOAT, light);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGB, gl.FLOAT, light);
    }
    gl.uniform2f(this.uSrc, w, h);
    gl.uniform2f(this.uOut, this.ow, this.oh);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // getError() can stall the pipeline: only check the first uploads (a driver that cannot do half-float RGB fails there).
    if (this.checks < 3) {
      this.checks++;
      if (gl.getError() !== gl.NO_ERROR) this.ok = false;
    }
  }

  dispose(): void {
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.ok = false;
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
