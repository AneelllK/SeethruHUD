import type { LyricLine } from "./lrc";

export interface EmphasisWord {
  /** Original token, punctuation included, as it should be displayed. */
  text: string;
  /** Lowercased, punctuation stripped. */
  norm: string;
  repeated: boolean;
  rhyme: boolean;
}

export interface EmphasisLine {
  timeSec: number;
  text: string;
  words: EmphasisWord[];
}

const STOPWORDS = new Set(
  (
    "the and but for are was were you your yours not with that this have has had from they them their " +
    "she him her his its our out all can will just got get did does don't dont i'm im it's its i'll ill " +
    "you're youre we're were there here what when where who whom why how than then too very into onto " +
    "over off about been being would could should may might must shall also yeah oh ooh ah hey na la"
  ).split(/\s+/),
);

/** Lowercase and strip everything but letters, digits and inner apostrophes. */
export function normaliseWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, "")
    .replace(/^'+|'+$/g, "");
}

const VOWELS = /[aeiouy]/;

/**
 * Orthographic rhyme tail: the last vowel group plus trailing consonants.
 * Crude on purpose (no phonetic dictionary): "night"/"light" share "ight",
 * "heart"/"apart" share "art".
 */
export function rhymeTail(norm: string): string {
  let w = norm.replace(/'/g, "");
  // A silent trailing "e" ("love", "time") hides the real vowel group.
  if (w.length > 3 && w.endsWith("e") && !VOWELS.test(w[w.length - 2]!)) w = w.slice(0, -1);
  let i = w.length - 1;
  while (i >= 0 && !VOWELS.test(w[i]!)) i--;
  if (i < 0) return "";
  while (i > 0 && VOWELS.test(w[i - 1]!)) i--;
  return w.slice(i);
}

function tokenise(text: string): EmphasisWord[] {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => ({ text: t, norm: normaliseWord(t), repeated: false, rhyme: false }))
    .filter((w) => w.norm.length > 0);
}

function lineKey(words: readonly EmphasisWord[]): string {
  return words.map((w) => w.norm).join(" ");
}

/** Flags hook/chorus words (`repeated`) and end-of-line rhymes (`rhyme`). */
export function analyseEmphasis(lines: readonly LyricLine[]): EmphasisLine[] {
  const out: EmphasisLine[] = lines.map((l) => ({
    timeSec: l.timeSec,
    text: l.text,
    words: tokenise(l.text),
  }));

  const counts = new Map<string, number>();
  const lineCounts = new Map<string, number>();
  for (const l of out) {
    if (l.words.length === 0) continue;
    const key = lineKey(l.words);
    lineCounts.set(key, (lineCounts.get(key) ?? 0) + 1);
    for (const w of l.words) counts.set(w.norm, (counts.get(w.norm) ?? 0) + 1);
  }

  for (const l of out) {
    if (l.words.length === 0) continue;
    const wholeLineRepeats = (lineCounts.get(lineKey(l.words)) ?? 0) > 1;
    for (const w of l.words) {
      if (w.norm.length < 3 || STOPWORDS.has(w.norm)) continue;
      w.repeated = wholeLineRepeats || (counts.get(w.norm) ?? 0) >= 3;
    }
  }

  // Rhymes compare against neighbouring non-empty lines only.
  const nonEmpty = out.filter((l) => l.words.length > 0);
  for (let i = 0; i < nonEmpty.length; i++) {
    const last = nonEmpty[i]!.words[nonEmpty[i]!.words.length - 1]!;
    const tail = rhymeTail(last.norm);
    if (tail.length < 2) continue;
    for (const nb of [nonEmpty[i - 1], nonEmpty[i + 1]]) {
      const other = nb?.words[nb.words.length - 1];
      if (other && other.norm !== last.norm && rhymeTail(other.norm) === tail) {
        last.rhyme = true;
        break;
      }
    }
  }
  return out;
}
