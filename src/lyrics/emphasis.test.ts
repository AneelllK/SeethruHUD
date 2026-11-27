import { describe, expect, it } from "vitest";
import type { LyricLine } from "./lrc";
import { analyseEmphasis, normaliseWord, rhymeTail } from "./emphasis";

function line(timeSec: number, text: string): LyricLine {
  return { timeSec, text };
}

describe("normaliseWord", () => {
  it("lowercases and strips trailing punctuation", () => {
    expect(normaliseWord("Night!")).toBe("night");
    expect(normaliseWord("(Dancing),")).toBe("dancing");
  });

  it("keeps inner apostrophes and maps curly apostrophes to straight ones", () => {
    expect(normaliseWord("Don’t")).toBe("don't");
    expect(normaliseWord("Rock'n'roll")).toBe("rock'n'roll");
  });

  it("strips edge apostrophes", () => {
    expect(normaliseWord("'cause'")).toBe("cause");
  });

  it("lowercases non-ASCII letters", () => {
    expect(normaliseWord("ÉCLAIR?")).toBe("éclair");
  });
});

describe("rhymeTail", () => {
  it("gives equal tails for obviously rhyming words", () => {
    expect(rhymeTail("night")).toBe(rhymeTail("light"));
    expect(rhymeTail("love")).toBe(rhymeTail("glove"));
  });

  it("gives different tails for non-rhymes", () => {
    expect(rhymeTail("night")).not.toBe(rhymeTail("dog"));
    expect(rhymeTail("cat")).not.toBe(rhymeTail("dog"));
  });
});

describe("analyseEmphasis repeated flag", () => {
  it("flags a word repeated at least 3 times across lines", () => {
    const out = analyseEmphasis([
      line(1, "Rainbow over the hill"),
      line(2, "Rainbow in a bottle"),
      line(3, "Chase the rainbow down"),
      line(4, "Quiet river runs"),
    ]);
    expect(out[0]!.words[0]).toMatchObject({ norm: "rainbow", repeated: true });
    expect(out[1]!.words[0]).toMatchObject({ norm: "rainbow", repeated: true });
    expect(out[2]!.words[2]).toMatchObject({ norm: "rainbow", repeated: true });
  });

  it("does not flag a word repeated only twice", () => {
    const out = analyseEmphasis([line(1, "silver moon"), line(2, "silver rain")]);
    expect(out[0]!.words[0]!.repeated).toBe(false);
    expect(out[1]!.words[0]!.repeated).toBe(false);
  });

  it("does not flag a stopword even when repeated many times", () => {
    const out = analyseEmphasis([
      line(1, "the cat and the dog"),
      line(2, "the bird and the fish"),
      line(3, "the end and the start"),
    ]);
    const the = out.flatMap((l) => l.words).filter((w) => w.norm === "the");
    expect(the.length).toBe(6);
    expect(the.every((w) => !w.repeated)).toBe(true);
  });

  it("does not flag a word shorter than 3 letters even when repeated", () => {
    const out = analyseEmphasis([line(1, "go go go"), line(2, "go away"), line(3, "go on")]);
    const go = out.flatMap((l) => l.words).filter((w) => w.norm === "go");
    expect(go.length).toBe(5);
    expect(go.every((w) => !w.repeated)).toBe(true);
  });

  it("flags words of an identical whole line that appears more than once", () => {
    const out = analyseEmphasis([line(1, "Sing it loud"), line(2, "Sing it loud")]);
    expect(out[0]!.words.map((w) => w.repeated)).toEqual([true, false, true]);
  });
});

describe("analyseEmphasis rhyme flag", () => {
  it("flags final words of adjacent lines that rhyme", () => {
    const out = analyseEmphasis([
      line(1, "I walk into the night"),
      line(2, "Everything turns to light"),
      line(3, "Dogs bark at the moon"),
    ]);
    expect(out[0]!.words.at(-1)!.rhyme).toBe(true);
    expect(out[1]!.words.at(-1)!.rhyme).toBe(true);
    expect(out[2]!.words.at(-1)!.rhyme).toBe(false);
  });

  it("does not flag identical final words", () => {
    const out = analyseEmphasis([
      line(1, "Stay with me tonight"),
      line(2, "Hold me tonight"),
    ]);
    expect(out[0]!.words.at(-1)!.rhyme).toBe(false);
    expect(out[1]!.words.at(-1)!.rhyme).toBe(false);
  });

  it("never flags a non-final word as rhyme", () => {
    const out = analyseEmphasis([
      line(1, "Stay close to the light tonight"),
      line(2, "We sing in the night"),
    ]);
    const words = out[0]!.words;
    expect(words[words.length - 2]!.norm).toBe("light");
    expect(words[words.length - 2]!.rhyme).toBe(false);
    expect(words.at(-1)!.rhyme).toBe(true);
  });

  it("only compares with neighbouring lines", () => {
    const out = analyseEmphasis([
      line(1, "Under the night"),
      line(2, "Silver dog"),
      line(3, "Under the light"),
    ]);
    expect(out[0]!.words.at(-1)!.rhyme).toBe(false);
    expect(out[2]!.words.at(-1)!.rhyme).toBe(false);
  });

  it("skips empty lines when finding neighbours", () => {
    const out = analyseEmphasis([
      line(1, "Under the night"),
      line(2, ""),
      line(3, "Under the light"),
    ]);
    expect(out[0]!.words.at(-1)!.rhyme).toBe(true);
    expect(out[2]!.words.at(-1)!.rhyme).toBe(true);
  });

  it("does not flag rhymes on very short tails", () => {
    const out = analyseEmphasis([line(1, "Hold on to go"), line(2, "Show me so")]);
    expect(out[0]!.words.at(-1)!.rhyme).toBe(false);
    expect(out[1]!.words.at(-1)!.rhyme).toBe(false);
  });
});

describe("analyseEmphasis output shape", () => {
  it("preserves timeSec and text and keeps punctuation in word text", () => {
    const out = analyseEmphasis([line(1.5, "Hello, friend!"), line(3, "")]);
    expect(out[0]!.timeSec).toBe(1.5);
    expect(out[0]!.text).toBe("Hello, friend!");
    expect(out[0]!.words.map((w) => w.text)).toEqual(["Hello,", "friend!"]);
    expect(out[0]!.words.map((w) => w.norm)).toEqual(["hello", "friend"]);
    expect(out[1]!.timeSec).toBe(3);
    expect(out[1]!.text).toBe("");
  });

  it("yields no words for empty lines and drops punctuation-only tokens", () => {
    const out = analyseEmphasis([line(0, ""), line(1, "night — light")]);
    expect(out[0]!.words).toEqual([]);
    expect(out[1]!.words.map((w) => w.norm)).toEqual(["night", "light"]);
  });
});
