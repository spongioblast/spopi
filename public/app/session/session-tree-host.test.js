// ABOUTME: Tests the session tree model against a fake runtime gateway.
// ABOUTME: Covers load, append, resync, a gap fallback, and getBranch.

import { describe, expect, it } from "vitest";
import {
  branchMessages,
  createSessionTreeModel,
  startSessionTreeModel,
  treeFromEntries,
} from "./session-tree-host.js";

const userEntry = {
  type: "message",
  id: "u1",
  parentId: null,
  message: { role: "user", content: "hello" },
};
const assistantEntry = {
  type: "message",
  id: "a1",
  parentId: "u1",
  message: { role: "assistant", content: "hi" },
};
const initial = { entries: [userEntry, assistantEntry], leafId: "a1" };

/**
 * @param {Array<{ cmd?: object, data?: object, error?: Error }>} steps
 */
function scripted(steps) {
  return async (cmd) => {
    const step = steps.shift();
    expect(cmd).toMatchObject(step?.cmd || {});
    if (step?.error) throw step.error;
    return { response: { data: step?.data } };
  };
}

describe("session tree model", () => {
  it("loads get_entries, builds the tree, and returns the active branch", async () => {
    const model = startSessionTreeModel({
      request: scripted([{ cmd: { type: "get_entries" }, data: initial }]),
      getTarget: () => ({ sessionId: "s" }),
    });
    const snapshot = await model.load();
    expect(snapshot.entries.map((entry) => entry.id)).toEqual(["u1", "a1"]);
    expect(snapshot.tree).toEqual([
      { entry: userEntry, children: [{ entry: assistantEntry, children: [] }] },
    ]);
    expect(snapshot.leafId).toBe("a1");
    expect(model.getBranch("a1").map((entry) => entry.id)).toEqual(["u1", "a1"]);
    expect(branchMessages("a1")).toEqual([
      { role: "user", content: "hello", entryId: "u1" },
      { role: "assistant", content: "hi", entryId: "a1" },
    ]);
  });

  it("appends an entry and resyncs from the last id", async () => {
    const steps = [
      { cmd: { type: "get_entries" }, data: initial },
      {
        cmd: { type: "get_entries", since: "a2" },
        data: {
          entries: [{ type: "message", id: "a3", parentId: "a2", message: { role: "assistant" } }],
          leafId: "a3",
        },
      },
    ];
    const model = createSessionTreeModel({
      request: scripted(steps),
      getTarget: () => ({}),
    });
    await model.load();
    model.applyAppended({
      type: "message",
      id: "a2",
      parentId: "a1",
      message: { role: "user", content: "more" },
    });
    expect(model.snapshot().lastEntryId).toBe("a2");
    const next = await model.resync();
    expect(next.entries.map((entry) => entry.id)).toEqual(["u1", "a1", "a2", "a3"]);
    expect(next.leafId).toBe("a3");
    expect(model.getBranch().map((entry) => entry.id)).toEqual(["u1", "a1", "a2", "a3"]);
  });

  it("reloads every entry when the cursor or parent is unknown", async () => {
    const model = createSessionTreeModel({
      request: scripted([
        { cmd: { type: "get_entries" }, data: initial },
        { cmd: { type: "get_entries", since: "a1" }, error: new Error("missing") },
        { cmd: { type: "get_entries" }, data: initial },
        {
          cmd: { type: "get_entries", since: "a1" },
          data: { entries: [{ type: "custom", id: "z", parentId: "missing" }], leafId: "a1" },
        },
        { cmd: { type: "get_entries" }, data: initial },
      ]),
      getTarget: () => ({}),
    });
    await model.load();
    await model.resync();
    expect(model.snapshot().leafId).toBe("a1");
    await model.resync();
    expect(model.snapshot().entries.map((entry) => entry.id)).toEqual(["u1", "a1"]);
    const seen = [];
    const stop = model.subscribe((snapshot) => seen.push(snapshot.leafId));
    expect(seen).toEqual(["a1"]);
    model.dispose();
    stop();
  });
});

describe("treeFromEntries", () => {
  it("applies the latest label, clears a removed one, and keeps orphans as roots", () => {
    const tree = treeFromEntries([
      userEntry,
      assistantEntry,
      { type: "label", id: "l1", parentId: "a1", targetId: "u1", label: "start", timestamp: "t1" },
      { type: "label", id: "l2", parentId: "l1", targetId: "a1", label: "old", timestamp: "t2" },
      { type: "label", id: "l3", parentId: "l2", targetId: "a1", timestamp: "t3" },
      { type: "message", id: "o1", parentId: "gone" },
    ]);
    expect(tree.map((node) => node.entry.id)).toEqual(["u1", "o1"]);
    expect(tree[0]).toMatchObject({ label: "start", labelTimestamp: "t1" });
    expect(tree[0].children[0].label).toBeUndefined();
  });

  it("builds a chain deeper than the call stack", () => {
    const entries = Array.from({ length: 50_000 }, (_, index) => ({
      type: "message",
      id: `e${index}`,
      parentId: index === 0 ? null : `e${index - 1}`,
    }));
    const tree = treeFromEntries(entries);
    expect(tree).toHaveLength(1);
    expect(tree[0].children[0].entry.id).toBe("e1");
  });
});
