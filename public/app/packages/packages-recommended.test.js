// ABOUTME: Tests capabilityState.
// ABOUTME: Includes "turns on checkpoints when workspace-history is enabled".
import { describe, expect, it } from "vitest";
import {
  capabilityState,
  createAffordances,
  hasGuidedSetup,
  missingRecommended,
  packageNeedsSetup,
  RECOMMENDED_PACKAGES,
} from "./packages-recommended.js";

describe("capabilityState", () => {
  it("turns on checkpoints when workspace-history is enabled", () => {
    expect(capabilityState([{ packageName: "pi-workspace-history" }]).checkpoints).toBe(true);
    expect(capabilityState([]).checkpoints).toBe(false);
  });
});

describe("createAffordances", () => {
  it("returns the package to install for a missing feature", () => {
    expect(createAffordances("checkpoints", []).name).toBe("pi-workspace-history");
    expect(createAffordances("checkpoints", [{ packageName: "pi-workspace-history" }])).toBeNull();
  });
});

describe("missingRecommended", () => {
  it("lists the three recommended packages", () => {
    expect(missingRecommended([]).map((item) => item.name)).toEqual([
      "pi-workspace-history",
      "pi-subagents",
      "pi-web-access",
    ]);
  });

  it("no longer recommends pi-lens", () => {
    expect(missingRecommended([]).map((item) => item.name)).not.toContain("pi-lens");
  });

  it("lists Surf but does not count it or include it in Install all", () => {
    expect(RECOMMENDED_PACKAGES.map((item) => item.name)).toContain("surf-cli");
    expect(missingRecommended([]).map((item) => item.name)).not.toContain("surf-cli");
    expect(missingRecommended([{ packageName: "surf-cli" }]).map((item) => item.name)).toEqual([
      "pi-workspace-history",
      "pi-subagents",
      "pi-web-access",
    ]);
    expect(hasGuidedSetup("npm:surf-cli")).toBe(true);
    expect(hasGuidedSetup("npm:pi-web-access")).toBe(false);
    expect(packageNeedsSetup({ guidedSetup: true, extensionId: "" })).toBe(true);
    expect(
      packageNeedsSetup({ guidedSetup: true, extensionId: "abcdefghijklmnopabcdefghijklmnop" }),
    ).toBe(false);
    expect(packageNeedsSetup({ guidedSetup: false, extensionId: "" })).toBe(false);
  });
});
