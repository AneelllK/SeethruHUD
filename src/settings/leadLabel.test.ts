import { describe, expect, it } from "vitest";
import { leadLabel } from "./featureTypes";

describe("leadLabel", () => {
  it("is a short signed readout: + early, \u2212 late", () => {
    expect(leadLabel(0.2)).toBe("+0.20 s");
    expect(leadLabel(-0.1)).toBe("\u22120.10 s");
    expect(leadLabel(0)).toBe("0 s");
    expect(leadLabel(0.001)).toBe("0 s");
  });
});
