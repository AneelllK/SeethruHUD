import type { AudioFrame } from "./AudioEngine";
import type { Reactive } from "./reactive";
import { ReactivityShaper } from "./reactivity";

/**
 * Debug measurement of how much the audio actually moves the visuals (switched on with AV_PROBE=1 in a debug build).
 * Every window (5 s) it summarises, per band, the raw and the conditioned level (mean, spread, how often the
 * conditioned bass sits near the top), the beats the conditioner detected, and what a spectral-flux onset detector
 * would have found on the same audio, so the two can be compared on real songs. One compact JSON line per window.
 */
export class ReactivityProbe {
  private n = 0;
  private s: Record<string, number> = {};
  private prevSpec: Float32Array | null = null;
  private fluxHist: number[] = [];
  private fluxOnsets = 0;
  private fluxCool = 0;
  private beats = 0;
  private prevBeat = 0;
  /** The same audio through the Reactivity shaper at 1.5 and 2 (beats and energy spread), to check the slider. */
  private readonly shapers = [new ReactivityShaper(), new ReactivityShaper()];
  private readonly shapedK = [1.5, 2];
  private readonly shapedBeats = [0, 0];
  private readonly shapedPrev = [0, 0];

  private add(k: string, v: number): void {
    this.s[k] = (this.s[k] ?? 0) + v;
    this.s[`${k}2`] = (this.s[`${k}2`] ?? 0) + v * v;
  }

  push(f: AudioFrame, r: Reactive, dt: number): void {
    this.n++;
    this.add("rb", f.bass);
    this.add("rm", f.mids);
    this.add("rt", f.treble);
    this.add("b", r.bass);
    this.add("m", r.mids);
    this.add("t", r.treble);
    this.add("e", Math.min(1, 0.5 * r.bass + 0.35 * r.mids + 0.25 * r.treble));
    this.s.sat = (this.s.sat ?? 0) + (r.bass > 0.85 ? 1 : 0);
    if (r.beat > 0.45 && this.prevBeat <= 0.45) this.beats++;
    this.prevBeat = r.beat;
    for (let i = 0; i < 2; i++) {
      const o = this.shapers[i]!.apply(r, this.shapedK[i]!, dt);
      this.add(`e${i}`, Math.min(1, 0.5 * o.bass + 0.35 * o.mids + 0.25 * o.treble));
      if (o.beat > 0.45 && this.shapedPrev[i]! <= 0.45) this.shapedBeats[i]!++;
      this.shapedPrev[i] = o.beat;
    }

    // Spectral flux: summed rise of every bin since the last frame (0..1 per bin).
    const spec = f.spectrum;
    let flux = 0;
    if (this.prevSpec && this.prevSpec.length === spec.length) {
      for (let i = 1; i < spec.length; i++) {
        const d = (spec[i]! - this.prevSpec[i]!) / 255;
        if (d > 0) flux += d;
      }
      flux /= spec.length;
    } else this.prevSpec = new Float32Array(spec.length);
    for (let i = 0; i < spec.length; i++) this.prevSpec[i] = spec[i]!;
    this.add("fx", flux);
    // Adaptive flux onset: above mean + 1.5 sd of the last ~1 s, at least 150 ms apart.
    const h = this.fluxHist;
    h.push(flux);
    if (h.length > 60) h.shift();
    this.fluxCool -= dt;
    if (h.length >= 20) {
      const mean = h.reduce((a, b) => a + b, 0) / h.length;
      const sd = Math.sqrt(h.reduce((a, b) => a + (b - mean) * (b - mean), 0) / h.length);
      if (flux > mean + 1.5 * sd && flux > 0.004 && this.fluxCool <= 0) {
        this.fluxOnsets++;
        this.fluxCool = 0.15;
      }
    }
  }

  /** The window's summary (null when no frames arrived), then starts a new window. */
  flush(windowS: number): string | null {
    if (this.n === 0) return null;
    const n = this.n;
    const m = (k: string): number => (this.s[k] ?? 0) / n;
    const sd = (k: string): number => Math.sqrt(Math.max(0, m(`${k}2`) - m(k) * m(k)));
    const r2 = (v: number): number => Math.round(v * 100) / 100;
    const out = {
      at: Date.now(),
      fps: Math.round(n / windowS),
      raw: [r2(m("rb")), r2(m("rm")), r2(m("rt"))],
      rawSd: [r2(sd("rb")), r2(sd("rm")), r2(sd("rt"))],
      out: [r2(m("b")), r2(m("m")), r2(m("t"))],
      outSd: [r2(sd("b")), r2(sd("m")), r2(sd("t"))],
      e: r2(m("e")),
      eSd: r2(sd("e")),
      sat: r2((this.s.sat ?? 0) / n),
      beats: this.beats,
      flux: Math.round(m("fx") * 10000) / 10000,
      fluxOn: this.fluxOnsets,
      k15: { beats: this.shapedBeats[0], e: r2(m("e0")), eSd: r2(sd("e0")) },
      k2: { beats: this.shapedBeats[1], e: r2(m("e1")), eSd: r2(sd("e1")) },
    };
    this.n = 0;
    this.s = {};
    this.beats = 0;
    this.fluxOnsets = 0;
    this.shapedBeats[0] = this.shapedBeats[1] = 0;
    return `probe ${JSON.stringify(out)}`;
  }
}
