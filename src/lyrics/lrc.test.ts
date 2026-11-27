import { describe, expect, it } from "vitest";
import { findActiveLine, parseLrc, type LyricLine } from "./lrc";

describe("parseLrc timestamps", () => {
  it("parses [mm:ss.xx] to seconds", () => {
    const [line] = parseLrc("[00:03.25]Paper lanterns drift");
    expect(line!.timeSec).toBeCloseTo(3.25, 6);
    expect(line!.text).toBe("Paper lanterns drift");
  });

  it("parses [mm:ss.xxx] to seconds", () => {
    const [line] = parseLrc("[01:02.345]Quiet harbour bell");
    expect(line!.timeSec).toBeCloseTo(62.345, 6);
  });

  it("parses [mm:ss] to seconds", () => {
    const [line] = parseLrc("[02:05]Tiny kettle song");
    expect(line!.timeSec).toBe(125);
  });

  it("treats a one-digit fraction as tenths and keeps leading zeros", () => {
    const [a, b] = parseLrc("[00:01.5]half\n[00:01.05]five");
    // Sorted ascending: 1.05 s comes before 1.5 s.
    expect(a!.timeSec).toBeCloseTo(1.05, 6);
    expect(b!.timeSec).toBeCloseTo(1.5, 6);
  });
});

describe("parseLrc structure", () => {
  it("emits one entry per timestamp when a line has several, all with the same text", () => {
    const lines = parseLrc("[00:10.00][00:30.00][01:00.00]Chorus of paper birds");
    expect(lines).toHaveLength(3);
    expect(lines.map((l) => l.timeSec)).toEqual([10, 30, 60]);
    expect(lines.every((l) => l.text === "Chorus of paper birds")).toBe(true);
  });

  it("sorts output by time even when input is out of order", () => {
    const lines = parseLrc("[00:20.00]third\n[00:05.00]first\n[00:12.50]second");
    expect(lines.map((l) => l.text)).toEqual(["first", "second", "third"]);
    expect(lines.map((l) => l.timeSec)).toEqual([5, 12.5, 20]);
  });

  it("does not return metadata tags as lyric lines", () => {
    const lrc = [
      "[ar:Made Up Artist]",
      "[ti:Imaginary Title]",
      "[length:03:20]",
      "[00:01.00]Only real lyric",
    ].join("\n");
    const lines = parseLrc(lrc);
    expect(lines).toEqual([{ timeSec: 1, text: "Only real lyric" }]);
  });

  it("keeps lines with an empty text body as gap markers", () => {
    const lines = parseLrc("[00:08.00]\n[00:09.00]   \n[00:10.00]words");
    expect(lines.map((l) => [l.timeSec, l.text])).toEqual([
      [8, ""],
      [9, ""],
      [10, "words"],
    ]);
  });

  it("handles CRLF and bare CR line endings", () => {
    const lines = parseLrc("[00:01.00]A\r\n[00:02.00]B\r[00:03.00]C\r\n");
    expect(lines.map((l) => l.text)).toEqual(["A", "B", "C"]);
  });

  it("ignores garbage and untimed lines without throwing", () => {
    expect(() => parseLrc("just some words\n[bad tag\n\n[00:04.00]kept")).not.toThrow();
    expect(parseLrc("just some words\n[bad tag\n\n[00:04.00]kept")).toEqual([
      { timeSec: 4, text: "kept" },
    ]);
  });

  it("returns an empty array for empty input", () => {
    expect(parseLrc("")).toEqual([]);
    expect(parseLrc("\n\n  \n")).toEqual([]);
  });

  it("keeps a bracket in the middle of the text as lyric text", () => {
    const [line] = parseLrc("[00:01.00]hello [not a tag] there");
    expect(line!.text).toBe("hello [not a tag] there");
  });
});

describe("parseLrc [offset]", () => {
  it("a positive offset shifts lyrics 0.25 s earlier", () => {
    const [line] = parseLrc("[offset:+250]\n[00:10.00]Shifted line");
    expect(line!.timeSec).toBeCloseTo(9.75, 6);
  });

  it("a negative offset shifts lyrics later", () => {
    const [line] = parseLrc("[offset:-500]\n[00:10.00]Delayed line");
    expect(line!.timeSec).toBeCloseTo(10.5, 6);
  });

  it("clamps shifted times at zero", () => {
    const [line] = parseLrc("[offset:+1000]\n[00:00.50]Too early");
    expect(line!.timeSec).toBe(0);
  });

  it("applies the offset to every line, including ones before the tag", () => {
    const lines = parseLrc("[00:04.00]before\n[offset:+500]\n[00:08.00]after");
    expect(lines.map((l) => l.timeSec)).toEqual([3.5, 7.5]);
  });
});

describe("findActiveLine", () => {
  const lines: LyricLine[] = [
    { timeSec: 1, text: "one" },
    { timeSec: 2, text: "two" },
    { timeSec: 5, text: "five" },
  ];

  it("returns -1 before the first line", () => {
    expect(findActiveLine(lines, 0)).toBe(-1);
    expect(findActiveLine(lines, 0.999)).toBe(-1);
  });

  it("returns the line index at an exact timestamp boundary", () => {
    expect(findActiveLine(lines, 1)).toBe(0);
    expect(findActiveLine(lines, 2)).toBe(1);
    expect(findActiveLine(lines, 5)).toBe(2);
  });

  it("stays on the previous line between timestamps", () => {
    expect(findActiveLine(lines, 1.5)).toBe(0);
    expect(findActiveLine(lines, 4.99)).toBe(1);
  });

  it("stays on the last line after the final timestamp", () => {
    expect(findActiveLine(lines, 5.01)).toBe(2);
    expect(findActiveLine(lines, 600)).toBe(2);
  });

  it("returns -1 for an empty array", () => {
    expect(findActiveLine([], 10)).toBe(-1);
  });
});
