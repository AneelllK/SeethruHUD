import { describe, expect, it } from "vitest";
import { analyseEmphasis } from "../lyrics/emphasis";
import { COMPACT_MIN_FONT_PX, MIN_FONT_PX, buildPlans, layoutPlan } from "./kinetic";

const LONG = "I keep on running through the city lights tonight and I never want to stop";
const plans = buildPlans(analyseEmphasis([{ timeSec: 10, text: LONG }, { timeSec: 14, text: "" }]));
const plan = plans[0]!;

describe("kinetic layout", () => {
  it("the first word starts with the line, the rest follow in order", () => {
    expect(plan.words[0]!.startSec).toBe(0);
    for (let i = 1; i < plan.words.length; i++) expect(plan.words[i]!.startSec).toBeGreaterThan(plan.words[i - 1]!.startSec);
  });

  it("a long line in a tiny box stops at the normal readable floor", () => {
    expect(layoutPlan(plan, 200, 80, 1700, 1, 6).S).toBeGreaterThanOrEqual(MIN_FONT_PX);
  });

  it("a compact region may go down to the compact floor so the line fits", () => {
    const S = layoutPlan(plan, 200, 80, 1700, 1, 6, COMPACT_MIN_FONT_PX).S;
    expect(S).toBeLessThan(MIN_FONT_PX);
    expect(S).toBeGreaterThanOrEqual(COMPACT_MIN_FONT_PX);
  });
});
