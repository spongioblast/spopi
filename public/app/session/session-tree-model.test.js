// ABOUTME: Tests flattenTree.
// ABOUTME: Includes "walks children with depth and parent ids".
import { describe, expect, it } from "vitest";
import { flattenTree, navigateTreePayload, retryWithModelCommand } from "./session-tree-model.js";

describe("flattenTree", () => {
  it("walks children with parent ids and indents only at a fork", () => {
    const rows = flattenTree({
      id: "root",
      summary: "start",
      children: [
        {
          id: "child",
          summary: "next",
          children: [
            { id: "left", summary: "a", children: [] },
            { id: "right", summary: "b", children: [] },
          ],
        },
      ],
    });
    expect(rows.map((row) => [row.id, row.parentId, row.depth])).toEqual([
      ["root", null, 0],
      ["child", "root", 0],
      ["left", "child", 1],
      ["right", "child", 1],
    ]);
  });

  it("flattens a chain deeper than the call stack", () => {
    /** @type {{ id: string, children: object[] }} */
    const root = { id: "e0", children: [] };
    let tail = root;
    for (let index = 1; index < 50_000; index += 1) {
      const next = { id: `e${index}`, children: [] };
      tail.children.push(next);
      tail = next;
    }
    const rows = flattenTree(root);
    expect(rows).toHaveLength(50_000);
    expect(rows.at(-1)).toMatchObject({ id: "e49999", parentId: "e49998", depth: 0 });
  });
});

describe("retryWithModelCommand", () => {
  it("builds a /model command for fork-and-retry", () => {
    expect(retryWithModelCommand("vllm:qwen")).toBe("/model vllm:qwen");
    expect(navigateTreePayload("abc").entryId).toBe("abc");
  });
});
