import { describe, expect, it } from "vitest";
import { leadLabel } from "./featureTypes";

describe("leadLabel", () => {
  it("says early, late or on time", () => {
    expect(leadLabel(0.2)).toBe("0.20 s early");
    expect(leadLabel(-0.1)).toBe("0.10 s late");
    expect(leadLabel(0)).toBe("on time");
    expect(leadLabel(0.001)).toBe("on time");
  });
});
