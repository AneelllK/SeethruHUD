/**
 * Album artwork -> colour palette for the bars. Rust (`current_artwork`) returns a small PNG of the active
 * player's current track (Apple Music or Spotify; cached on that side); here it is decoded to a ~32 px image and reduced to a
 * handful of vivid colours with k-means. In a plain browser there is no artwork (null).
 */
import { invoke, isTauri } from "@tauri-apps/api/core";

// Not `inTauri` from ./tauri: that module touches `location` at load, which the pure helpers' tests do not have.
const inTauri = isTauri();

export type Rgb = readonly [number, number, number];

/** Payload of the Rust `current_artwork` command. */
export interface ArtworkPayload {
  /** `track||artist||album` of the track the artwork belongs to. */
  key: string;
  mime: string;
  data_base64: string;
}

export const PALETTE_SIZE = 5;
const SAMPLE_PX = 32;

// ---- colour maths ------------------------------------------------------------------------------

/** r,g,b 0..255 -> [h 0..360, s 0..1, v 0..1]. */
export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max === 0 ? 0 : d / max, max / 255];
}

export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export const rgbToHex = (c: Rgb): string =>
  "#" + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");

export const hexToRgb = (hex: string): Rgb => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

export function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Colour at 0..1 along the palette (linear between neighbours). */
export function samplePalette(palette: readonly Rgb[], t: number): Rgb {
  if (palette.length === 1) return palette[0]!;
  const x = Math.max(0, Math.min(1, t)) * (palette.length - 1);
  const i = Math.min(palette.length - 2, Math.floor(x));
  return lerpRgb(palette[i]!, palette[i + 1]!, x - i);
}

/** How vivid a colour looks on black: saturation weighted by brightness. */
export const vividness = (c: Rgb): number => {
  const [, s, v] = rgbToHsv(c[0], c[1], c[2]);
  return s * (0.5 + 0.5 * v);
};

// ---- palette extraction ------------------------------------------------------------------------

export interface PaletteOptions {
  /** Colours to return (at most). Default 5. */
  count?: number;
  /** Pixels with HSV value below this are "near black" and ignored. */
  minValue?: number;
  /** Pixels with saturation below this and value above `whiteValue` are "near white" and ignored. */
  whiteValue?: number;
  /** Pixels with saturation below this are greys and ignored. */
  minSaturation?: number;
  /** Colours closer than this (RGB distance) are merged, keeping the more vivid. */
  minDistance?: number;
  /** Brightness the returned colours are lifted to (HSV value), so they read on black. */
  minDisplayValue?: number;
}

const dist2 = (a: Rgb, b: Rgb): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/**
 * Extracts up to `count` vivid colours from RGBA `pixels`: drops transparent, near-black, near-white and
 * grey pixels, clusters the rest with k-means (deterministic farthest-point seeding), merges near-duplicates
 * and sorts by vividness (weighted by how much of the image each colour covers). Returns [] for artwork
 * with no usable colour (e.g. black and white), so callers fall back to the theme.
 */
export function extractPalette(pixels: ArrayLike<number>, opts: PaletteOptions = {}): Rgb[] {
  const count = opts.count ?? PALETTE_SIZE;
  const minValue = opts.minValue ?? 0.18;
  const whiteValue = opts.whiteValue ?? 0.88;
  const minSat = opts.minSaturation ?? 0.2;
  const minDist2 = (opts.minDistance ?? 48) ** 2;
  const minDisplayV = opts.minDisplayValue ?? 0.7;

  // Gather usable pixels (flat triplets).
  const n = Math.floor(pixels.length / 4);
  const pts = new Float32Array(n * 3);
  let m = 0;
  for (let i = 0; i < n; i++) {
    if ((pixels[i * 4 + 3] ?? 255) < 128) continue;
    const r = pixels[i * 4]!;
    const g = pixels[i * 4 + 1]!;
    const b = pixels[i * 4 + 2]!;
    const [, s, v] = rgbToHsv(r, g, b);
    if (v < minValue || s < minSat || (v > whiteValue && s < 0.35)) continue;
    pts[m * 3] = r;
    pts[m * 3 + 1] = g;
    pts[m * 3 + 2] = b;
    m++;
  }
  if (m === 0) return [];

  // Seeding: most vivid pixel first, then repeatedly the pixel farthest from every chosen centre.
  const k = Math.min(count + 2, m); // a couple spare so merging near-duplicates still leaves `count`
  const cen = new Float32Array(k * 3);
  let best = 0;
  let bestV = -1;
  for (let i = 0; i < m; i++) {
    const v = vividness([pts[i * 3]!, pts[i * 3 + 1]!, pts[i * 3 + 2]!]);
    if (v > bestV) {
      bestV = v;
      best = i;
    }
  }
  const minD = new Float32Array(m).fill(Infinity);
  let c = 0;
  for (let j = 0; j < 3; j++) cen[j] = pts[best * 3 + j]!;
  for (c = 1; c < k; c++) {
    let far = 0;
    let farD = -1;
    for (let i = 0; i < m; i++) {
      const dx = pts[i * 3]! - cen[(c - 1) * 3]!;
      const dy = pts[i * 3 + 1]! - cen[(c - 1) * 3 + 1]!;
      const dz = pts[i * 3 + 2]! - cen[(c - 1) * 3 + 2]!;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < minD[i]!) minD[i] = d;
      if (minD[i]! > farD) {
        farD = minD[i]!;
        far = i;
      }
    }
    if (farD <= 0) break; // fewer distinct colours than clusters
    for (let j = 0; j < 3; j++) cen[c * 3 + j] = pts[far * 3 + j]!;
  }
  const kk = c; // clusters actually seeded

  // Lloyd iterations.
  const sum = new Float64Array(kk * 3);
  const cnt = new Int32Array(kk);
  for (let iter = 0; iter < 10; iter++) {
    sum.fill(0);
    cnt.fill(0);
    for (let i = 0; i < m; i++) {
      let bc = 0;
      let bd = Infinity;
      for (let q = 0; q < kk; q++) {
        const dx = pts[i * 3]! - cen[q * 3]!;
        const dy = pts[i * 3 + 1]! - cen[q * 3 + 1]!;
        const dz = pts[i * 3 + 2]! - cen[q * 3 + 2]!;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < bd) {
          bd = d;
          bc = q;
        }
      }
      cnt[bc]!++;
      sum[bc * 3]! += pts[i * 3]!;
      sum[bc * 3 + 1]! += pts[i * 3 + 1]!;
      sum[bc * 3 + 2]! += pts[i * 3 + 2]!;
    }
    let moved = 0;
    for (let q = 0; q < kk; q++) {
      if (cnt[q] === 0) continue;
      for (let j = 0; j < 3; j++) {
        const nv = sum[q * 3 + j]! / cnt[q]!;
        moved += Math.abs(nv - cen[q * 3 + j]!);
        cen[q * 3 + j] = nv;
      }
    }
    if (moved < 0.5) break;
  }

  // Score, merge near-duplicates (keep the better one), sort, lift for display.
  const cands: { rgb: Rgb; score: number }[] = [];
  for (let q = 0; q < kk; q++) {
    if (cnt[q] === 0) continue;
    const rgb: Rgb = [cen[q * 3]!, cen[q * 3 + 1]!, cen[q * 3 + 2]!];
    const share = cnt[q]! / m;
    cands.push({ rgb, score: vividness(rgb) * (0.35 + 0.65 * Math.min(1, Math.sqrt(share * kk))) });
  }
  cands.sort((a, b) => b.score - a.score);
  const out: Rgb[] = [];
  for (const cd of cands) {
    if (out.length >= count) break;
    if (out.some((o) => dist2(o, cd.rgb) < minDist2)) continue;
    out.push(cd.rgb);
  }
  return out.map((rgb) => {
    const [h, s, v] = rgbToHsv(rgb[0], rgb[1], rgb[2]);
    return v >= minDisplayV ? rgb : (hsvToRgb(h, s, minDisplayV) as Rgb);
  });
}

// ---- fetching ----------------------------------------------------------------------------------

/** Artwork of the current Apple Music / Spotify track, or null (no artwork, nothing playing, not in Tauri, command missing). */
export async function fetchArtwork(): Promise<ArtworkPayload | null> {
  if (!inTauri) return null;
  try {
    const a = await invoke<ArtworkPayload | null>("current_artwork");
    return a && a.data_base64 ? a : null;
  } catch {
    return null;
  }
}

/** Decodes the artwork into a small RGBA pixel buffer. Null when it cannot be decoded. */
export async function decodeArtwork(a: ArtworkPayload, size = SAMPLE_PX): Promise<Uint8ClampedArray | null> {
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = `data:${a.mime || "image/png"};base64,${a.data_base64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const g = c.getContext("2d", { willReadFrequently: true });
    if (!g) return null;
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, size, size);
    return g.getImageData(0, 0, size, size).data;
  } catch {
    return null;
  }
}

export interface TrackPalette {
  key: string;
  colors: Rgb[];
}

/** Demo palette for previewing album colours in a plain browser (`?albumdemo`, dev server only). */
const DEMO_PALETTE: Rgb[] = [
  [255, 64, 129],
  [255, 171, 64],
  [64, 196, 255],
  [124, 77, 255],
  [105, 240, 174],
];

/** Fetches and analyses the current track's artwork. Null = none (callers fall back to the theme). */
export async function loadTrackPalette(): Promise<TrackPalette | null> {
  if (!inTauri) {
    return import.meta.env.DEV && new URLSearchParams(location.search).has("albumdemo")
      ? { key: "demo", colors: DEMO_PALETTE }
      : null;
  }
  const art = await fetchArtwork();
  if (!art) return null;
  const px = await decodeArtwork(art);
  if (!px) return null;
  const colors = extractPalette(px);
  return colors.length ? { key: art.key, colors } : null;
}
