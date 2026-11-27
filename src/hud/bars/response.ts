/**
 * Spectrum -> bar heights (0..1). Pure, allocation-free after construction, no DOM.
 *
 * Modes:
 * - spectrum: log-spaced bins, each normalised against its own slow running max (+ tilt, contrast, bass kick).
 * - balanced: bass / mids / treble each auto-levelled against their own running max, so the treble area
 *   moves even when treble is quiet; mild cross-bar smoothing.
 * - weighted ("always alive"): every bar rests at REST and rises with a bass > mids > treble weighting of a
 *   mix of its own bin energy and the overall band energy.
 * - wave: the balanced half-spectrum, heavily smoothed and mirrored from the centre outward (the renderer
 *   draws it as a filled curve).
 * - mirror: the same centre-out mirrored layout, drawn as bars.
 */
import type { BarResponse } from "../../settings/featureTypes";

/** `mirror` is an extra pattern on top of the shared contract. */
export type ResponseMode = BarResponse | "mirror";
export const RESPONSE_MODES: readonly ResponseMode[] = ["spectrum", "balanced", "weighted", "wave", "mirror"];
export const isResponseMode = (v: unknown): v is ResponseMode =>
  typeof v === "string" && (RESPONSE_MODES as readonly string[]).includes(v);

/** The conditioned audio the responder needs (a subset of `Reactive`). */
export interface ResponseDrive {
  bass: number;
  mids: number;
  treble: number;
  beat: number;
  sensitivity: number;
  autoGain: boolean;
}

export const BAR_COUNT = 56;
export const F_MIN = 40;
export const F_MAX = 16000;
export const NOISE = 6 / 255; // spectrum bins below this are treated as silence
export const REST = 0.12; // resting height of the "weighted" mode
export const BAND_WEIGHTS = [1.0, 0.75, 0.55] as const; // bass, mids, treble
const REF_FLOOR_AUTO = 0.06; // a running max never drops below this (so noise isn't amplified)
const REF_FLOOR_FIXED = 0.3;
const REF_TAU = 5; // s, decay of the per-bin running max (spectrum)
const REGION_TAU = 4; // s, decay of the per-region running max (balanced / weighted / wave)
const BEAT_TAU = 0.16;
const CONTRAST = 1.7; // spectrum
const CONTRAST_SOFT = 1.35; // balanced and friends: regions are already levelled
/** Region centres on the 0..1 log-frequency axis (bass < 250 Hz, mids < 4 kHz, treble above). */
const ANCHOR = [0.15, 0.53, 0.88] as const;
const REGION_EDGE = [0.306, 0.769] as const;
/**
 * Headroom stage (every mode): the tallest bar of the last few seconds is lifted to a full-depth bar, so the
 * depth setting is honest (loud music reaches it) instead of the modes' own contrast/smoothing leaving the
 * typical peak at 60-85 %. The reference never drops below HEADROOM_FLOOR (quiet passages are lifted at most
 * 1/FLOOR, not blown up to full height), and LIFT < 1 raises the mid-height bars a little.
 */
export const HEADROOM_FLOOR = 0.5;
const HEADROOM_TAU = 4; // s, decay of the running top
const HEADROOM_ATTACK_TAU = 0.25; // s, rise (so a lone spike does not instantly rescale everything)
const LIFT = 0.92;

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Piecewise-linear value at `pos` through (ANCHOR[k], v[k]); flat outside the anchors. */
export function interp3(pos: number, a: number, b: number, c: number): number {
  if (pos <= ANCHOR[0]) return a;
  if (pos <= ANCHOR[1]) return a + ((b - a) * (pos - ANCHOR[0])) / (ANCHOR[1] - ANCHOR[0]);
  if (pos <= ANCHOR[2]) return b + ((c - b) * (pos - ANCHOR[1])) / (ANCHOR[2] - ANCHOR[1]);
  return c;
}

/** 0 bass, 1 mids, 2 treble for a log-frequency position 0..1. */
export const regionOf = (pos: number): number => (pos < REGION_EDGE[0] ? 0 : pos < REGION_EDGE[1] ? 1 : 2);

// ---- bin mapping -------------------------------------------------------------------------------

export interface BinMap {
  count: number;
  lo: Int32Array;
  hi: Int32Array;
  /** Log-frequency position of each bar's centre, 0..1. */
  pos: Float32Array;
  key: number;
}

export function makeBinMap(count: number): BinMap {
  const pos = new Float32Array(count);
  for (let i = 0; i < count; i++) pos[i] = (i + 0.5) / count;
  return { count, lo: new Int32Array(count), hi: new Int32Array(count), pos, key: -1 };
}

/** Fills the bin ranges for `count` log-spaced bars. Cheap no-op when nothing changed. */
export function fillBinMap(map: BinMap, sampleRate: number, fftSize: number, spectrumLen: number): void {
  const key = sampleRate * 1e4 + spectrumLen;
  if (map.key === key) return;
  map.key = key;
  const last = Math.max(1, spectrumLen - 1);
  const binHz = sampleRate / fftSize;
  const octaves = Math.log(F_MAX / F_MIN);
  const n = map.count;
  for (let i = 0; i < n; i++) {
    const f0 = F_MIN * Math.exp((octaves * i) / n);
    const f1 = F_MIN * Math.exp((octaves * (i + 1)) / n);
    const lo = Math.min(last, Math.max(1, Math.floor(f0 / binHz)));
    map.lo[i] = lo;
    map.hi[i] = Math.min(last, Math.max(lo, Math.ceil(f1 / binHz)));
  }
}

/** Loudest bin of each bar's range, 0..1, minus the noise floor. */
export function readLevels(spec: ArrayLike<number>, map: BinMap, out: Float32Array): void {
  for (let i = 0; i < map.count; i++) {
    let v = 0;
    for (let b = map.lo[i]!; b <= map.hi[i]!; b++) {
      const s = spec[b] ?? 0;
      if (s > v) v = s;
    }
    const raw = v / 255 - NOISE;
    out[i] = raw > 0 ? raw : 0;
  }
}

/** In-place [w, 1-2w, w] smoothing of the first `n` entries. */
export function smooth3(a: Float32Array, n: number, w: number): void {
  if (n < 2) return;
  const mid = 1 - 2 * w;
  let prev = a[0]!;
  for (let i = 0; i < n; i++) {
    const cur = a[i]!;
    const next = i + 1 < n ? a[i + 1]! : cur;
    a[i] = Math.min(1, prev * w + cur * mid + next * w);
    prev = cur;
  }
}

/** Mirrors `half[0..M)` outward from the centre of `out[0..n)` (index 0 of `half` is the centre). */
export function mirrorFromCentre(half: Float32Array, m: number, out: Float32Array, n: number): void {
  const c = (n - 1) / 2;
  for (let i = 0; i < n; i++) out[i] = half[Math.min(m - 1, Math.floor(Math.abs(i - c)))]!;
}

// ---- responder ---------------------------------------------------------------------------------

export class BarResponder {
  readonly count: number;
  readonly halfCount: number;
  /** Output heights 0..1 (valid until the next `update`). */
  readonly bars: Float32Array;
  private readonly full: BinMap;
  private readonly halfMap: BinMap;
  private readonly raw: Float32Array;
  private readonly work: Float32Array;
  private readonly runMax: Float32Array;
  private readonly region = new Float32Array(3);
  private mode: ResponseMode | null = null;
  private gMax = REF_FLOOR_AUTO;
  private top = HEADROOM_FLOOR;
  private beatEnv = 0;
  private restGain = 0;
  private silentFor = 0;

  constructor(count = BAR_COUNT) {
    this.count = count;
    this.halfCount = Math.ceil(count / 2);
    this.bars = new Float32Array(count);
    this.work = new Float32Array(count);
    this.raw = new Float32Array(count);
    this.runMax = new Float32Array(count);
    this.full = makeBinMap(count);
    this.halfMap = makeBinMap(this.halfCount);
    this.reset();
  }

  reset(): void {
    this.runMax.fill(REF_FLOOR_AUTO);
    this.region.fill(REF_FLOOR_AUTO);
    this.gMax = REF_FLOOR_AUTO;
    this.top = HEADROOM_FLOOR;
    this.beatEnv = 0;
    this.silentFor = 0;
  }

  /** The decaying beat impulse (the renderer uses it for brightness / length). */
  get beat(): number {
    return this.beatEnv;
  }

  /**
   * Computes the target heights for this frame. `live` is false when audio frames have stopped arriving
   * (the "weighted" resting height then fades out so a stalled input does not leave bars standing).
   */
  update(
    mode: ResponseMode,
    spec: ArrayLike<number>,
    sampleRate: number,
    fftSize: number,
    d: ResponseDrive,
    dt: number,
    live: boolean,
  ): Float32Array {
    if (mode !== this.mode) {
      this.mode = mode;
      this.reset();
    }
    const half = mode === "wave" || mode === "mirror";
    const map = half ? this.halfMap : this.full;
    const k = map.count;
    fillBinMap(this.full, sampleRate, fftSize, spec.length);
    fillBinMap(this.halfMap, sampleRate, fftSize, spec.length);
    readLevels(spec, map, this.raw);
    this.beatEnv = Math.max(this.beatEnv * Math.exp(-dt / BEAT_TAU), d.beat);
    const dst = half ? this.work : this.bars;

    switch (mode) {
      case "spectrum":
        this.spectrum(map, d, dt, dst);
        break;
      case "weighted":
        this.weighted(map, d, dt, live, dst);
        break;
      default:
        this.balanced(map, d, dt, dst, mode === "wave");
        break;
    }
    if (half) mirrorFromCentre(this.work, k, this.bars, this.count);
    this.headroom(dt);
    return this.bars;
  }

  /** Lifts the recent tallest bar to ~1 (see HEADROOM_FLOOR) and clamps. */
  private headroom(dt: number): void {
    const bars = this.bars;
    let m = 0;
    for (let i = 0; i < this.count; i++) if (bars[i]! > m) m = bars[i]!;
    this.top =
      m > this.top ? this.top + (m - this.top) * (1 - Math.exp(-dt / HEADROOM_ATTACK_TAU)) : Math.max(HEADROOM_FLOOR, this.top * Math.exp(-dt / HEADROOM_TAU));
    const g = 1 / this.top;
    for (let i = 0; i < this.count; i++) bars[i] = clamp01(Math.pow(bars[i]! * g, LIFT));
  }

  /** Today's behaviour: per-bin running max, tilt, contrast, bass kick, neighbour smoothing. */
  private spectrum(map: BinMap, d: ResponseDrive, dt: number, out: Float32Array): void {
    const n = map.count;
    const floor = d.autoGain ? REF_FLOOR_AUTO : REF_FLOOR_FIXED;
    const decay = Math.exp(-dt / REF_TAU);
    const kick = n * 0.28;
    let nextMax = 0;
    for (let i = 0; i < n; i++) {
      const raw = this.raw[i]!;
      const rm = raw > this.runMax[i]! ? raw : this.runMax[i]! * decay;
      this.runMax[i] = rm;
      if (rm > nextMax) nextMax = rm;
      const tilt = 1 + 0.45 * (i / n);
      // Mostly the bin's own max, partly the loudest bin's, so steady highs stay below steady bass.
      const ref = Math.max(floor, 0.65 * rm + 0.35 * this.gMax);
      let v = Math.pow(Math.min(1, (raw / ref) * 0.9 * tilt * d.sensitivity), CONTRAST);
      if (i < kick) v += this.beatEnv * 0.5 * (1 - i / kick);
      out[i] = v;
    }
    this.gMax = nextMax;
    smooth3(out, n, 0.2);
    for (let i = 0; i < n; i++) out[i] = clamp01(out[i]!);
  }

  /** Updates the three region running maxima from this frame's raw levels. */
  private levelRegions(map: BinMap, dt: number): void {
    const decay = Math.exp(-dt / REGION_TAU);
    let m0 = 0;
    let m1 = 0;
    let m2 = 0;
    for (let i = 0; i < map.count; i++) {
      const r = this.raw[i]!;
      const reg = regionOf(map.pos[i]!);
      if (reg === 0) {
        if (r > m0) m0 = r;
      } else if (reg === 1) {
        if (r > m1) m1 = r;
      } else if (r > m2) m2 = r;
    }
    const g = this.region;
    g[0] = m0 > g[0]! ? m0 : g[0]! * decay;
    g[1] = m1 > g[1]! ? m1 : g[1]! * decay;
    g[2] = m2 > g[2]! ? m2 : g[2]! * decay;
  }

  /** The bar's level against its region's (interpolated) running max, 0..1 before sensitivity. */
  private own(i: number, map: BinMap, floor: number): number {
    const g = this.region;
    const ref = Math.max(floor, interp3(map.pos[i]!, g[0]!, g[1]!, g[2]!));
    return this.raw[i]! / ref;
  }

  private balanced(map: BinMap, d: ResponseDrive, dt: number, out: Float32Array, wave: boolean): void {
    const n = map.count;
    const floor = Math.max(d.autoGain ? REF_FLOOR_AUTO : REF_FLOOR_FIXED, 0.02);
    this.levelRegions(map, dt);
    const kick = n * 0.28;
    for (let i = 0; i < n; i++) {
      let v = Math.pow(Math.min(1, this.own(i, map, floor) * 0.92 * d.sensitivity), CONTRAST_SOFT);
      if (i < kick) v += this.beatEnv * 0.35 * (1 - i / kick);
      out[i] = v;
    }
    smooth3(out, n, 0.25);
    if (wave) {
      smooth3(out, n, 0.25);
      smooth3(out, n, 0.25);
    }
    for (let i = 0; i < n; i++) out[i] = clamp01(out[i]!);
  }

  private weighted(map: BinMap, d: ResponseDrive, dt: number, live: boolean, out: Float32Array): void {
    const n = map.count;
    const floor = Math.max(d.autoGain ? REF_FLOOR_AUTO : REF_FLOOR_FIXED, 0.02);
    this.levelRegions(map, dt);
    // Resting height only while there is (or recently was) sound; it fades out on a dead input.
    let loud = 0;
    for (let i = 0; i < n; i++) if (this.raw[i]! > loud) loud = this.raw[i]!;
    if (loud < 0.01 && d.bass + d.mids + d.treble < 0.03) this.silentFor += dt;
    else this.silentFor = 0;
    const alive = live && this.silentFor < 2.5;
    this.restGain += ((alive ? 1 : 0) - this.restGain) * (1 - Math.exp(-dt / 0.5));
    const rest = REST * this.restGain;
    for (let i = 0; i < n; i++) {
      const pos = map.pos[i]!;
      const own = Math.min(1, this.own(i, map, floor) * d.sensitivity);
      const band = clamp01(interp3(pos, d.bass, d.mids, d.treble));
      const weight = interp3(pos, BAND_WEIGHTS[0], BAND_WEIGHTS[1], BAND_WEIGHTS[2]);
      const mix = clamp01((0.5 * own + 0.5 * band) * 1.15);
      out[i] = rest + (1 - REST) * weight * mix;
    }
    smooth3(out, n, 0.2);
    for (let i = 0; i < n; i++) out[i] = clamp01(out[i]!);
  }
}

/**
 * Multiplier from a bar level (0..1) to its fraction of the configured reach (the renderer clamps at 1, so a
 * full-height bar always lands exactly on the depth setting and a bass hit never pushes past it).
 */
export const lengthScale = (bass: number, beat: number): number => 1 + 0.05 * bass + 0.07 * beat;

// ---- dynamics ----------------------------------------------------------------------------------

export const ATTACK_TAU = 0.022; // s, rise
export const GRAVITY = 4.5; // level units / s^2, fall acceleration
export const CAP_HOLD = 0.28; // s a peak cap stays before falling
export const CAP_GRAVITY = 2.2;

/** Fast attack, eased (accelerating) release, and peak-hold caps. */
export class BarDynamics {
  readonly level: Float32Array;
  readonly peak: Float32Array;
  private readonly vel: Float32Array;
  private readonly peakVel: Float32Array;
  private readonly hold: Float32Array;

  constructor(readonly count: number) {
    this.level = new Float32Array(count);
    this.peak = new Float32Array(count);
    this.vel = new Float32Array(count);
    this.peakVel = new Float32Array(count);
    this.hold = new Float32Array(count);
  }

  step(target: ArrayLike<number>, dt: number): void {
    const attack = 1 - Math.exp(-dt / ATTACK_TAU);
    for (let i = 0; i < this.count; i++) {
      const tg = target[i] ?? 0;
      let l = this.level[i]!;
      if (tg > l) {
        l += (tg - l) * attack;
        this.vel[i] = 0;
      } else {
        this.vel[i] = this.vel[i]! + GRAVITY * dt;
        l = Math.max(tg, l - this.vel[i]! * dt);
      }
      this.level[i] = l;
      if (l >= this.peak[i]!) {
        this.peak[i] = l;
        this.hold[i] = CAP_HOLD;
        this.peakVel[i] = 0;
      } else if (this.hold[i]! > 0) {
        this.hold[i] = this.hold[i]! - dt;
      } else {
        this.peakVel[i] = this.peakVel[i]! + CAP_GRAVITY * dt;
        this.peak[i] = Math.max(l, this.peak[i]! - this.peakVel[i]! * dt);
      }
    }
  }
}
