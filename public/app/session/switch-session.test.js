// ABOUTME: Tests switchSessionTo.
// ABOUTME: A switch paints the disk transcript before it hydrates one snapshot.

import { describe, expect, it, vi } from "vitest";
import { switchSessionTo } from "./switch-session.js";

const tree = vi.hoisted(() => ({ load: vi.fn(async () => ({})) }));

vi.mock("./session-tree-host.js", () => ({
  sessionTreeModel: () => null,
  startSessionTreeModel: () => ({ load: tree.load }),
  branchMessages: () => {
    throw new Error("switch must not paint branch messages");
  },
}));

/**
 * @param {Record<string, unknown>} [overrides]
 */
function context(overrides = {}) {
  let generation = 0;
  let sessionId = "a";
  const hydrateSnapshotOnce = vi.fn(async () => {});
  const loadDiskHistory = vi.fn(async () => {});
  const renderHistory = vi.fn(() => false);
  const flushForegroundQueue = vi.fn(async () => {});
  const ctx = {
    getTarget: () => ({ workspaceId: "w", sessionId, instanceId: "i" }),
    nextGeneration: () => {
      generation += 1;
      return generation;
    },
    getGeneration: () => generation,
    setStatus: vi.fn(),
    loadBootstrapTarget: vi.fn(async () => ({ workspaceId: "w", sessionId: "b", instanceId: "j" })),
    setDiskHistoryFallback: vi.fn(),
    loadDiskHistory,
    renderHistory,
    adoptTarget: vi.fn(async () => {
      sessionId = "b";
    }),
    history: { pushState: vi.fn() },
    extensionUi: { flushForegroundQueue },
    runtime: { request: vi.fn() },
    hydrateSnapshotOnce,
    ...overrides,
  };
  return { ctx, hydrateSnapshotOnce, loadDiskHistory, renderHistory, flushForegroundQueue };
}

describe("switchSessionTo", () => {
  it("paints from disk before the snapshot and does not render history itself", async () => {
    tree.load.mockClear();
    const order = [];
    const { ctx, hydrateSnapshotOnce, loadDiskHistory, renderHistory } = context();
    loadDiskHistory.mockImplementation(async () => {
      order.push("disk");
    });
    hydrateSnapshotOnce.mockImplementation(async () => {
      order.push("snapshot");
    });
    await switchSessionTo("b", ctx);
    expect(order).toEqual(["disk", "snapshot"]);
    expect(loadDiskHistory).toHaveBeenCalledWith("b", 1);
    expect(hydrateSnapshotOnce).toHaveBeenCalledOnce();
    expect(renderHistory).not.toHaveBeenCalled();
    expect(tree.load).not.toHaveBeenCalled();
  });

  it("does not load the tree after a newer switch", async () => {
    tree.load.mockClear();
    const { ctx, hydrateSnapshotOnce } = context();
    hydrateSnapshotOnce.mockImplementation(async () => {
      ctx.nextGeneration();
    });
    await switchSessionTo("b", ctx);
    expect(hydrateSnapshotOnce).toHaveBeenCalledOnce();
    expect(tree.load).not.toHaveBeenCalled();
  });
});
