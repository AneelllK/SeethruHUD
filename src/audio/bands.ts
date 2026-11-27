export type BandKey = "bass" | "mids" | "treble";

export interface BandDef {
  key: BandKey;
  label: string;
  /** Lower edge, Hz (inclusive). */
  lo: number;
  /** Upper edge, Hz (inclusive). */
  hi: number;
  color: string;
}

export const BANDS: readonly BandDef[] = [
  { key: "bass", label: "Bass", lo: 20, hi: 150, color: "#ff3d81" },
  { key: "mids", label: "Mids", lo: 400, hi: 2000, color: "#22d3ee" },
  { key: "treble", label: "Treble", lo: 4000, hi: 12000, color: "#facc15" },
];

/**
 * FFT bin indices (inclusive) whose centre frequency falls inside [lo, hi].
 * Bin 0 is DC and never included. Always returns at least one bin.
 */
export function bandBinRange(
  lo: number,
  hi: number,
  sampleRate: number,
  fftSize: number,
): readonly [first: number, last: number] {
  const binHz = sampleRate / fftSize;
  const first = Math.max(1, Math.ceil(lo / binHz));
  const last = Math.min(fftSize / 2 - 1, Math.floor(hi / binHz));
  return [first, Math.max(first, last)];
}

export function bandOf(hz: number): BandDef | undefined {
  return BANDS.find((b) => hz >= b.lo && hz <= b.hi);
}
