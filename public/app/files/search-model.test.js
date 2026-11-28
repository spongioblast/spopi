// ABOUTME: Tests normalizeSearchQuery.
// ABOUTME: Includes "trims and rejects empty input".
import { describe, expect, it, vi } from "vitest";
import { groupHitsByFile, normalizeSearchQuery, searchWorkspace } from "./search-model.js";

describe("normalizeSearchQuery", () => {
  it("trims and rejects empty input", () => {
    expect(normalizeSearchQuery("  foo  ")).toBe("foo");
    expect(normalizeSearchQuery("   ")).toBe("");
  });
});

describe("groupHitsByFile", () => {
  it("groups consecutive hits from the same path", () => {
    const groups = groupHitsByFile([
      { path: "a.rs", line: 1 },
      { path: "a.rs", line: 4 },
      { path: "b.rs", line: 2 },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].hits).toHaveLength(2);
  });

  it("keeps a name hit and later lines on the first-seen file", () => {
    const groups = groupHitsByFile([
      { path: "a.rs", line: 0, text: "" },
      { path: "b.rs", line: 2, text: "a" },
      { path: "a.rs", line: 4, text: "a" },
    ]);
    expect(groups.map((group) => group.path)).toEqual(["a.rs", "b.rs"]);
    expect(groups[0].hits.map((hit) => hit.line)).toEqual([0, 4]);
  });
});

describe("searchWorkspace", () => {
  it("skips the network for an empty query", async () => {
    const fetchImpl = vi.fn();
    const result = await searchWorkspace({ query: "  ", fetchImpl });
    expect(result.backend).toBe("none");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends names=1 and the match flags", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ hits: [] }) }));
    await searchWorkspace({
      query: "-hidden",
      workspaceId: "w",
      caseSensitive: true,
      wholeWord: true,
      regex: true,
      names: true,
      fetchImpl,
    });
    const params = new URL(String(fetchImpl.mock.calls[0][0]), "http://localhost").searchParams;
    expect(params.get("q")).toBe("-hidden");
    expect(params.get("case")).toBe("true");
    expect(params.get("word")).toBe("true");
    expect(params.get("regex")).toBe("true");
    expect(params.get("names")).toBe("1");
    expect(params.has("include")).toBe(false);
    expect(params.has("exclude")).toBe(false);
    expect(params.get("workspaceId")).toBe("w");
  });

  it("omits names when searching names and content", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ hits: [] }) }));
    await searchWorkspace({ query: "foo", fetchImpl });
    const params = new URL(String(fetchImpl.mock.calls[0][0]), "http://localhost").searchParams;
    expect(params.has("names")).toBe(false);
    expect(params.has("include")).toBe(false);
    expect(params.has("exclude")).toBe(false);
  });

  it("surfaces the host error code", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      json: async () => ({ error: { code: "regex_needs_ripgrep" } }),
    }));
    await expect(searchWorkspace({ query: "a+", fetchImpl })).rejects.toThrow(
      "regex_needs_ripgrep",
    );
  });
});
