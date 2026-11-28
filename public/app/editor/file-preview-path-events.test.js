// ABOUTME: Tests file-preview-path-events.
// ABOUTME: Rename updates every tab under a folder; delete closes a clean tab and marks a dirty one.

import { describe, expect, it, vi } from "vitest";
import { watchFilePreviewPaths } from "./file-preview-path-events.js";

/**
 * @param {Array<{ id: string, filePath: string, fileName: string, dirty?: boolean }>} tabs
 */
function fakePanel(tabs) {
  const closed = vi.fn(async (id) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index >= 0) tabs.splice(index, 1);
  });
  const persist = vi.fn();
  const panel = {
    state: {
      getTabs: () => tabs.map((tab) => ({ ...tab })),
      /**
       * @param {string} id
       * @param {Record<string, unknown>} patch
       */
      updateTab(id, patch) {
        const tab = tabs.find((item) => item.id === id);
        if (!tab) return false;
        Object.assign(tab, patch);
        return true;
      },
      closeTab: closed,
      persist,
    },
    _closeTab: closed,
  };
  return { panel, tabs, closed, persist };
}

describe("watchFilePreviewPaths", () => {
  it("renames a file tab and every tab under a renamed folder", () => {
    const { panel, tabs, persist } = fakePanel([
      { id: "file:src/a.js", filePath: "src/a.js", fileName: "a.js" },
      { id: "file:src/nested/b.js", filePath: "src/nested/b.js", fileName: "b.js" },
      { id: "file:src-old/c.js", filePath: "src-old/c.js", fileName: "c.js" },
      { id: "file:readme.md", filePath: "readme.md", fileName: "readme.md" },
    ]);
    const root = document.createElement("div");
    const stop = watchFilePreviewPaths(panel, root);
    root.dispatchEvent(
      new CustomEvent("spopi-file-renamed", { detail: { from: "src", to: "lib" } }),
    );
    expect(tabs.map((tab) => tab.filePath)).toEqual([
      "lib/a.js",
      "lib/nested/b.js",
      "src-old/c.js",
      "readme.md",
    ]);
    expect(tabs[0].fileName).toBe("a.js");
    expect(persist).toHaveBeenCalledOnce();
    root.dispatchEvent(
      new CustomEvent("spopi-file-renamed", { detail: { from: "readme.md", to: "README.md" } }),
    );
    expect(tabs[3]).toMatchObject({ filePath: "README.md", fileName: "README.md" });
    stop();
    root.dispatchEvent(
      new CustomEvent("spopi-file-renamed", { detail: { from: "lib", to: "src" } }),
    );
    expect(tabs[0].filePath).toBe("lib/a.js");
  });

  it("closes a clean tab and marks a dirty tab when its file is deleted", async () => {
    const { panel, tabs, closed } = fakePanel([
      { id: "file:a.js", filePath: "a.js", fileName: "a.js", dirty: false },
      { id: "file:src/b.js", filePath: "src/b.js", fileName: "b.js", dirty: true },
      { id: "file:src/c.js", filePath: "src/c.js", fileName: "c.js", dirty: false },
      { id: "file:other.js", filePath: "other.js", fileName: "other.js", dirty: false },
    ]);
    const root = document.createElement("div");
    watchFilePreviewPaths(panel, root);
    root.dispatchEvent(new CustomEvent("spopi-file-deleted", { detail: { path: "a.js" } }));
    root.dispatchEvent(new CustomEvent("spopi-file-deleted", { detail: { path: "src" } }));
    await vi.waitFor(() => {
      expect(closed).toHaveBeenCalledWith("file:a.js");
      expect(closed).toHaveBeenCalledWith("file:src/c.js");
    });
    expect(closed).not.toHaveBeenCalledWith("file:src/b.js");
    expect(tabs.find((tab) => tab.id === "file:src/b.js")).toMatchObject({
      conflict: true,
      dirty: true,
    });
    expect(tabs.some((tab) => tab.filePath === "other.js")).toBe(true);
    expect(tabs.some((tab) => tab.filePath === "a.js")).toBe(false);
  });
});
