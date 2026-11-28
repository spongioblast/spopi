// ABOUTME: Tests mountFileSearch.
// ABOUTME: Includes "lists hits in the active project and opens the clicked file".
import { describe, expect, it } from "vitest";
import { mountFileSearch } from "./file-search.js";

function host() {
  const root = document.createElement("div");
  root.innerHTML = `
    <input id="file-search-input" />
    <button id="file-search-clear" class="hidden"></button>
    <div id="file-sidebar-path"></div>
    <div id="file-list"></div>
    <div id="file-search-results" class="hidden"></div>
  `;
  document.body.append(root);
  return root;
}

describe("mountFileSearch", () => {
  it("lists hits in the active project and opens the clicked file", async () => {
    const root = host();
    const opened = [];
    const seen = [];
    mountFileSearch({
      input: root.querySelector("#file-search-input"),
      clearButton: root.querySelector("#file-search-clear"),
      results: root.querySelector("#file-search-results"),
      tree: root.querySelector("#file-list"),
      pathEl: root.querySelector("#file-sidebar-path"),
      search: async ({ query }) => {
        seen.push(query);
        return { hits: [{ path: "a.js", line: 2, text: "foo" }] };
      },
      onOpenFile: (path, line) => opened.push({ path, line }),
    });
    const input = root.querySelector("#file-search-input");
    input.value = "foo";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await Promise.resolve();
    expect(seen).toEqual(["foo"]);
    expect(root.querySelector("#file-list").classList.contains("hidden")).toBe(true);
    const heading = root.querySelector(".search-hit-file");
    expect(heading.tagName).toBe("BUTTON");
    expect(heading.textContent).toBe("a.js");
    expect(heading.title).toBe("a.js");
    heading.click();
    expect(opened[0]).toEqual({ path: "a.js", line: undefined });
    const hit = root.querySelector(".search-hit");
    expect(hit.querySelector(".search-hit-line").textContent).toBe("2");
    expect(hit.querySelector(".search-hit-text").textContent).toBe("foo");
    hit.click();
    expect(opened[1]).toEqual({ path: "a.js", line: 2 });
    root.remove();
  });

  it("restores the file tree when the query is cleared", async () => {
    const root = host();
    mountFileSearch({
      input: root.querySelector("#file-search-input"),
      clearButton: root.querySelector("#file-search-clear"),
      results: root.querySelector("#file-search-results"),
      tree: root.querySelector("#file-list"),
      search: async () => ({ hits: [] }),
      t: (key) => (key === "search.noHits" ? "No matches" : key),
    });
    const input = root.querySelector("#file-search-input");
    input.value = "missing";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await Promise.resolve();
    expect(root.textContent).toContain("No matches");
    root.querySelector("#file-search-clear").click();
    await Promise.resolve();
    expect(root.querySelector("#file-list").classList.contains("hidden")).toBe(false);
    expect(root.querySelector("#file-search-results").classList.contains("hidden")).toBe(true);
    root.remove();
  });

  it("puts the names toggle first and sends names when it is pressed", async () => {
    const root = host();
    const seen = [];
    mountFileSearch({
      input: root.querySelector("#file-search-input"),
      clearButton: root.querySelector("#file-search-clear"),
      results: root.querySelector("#file-search-results"),
      tree: root.querySelector("#file-list"),
      search: async (request) => {
        seen.push(request);
        return { hits: [] };
      },
    });
    const toggles = [...root.querySelectorAll(".file-search-toggle")];
    expect(toggles.map((button) => button.dataset.searchFlag)).toEqual([
      "names",
      "case",
      "word",
      "regex",
    ]);
    expect(toggles[1].textContent).toBe("Aa");
    expect(toggles[2].textContent).toBe("ab");
    expect(toggles[3].textContent).toBe(".*");
    expect(root.querySelector("[data-search-field]")).toBeNull();
    expect(root.querySelector(".file-search-replace")).toBeNull();
    const namesButton = toggles[0];
    expect(namesButton.getAttribute("aria-pressed")).toBe("false");
    expect(namesButton.getAttribute("aria-label")).toBe("search.namesOnly");
    expect(namesButton.title).toBe("search.namesOnly");
    expect(namesButton.querySelectorAll("path")).toHaveLength(4);
    const input = root.querySelector("#file-search-input");
    input.value = "foo";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await Promise.resolve();
    expect(seen.at(-1)).toMatchObject({ query: "foo", names: false });
    namesButton.click();
    await Promise.resolve();
    expect(namesButton.getAttribute("aria-pressed")).toBe("true");
    expect(namesButton.getAttribute("aria-label")).toBe("search.namesOnly");
    expect(namesButton.querySelectorAll("path")).toHaveLength(2);
    expect(seen.at(-1)).toMatchObject({
      query: "foo",
      names: true,
      caseSensitive: false,
      wholeWord: false,
      regex: false,
    });
    root.remove();
  });

  it("renders a name-only group as one clickable file row", async () => {
    const root = host();
    const opened = [];
    mountFileSearch({
      input: root.querySelector("#file-search-input"),
      results: root.querySelector("#file-search-results"),
      search: async () => ({
        hits: [
          { path: "src/only.js", line: 0, text: "" },
          { path: "src/both.js", line: 0, text: "" },
          { path: "src/both.js", line: 3, text: "needle" },
        ],
      }),
      onOpenFile: (path, line) => opened.push({ path, line }),
    });
    const input = root.querySelector("#file-search-input");
    input.value = "note";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await Promise.resolve();
    const files = [...root.querySelectorAll(".search-hit-file")];
    expect(files.map((row) => row.textContent)).toEqual(["src/only.js", "src/both.js"]);
    expect(files.every((row) => row.tagName === "BUTTON")).toBe(true);
    expect(root.querySelectorAll(".search-hit")).toHaveLength(1);
    expect(root.querySelector(".search-hit-line").textContent).toBe("3");
    files[0].click();
    expect(opened[0]).toEqual({ path: "src/only.js", line: undefined });
    root.querySelector(".search-hit").click();
    expect(opened[1]).toEqual({ path: "src/both.js", line: 3 });
    root.remove();
  });
});
