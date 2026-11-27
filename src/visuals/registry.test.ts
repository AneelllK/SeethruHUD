import { describe, expect, it } from "vitest";
import { getVisual, listVisuals, registerVisual, subscribeVisuals, unregisterVisual, visualsVersion, type VisualModule } from "./registry";

const Dummy = () => null;
const mod = (id: string, label = id): VisualModule => ({ id, label, kind: "visual", component: Dummy });

describe("visual registry", () => {
  it("registers, replaces and unregisters, bumping the version and notifying subscribers", () => {
    let calls = 0;
    const off = subscribeVisuals(() => calls++);
    const v0 = visualsVersion();
    registerVisual(mod("plugin:test-a", "A"));
    expect(getVisual("visual", "plugin:test-a")?.label).toBe("A");
    expect(visualsVersion()).toBe(v0 + 1);
    registerVisual(mod("plugin:test-a", "A2"));
    expect(getVisual("visual", "plugin:test-a")?.label).toBe("A2");
    expect(listVisuals("visual").filter((m) => m.id === "plugin:test-a")).toHaveLength(1);
    expect(unregisterVisual("visual", "plugin:test-a")).toBe(true);
    expect(getVisual("visual", "plugin:test-a")).toBeUndefined();
    expect(visualsVersion()).toBe(v0 + 3);
    // Unregistering something absent changes nothing.
    expect(unregisterVisual("visual", "plugin:test-a")).toBe(false);
    expect(visualsVersion()).toBe(v0 + 3);
    expect(calls).toBe(3);
    off();
    registerVisual(mod("plugin:test-b"));
    expect(calls).toBe(3);
    unregisterVisual("visual", "plugin:test-b");
  });

  it("keeps kinds apart", () => {
    registerVisual({ ...mod("same"), kind: "effect" });
    expect(getVisual("visual", "same")).toBeUndefined();
    expect(getVisual("effect", "same")?.id).toBe("same");
    unregisterVisual("effect", "same");
  });
});
