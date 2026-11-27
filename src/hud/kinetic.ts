import type { EmphasisLine, EmphasisWord } from "../lyrics/emphasis";

/**
 * Pure planning + layout for the kinetic-typography HUD. Nothing here touches
 * the DOM: `buildPlans` runs once per lyrics result, `layoutPlan` once per
 * line shown (it only depends on the safe rect and font scale).
 */

export type Template = "center" | "cascade" | "right" | "impact" | "split";
export type Anim = "rise" | "pop" | "slideL" | "slideR" | "stretch" | "rot" | "blur";
export type WordKind = "hero" | "normal" | "small";

export const MAX_LINE_SEC = 6;
export const COLOR_REPEATED = "34, 211, 238"; // cyan #22d3ee
export const COLOR_RHYME = "255, 61, 129"; // magenta #ff3d81
export const COLOR_HERO = "250, 204, 21"; // yellow #facc15

export interface PlanWord {
  text: string;
  kind: WordKind;
  /** Size relative to the line's base size. */
  m: number;
  /** "r, g, b" for hero accents, null for white. */
  rgb: string | null;
  anim: Anim;
  durMs: number;
  /** Seconds after the line's timestamp at which the word lands. */
  startSec: number;
  /** Estimated advance width in em at m = 1. */
  units: number;
}

export interface LinePlan {
  idx: number;
  template: Template;
  words: PlanWord[];
  /** Estimated sung duration (capped) in seconds. */
  durSec: number;
  seed: number;
}

const STOP = new Set(
  (
    "the and but for are was were you your yours not with that this have has had from they them their " +
    "she him her his its our out all can will just got get did does dont im ive id ill its youre youll " +
    "we were there here what when where who whom why how than then too very into onto over off about " +
    "been being would could should may might must shall also yeah oh ooh ah hey na la a an to of in on " +
    "at is it be as or if so do my me up we us by no oh uh"
  ).split(/\s+/),
);

function hash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32: tiny seeded PRNG so a given line always gets the same look. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NARROW = new Set("iljtf.,'’!:;|()[]-1?");
const WIDE = new Set("mwMW@");

/** Rough advance width (em) of a heavy system sans, tracking included. */
export function textUnits(t: string): number {
  let u = 0;
  let n = 0;
  for (const ch of t) {
    n++;
    if (NARROW.has(ch)) u += 0.3;
    else if (WIDE.has(ch)) u += 0.9;
    else if (ch >= "A" && ch <= "Z") u += 0.7;
    else if (ch >= "0" && ch <= "9") u += 0.6;
    else u += 0.56;
  }
  return Math.max(0.3, (u - 0.03 * n) * 1.05);
}

function isCaps(text: string): boolean {
  const letters = text.replace(/[^\p{L}]/gu, "");
  return letters.length >= 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase();
}

function heroScore(w: EmphasisWord): number {
  let s = 0;
  if (w.repeated) s += 3;
  if (w.rhyme) s += 2;
  if (isCaps(w.text)) s += 3;
  if (/!+\W*$/.test(w.text)) s += 2;
  if (STOP.has(w.norm) || w.norm.length <= 2) s -= 5;
  else s += (Math.min(w.norm.length, 9) / 9) * 2;
  return s;
}

function chooseTemplate(n: number, seed: number, prev: Template | null): Template {
  if (n <= 2 && prev !== "impact") return "impact";
  const pool: Template[] = ["center"];
  if (n >= 3) pool.push("cascade");
  if (n >= 2) pool.push("right");
  if (n <= 3) pool.push("impact");
  if (n >= 4) pool.push("split");
  const fresh = pool.filter((t) => t !== prev);
  const from = fresh.length ? fresh : pool;
  return from[seed % from.length]!;
}

const HERO_ANIMS: Anim[] = ["pop", "pop", "stretch", "rot"];

function pickAnim(kind: WordKind, template: Template, i: number, r: () => number): Anim {
  if (kind === "hero") return HERO_ANIMS[Math.floor(r() * HERO_ANIMS.length)]!;
  if (kind === "small") return r() < 0.5 ? "rise" : "blur";
  const slide: Anim = template === "right" ? "slideR" : template === "cascade" ? "slideL" : i % 2 ? "slideR" : "slideL";
  const opts: Anim[] = ["rise", "blur", slide, "rot", "rise", slide];
  return opts[Math.floor(r() * opts.length)]!;
}

/** One plan per lyric line (empty lines get an empty word list). */
export function buildPlans(lines: readonly EmphasisLine[]): LinePlan[] {
  const plans: LinePlan[] = [];
  let prev: Template | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const ws = line.words;
    const seed = hash(`${i}|${line.text}`);
    const r = rng(seed);
    const next = lines[i + 1]?.timeSec;
    const durSec = Math.max(0.4, Math.min(MAX_LINE_SEC, (next ?? line.timeSec + 4) - line.timeSec));
    if (ws.length === 0) {
      plans.push({ idx: i, template: "center", words: [], durSec, seed });
      continue;
    }

    const template = chooseTemplate(ws.length, seed, prev);
    prev = template;

    // Hero words: best-scoring, plus a second strong one in longer lines.
    const scored = ws.map((w, k) => ({ k, s: heroScore(w) })).sort((a, b) => b.s - a.s || a.k - b.k);
    const heroes = new Set<number>([scored[0]!.k]);
    const second = scored[1];
    if (second && ws.length >= 5 && second.s >= 3 && Math.abs(second.k - scored[0]!.k) > 1) heroes.add(second.k);

    // Reveal window leaves a tail so the last word never lands on the next line.
    const weights = ws.map((w) => w.text.length + 1);
    const total = weights.reduce((a, b) => a + b, 0);
    const windowSec = durSec * 0.72;
    let acc = 0;

    const words: PlanWord[] = ws.map((w, k) => {
      const startSec = (acc / total) * windowSec;
      acc += weights[k]!;
      const isHero = heroes.has(k);
      const kind: WordKind = isHero ? "hero" : STOP.has(w.norm) || w.norm.length <= 2 ? "small" : "normal";
      let m = 1;
      if (isHero) m = template === "impact" ? 1.3 : 1.55 + r() * 0.6;
      else if (kind === "small") m = template === "impact" ? 0.55 : 0.62;
      else if (template === "impact") m = 0.85;
      const rgb = isHero ? (w.repeated ? COLOR_REPEATED : w.rhyme ? COLOR_RHYME : COLOR_HERO) : null;
      return {
        text: w.text,
        kind,
        m,
        rgb,
        anim: pickAnim(kind, template, k, r),
        durMs: isHero ? 520 : 400,
        startSec,
        units: textUnits(w.text),
      };
    });
    plans.push({ idx: i, template, words, durSec, seed });
  }
  return plans;
}

// --- layout -------------------------------------------------------------------

export const WORD_GAP_EM = 0.2;
const ROW_LH = 0.98;
const ROW_GAP_EM = 0.05;
export const CASCADE_INDENT_EM = 0.5;

export interface Layout {
  /** Base font size in px. */
  S: number;
  /** Columns -> rows -> word indices. One column except for "split". */
  cols: number[][][];
}

function partition(widths: number[], R: number): number[][] {
  const total = widths.reduce((a, b) => a + b, 0);
  const target = total / R;
  const rows: number[][] = [[]];
  let cur = 0;
  for (let i = 0; i < widths.length; i++) {
    const w = widths[i]!;
    const row = rows[rows.length - 1]!;
    const remainingRows = R - rows.length;
    if (row.length > 0 && remainingRows > 0 && cur + w / 2 > target && widths.length - i >= remainingRows) {
      rows.push([]);
      cur = 0;
    }
    rows[rows.length - 1]!.push(i);
    cur += w + WORD_GAP_EM;
  }
  return rows;
}

function fitGroup(
  plan: LinePlan,
  idxs: number[],
  W: number,
  H: number,
  capPx: number,
  indentEm: number,
  maxRows: number,
): { S: number; rows: number[][]; sFit: number; sCap: number } {
  const ws = idxs.map((i) => plan.words[i]!);
  const widths = ws.map((w) => w.m * w.units);
  const maxM = Math.max(...ws.map((w) => w.m));
  const sCap = capPx / maxM;
  let best: { S: number; rows: number[][]; sFit: number; sCap: number } | null = null;
  for (let R = 1; R <= Math.min(maxRows, idxs.length); R++) {
    const rows = partition(widths, R);
    let maxW = 0;
    let hSum = 0;
    rows.forEach((row, ri) => {
      let rw = (row.length - 1) * WORD_GAP_EM + ri * indentEm;
      let rm = 0;
      for (const k of row) {
        rw += widths[k]!;
        rm = Math.max(rm, ws[k]!.m);
      }
      maxW = Math.max(maxW, rw);
      hSum += rm * ROW_LH;
    });
    hSum += (rows.length - 1) * ROW_GAP_EM;
    const sFit = Math.min(W / maxW, H / hSum);
    const S = Math.min(sFit, sCap);
    // Prefer fewer rows unless more rows buy a clearly bigger size.
    if (!best || S > best.S * 1.04) best = { S, rows: rows.map((r) => r.map((k) => idxs[k]!)), sFit, sCap };
  }
  return best!;
}

/** Readable floor (px): lines that don't fit a region overflow slightly rather than shrink below this. */
export const MIN_FONT_PX = 22;
/** Floor for compact regions (one or two cells): smaller text instead of a line spilling into the next cells. */
export const COMPACT_MIN_FONT_PX = 14;

/**
 * Fits a plan inside a W x H px area. `refW` is the width of the whole-screen
 * lyric area: the font caps (14%/16% of it) scale with the region, not the viewport.
 */
export function layoutPlan(plan: LinePlan, W: number, H: number, refW: number, fontScale: number, maxRows = 4, minFontPx = MIN_FONT_PX): Layout {
  const n = plan.words.length;
  const all = plan.words.map((_, i) => i);
  const capPx = (plan.template === "impact" ? 0.16 : 0.14) * refW;
  const indent = plan.template === "cascade" ? CASCADE_INDENT_EM : 0;
  const floor = (s: number): number => Math.max(s, minFontPx);

  if (plan.template === "split" && n >= 4) {
    const widths = plan.words.map((w) => w.m * w.units);
    const half = widths.reduce((a, b) => a + b, 0) / 2;
    let acc = 0;
    let k = 0;
    while (k < n - 1 && acc + widths[k]! / 2 < half) acc += widths[k++]!;
    k = Math.min(n - 1, Math.max(1, k));
    const colW = W * 0.46;
    const a = fitGroup(plan, all.slice(0, k), colW, H, capPx, 0, Math.min(3, maxRows));
    const b = fitGroup(plan, all.slice(k), colW, H, capPx, 0, Math.min(3, maxRows));
    const S = Math.min(floor(Math.min(a.sFit, b.sFit)), Math.min(a.sCap, b.sCap) * fontScale);
    return { S, cols: [a.rows, b.rows] };
  }

  const g = fitGroup(plan, all, W, H, capPx, indent, maxRows);
  return { S: Math.min(floor(g.sFit), g.sCap * fontScale), cols: [g.rows] };
}
