import { describe, expect, it } from "vitest";
import { formatAccelerator, presetsFor } from "./shortcuts";

describe("shortcut presets", () => {
  it("formats with symbols in canonical order", () => {
    expect(formatAccelerator("Ctrl+Alt+Y")).toBe("⌃⌥ Y");
    expect(formatAccelerator("CmdOrCtrl+Shift+B")).toBe("⌘⇧ B");
  });

  it("lists Ctrl+Alt+Cmd first and avoids Chrome/macOS clashes", () => {
    const p = presetsFor("Y");
    expect(p[0]).toEqual({ accelerator: "Ctrl+Alt+Cmd+Y", label: "⌃⌥⌘ Y" });
    expect(p.map((x) => x.accelerator)).toEqual(["Ctrl+Alt+Cmd+Y", "Ctrl+Alt+Y", "Ctrl+Shift+Y"]);
  });

  it("builds three presets and appends an unknown current value", () => {
    expect(presetsFor("N")).toHaveLength(3);
    const p = presetsFor("N", "Alt+F9");
    expect(p).toHaveLength(4);
    expect(p[3]).toEqual({ accelerator: "Alt+F9", label: "⌥ F9" });
  });
});
